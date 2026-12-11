// In-browser checks. Open tests/index.html through the local server (python tools/serve.py).
import { parseDateAt, parseAmount, splitTail } from '../js/import/common.js';
import { periodLabel, parsePeriodLabel, periodRange } from '../js/periods.js';
import { merchantKey, patternFor, compileRules, matchRule, suggestFromHistory } from '../js/rules.js';
import { assignIds, matchCardPayments } from '../js/matcher.js';
import { effect } from '../js/budget.js';
import { categoriesFromHeaders } from '../js/categories.js';
import { extractPdf, PasswordNeeded } from '../js/import/pdf-text.js';
import { parseDoc, parseText } from '../js/import/index.js';
import { detectPlan, buildLayout } from '../js/google/schema.js';
import { parsePlanValues, GoogleStore } from '../js/google/store.js';
import { sheetsApi } from '../js/google/sheets-api.js';

const logEl = document.getElementById('log');
let passed = 0, failed = 0;
function line(cls, text) { const d = document.createElement('div'); d.className = cls; d.textContent = text; logEl.append(d); }
function ok(cond, name, detail = '') {
  if (cond) { passed++; line('pass', `✓ ${name}`); } else { failed++; line('fail', `✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual, expected, name) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  ok(a === e, name, a === e ? '' : `got ${a}, expected ${e}`);
}
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o?.[k]]));
const section = (t) => line('muted', `— ${t}`);

// ---------------------------------------------------------------- units
section('dates and amounts');
eq(pick(parseDateAt('2026-11-02 09:45 AM Payment to X'), ['y', 'm', 'd']), { y: 2026, m: 11, d: 2 }, 'ISO date with time');
eq(pick(parseDateAt('11/08/26 11/09/26 GRAB'), ['y', 'm', 'd']), { y: 2026, m: 11, d: 8 }, 'MM/DD/YY');
eq(pick(parseDateAt('Nov 12 Nov 13 PAYMENT'), ['y', 'm', 'd']), { y: null, m: 11, d: 12 }, 'Mon DD without year');
eq(pick(parseDateAt('02 Nov 03 Nov SHOP'), ['y', 'm', 'd']), { y: null, m: 11, d: 2 }, 'DD Mon is not read as a year');
eq(pick(parseDateAt('November 19, 2026'), ['y', 'm', 'd']), { y: 2026, m: 11, d: 19 }, 'Month DD, YYYY');
eq(parseAmount('1,234.56 CR'), { value: 1234.56, negative: true }, 'CR credit');
eq(parseAmount('(2,500.00)'), { value: 2500, negative: true }, 'parentheses credit');
eq(parseAmount('-3,000.00'), { value: 3000, negative: true }, 'minus credit');
eq(parseAmount('PHP 1,000.00'), { value: 1000, negative: false }, 'PHP prefix');
eq(parseAmount('1,234'), null, 'needs centavos');
{
  const r = splitTail('Payment to MERALCO 5012345678902 3,412.55 17,837.45');
  eq([r.desc, r.ref, r.amounts.map((a) => a.value)], ['Payment to MERALCO', '5012345678902', [3412.55, 17837.45]], 'splitTail peels ref and amounts');
}

section('pay periods');
eq(periodLabel('2026-11-15'), "Nov 1st Half '26", 'day 15 is 1st half');
eq(periodLabel('2026-11-16'), "Nov 2nd Half '26", 'day 16 is 2nd half');
eq(pick(parsePeriodLabel('Dec 2nd Half ’27'), ['y', 'm', 'half', 'apos']), { y: 2027, m: 12, half: 2, apos: '’' }, 'curly apostrophe label');
eq(periodRange("Feb 2nd Half '27"), { start: '2027-02-16', end: '2027-02-28' }, 'February 2nd half range');

section('rules and suggestions');
eq(merchantKey('POS PURCHASE JOLLIBEE MAKATI 1234'), 'JOLLIBEE', 'merchant key drops noise');
eq(patternFor('SM SUPERMARKET - MAKATI CITY BRANCH 2'), 'SM SUPERMARKET', 'rule pattern is a real substring');
eq(patternFor('Send Money to 0917***4521'), 'SEND MONEY TO 0917 4521', 'transfer pattern keeps the number');
{
  const compiled = compileRules([{ text: 'MERALCO', type: 'contains', flow: 'Out', category: 'Electricity' }, { text: '[', type: 'regex', category: 'Bad' }]);
  eq(compiled.length, 1, 'bad regex rule is skipped');
  eq(matchRule({ description: 'Payment to MERALCO', flow: 'Out' }, compiled)?.category, 'Electricity', 'contains rule matches');
  eq(matchRule({ description: 'Payment to MERALCO', flow: 'In' }, compiled), null, 'flow filter');
  const hist = [
    { description: 'Received GCash from client', flow: 'In', category: 'Salary / Income', account: 'GCash', date: '2026-11-15' },
    { description: 'PAYMENT TO SM SUPERMARKET 123', flow: 'Out', category: 'Groceries', account: 'GCash', date: '2026-11-07' },
  ];
  eq(suggestFromHistory({ description: 'Received GCash from 0998***1100', flow: 'In', account: 'GCash' }, hist), null, 'generic words alone suggest nothing');
  eq(suggestFromHistory({ description: 'Payment to SM SUPERMARKET', flow: 'Out', account: 'GCash' }, hist)?.category, 'Groceries', 'same merchant suggests its category');
}

section('ids, matching and budget math');
{
  const rows = [
    { account: 'GCash', date: '2026-11-01', amount: 50, flow: 'Out', description: 'Coffee', ref: '' },
    { account: 'GCash', date: '2026-11-01', amount: 50, flow: 'Out', description: 'Coffee', ref: '' },
  ];
  assignIds(rows);
  const first = rows.map((r) => r.id);
  ok(first[0] !== first[1], 'identical lines get different ids');
  assignIds(rows);
  eq(rows.map((r) => r.id), first, 'ids are stable on re-import');

  const accounts = [{ name: 'GCash', type: 'E-wallet', parser: 'gcash' }, { name: 'BDO Card', type: 'Credit card', parser: 'bdo' }];
  const categories = categoriesFromHeaders(['📅 Pay Period', '💳 Groceries', '💵 BDO Card Pay'].map((text) => ({ text })));
  const txns = assignIds([
    { account: 'GCash', date: '2026-11-12', amount: 3000, flow: 'Out', description: 'Bills Payment to BDO Credit Card', ref: '1', category: '' },
    { account: 'BDO Card', date: '2026-11-13', amount: 3000, flow: 'In', description: 'PAYMENT - THANK YOU', ref: '', category: '' },
    { account: 'GCash', date: '2026-11-13', amount: 3000, flow: 'Out', description: 'Send Money to 0917', ref: '2', category: '' },
  ]);
  const pairs = matchCardPayments(txns, accounts, categories);
  eq(pairs.length, 1, 'one card payment pair');
  eq([txns[0].category, txns[1].category, txns[2].category], ['BDO Card Pay', 'Card Payment', ''], 'payer gets the debt category, card side is a transfer');
  ok(txns[0].matchId && txns[0].matchId === txns[1].matchId, 'both sides share a match id');
  eq(effect({ category: 'x', amount: 100, flow: 'In' }, 'Expense'), -100, 'refund reduces spending');
  eq(effect({ category: 'x', amount: 100, flow: 'In' }, 'Debt Payment'), 100, 'debt payment counts once');
  eq(effect({ category: 'x', amount: 100, flow: 'Out' }, 'Transfer'), 0, 'transfers do not count');
  eq(categoriesFromHeaders(['💰 Salary / Income', '🔒 Cash Needed', '💵 Personal Loan PL', '💳/💵 Allowance'].map((text) => ({ text }))).slice(0, 3).map((c) => [c.name, c.kind]),
    [['Salary / Income', 'Income'], ['Personal Loan PL', 'Debt Payment'], ['Allowance', 'Expense']], 'categories from plan headers');
}

section('plan detection');
{
  const rows = [['PLAN TITLE'], [], ['📅 Pay Period', '💰 Salary / Income', '🔒 Net', '💳 Groceries'], ["Nov 1st Half '26", '60,000.00', '1', '8,000.00'], ["Nov 2nd Half '26", '25,000.00', '2', '-'], ['TOTAL', '85,000.00']];
  const plan = detectPlan('Plan', rows);
  eq(pick(plan, ['headerRow', 'firstRow', 'lastRow', 'lastCol']), { headerRow: 3, firstRow: 4, lastRow: 5, lastCol: 'D' }, 'finds header and period rows');
  const cats = categoriesFromHeaders(plan.headers);
  const parsed = parsePlanValues(rows.slice(2), 3, cats);
  eq([parsed.periods.length, parsed.byPeriod.get("Nov 1st Half '26").get('Groceries'), parsed.byPeriod.get("Nov 2nd Half '26").get('Groceries')], [2, 8000, 0], 'reads plan values ("-" is zero)');
}
{
  // A header with a trailing space ("💳 Groceries ") must still be found by the sheet formulas.
  const rows = [['📅 Pay Period', '💰 Salary / Income', '💳 Groceries '], ["Nov 1st Half '26", '1', '2'], ["Nov 2nd Half '26", '1', '2']];
  const plan = detectPlan('Plan', rows);
  const cats = categoriesFromHeaders(plan.headers);
  eq(cats.find((c) => c.name === 'Groceries')?.planHeader, '💳 Groceries', 'stores the trimmed plan header');
  const L = buildLayout({ plan, categories: cats, accounts: [], rules: [], cutoff: 15, current: "Nov 1st Half '26" });
  const pva = L.pvaValues.values;
  const planFormula = pva[12][1];
  ok(/MATCH\(TRIM\(IFERROR\(VLOOKUP/.test(planFormula) && /ARRAYFORMULA\(TRIM\('Plan'!\$A\$1:\$C\$1\)\)/.test(planFormula), 'plan formulas trim headers on both sides', planFormula);
  ok(pva[6][1].includes('MATCH(TRIM("💰 Salary / Income"),ARRAYFORMULA(TRIM(') && pva[6][2].includes(',TRIM($B$4))'), 'income plan and actual match the period with TRIM', pva[6][1]);
}

section('pasted text');
{
  const r = parseText('GCash Transaction History\nDate and Time  Description  Reference No.  Debit  Credit  Balance\n2026-11-02 09:45 AM  Payment to MERALCO  5012345678902  3,412.55  17,837.45\n2026-11-15 05:20 PM  Received GCash from 0998***1100  5012345678909  4,000.00  21,837.45');
  eq(r.transactions.map((t) => [t.date, t.amount, t.flow]), [['2026-11-02', 3412.55, 'Out'], ['2026-11-15', 4000, 'In']], 'pasted GCash lines (direction from balance)');
}

// ---------------------------------------------------------------- sample statements
async function fixture(name, password) {
  const res = await fetch(`fixtures/${name}`);
  if (!res.ok) throw new Error(`${name} missing: run python tools/make_sample_pdfs.py`);
  const buf = await res.arrayBuffer();
  return parseDoc(await extractPdf(buf, password));
}
const rowsOf = (r) => r.transactions.map((t) => [t.date, t.description, t.amount, t.flow]);

async function samples() {
  section('GCash sample (password-protected)');
  const buf = await (await fetch('fixtures/sample-gcash.pdf')).arrayBuffer();
  try { await extractPdf(buf); ok(false, 'asks for a password'); } catch (e) { ok(e instanceof PasswordNeeded && !e.wrong, 'asks for a password'); }
  try { await extractPdf(buf, 'nope'); ok(false, 'rejects a wrong password'); } catch (e) { ok(e instanceof PasswordNeeded && e.wrong, 'rejects a wrong password'); }
  const g = await fixture('sample-gcash.pdf', 'delacruz4567');
  eq(g.source, 'gcash', 'detected as GCash');
  eq(g.transactions.length, 12, '12 transactions');
  eq(g.meta.reconciled, true, 'balances reconcile');
  eq(g.transactions.filter((t) => t.flow === 'In').map((t) => t.amount), [20000, 4000], 'money in: cash-in and received');
  eq(g.transactions[7].description, 'Transfer from 0917***4521 to 0918***2201', 'wrapped description is joined');
  eq(g.transactions[1].ref, '5012345678902', 'reference number kept');
  eq(g.transactions.filter((t) => t.warning || t.guessed).length, 0, 'no warnings');

  section('UnionBank sample');
  const u = await fixture('sample-unionbank.pdf');
  eq(u.source, 'unionbank', 'detected as UnionBank');
  eq(pick(u.meta, ['statementDate', 'dueDate', 'totalDue', 'minDue']), { statementDate: '2026-11-08', dueDate: '2026-11-25', totalDue: 14174.7, minDue: 850 }, 'statement summary');
  eq(rowsOf(u), [
    ['2026-10-09', 'GRAB FOOD MANILA', 456, 'Out'],
    ['2026-10-12', 'NETFLIX.COM LOS GATOS', 549, 'Out'],
    ['2026-10-15', 'S&R MEMBERSHIP SHOPPING ASEANA', 6812.3, 'Out'],
    ['2026-10-20', 'AGODA.COM SINGAPORE USD 52.10', 2912.4, 'Out'],
    ['2026-10-25', 'PAYMENT - THANK YOU', 15000, 'In'],
    ['2026-10-30', 'STARBUCKS BGC TAGUIG', 395, 'Out'],
    ['2026-11-02', 'CEBU PACIFIC AIR', 4250, 'Out'],
    ['2026-11-05', 'REFUND - CEBU PACIFIC AIR', 1200, 'In'],
  ], 'transactions, CR credits and the foreign-currency line');

  section('BDO sample (password-protected)');
  const b = await fixture('sample-bdo.pdf', 'bdotest1');
  eq(b.source, 'bdo', 'detected as BDO');
  eq(pick(b.meta, ['statementDate', 'dueDate', 'totalDue', 'minDue']), { statementDate: '2026-11-19', dueDate: '2026-12-14', totalDue: 25786.05, minDue: 1289.3 }, 'statement summary');
  eq(rowsOf(b), [
    ['2026-10-22', 'MERCURY DRUG CORP QC', 345.5, 'Out'],
    ['2026-11-05', 'SHOPEE PH', 1120, 'Out'],
    ['2026-11-13', 'PAYMENT - THANK YOU', 3000, 'In'],
    ['2026-11-19', 'FINANCE CHARGE', 1820.55, 'Out'],
  ], 'transactions, minus-sign payment, year from statement date');

  section('Metrobank sample');
  const m = await fixture('sample-metrobank.pdf');
  eq(m.source, 'metrobank', 'detected as Metrobank');
  eq(pick(m.meta, ['statementDate', 'dueDate', 'totalDue', 'minDue']), { statementDate: '2026-11-09', dueDate: '2026-11-30', totalDue: 12188, minDue: 609.4 }, 'summary laid out as label row + value row');
  eq(rowsOf(m), [
    ['2026-10-12', 'LAZADA PH', 1299, 'Out'],
    ['2026-10-26', 'PAYMENT RECEIVED', 2500, 'In'],
    ['2026-11-02', 'JOLLIBEE SM MEGAMALL', 389, 'Out'],
  ], 'transactions, parenthesised payment');

  section('matching across statements');
  const accounts = [
    { name: 'GCash', type: 'E-wallet', parser: 'gcash' }, { name: 'BDO Card', type: 'Credit card', parser: 'bdo' }, { name: 'Metrobank Card', type: 'Credit card', parser: 'metrobank' },
  ];
  const categories = categoriesFromHeaders(['💵 BDO Card Pay', '💵 Metrobank Card Pay'].map((text) => ({ text })));
  const all = [
    ...g.transactions.map((t) => ({ ...t, account: 'GCash', category: '' })),
    ...b.transactions.map((t) => ({ ...t, account: 'BDO Card', category: '' })),
    ...m.transactions.map((t) => ({ ...t, account: 'Metrobank Card', category: '' })),
  ];
  assignIds(all);
  const pairs = matchCardPayments(all, accounts, categories);
  eq(pairs.map((p) => [p.payer.date, p.card.date, p.card.account, p.payer.category]), [['2026-11-12', '2026-11-13', 'BDO Card', 'BDO Card Pay']], 'GCash → BDO payment matched; a month-apart Metrobank payment is not');
}

// Saving to the sheet, against a stand-in for the Sheets API (nothing leaves the page).
async function saving() {
  section('saving to the sheet');
  const real = { ...sheetsApi };
  const calls = [];
  const fake = ({ rows, rowCount }) => Object.assign(sheetsApi, {
    batchGet: async (id, ranges) => { calls.push(['get', ranges[0]]); return { valueRanges: [{ values: rows }] }; },
    meta: async () => ({ properties: { title: 'Test' }, sheets: [{ properties: { sheetId: 7, title: 'Transactions', gridProperties: { rowCount, columnCount: 16 } } }] }),
    batchUpdate: async (id, requests) => { calls.push(['grow', requests]); return {}; },
    update: async (id, range, values) => { calls.push(['put', range, values.length]); return {}; },
  });
  const txn = (n) => ({ date: '2026-12-01', account: 'GCash', description: `T${n}`, amount: 10, flow: 'Out', id: `id${n}` });
  try {
    // Rows 2–3 used, row 4 cleared, row 5 used: new rows go to 6, never into the gap.
    fake({ rows: [['a'], ['b'], [], ['c']], rowCount: 3000 });
    const store = new GoogleStore('test');
    const two = [txn(1), txn(2)];
    await store.appendTransactions(two);
    const put = calls.find((c) => c[0] === 'put');
    ok(put && /!A6:L7$/.test(put[1]) && !calls.some((c) => c[0] === 'grow'), 'writes below the last used row, skipping gaps', JSON.stringify(calls));
    eq(two.map((t) => t.row), [6, 7], 'remembers the rows it wrote');

    // An empty tab starts at row 2; a full one grows first, with dates and pesos formatted.
    calls.length = 0;
    fake({ rows: undefined, rowCount: 3000 });
    await new GoogleStore('test').appendTransactions([txn(3)]);
    ok(/!A2:L2$/.test(calls.find((c) => c[0] === 'put')?.[1] || ''), 'first transaction goes to row 2');
    calls.length = 0;
    fake({ rows: [['a'], ['b'], ['c'], ['d']], rowCount: 5 });
    await new GoogleStore('test').appendTransactions([txn(4), txn(5), txn(6)]);
    const grow = calls.find((c) => c[0] === 'grow')?.[1] || [];
    const dateFmt = grow.find((r) => r.repeatCell?.cell.userEnteredFormat.numberFormat.type === 'DATE')?.repeatCell.range;
    ok(grow[0]?.appendDimension?.length === 1003 && dateFmt?.startRowIndex === 5 && dateFmt?.endRowIndex === 1008, 'adds rows when the tab is full and formats them', JSON.stringify(grow.slice(0, 2)));
    ok(calls.findIndex((c) => c[0] === 'grow') < calls.findIndex((c) => c[0] === 'put') && /!A6:L8$/.test(calls.find((c) => c[0] === 'put')?.[1] || ''), 'grows before writing');
  } finally {
    Object.assign(sheetsApi, real);
  }
}

samples()
  .catch((e) => ok(false, 'sample statements', e.message))
  .then(() => saving())
  .catch((e) => ok(false, 'saving to the sheet', e.message))
  .finally(() => {
    const s = document.getElementById('summary');
    s.textContent = `${passed} passed, ${failed} failed`;
    s.className = `card ${failed ? 'fail' : 'pass'}`;
    document.title = `${failed ? '✗' : '✓'} ${passed}/${passed + failed} · Kuwenta tests`;
  });
