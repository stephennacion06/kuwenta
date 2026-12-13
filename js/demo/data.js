// Made-up demo budget so the app can be tried without a Google account. Every name and
// amount here is fictional.
import { categoriesFromHeaders } from '../categories.js';
import { assignIds } from '../matcher.js';
import { HAND_SOURCE } from '../wallets.js';

const HEADERS = [
  '📅 Pay Period', '💰 Salary / Income', '🔒 Cash Needed', '💳 Electricity', '💳 Groceries', '💳 Pet Food',
  '💳/💵 Allowance', '💳 Dates & Travel', '💳 Bills & Subs', '💵 Family Support', '💵 Savings Fund',
  '💵 Installment Apps', '💵 Personal Loan', '💵 BDO Card Pay', '💵 Metrobank Card Pay',
];

const FIRST_HALF = { 'Salary / Income': 60000, 'Groceries': 8000, 'Pet Food': 2500, 'Allowance': 5000, 'Dates & Travel': 4000, 'Family Support': 5000, 'Savings Fund': 10000, 'Installment Apps': 1450, 'BDO Card Pay': 3000 };
const SECOND_HALF = { 'Salary / Income': 25000, 'Electricity': 3500, 'Allowance': 5000, 'Bills & Subs': 1800, 'Family Support': 5000, 'Personal Loan': 4000, 'Metrobank Card Pay': 2500, 'Dates & Travel': 2000 };

function periods() {
  const out = [];
  const months = [['Nov', 26], ['Dec', 26], ['Jan', 27], ['Feb', 27], ['Mar', 27], ['Apr', 27], ['May', 27], ['Jun', 27]];
  for (const [m, y] of months) { out.push(`${m} 1st Half '${y}`); out.push(`${m} 2nd Half '${y}`); }
  return out;
}

const T = (date, account, description, amount, flow, category = '', matchId = '', by = '') => ({ date, time: '', account, description, amount, flow, category, matchId, by, note: '', ref: '', source: 'demo data' });
const byHand = (t) => ({ ...t, source: HAND_SOURCE });

