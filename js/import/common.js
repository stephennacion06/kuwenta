// Shared statement-parsing helpers: dates, amounts, and "cells" (text runs grouped by
// horizontal position, so we can tell the Debit column from the Credit column).
import { isoFromParts, validISO, pad2 } from '../util.js';

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MON_RE = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const TIME_RE = '(?:[\\sT,]+\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s?[AaPp]\\.?[Mm]\\.?)?)?';
const mon = (s) => MON[s.slice(0, 3).toLowerCase()];
const yy = (s) => { const n = Number(s); return n < 100 ? 2000 + n : n; };

const AT_START = [
  { re: new RegExp(`^(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})(?!\\d)${TIME_RE}`), f: (m) => [Number(m[1]), Number(m[2]), Number(m[3])] },
  { re: new RegExp(`^(\\d{1,2})[-/.](\\d{1,2})[-/.](\\d{4}|\\d{2})(?![\\d/])${TIME_RE}`), f: (m) => [yy(m[3]), Number(m[1]), Number(m[2])] },
  { re: new RegExp(`^${MON_RE}\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})(?!\\d)${TIME_RE}`, 'i'), f: (m) => [Number(m[3]), mon(m[1]), Number(m[2])] },
  // "05 Nov 2026" / "05-Nov-26" — but not "02 Nov 03 Nov" (two year-less dates side by side)
  { re: new RegExp(`^(\\d{1,2})[\\s-]+${MON_RE}\\.?[\\s,-]+(\\d{4}|\\d{2})(?![\\d:])(?!\\s+${MON_RE}\\b)${TIME_RE}`, 'i'), f: (m) => [yy(m[3]), mon(m[2]), Number(m[1])] },
  { re: new RegExp(`^${MON_RE}\\.?\\s+(\\d{1,2})(?![\\d:/,])`, 'i'), f: (m) => [null, mon(m[1]), Number(m[2])] },
  { re: new RegExp(`^(\\d{1,2})[\\s-]+${MON_RE}(?![a-z])`, 'i'), f: (m) => [null, mon(m[2]), Number(m[1])] },
  { re: /^(\d{1,2})[/-](\d{1,2})(?![\d/-])/, f: (m) => [null, Number(m[1]), Number(m[2])] },
];

// The time that may follow a date, as "HH:MM" (or '').
const CLOCK = /(\d{1,2}):(\d{2})(?::\d{2})?(?:\s?([AaPp])\.?[Mm]\.?)?$/;
function clockIn(text) {
  const m = CLOCK.exec(text);
  if (!m) return '';
  const half = (m[3] || '').toLowerCase();
  let hour = Number(m[1]);
  if (half === 'p' && hour < 12) hour += 12;
  if (half === 'a' && hour === 12) hour = 0;
  return hour < 24 && Number(m[2]) < 60 ? `${pad2(hour)}:${m[2]}` : '';
}

