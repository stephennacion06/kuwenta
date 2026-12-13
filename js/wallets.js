// Wallets: GCash, the cash in your pocket, a bank account. A wallet's balance is the last time
// you counted it plus everything recorded since, so you never need to know what it held months
// ago. Counting again shows exactly how much went unrecorded in between.
//
// Moving your own money (an ATM withdrawal, GCash to a bank) is one transaction on the wallet it
// left, plus an "other side" row Kuwenta keeps on the wallet it reached. Both are transfers, so
// the budget ignores them; only what you then spend counts.
import { momentOf, atMoment, minutesOf, nowTime, todayISO, serialFromISO, fmtDate, round2, shortHash, daysBetween } from './util.js';
import { BANK_PATTERNS, bankOfAccount } from './matcher.js';
import { merchantKey } from './rules.js';

export const HAND_SOURCE = 'Added by hand';
export const MOVE_SOURCE = 'Moved by hand';
export const SIDE_SOURCE = 'Other side of a transfer';
export const FEE_SOURCE = 'Fee of a transfer';
export const PHONE_SOURCE = 'Phone alert'; // logged by logger/logger.js, followed by the app that sent the alert

export const isWallet = (account) => Boolean(account) && !/card/i.test(account.type || '');
export const isCash = (account) => /^cash$/i.test(account?.type || '');
export const walletsOf = (data) => data.accounts.filter(isWallet);

// ---- balances ----

// Everything recorded on a wallet. "Ignore" is for failed, reversed and duplicate lines: they
// never moved money.
const linesOf = (data, wallet) => data.transactions
  .filter((t) => t.account === wallet && t.date && t.category !== 'Ignore')
  .map((t) => ({ t, at: momentOf(t) }));

// Money in and out after one moment, up to and including another.
function flows(lines, after, upTo = Infinity) {
  const hit = lines.filter((l) => l.at > after && l.at <= upTo).map((l) => l.t);
  const sum = (flow) => round2(hit.filter((t) => t.flow === flow).reduce((s, t) => s + t.amount, 0));
  const inn = sum('In'), out = sum('Out');
  return { in: inn, out, net: round2(inn - out), lines: hit };
}

const countsOf = (data, wallet) => (data.checks || []).filter((c) => c.account === wallet).sort((a, b) => momentOf(a) - momentOf(b));

// A wallet now, and each of its counts with what the records said at that moment. `diff` is
// counted minus recorded (null for the first count: there is nothing to compare it with).
export function walletState(data, account) {
  const lines = linesOf(data, account.name);
  const counts = countsOf(data, account.name);
  const checks = counts.map((check, i) => {
    const prev = counts[i - 1] || null;
    if (!prev) return { account, check, prev, expected: null, diff: null };
    const expected = round2(prev.amount + flows(lines, momentOf(prev), momentOf(check)).net);
    return { account, check, prev, expected, diff: round2(check.amount - expected) };
  });
  const last = checks[checks.length - 1] || null;
  const since = flows(lines, last ? momentOf(last.check) : -Infinity);
  return { account, checks, last, since, balance: last ? round2(last.check.amount + since.net) : null };
}

// What the records say a wallet held at a moment (null before its first count).
export function expectedAt(data, wallet, moment) {
  const prev = countsOf(data, wallet).filter((c) => momentOf(c) < moment).pop();
  return prev ? round2(prev.amount + flows(linesOf(data, wallet), momentOf(prev), moment).net) : null;
}

export function moneyOnHand(data) {
  const states = walletsOf(data).map((a) => walletState(data, a));
  const counted = states.filter((s) => s.balance != null);
  const differences = states.flatMap((s) => s.checks.filter((c) => c.diff)).sort((a, b) => momentOf(b.check) - momentOf(a.check));
  return { states, counted, total: round2(counted.reduce((sum, s) => sum + s.balance, 0)), differences };
}

// When something typed in by hand happened. On a day you also counted, it has to land on the
// right side of that count: before it (the count already includes it) or after (it changes the
// balance). `counts` are the counts of the wallets involved.
export function timeByHand(date, counts, before) {
  const times = counts.filter((c) => c.date === date).map((c) => minutesOf(c.time));
  const now = date === todayISO() ? minutesOf(nowTime()) : 0;
  const min = !times.length ? now : before ? Math.min(...times) : Math.max(now, Math.min(1439, Math.max(...times) + 1));
  return atMoment(serialFromISO(date) * 1440 + min).time;
}

// The same for a line that explains a difference: after the earlier count, up to the later one.
export function timeBetween(date, prev, check) {
  if (date === check.date) return check.time || '';
  if (date === prev.date) return atMoment(serialFromISO(date) * 1440 + Math.min(1439, minutesOf(prev.time) + 1)).time;
  return '';
}

