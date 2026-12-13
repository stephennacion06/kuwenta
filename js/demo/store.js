// Same interface as GoogleStore, backed by this browser's localStorage and fictional data.
import { makeDemo } from './data.js';

const KEY = 'kuwenta.demo.v2';

function hydrate(state) {
  const byPeriod = new Map(state.plan.periods.map((p) => [p, new Map(Object.entries(state.plan.values[p] || {}))]));
  return { ...state, spreadsheetId: null, hasWallets: true, plan: { periods: state.plan.periods, byPeriod, header: state.planHeader } };
}

const strip = (t) => {
  const { date, time, account, description, amount, flow, category, note, ref, matchId, id, source, by, row } = t;
  return { date, time: time || '', account, description, amount, flow, category: category || '', note: note || '', ref: ref || '', matchId: matchId || '', id, source: source || '', by: by || '', row };
};

export class DemoStore {
  constructor() { this.kind = 'demo'; }

  read() {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
  }

  write(state) { localStorage.setItem(KEY, JSON.stringify(state)); }

  async inspect() { return { title: 'Demo budget', isSetUp: true, plans: [], tabs: [] }; }

  async load() {
    let state = this.read();
    if (!state) { state = makeDemo(); this.write(state); }
    return hydrate(state);
  }

  async canEdit() { return true; }

  async appendTransactions(txns) {
    const state = this.read() || makeDemo();
    for (const t of txns) {
      t.row = state.transactions.length + 2;
      state.transactions.push(strip(t));
    }
    this.write(state);
  }

  async updateTransactions(updates) {
    const state = this.read();
    const byId = new Map(state.transactions.map((t) => [t.id, t]));
    for (const u of updates) {
      const t = byId.get(u.id);
      if (!t) continue;
      for (const f of ['description', 'amount', 'category', 'note', 'matchId', 'by', 'date', 'time']) if (f in u) t[f] = u[f] ?? '';
    }
    this.write(state);
  }

  change(fn) {
    const state = this.read();
    fn(state);
    this.write(state);
  }

  async removeTransactions(ids) { this.change((s) => { s.transactions = s.transactions.filter((t) => !ids.includes(t.id)); }); }
  async addChecks(checks) { this.change((s) => { s.checks.push(...checks); }); }
  async removeChecks(ids) { this.change((s) => { s.checks = s.checks.filter((c) => !ids.includes(c.id)); }); }
  async addAccount(account) { this.change((s) => { s.accounts.push(account); }); }
  async addCategory(category) { this.change((s) => { s.categories.push(category); }); }
  async rebuild() { /* no formulas to rebuild here */ }

  async appendRules(rules) {
    const state = this.read();
    state.rules.push(...rules.map(({ test, index, ...r }) => r));
    this.write(state);
  }

  async replaceRules(rules) {
    const state = this.read();
    state.rules = rules.map(({ test, index, row, ...r }) => r);
    this.write(state);
  }

  reset() { localStorage.removeItem(KEY); }
}
