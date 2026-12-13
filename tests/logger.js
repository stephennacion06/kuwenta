// The payment logger (logger/logger.js, a Google Apps Script) against a stand-in for Google's
// services, then read back with the app's own code. Every name, number and amount is made up;
// the GCash sentences follow text messages it has sent before, the card ones are guesses.
// Nothing leaves the page.
/* global doPost, doGet, setup, tryIt, normDesc_, shortHash_, merchantKey_, suggest_, compileRules_, matchRule_, ruleLabel_, halfOf_, halfKey_, effect_, peso_ */
import { normDesc, shortHash, serialOf } from '../js/util.js';
import { periodLabel, periodRange } from '../js/periods.js';
import { merchantKey, compileRules, matchRule, ruleLabel, suggestFromHistory } from '../js/rules.js';
import { assignIds } from '../js/matcher.js';
import { computeActuals, planFor, effect } from '../js/budget.js';
import { categoriesFromHeaders } from '../js/categories.js';
import { detectPlan, buildLayout } from '../js/google/schema.js';
import { GoogleStore } from '../js/google/store.js';
import { sheetsApi } from '../js/google/sheets-api.js';
import { matchByHand, isFromPhone, fixFromStatement } from '../js/wallets.js';

const OWN = '09170004521', OTHER = '09180002201';
const KEY = 'abcd1234abcd1234abcd1234';
const NOW = '2026-12-13T15:06:00+08:00';

// ---------------------------------------------------------------- a stand-in for Google

const colNumber = (letters) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

// What Sheets makes of a value that a script sets: an apostrophe keeps a text as it is, anything
// else is read as if you typed it.
function typed(v) {
  if (typeof v !== 'string') return v;
  if (v.startsWith("'")) return v.slice(1);
  if (v.startsWith('=')) return { formula: v };
  return v.trim() && Number.isFinite(Number(v)) ? Number(v) : v;
}

class Tab {
  constructor(rows, maxRows = 3000) { this.rows = rows; this.maxRows = maxRows; this.dateColumn = -1; }
  getLastRow() { return this.rows.length; }
  getLastColumn() { return Math.max(1, ...this.rows.map((r) => r.length)); }
  getMaxRows() { return this.maxRows; }
  insertRowsAfter(after, count) { this.maxRows += count; }
  getRange(row, col, count, cols) {
    const tab = this;
    if (row + count - 1 > tab.maxRows) throw new Error('outside the tab');
    return {
      getValues: () => Array.from({ length: count }, (_, i) => Array.from({ length: cols }, (__, j) => {
        const v = tab.rows[row - 1 + i]?.[col - 1 + j] ?? '';
        // A cell with a date format comes back as a Date, read in the time zone of the sheet.
        return typeof v === 'number' && col - 1 + j === tab.dateColumn ? new Date(Math.round((v - 25569) * 86400000) - 8 * 3600000) : v;
      })),
      setValues: (values) => values.forEach((r, i) => {
        while (tab.rows.length < row + i) tab.rows.push([]);
        r.forEach((v, j) => { tab.rows[row - 1 + i][col - 1 + j] = typed(v); });
      }),
    };
  }
}

const PLAN = [
  ['Pay Period', '💰 Salary', '💳 Groceries', '💳/💵 Allowance ', '💵 Installment Apps', '💵 BDO Card Pay'],
  ['Nov 2nd Half ’26', 25000, 4000, 5000, 0, 3000],
  ['Dec 1st Half ’26', 60000, 8000, 5000, 1450, 3000],
  ['Dec 2nd Half ’26', 25000, 4000, 6000, 0, 0],
  ['Jan 1st Half ’27', 60000, 8000, 5000, 1450, 3000],
];
const ACCOUNTS = [
  { name: 'GCash', type: 'E-wallet', parser: 'gcash' }, { name: 'My Visa', type: 'Credit card', parser: 'unionbank' },
  { name: 'BDO Card', type: 'Credit card', parser: 'bdo' }, { name: 'Cash', type: 'Cash', parser: 'manual' }, { name: 'BDO Savings', type: 'Bank', parser: 'manual' },
];
const RULES = [
  { text: '7 ELEVEN', flow: 'Out', category: 'Allowance' },
  { text: 'OLD RULE', category: 'Groceries', enabled: false },
  { text: 'Payment to SM', type: 'starts with', category: 'Groceries', rename: 'SM Supermarket' },
  { text: '^shopee|lazada', type: 'regex', account: 'My Visa', category: 'Allowance' },
  { text: 'ATM', flow: 'Out', category: 'Transfer (own accounts)' },
  { text: 'SENT GCASH TO BDO', category: 'Transfer (own accounts)' },
  { text: 'GGIVES', category: 'Installment Apps' },
  { text: 'SAMPLE COMPANY', flow: 'In', category: 'Salary' },
];

const tx = (date, description, amount, flow, category, rest = {}) => ({ date, time: '10:00', account: 'GCash', description, amount, flow, category, ref: '', matchId: '', note: '', by: 'you', source: 'GCash history, imported 2026-12-10', ...rest });
const txRow = (t) => [serialOf(t), t.account, t.description, t.amount, t.flow, t.category, t.note, t.ref, t.matchId, t.id, t.source, t.by];

