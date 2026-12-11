// Credit-card statements (UnionBank, BDO, Metrobank and similar). Rows look like
//   11/02  11/03  GRAB FOOD MANILA            350.00
//   Nov 12 Nov 13 PAYMENT - THANK YOU       3,000.00 CR
// i.e. transaction date, optional posting date, description, amount (credits marked with CR,
// a minus sign, parentheses, or a separate Credits column). Dates without a year take it from
// the statement date. Layouts differ per bank: send a sample and a bank profile can be added.
import { isoFromParts, round2 } from '../util.js';
import { parseDateAt, findFullDate, splitTail, cellsOf, amountCells, cleanDesc } from './common.js';

export function detectBank(text) {
  if (/union\s?bank/i.test(text)) return 'unionbank';
  if (/\bBDO\b|banco de oro/i.test(text)) return 'bdo';
  if (/metrobank|metropolitan bank/i.test(text)) return 'metrobank';
  if (/statement of account|credit card|minimum (amount )?due|payment due date|credit limit/i.test(text)) return 'card';
  return null;
}

export const BANK_NAMES = { unionbank: 'UnionBank', bdo: 'BDO', metrobank: 'Metrobank', card: 'Credit card', generic: 'Statement' };

const SKIP_DESC = /PREVIOUS\s+(STATEMENT\s+)?BALANCE|BALANCE\s+(FROM\s+PREVIOUS|FORWARD|BROUGHT)|BEGINNING\s+BALANCE|STATEMENT\s+BALANCE|TOTAL\s+AMOUNT\s+DUE|MINIMUM\s+(AMOUNT\s+)?DUE|^TOTAL\b|SUB-?\s?TOTAL|CREDIT\s+LIMIT|AVAILABLE\s+CREDIT|^BALANCE$|END OF STATEMENT/i;
const CREDIT_WORDS = /PAYMENT.{0,25}(THANK|RECEIVED|RCVD|POSTED)|THANK\s*YOU|\bREVERSAL\b|\bREFUND\b|CREDIT\s+ADJ|\bREBATE\b|CASH\s?BACK|CREDIT\s+MEMO|PAYMENT\s*-\s*(ONLINE|BILLS|GCASH|INSTAPAY)/i;

function labelledDate(lines, i, labelRe) {
  const line = lines[i];
  const cells = cellsOf(line);
  const label = cells.find((c) => labelRe.test(c.text));
  if (label) {
    const inCell = findFullDate(label.text.replace(labelRe, ' '));
    if (inCell) return inCell;
    for (const c of cells) if (c.x >= label.x2 - 1 && c !== label) { const d = findFullDate(c.text); if (d) return d; }
  } else {
    const d = findFullDate(line.text.replace(labelRe, ' '));
    if (d) return d;
  }
  // Label row with the values on the next line: take the date sitting under the label.
  const next = lines[i + 1];
  if (!next) return null;
  const options = cellsOf(next).map((c) => ({ c, d: findFullDate(c.text) })).filter((o) => o.d);
  if (!options.length) return null;
  if (!label) return options[0].d;
  const lx = (label.x + label.x2) / 2;
  options.sort((a, b) => Math.abs((a.c.x + a.c.x2) / 2 - lx) - Math.abs((b.c.x + b.c.x2) / 2 - lx));
  return options[0].d;
}

// The amount that belongs to a label: right after it on the same line, else the figure
// sitting under it on the next line (summary boxes often put labels and values in rows).
function labelledAmount(lines, i, labelRe) {
  const label = cellsOf(lines[i]).find((c) => labelRe.test(c.text));
  const own = amountCells(lines[i]);
  if (own.length) {
    const after = label ? own.find((a) => a.x >= label.x2 - 1) : null;
    return (after || own[own.length - 1]).value;
  }
  const ownTail = splitTail(lines[i].text, { refs: false }).amounts;
  if (ownTail.length) return ownTail[ownTail.length - 1].value;
  const next = lines[i + 1];
  if (!next) return null;
  const below = amountCells(next);
  if (below.length && label) {
    const lx = (label.x + label.x2) / 2;
    return [...below].sort((a, b) => Math.abs(a.xc - lx) - Math.abs(b.xc - lx))[0].value;
  }
  const tail = splitTail(next.text, { refs: false }).amounts;
  return tail.length ? tail[0].value : null;
}

