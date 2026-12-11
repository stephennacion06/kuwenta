// Budget math shared by the dashboard (the sheet does the same with SUMIFS formulas).
import { periodLabel, sortPeriods } from './periods.js';
import { round2, todayISO } from './util.js';

export const kindMap = (categories) => new Map(categories.map((c) => [c.name, c.kind]));

// Signed effect of one transaction on its category: positive = spent (or received, for income).
export function effect(t, kind) {
  if (!t.category) return 0;
  const amt = Number(t.amount) || 0;
  switch (kind) {
    case 'Transfer': return 0;
    case 'Income': return t.flow === 'In' ? amt : -amt;
    case 'Debt Payment': return amt;
    default: return t.flow === 'Out' ? amt : -amt; // Expense: refunds reduce spending
  }
}

export function labelFor(t, settings) {
  return periodLabel(t.date, settings.cutoff || 15, settings.apos ?? "'");
}

export function computeActuals(data) {
  const kinds = kindMap(data.categories);
  const accounts = new Map(data.accounts.map((a) => [a.name, a]));
  const per = new Map();
  for (const t of data.transactions) {
    if (!t.date) continue;
    const label = labelFor(t, data.settings);
    let p = per.get(label);
    if (!p) per.set(label, (p = { byCat: new Map(), income: 0, spend: 0, card: 0, uncategorized: 0, count: 0 }));
    p.count++;
    if (!t.category) { p.uncategorized++; continue; }
    const kind = kinds.get(t.category) || 'Expense';
    const e = effect(t, kind);
    if (kind === 'Transfer') continue;
    p.byCat.set(t.category, round2((p.byCat.get(t.category) || 0) + e));
    if (kind === 'Income') p.income = round2(p.income + e);
    else {
      p.spend = round2(p.spend + e);
      if (kind === 'Expense' && /card/i.test(accounts.get(t.account)?.type || '')) p.card = round2(p.card + e);
    }
  }
  return per;
}

export function planFor(data, label) {
  const m = data.plan?.byPeriod?.get(label) || new Map();
  const kinds = kindMap(data.categories);
  let income = 0, spend = 0;
  for (const [cat, v] of m) {
    const k = kinds.get(cat);
    if (k === 'Income') income += v;
    else if (k === 'Expense' || k === 'Debt Payment') spend += v;
  }
  return { byCat: m, income: round2(income), spend: round2(spend) };
}

export function allPeriods(data) {
  const fromTxns = data.transactions.filter((t) => t.date).map((t) => labelFor(t, data.settings));
  return sortPeriods([...(data.plan?.periods || []), ...fromTxns]);
}

export function currentPeriod(data) {
  return periodLabel(todayISO(), data.settings.cutoff || 15, data.settings.apos ?? "'");
}