// ---- moving money between your own wallets ----

export const isMoveId = (id) => /^W/.test(id || '');
export const isOtherSide = (t) => t.source === SIDE_SOURCE || t.source === FEE_SOURCE;
export const isByHand = (t) => [HAND_SOURCE, MOVE_SOURCE, SIDE_SOURCE, FEE_SOURCE].includes(t.source);
export const isFromPhone = (t) => (t.source || '').startsWith(PHONE_SOURCE);

// The rows Kuwenta added for a transfer, given the transaction it belongs to.
export const sidesOf = (t, transactions) => (isMoveId(t.matchId) && !isOtherSide(t)
  ? transactions.filter((o) => o !== t && o.matchId === t.matchId && isOtherSide(o)) : []);

// The wallet on the other end of a transfer, or ''.
export function otherWallet(t, transactions) {
  if (!isMoveId(t.matchId)) return '';
  return transactions.find((o) => o.matchId === t.matchId && o.account !== t.account)?.account || '';
}

export const transferCategory = (categories) => {
  const list = categories.filter((c) => c.kind === 'Transfer');
  return (list.find((c) => /own accounts/i.test(c.name)) || list.find((c) => /transfer/i.test(c.name)))?.name || 'Transfer (own accounts)';
};
export const feeCategory = (categories) => categories.find((c) => c.kind === 'Expense' && /\bfees?\b/i.test(c.name))?.name || '';

// The other side of a statement line. `other` is the amount on the other wallet when a fee was
// taken: 1,018 left GCash but the ATM gave 1,000, or the bank took 1,015 to send 1,000. The
// statement line keeps its amount; the fee is its own row, so it lands in the budget.
export function otherSideRows(t, wallet, { other, categories }) {
  const out = t.flow === 'Out';
  const matchId = `W${shortHash(`${t.id}|${wallet}`).slice(-8)}`;
  const row = (key, rest) => ({ id: `T${shortHash(`${key}|${t.id}|${wallet}`)}`, date: t.date, time: t.time || '', account: wallet, note: '', ref: '', matchId, by: 'you', ...rest });
  const rows = [row('side', { description: `${out ? 'From' : 'To'} ${t.account}: ${t.description}`, amount: t.amount, flow: out ? 'In' : 'Out', category: transferCategory(categories), source: SIDE_SOURCE })];
  const fee = other > 0 ? round2(out ? t.amount - other : other - t.amount) : 0;
  if (fee > 0) rows.push(row('fee', { description: `Fee: ${t.description}`, amount: fee, flow: 'Out', category: feeCategory(categories), source: FEE_SOURCE }));
  return rows;
}

// A move typed in by hand, before any statement shows it. `seed` makes its ids unique.
export function moveRows({ date, time = '', from, to, amount, fee = 0, categories }, seed) {
  const matchId = `W${shortHash(`move|${seed}`).slice(-8)}`;
  const category = transferCategory(categories);
  const row = (key, rest) => ({ id: `T${shortHash(`${key}|move|${seed}`)}`, date, time, note: '', ref: '', matchId, by: 'you', ...rest });
  const rows = [
    row('out', { account: from, description: `Moved to ${to}`, amount, flow: 'Out', category, source: MOVE_SOURCE }),
    row('in', { account: to, description: `Moved from ${from}`, amount, flow: 'In', category, source: SIDE_SOURCE }),
  ];
  if (fee > 0) rows.push(row('fee', { account: from, description: `Fee for moving money to ${to}`, amount: fee, flow: 'Out', category: feeCategory(categories), source: FEE_SOURCE }));
  return rows;
}

// ---- guesses ----

const CASH_OUT = /\bATM\b|CASH[\s-]?OUT|WITHDRAW/i;

// Which of your wallets an uncategorized wallet line probably went to (or came from): the same
// one as last time, cash for an ATM, or a bank you track. `early` means the line is from before
// that wallet was first counted, so it cannot change its balance.
export function suggestMove(t, data) {
  const from = data.accounts.find((a) => a.name === t.account);
  if (!isWallet(from) || t.matchId) return null;
  const others = walletsOf(data).filter((a) => a !== from);
  const found = (account, why) => {
    const first = countsOf(data, account.name)[0];
    return { wallet: account.name, cash: isCash(account), why, first: first || null, early: !first || momentOf(t) <= momentOf(first) };
  };
  const key = merchantKey(t.description);
  const before = data.transactions
    .filter((o) => o !== t && o.account === t.account && o.flow === t.flow && isMoveId(o.matchId) && !isByHand(o) && merchantKey(o.description) === key)
    .sort((a, b) => momentOf(b) - momentOf(a))[0];
  const again = before && others.find((a) => a.name === otherWallet(before, data.transactions));
  if (again) return found(again, `Like the one on ${fmtDate(before.date)}`);
  if (t.flow === 'Out' && CASH_OUT.test(t.description)) {
    const cash = others.find(isCash);
    if (cash) return found(cash, 'Looks like cash taken out');
  }
  if (/\b(CARD|BILLS?|LOAN)\b/i.test(t.description)) return null;
  for (const a of others) {
    const bank = isCash(a) ? null : bankOfAccount(a);
    if (bank && BANK_PATTERNS[bank].test(t.description)) return found(a, 'The description names this bank');
  }
  return null;
}