// Parses a date at the very start of `text`. Returns { y|null, m, d, time, len } or null.
export function parseDateAt(text) {
  const str = String(text || '');
  const lead = str.length - str.trimStart().length;
  const t = str.trimStart();
  for (const { re, f } of AT_START) {
    const m = re.exec(t);
    if (!m) continue;
    const [y, mo, d] = f(m);
    if (!mo || !(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) continue;
    if (y != null && !validISO(y, mo, d)) continue;
    return { y, m: mo, d, time: clockIn(m[0]), len: lead + m[0].length };
  }
  return null;
}

const ANYWHERE = [
  { re: new RegExp(`\\b(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})\\b`), f: (m) => [Number(m[1]), Number(m[2]), Number(m[3])] },
  { re: new RegExp(`\\b(\\d{1,2})[-/.](\\d{1,2})[-/.](\\d{4}|\\d{2})\\b`), f: (m) => [yy(m[3]), Number(m[1]), Number(m[2])] },
  { re: new RegExp(`\\b${MON_RE}\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, 'i'), f: (m) => [Number(m[3]), mon(m[1]), Number(m[2])] },
  { re: new RegExp(`\\b(\\d{1,2})[\\s-]+${MON_RE}\\.?[\\s,-]+(\\d{4}|\\d{2})\\b`, 'i'), f: (m) => [yy(m[3]), mon(m[2]), Number(m[1])] },
];

// First complete date (with a year) anywhere in `text`, as ISO, or null.
export function findFullDate(text) {
  let best = null;
  for (const { re, f } of ANYWHERE) {
    const m = re.exec(String(text || ''));
    if (!m) continue;
    const [y, mo, d] = f(m);
    if (!validISO(y, mo, d)) continue;
    if (!best || m.index < best.index) best = { index: m.index, iso: isoFromParts(y, mo, d) };
  }
  return best ? best.iso : null;
}

// "1,234.56", "-1,234.56", "(1,234.56)", "1,234.56 CR", "1,234.56-", "PHP 1,234.56", "₱1,234.56"
const AMT_RE = /^(?:(?:PHP|Php|php|₱|P)\s?)?(\(?)(-?)(?:PHP\s?|₱)?(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})(\)?)(-?)(?:\s?(CR|Cr|cr|DR|Dr))?$/;
export function parseAmount(raw) {
  const str = String(raw ?? '').replace(/\u00a0/g, ' ').trim();
  const m = AMT_RE.exec(str);
  if (!m) return null;
  const value = Number(`${m[3].replace(/,/g, '')}.${m[4]}`);
  const negative = Boolean((m[1] && m[5]) || m[2] || m[6] || /^cr$/i.test(m[7] || ''));
  return { value, negative };
}

// Peels amounts (and optionally one long reference number) off the end of a line.
const TAIL_AMT = /(?:^|\s)((?:PHP\s?|₱)?\(?-?(?:PHP\s?|₱)?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}\)?-?(?:\s?(?:CR|Cr|DR|Dr))?)$/;
const TAIL_REF = /(?:^|\s)(\d{8,20})$/;
export function splitTail(text, { refs = true } = {}) {
  let rest = String(text || '').trim();
  const amounts = [];
  let ref = '';
  for (let guard = 0; guard < 8; guard++) {
    let m = TAIL_AMT.exec(rest);
    if (m) {
      const a = parseAmount(m[1]);
      if (a) { amounts.unshift(a); rest = rest.slice(0, m.index).trim(); continue; }
    }
    if (refs && !ref && (m = TAIL_REF.exec(rest))) { ref = m[1]; rest = rest.slice(0, m.index).trim(); continue; }
    break;
  }
  return { desc: rest, amounts, ref };
}

// Group a pdf.js line's items into cells: runs of text separated by visibly wide gaps.
// For pasted text (no positions) cells are split on tabs or runs of 2+ spaces.
export function cellsOf(line) {
  if (!line.items) {
    let x = 0;
    return line.text.split(/\t| {2,}/).map((t) => {
      const c = { text: t.trim(), x, x2: x + t.length };
      x += t.length + 2;
      return c;
    }).filter((c) => c.text);
  }
  const cells = [];
  let cur = null;
  for (const it of line.items) {
    const fs = it.h || 9;
    const x2 = it.x + (it.w || it.str.length * fs * 0.5);
    if (cur && it.x - cur.x2 <= Math.max(2.2, fs * 0.6)) {
      cur.text += it.x - cur.x2 > fs * 0.12 ? ` ${it.str}` : it.str;
      cur.x2 = Math.max(cur.x2, x2);
    } else {
      cur = { text: it.str, x: it.x, x2 };
      cells.push(cur);
    }
  }
  for (const c of cells) c.text = c.text.replace(/\s+/g, ' ').trim();
  return cells.filter((c) => c.text);
}

// Amount cells with their horizontal centre, in left-to-right order. A trailing "CR" cell
// marks the amount before it as a credit.
export function amountCells(line) {
  const cells = cellsOf(line);
  const out = [];
  cells.forEach((c, i) => {
    if (/^(CR|Cr)$/.test(c.text) && out.length && out[out.length - 1].i === i - 1) { out[out.length - 1].negative = true; return; }
    const a = parseAmount(c.text);
    if (a) out.push({ ...a, x: c.x, x2: c.x2, xc: (c.x + c.x2) / 2, i });
  });
  return out;
}

export function textToDoc(text) {
  const lines = String(text || '').split(/\r?\n/).map((t, i) => ({ text: t.replace(/\s+$/, ''), y: -i * 12, items: null }));
  return { lines: lines.filter((l) => l.text.trim()), text: String(text || '') };
}

export const cleanDesc = (s) => String(s || '').replace(/\s+/g, ' ').replace(/^[-–—:|\s]+|[-–—:|\s]+$/g, '').trim();