// The same tabs Kuwenta makes, with a few payments in them.
function makeBook({ rules = RULES, transactions, maxRows } = {}) {
  const plan = detectPlan('My Plan', PLAN);
  const categories = categoriesFromHeaders(plan.headers);
  const layout = buildLayout({ plan, categories, accounts: ACCOUNTS, rules, cutoff: 15, current: plan.periods[1] });
  const list = assignIds(transactions || [
    tx('2026-09-02', 'Payment to 7 Eleven', 999, 'Out', 'Allowance'),
    tx('2026-11-30', 'Payment to 7 Eleven', 700, 'Out', 'Allowance'),
    tx('2026-12-02', `Transfer from ${OWN} to 09190003302`, 500, 'Out', 'Groceries', { ref: '5010000000001' }),
    tx('2026-12-03', 'Payment to 7 Eleven', 1000, 'Out', 'Allowance', { ref: '5010000000002' }),
    tx('2026-12-04', `Transfer from 09190003302 to ${OWN}`, 300, 'In', 'Allowance', { ref: '5010000000003' }),
    tx('2026-12-05', 'CORNER BAKERY', 250, 'Out', 'Groceries', { account: 'My Visa' }),
    tx('2026-12-06', 'GGives Repayment', 1450, 'Out', 'Installment Apps', { ref: '5010000000004' }),
  ]);
  const tabs = new Map();
  const put = ({ range, values }) => {
    const [, title, row] = /^'(.+)'!A(\d+)/.exec(range);
    if (!tabs.has(title)) tabs.set(title, new Tab([]));
    values.forEach((r, i) => { tabs.get(title).rows[Number(row) - 1 + i] = [...r]; });
  };
  layout.settingsValues.forEach(put);
  [layout.categoriesValues, layout.rulesValues, layout.txHeader].forEach(put);
  for (const tab of tabs.values()) for (let i = 0; i < tab.rows.length; i++) tab.rows[i] = tab.rows[i] || [];
  tabs.get('Transactions').rows.push(...list.map(txRow));
  tabs.get('Transactions').dateColumn = 0;
  if (maxRows) tabs.get('Transactions').maxRows = maxRows;
  tabs.set('My Plan', new Tab(PLAN.map((r) => [...r])));
  return { tabs, transactions: tabs.get('Transactions').rows, getSheetByName: (name) => tabs.get(name) || null, getSpreadsheetTimeZone: () => 'Asia/Manila', getId: () => 'made-up-id' };
}

// Runs `fn` with Google's services, and the clock, replaced.
function withGoogle(book, fn, { now = NOW, props = { KEY }, cache = new Map() } = {}) {
  const RealDate = Date;
  const at = new RealDate(now).getTime();
  const stand = {
    Date: class extends RealDate { constructor(...a) { super(...(a.length ? a : [at])); } static now() { return at; } },
    SpreadsheetApp: { getActiveSpreadsheet: () => book, openById() { throw new Error('No permission.'); }, flush() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }) },
    ContentService: { createTextOutput: (text) => ({ text }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      formatDate: (d, zone) => new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' }).format(d),
    },
  };
  const before = Object.fromEntries(Object.keys(stand).map((k) => [k, globalThis[k]]));
  Object.assign(globalThis, stand);
  try { return fn(); } finally { Object.assign(globalThis, before); }
}

const body = ({ key = KEY, app = 'GCash', title = 'GCash', text, ...rest }) => [`key=${key}`, `app=${app}`, `title=${title}`, ...Object.entries(rest).map(([k, v]) => `${k}=${v}`), `text=${text}`].join('\n');

// What the app makes of the same tabs.
async function loadInApp(book) {
  const real = { ...sheetsApi };
  Object.assign(sheetsApi, {
    meta: async () => ({ properties: { title: 'Test' }, sheets: [...book.tabs].map(([title, tab], i) => ({ properties: { sheetId: i, title, gridProperties: { rowCount: tab.maxRows, columnCount: 26 } } })) }),
    batchGet: async (id, ranges) => ({ valueRanges: ranges.map((range) => {
      const [, title, c0, r0, c1] = /^'(.+)'!([A-Z]+)(\d+):([A-Z]+)/.exec(range);
      return { values: book.tabs.get(title).rows.slice(Number(r0) - 1).map((r) => r.slice(colNumber(c0) - 1, colNumber(c1))) };
    }) }),
  });
  try { return await new GoogleStore('test').load(); } finally { Object.assign(sheetsApi, real); }
}

// ---------------------------------------------------------------- alerts

