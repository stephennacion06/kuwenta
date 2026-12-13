// DOM + formatting helpers. Statement text is untrusted: it only ever reaches the page
// through textContent / createTextNode, never innerHTML.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const PROPS = new Set(['value', 'checked', 'selected', 'disabled', 'indeterminate', 'open']);

function appendChildren(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false || c === true) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  const later = [];
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (PROPS.has(k)) later.push([k, v]);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  appendChildren(el, children);
  for (const [k, v] of later) el[k] = v;
  return el;
}

const SVGNS = 'http://www.w3.org/2000/svg';
export function s(tag, attrs, ...children) {
  const el = document.createElementNS(SVGNS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, String(v));
    }
  }
  appendChildren(el, children);
  return el;
}

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }

// ---------- money ----------
const nf2 = new Intl.NumberFormat('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 0 });
export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export function money(n, { sign = false, compact = false, whole = false } = {}) {
  if (n == null || Number.isNaN(n)) return '—';
  const v = round2(n);
  const a = Math.abs(v);
  const body = compact ? compactNum(a) : whole ? nf0.format(Math.round(a)) : nf2.format(a);
  if (v < 0) return `-₱${body}`;
  return `${sign && v > 0 ? '+' : ''}₱${body}`;
}
function compactNum(a) {
  if (a >= 1e6) return `${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (a >= 1e4) return `${(a / 1e3).toFixed(a >= 1e5 ? 0 : 1).replace(/\.0$/, '')}K`;
  return nf0.format(Math.round(a));
}
export function toNumber(v, fallback = 0) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
  if (v == null || v === '' || v === '-') return fallback;
  let str = String(v).trim();
  const neg = /^\(.*\)$/.test(str) || /^-/.test(str.replace(/[₱\s]/g, ''));
  str = str.replace(/[^\d.]/g, '');
  const n = parseFloat(str);
  if (!Number.isFinite(n)) return fallback;
  return neg ? -n : n;
}

// ---------- dates (ISO yyyy-mm-dd strings everywhere) ----------
export const pad2 = (n) => String(n).padStart(2, '0');
export const isoFromParts = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
const EPOCH = Date.UTC(1899, 11, 30);
export function serialFromISO(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - EPOCH) / 86400000);
}
export function isoFromSerial(n) {
  const dt = new Date(EPOCH + Math.floor(Number(n)) * 86400000);
  return isoFromParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}
export function todayISO() {
  const d = new Date();
  return isoFromParts(d.getFullYear(), d.getMonth() + 1, d.getDate());
}
export function validISO(y, m, d) {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1990 && y <= 2100)) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1;
}
export function daysBetween(a, b) { // b - a in days
  return Math.round((Date.UTC(...ymd(b)) - Date.UTC(...ymd(a))) / 86400000);
}
function ymd(iso) { const [y, m, d] = iso.split('-').map(Number); return [y, m - 1, d]; }
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDate(iso, { year = true } = {}) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return year ? `${MON[m - 1]} ${d}, ${y}` : `${MON[m - 1]} ${d}`;
}

// ---------- times: "HH:MM", or '' when only the date is known (counts as the start of the day) ----------
const timeFromMinutes = (min) => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
export function minutesOf(time) {
  const m = /^(\d{1,2}):(\d{2})/.exec(time || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}
export function nowTime() {
  const d = new Date();
  return timeFromMinutes(d.getHours() * 60 + d.getMinutes());
}
// Whole minutes on one line, so any two dated things can be put in order.
export const momentOf = (x) => serialFromISO(x.date) * 1440 + minutesOf(x.time);
export function atMoment(m) {
  const min = m % 1440;
  return { date: isoFromSerial(Math.floor(m / 1440)), time: min ? timeFromMinutes(min) : '' };
}
// Google Sheets keeps the time as the fraction of a date's serial number.
export const serialOf = (x) => serialFromISO(x.date) + minutesOf(x.time) / 1440;
export function timeFromSerial(n) {
  const min = Math.min(1439, Math.round((n - Math.floor(n)) * 1440));
  return min > 0 ? timeFromMinutes(min) : '';
}
export function fmtTime(time) {
  const min = minutesOf(time), hour = Math.floor(min / 60);
  return `${hour % 12 || 12}:${pad2(min % 60)} ${hour < 12 ? 'AM' : 'PM'}`;
}
export const fmtWhen = (x, opts) => `${fmtDate(x.date, opts)}${x.time ? `, ${fmtTime(x.time)}` : ''}`;

// ---------- text ----------
export function normDesc(str) {
  return String(str || '')
    .toUpperCase()
    .replace(/[^A-Z0-9&@./\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// cyrb53: small, fast, well-distributed 53-bit string hash (for stable transaction IDs).
export function cyrb53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}
export const shortHash = (str) => cyrb53(str).toString(36).padStart(11, '0');

export function colLetter(index0) { // 0 -> A, 25 -> Z, 26 -> AA
  let n = index0 + 1, out = '';
  while (n > 0) { const r = (n - 1) % 26; out = String.fromCharCode(65 + r) + out; n = Math.floor((n - 1) / 26); }
  return out;
}
export const quoteSheet = (name) => `'${String(name).replace(/'/g, "''")}'`;

export function debounce(fn, ms) {
  let t;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.flush = (...args) => { clearTimeout(t); return fn(...args); };
  return wrapped;
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- feedback ----------
export function toast(msg, kind = 'info', ms = 3800) {
  const root = document.getElementById('toasts');
  if (!root) return;
  const el = h('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, msg);
  root.append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, ms);
}

export function promptDialog({ title, message, label, type = 'text', placeholder = '', okText = 'OK', value = '' }) {
  return new Promise((resolve) => {
    const input = h('input', { class: 'input', type, placeholder, autocomplete: 'off', value });
    const dlg = h('dialog', { class: 'dialog' });
    const form = h('form', { method: 'dialog', class: 'dialog-body' },
      h('h3', null, title),
      message ? h('p', { class: 'muted small' }, message) : null,
      h('label', { class: 'field' }, h('span', null, label), input),
      h('div', { class: 'row end' },
        h('button', { type: 'button', class: 'btn ghost', onclick: () => dlg.close('cancel') }, 'Cancel'),
        h('button', { type: 'submit', value: 'ok', class: 'btn primary' }, okText)));
    dlg.append(form);
    document.body.append(dlg);
    dlg.addEventListener('close', () => {
      const v = dlg.returnValue === 'ok' ? input.value : null;
      dlg.remove();
      resolve(v);
    });
    dlg.showModal();
    input.focus();
  });
}

// Resolves true (OK), false (cancelled) or 'other' (the optional second answer).
export function confirmDialog({ title, message, okText = 'Continue', otherText = '', danger = false }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dialog' });
    const form = h('form', { method: 'dialog', class: 'dialog-body' },
      h('h3', null, title),
      message ? h('p', { class: 'muted' }, message) : null,
      h('div', { class: 'row end' },
        h('button', { type: 'button', class: 'btn ghost', onclick: () => dlg.close('cancel') }, 'Cancel'),
        otherText ? h('button', { type: 'button', class: 'btn', onclick: () => dlg.close('other') }, otherText) : null,
        h('button', { type: 'submit', value: 'ok', class: `btn ${danger ? 'danger' : 'primary'}` }, okText)));
    dlg.append(form);
    document.body.append(dlg);
    dlg.addEventListener('close', () => { const v = dlg.returnValue; dlg.remove(); resolve(v === 'other' ? v : v === 'ok'); });
    dlg.showModal();
  });
}
