// In-browser checks. Open tests/index.html through the local server (python tools/serve.py).
import { parseDateAt, parseAmount, splitTail } from '../js/import/common.js';
import { periodLabel, parsePeriodLabel, periodRange } from '../js/periods.js';
import { merchantKey, patternFor, compileRules, matchRule, suggestFromHistory } from '../js/rules.js';
import { assignIds, matchCardPayments } from '../js/matcher.js';
import { effect } from '../js/budget.js';
import { categoriesFromHeaders, makeCategory, unusedPlanColumns } from '../js/categories.js';
import { extractPdf, PasswordNeeded } from '../js/import/pdf-text.js';
import { parseDoc, parseText } from '../js/import/index.js';
import { detectPlan, buildLayout } from '../js/google/schema.js';
import { parsePlanValues, GoogleStore } from '../js/google/store.js';
import { sheetsApi } from '../js/google/sheets-api.js';
import { serialFromISO, serialOf, timeFromSerial, momentOf, fmtWhen } from '../js/util.js';
import {
  walletState, moneyOnHand, expectedAt, timeByHand, timeBetween, otherSideRows, moveRows, sidesOf, otherWallet,
  suggestMove, asksForWallet, guessArrived, matchByHand, missingFee, fixFromStatement,
} from '../js/wallets.js';
import { makeDemo } from '../js/demo/data.js';
import { loggerTests } from './logger.js';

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

eq(['2026-11-02 09:45 AM Pay', 'Nov 2, 2026 12:05 AM Pay', '11/02/2026 21:30 Pay', '2026-11-02 Pay'].map((x) => parseDateAt(x).time), ['09:45', '00:05', '21:30', ''], 'time after a date');
eq(['00:00', '00:01', '15:05', '23:59'].map((time) => timeFromSerial(serialOf({ date: '2026-12-13', time }))), ['', '00:01', '15:05', '23:59'], 'times survive a round trip through the sheet');
eq(fmtWhen({ date: '2026-12-13', time: '15:05' }), 'Dec 13, 2026, 3:05 PM', 'date and time for people');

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
  const sent = { flow: 'Out', account: 'GCash', date: '2026-11-07' };
  const people = [{ ...sent, description: 'Transfer from 09170004521 to 09180002201', category: 'Family' }, { ...sent, description: 'Payment to 7 Eleven Sample Road 2', category: 'Groceries' }];
  eq(['Transfer from 09170004521 to 09180002201', 'Transfer from 09170004521 to 09190003302', 'Payment to 7 Eleven', 'Payment to New Cafe'].map((description) => suggestFromHistory({ ...sent, description }, people)?.category),
    ['Family', undefined, 'Groceries', undefined], 'the same person, another person, another branch, another shop');
  const patterns = ['Payment to 7 Eleven Sample Road 2', 'Transfer from 09170004521 to 09180002201 Payment to Sample Cafe', 'Payment to 20261213 Sample Cafe', 'Payment to The Sample Cafe', 'SAMPLE GRILL MAKATI BRANCH 12/05'];
  eq(patterns.map(patternFor), ['PAYMENT TO 7 ELEVEN SAMPLE', 'TRANSFER FROM 09170004521 TO 09180002201', 'PAYMENT TO 20261213 SAMPLE CAFE', 'PAYMENT TO THE SAMPLE CAFE', 'SAMPLE GRILL'], 'a new rule is never only "PAYMENT TO" or "TRANSFER FROM"');
  ok(patterns.every((d) => matchRule({ description: d, flow: 'Out' }, compileRules([{ text: patternFor(d), category: 'x' }]))), 'and always matches the line it was made from');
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

