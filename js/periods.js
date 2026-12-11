// Half-month pay periods, labelled the way a semi-monthly budget sheet labels them:
// "Nov 1st Half '26" = Nov 1–15, "Nov 2nd Half '26" = Nov 16–30 (cutoff day is configurable).
import { isoFromParts } from './util.js';

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LABEL_RE = /^\s*(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(1st|2nd|first|second)\s+half\s*(['‘’`]?)\s*(\d{4}|\d{2})\s*$/i;

export function parsePeriodLabel(label) {
  const m = LABEL_RE.exec(String(label ?? ''));
  if (!m) return null;
  const mon = MONTHS.findIndex((x) => x.toLowerCase() === m[1].slice(0, 3).toLowerCase()) + 1;
  const half = /^(1st|first)$/i.test(m[2]) ? 1 : 2;
  let y = Number(m[4]);
  if (y < 100) y += 2000;
  return { y, m: mon, half, apos: m[3] };
}

export function periodLabel(iso, cutoff = 15, apos = "'") {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d <= cutoff ? '1st' : '2nd'} Half ${apos}${String(y).slice(-2)}`;
}

export function periodRange(label, cutoff = 15) {
  const p = parsePeriodLabel(label);
  if (!p) return null;
  const last = new Date(Date.UTC(p.y, p.m, 0)).getUTCDate();
  return p.half === 1
    ? { start: isoFromParts(p.y, p.m, 1), end: isoFromParts(p.y, p.m, Math.min(cutoff, last)) }
    : { start: isoFromParts(p.y, p.m, cutoff + 1), end: isoFromParts(p.y, p.m, last) };
}

export function periodSortKey(label) {
  const p = parsePeriodLabel(label);
  return p ? p.y * 100 + p.m * 2 + p.half : 0;
}

export function sortPeriods(labels) {
  return [...new Set(labels)].sort((a, b) => periodSortKey(a) - periodSortKey(b));
}
