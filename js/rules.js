// Rules: "description contains X -> category Y", checked top to bottom, first match wins
// (the same model Tiller's AutoCat and Actual Budget use). When no rule matches, we suggest
// the category you used last time for the same merchant.
import { normDesc } from './util.js';

export const MATCH_TYPES = ['contains', 'starts with', 'exact', 'regex'];

export function compileRules(rules) {
  const out = [];
  rules.forEach((r, index) => {
    if (r.enabled === false || !r.text || !r.category) return;
    const needle = normDesc(r.text);
    let test;
    try {
      if (r.type === 'regex') {
        const re = new RegExp(r.text, 'i');
        test = (_norm, raw) => re.test(raw);
      } else if (r.type === 'starts with') test = (d) => d.startsWith(needle);
      else if (r.type === 'exact') test = (d) => d === needle;
      else test = (d) => d.includes(needle);
    } catch {
      return; // bad regex: skip the rule rather than break imports
    }
    out.push({ ...r, index, test });
  });
  return out;
}

export function matchRule(txn, compiled) {
  const d = normDesc(txn.description);
  for (const r of compiled) {
    if (r.account && r.account !== txn.account) continue;
    if (r.flow && r.flow !== txn.flow) continue;
    if (r.test(d, String(txn.description || ''))) return r;
  }
  return null;
}

export const ruleLabel = (r) => `${r.type && r.type !== 'contains' ? `${r.type} ` : ''}"${r.text}"`;

// ---- merchant key: the part of a description that identifies who you paid ----
const DROP_WORDS = new Set([
  'POS', 'PURCHASE', 'PURCHASES', 'ONLINE', 'INTL', 'INTERNATIONAL', 'PH', 'PHL', 'PHILIPPINES', 'PHP',
  'MANILA', 'MAKATI', 'PASIG', 'TAGUIG', 'QUEZON', 'CITY', 'MANDALUYONG', 'PARANAQUE', 'PASAY', 'CAVITE',
  'INC', 'INC.', 'CORP', 'CORP.', 'CORPORATION', 'CO', 'CO.', 'LTD', 'THE', 'VIA', 'REF', 'NO', 'NO.',
]);
// Words that say *what kind* of movement it was, not *who* it was with.
const GENERIC = new Set([
  'TRANSFER', 'TO', 'FROM', 'SEND', 'SENT', 'MONEY', 'RECEIVED', 'RECEIVE', 'PAYMENT', 'BILLS', 'BILL', 'PAY',
  'CASH', 'IN', 'OUT', 'CASH-IN', 'CASH-OUT', 'GCASH', 'INSTAPAY', 'PESONET', 'EXPRESS', 'BANK', 'FUND', 'FUNDS',
]);

export function merchantKey(desc) {
  const all = normDesc(desc)
    .replace(/\b\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?\b/g, ' ') // dates
    .split(' ')
    .filter((w) => w && !DROP_WORDS.has(w));
  const words = all
    .filter((w) => !/^[\d./-]+$/.test(w)) // drop bare numbers (refs, card numbers)
    .filter((w) => w.length > 1 || w === '&');
  if (words.length && words.every((w) => GENERIC.has(w))) {
    // "TRANSFER TO 0917 1234": here the number is the only thing that identifies the recipient.
    return all.filter((w) => w.length > 1).slice(0, 5).join(' ');
  }
  return words.slice(0, 4).join(' ');
}

// A "contains" pattern for a new rule: the words of the merchant key as far as they stand next to
// each other in the description (with a short number, as in 7 ELEVEN). Never only words like
// PAYMENT TO: such a rule would match everyone, so the start of the description is used then.
export function patternFor(desc) {
  const all = normDesc(desc).split(' ');
  let first = -1, last = -1;
  for (const w of merchantKey(desc).split(' ')) {
    const at = all.indexOf(w, last + 1);
    if (at < 0 || (last >= 0 && !all.slice(last + 1, at).every((x) => /^\d{1,3}$/.test(x)))) break;
    if (first < 0) first = at;
    last = at;
  }
  const run = first < 0 ? [] : all.slice(first, last + 1);
  return (run.some((w) => !GENERIC.has(w)) ? run : all.slice(0, 5)).join(' ');
}

