/**
 * Kuwenta payment logger: a Google Apps Script that lives inside your budget sheet.
 *
 * Your phone sends it the text of a payment alert. It adds the payment to the Transactions tab,
 * using your own rules, and answers with what is left in that budget. It runs in your own
 * Google account, can open only the sheet it is attached to, and never keeps the alert itself.
 * How to set it up: README.md in this folder.
 *
 * The functions marked "as in the app" must give the same answers as Kuwenta, so that a payment
 * logged from the phone is recognised when its statement is imported. tests/logger.js checks it.
 *
 * @OnlyCurrentDoc
 */

const PHONE_SOURCE = 'Phone alert'; // Transactions > Source starts with this, as in the app
const TX_COLUMNS = ['Date', 'Account', 'Description', 'Amount', 'Flow', 'Category', 'Note', 'Ref No', 'Match ID', 'ID', 'Source', 'Categorized By'];
const REPEAT_MINUTES = 10; // one payment, two alerts (the app's and a text message)

// ---------------------------------------------------------------- what you run or your phone calls

// Run this once from the editor. It makes the key your phone has to send.
function setup() {
  const props = PropertiesService.getScriptProperties();
  const book = SpreadsheetApp.getActiveSpreadsheet();
  props.setProperty('SHEET', book.getId());
  if (!props.getProperty('KEY')) props.setProperty('KEY', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(18, 42));
  const data = loadBook_(book, new Date());
  console.log(`Ready. The key for your phone is in Project Settings > Script properties > KEY.
Accounts it can log: ${data.accounts.filter((a) => SENDERS[a.parser]).map((a) => a.name).join(', ') || 'none yet (see App Settings > Statement format)'}.
Time zone of this sheet: ${book.getSpreadsheetTimeZone()}. Change it in File > Settings if that is not where you live.`);
}

// Shows what would happen with a made-up alert. Nothing is added to the sheet.
function tryIt() {
  console.log(receive_({ test: 'yes', app: 'GCash', title: 'GCash', text: 'You have paid P150.00 of GCash to 7 Eleven on 12-13-26 03:05:11 PM. Ref. No. 123456789.' }));
}

// Your phone sends lines of plain text: key=, app=, title= and last text=, which may be several
// lines. Optional: account= (a name from App Settings), at= (2026-12-13 15:05), test=yes.
function doPost(e) {
  let reply;
  try {
    const ask = readRequest_(e && e.postData && e.postData.contents);
    const key = plainKey_(PropertiesService.getScriptProperties().getProperty('KEY'));
    reply = key && plainKey_(ask.key) === key ? receive_(ask) : 'Kuwenta: the key does not match.';
  } catch (err) {
    reply = `Kuwenta could not log a payment. ${err.message}`;
  }
  return ContentService.createTextOutput(reply);
}

// Open the address in a browser to see if it works. It shows nothing from your sheet.
function doGet() {
  let state = 'It can reach your sheet.';
  try {
    if (!openBook_().getSheetByName('Transactions')) state = 'But your sheet has no Transactions tab.';
  } catch (err) {
    state = `But it cannot reach your sheet. ${err.message}`;
  }
  return ContentService.createTextOutput(`The Kuwenta logger is on. ${state}`);
}

function readRequest_(raw) {
  const body = String(raw || '').replace(/\r\n?/g, '\n');
  const cut = /(^|\n)text=/i.exec(body);
  const ask = { text: cut ? body.slice(cut.index + cut[0].length) : '' };
  (cut ? body.slice(0, cut.index) : body).split('\n').forEach((line) => {
    const m = /^(\w+)=(.*)$/.exec(line);
    if (m) ask[m[1].toLowerCase()] = m[2].trim();
  });
  return ask;
}