export function statementMeta(lines) {
  const meta = { statementDate: null, dueDate: null, totalDue: null, minDue: null };
  const head = lines.slice(0, 80);
  head.forEach((line, i) => {
    const t = line.text;
    if (!meta.statementDate && /statement\s*date|billing\s*date|cut[-\s]?off\s*date|statement\s+cut/i.test(t)) {
      meta.statementDate = labelledDate(head, i, /statement\s*date|billing\s*date|cut[-\s]?off\s*date|statement\s+cut[-\s]?off/i);
    }
    if (!meta.dueDate && /due\s*date/i.test(t)) meta.dueDate = labelledDate(head, i, /(payment\s+)?due\s*date/i);
    const TOTAL_DUE = /total\s+amount\s+due|statement\s+balance|new\s+balance|total\s+balance\s+due|(?<!minimum\s+)amount\s+due/i;
    const MIN_DUE = /minimum\s+(amount\s+)?due|minimum\s+payment/i;
    if (meta.totalDue == null && TOTAL_DUE.test(t)) meta.totalDue = labelledAmount(head, i, TOTAL_DUE);
    if (meta.minDue == null && MIN_DUE.test(t)) meta.minDue = labelledAmount(head, i, MIN_DUE);
  });
  return meta;
}

// Optional "Charges | Payments/Credits" header with separate amount columns.
function creditColumns(line) {
  const cells = cellsOf(line);
  const find = (re) => cells.find((c) => re.test(c.text));
  const cr = find(/^(payments?|credits?)(\s*[/&]\s*(credits?|payments?))?$/i);
  const dr = find(/^(charges?|debits?|purchases?)(\s*[/&].*)?$/i);
  return cr && dr ? { credit: (cr.x + cr.x2) / 2, debit: (dr.x + dr.x2) / 2 } : null;
}

export function parseCard(doc, bank = 'card') {
  const lines = doc.lines;
  const meta = statementMeta(lines);
  let ref = meta.statementDate;
  if (!ref) {
    // No statement date found: use the latest full date in the header area, else today.
    const dates = lines.slice(0, 60).map((l) => findFullDate(l.text)).filter(Boolean).sort();
    ref = dates[dates.length - 1] || null;
    meta.statementDateGuessed = true;
  }
  const now = new Date();
  const sy = ref ? Number(ref.slice(0, 4)) : now.getFullYear();
  const sm = ref ? Number(ref.slice(5, 7)) : now.getMonth() + 1;

  const txns = [];
  const skipped = [];
  let cols = null;
  let last = null;
  for (const line of lines) {
    const text = line.text.trim();
    if (!text) continue;
    // A transaction-table header ("Date … Description … Amount"): note whether it has a
    // separate credits column. Summary boxes above the table are ignored on purpose.
    if (!parseDateAt(text) && /description|particulars|details/i.test(text) && /date/i.test(text)) {
      cols = creditColumns(line);
      continue;
    }

    const d1 = parseDateAt(text);
    if (!d1) {
      const close = last && last.y - line.y < 24;
      const { amounts } = splitTail(text, { refs: false });
      if (close && text.length < 70 && (!amounts.length || /\b[A-Z]{3}\b\s+[\d,]+\.\d{2}$/.test(text)) && !SKIP_DESC.test(text)) {
        last.t.description = cleanDesc(`${last.t.description} ${text}`); // wrapped name or foreign-currency line
      } else if (amounts.length && !SKIP_DESC.test(text) && /[A-Za-z]{3}/.test(text)) skipped.push(text);
      continue;
    }
    let rest = text.slice(d1.len);
    const d2 = parseDateAt(rest);
    if (d2) rest = rest.slice(d2.len);
    const { desc, amounts } = splitTail(rest, { refs: false });
    const description = cleanDesc(desc);
    if (!amounts.length || !description) { if (amounts.length || description) skipped.push(text); continue; }
    if (SKIP_DESC.test(description)) continue;

    const a = amounts[amounts.length - 1]; // the peso amount is the right-most figure
    let credit = a.negative;
    if (cols) {
      const xs = amountCells(line);
      const ax = xs.length ? xs[xs.length - 1].xc : null;
      if (ax != null) credit = credit || Math.abs(ax - cols.credit) < Math.abs(ax - cols.debit);
    }
    if (!credit && CREDIT_WORDS.test(description)) credit = true;
    const y = d1.y ?? (d1.m > sm ? sy - 1 : sy);
    const t = {
      date: isoFromParts(y, d1.m, d1.d),
      description,
      amount: round2(a.value),
      flow: credit ? 'In' : 'Out',
      ref: '',
    };
    txns.push(t);
    last = { t, y: line.y };
  }
  const charges = round2(txns.filter((t) => t.flow === 'Out').reduce((s, t) => s + t.amount, 0));
  const credits = round2(txns.filter((t) => t.flow === 'In').reduce((s, t) => s + t.amount, 0));
  return { kind: 'card', bank, transactions: txns, meta: { ...meta, sumOut: charges, sumIn: credits }, skipped };
}