const DONE = [
  ['shop', 'You have paid P150.00 of GCash to 7 Eleven on 12-13-26 03:05:11 PM. Ref. No. 123456789.',
    ['Payment to 7 Eleven', 150, 'Out', '123456789', '']],
  ['online payment', 'Your payment of P1,299.00 to Sample Store Philippines Inc has been successfully processed on 12-13-26 10:15:02 AM. Ref. No. 012345678',
    ['Payment to Sample Store Philippines Inc', 1299, 'Out', '012345678', '']],
  ['money sent', `You have sent PHP 500.00 to JU*N D. ${OTHER} on 12-13-2026 09:05 AM. Your new balance is PHP 1,234.56. Ref. No. 5012345678901.`,
    [`Transfer from ${OWN} to ${OTHER}`, 500, 'Out', '5012345678901', 'JU*N D.']],
  ['money sent, full name', `You have sent PHP 80.00 of GCash to JUANA SAMPLE ${OTHER} on 12-13-2026 09:05 AM. Your new balance is PHP 1,234.56. Ref. No. 5012345678911`,
    [`Transfer from ${OWN} to ${OTHER}`, 80, 'Out', '5012345678911', 'JUANA SAMPLE']],
  ['bank transfer with its fee', 'You have sent P1,000.00 of GCash on 2026-Dec-13 09:05:11 AM to RCBC Sample Bank, Inc. account ending in 5678. Convenience fee for this transaction is P10.00. Your new balance is P234.56 with GCash Ref. No. 5012345678902 & InstaPay Trace No. 123456. Thank you for using GCash!',
    ['Sent GCash to RCBC Sample Bank, Inc. with account ending in 5678', 1010, 'Out', '5012345678902', '']],
  ['load', `You have paid P101.00 of GCash to purchase Php 99 load for ${OTHER} on 12-13-26 09:05 AM. Your GCash balance is P99.99. Ref. No. 123456780.`,
    [`Buy Load Transaction for ${OTHER}`, 101, 'Out', '123456780', '']],
  ['money received, with a message', `You have received PHP 2000.00 of GCash from MA**A S. ${OTHER} w/ MSG: you paid P50 to Ana, pending P20. Your new balance is PHP 2234.56. Ref. No. 5012345678903.`,
    [`Transfer from ${OTHER} to ${OWN}`, 2000, 'In', '5012345678903', 'MA**A S.']],
  ['received from a bank', 'You have received P4,000.00 of GCash from Sample Unibank, Inc. with account ending in 5678. Your new balance is P4,234.56 12-13-26 09:05 AM. Ref. No. 5012345678904. Use now to buy load, purchase items, send money, pay bills and a lot more!',
    ['Received GCash from Sample Unibank, Inc. with account ending in 5678', 4000, 'In', '5012345678904', '']],
  ['no peso sign', 'You have received 4000.00 of GCash from Sample Unibank, Inc. with account ending in 5678. Your new balance is 4234.56 12-13-26 09:05 AM. Ref. No. 123456. Use now to buy load, purchase items, send money, pay bills, and a lot more!',
    ['Received GCash from Sample Unibank, Inc. with account ending in 5678', 4000, 'In', '123456', '']],
  ['zeros in front of the reference', 'You have received P490.00 GCash from 7eleven Kiosk w/ MSG - 1234-5678-9012. Your new balance is P500.00 12-13-26 1:02PM. Ref no. 0012345678905.',
    ['Received GCash from 7eleven Kiosk', 490, 'In', '0012345678905', '']],
  ['given back', 'Upon review of a previous transaction, we have now credited P150.00 to your account.Your new balance is P384.56. Ref. No. 5012345678906.',
    ['Received GCash from unknown sender', 150, 'In', '5012345678906', '']],
  ['from savings', 'You have withdrawn 500.00 from your CIMB Bank GSave Account on 12-13-2026 09:05:11. Ref. No 5012345678907',
    ['Received GCash from CIMB Bank GSave', 500, 'In', '5012345678907', '']],
  ['into savings', 'You have deposited 500.00 GCash on 12-13-2026 09:05:11 to your CIMB Bank GSave Account. Ref. No 5012345678909',
    ['Sent GCash to CIMB Bank GSave', 500, 'Out', '5012345678909', '']],
  ["GCash's own link", 'Your payment of P249.00 to Sample Apps has been successfully processed on 12-13-26 10:15:02 PM. Ref. No. 123456790 Visit https://go.gcash.com/onlinepurchase for more information.',
    ['Payment to Sample Apps', 249, 'Out', '123456790', '']],
  ['a company name with periods', 'You have paid P99.00 of GCash to Sample Asia Pte. Ltd. on 12-13-26 03:05:11 PM. Ref. No. 123456791.', ['Payment to Sample Asia Pte. Ltd.', 99, 'Out', '123456791', '']],
  ['loan payment', 'Your GLoan payment of P1,000.00 has been received. Ref. No. 123456792.', ['GLoan Repayment', 1000, 'Out', '123456792', '']],
  ['loan payment, taken from the wallet', { title: 'GGives', text: 'Your GGives payment of ₱1,450.00 has been deducted from your GCash.' }, ['GGives Repayment', 1450, 'Out', '', '']],
  ['loan received', 'Your GLoan of P5,000.00 has been credited to your GCash wallet. Ref. No. 123456793.', ['Received GCash from GLoan', 5000, 'In', '123456793', '']],
  ['small print', `You have sent PHP 60.00 to JU*N D. ${OTHER} on 12-13-2026 09:05 AM. Ref. No. 5012345678912. Transfers cannot be cancelled or reversed.`, [`Transfer from ${OWN} to ${OTHER}`, 60, 'Out', '5012345678912', 'JU*N D.']],
  ['bill that still has to be posted', 'You have paid P1,500.00 of GCash to SAMPLE POWER on 12-13-26 03:05:11 PM. Ref. No. 123456794. It will be posted before your due date.', ['Payment to SAMPLE POWER', 1500, 'Out', '123456794', '']],
  ['payment with an advert', { title: 'Payment successful', text: 'You paid ₱85.00 to Sample Cafe. Earn points for every ₱100!' }, ['Payment to Sample Cafe', 85, 'Out', '', '']],
  ['refund', 'Your payment of P150.00 to 7 Eleven has been reversed. Ref. No. 123456781.', ['Refund from 7 Eleven', 150, 'In', '123456781', '']],
  ['bill, with a spaced reference', 'Your bills payment of P1,500.00 to SAMPLE CABLE has been posted. Ref. No. 5012 345 678908', ['Bills Payment to SAMPLE CABLE', 1500, 'Out', '5012345678908', '']],
  ['a reminder about codes is not a code', 'You have paid P75.00 of GCash to 7 Eleven on 12-13-26 03:05:11 PM. Ref. No. 123456782. Never share your MPIN or OTP with anyone.', ['Payment to 7 Eleven', 75, 'Out', '123456782', '']],
  ['app notification with a title', { title: 'Payment successful', text: 'You paid ₱85.00 to J. CO SAMPLE.' }, ['Payment to J. CO SAMPLE', 85, 'Out', '', '']],
  ['peso sign in another encoding', { title: 'Payment successful', text: 'Youâ€™ve paid â‚±85 to Sample Cafe' }, ['Payment to Sample Cafe', 85, 'Out', '', '']],
  ['short', { title: 'GCash', text: 'Paid ₱250.50 to Grab using GCash' }, ['Payment to Grab', 250.5, 'Out', '', '']],
  ['someone sent you', { title: 'You got money!', text: 'JU*N D. sent you ₱300' }, ['Received GCash from JU*N D.', 300, 'In', '', '']],
];
const DONE_CARD = [
  ['card purchase', 'Your Credit Card ending in 1234 was used for a transaction worth PHP 1,250.00 at GRAB PH on 12/13/2026 03:05 PM. If you did not make this, call (02) 8123-4567 to cancel.', ['GRAB PH', 1250, 'Out', '', '']],
  ['card, amount first', 'PHP 250.00 was charged to your card ending in 1234 at 7-ELEVEN 0123 on 13 Dec 2026, 3:05 PM.', ['7-ELEVEN 0123', 250, 'Out', '', '']],
  ['card, shop first', "You've made a purchase at SAMPLE.COM/BILL for PHP 549.00 using your card ending 1234. Available credit limit: PHP 100,000.00", ['SAMPLE.COM/BILL', 549, 'Out', '', '']],
  ['card payment', 'Thank you! We have received your payment of PHP 5,000.00 for your Credit Card ending 1234.', ['Card payment received', 5000, 'In', '', '']],
  ['card refund', 'A refund of PHP 1,200.00 from SAMPLE AIR was posted to your card ending 1234.', ['Refund from SAMPLE AIR', 1200, 'In', '', '']],
];
const IGNORED = [
  ['one-time code', 'NEVER SHARE YOUR OTP OR USE IT IN ANY LINK. You are about to pay PHP 999.99 to Sample Credit. Your OTP is 123456. If you DID NOT make this request, please ignore this message.', 'one-time code'],
  ['one-time code for a transfer', "Did you request to do BANK TRANSFER to Sample Bank account no. ending in 1234 with amount of PHP 5000.00? If not, DON'T ENTER YOUR OTP ON ANY SITE OR SEND IT TO ANYONE because IT'S A SCAM! If you requested, your OTP is 123456.", 'one-time code'],
  ['verification code', '123456 is your verification code for your purchase of PHP 1,500.00.', 'one-time code'],
  ['code inside a warning', 'Do not share your one-time PIN 123456 for the payment of PHP 1,500.00 to SAMPLE.', 'one-time code'],
  ["a code in someone's message", `You have received PHP 2000.00 of GCash from MA**A S. ${OTHER} w/ MSG: my OTP is 123456. Your new balance is PHP 2234.56. Ref. No. 5012345678903.`, 'one-time code'],
  ['failed', 'Your payment of P150.00 to 7 Eleven was unsuccessful. Ref. No. 123456783.', 'nothing was paid'],
  ['not enough money', 'Sorry, you have insufficient balance to send P150.00 to JU*N D.', 'nothing was paid'],
  ['bill reminder', 'Your GGives payment of P1,000.00 is due on 12-15-26.', 'nothing was paid'],
  ['someone asks for money', 'JU*N D. is requesting P500.00 from you.', 'nothing was paid'],
  ['loan advert', 'Upgrade your home for as low as PHP 1,500 per month with GGives! Pay lighter up to 24 months, zero down payment, & no credit card needed.', 'promo'],
  ['voucher', 'You have received a P50 voucher! Use it until Dec 31.', 'promo'],
  ['cash in advert', 'Cash in now and get P50 back, received within 24 hours!', 'promo'],
  ['link', 'You have received P5,000.00 from the aid program! Confirm today: http://example.com/x', 'link'],
  ['link that looks like GCash', 'You have received P5,000.00 of GCash from AID. Ref. No. 123456795. Claim: https://gcash.com.example.com/x', 'link'],
  ["GCash's own link in an advert", 'Pay with GCash and save P50 today! Visit https://go.gcash.com/x', 'link'],
  ['balance only', 'Your GCash balance is P500.00.', 'no amount in pesos'],
  ['no amount', 'Welcome to GCash!', 'no amount'],
];
const IGNORED_CARD = [
  ['points advert', 'Get 20 Points for every P1,000 spent from August 15 to October 15, 2026. Use the points for card payments!', 'promo'],
  ['discount advert', 'Enjoy 10% OFF at SAMPLE with your card. Shop for a minimum of P2,000 and use your coupon.', 'nothing|promo|pesos'],
  ['declined', 'Your purchase of PHP 500.00 at SAMPLE using your card ending 1234 was declined.', 'nothing was paid'],
  ['savings account, not the card', 'You have received PHP 5,000.00 in your savings. Ref. No. 1234567890.', 'not about the card'],
];