section('wallets');
{
  const CATS = categoriesFromHeaders(['📅 Pay Period', '💳 Groceries'].map((t) => ({ text: t })));
  const accounts = [
    { name: 'GCash', type: 'E-wallet', parser: 'gcash' }, { name: 'Cash', type: 'Cash', parser: 'manual' },
    { name: 'BDO Savings', type: 'Bank', parser: 'manual' }, { name: 'BDO Card', type: 'Credit card', parser: 'bdo' },
  ];
  let n = 0;
  const tx = (date, time, account, amount, flow, rest = {}) => ({ id: `t${++n}`, date, time, account, amount, flow, description: 'x', category: '', matchId: '', source: 'GCash history', ...rest });
  const count = (date, time, account, amount) => ({ id: `c${++n}`, date, time, account, amount });
  const make = (transactions, checks = []) => ({ accounts, categories: CATS, transactions, checks });
  const state = (data, name) => walletState(data, accounts.find((a) => a.name === name));

  let data = make([
    tx('2026-12-10', '', 'GCash', 999, 'Out'), // before the first count: already in it
    tx('2026-12-13', '16:44', 'GCash', 50, 'Out'), // the same minute: in it too
    tx('2026-12-13', '16:45', 'GCash', 100, 'Out'),
    tx('2026-12-14', '09:00', 'GCash', 500, 'In'),
    tx('2026-12-14', '10:00', 'GCash', 70, 'Out', { category: 'Ignore' }),
    tx('2026-12-15', '', 'Cash', 20, 'Out'),
  ], [count('2026-12-13', '16:44', 'GCash', 5000)]);
  eq(state(data, 'GCash').balance, 5400, 'balance = last count + what was recorded after it');
  eq([state(data, 'Cash').balance, moneyOnHand(data).total], [null, 5400], 'a wallet never counted has no balance and adds nothing');
  eq(moneyOnHand(data).states.map((s) => s.account.name), ['GCash', 'Cash', 'BDO Savings'], 'cards are not wallets');

  data.checks.push(count('2026-12-15', '20:00', 'GCash', 5250));
  eq(pick(state(data, 'GCash').last, ['expected', 'diff']), { expected: 5400, diff: -150 }, 'the next count shows what was not recorded');
  eq(moneyOnHand(data).differences.map((d) => [d.account.name, d.diff]), [['GCash', -150]], 'differences to explain');
  data.transactions.push(tx('2026-12-15', timeBetween('2026-12-15', data.checks[0], data.checks[1]), 'GCash', 150, 'Out'));
  eq([state(data, 'GCash').last.diff, state(data, 'GCash').balance], [0, 5250], 'explaining it closes the gap and keeps the counted balance');
  eq(expectedAt(data, 'GCash', momentOf({ date: '2026-12-13', time: '16:00' })), null, 'nothing to expect before the first count');

  eq([timeByHand('2026-12-01', [count('2026-12-01', '15:05', 'Cash', 1)], true), timeByHand('2026-12-01', [count('2026-12-01', '15:05', 'Cash', 1)], false), timeByHand('2026-12-01', [], false)], ['15:05', '15:06', ''],
    'typed-in lines land before or after a count on the same day');

  // A statement line that went to another wallet
  const atm = tx('2026-12-14', '12:00', 'GCash', 1018, 'Out', { description: 'ATM Withdrawal' });
  const sides = otherSideRows(atm, 'Cash', { other: 1000, categories: CATS });
  eq(sides.map((r) => [r.account, r.amount, r.flow, r.category]), [['Cash', 1018, 'In', 'Transfer (own accounts)'], ['Cash', 18, 'Out', 'Fees & Interest']], 'withdrawal with a fee: the cash side and the fee');
  eq(sides.map((r) => r.id), otherSideRows(atm, 'Cash', { other: 1000, categories: CATS }).map((r) => r.id), 'the other side has the same ids when tried again');
  atm.matchId = sides[0].matchId;
  atm.category = sides[0].category;
  data = make([atm, ...sides], [count('2026-12-13', '', 'GCash', 5000), count('2026-12-13', '', 'Cash', 200)]);
  eq([state(data, 'GCash').balance, state(data, 'Cash').balance], [3982, 1200], 'GCash drops by the whole amount, cash rises by what the ATM gave');
  eq([sidesOf(atm, data.transactions).length, otherWallet(atm, data.transactions), otherWallet(sides[0], data.transactions)], [2, 'Cash', 'GCash'], 'both sides know each other');
  eq(data.transactions.reduce((s, t) => s + effect(t, CATS.find((c) => c.name === t.category)?.kind), 0), 18, 'only the fee counts as spending');

  // GCash to the bank, then the bank's ATM to cash, both typed in
  const toBank = moveRows({ date: '2026-12-14', time: '08:00', from: 'GCash', to: 'BDO Savings', amount: 2000, fee: 15, categories: CATS }, 'a');
  const toCash = moveRows({ date: '2026-12-14', time: '09:00', from: 'BDO Savings', to: 'Cash', amount: 1500, categories: CATS }, 'b');
  data = make([...toBank, ...toCash], [count('2026-12-13', '', 'GCash', 5000), count('2026-12-13', '', 'BDO Savings', 100), count('2026-12-13', '', 'Cash', 0)]);
  eq(moneyOnHand(data).states.map((s) => s.balance), [2985, 1500, 600], 'GCash → bank → cash');
  eq(moneyOnHand(data).total, 5085, 'the total only drops by the fee');

  // Importing a statement after typing a move in
  const line = (date, amount, rest = {}) => ({ account: 'GCash', date, time: '07:58', amount, flow: 'Out', description: 'Bank transfer', ...rest });
  const all = line('2026-12-14', 2015), part = line('2026-12-14', 2000), fee = line('2026-12-14', 15), other = line('2026-12-14', 2000, { flow: 'In' }), late = line('2026-12-18', 2015);
  const twins = (lines, rows) => { const m = matchByHand(lines, rows); return lines.map((l) => (m.has(l) ? [m.get(l).rows.length, m.get(l).fee] : null)); };
  eq(twins([all], data.transactions), [[2, 0]], 'amount and fee as one statement line are recognised');
  eq(twins([part, fee], data.transactions), [[1, 0], [1, 0]], 'amount and fee as two lines are recognised');
  eq(twins([other, late, { ...all, account: 'BDO Card' }], data.transactions), [null, null, null], 'other direction, too late or other account: not the same');
  eq(twins([part, { ...part }], data.transactions), [[1, 0], null], 'one move stands for one line only');
  const noFee = moveRows({ date: '2026-12-13', from: 'GCash', to: 'Cash', amount: 1000, categories: CATS }, 'c');
  const atm2 = line('2026-12-14', 1018, { description: 'ATM Withdrawal' });
  eq(twins([atm2], noFee), [[1, 18]], 'a move typed without its fee still matches, and the fee is found');
  eq(twins([line('2026-12-14', 1200)], noFee), [null], 'a bigger gap is something else');
  eq(twins([line('2026-12-15', 1000), line('2026-12-13', 1000)], noFee), [null, [1, 0]], 'the closest day wins');
  eq(pick(missingFee(noFee[0], 18, atm2, CATS), ['date', 'time', 'account', 'amount', 'flow', 'category', 'matchId']),
    { date: '2026-12-14', time: '07:58', account: 'GCash', amount: 18, flow: 'Out', category: 'Fees & Interest', matchId: noFee[0].matchId }, 'the fee row it adds');

  // Suggestions
  const counted = [count('2026-12-13', '', 'Cash', 100), count('2026-12-13', '', 'BDO Savings', 100)];
  const guess = (rest, rows = []) => pick(suggestMove(tx('2026-12-14', '', 'GCash', 1000, 'Out', rest), make(rows, counted)), ['wallet', 'early']);
  eq(guess({ description: 'ATM Withdrawal' }), { wallet: 'Cash', early: false }, 'a withdrawal suggests cash');
  eq(guess({ description: 'Transfer to BDO account' }), { wallet: 'BDO Savings', early: false }, 'a bank transfer suggests that bank');
  eq([guess({ description: 'Bills Payment to BDO Credit Card' }), guess({ description: 'Payment to SM' })], [{}, {}], 'card payments and shops suggest no wallet');
  eq(guess({ description: 'ATM Withdrawal', date: '2026-12-01' }), { wallet: 'Cash', early: true }, 'a withdrawal from before the first count is early');
  const seen = tx('2026-12-13', '10:00', 'GCash', 500, 'Out', { description: 'Send Money to 0917***4521', matchId: 'Wabc' });
  eq(guess({ description: 'Send Money to 0917***4521' }, [seen, tx('2026-12-13', '10:00', 'BDO Savings', 500, 'In', { matchId: 'Wabc', source: 'Other side of a transfer' })]), { wallet: 'BDO Savings', early: false }, 'the same wallet as last time');
  const withdrawal = tx('2026-12-14', '', 'GCash', 1000, 'Out', { description: 'ATM Withdrawal' });
  eq([asksForWallet(withdrawal, 'Transfer (own accounts)', make([], counted)), asksForWallet(withdrawal, 'Groceries', make([], counted)), asksForWallet(withdrawal, 'Transfer (own accounts)', make([]))], [true, false, false],
    'a transfer rule waits for you to say which wallet');
  eq([1018, 5015, 1000, 1250, 60].map(guessArrived), [1000, 5000, 1000, 1250, 60], 'guessing the amount without a fee');

  // The demo adds up the way its page says
  eq(moneyOnHand(makeDemo()).states.map((s) => s.balance), [5398.2, 1300, 4000], 'demo balances');
}