const plainKey_ = (key) => String(key || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// ---------------------------------------------------------------- one alert, from text to answer

// Returns what the phone should show: '' when there is nothing to say.
function receive_(ask) {
  const test = /^(?:y|1|t)/i.test(ask.test || '');
  const skipped = (why) => (test ? `Ignored: ${why}.` : '');
  const sender = senderOf_(ask);
  if (!sender && !ask.account) return skipped('not from GCash or a bank you track');
  const text = alertText_(ask);
  const early = skipReason_(text);
  if (early) return skipped(early);

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const cache = CacheService.getScriptCache();
    const seen = `seen-${shortHash_(`${ask.app}|${text}`)}`;
    if (!test && cache.get(seen)) return ''; // the phone sent the same alert twice
    const book = openBook_();
    const now = new Date();
    const data = loadBook_(book, now);
    const account = data.accounts.find((a) => (ask.account ? a.name.toLowerCase() === ask.account.toLowerCase() : a.parser === sender));
    if (!account) return skipped(`no account for ${ask.account || sender} in App Settings`);

    const read = readPayment_(text, /card/i.test(account.type));
    if (read.skip) return test ? `Ignored: ${read.skip}.` : read.tell || '';
    const t = toTransaction_(read, { account, data, channel: ask.app, when: whenOf_(ask.at, now, book.getSpreadsheetTimeZone()) });
    if (data.transactions.some((o) => isRepeat_(t, o))) return skipped('already in your sheet');
    const guess = fileIt_(t, data);

    if (!test) {
      addRow_(book, data.nextRow, t);
      cache.put(seen, '1', 90);
    }
    return `${test ? 'Test, not added. ' : ''}${answer_(t, read, guess, data)}`;
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------- reading an alert

// Who sent it, by the app's name or, for a text message, the sender's name. The keys are the
// "Statement format" of your accounts in App Settings.
const SENDERS = {
  gcash: /g\s?cash/i,
  unionbank: /union\s?bank/i,
  bdo: /\bbdo\b/i,
  metrobank: /metro\s?bank/i,
};

function senderOf_(ask) {
  const known = Object.keys(SENDERS);
  const title = String(ask.title || '').trim();
  return known.find((k) => SENDERS[k].test(ask.app || ''))
    || known.find((k) => title.search(SENDERS[k]) === 0)
    || '';
}

// The title counts too ("Payment successful"), unless it only names the sender.
function alertText_(ask) {
  const title = String(ask.title || '').trim();
  const isName = !title || (title.length < 20 && Object.keys(SENDERS).some((k) => title.search(SENDERS[k]) === 0));
  return `${isName ? '' : `${title}\n`}${ask.text || ''}`
    .replace(/\u00e2(?:\u201a|\u0082)\u00b1/g, '₱') // a peso sign that was sent in another encoding
    .replace(/\u00e2(?:\u20ac|\u0080)(?:\u2122|\u0099)|[‘’]/g, "'")
    .replace(/[^\S\n]+/g, ' ')
    .trim();
}

const CODE = /\b(?:otp|one[- ]time|passcode|mpin|(?:verification|security|authentication|authori[sz]ation|log-?in|activation) code)\b/i;
const NOT_PESOS = '(?:\\b(?:USD|EUR|JPY|SGD|HKD|GBP|AUD|CAD|KRW|THB|CNY|TWD|MYR|IDR|VND|AED)|US\\$|[$€£¥])\\s?';
const FOREIGN = new RegExp(`${NOT_PESOS}\\d[\\d,]*(?:\\.\\d{1,2})?`, 'i');
const FOREIGN_BEFORE = new RegExp(`${NOT_PESOS}$`, 'i');
const moneyRe_ = () => /(?:\bphp|₱|\bp)\s?(\d[\d,]*(?:\.\d{1,2})?)(?![\d%]|\s?k\b)|(?<![\d.,:/-])(\d[\d,]*\.\d{2})(?![\d:/-]|\.\d)/gi;

// Reasons to drop an alert before the sheet is even opened. One-time codes come first: such a
// text is never read any further. A plain reminder ("never share your OTP") is not a code. Links
// are a sign of adverts and scams, except GCash's own in an alert with a reference number.
function skipReason_(text) {
  const withoutReminders = text.replace(/[^.!?\n]*\b(?:never|not|don't)\b[^.!?\n]*/gi, (s) => (/\d/.test(s) ? s : ' '));
  if (CODE.test(withoutReminders)) return 'it has a one-time code';
  const withoutOwnLink = refIn_(text) ? text.replace(/\bhttps?:\/\/(?:[\w-]+\.)?gcash\.com(?![\w.-])\S*/gi, ' ') : text;
  if (/https?:|www\.|bit\.ly/i.test(withoutOwnLink)) return 'it has a link';
  if (!moneyRe_().test(text) && !FOREIGN.test(text)) return 'no amount in it';
  return '';
}

// Someone's own words, and what follows the payment itself ("If this was not you, call ...").
const MESSAGE = /\s*(?:w\/|\bwith)\s*(?:an?\s+)?(?:msg|message|note)\b[^]*?(?=\.?\s*your (?:new )?(?:gcash )?balance\b|\.?\s*ref(?:erence)?\b|$)/i;
const AFTERWORD = /[.!?\n]\s*(?:if|never|do not|don't|not you|wasn't|didn't|please|call|to report|questions|need help|use now|thank you for using|for (?:more|questions|inquiries|concerns|assistance))\b[^]*$/i;

const SMALL_PRINT = /\b(?:cannot|can't|can not|may not|will not) be (?:\w+ (?:or|and) )?(?:revers|refund|cancel|undo|recall|chang)\w*/gi;

const YOU = "\\byou(?:'ve| have)?(?: just| now| successfully)*";
const DONE = '(?:success\\w*|processed|completed|approved|posted|received|sent|made|charged|debited|paid)\\b';
// "You have paid P150.00": clear enough, whatever else the alert goes on to say.
const PLAIN = new RegExp(`${YOU} (?:paid|sent|received|spent|transferred|bought|purchased|deposited|withdrawn)\\b[^.!?\\n]{0,40}(?:php|₱|\\bp)\\s?\\d`, 'i');
const NOT_YET = /\b(?:about to|will be|being processed|pending|request(?:s|ed|ing)?|due|remind\w*|schedul\w*|expir\w*)\b/i;
const FAILED = /\b(?:fail\w*|unsuccessful|declin\w*|not successful|could not|couldn't|cannot|can't|unable|cancel\w*|insufficient|reject\w*)\b/i;
const GIVEN_BACK = /\b(?:refund(?:ed)?|revers(?:ed|al))\b/i;
const WALLET_IN = new RegExp(`${YOU} (?:received|got|cashed[- ]?in)\\b(?! your)|\\bsent you\\b|\\bcredited\\b[^]{0,60}\\bto your\\b|\\byour (?:\\w+ )?(?:account|wallet|balance)\\b[^.]{0,30}\\bcredited\\b|\\bcash[- ]?in\\b[^]{0,80}\\b(?:success\\w*|received|completed)\\b|\\bwithdrawn\\b[^]{0,30}\\bfrom your\\b[^]{0,30}\\b(?:gsave|savings?)\\b`, 'i');
const WALLET_OUT = new RegExp(`${YOU} (?:paid|sent|bought|purchased|transferred|spent|deposited|cashed[- ]?out|withdr[ae]wn?|used|made)\\b|\\b(?:payment|purchase|transfer|transaction|withdrawal|cash[- ]?out)\\b[^]{0,140}\\b${DONE}|\\breceived your\\b[^.]{0,20}\\bpayment\\b|\\b(?:was|been)\\b[^.]{0,20}\\b(?:charged|debited|deducted|used|paid)\\b|^\\s*(?:paid|sent)\\b`, 'i');
const CARD_PAID = /\b(?:received|for) your\b[^.]{0,30}\bpayment\b|\bpayment\b[^]{0,80}\b(?:to|for|on) your\b[^.]{0,50}\bcard\b|\bcredited\b[^.]{0,40}\bto your\b[^.]{0,40}\bcard\b/i;
const CARD_USED = new RegExp(`${YOU} (?:used|spent|paid|made|purchased)\\b|\\b(?:was|were|been|successfully) (?:just |successfully )*(?:used|charged|made|spent|paid|purchased|swiped|tapped|approved|posted|completed|processed|debited)\\b|\\b(?:purchase|transaction|payment|charge)\\b[^.]{0,25}(?:php|₱|\\bp)\\s?\\d`, 'i');
const PROMO = /\b(?:get|earn|win|won|enjoy|up to|as low as|for every|promo|raffle|vouchers?|t&cs?|dti)\b/i;

// What an alert says: { amount, flow, payee, number, ending, ref, kind }, or { skip } with the
// reason, and { tell } when you should hear about it.
function readPayment_(full, isCard) {
  const text = full.replace(MESSAGE, '').replace(AFTERWORD, '').replace(SMALL_PRINT, ' ');
  const { amount, fee, prize } = amountsIn_(text);
  const ref = refIn_(text);
  const back = GIVEN_BACK.test(text);
  const plain = PLAIN.test(text);
  const unclear = () => (amount == null ? '' : `Kuwenta could not read an alert about ${peso_(amount, true)}. If you paid something, add it in the app.`);
  if (FAILED.test(text) && !back) return { skip: 'nothing was paid', tell: plain ? unclear() : '' };
  if (NOT_YET.test(text) && !back && !plain) return { skip: 'nothing was paid yet' };
  if (prize || (PROMO.test(text) && !ref && !plain && !/\bending\b/i.test(text))) return { skip: 'it looks like a promo' };
  if (isCard && !/\b(?:card|purchase|at)\b/i.test(text)) return { skip: 'it is not about the card' };

  const cardPayment = isCard && !back && CARD_PAID.test(text);
  let flow = '';
  if (back || cardPayment) flow = 'In';
  else if (isCard) flow = CARD_USED.test(text) ? 'Out' : '';
  else if (WALLET_IN.test(text)) flow = 'In';
  else if (WALLET_OUT.test(text)) flow = 'Out';

  if (amount == null) {
    const foreign = flow && FOREIGN.exec(text);
    return { skip: 'no amount in pesos', tell: foreign ? `${foreign[0]} at ${payeeIn_(text, ['at', 'to']) || 'a shop'}: not logged. The amount in pesos comes with your statement.` : '' };
  }
  if (!flow) return { skip: 'it does not say that money was paid or received', tell: ref ? unclear() : '' };

  const lender = isCard ? null : /\b(gloan|ggives|gcredit)\b/i.exec(text);
  const kind = back ? 'refund' : cardPayment ? 'card payment' : /\bload\b/i.test(text) && flow === 'Out' && !isCard ? 'load'
    : /\bbills?\b/i.test(text) ? 'bill' : /\byou(?:'ve| have)? (?:\w+ )?deposited\b/i.test(text) ? 'deposit' : '';
  const ending = /(?<!\byour(?: \w+){0,2} )\b(?:account|acct)\b\.?\s*(?:no\.?|number)?\s*ending\s*(?:in|with)?\s*(\w{2,6})/i.exec(text);
  const words = back ? ['from', 'at', 'to'] : flow === 'In' ? ['from'] : isCard ? ['at', 'to'] : ['to', 'at'];
  const sentYou = flow === 'In' && /(?:^|\n)\s*([^\n]{2,40}?) (?:has |just )?sent you\b/i.exec(text);
  const payee = kind === 'card payment' || kind === 'load' ? '' : payeeIn_(text, words) || (sentYou ? sentYou[1].trim() : '');
  return {
    // The transfer fee is part of the line on your GCash history, so it is added here too.
    amount: round2_(flow === 'Out' ? amount + fee : amount),
    flow,
    payee: payee || (lender ? LENDERS[lender[1].toLowerCase()] : ''),
    number: isCard ? '' : mobileIn_(text, kind === 'load' ? /\bfor\b/i : flow === 'In' ? /\bfrom\b/i : /\bto\b/i),
    ending: ending && !isCard ? ending[1] : '',
    ref,
    kind: kind || (lender && !payee && flow === 'Out' ? 'loan' : ''),
  };
}

const LENDERS = { gloan: 'GLoan', ggives: 'GGives', gcredit: 'GCredit' };

// The first amount is the payment. New balances, limits and the value of a load are not, and a
// fee that comes on top of the payment is kept apart.
function amountsIn_(text) {
  const found = { amount: null, fee: 0, prize: false };
  const re = moneyRe_();
  let m;
  while ((m = re.exec(text))) {
    const value = Number((m[1] || m[2]).replace(/,/g, ''));
    const before = text.slice(Math.max(0, m.index - 50), m.index);
    const after = text.slice(re.lastIndex, re.lastIndex + 30);
    if (!(value > 0) || (!m[1] && FOREIGN_BEFORE.test(before))) continue;
    if (/\b(?:balance|limit|available|remaining|outstanding|minimum)\b[^.]*$/i.test(before)) continue;
    if (/\bfees?\b[^.]*$/i.test(before) || /^\s*(?:\w+ ){0,2}fee\b/i.test(after)) {
      if (!/\binclu\w+\b[^.]*$/i.test(before)) found.fee += value;
      continue;
    }
    if (found.amount != null) continue;
    found.amount = value;
    found.prize = /^\s*(?:\w+ ){0,2}(?:vouchers?|coupons?|points?|off|discount|credit limit)\b/i.test(after);
  }
  return found;
}

function refIn_(text) {
  const m = /\bref(?:erence)?\b\.?\s*(?:no\b|number\b|num\b|#|id\b)?\.?\s*[:#]?\s*(\d{4} \d{3} \d{6}|\d{6,20})(?!\d)/i.exec(text);
  return m ? m[1].replace(/ /g, '') : '';
}

// The mobile number after "to", "from" or "for".
function mobileIn_(text, word) {
  const at = text.search(word);
  const m = at < 0 ? null : /(?:\+?63|\b0)(9\d{9})(?!\d)/.exec(text.slice(at));
  return m ? `0${m[1]}` : '';
}

const NOT_A_PAYEE = /^(?:you\b|your\b(?! cimb| gsave)|purchase\b|buy\b|pay\b|complete\b|be\b|anyone\b|(?:the |this |a )?(?:account|card)\b|(?:php|₱|p)\s?\d|\d{1,2}:\d|\d{1,4}[-/]\w{2,3}[-/]\d|(?:\+?63|0)9[\d*]{9})/i;
const PAYEE_ENDS = new RegExp([
  '\\s+(?:on|last|dated)\\s+(?:\\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)',
  '\\s+(?:has|have|was|were|is|are|via|using|through|thru|w/|success\\w*)(?=\\s|$)',
  '\\s+with\\s+(?:an?\\s+)?(?:account|acct|ref|gcash|card|your|amount)',
  '\\s+(?:of|for|worth|amounting to)\\s+(?:php|₱|p\\s?\\d|your\\b|a\\b)',
  '\\s+(?:account|acct|card ending)\\b',
  '\\s+(?:\\+?63|0)9[\\d*]{9}',
  '\\s+\\d{1,4}[-/]\\w{2,3}[-/]\\d',
  '[,;]?\\s+(?:gcash )?(?:ref(?:erence)?|your|you|if|thank|amount|card)\\b',
  '(?<=[a-z0-9)]{3})(?<!\\b(?:inc|corp|ltd|pte|phils?|bros|dev|mfg))\\.(?=\\s|$)', // the end of a sentence, but not "J. CO", "JUAN D." or "Inc."
  '[!?;\\n(]',
].join('|'), 'i');

// The name after the first of `words` that is followed by one.
function payeeIn_(text, words) {
  for (const word of words) {
    const re = new RegExp(`\\b${word}\\s+`, 'gi');
    let m;
    while ((m = re.exec(text))) {
      const rest = text.slice(m.index + m[0].length);
      if (NOT_A_PAYEE.test(rest)) continue;
      const end = rest.search(PAYEE_ENDS);
      const name = (end < 0 ? rest : rest.slice(0, end)).replace(/^your /i, '').replace(/^[\s.,:-]+|[\s,:-]+$/g, '').slice(0, 60);
      if (name) return name;
    }
  }
  return '';
}

// ---------------------------------------------------------------- from an alert to a row

// Descriptions are worded like the GCash history PDF, so your rules work for both.
function toTransaction_(read, { account, data, channel, when }) {
  const isCard = /card/i.test(account.type);
  const { payee, number, ending, kind, flow } = read;
  const own = number && kind !== 'load' ? ownNumber_(data.transactions) : '';
  const named = payee || (flow === 'In' ? 'unknown sender' : 'unknown shop');
  let description;
  if (kind === 'card payment') description = 'Card payment received';
  else if (kind === 'refund') description = `Refund from ${payee || 'a shop'}`;
  else if (isCard) description = named;
  else if (kind === 'load') description = `Buy Load Transaction for ${number || 'a phone'}`;
  else if (kind === 'loan') description = `${payee} Repayment`;
  else if (kind === 'deposit') description = `Sent GCash to ${payee || 'savings'}`;
  else if (ending) description = `${flow === 'In' ? 'Received GCash from' : 'Sent GCash to'} ${payee || 'a bank'} with account ending in ${ending}`;
  else if (number) description = flow === 'In' ? `Transfer from ${number}${own ? ` to ${own}` : ''}` : `Transfer${own ? ` from ${own}` : ''} to ${number}`;
  else if (flow === 'In') description = `Received GCash from ${named}`;
  else description = `${kind === 'bill' ? 'Bills Payment' : 'Payment'} to ${named}`;
  const t = {
    date: when.date, time: when.time, account: account.name, description, amount: read.amount, flow,
    category: '', note: number && payee ? payee : '', ref: read.ref,
    source: `${PHONE_SOURCE}, ${String(channel || 'phone').replace(/[^\w .-]/g, '').slice(0, 30)}`, by: '',
  };
  // Two equal payments to one shop on one day have no reference number to tell them apart.
  const ids = new Set(data.transactions.map((o) => o.id));
  const base = fingerprintBase_(t);
  let n = 1;
  do { t.id = `T${shortHash_(n > 1 ? `${base}#${n}` : base)}`; n++; } while (!t.ref && ids.has(t.id));
  return t;
}

// Your own number, as the GCash lines already in the sheet show it.
function ownNumber_(transactions) {
  const count = {};
  transactions.forEach((t) => {
    const m = /^Transfer from (\d{10,12}) to (\d{10,12})$/i.exec(t.description);
    const mine = m && (t.flow === 'Out' ? m[1] : m[2]);
    if (mine) count[mine] = (count[mine] || 0) + 1;
  });
  return Object.keys(count).sort((a, b) => count[b] - count[a])[0] || '';
}

// Is `o` the same payment? Reference numbers decide when both have one of the same kind (a text
// message may carry a shorter number than the app). If not, two alerts from different places a
// few minutes apart are one payment; two from the same place are two payments.
function isRepeat_(t, o) {
  if (o.account !== t.account || o.flow !== t.flow || Math.abs(o.amount - t.amount) > 0.005) return false;
  if (t.ref && o.ref && t.ref.length === o.ref.length) return t.ref === o.ref;
  return o.source !== t.source && Boolean(o.date) && Math.abs(minutesOf_(t) - minutesOf_(o)) <= REPEAT_MINUTES;
}

// Fills in the category from your rules. Without one the line waits on the Categorize page, and
// what that page will suggest, from what you chose for the same shop or person, is returned.
function fileIt_(t, data) {
  const rule = matchRule_(t, compileRules_(data.rules));
  const kindOf = (name) => (data.categories.find((c) => c.name === name) || {}).kind;
  if (rule && !(kindOf(rule.category) === 'Transfer' && asksForWallet_(t, data.accounts))) {
    t.category = rule.category;
    t.by = `rule ${ruleLabel_(rule)}`;
    if (rule.rename) { t.note = `Alert: ${t.description}`; t.description = rule.rename; }
    return '';
  }
  if (t.description === 'Card payment received' && kindOf('Card Payment')) {
    t.category = 'Card Payment';
    t.by = 'card payment alert';
    return '';
  }
  return rule ? '' : suggest_(t, data.transactions.filter((o) => !/^W/.test(o.matchId)));
}

// Money that went to another of your own wallets: the app asks which one, so the line waits.
function asksForWallet_(t, accounts) {
  if (t.flow === 'Out' && /\bATM\b|CASH[\s-]?OUT|WITHDRAW/i.test(t.description)) return accounts.some((a) => /^cash$/i.test(a.type));
  return accounts.some((a) => a.name !== t.account && !/card|^cash$/i.test(a.type)
    && Object.keys(SENDERS).some((k) => k !== 'gcash' && SENDERS[k].test(a.name) && SENDERS[k].test(t.description)));
}

// ---------------------------------------------------------------- what is left

function answer_(t, read, guess, data) {
  const who = read.payee || (read.number ? `…${read.number.slice(-4)}` : t.description);
  const lines = [`${t.flow === 'In' ? '+' : ''}${peso_(t.amount, true)} · ${who}`];
  if (t.category) lines.push(budgetLine_(t, t.category, data));
  else lines.push(`${guess ? `Like last time? ${budgetLine_(t, guess, data)}. ` : ''}Choose its category in Kuwenta.`);
  if (t.flow === 'Out') lines.push(notCounted_(t, data));
  return lines.filter(Boolean).join('\n');
}

// Earlier payments of this half-month that still have no category are in none of the budgets.
function notCounted_(t, data) {
  const half = halfOf_(t.date, data.cutoff).key;
  const open = data.transactions.filter((o) => !o.category && o.flow === 'Out' && o.date && halfOf_(o.date, data.cutoff).key === half);
  return open.length ? `Not counted yet: ${peso_(open.reduce((sum, o) => sum + o.amount, 0))} in ${open.length} payment${open.length === 1 ? '' : 's'} without a category.` : '';
}

function budgetLine_(t, name, data) {
  const { kind, planHeader } = data.categories.find((c) => c.name === name) || { kind: 'Expense', planHeader: '' };
  if (kind === 'Transfer') return `${name}: not counted in your budget`;
  const half = halfOf_(t.date, data.cutoff);
  const used = round2_(data.transactions.filter((o) => o.category === name && o.date && halfOf_(o.date, data.cutoff).key === half.key)
    .concat(t).reduce((sum, o) => sum + effect_(o, kind), 0));
  const plan = planned_(data.plan, half.key, planHeader);
  const until = `until ${half.ends}`;
  if (kind === 'Income') return `${name}: ${peso_(used)} received${plan ? ` of ${peso_(plan)} planned` : ''} ${until}`;
  if (!plan) return `${name}: ${peso_(used)} this half-month, nothing planned`;
  if (kind === 'Debt Payment') return `${name}: ${peso_(used)} paid of ${peso_(plan)} planned ${until}`;
  const left = round2_(plan - used);
  if (left < 0) return `${name}: over by ${peso_(-left)} (${peso_(plan)} planned ${until})`;
  return `${name}: ${left <= plan * 0.2 ? 'only ' : ''}${peso_(left)} left of ${peso_(plan)} ${until}`;
}

function planned_(plan, key, planHeader) {
  const col = planHeader ? (plan[0] || []).map(text_).lastIndexOf(planHeader.trim()) : -1;
  const row = plan.slice(1).find((r) => halfKey_(r[0]) === key);
  const value = row && col >= 0 ? row[col] : 0;
  return typeof value === 'number' ? value : Number(String(value || '').replace(/[^\d.-]/g, '')) || 0;
}

// "₱1,250", or with centavos when `exact` and there are any.
function peso_(n, exact) {
  const s = exact && n % 1 ? n.toFixed(2) : String(Math.round(n));
  return `₱${s.replace(/\B(?=(\d{3})+(?!\d))(?<!\.\d*)/g, ',')}`;
}

// ---------------------------------------------------------------- half-month pay periods

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Day 1 to the cutoff is the 1st half. { key: '2026-12-1', ends: 'Dec 15' }
function halfOf_(iso, cutoff) {
  const [y, m, d] = iso.split('-').map(Number);
  const half = d <= cutoff ? 1 : 2;
  return { key: `${y}-${m}-${half}`, ends: `${MONTHS[m - 1]} ${half === 1 ? cutoff : new Date(Date.UTC(y, m, 0)).getUTCDate()}` };
}

// The same key for a label in your plan: "Dec 1st Half '26". As in the app (periods.js).
function halfKey_(label) {
  const m = /^\s*(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(1st|2nd|first|second)\s+half\s*['‘’`]?\s*(\d{4}|\d{2})\s*$/i.exec(String(label == null ? '' : label));
  if (!m) return '';
  const year = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
  return `${year}-${MONTHS.findIndex((x) => x.toLowerCase() === m[1].toLowerCase()) + 1}-${/^(1st|first)$/i.test(m[2]) ? 1 : 2}`;
}

// ---------------------------------------------------------------- the sheet

// @OnlyCurrentDoc limits this script to the sheet it is attached to.
function openBook_() {
  const book = SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET'));
  if (!book) throw new Error('It cannot reach your sheet. Run setup again.');
  return book;
}

const text_ = (v) => (v == null ? '' : String(v).trim());

function loadBook_(book, now) {
  const rows = (name, from, cols) => {
    const tab = book.getSheetByName(name);
    if (!tab) throw new Error(`The “${name}” tab is missing.`);
    const count = tab.getLastRow() - from + 1;
    return count > 0 ? tab.getRange(from, 1, count, cols || tab.getLastColumn()).getValues() : [];
  };
  const zone = book.getSpreadsheetTimeZone();
  const settings = rows('App Settings', 1, 4);
  const setting = (row) => (settings[row - 1] || [])[1];
  const cutoff = Number(setting(2)) || 15;
  const planTab = text_(setting(3));
  const tx = rows('Transactions', 1, TX_COLUMNS.length);
  if (TX_COLUMNS.some((name, i) => text_(tx[0] && tx[0][i]) !== name)) throw new Error('The Transactions tab has other columns than expected.');
  let nextRow = tx.length + 1; // below the last row that holds something
  while (nextRow > 2 && tx[nextRow - 2].every((v) => v === '' || v == null)) nextRow--;
  return {
    cutoff,
    nextRow,
    accounts: settings.slice(8).filter((r) => text_(r[0])).map((r) => ({ name: text_(r[0]), type: text_(r[1]) || 'Other', parser: text_(r[2]).toLowerCase() })),
    categories: rows('Categories', 2, 5).filter((r) => text_(r[0])).map((r) => ({ name: text_(r[0]), kind: text_(r[1]) || 'Expense', planHeader: text_(r[3]) })),
    rules: rows('Rules', 2, 9).map((r) => ({
      text: text_(r[0]), type: text_(r[1]) || 'contains', account: text_(r[2]), flow: text_(r[3]), category: text_(r[4]), rename: text_(r[5]),
      enabled: !(r[6] === false || /^(false|no|0)$/i.test(text_(r[6]))),
    })),
    plan: planTab && book.getSheetByName(planTab) ? rows(planTab, Number(setting(5)) || 1) : [],
    transactions: tx.slice(1).filter((r) => text_(r[0]) && text_(r[3])).map((r) => Object.assign(dateOf_(r[0], now, zone), {
      account: text_(r[1]), description: text_(r[2]), amount: Math.abs(Number(r[3]) || 0), flow: /^in/i.test(text_(r[4])) ? 'In' : 'Out',
      category: text_(r[5]), ref: text_(r[7]), matchId: text_(r[8]), id: text_(r[9]), source: text_(r[10]),
    })),
  };
}

// Dates matter only around now: older rows keep an empty date, which saves a lot of time.
function dateOf_(v, now, zone) {
  if (v instanceof Date) {
    if (Math.abs(v - now) > 40 * 86400000) return { date: '', time: '' };
    const [date, time] = Utilities.formatDate(v, zone, 'yyyy-MM-dd HH:mm').split(' ');
    return { date, time };
  }
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/.exec(text_(v));
  if (iso) return { date: iso[1], time: iso[2] || '' };
  const minutes = typeof v === 'number' && v > 20000 ? Math.round(v * 1440) : 0;
  return minutes ? isoOf_(minutes) : { date: '', time: '' };
}

// The phone's own clock when it sends one (and it is about right), or the time it is now.
function whenOf_(at, now, zone) {
  const [date, time] = Utilities.formatDate(now, zone, 'yyyy-MM-dd HH:mm').split(' ');
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T]+(\d{1,2}):(\d{2})/.exec(at || '');
  if (!m) return { date, time };
  const pad = (n) => String(n).padStart(2, '0');
  const sent = { date: `${m[1]}-${pad(m[2])}-${pad(m[3])}`, time: `${pad(m[4])}:${m[5]}` };
  const late = minutesOf_({ date, time }) - minutesOf_(sent);
  return late > -24 * 60 && late < 7 * 24 * 60 ? sent : { date, time };
}

// Sheets counts days from December 30, 1899. Whole minutes, as in the app.
function minutesOf_(t) {
  const [y, m, d] = t.date.split('-').map(Number);
  const [hh, mm] = (t.time || '0:0').split(':').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 60000) + hh * 60 + mm;
}
function isoOf_(minutes) {
  const iso = new Date(Date.UTC(1899, 11, 30) + minutes * 60000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

// The leading apostrophe makes Sheets keep a text as it is: reference numbers keep their zeros,
// and nothing in an alert can become a formula.
function addRow_(book, row, t) {
  const tab = book.getSheetByName('Transactions');
  if (row > tab.getMaxRows()) tab.insertRowsAfter(tab.getMaxRows(), 500);
  const plain = (v) => (v ? `'${v}` : '');
  tab.getRange(row, 1, 1, TX_COLUMNS.length).setValues([[
    minutesOf_(t) / 1440, plain(t.account), plain(t.description), t.amount, t.flow, plain(t.category),
    plain(t.note), plain(t.ref), '', plain(t.id), plain(t.source), plain(t.by),
  ]]);
  SpreadsheetApp.flush();
}

// ---------------------------------------------------------------- as in the app

const round2_ = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100; // util.js

function normDesc_(str) { // util.js
  return String(str || '').toUpperCase().replace(/[^A-Z0-9&@./\- ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function shortHash_(str) { // util.js
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, '0');
}

function fingerprintBase_(t) { // matcher.js
  const amt = Number(t.amount).toFixed(2);
  return t.ref ? `${t.account}|ref:${t.ref}|${amt}|${t.flow}` : `${t.account}|${t.date}|${amt}|${t.flow}|${normDesc_(t.description).slice(0, 48)}`;
}

function effect_(t, kind) { // budget.js
  if (kind === 'Transfer') return 0;
  if (kind === 'Income') return t.flow === 'In' ? t.amount : -t.amount;
  if (kind === 'Debt Payment') return t.amount;
  return t.flow === 'Out' ? t.amount : -t.amount;
}

function compileRules_(rules) { // rules.js
  const out = [];
  rules.forEach((r) => {
    if (r.enabled === false || !r.text || !r.category) return;
    const needle = normDesc_(r.text);
    let test;
    try {
      if (r.type === 'regex') {
        const re = new RegExp(r.text, 'i');
        test = (norm, raw) => re.test(raw);
      } else if (r.type === 'starts with') test = (d) => d.startsWith(needle);
      else if (r.type === 'exact') test = (d) => d === needle;
      else test = (d) => d.includes(needle);
    } catch (err) {
      return; // a bad regex: skip that rule
    }
    out.push(Object.assign({ test }, r));
  });
  return out;
}

function matchRule_(t, compiled) { // rules.js
  const d = normDesc_(t.description);
  return compiled.find((r) => !(r.account && r.account !== t.account) && !(r.flow && r.flow !== t.flow) && r.test(d, String(t.description || ''))) || null;
}

const ruleLabel_ = (r) => `${r.type && r.type !== 'contains' ? `${r.type} ` : ''}"${r.text}"`; // rules.js

const DROP_WORDS = new Set([
  'POS', 'PURCHASE', 'PURCHASES', 'ONLINE', 'INTL', 'INTERNATIONAL', 'PH', 'PHL', 'PHILIPPINES', 'PHP',
  'MANILA', 'MAKATI', 'PASIG', 'TAGUIG', 'QUEZON', 'CITY', 'MANDALUYONG', 'PARANAQUE', 'PASAY', 'CAVITE',
  'INC', 'INC.', 'CORP', 'CORP.', 'CORPORATION', 'CO', 'CO.', 'LTD', 'THE', 'VIA', 'REF', 'NO', 'NO.',
]);
const GENERIC = new Set([
  'TRANSFER', 'TO', 'FROM', 'SEND', 'SENT', 'MONEY', 'RECEIVED', 'RECEIVE', 'PAYMENT', 'BILLS', 'BILL', 'PAY',
  'CASH', 'IN', 'OUT', 'CASH-IN', 'CASH-OUT', 'GCASH', 'INSTAPAY', 'PESONET', 'EXPRESS', 'BANK', 'FUND', 'FUNDS',
]);

function merchantKey_(desc) { // rules.js
  const all = normDesc_(desc).replace(/\b\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?\b/g, ' ').split(' ').filter((w) => w && !DROP_WORDS.has(w));
  const words = all.filter((w) => !/^[\d./-]+$/.test(w)).filter((w) => w.length > 1 || w === '&');
  if (words.length && words.every((w) => GENERIC.has(w))) return all.filter((w) => w.length > 1).slice(0, 5).join(' ');
  return words.slice(0, 4).join(' ');
}

function suggest_(t, history) { // rules.js, suggestFromHistory
  const key = merchantKey_(t.description);
  const named = (k) => k.split(' ').filter((w) => w && !GENERIC.has(w));
  const words = named(key);
  if (!key) return '';
  const person = words.every((w) => /^\d+$/.test(w));
  const tally = {};
  history.forEach((o) => {
    const other = o.category ? merchantKey_(o.description) : '';
    if (!other) return;
    let score;
    if (other === key) score = 3;
    else if (person) return;
    else if (other.startsWith(`${key} `) || key.startsWith(`${other} `)) score = 2;
    else {
      const theirs = new Set(named(other));
      const shared = words.filter((w) => theirs.has(w)).length;
      if (!shared) return;
      score = (shared / Math.max(words.length, theirs.size)) * 2;
    }
    if (o.flow !== t.flow) score -= 1.5;
    if (o.account === t.account) score += 0.25;
    if (score >= 1.2) tally[o.category] = (tally[o.category] || 0) + score;
  });
  return Object.keys(tally).reduce((best, c) => (!best || tally[c] > tally[best] ? c : best), '');
}