// Similar-transaction suggestion ("last time this merchant was Grocery").
export function suggestFromHistory(txn, history) {
  const key = merchantKey(txn.description);
  if (!key) return null;
  // Only words that say who it was with count ("RECEIVED GCASH FROM" says nothing).
  const keyWords = key.split(' ').filter((w) => !GENERIC.has(w));
  // Money to a person: the same two numbers, or it is someone else (your own number is in all).
  const person = keyWords.every((w) => /^\d+$/.test(w));
  const tally = new Map();
  for (const t of history) {
    if (!t.category || t === txn) continue;
    const k2 = merchantKey(t.description);
    if (!k2) continue;
    let score;
    if (k2 === key) score = 3;
    else if (person) continue;
    else if (k2.startsWith(`${key} `) || key.startsWith(`${k2} `)) score = 2;
    else {
      const other = new Set(k2.split(' ').filter((w) => !GENERIC.has(w)));
      const shared = keyWords.filter((w) => other.has(w)).length;
      if (!shared) continue;
      score = (shared / Math.max(keyWords.length, other.size)) * 2;
    }
    if (t.flow !== txn.flow) score -= 1.5;
    if (t.account === txn.account) score += 0.25;
    if (score < 1.2) continue;
    const cur = tally.get(t.category) || { score: 0, example: t };
    cur.score += score;
    if (t.date > cur.example.date) cur.example = t;
    tally.set(t.category, cur);
  }
  let best = null;
  for (const [category, v] of tally) if (!best || v.score > best.score) best = { category, ...v };
  return best;
}

// Starter rules for common Philippine merchants and lenders. Each is only created if exactly
// one of your categories fits its hint, so nothing is guessed when it's ambiguous.
export const SEED_RULES = [
  { text: 'GCREDIT', flow: 'Out', hint: /gcredit/i },
  { text: 'GGIVES', flow: 'Out', hint: /install/i },
  { text: 'GLOAN', flow: 'Out', hint: /install/i },
  { text: 'BILLEASE', flow: 'Out', hint: /install/i },
  { text: 'SPAYLATER', flow: 'Out', hint: /install/i },
  { text: 'ATOME', flow: 'Out', hint: /install/i },
  { text: 'HOME CREDIT', flow: 'Out', hint: /install/i },
  { text: 'TONIK', flow: 'Out', hint: /tonik/i },
  { text: 'CIMB', flow: 'Out', hint: /cimb/i },
  { text: 'FINANCE CHARGE', hint: /fee|interest/i },
  { text: 'INTEREST CHARGE', hint: /fee|interest/i },
  { text: 'LATE CHARGE', hint: /fee|interest/i },
  { text: 'LATE PAYMENT', hint: /fee|interest/i },
  { text: 'ANNUAL FEE', hint: /fee|interest/i },
  { text: 'MERALCO', flow: 'Out', hint: /meralco|electric/i },
  { text: 'GITHUB', flow: 'Out', hint: /bills|subs/i },
  { text: 'NETFLIX', flow: 'Out', hint: /bills|subs/i },
  { text: 'SPOTIFY', flow: 'Out', hint: /bills|subs/i },
  { text: 'HBO', flow: 'Out', hint: /bills|subs/i },
  { text: 'YOUTUBE', flow: 'Out', hint: /bills|subs/i },
];

export function seedRules(categories, today) {
  const out = [];
  for (const seed of SEED_RULES) {
    const fits = categories.filter((c) => c.kind !== 'Transfer' && seed.hint.test(c.name));
    if (fits.length !== 1) continue;
    out.push({ text: seed.text, type: seed.type || 'contains', account: '', flow: seed.flow || '', category: fits[0].name, rename: '', enabled: true, created: today, notes: 'starter rule' });
  }
  return out;
}