export async function loggerTests({ ok, eq, section }) {
  section('payment logger: agrees with the app');
  const words = ['Payment to 7 Eleven', `Transfer from ${OWN} to ${OTHER}`, 'S&R MEMBERSHIP-SHOPPING, MAKATI, PH', 'Señor “Café” 12/13 INC.', 'GOOGLE *Sample App', 'Received GCash from Sample Unibank, Inc. with account ending in 5678', ''];
  eq(words.map(normDesc_), words.map(normDesc), 'cleans descriptions the same way');
  eq(words.map(shortHash_), words.map(shortHash), 'makes the same IDs');
  eq(words.map(merchantKey_), words.map(merchantKey), 'recognises the same shop');
  const history = [
    tx('2026-12-01', 'Payment to 7 Eleven Sample Road 2', 50, 'Out', 'Allowance'), tx('2026-12-02', 'Payment to 7 Eleven Other Street', 50, 'Out', 'Allowance'), tx('2026-12-03', 'Payment to 7 Eleven Sample Road 2', 50, 'Out', 'Groceries'),
    tx('2026-12-03', `Transfer from ${OWN} to ${OTHER}`, 50, 'Out', 'Groceries'), tx('2026-12-04', 'SHOPEE PH', 50, 'Out', 'Allowance', { account: 'My Visa' }), tx('2026-12-05', 'Refund from Sample Air', 50, 'In', 'Salary'), tx('2026-12-06', 'Payment to Nobody', 50, 'Out', ''),
  ];
  const asked = ['Payment to 7 Eleven', 'Payment to 7 Eleven Sample Road 2', `Transfer from ${OWN} to ${OTHER}`, `Transfer from ${OWN} to 09190003302`, 'Payment to Shopee Philippines Inc', 'Payment to Sample Air', 'Payment to Nobody', 'Payment to New Shop', '']
    .flatMap((description) => ['GCash', 'My Visa'].map((account) => ({ description, account, flow: 'Out' })));
  eq(asked.map((t) => suggest_(t, history)), asked.map((t) => suggestFromHistory(t, history)?.category || ''), 'suggests what the Categorize page suggests');
  ok(suggest_(asked[0], history) === 'Allowance' && suggest_(asked[6], history) === '', 'a shop without its branch is known, another person is not');
  const samples = [...words, 'ATM Withdrawal', 'SHOPEE PH', 'Payment to SM Sample', 'old rule'].flatMap((description) => ['GCash', 'My Visa'].flatMap((account) => ['In', 'Out'].map((flow) => ({ description, account, flow }))));
  const name = (rule, label) => (rule ? [rule.category, label(rule)] : null);
  eq(samples.map((t) => name(matchRule_(t, compileRules_(RULES)), ruleLabel_)), samples.map((t) => name(matchRule(t, compileRules(RULES)), ruleLabel)), 'applies your rules the same way');
  const days = ['2026-12-01', '2026-12-15', '2026-12-16', '2026-12-31', '2027-02-28', '2028-02-29'];
  eq(days.map((d) => [halfOf_(d, 15).key === halfKey_(periodLabel(d, 15, '’')), Number(halfOf_(d, 15).ends.split(' ')[1])]), days.map((d) => [true, Number(periodRange(periodLabel(d)).end.slice(8))]), 'same half-months');
  const kinds = ['Expense', 'Debt Payment', 'Income', 'Transfer'].flatMap((kind) => ['In', 'Out'].map((flow) => [{ amount: 10, flow, category: 'x' }, kind]));
  eq(kinds.map((a) => effect_(...a)), kinds.map((a) => effect(...a)), 'counts money the same way');
  eq([1250, 1250.5, 999, 1234567.05, 0].map((n) => peso_(n, true)), ['₱1,250', '₱1,250.50', '₱999', '₱1,234,567.05', '₱0'], 'writes amounts');

  section('payment logger: reading alerts');
  const asAlert = (a) => (typeof a === 'string' ? { text: a } : a);
  const card = { app: 'Messages', title: 'UnionBank' };
  for (const [list, from] of [[DONE, {}], [DONE_CARD, card]]) {
    for (const [what, alert, expected] of list) {
      const book = makeBook();
      const count = book.transactions.length;
      const reply = withGoogle(book, () => doPost({ postData: { contents: body({ ...from, ...asAlert(alert) }) } }).text);
      const r = book.transactions[count] || [];
      eq([r[2], r[3], r[4], r[7], r[6]], expected, `${what}${book.transactions.length === count ? ` (not logged: ${reply})` : ''}`);
    }
  }
  for (const [list, from] of [[IGNORED, {}], [IGNORED_CARD, card]]) {
    for (const [what, alert, why] of list) {
      const book = makeBook();
      const count = book.transactions.length;
      const [reply, reason] = withGoogle(book, () => ['', 'yes'].map((test) => doPost({ postData: { contents: body({ ...from, ...asAlert(alert), test }) } }).text));
      ok(book.transactions.length === count && reply === '' && new RegExp(why).test(reason), `ignores: ${what}`, `${reply} | ${reason}`);
    }
  }

  {
    // The filter for the phone, as written in its README (phones write (?i), JavaScript the i flag).
    const filter = new RegExp(/```regex\s+\(\?i\)(.+?)\s+```/.exec(await (await fetch('../logger/README.md')).text())[1], 'i');
    const textOf = ([, alert]) => asAlert(alert).text;
    eq([...DONE, ...DONE_CARD].map(textOf).filter((t) => filter.test(t)), [], 'the filter for your phone lets every payment through');
    eq(IGNORED.filter((x) => x[2] === 'one-time code').map(textOf).filter((t) => !filter.test(t)), [], 'and stops every one-time code');
  }

  section('payment logger: into the sheet');
  {
    const book = makeBook();
    const cache = new Map();
    const send = (alert, opts = {}) => withGoogle(book, () => doPost({ postData: { contents: body(asAlert(alert)) } }).text, { cache, ...opts });
    const rows = () => book.transactions.length;
    const start = rows();
    const shop = 'You have paid P150.00 of GCash to 7 Eleven on 12-13-26 03:05:11 PM. Ref. No. 0123456789.';
    eq([send({ key: 'wrong', text: shop }), send({ key: '', text: shop }), withGoogle(book, () => [doPost({}).text, doPost({ postData: { contents: body({ text: shop }) } }).text], { props: {} }), rows() - start],
      ['Kuwenta: the key does not match.', 'Kuwenta: the key does not match.', ['Kuwenta: the key does not match.', 'Kuwenta: the key does not match.'], 0], 'nothing happens without the right key, or before setup');
    eq([send({ text: shop, test: 'yes' }), rows() - start], ['Test, not added. ₱150 · 7 Eleven\nAllowance: ₱4,150 left of ₱5,000 until Dec 15', 0], 'a test shows the answer and adds nothing');
    eq(send({ key: 'ABCD-1234 abcd-1234 abcd-1234', text: shop, at: '2026-12-13 15:05' }), '₱150 · 7 Eleven\nAllowance: ₱4,150 left of ₱5,000 until Dec 15', 'says what is left, with the plan, refunds and only this half-month counted');

    const app = await loadInApp(book);
    const t = app.transactions[app.transactions.length - 1];
    eq([t.date, t.time, t.account, t.description, t.amount, t.flow, t.category, t.ref, t.by, t.source, isFromPhone(t)],
      ['2026-12-13', '15:05', 'GCash', 'Payment to 7 Eleven', 150, 'Out', 'Allowance', '0123456789', 'rule "7 ELEVEN"', 'Phone alert, GCash', true], 'the app reads the new line, zeros of the reference included');
    const actual = computeActuals(app).get('Dec 1st Half ’26').byCat.get('Allowance'), plan = planFor(app, 'Dec 1st Half ’26').byCat.get('Allowance');
    eq([actual, plan, plan - actual], [850, 5000, 4150], 'and shows the same amount left');
    const pdf = assignIds([{ date: '2026-12-13', time: '15:05', account: 'GCash', description: 'Payment to 7 Eleven', amount: 150, flow: 'Out', ref: '0123456789' }]);
    eq(pdf[0].id, t.id, 'a statement with the same reference number is recognised by its ID');

    eq([send({ text: shop }), send({ text: shop }, { cache: new Map() }), rows() - start], ['', '', 1], 'the same alert again adds nothing');
    const push = (text, at) => send({ title: 'Payment successful', text, at });
    eq([push('You paid ₱150.00 to 7-Eleven.', '2026-12-13 15:07') !== '', rows() - start], [true, 2], 'a second payment of the same amount from the same app is kept');
    eq([send({ app: 'Messages', text: 'You have paid P150.00 of GCash to 7 Eleven on 12-13-26 03:08:11 PM. Ref. No. 123456784.', at: '2026-12-13 15:09' }), rows() - start], ['', 2], 'a text message about a payment the app already reported is not');
    send({ text: 'You have paid P20.00 of GCash to 7 Eleven on 12-13-26 03:05:11 PM. Ref. No. 123456785.' });
    send({ text: 'You have paid P20.00 of GCash to 7 Eleven on 12-13-26 03:05:40 PM. Ref. No. 123456786.' });
    eq(rows() - start, 4, 'two equal payments a moment apart have their own reference numbers');
    push('You paid ₱33.00 to Sample Cafe.', '2026-12-13 10:00');
    push('You paid ₱33.00 to Sample Cafe!', '2026-12-13 13:00');
    eq([rows() - start, new Set(book.transactions.slice(1).map((r) => r[9])).size], [6, rows() - 1], 'every line gets an ID of its own');
  }
  {
    const answers = (alerts, opts) => { const book = makeBook(opts); return alerts.map((a) => withGoogle(book, () => doPost({ postData: { contents: body(asAlert(a)) } }).text)); };
    const last = (text) => text.split('\n').slice(1).join('\n');
    const paid = (amount, to, rest = {}) => ({ title: 'Payment successful', text: `You paid ₱${amount} to ${to}.`, ...rest });
    eq(answers([paid('3,300', '7 Eleven'), paid('700', '7 Eleven'), paid('250.75', '7 Eleven')]).map(last), [
      'Allowance: only ₱1,000 left of ₱5,000 until Dec 15', 'Allowance: only ₱300 left of ₱5,000 until Dec 15', 'Allowance: only ₱49 left of ₱5,000 until Dec 15',
    ], 'warns from 80%');
    eq(answers([paid('6,000', '7 Eleven')]).map(last), ['Allowance: over by ₱1,700 (₱5,000 planned until Dec 15)'], 'says when you are over');
    eq(answers([paid('100', '7 Eleven', { at: '2026-12-15 23:59' }), paid('200', '7 Eleven', { at: '2026-12-16 0:01' })], {}).map(last),
      ['Allowance: ₱4,200 left of ₱5,000 until Dec 15', 'Allowance: ₱4,000 left of ₱5,000 until Dec 15'], 'a phone clock that runs days ahead is not used');
    const half = makeBook();
    eq([['2026-12-15 23:59', '2026-12-15T23:59:30+08:00'], ['2026-12-16 0:01', '2026-12-16T00:01:30+08:00']].map(([at, now]) => last(withGoogle(half, () => doPost({ postData: { contents: body(paid('100', '7 Eleven', { at })) } }).text, { now }))),
      ['Allowance: ₱4,200 left of ₱5,000 until Dec 15', 'Allowance: ₱5,900 left of ₱6,000 until Dec 31'], 'a new half-month starts with its own budget');
    const twice = makeBook();
    twice.tabs.get('My Plan').rows.forEach((r, i) => r.push(i ? 7000 : '💳/💵 Allowance'));
    const shown = withGoogle(twice, () => doPost({ postData: { contents: body(paid('100', '7 Eleven')) } }).text);
    eq([last(shown), planFor(await loadInApp(twice), 'Dec 1st Half ’26').byCat.get('Allowance')], ['Allowance: ₱6,200 left of ₱7,000 until Dec 15', 7000], 'reads the same plan column as the app when a name appears twice');
    eq(answers([paid('1450', 'GGives')]).map(last), ['Installment Apps: ₱2,900 paid of ₱1,450 planned until Dec 15'], 'debt payments show paid and planned');
    eq(answers([{ text: 'You have received P60,000.00 of GCash from SAMPLE COMPANY. Ref. No. 5012345678921.' }]), ['+₱60,000 · SAMPLE COMPANY\nSalary: ₱60,000 received of ₱60,000 planned until Dec 15'], 'income too');
    eq(answers([paid('99', 'New Shop'), paid('80', 'CORNER BAKERY'), paid('50.60', 'New Shop'), paid('100', '7 Eleven')]).map(last), [
      'Choose its category in Kuwenta.',
      'Like last time? Groceries: ₱7,170 left of ₱8,000 until Dec 15. Choose its category in Kuwenta.\nNot counted yet: ₱99 in 1 payment without a category.',
      'Choose its category in Kuwenta.\nNot counted yet: ₱179 in 2 payments without a category.',
      'Allowance: ₱4,200 left of ₱5,000 until Dec 15\nNot counted yet: ₱230 in 3 payments without a category.',
    ], 'a shop without a rule waits for you, and is not counted until then');
    eq(answers([{ text: `You have sent PHP 500.00 to JU*N D. 09190003302 on 12-13-2026 09:05 AM. Ref. No. 5012345678922.` }]),
      ['₱500 · JU*N D.\nLike last time? Groceries: ₱6,750 left of ₱8,000 until Dec 15. Choose its category in Kuwenta.'], 'and shows what is left if it is like last time');

    const book = makeBook();
    const send = (a) => withGoogle(book, () => doPost({ postData: { contents: body(asAlert(a)) } }).text);
    const row = () => book.transactions[book.transactions.length - 1];
    send(paid('500', 'SM Sample'));
    eq([row()[2], row()[5], row()[6]], ['SM Supermarket', 'Groceries', 'Alert: Payment to SM Sample'], 'a rule can rename the line');
    eq([last(send({ ...card, text: DONE_CARD[3][1] })), row()[1], row()[5]], ['Card Payment: not counted in your budget', 'My Visa', 'Card Payment'], 'a payment to your card is not spending');
    const bank = 'You have sent P1,000.00 of GCash on 2026-Dec-13 09:05:11 AM to BDO Unibank, Inc. account ending in 5678. Convenience fee for this transaction is P10.00. Ref. No. 5012345678923.';
    eq([last(send({ text: bank })), row()[5]], ['Choose its category in Kuwenta.', ''], 'money to your own bank waits for you to say which wallet, as in the app');
    eq(send({ ...card, text: 'Your card ending in 1234 was used for USD 10.00 at SAMPLE.COM on 12/13/2026.' }), 'USD 10.00 at SAMPLE.COM: not logged. The amount in pesos comes with your statement.', 'foreign amounts wait for the statement');
    eq(['GCash update: P500.00 moved. Ref. No. 5012345678924.', 'You have sent P500.00 to JU*N D. Something about it failed.'].map((text) => send({ text })),
      Array(2).fill('Kuwenta could not read an alert about ₱500. If you paid something, add it in the app.'), 'tells you about an alert it cannot read');
    eq([send({ app: 'Messages', title: 'Ana', text: 'You have paid P500.00 to me. Ref. No. 123456789' }), send({ app: 'Messages', title: 'My GCash friend', text: 'You have paid P500.00 to me' })], ['', ''], 'messages from people are ignored');
    const n = book.transactions.length;
    send(paid('10', '=HYPERLINK("http")'));
    send({ text: 'You have paid P10.00 of GCash to =IMPORTDATA on 12-13-26 03:05:11 PM. Ref. No. 123456787.' });
    eq(book.transactions.slice(n).map((r) => r[2]), ['Payment to =HYPERLINK', 'Payment to =IMPORTDATA'], 'nothing in an alert can become a formula');
  }
  {
    const book = makeBook({ maxRows: 9 });
    book.transactions.splice(3, 1, []); // a cleared row in the middle
    book.transactions.push(Array(12).fill('')); // and an empty one below
    const before = book.transactions.length;
    withGoogle(book, () => doPost({ postData: { contents: body({ text: DONE[0][1] }) } }));
    eq([before, book.transactions.length, book.transactions[8][2], book.tabs.get('Transactions').maxRows], [9, 9, 'Payment to 7 Eleven', 9], 'writes below the last used row');
    withGoogle(book, () => doPost({ postData: { contents: body({ text: DONE[1][1] }) } }));
    eq([book.transactions[9][2], book.tabs.get('Transactions').maxRows], ['Payment to Sample Store Philippines Inc', 509], 'and adds rows when the tab is full');
    book.tabs.delete('Rules');
    const reply = withGoogle(book, () => doPost({ postData: { contents: body({ text: DONE[2][1] }) } }).text);
    eq([reply, book.transactions.length], ['Kuwenta could not log a payment. The “Rules” tab is missing.', 10], 'a problem is reported without the text of the alert');
    book.transactions[0][3] = 'Something else';
    ok(/other columns/.test(withGoogle(makeBookWith(book), () => doPost({ postData: { contents: body({ text: DONE[2][1] }) } }).text)), 'never writes into a Transactions tab that looks different');
  }
  {
    const props = {};
    const said = [];
    const log = console.log;
    console.log = (m) => said.push(m);
    try { withGoogle(makeBook(), () => { setup(); const first = props.KEY; setup(); tryIt(); said.push(first === props.KEY, doGet().text); }, { props }); } finally { console.log = log; }
    ok(/^[0-9a-f]{24}$/.test(props.KEY) && props.SHEET === 'made-up-id' && said[3] === true, 'setup makes a key once and keeps it', JSON.stringify(props));
    ok(said[0].includes('GCash, My Visa, BDO Card.') && said[0].includes('Asia/Manila') && !said.some((m) => String(m).includes(props.KEY)), 'it lists the accounts, and never prints the key', said[0]);
    eq(said[2], 'Test, not added. ₱150 · 7 Eleven\nAllowance: ₱4,150 left of ₱5,000 until Dec 15', 'tryIt shows an example');
    eq([said[4], withGoogle(null, () => doGet().text)], ['The Kuwenta logger is on. It can reach your sheet.', 'The Kuwenta logger is on. But it cannot reach your sheet. No permission.'], 'the address tells whether it works, and nothing more');
  }

  section('importing a statement after the phone logged it');
  {
    const phone = (time, amount, rest = {}) => ({ id: `T${time}${amount}`, date: '2026-12-13', time, account: 'GCash', description: 'Payment to 7 Eleven', amount, flow: 'Out', category: 'Allowance', matchId: '', ref: '', source: 'Phone alert, GCash', ...rest });
    const line = (time, amount, rest = {}) => ({ date: '2026-12-13', time, account: 'GCash', description: 'Payment to 7 Eleven', amount, flow: 'Out', ref: '5012345678901', ...rest });
    const twins = (lines, rows) => { const m = matchByHand(lines, rows); return lines.map((l) => (m.has(l) ? [rows.indexOf(m.get(l).rows[0]), m.get(l).fee] : null)); };
    eq(twins([line('10:00', 150)], [phone('10:01', 150)]), [[0, 0]], 'same amount, no reference in the alert');
    eq(twins([line('10:00', 150)], [phone('10:01', 150, { ref: '123456789' })]), [[0, 0]], 'a shorter reference number from a text message does not get in the way');
    eq(twins([line('10:00', 150)], [phone('10:01', 150, { ref: '5019999999999' })]), [null], 'another full reference number is another payment');
    eq(twins([line('09:00', 150, { ref: '1' }), line('15:00', 150, { ref: '2' })], [phone('15:01', 150), phone('09:01', 150)]), [[1, 0], [0, 0]], 'equal payments on one day pair up by time');
    eq(twins([line('10:00', 1010)], [phone('10:01', 1000)]), [[0, 10]], 'a fee the alert did not mention');
    eq(twins([line('12:00', 1010)], [phone('10:01', 1000)]), [null], 'but not hours later');
    eq(twins([line('10:00', 1250)], [phone('10:01', 1000, { ref: '5012345678901' })]), [[0, 250]], 'the same reference number is enough');
    eq(twins([line('', 250, { account: 'My Visa', ref: '', date: '2026-12-14' })], [phone('10:01', 250, { account: 'My Visa' })]), [[0, 0]], 'card lines have no time and may be a day later');
    eq([fixFromStatement(phone('10:01', 1000), line('10:00', 1010)), fixFromStatement(phone('10:01', 150, { description: 'Payment to unknown shop' }), line('10:00', 150)), fixFromStatement(phone('10:01', 150), line('10:00', 150))],
      [{ amount: 1010 }, { description: 'Payment to 7 Eleven' }, {}], 'the statement corrects the amount and a missing name');
  }
}

// The same tabs with their own Rules again, so only the changed header can be the problem.
function makeBookWith(book) {
  book.tabs.set('Rules', makeBook().tabs.get('Rules'));
  return book;
}
