import { clean, validateMember, parseSnapshot, snapshotDate } from './snapshot-format.js';

// Bump this with the service-worker cache for each PWA build.
const APP_BUILD = 28;

const $ = id => document.getElementById(id);
const campusPhotos = [
  './assets/EntranceSign.jpg',
  './assets/Falls-To NorthWest.jpg',
  './assets/Falls+Boathouse.jpg',
  './assets/ParadisePondBench.jpg',
  './assets/SunThroughTree.jpg'
];
const photoFrames = [...$('searchPhoto').querySelectorAll('.search-photo-slide')];
let currentPhoto = 0;
let visiblePhotoFrame = 0;
function photoIsVisible() {
  return !document.hidden && !$('searchView').hidden &&
    getComputedStyle($('searchPhoto')).display !== 'none';
}
function rotateCampusPhoto() {
  if (!photoIsVisible()) return;
  const nextPhoto = (currentPhoto + 1) % campusPhotos.length;
  const preload = new Image();
  preload.onload = () => {
    if (!photoIsVisible()) return;
    const incoming = photoFrames[1 - visiblePhotoFrame];
    const outgoing = photoFrames[visiblePhotoFrame];
    incoming.src = preload.src;
    incoming.style.zIndex = '2';
    outgoing.style.zIndex = '1';
    requestAnimationFrame(() => {
      if (!photoIsVisible()) return;
      incoming.classList.add('is-visible');
      window.setTimeout(() => outgoing.classList.remove('is-visible'), 3000);
      currentPhoto = nextPhoto;
      visiblePhotoFrame = 1 - visiblePhotoFrame;
    });
  };
  preload.src = campusPhotos[nextPhoto];
}
if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  window.setInterval(rotateCampusPhoto, 8000);
}
const entryForm = $('entryForm');
// iPadOS 15 Home Screen apps can stop opening native selects after backgrounding.
const choiceFields = [...entryForm.querySelectorAll('.choice-field')];
let database;
let members = [];
let signins = [];
let selectedMember = null;
let editingSignin = null;
let guestMode = false;
let savingSignin = false;
let snapshotSource = null;
let pendingImport = null;
const currentEvent = () => clean($('eventName').value);
const eventSignins = () => signins.filter(row => row.EventName === currentEvent());
const contactFields = ['first', 'last', 'class', 'email', 'mobile', 'altPhone', 'address1', 'address2', 'city', 'state', 'zip'];

function updateCompleteButton() {
  const hasEntry = contactFields.some(name => formValue(name)) ||
    Number(formValue('donation')) > 0 || formValue('membership') !== 'None' ||
    formValue('method') !== 'None' || formValue('received') ||
    entryForm.elements.namedItem('addByRequest').checked;
  entryForm.querySelector('button[type="submit"]').disabled = savingSignin ||
    (!selectedMember && !editingSignin && !hasEntry);
}

function validEventName() {
  const field = $('eventName');
  field.setCustomValidity(currentEvent() ? '' : 'Enter an event name before starting sign-in.');
  return field.reportValidity();
}

