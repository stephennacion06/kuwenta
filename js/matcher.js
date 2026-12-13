// Duplicate detection and transfer matching.
//
// IDs: every transaction gets a fingerprint so importing the same statement twice (or two
// overlapping GCash histories) never double-counts. GCash rows use their reference number.
//
// Matching: a card payment shows up twice — once where the money left (GCash "Bills Payment
// to BDO") and once on the card statement ("PAYMENT - THANK YOU"). We pair them so the
// payment is counted once: the paying side carries the budget category (e.g. "BDO Card Pay"),
// the card side becomes "Card Payment" (a transfer, not spending).
import { normDesc, shortHash, daysBetween } from './util.js';

export function fingerprintBase(t) {
  const amt = Number(t.amount).toFixed(2);
  return t.ref
    ? `${t.account}|ref:${t.ref}|${amt}|${t.flow}`
    : `${t.account}|${t.date}|${amt}|${t.flow}|${normDesc(t.description).slice(0, 48)}`;
}

// Assigns IDs in place. Identical lines inside one statement (two ₱50 coffees on the same
// day) get #2, #3… in statement order, so re-importing yields the same IDs again.
export function assignIds(txns) {
  const seen = new Map();
  for (const t of txns) {
    const base = fingerprintBase(t);
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    t.id = `T${shortHash(n > 1 ? `${base}#${n}` : base)}`;
  }
  return txns;
}

export const BANK_PATTERNS = {
  bdo: /\bBDO\b|BANCO DE ORO/i,
  metrobank: /METRO\s?BANK|\bMBTC\b|METROBANK CARD|\bMCC\b/i,
  unionbank: /UNION\s?BANK|\bUBP\b|\bUB\b/i,
  bpi: /\bBPI\b/i,
  rcbc: /\bRCBC\b/i,
  securitybank: /SECURITY\s?BANK/i,
  eastwest: /EAST\s?WEST/i,
  maya: /\bMAYA\b|PAYMAYA/i,
};

export function bankOfAccount(account) {
  if (!account) return null;
  if (BANK_PATTERNS[account.parser]) return account.parser;
  for (const [bank, re] of Object.entries(BANK_PATTERNS)) if (re.test(account.name)) return bank;
  return null;
}

const PAYMENT_CREDIT = /PAYMENT|THANK\s*YOU|\bPYMT\b|\bPMT\b|PAYMT/i;
const NOT_PAYMENT = /REVERSAL|REFUND|CASH\s?BACK|REBATE|ADJUSTMENT/i;
export const isCardPaymentCredit = (t) => t.flow === 'In' && PAYMENT_CREDIT.test(t.description) && !NOT_PAYMENT.test(t.description);

const isCard = (accountsByName, name) => /credit\s*card|card/i.test(accountsByName.get(name)?.type || '');

// Finds pairs among `txns` (existing + newly parsed). Mutates matchId on both sides and
// returns [{ payer, card }]. `kindOf(category)` returns a category's Kind.
export function matchCardPayments(txns, accounts, categories) {
  const accountsByName = new Map(accounts.map((a) => [a.name, a]));
  const kindOf = new Map(categories.map((c) => [c.name, c.kind]));
  const cardCredits = txns.filter((t) => !t.matchId && isCard(accountsByName, t.account) && isCardPaymentCredit(t));
  const payers = txns.filter((t) => !t.matchId && t.flow === 'Out' && !isCard(accountsByName, t.account));
  const pairs = [];
  for (const c of cardCredits) {
    const bank = bankOfAccount(accountsByName.get(c.account));
    const bankRe = bank ? BANK_PATTERNS[bank] : null;
    let best = null;
    for (const o of payers) {
      if (o.matchId || Math.abs(Number(o.amount) - Number(c.amount)) > 0.005) continue;
      const lag = daysBetween(o.date, c.date); // card usually posts 0–3 days after you pay
      if (lag < -2 || lag > 7) continue;
      let score = 10 - Math.abs(lag);
      if (bankRe && bankRe.test(o.description)) score += 10;
      else if (bankRe) score -= 4; // a same-amount payment that never mentions this bank
      if (/CARD|CREDIT|BILLS?|PAY/i.test(o.description)) score += 2;
      if (!best || score > best.score) best = { o, score };
    }
    if (!best || best.score < 8) continue;
    const id = `M${shortHash(`${c.id}|${best.o.id}`).slice(-8)}`;
    c.matchId = id;
    best.o.matchId = id;
    pairs.push({ payer: best.o, card: c, bank });
  }

  // Decide categories for each pair (only fills blanks or fixes a double count).
  for (const { payer, card, bank } of pairs) {
    const cardKind = kindOf.get(card.category);
    if (!payer.category) {
      if (card.category && cardKind === 'Debt Payment') payer.category = card.category; // move it over
      else payer.category = debtCategoryFor(bank, categories) || 'Card Payment';
      payer.by = 'matched payment';
    }
    if (!card.category || cardKind === 'Debt Payment') {
      card.category = 'Card Payment';
      card.by = 'matched payment';
    }
  }
  return pairs;
}

export function debtCategoryFor(bank, categories) {
  const re = bank && BANK_PATTERNS[bank];
  if (!re) return null;
  const hits = categories.filter((c) => c.kind === 'Debt Payment' && re.test(c.name));
  return hits.length === 1 ? hits[0].name : null;
}
