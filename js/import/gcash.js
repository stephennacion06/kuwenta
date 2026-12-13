// GCash "Transaction History" PDF (GCash app > Transactions > Request transaction history;
// emailed as a password-protected PDF). Layout: Date and Time | Description | Reference No. |
// Debit | Credit | Balance. Money direction comes from the Debit/Credit column positions and is
// cross-checked against the running balance.
import { isoFromParts, round2, momentOf } from '../util.js';
import { parseDateAt, splitTail, cellsOf, amountCells, cleanDesc } from './common.js';

export const isGCash = (text) => /g\s?cash/i.test(text) && /(transaction\s+history|reference\s*(no|number|#)|ref\.?\s*no)/i.test(text);

const HEADER = /\bdebit\b/i;
const START_BAL = /(starting|beginning|opening)\s+balance/i;
const END_BAL = /(ending|closing)\s+balance/i;
const TOTAL = /total\s+(debit|credit)/i;
const BOILER = /^(page\s+\d+|date\s*(and|&)\s*time|description|reference|transaction history|gcash|this is a system|for inquiries|\*)/i;
const IN_WORDS = /\b(received|receive|cash[- ]?in|refund|reversal|reversed|cashback|cash back|rebate|interest earned|loan proceeds|disbursement)\b|^transfer from\b(?!.*\bto\b)/i;

function headerColumns(line) {
  const cells = cellsOf(line);
  const centre = (re) => {
    const c = cells.find((x) => re.test(x.text));
    return c ? (c.x + c.x2) / 2 : null;
  };
  const cols = { debit: centre(/^debit/i), credit: centre(/^credit/i), balance: centre(/^balance/i) };
  return cols.debit != null && cols.credit != null ? cols : null;
}

// Lines without a date belong to a description that takes several lines. GCash centres the date
// and the amounts on it, so its first line sits above them; other layouts start it on the date's
// own line. Two rows are further apart than the lines of one description, so whatever is between
// them is split at the widest gap. `above` and `below` are { row, y }: no row for a header or a
// balance, no y at the start and the end of the text.
const REACH = 26;
function shareOut(above, lines, below, skipped) {
  const needs = ({ row }) => Boolean(row && !row.words.length);
  let cut = lines.length; // how many lines go to the row above
  if (above.y == null) cut -= needs(below) ? 1 : 0;
  else if (below.y != null) {
    const ys = [above.y, ...lines.map((l) => l.y), below.y];
    const gaps = ys.slice(1).map((y, i) => ys[i] - y);
    const widest = Math.max(...gaps);
    // Evenly spaced (pasted text has no positions): leave no row without a description.
    const misses = (n) => (needs(above) && !n ? 1 : 0) + (needs(below) && n === lines.length ? 1 : 0);
    cut = gaps.map((_, i) => i).filter((i) => gaps[i] > widest - 1).reduce((best, i) => (misses(i) <= misses(best) ? i : best));
  }
  const keep = (row, part, near) => {
    const words = row ? part.filter(near).map((l) => l.text) : [];
    part.forEach((l) => { if (!words.includes(l.text) && /\d+\.\d{2}/.test(l.text)) skipped.push(l.text); });
    return words;
  };
  const first = keep(above.row, lines.slice(0, cut), (l) => above.y - l.y < REACH);
  const second = keep(below.row, lines.slice(cut), (l) => l.y - below.y < REACH);
  above.row?.words.push(...first);
  below.row?.words.unshift(...second);
}

export function parseGCash(doc) {
  const rows = [];
  const skipped = [];
  const meta = { startBalance: null, endBalance: null, totalDebit: null, totalCredit: null };
  let cols = null;
  let above = { row: null, y: null };
  let between = [];
  const reach = (row, y) => {
    const here = { row, y };
    if (between.length) shareOut(above, between, here, skipped);
    above = here;
    between = [];
  };

  for (const line of doc.lines) {
    const text = line.text.trim();
    if (!text) continue;
    if (HEADER.test(text) && /\bcredit\b/i.test(text) && !parseDateAt(text)) { cols = headerColumns(line) || cols; reach(null, line.y); continue; }
    if (START_BAL.test(text) || END_BAL.test(text)) {
      const { amounts } = splitTail(text, { refs: false });
      if (amounts.length) {
        const a = amounts[amounts.length - 1];
        meta[START_BAL.test(text) ? 'startBalance' : 'endBalance'] = a.negative ? -a.value : a.value;
      }
      reach(null, line.y);
      continue;
    }
    const tot = TOTAL.exec(text);
    if (tot) {
      const { amounts } = splitTail(text, { refs: false });
      if (amounts.length) meta[tot[1].toLowerCase() === 'debit' ? 'totalDebit' : 'totalCredit'] = amounts[amounts.length - 1].value;
      reach(null, line.y);
      continue;
    }

    const d = parseDateAt(text);
    if (!d || d.y == null) {
      if (BOILER.test(text)) continue;
      if (!splitTail(text).amounts.length && text.length < 90) between.push({ text, y: line.y });
      else if (/\d+\.\d{2}/.test(text)) skipped.push(text);
      continue;
    }

    const { desc, amounts, ref } = splitTail(text.slice(d.len));
    if (!amounts.length) { skipped.push(text); continue; }

    // Where did each amount sit? Match amount cells (by x) to the header columns. Pasted text
    // has no positions, so there the running balance tells which way the money went.
    let debit = null, credit = null, balance = null;
    const xs = amountCells(line);
    if (cols && line.items && xs.length === amounts.length) {
      xs.forEach((a, i) => {
        const options = [['debit', cols.debit], ['credit', cols.credit], ['balance', cols.balance]].filter(([, x]) => x != null);
        options.sort((p, q) => Math.abs(a.xc - p[1]) - Math.abs(a.xc - q[1]));
        const col = options[0][0];
        const v = amounts[i].value;
        if (col === 'debit') debit = v; else if (col === 'credit') credit = v; else balance = v;
      });
    } else if (amounts.length >= 2) {
      balance = amounts[amounts.length - 1].value;
    }
    const amount = debit ?? credit ?? (amounts.length >= 2 ? amounts[amounts.length - 2].value : amounts[0].value);
    const row = {
      date: isoFromParts(d.y, d.m, d.d),
      time: d.time,
      words: cleanDesc(desc) ? [desc] : [],
      amount: round2(amount),
      flow: debit != null ? 'Out' : credit != null ? 'In' : null,
      balance,
      ref,
      raw: text,
    };
    rows.push(row);
    reach(row, line.y);
  }
  reach(null, null);
  for (const r of rows) r.description = cleanDesc(r.words.join(' '));

  // Fill in direction from the running balance where the columns didn't tell us.
  const chronological = rows.length > 1 && momentOf(rows[0]) > momentOf(rows[rows.length - 1]) ? [...rows].reverse() : rows;
  let prev = meta.startBalance;
  for (const r of chronological) {
    if (r.balance != null && prev != null) {
      const diff = round2(r.balance - prev);
      const fits = Math.abs(Math.abs(diff) - r.amount) < 0.011;
      if (fits && !r.flow) r.flow = diff < 0 ? 'Out' : 'In';
      else if (fits && r.flow && (diff < 0) !== (r.flow === 'Out')) r.warning = 'Column and balance disagree — check direction';
      else if (!fits) r.warning = r.warning || 'Balance does not add up for this row';
    }
    if (!r.flow) {
      r.flow = IN_WORDS.test(r.description) ? 'In' : 'Out';
      r.guessed = true;
    }
    if (r.balance != null) prev = r.balance;
  }

  // Reconcile: starting balance + credits − debits should equal the ending balance.
  const out = round2(rows.filter((r) => r.flow === 'Out').reduce((s, r) => s + r.amount, 0));
  const inn = round2(rows.filter((r) => r.flow === 'In').reduce((s, r) => s + r.amount, 0));
  meta.sumOut = out;
  meta.sumIn = inn;
  if (meta.startBalance != null && meta.endBalance != null) {
    meta.reconciled = Math.abs(round2(meta.startBalance + inn - out) - meta.endBalance) < 0.011;
  } else if (meta.totalDebit != null && meta.totalCredit != null) {
    meta.reconciled = Math.abs(meta.totalDebit - out) < 0.011 && Math.abs(meta.totalCredit - inn) < 0.011;
  }

  // What the wallet held after the newest line: as good as counting it yourself.
  const newest = chronological[chronological.length - 1];
  const closing = meta.endBalance ?? newest?.balance;
  if (newest && closing != null) meta.closing = { date: newest.date, time: newest.time, amount: closing };

  return {
    kind: 'gcash',
    transactions: rows.map(({ date, time, description, amount, flow, ref, warning, guessed }) => ({ date, time, description, amount, flow, ref, warning, guessed })),
    meta,
    skipped,
  };
}