async function saveEventName() {
  if (!validEventName()) return false;
  try {
    await putSetting('eventName', currentEvent());
    updateEventTitle();
    renderSignins();
    return true;
  } catch (error) {
    message(`Event name was not saved: ${error.message}`);
    return false;
  }
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('ebsc-signin-prototype', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('settings');
      db.createObjectStore('signins', { keyPath: 'id', autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function operation(store, mode, action) {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(store, mode);
    const request = action(tx.objectStore(store));
    let result;
    request.onsuccess = () => { result = request.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const getSetting = key => operation('settings', 'readonly', store => store.get(key));
const putSetting = (key, value) => operation('settings', 'readwrite', store => store.put(value, key));
const putSnapshot = value => operation('settings', 'readwrite', store => {
  const request = store.put(value, 'snapshot');
  store.delete('members');
  return request;
});
const getSignins = () => operation('signins', 'readonly', store => store.getAll());
const saveSignin = row => operation('signins', 'readwrite', store => store.put(row));

let messageTimeout;
function message(text, durationMs = 0) {
  window.clearTimeout(messageTimeout);
  $('message').textContent = text;
  $('message').hidden = !text;
  if (text && durationMs) {
    messageTimeout = window.setTimeout(() => message(''), durationMs);
  }
}
function entryError(text) {
  $('entryError').textContent = text;
  $('entryError').hidden = !text;
}
function showView(view) {
  closeChoiceMenus();
  $('searchView').hidden = view !== 'search';
  $('entryView').hidden = view !== 'entry';
  $('organizerView').hidden = view !== 'organizer';
  $('attendeeBar').hidden = view !== 'search';
  $('organizerButton').hidden = view === 'organizer';
  window.scrollTo({ top: 0, behavior: 'auto' });
}
function updateEventTitle() {
  $('eventTitle').textContent = `${currentEvent() || 'Event'} Sign In`;
}
const CLASS_GUIDANCE = 'Enter four digits, followed by optional grad type (such as 2020 SSW)';
const CLASS_PATTERN = /^\d{4}(?: [A-Za-z]+)?$/;
const ZIP_PATTERN = /^\d{5}(?:-\d{4})?$/;
const PHONE_GUIDANCE = 'Enter 10 digits (optional leading 1), or an international number starting with +.';
function validPhone(phone) {
  if (!phone) return true;
  if (!/^\+?[0-9() -]+$/.test(phone)) return false;
  const digits = phone.replace(/\D/g, '');
  return phone.startsWith('+') ? digits.length >= 8 && digits.length <= 15 :
    digits.length === 10 || digits.length === 11 && digits.startsWith('1');
}
function complimentaryClass(memberClass) {
  return CLASS_PATTERN.test(memberClass) && new Date().getFullYear() - Number(memberClass.slice(0, 4)) < 2;
}
function duesAmount(memberClass, membership) {
  if (complimentaryClass(memberClass) || membership === 'None') return 0;
  if (!memberClass) return membership === '2 year' ? 40 : 25;
  if (!CLASS_PATTERN.test(memberClass)) return 0;
  const yearsSinceGraduation = new Date().getFullYear() - Number(memberClass.slice(0, 4));
  if (yearsSinceGraduation <= 10) return membership === '2 year' ? 25 : 15;
  return membership === '2 year' ? 40 : 25;
}
const WHOLE_DOLLAR_GUIDANCE = 'Enter whole dollar amounts only.';
function setFieldWarning(id, visible) {
  const warning = $(id);
  warning.classList.toggle('visible', visible);
  warning.setAttribute('aria-hidden', String(!visible));
}
function showWholeDollarWarning(id) {
  $(id).textContent = WHOLE_DOLLAR_GUIDANCE;
  setFieldWarning(id, true);
}
function watchWholeDollarInput(field, warningId, onChange) {
  field.addEventListener('beforeinput', event => {
    if (event.data && !/^\d+$/.test(event.data)) {
      event.preventDefault();
      showWholeDollarWarning(warningId);
    }
  });
  field.addEventListener('paste', event => {
    const pasted = event.clipboardData?.getData('text') ?? '';
    if (!/^\d+$/.test(pasted)) {
      event.preventDefault();
      showWholeDollarWarning(warningId);
    }
  });
  field.addEventListener('input', () => {
    const valid = !field.value || /^\d+$/.test(field.value);
    field.setCustomValidity(valid ? '' : WHOLE_DOLLAR_GUIDANCE);
    setFieldWarning(warningId, !valid);
    onChange();
  });
}
function updatePaymentGuidance() {
  const method = formValue('method');
  const amountText = $('totalAmount').textContent;
  const total = amountText.startsWith('$') ? Number(amountText.slice(1)) : 0;
  const showZelle = !guestMode && total > 0 && method === 'Zelle';
  const showPayPal = !guestMode && total > 0 && method === 'PayPal';
  $('paymentGuidance').hidden = !showZelle && !showPayPal;
  $('zelleGuidance').hidden = !showZelle;
  $('paypalGuidance').hidden = !showPayPal;
  if (showZelle)
    $('zelleGuidance').textContent = `Open your banking app, navigate to Zelle and send $${total} to ebsmithclub. Add what you are paying for in the Reason.`;
  if (showPayPal)
    $('paypalAmount').textContent = `$${total}`;
}
function updatePaymentDisplay() {
  const method = formValue('method');
  const cashOrCheck = method === 'cash' || method === 'check';
  $('receivedLabel').hidden = !cashOrCheck || guestMode;
  $('receivedCaption').textContent = method === 'check' ? 'Enter amount you paid by check' : 'Enter amount you paid in cash';
  const receivedField = entryForm.elements.namedItem('received');
  if (!cashOrCheck) {
    receivedField.value = '';
    setFieldWarning('receivedWarning', false);
  }
  validateField(receivedField);
  updatePaymentGuidance();
}
function wholeDollarDisplay(value) {
  const text = String(value ?? '0');
  return /^\d+\.00$/.test(text) ? String(Number(text)) : text;
}
function updateDuesAndTotal() {
  const memberClass = formValue('class');
  const classField = entryForm.elements.namedItem('class');
  classField.setCustomValidity(memberClass && !CLASS_PATTERN.test(memberClass) ? CLASS_GUIDANCE : '');
  const complimentary = !guestMode && complimentaryClass(memberClass);
  $('membershipChoice').hidden = complimentary;
  $('complimentaryMessage').hidden = !complimentary;
  if (complimentary) {
    entryForm.elements.namedItem('membership').value = 'None';
    syncChoice($('membershipChoice'));
  }
  const dues = guestMode ? 0 : duesAmount(memberClass, formValue('membership'));
  $('duesDisplay').value = String(dues);
  const donationField = entryForm.elements.namedItem('donation');
  const donationText = formValue('donation');
  const donationIsWhole = !donationText || /^\d+$/.test(donationText);
  donationField.setCustomValidity(donationIsWhole ? '' : WHOLE_DOLLAR_GUIDANCE);
  if (!donationIsWhole) showWholeDollarWarning('donationWarning');
  $('totalAmount').textContent = donationIsWhole ? `$${dues + (guestMode ? 0 : Number(donationText || 0))}` : '—';
  validateField(entryForm.elements.namedItem('received'));
  updatePaymentGuidance();
}
function localTimestamp(date) {
  const pad = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

async function replaceMembers(values, source) {
  const checked = values.map(validateMember);
  await putSnapshot({ members: checked, source });
  members = checked;
  snapshotSource = source;
  renderMembers();
  message(`Imported ${members.length} EBSC records from ${source.fileName}.`);
}

function matchedRecordKey(member) {
  return [member.first, member.last, member.class, member.email].map(clean).join('\u0000');
}

function submissionMatchKey(row) {
  return [row.MatchedFirst, row.MatchedLast, row.MatchedClass, row.MatchedEmail].map(clean).join('\u0000');
}

function latestSubmissionFor(member) {
  const key = matchedRecordKey(member);
  return [...eventSignins()].reverse().find(row => submissionMatchKey(row) === key);
}

function memberFromSubmission(row) {
  return {
    first: row.First, last: row.Last, class: row.Class, email: row['Email Address'],
    address1: row.Address1, address2: row.Address2, city: row.City, state: row.State,
    zip: row.Zip, mobile: row.Mobile, altPhone: row['Alt Phone']
  };
}

function renderMembers() {
  if (snapshotSource?.exportedAt) {
    const fileName = snapshotSource.fileName || 'Filename unavailable';
    $('memberCount').textContent = `Snapshot: ${fileName} · Created: ${snapshotDate(snapshotSource.exportedAt).toLocaleString()} · EBSC records: ${members.length}`;
  } else if (snapshotSource?.type === 'sample') {
    $('memberCount').textContent = `Prototype sample data: ${members.length} records. Import an EBSC snapshot for event use.`;
  } else {
    $('memberCount').textContent = members.length
      ? `Snapshot details unavailable · EBSC records: ${members.length}`
      : 'No EBSC snapshot imported.';
  }
  const term = $('search').value.trim().toLocaleLowerCase();
  $('searchView').classList.toggle('has-query', Boolean(term));
  const results = $('results');
  results.replaceChildren();
  if (!term) {
    results.textContent = 'Type a name or email to find your record.';
    return;
  }
  const snapshotCandidates = members.map(original => {
    const saved = latestSubmissionFor(original);
    return { original, saved, current: saved ? memberFromSubmission(saved) : original, guest: false };
  });
  const localCandidates = eventSignins()
    .filter(row => !row.MatchedFirst && !row.MatchedLast && !row.MatchedClass && !row.MatchedEmail)
    .map(saved => ({ original: null, saved, current: memberFromSubmission(saved),
      guest: saved.RecordStatus === 'NEW BY REQUEST' || saved.RecordStatus === 'SIGNIN ONLY (NOT EBSC)' }));
  const matches = [...snapshotCandidates, ...localCandidates]
    .filter(({ current, original }) =>
      `${current.first} ${current.last} ${current.email} ${original?.first ?? ''} ${original?.last ?? ''} ${original?.email ?? ''}`
        .toLocaleLowerCase().includes(term))
    .slice(0, 30);
  for (const candidate of matches) {
    const { current, original, saved, guest } = candidate;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'result';
    const name = document.createElement('strong');
    name.textContent = `${current.first} ${current.last}`;
    const context = document.createElement('small');
    context.textContent = [current.class, current.email].filter(Boolean).join(' · ');
    button.append(name, context);
    button.addEventListener('click', () => startEntry(original, guest, saved));
    results.append(button);
  }
  if (!matches.length) results.textContent = 'No matching members. You can sign in someone new.';
}

function startEntry(member, guest = false, savedRow = null) {
  message('');
  entryError('');
  selectedMember = member;
  editingSignin = savedRow;
  guestMode = guest;
  $('guestToggle').checked = guest;
  entryForm.reset();
  // Hidden input values become their reset defaults, so clear these explicitly.
  for (const name of ['membership', 'method']) entryForm.elements.namedItem(name).value = 'None';
  for (const [name, warningId] of [['donation', 'donationWarning'], ['received', 'receivedWarning']]) {
    entryForm.elements.namedItem(name).setCustomValidity('');
    setFieldWarning(warningId, false);
  }
  const current = savedRow ? memberFromSubmission(savedRow) : member;
  for (const field of ['first', 'last', 'class', 'email', 'mobile', 'altPhone', 'address1', 'address2', 'city', 'state', 'zip']) {
    entryForm.elements.namedItem(field).value = current?.[field] ?? '';
  }
  if (savedRow) {
    for (const [field, value] of Object.entries({
      membership: savedRow.Membership,
      donation: wholeDollarDisplay(savedRow.DonationAmount), method: savedRow.HowToPay,
      received: savedRow.AmountPaid === 'None' || !savedRow.AmountPaid ? '' : wholeDollarDisplay(savedRow.AmountPaid)
    })) entryForm.elements.namedItem(field).value = value ?? '';
    entryForm.elements.namedItem('addByRequest').checked = savedRow.RecordStatus === 'NEW BY REQUEST';
  }
  choiceFields.forEach(syncChoice);
  $('entryTitle').textContent = guest ? 'Guest sign-in' :
    current && (savedRow || member) ? `Sign in ${current.first} ${current.last}` : 'New record';
  $('currentDues').textContent = member?.currentDues || (member ? 'Unknown' : 'New record');
  $('membershipPanel').hidden = guest;
  $('guestOptIn').hidden = !guest;
  updateDuesAndTotal();
  updatePaymentDisplay();
  showView('entry');
  updateCompleteButton();
}
function formValue(name) { return clean(entryForm.elements.namedItem(name).value); }

function syncChoice(field) {
  const value = field.querySelector('input[type="hidden"]').value;
  field.querySelector('.choice-value').textContent = value;
  for (const option of field.querySelectorAll('.choice-menu button')) {
    option.setAttribute('aria-checked', String(option.dataset.value === value));
  }
}

function closeChoiceMenus() {
  for (const field of choiceFields) {
    const menu = field.querySelector('.choice-menu');
    menu.hidden = true;
    menu.classList.remove('open-up');
    field.querySelector('.choice-trigger').setAttribute('aria-expanded', 'false');
  }
}

function openChoiceMenu(field) {
  closeChoiceMenus();
  const menu = field.querySelector('.choice-menu');
  menu.hidden = false;
  field.querySelector('.choice-trigger').setAttribute('aria-expanded', 'true');
  if (menu.getBoundingClientRect().bottom > window.innerHeight - 8 &&
      field.getBoundingClientRect().top > menu.getBoundingClientRect().height + 8) {
    menu.classList.add('open-up');
  }
}

function validateField(field) {
  const value = clean(field.value);
  let error = '';
  switch (field.name) {
    case 'class':
      if (value && !CLASS_PATTERN.test(value)) error = CLASS_GUIDANCE;
      break;
    case 'mobile':
    case 'altPhone':
      if (!validPhone(value)) error = PHONE_GUIDANCE;
      break;
    case 'state':
      if (value && !/^[A-Z]{2}$/.test(value)) error = 'Enter a two-letter state abbreviation.';
      break;
    case 'zip':
      if (value && !ZIP_PATTERN.test(value)) error = 'Enter a five-digit ZIP or ZIP+4.';
      break;
    case 'donation':
      if (value && !/^\d+$/.test(value)) error = WHOLE_DOLLAR_GUIDANCE;
      break;
    case 'received':
      if (formValue('method') === 'cash' || formValue('method') === 'check') {
        const total = Number($('totalAmount').textContent.replace('$', ''));
        if (value && !/^\d+$/.test(value)) error = WHOLE_DOLLAR_GUIDANCE;
        else if (total > 0 && (!value || Number(value) !== total)) error = 'Amount paid does not match total expected.';
      }
      break;
  }
  field.setCustomValidity(error);
  const valid = field.checkValidity();
  if (field.name === 'received' && valid) {
    $('receivedWarning').textContent = WHOLE_DOLLAR_GUIDANCE;
    setFieldWarning('receivedWarning', false);
  }
  return valid;
}

function makeSignin() {
  const memberClass = formValue('class');
  if (memberClass && !CLASS_PATTERN.test(memberClass)) throw Error(CLASS_GUIDANCE);
  const membership = guestMode || complimentaryClass(memberClass) ? 'None' : formValue('membership');
  const dues = guestMode ? 0 : duesAmount(memberClass, membership);
  const donationText = guestMode ? '0' : formValue('donation') || '0';
  if (!/^\d+$/.test(donationText)) throw Error('Enter a whole-dollar donation amount.');
  const donation = Number(donationText);
  const total = dues + donation;
  const method = guestMode ? 'None' : formValue('method');
  const received = guestMode ? '' : formValue('received');
  const cashOrCheck = method === 'cash' || method === 'check';
  const state = formValue('state').toUpperCase();
  const zip = formValue('zip');
  const mobile = formValue('mobile');
  const altPhone = formValue('altPhone');
  if (state && !/^[A-Z]{2}$/.test(state)) throw Error('State must be two letters.');
  if (zip && !ZIP_PATTERN.test(zip)) throw Error('Enter a five-digit ZIP or ZIP+4.');
  if ([mobile, altPhone].some(phone => !validPhone(phone))) throw Error(PHONE_GUIDANCE);
  if (total > 0 && method === 'None') throw Error('Choose how you will pay.');
  if (cashOrCheck && ((total > 0 && !received) || (received && (!/^\d+$/.test(received) || Number(received) !== total))))
    throw Error('Amount paid does not match total expected.');
  const row = {
    EventName: currentEvent(),
    First: formValue('first'), Last: formValue('last'), 'Email Address': formValue('email'),
    Class: memberClass, Address1: formValue('address1'), Address2: formValue('address2'),
    City: formValue('city'), State: state, Zip: zip, Mobile: mobile,
    'Alt Phone': altPhone, MatchedFirst: selectedMember?.first ?? '',
    MatchedLast: selectedMember?.last ?? '', MatchedClass: selectedMember?.class ?? '',
    MatchedEmail: selectedMember?.email ?? '', Membership: membership, DuesAmount: String(dues),
    DonationAmount: String(donation), HowToPay: method,
    AmountPaid: cashOrCheck && received ? received : method === 'Zelle' || method === 'PayPal' ? '' : 'None',
    SubmittedAt: editingSignin?.SubmittedAt ?? localTimestamp(new Date())
  };
  if (editingSignin) row.id = editingSignin.id;
  const changed = selectedMember && ['first', 'last', 'class', 'email', 'mobile', 'altPhone', 'address1', 'address2', 'city', 'state', 'zip']
    .some(field => (field === 'state' ? state : formValue(field)) !== (selectedMember[field] ?? ''));
  row.RecordStatus = guestMode
    ? entryForm.elements.namedItem('addByRequest').checked ? 'NEW BY REQUEST' : 'SIGNIN ONLY (NOT EBSC)'
    : !selectedMember ? 'NEW' : changed ? 'UPDATE' : 'NOCHANGE';
  return row;
}
function renderSignins() {
  const current = eventSignins();
  $('savedCount').textContent = `${current.length} sign-in${current.length === 1 ? '' : 's'} saved`;
  $('exportButton').disabled = current.length === 0;
  const list = $('savedList');
  list.replaceChildren();
  for (const row of [...current].reverse().slice(0, 10)) {
    const item = document.createElement('div');
    item.className = 'saved-row';
    const name = document.createElement('strong');
    name.textContent = `${row.First} ${row.Last}`;
    const time = document.createElement('small');
    time.textContent = row.SubmittedAt;
    item.append(name, time);
    list.append(item);
  }
  if (!current.length) list.textContent = 'No sign-ins yet for this event.';
}

function submissionForExport(row) {
  return {
    first: row.First, last: row.Last, email: row['Email Address'], class: row.Class,
    address1: row.Address1, address2: row.Address2, city: row.City, state: row.State,
    zip: row.Zip, mobile: row.Mobile, altPhone: row['Alt Phone'],
    matchedFirst: row.MatchedFirst, matchedLast: row.MatchedLast,
    matchedClass: row.MatchedClass, matchedEmail: row.MatchedEmail,
    membership: row.Membership, duesAmount: Number(row.DuesAmount),
    donationAmount: Number(row.DonationAmount), howToPay: row.HowToPay,
    amountPaid: row.AmountPaid && row.AmountPaid !== 'None' ? Number(row.AmountPaid) : null,
    submittedAt: row.SubmittedAt.replace(' ', 'T'), recordStatus: row.RecordStatus
  };
}

function exportFile() {
  const eventName = currentEvent();
  if (!validEventName()) return;
  const current = eventSignins();
  const payload = { schemaVersion: 1, eventName, submissions: current.map(submissionForExport) };
  const blob = new Blob([JSON.stringify(payload, null, 2), '\n'], { type: 'application/json;charset=utf-8' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = `${eventName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')}_SignUpList.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  message(`Exported ${current.length} sign-ins. Saved entries remain on this device.`);
}
async function init() {
  const versionLabel = $('appVersion');
  if (versionLabel) versionLabel.textContent = `App build ${APP_BUILD}`;
  database = await openDatabase();
  const snapshot = await getSetting('snapshot');
  members = snapshot?.members ?? (await getSetting('members')) ?? [];
  snapshotSource = snapshot?.source ?? null;
  signins = await getSignins();
  $('eventName').value = clean(await getSetting('eventName')) || 'PrototypeEvent';
  updateEventTitle();
  renderMembers();
  renderSignins();
  showView('search');
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./service-worker.js').catch(() => {});
}

$('search').addEventListener('input', () => {
  message('');
  renderMembers();
});
for (const name of ['mobile', 'altPhone']) {
  entryForm.elements.namedItem(name).addEventListener('input', event => {
    event.target.value = event.target.value.replace(/[^+()0-9 -]/g, '');
  });
}
entryForm.elements.namedItem('zip').addEventListener('input', event => {
  event.target.value = event.target.value.replace(/[^0-9-]/g, '');
});
entryForm.elements.namedItem('state').addEventListener('input', event => {
  event.target.value = event.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
});
entryForm.elements.namedItem('class').addEventListener('input', updateDuesAndTotal);
entryForm.elements.namedItem('membership').addEventListener('change', updateDuesAndTotal);
const donationField = entryForm.elements.namedItem('donation');
watchWholeDollarInput(donationField, 'donationWarning', updateDuesAndTotal);
function selectDefaultDonation() {
  if (donationField.value !== '0') return;
  window.requestAnimationFrame(() => {
    if (document.activeElement === donationField && donationField.value === '0') donationField.select();
  });
}
donationField.addEventListener('focus', selectDefaultDonation);
donationField.addEventListener('click', selectDefaultDonation);
entryForm.elements.namedItem('method').addEventListener('change', updatePaymentDisplay);
for (const field of choiceFields) {
  const trigger = field.querySelector('.choice-trigger');
  const menu = field.querySelector('.choice-menu');
  const options = [...menu.querySelectorAll('button')];
  trigger.addEventListener('click', () => menu.hidden ? openChoiceMenu(field) : closeChoiceMenus());
  trigger.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    openChoiceMenu(field);
    const selected = options.find(option => option.getAttribute('aria-checked') === 'true');
    (selected || options[0]).focus();
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      closeChoiceMenus();
      trigger.focus();
      return;
    }
    const index = options.indexOf(document.activeElement);
    const next = event.key === 'ArrowDown' ? (index + 1) % options.length :
      event.key === 'ArrowUp' ? (index - 1 + options.length) % options.length : -1;
    if (next >= 0) { event.preventDefault(); options[next].focus(); }
  });
  for (const option of options) option.addEventListener('click', () => {
    const input = field.querySelector('input[type="hidden"]');
    input.value = option.dataset.value;
    syncChoice(field);
    closeChoiceMenus();
    input.dispatchEvent(new Event('change', { bubbles: true }));
    trigger.focus();
  });
}
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('.choice-field')) closeChoiceMenus();
});
watchWholeDollarInput(entryForm.elements.namedItem('received'), 'receivedWarning', () => {});
$('newButton').addEventListener('click', () => startEntry(null));
$('guestToggle').addEventListener('change', event => {
  if (event.target.checked) startEntry(null, true);
  else { guestMode = false; showView('search'); }
});
$('cancelButton').addEventListener('click', () => {
  guestMode = false;
  $('guestToggle').checked = false;
  $('search').value = '';
  renderMembers();
  showView('search');
});
$('organizerButton').addEventListener('click', () => {
  const code = prompt('Organizer code');
  if (code === null) return;
  if (code.trim().toUpperCase() !== '1875SC') { message('Incorrect Organizer code.'); return; }
  message('');
  showView('organizer');
});
$('startSigninButton').addEventListener('click', async () => {
  if (!await saveEventName()) return;
  message('');
  guestMode = false;
  $('guestToggle').checked = false;
  $('search').value = '';
  renderMembers();
  showView('search');
});
$('importFile').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  pendingImport = null;
  $('importReview').hidden = true;
  try {
    const parsed = parseSnapshot(JSON.parse(await file.text()));
    pendingImport = { ...parsed, fileName: file.name };
    $('importName').textContent = file.name;
    $('importDetails').textContent = `${parsed.members.length} EBSC records · Created ${snapshotDate(parsed.exportedAt).toLocaleString()} · Current list: ${members.length} EBSC records`;
    $('importReview').hidden = false;
    $('importReview').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    message('Review the snapshot before using it.');
  } catch (error) { message(`Import failed: ${error.message}`); }
  finally { event.target.value = ''; }
});
$('cancelImportButton').addEventListener('click', () => {
  pendingImport = null;
  $('importReview').hidden = true;
  message('Snapshot import canceled.');
});
$('useImportButton').addEventListener('click', async () => {
  if (!pendingImport) return;
  $('useImportButton').disabled = true;
  try {
    await replaceMembers(pendingImport.members,
      { type: 'ebsc', exportedAt: pendingImport.exportedAt, fileName: pendingImport.fileName });
    pendingImport = null;
    $('importReview').hidden = true;
  } catch (error) { message(`Import failed: ${error.message}`); }
  finally { $('useImportButton').disabled = false; }
});
$('eventName').addEventListener('input', () => $('eventName').setCustomValidity(''));
$('eventName').addEventListener('change', saveEventName);
entryForm.addEventListener('keydown', event => {
  if (event.key === 'Enter' && event.target.matches('input')) event.preventDefault();
});
entryForm.addEventListener('input', event => {
  if (event.target.matches('input:not([readonly]):not([type="checkbox"])')) validateField(event.target);
  entryError('');
  updateCompleteButton();
});
entryForm.addEventListener('change', () => { entryError(''); updateCompleteButton(); });
entryForm.addEventListener('focusout', event => {
  const field = event.target;
  if (!field.matches('input:not([readonly]):not([type="checkbox"])')) return;
  if (validateField(field)) return;
  if (field.name === 'received' && field.validationMessage === 'Amount paid does not match total expected.') {
    $('receivedWarning').textContent = 'Amount does not match Total.';
    setFieldWarning('receivedWarning', true);
    return;
  }
  if (!event.relatedTarget || entryForm.contains(event.relatedTarget)) {
    field.reportValidity();
    field.focus();
  }
});
entryForm.addEventListener('submit', async event => {
  event.preventDefault();
  entryError('');
  const completeButton = entryForm.querySelector('button[type="submit"]');
  if (completeButton.disabled) return;
  savingSignin = true;
  updateCompleteButton();
  try {
    const row = makeSignin();
    if (!row.Class && !window.confirm('Class is blank. If dues are selected, the standard rate applies ($25 for 1 year or $40 for 2 years). Complete sign-in without a Class?')) return;
    await saveSignin(row);
    signins = await getSignins();
    renderSignins();
    guestMode = false;
    editingSignin = null;
    $('guestToggle').checked = false;
    $('search').value = '';
    renderMembers();
    showView('search');
    message(`${row.First} ${row.Last} information saved. Thank you!`, 5000);
  } catch (error) {
    entryError(error.message);
  }
  finally { savingSignin = false; updateCompleteButton(); }
});
$('exportButton').addEventListener('click', exportFile);
init().catch(error => message(`Local storage is unavailable: ${error.message}`));
