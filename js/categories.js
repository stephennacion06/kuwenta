// Categories come from your plan tab's column headers (e.g. "💳 Grocery" -> "Grocery").
// Each category has a Kind that decides how money counts toward the budget:
//   Expense      – money out counts as spending; refunds (money in) reduce it
//   Debt Payment – a payment toward a card/loan; counts once, whichever side you import
//   Income       – money in counts as income
//   Transfer     – moving your own money (cash-in, paying a pay-in-full card): not counted
export const KINDS = ['Expense', 'Debt Payment', 'Income', 'Transfer'];

const LEAD = /^[^\p{L}\p{N}(]+/u;
export const stripIcon = (header) => String(header ?? '').replace(LEAD, '').trim();
export const iconOf = (header) => (LEAD.exec(String(header ?? '')) || [''])[0].replace(/\s+/g, '');
export const isAutoColumn = (header) => /🔒|\(auto\)/i.test(String(header ?? ''));

export function guessKind(name) {
  if (/salary|income|payroll|freelance|bonus|commission/i.test(name)) return 'Income';
  if (/\bpay\b|\bpayment\b|\bloan\b|\bPL\b|installment|amortization|\bdebt\b/i.test(name)) return 'Debt Payment';
  if (/transfer|card payment|ignore/i.test(name)) return 'Transfer';
  return 'Expense';
}

export function guessGroup(icon, kind) {
  if (kind === 'Income') return 'Income';
  if (kind === 'Transfer') return 'Not spending';
  const card = icon.includes('💳'), cash = icon.includes('💵');
  if (card && cash) return 'Card or cash';
  if (card) return 'Card';
  if (cash) return kind === 'Debt Payment' ? 'Debts' : 'Cash';
  return kind === 'Debt Payment' ? 'Debts' : 'Other';
}

// Added next to the plan's own columns so every transaction has somewhere to go.
export const EXTRA_CATEGORIES = [
  { name: 'Other Income', kind: 'Income', group: 'Income' },
  { name: 'Reimbursement Received', kind: 'Income', group: 'Income' },
  { name: 'Other / Unplanned', kind: 'Expense', group: 'Other' },
  { name: 'Fees & Interest', kind: 'Expense', group: 'Other' },
  { name: 'Work (Reimbursable)', kind: 'Expense', group: 'Other' },
  { name: 'Card Payment', kind: 'Transfer', group: 'Not spending', notes: 'Paying a card you already track swipe-by-swipe, or the card-side copy of a payment' },
  { name: 'Transfer (own accounts)', kind: 'Transfer', group: 'Not spending', notes: 'Cash-in, moving money between your own wallets and banks' },
  { name: 'Ignore', kind: 'Transfer', group: 'Not spending', notes: 'Failed, reversed or duplicate lines' },
];

export function categoriesFromHeaders(headers) {
  const out = [];
  const seen = new Set();
  for (const { text } of headers) {
    if (!text || isAutoColumn(text)) continue;
    const name = stripIcon(text);
    if (!name || /pay\s*period/i.test(name) || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const kind = guessKind(name);
    out.push({ name, kind, group: guessGroup(iconOf(text), kind), planHeader: text, notes: '' });
  }
  for (const extra of EXTRA_CATEGORIES) {
    if (seen.has(extra.name.toLowerCase())) continue;
    out.push({ planHeader: '', notes: '', ...extra });
  }
  return out;
}

export const GROUP_ORDER = ['Card', 'Card or cash', 'Cash', 'Debts', 'Other', 'Income', 'Not spending'];
export const GROUP_LABEL = {
  'Card': '💳 Card-eligible',
  'Card or cash': '💳/💵 Card or cash',
  'Cash': '💵 Cash',
  'Debts': '💵 Debt payments',
  'Other': 'Other spending',
  'Income': '💰 Income',
  'Not spending': '↔ Not spending',
};