export function makeDemo() {
  const categories = categoriesFromHeaders(HEADERS.map((text) => ({ text })));
  const plan = { periods: periods(), values: {} };
  plan.periods.forEach((p) => { plan.values[p] = { ...(p.includes('1st') ? FIRST_HALF : SECOND_HALF) }; });

  const accounts = [
    { name: 'GCash', type: 'E-wallet', parser: 'gcash', notes: '' },
    { name: 'UnionBank Card', type: 'Credit card', parser: 'unionbank', notes: 'pay in full' },
    { name: 'BDO Card', type: 'Credit card', parser: 'bdo', notes: 'paying down' },
    { name: 'Metrobank Card', type: 'Credit card', parser: 'metrobank', notes: 'paying down' },
    { name: 'Cash', type: 'Cash', parser: 'manual', notes: '' },
    { name: 'BDO Savings', type: 'Bank', parser: 'manual', notes: '' },
  ];

  const g = 'GCash', ub = 'UnionBank Card', bdo = 'BDO Card', mb = 'Metrobank Card';
  const transactions = [
    T('2026-11-01', g, 'Cash-in from UnionBank savings', 20000, 'In', 'Transfer (own accounts)', '', 'you'),
    T('2026-11-02', g, 'Payment to MERALCO', 3412.55, 'Out', 'Electricity', '', 'rule "MERALCO"'),
    T('2026-11-03', g, 'Send Money to 0917***4521', 5000, 'Out', 'Family Support', '', 'you'),
    T('2026-11-03', ub, 'GRAB FOOD MANILA', 456, 'Out', 'Allowance', '', 'rule "GRAB FOOD"'),
    T('2026-11-05', g, 'Buy Load 0918***2201', 299, 'Out', 'Bills & Subs', '', 'you'),
    T('2026-11-06', ub, 'NETFLIX.COM', 549, 'Out', 'Bills & Subs', '', 'rule "NETFLIX"'),
    T('2026-11-07', g, 'Payment to SM SUPERMARKET', 2340.75, 'Out', 'Groceries', '', 'you'),
    T('2026-11-08', ub, 'S&R MEMBERSHIP SHOPPING', 6812.3, 'Out', 'Groceries', '', 'you'),
    T('2026-11-10', g, 'GGives payment', 1450, 'Out', 'Installment Apps', '', 'rule "GGIVES"'),
    T('2026-11-12', g, 'Bills Payment to BDO Credit Card', 3000, 'Out', 'BDO Card Pay', 'Mdemo0001', 'matched payment'),
    T('2026-11-13', bdo, 'PAYMENT - THANK YOU', 3000, 'In', 'Card Payment', 'Mdemo0001', 'matched payment'),
    T('2026-11-14', g, 'Transfer to Maya savings', 10000, 'Out', 'Savings Fund', '', 'you'),
    T('2026-11-14', ub, 'CEBU PACIFIC AIR', 4250, 'Out', 'Dates & Travel', '', 'you'),
    T('2026-11-15', g, 'Received GCash from client', 25000, 'In', 'Salary / Income', '', 'you'),
    T('2026-11-18', g, 'Payment to PUREGOLD', 1876.4, 'Out', 'Groceries', '', 'you'),
    T('2026-11-19', bdo, 'FINANCE CHARGE', 1820.55, 'Out', 'Fees & Interest', '', 'rule "FINANCE CHARGE"'),
    T('2026-11-19', ub, 'STARBUCKS BGC', 395, 'Out', 'Allowance', '', 'you'),
    T('2026-11-21', ub, 'GOOGLE *YouTube Premium', 239, 'Out', 'Bills & Subs', '', 'you'),
    T('2026-11-22', g, 'Payment to PET EXPRESS', 1995, 'Out', 'Pet Food', '', 'you'),
    T('2026-11-25', g, 'Bills Payment to Metrobank Card', 2500, 'Out', 'Metrobank Card Pay', 'Mdemo0002', 'matched payment'),
    T('2026-11-26', mb, 'PAYMENT RECEIVED - THANK YOU', 2500, 'In', 'Card Payment', 'Mdemo0002', 'matched payment'),
    T('2026-11-26', ub, 'PAYMENT - THANK YOU', 18420, 'In', 'Card Payment', '', 'you'),
    T('2026-11-28', g, 'Send Money to 0917***4521', 5000, 'Out', 'Family Support', '', 'you'),
    T('2026-11-29', ub, 'LAZADA PH', 1299, 'Out', 'Allowance', '', 'you'),
    T('2026-11-30', g, 'Received GCash from 0998***1100', 4000, 'In'),
    T('2026-12-01', g, 'Cash-in from UnionBank savings', 15000, 'In', 'Transfer (own accounts)', '', 'you'),
    byHand(T('2026-12-02', 'Cash', 'Market', 420, 'Out', 'Groceries', '', 'you')),
    T('2026-12-02', ub, 'GRAB FOOD MANILA', 512, 'Out'),
    T('2026-12-03', g, 'Payment to MERALCO', 3198.2, 'Out'),
    T('2026-12-04', ub, 'S&R MEMBERSHIP SHOPPING', 7104.85, 'Out'),
    T('2026-12-04', g, 'ATM Withdrawal', 1518, 'Out'),
    T('2026-12-05', g, 'Payment to SM SUPERMARKET', 2987.1, 'Out'),
    T('2026-12-06', g, 'Send Money to 0917***4521', 5000, 'Out'),
    T('2026-12-07', ub, 'NETFLIX.COM', 549, 'Out'),
    T('2026-12-08', g, 'GGives payment', 1450, 'Out'),
    T('2026-12-09', g, 'Transfer to BDO account', 2500, 'Out'),
    T('2026-12-09', ub, 'ANGKAS', 186, 'Out'),
    T('2026-12-10', g, 'Payment to JOLLIBEE', 389, 'Out'),
    T('2026-12-11', g, 'Received GCash from 0927***8812', 1200, 'In'),
  ];
  assignIds(transactions);
  transactions.forEach((t, i) => { t.row = i + 2; });

  // GCash, cash and bank were counted on Nov 30; cash again on Dec 3, ₱130 short.
  const check = (date, time, account, amount, note = '') => ({ id: `Cdemo${account}${date}`, date, time, account, amount, note });
  const checks = [
    check('2026-11-30', '18:00', g, 6240.5),
    check('2026-11-30', '18:00', 'Cash', 1850),
    check('2026-11-30', '18:00', 'BDO Savings', 4000),
    check('2026-12-03', '20:15', 'Cash', 1300),
  ];

  const rules = [
    { text: 'MERALCO', type: 'contains', account: '', flow: 'Out', category: 'Electricity', rename: '', enabled: true, created: '2026-11-02', notes: '' },
    { text: 'GGIVES', type: 'contains', account: '', flow: 'Out', category: 'Installment Apps', rename: '', enabled: true, created: '2026-11-10', notes: 'starter rule' },
    { text: 'GRAB FOOD', type: 'contains', account: '', flow: 'Out', category: 'Allowance', rename: '', enabled: true, created: '2026-11-03', notes: '' },
    { text: 'NETFLIX', type: 'contains', account: '', flow: 'Out', category: 'Bills & Subs', rename: '', enabled: true, created: '2026-11-06', notes: 'starter rule' },
    { text: 'FINANCE CHARGE', type: 'contains', account: '', flow: '', category: 'Fees & Interest', rename: '', enabled: true, created: '2026-11-19', notes: 'starter rule' },
  ];

  return {
    title: 'Demo budget (fictional data)',
    settings: { cutoff: 15, planTab: 'Demo Plan', actualsTab: 'Demo Plan Actuals', headerRow: 1, apos: "'" },
    accounts,
    categories,
    rules,
    transactions,
    checks,
    plan,
    planHeader: HEADERS,
  };
}