// A rule can say "this is a transfer" but not which wallet got the money, so lines that look
// like a move to one of your wallets are left for you to confirm.
export function asksForWallet(t, category, data) {
  if (category !== transferCategory(data.categories)) return false;
  const move = suggestMove(t, data);
  return Boolean(move && !move.early);
}

// 1,018 out usually means 1,000 in your hand and an 18 fee.
const MAX_FEE = 30; // ATM and bank transfer fees run from about 10 to 25 pesos
export function guessArrived(amount) {
  const rest = round2(amount % 100);
  return amount > 100 && rest > 0 && rest <= MAX_FEE ? round2(amount - rest) : amount;
}
export const isUsualFee = (fee) => fee > 0 && fee <= MAX_FEE;

// Statement lines you already recorded yourself, or that your phone logged: same account,
// direction and amount, within two days. Gives each such line { rows, fee }: the rows it stands
// for, and the fee it shows that was not recorded. A move's rows on one wallet may be one line
// on its statement (amount and fee together) or several, so both are tried. Each row stands for
// one line only.
export function matchByHand(lines, transactions) {
  const signed = (t) => (t.flow === 'In' ? t.amount : -t.amount);
  const groups = new Map();
  for (const t of transactions) {
    if (!isByHand(t) && !isFromPhone(t)) continue;
    const key = isMoveId(t.matchId) ? `${t.matchId}|${t.account}` : t.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const options = [...groups.values()].flatMap((rows) => [
    ...rows.map((t) => ({ rows: [t], value: signed(t), noFee: rows.length === 1 && t.source === MOVE_SOURCE })),
    ...(rows.length > 1 ? [{ rows, value: round2(rows.reduce((s, t) => s + signed(t), 0)) }] : []),
  ]);
  const pairs = [];
  for (const line of lines) {
    for (const { rows, value, noFee } of options) {
      const own = rows[0];
      const days = Math.abs(daysBetween(own.date, line.date));
      if (own.account !== line.account || days > 2) continue;
      const fee = round2(value - signed(line));
      if (isFromPhone(own)) {
        // Reference numbers decide when both have one of the same kind (a text message may carry
        // a shorter one). An alert may leave the fee out; the time then shows it is the same.
        const comparable = own.ref && line.ref && own.ref.length === line.ref.length;
        const apart = own.time && line.time ? Math.abs(momentOf(own) - momentOf(line)) : null;
        const same = comparable ? own.ref === line.ref && own.flow === line.flow : fee === 0 || (isUsualFee(fee) && apart != null && apart <= 5);
        if (same) pairs.push({ line, rows, fee, rank: comparable ? -1 : (apart == null ? days : apart / 1440) + (fee ? 10 : 0) });
      } else if (fee === 0 || (noFee && isUsualFee(fee))) pairs.push({ line, rows, fee, rank: days + (fee ? 10 : 0) });
    }
  }
  const used = new Set();
  const twins = new Map();
  for (const { line, rows, fee } of pairs.sort((a, b) => a.rank - b.rank)) {
    if (twins.has(line) || rows.some((r) => used.has(r))) continue;
    rows.forEach((r) => used.add(r));
    twins.set(line, { rows, fee });
  }
  return twins;
}

// What a statement line corrects on the row your phone logged for it.
export const fixFromStatement = (own, line) => ({
  ...(own.amount !== line.amount ? { amount: line.amount } : {}),
  ...(/\bunknown (shop|sender)\b/.test(own.description) ? { description: line.description } : {}),
});

// The fee row for a move that was typed in without one, once its statement line shows it.
export const missingFee = (move, fee, line, categories) => ({
  id: `T${shortHash(`fee|${move.id}`)}`, date: line.date, time: line.time || '', account: move.account, description: `Fee: ${line.description}`, amount: fee, flow: 'Out',
  category: feeCategory(categories), note: '', ref: '', matchId: move.matchId, by: 'you', source: FEE_SOURCE,
});