section('new categories');
{
  const header = ['📅 Pay Period', '💳 Groceries', '🔒 Cash Needed', '💵 Wedding', '💵 Car Loan'];
  const data = { categories: categoriesFromHeaders([{ text: '💳 Groceries' }]), plan: { header } };
  eq(unusedPlanColumns(data).map((c) => c.name), ['Wedding', 'Car Loan'], 'plan columns without a category are offered');
  eq(makeCategory(' wedding ', 'Expense', data), { name: 'Wedding', kind: 'Expense', group: 'Cash', planHeader: '💵 Wedding', notes: '' }, 'one named like a plan column is linked to it');
  eq(makeCategory('=Gifts  for family', 'Expense', data), { name: 'Gifts for family', kind: 'Expense', group: 'Other', planHeader: '', notes: '' }, 'a new one is cleaned up and never starts like a formula');
  const values = [header, ["Dec 1st Half '26", 1, 2, 3, 4], ["Dec 2nd Half '26", 1, 2, 5, 4]];
  const wedding = makeCategory('Wedding', 'Expense', data);
  eq(parsePlanValues(values, 8, [...data.categories, wedding]).byPeriod.get("Dec 2nd Half '26").get('Wedding'), 5, 'and its planned amounts are read');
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

{
  // The Wallets tab: balances are formulas over the same rows the app uses.
  const rows = [['📅 Pay Period', '💳 Groceries', 'Total'], ["Dec 1st Half '26", '1', '2'], ["Dec 2nd Half '26", '1', '2']];
  const plan = detectPlan('Plan', rows);
  const layout = (current) => buildLayout({ plan, categories: categoriesFromHeaders(plan.headers), accounts: [{ name: 'GCash', type: 'E-wallet', parser: 'gcash' }], rules: [], cutoff: 15, current });
  const L = layout("Dec 1st Half '26");
  const w = L.walletsValues.values;
  eq([L.walletsValues.range, w.length, L.checksHeader.range], ["'Wallets'!A1:F17", 17, "'Wallets'!A19:E20"], 'balances sit above the list of counts');
  eq(w[16].slice(0, 2), ['Money on hand', '=SUM(B5:B16)'], 'total of the balances');
  ok(/FILTER\('App Settings'!\$A\$9:\$A/.test(w[4][0]) && /SEARCH\("card"/.test(w[4][0]), 'wallets come from the accounts, without cards', w[4][0]);
  ok(w[4][4].includes(`'Transactions'!$E$2:$E,"In"`) && w[4][4].includes('">"&($C5+0.00001)'), 'money in is what came after the last count', w[4][4]);
  ok(/^=IF\(ISNUMBER\(\$C5\),SUMIFS\([^]+\)-SUMIFS\([^]+'Transactions'!\$F\$2:\$F,"Ignore"\),\)$/.test(w[4][4]) && !w[4][4].includes('<>'), 'without the ignored lines, and with the ones that have no category yet', w[4][4]);
  eq(w.slice(5, 16).map((r) => r[0]), Array(11).fill(''), 'room below for the wallets to spill into');
  eq([L.pvaValues.values[3][1], layout(null).pvaValues.values[3][1]], ['', null], 'a rebuild can leave the chosen pay period alone');
}

section('pasted text');
{
  const r = parseText('GCash Transaction History\nDate and Time  Description  Reference No.  Debit  Credit  Balance\n2026-11-02 09:45 AM  Payment to MERALCO  5012345678902  3,412.55  17,837.45\n2026-11-15 05:20 PM  Received GCash from 0998***1100  5012345678909  4,000.00  21,837.45');
  eq(r.transactions.map((t) => [t.date, t.amount, t.flow]), [['2026-11-02', 3412.55, 'Out'], ['2026-11-15', 4000, 'In']], 'pasted GCash lines (direction from balance)');
  eq([r.transactions.map((t) => t.time), r.meta.closing], [['09:45', '17:20'], { date: '2026-11-15', time: '17:20', amount: 21837.45 }], 'their times, and the balance after the newest line');
  const atm = parseText('GCash Transaction History\nDate and Time  Description  Reference No.  Debit  Credit  Balance\n2026-12-12 10:00 AM  ATM Withdrawal  6012345678901  1,018.00  4,380.20\n2026-12-12 03:00 PM  Payment to MERALCO  6012345678902  500.00  3,880.20');
  eq(atm.transactions.map((t) => [t.amount, t.flow, Boolean(t.guessed)]), [[1018, 'Out', true], [500, 'Out', false]], 'pasted lines never guess the direction from text positions');
  const down = parseText('GCash Transaction History\nDate and Time  Description  Reference No.  Debit  Credit  Balance\n2026-11-15 05:20 PM  Received GCash from 0998***1100  5012345678909  4,000.00  21,837.45\n2026-11-02 09:45 AM  Payment to MERALCO  5012345678902  3,412.55  17,837.45');
  eq(down.meta.closing, { date: '2026-11-15', time: '17:20', amount: 21837.45 }, 'also when the newest line comes first');
}

section('GCash descriptions on two lines');
{
  // [height on the page, text]: GCash prints the date line halfway up a two-line description.
  const HEAD = 'Date and Time Description Reference No. Debit Credit Balance';
  const read = (rows) => parseDoc({ text: rows.map((r) => r[1]).join('\n'), lines: rows.map(([y, text]) => ({ y, text, items: null })) }, 'gcash');
  const names = (r) => r.transactions.map((t) => t.description);
  const r = read([
    [700, HEAD], [684, 'STARTING BALANCE 5,000.00'],
    [661, 'Transfer from 0917***4521 to'], [655, '2026-11-20 08:00 AM 5012345678901 100.00 4,900.00'], [649, '0918***2201'],
    [626, 'Payment to CORNER BAKERY AND'], [620, '2026-11-20 09:00 AM 5012345678902 200.00 4,700.00'], [614, 'CAFE SUPPLIES'],
    [585, '2026-11-20 10:00 AM Payment to MERALCO 5012345678903 300.00 4,400.00'],
    [556, 'Sent GCash to GOTYME BANK with'], [550, '2026-11-20 11:00 AM 5012345678904 400.00 4,000.00'], [544, 'account ending in 1234'],
    [60, 'Page 1 of 2'],
    [-9300, 'Transfer from 0917***4521 to'], [-9306, '2026-11-20 01:00 PM 5012345678905 500.00 3,500.00'], [-9312, '0998***1100'],
    [-9335, 'ENDING BALANCE 3,500.00'],
  ]);
  eq(names(r), [
    'Transfer from 0917***4521 to 0918***2201', 'Payment to CORNER BAKERY AND CAFE SUPPLIES', 'Payment to MERALCO',
    'Sent GCash to GOTYME BANK with account ending in 1234', 'Transfer from 0917***4521 to 0998***1100',
  ], 'each line goes to its own payment, also after the header and on the next page');
  eq([r.transactions.map((t) => t.flow), r.meta.reconciled, r.skipped], [Array(5).fill('Out'), true, []], 'amounts and balances are untouched');
  eq(names(read([
    [700, HEAD],
    [667, 'Payment to A SHOP WITH A VERY'], [655, '2026-11-20 08:00 AM LONG NAME THAT NEEDS 5012345678901 100.00 4,900.00'], [643, 'THREE LINES'],
    [620, '2026-11-20 09:00 AM Transfer from 0917***4521 to 5012345678902 200.00 4,700.00'], [609, '0918***2201'],
    [590, '2026-11-20 10:00 AM Buy Load 5012345678903 50.00 4,650.00'],
  ])), ['Payment to A SHOP WITH A VERY LONG NAME THAT NEEDS THREE LINES', 'Transfer from 0917***4521 to 0918***2201', 'Buy Load'], 'three lines, and a layout that starts on the date line');
  const pasted = (lines) => names(parseText([`GCash Transaction History`, HEAD, ...lines].join('\n')));
  eq(pasted(['Transfer from 0917***4521 to', '2026-11-20 08:00 AM 5012345678901 100.00 4,900.00', '0918***2201', 'Payment to CORNER BAKERY AND', '2026-11-20 09:00 AM 5012345678902 200.00 4,700.00', 'CAFE SUPPLIES']),
    ['Transfer from 0917***4521 to 0918***2201', 'Payment to CORNER BAKERY AND CAFE SUPPLIES'], 'pasted text has no positions, and still no payment is left without a name');
  eq(pasted(['2026-11-20 08:00 AM Transfer from 0917***4521 to 5012345678901 100.00 4,900.00', '0918***2201', '2026-11-20 09:00 AM Payment to MERALCO 5012345678902 200.00 4,700.00']),
    ['Transfer from 0917***4521 to 0918***2201', 'Payment to MERALCO'], 'pasted text that wraps after the date line');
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
  ok(g.transactions.every((t) => /^\d\d:\d\d$/.test(t.time)), 'every line has a time');
  eq(g.meta.closing?.amount, g.meta.endBalance, 'closing balance');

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

    // Counts go below their own header; removing one empties its row and leaves the rest alone.
    const walletsTab = { properties: { title: 'Test' }, sheets: [{ properties: { sheetId: 9, title: 'Wallets', gridProperties: { rowCount: 1000, columnCount: 8 } } }] };
    const writes = [];
    Object.assign(sheetsApi, {
      batchGet: async (id, ranges) => ({ valueRanges: ranges.map((r) => ({ values: /!E/.test(r) ? [['C1'], ['C2'], ['C3']] : [['a'], ['b'], ['c']] })) }),
      meta: async () => walletsTab,
      update: async (id, range, values) => { writes.push([range, values]); return {}; },
      batchClear: async (id, ranges) => { writes.push(['clear', ranges]); return {}; },
      batchUpdateValues: async (id, updates) => { writes.push(['cells', updates.map((u) => [u.range, u.values[0][0]])]); return {}; },
    });
    const s3 = new GoogleStore('test');
    await s3.addChecks([{ id: 'C4', date: '2026-12-13', time: '12:00', account: 'GCash', amount: 5000.5, note: '' }]);
    eq(writes[0], ["'Wallets'!A24:E24", [[serialFromISO('2026-12-13') + 0.5, 'GCash', 5000.5, '', 'C4']]], 'a count goes below the earlier ones, with its time');
    await s3.removeChecks(['C2']);
    eq(writes[1], ['clear', ["'Wallets'!A22:E22"]], 'removing a count empties only its row');

    // Every row of the Rules tab has a checkbox, so each one comes back with FALSE in it.
    writes.length = 0;
    Object.assign(sheetsApi, {
      batchGet: async () => ({ valueRanges: [{ values: [['MERALCO', 'contains', '', 'Out', 'Electricity', '', true], ['NETFLIX', 'contains', '', 'Out', 'Bills', '', false], ...Array(997).fill(['', '', '', '', '', '', false])] }] }),
      meta: async () => ({ properties: { title: 'Test' }, sheets: [{ properties: { sheetId: 5, title: 'Rules', gridProperties: { rowCount: 1000, columnCount: 9 } } }] }),
      batchUpdate: async () => { writes.push(['grow']); return {}; },
    });
    await s3.appendRules([{ text: 'ANGKAS', flow: 'Out', category: 'Groceries' }]);
    eq([writes.length, writes[0][0], writes[0][1][0].slice(0, 5)], [1, "'Rules'!A4:I4", ['ANGKAS', 'contains', '', 'Out', 'Groceries']], 'a new rule goes right below the last one, also when that one is switched off');

    // A line recorded by hand can take its statement's date and time.
    writes.length = 0;
    Object.assign(sheetsApi, { batchGet: async () => ({ valueRanges: [{ values: [['Ta'], ['Tb']] }] }) });
    await s3.updateTransactions([{ id: 'Tb', date: '2026-12-14', time: '06:00' }, { id: 'Ta', category: 'Groceries' }]);
    eq(writes[0][1], [["'Transactions'!A3", serialFromISO('2026-12-14') + 0.25], ["'Transactions'!F2", 'Groceries']], 'updates only the cells that changed');
    await s3.updateTransactions([{ id: 'Ta', ...fixFromStatement({ amount: 1000, description: 'Payment to unknown shop' }, { amount: 1010, description: 'Payment to SM' }) }]);
    eq(writes[1][1], [["'Transactions'!C2", 'Payment to SM'], ["'Transactions'!D2", 1010]], 'a line logged by the phone can take its amount and its shop');
    await s3.removeTransactions(['Ta']);
    eq(writes[2], ['clear', ["'Transactions'!A2:L2"]], 'removing a transaction empties its row but not the formulas beside it');
  } finally {
    Object.assign(sheetsApi, real);
  }
}

// Connecting, upgrading and rebuilding, against a small spreadsheet kept in memory.
async function upgrading() {
  section('adding the Wallets tab to a sheet that has none');
  const real = { ...sheetsApi };
  const plan = [['📅 Pay Period', '💰 Salary', '💳 Groceries', '💵 Wedding'], ["Dec 1st Half '26", 60000, 8000, 500], ["Dec 2nd Half '26", 25000, 0, 700]];
  const tabs = new Map(); // title -> { id, rows, cols, cells: Map('r,c' -> value), charts }
  let nextId = 1;
  const addTab = (title, rows, cols, values = []) => {
    const t = { id: nextId++, rows, cols, cells: new Map(), charts: [] };
    values.forEach((row, r) => row.forEach((v, c) => { if (v !== '') t.cells.set(`${r},${c}`, v); }));
    tabs.set(title, t);
  };
  const colIndex = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const locate = (range) => {
    const m = /^'(.+)'!([A-Z]+)(\d+)(?::([A-Z]+)(\d+)?)?$/.exec(range);
    if (!m || !tabs.has(m[1])) throw new Error(`bad range ${range}`);
    const tab = tabs.get(m[1]);
    const [c0, r0] = [colIndex(m[2]), Number(m[3]) - 1];
    return { tab, title: m[1], r0, c0, r1: m[4] ? (m[5] ? Number(m[5]) - 1 : tab.rows - 1) : r0, c1: m[4] ? colIndex(m[4]) : c0 };
  };
  const put = ({ range, values }) => {
    const { tab, r0, c0, r1, c1 } = locate(range);
    values.forEach((row, i) => row.forEach((v, j) => {
      if (r0 + i > r1 || c0 + j > c1 || r0 + i >= tab.rows || c0 + j >= tab.cols) throw new Error(`${range}: outside the tab or range`);
      if (v === null) return;
      if (v === '') tab.cells.delete(`${r0 + i},${c0 + j}`); else tab.cells.set(`${r0 + i},${c0 + j}`, v);
    }));
  };
  const read = (range) => {
    const { tab, r0, c0, r1, c1 } = locate(range);
    const out = [];
    for (let r = r0; r <= Math.min(r1, tab.rows - 1); r++) {
      const row = [];
      for (let c = c0; c <= Math.min(c1, tab.cols - 1); c++) row.push(tab.cells.get(`${r},${c}`) ?? '');
      while (row.length && row[row.length - 1] === '') row.pop();
      out.push(row);
    }
    while (out.length && !out[out.length - 1].length) out.pop();
    return out;
  };
  const cell = (title, a1) => read(`'${title}'!${a1}`)[0]?.[0] ?? '';
  const requests = [];
  let failNext = '';
  Object.assign(sheetsApi, {
    meta: async () => ({ properties: { title: 'Mine' }, sheets: [...tabs].map(([title, t]) => ({ properties: { title, sheetId: t.id, sheetType: 'GRID', gridProperties: { rowCount: t.rows, columnCount: t.cols } }, charts: t.charts })) }),
    batchGet: async (id, ranges) => ({ valueRanges: ranges.map((range) => {
      const { tab, r0, r1, c1 } = locate(range);
      if (r0 >= tab.rows || r1 >= tab.rows || c1 >= tab.cols) throw new Error(`Range (${range}) exceeds grid limits`); // as the real API does
      return { values: read(range) };
    }) }),
    batchUpdateValues: async (id, updates) => { if (failNext === 'values') { failNext = ''; throw new Error('offline'); } updates.forEach(put); return {}; },
    update: async (id, range, values) => { put({ range, values }); return {}; },
    batchClear: async (id, ranges) => {
      for (const r of ranges) {
        const { tab, r0, c0, r1, c1 } = locate(r);
        for (const key of [...tab.cells.keys()]) { const [y, x] = key.split(',').map(Number); if (y >= r0 && y <= r1 && x >= c0 && x <= c1) tab.cells.delete(key); }
      }
      return {};
    },
    batchUpdate: async (id, list) => {
      if (failNext === 'looks' && list.some((r) => r.repeatCell)) { failNext = ''; throw new Error('offline'); }
      for (const r of list) {
        requests.push(r);
        if (r.addSheet) { const p = r.addSheet.properties; addTab(p.title, p.gridProperties.rowCount, p.gridProperties.columnCount); }
        const size = r.updateSheetProperties?.properties;
        if (size) { const t = [...tabs.values()].find((x) => x.id === size.sheetId); t.rows = size.gridProperties.rowCount; t.cols = size.gridProperties.columnCount; }
        if (r.addChart) { const at = r.addChart.chart.position.overlayPosition.anchorCell.sheetId; [...tabs.values()].find((x) => x.id === at).charts.push({ chartId: 77, spec: r.addChart.chart.spec }); }
      }
      return {};
    },
  });
  try {
    addTab('My Plan', 50, 10, plan);
    const store = new GoogleStore('test');
    const found = (await store.inspect()).plans[0];
    const categories = categoriesFromHeaders(found.headers).filter((c) => c.name !== 'Wedding');
    const accounts = [{ name: 'GCash', type: 'E-wallet', parser: 'gcash' }, { name: 'Cash', type: 'Cash', parser: 'manual' }, { name: 'Visa', type: 'Credit card', parser: 'card' }];
    await store.setup({ plan: found, categories, accounts, rules: [], cutoff: 15, current: "Dec 1st Half '26" });
    const planBefore = JSON.stringify(read("'My Plan'!A1:J50"));

    // Make it look like it was connected before wallets existed, with one transaction.
    tabs.delete('Wallets');
    put({ range: "'App Settings'!B6", values: [[1]] });
    await store.fetchMeta();
    await store.appendTransactions([{ id: 'T1', date: '2026-12-14', time: '10:30', account: 'GCash', description: 'Coffee', amount: 120, flow: 'Out', category: 'Groceries' }]);
    put({ range: "'Plan vs Actual'!B4", values: [["Dec 2nd Half '26"]] });
    let d = await store.load();
    eq([d.hasWallets, d.checks, d.transactions.map((t) => [t.date, t.time])], [false, [], [['2026-12-14', '10:30']]], 'a sheet without the tab still opens, and times are kept');

    await store.rebuild({ keepPeriod: true });
    d = await store.load();
    eq([d.hasWallets, d.settings.schemaVersion, d.transactions.length, cell('Plan vs Actual', 'B4')], [true, 2, 1, "Dec 2nd Half '26"], 'the tab is added; transactions and the chosen period stay');
    eq(JSON.stringify(read("'My Plan'!A1:J50")), planBefore, 'the plan tab is never written to');
    eq([read("'Wallets'!A20:E20")[0], cell('Wallets', 'A17')], [['Counted on', 'Wallet', 'Counted', 'Note', 'ID'], 'Money on hand'], 'it has balances and an empty list of counts');

    await store.addChecks([{ id: 'C1', date: '2026-12-13', time: '16:44', account: 'GCash', amount: 5000, note: '' }, { id: 'C2', date: '2026-12-13', time: '16:44', account: 'Cash', amount: 1200, note: '' }]);
    put({ range: "'Wallets'!A23:C23", values: [['2026-12-14 8:00 PM', 'Cash', '1,150.00']] }); // typed straight into the sheet
    await store.addAccount({ name: 'BDO Savings', type: 'Bank', parser: 'manual' });
    d = await store.load();
    eq(d.checks.map((c) => [c.id, c.date, c.time, c.account, c.amount]), [['C1', '2026-12-13', '16:44', 'GCash', 5000], ['C2', '2026-12-13', '16:44', 'Cash', 1200], ['K23', '2026-12-14', '20:00', 'Cash', 1150]], 'counts are read back, also ones typed in the sheet');
    eq(moneyOnHand(d).states.map((s) => [s.account.name, s.balance]), [['GCash', 4880], ['Cash', 1150], ['BDO Savings', null]], 'balances from the sheet, with the added wallet');

    // A new category, and later a plan column with its name
    await store.addCategory({ name: 'Wedding', kind: 'Expense', group: 'Other', planHeader: '', notes: '' });
    await store.rebuild({ keepPeriod: true });
    d = await store.load();
    eq([d.categories.find((c) => c.name === 'Wedding')?.planHeader, d.plan.byPeriod.get("Dec 2nd Half '26").get('Wedding')], ['💵 Wedding', 700], 'a category with the name of a plan column is linked to it');
    eq(d.checks.length, 3, 'a rebuild keeps the counts');
    ok(read("'My Plan Actuals'!A8:Z8")[0].includes('Wedding'), 'the new category has a column in the actuals');
    ok(requests.some((r) => r.updateChartSpec?.chartId === 77), 'and the chart is updated, not added again');
    eq(requests.filter((r) => r.addChart).length, 1, 'one chart only');

    // Fewer categories than before: the old columns and rows are wiped.
    const wide = read("'My Plan Actuals'!A8:Z8")[0].length;
    const lastRow = 1 + d.categories.length;
    put({ range: `'Categories'!A${lastRow}:E${lastRow}`, values: [['', '', '', '', '']] });
    await store.rebuild({ keepPeriod: true });
    eq(read("'My Plan Actuals'!A8:Z8")[0].length, wide - 1, 'a removed category leaves no old column behind');

    // An interrupted rebuild keeps the figures, and a Wallets tab of your own is left alone.
    failNext = 'values';
    let failed = '';
    try { await store.rebuild(); } catch (e) { failed = e.message; }
    ok(failed === 'offline' && cell('My Plan Actuals', 'A8') === 'Pay Period', 'an interrupted rebuild leaves the old formulas in place');
    tabs.delete('Wallets');
    failNext = 'looks';
    try { await store.rebuild(); } catch (e) { failed = e.message; }
    await store.fetchMeta();
    const halfway = [tabs.has('Wallets'), (await store.load()).hasWallets];
    const seen = requests.length;
    await store.rebuild();
    const dates = requests.slice(seen).some((r) => r.repeatCell?.range.sheetId === tabs.get('Wallets').id && r.repeatCell.cell.userEnteredFormat.numberFormat?.type === 'DATE_TIME');
    eq([...halfway, (await store.load()).hasWallets, dates], [true, false, true, true], 'an upgrade that was cut off halfway can be finished');
    for (const [rows, cols] of [[12, 3], [1000, 26]]) {
      tabs.delete('Wallets');
      addTab('Wallets', rows, cols, [['My own wallet list'], ['Leather', 500]]);
      failed = '';
      try { await store.rebuild(); } catch (e) { failed = e.message; }
      ok(/already has a tab of its own/.test(failed) && cell('Wallets', 'B2') === 500 && !(await store.load()).hasWallets, `never writes into a Wallets tab that is not its own (${rows} rows)`, failed);
    }
  } finally {
    Object.assign(sheetsApi, real);
  }
}

samples()
  .catch((e) => ok(false, 'sample statements', e.message))
  .then(() => saving())
  .catch((e) => ok(false, 'saving to the sheet', e.message))
  .then(() => upgrading())
  .catch((e) => ok(false, 'adding the Wallets tab', e.message))
  .then(() => loggerTests({ ok, eq, section }))
  .catch((e) => ok(false, 'payment logger', e.stack || e.message))
  .finally(() => {
    const s = document.getElementById('summary');
    s.textContent = `${passed} passed, ${failed} failed`;
    s.className = `card ${failed ? 'fail' : 'pass'}`;
    document.title = `${failed ? '✗' : '✓'} ${passed}/${passed + failed} · Kuwenta tests`;
  });
