// Reads and writes your spreadsheet through the Sheets API. Data never goes anywhere else.
import { sheetsApi } from './sheets-api.js';
import {
  TABS, ACCOUNTS_HEADER_ROW, CHECKS_HEADER_ROW, CHECK_HEADERS, CHART_TITLE, SCHEMA_VERSION, APP_TABS, detectPlan, buildLayout,
  txRowFormats, ruleRowFormats, categoryRowFormats, accountRowFormats, checkRowFormats,
} from './schema.js';
import { KINDS, stripIcon, isAutoColumn } from '../categories.js';
import { parsePeriodLabel, periodLabel } from '../periods.js';
import { parseDateAt } from '../import/common.js';
import { colLetter, quoteSheet as q, isoFromSerial, timeFromSerial, serialFromISO, serialOf, isoFromParts, todayISO, toNumber, round2 } from '../util.js';

const text = (v) => (v == null ? '' : String(v).trim());

function looseWhen(v) {
  if (typeof v === 'number' && v > 20000) return { date: isoFromSerial(v), time: timeFromSerial(v) };
  const s = text(v);
  if (!s) return null;
  const d = parseDateAt(s);
  return d && d.y ? { date: isoFromParts(d.y, d.m, d.d), time: d.time } : null;
}

function rowToTxn(r, row) {
  const when = looseWhen(r[0]);
  const amountRaw = toNumber(r[3], NaN);
  if (!when || !Number.isFinite(amountRaw)) return null;
  const flowText = text(r[4]).toLowerCase();
  const flow = flowText.startsWith('in') ? 'In' : 'Out';
  return {
    row,
    ...when,
    account: text(r[1]),
    description: text(r[2]),
    amount: Math.abs(amountRaw),
    flow,
    category: text(r[5]),
    note: text(r[6]),
    ref: text(r[7]),
    matchId: text(r[8]),
    id: text(r[9]) || `R${row}`,
    source: text(r[10]),
    by: text(r[11]),
  };
}

function rowToCheck(r, row) {
  const when = looseWhen(r[0]);
  const amount = toNumber(r[2], NaN);
  if (!when || !text(r[1]) || !Number.isFinite(amount)) return null;
  return { row, ...when, account: text(r[1]), amount: round2(amount), note: text(r[3]), id: text(r[4]) || `K${row}` };
}

export function parsePlanValues(values, headerRow, categories) {
  const header = (values[0] || []).map(text);
  const colOf = new Map(header.map((hd, j) => [hd, j]));
  const periods = [];
  const byPeriod = new Map();
  for (let i = 1; i < values.length; i++) {
    const label = text(values[i]?.[0]);
    if (!parsePeriodLabel(label)) {
      if (periods.length && label) break;
      continue;
    }
    periods.push(label);
    const m = new Map();
    for (const c of categories) {
      if (!c.planHeader) continue;
      const j = colOf.get(c.planHeader.trim());
      if (j == null) continue;
      m.set(c.name, toNumber(values[i][j], 0));
    }
    byPeriod.set(label, m);
  }
  return { periods, byPeriod, header, headerRow, values };
}

export class GoogleStore {
  constructor(spreadsheetId) {
    this.kind = 'google';
    this.id = spreadsheetId;
    this.rowById = new Map();
    this.meta = null;
  }

  async fetchMeta() {
    this.meta = await sheetsApi.meta(this.id);
    return this.meta;
  }

  grid(title) {
    return this.meta?.sheets.find((s) => s.properties.title === title)?.properties || null;
  }

  // The size of the Wallets tab. Null when there is none, or when it is too small to be ours.
  walletsGrid() {
    const g = this.grid(TABS.wallets)?.gridProperties;
    return g && g.rowCount > CHECKS_HEADER_ROW && g.columnCount > CHECK_HEADERS.length ? g : null;
  }

  // What's in the spreadsheet: is Kuwenta set up, and which tab looks like a pay-period plan?
  async inspect() {
    const meta = await this.fetchMeta();
    const grids = meta.sheets.map((s) => s.properties).filter((p) => (p.sheetType || 'GRID') === 'GRID');
    const titles = grids.map((p) => p.title);
    const isSetUp = titles.includes(TABS.settings) && titles.includes(TABS.tx);
    const candidates = grids.filter((p) => !APP_TABS.includes(p.title) && !/ Actuals$/.test(p.title));
    let plans = [];
    if (candidates.length) {
      const ranges = candidates.map((p) => `${q(p.title)}!A1:${colLetter(Math.min(p.gridProperties.columnCount, 80) - 1)}${Math.min(p.gridProperties.rowCount, 200)}`);
      const res = await sheetsApi.batchGet(this.id, ranges, { render: 'FORMATTED_VALUE', dates: 'FORMATTED_STRING' });
      plans = candidates.map((p, i) => detectPlan(p.title, res.valueRanges[i].values || [])).filter(Boolean);
    }
    return { title: meta.properties.title, isSetUp, plans, tabs: titles };
  }

  async setup({ plan, categories, accounts, rules, cutoff, current }) {
    const layout = buildLayout({ plan, categories, accounts, rules, cutoff, current });
    const before = await this.fetchMeta();
    const existing = new Set(before.sheets.map((s) => s.properties.title));
    const toCreate = layout.tabs.filter((t) => !existing.has(t.title));
    const created = new Set(toCreate.map((t) => t.title));
    if (existing.has(TABS.wallets)) {
      // It may be a tab of your own that happens to have this name: never write into that. One
      // Kuwenta started but could not finish (the list's header is written last) is completed.
      const rows = this.walletsGrid() ? (await sheetsApi.batchGet(this.id, [`${q(TABS.wallets)}!A1:F${CHECKS_HEADER_ROW}`])).valueRanges[0].values || [] : null;
      const finished = text(rows?.[CHECKS_HEADER_ROW - 1]?.[0]) === CHECK_HEADERS[0];
      const started = rows && (text(rows[1]?.[0]) === layout.walletsValues.values[1][0] || !rows.some((r) => r.some((v) => text(v))));
      if (!finished && !started) throw new Error(`Your sheet already has a tab of its own named “${TABS.wallets}”. Rename that tab, then try again.`);
      if (!finished) created.add(TABS.wallets);
    }
    if (toCreate.length) {
      await sheetsApi.batchUpdate(this.id, toCreate.map((t) => ({
        addSheet: { properties: { title: t.title, gridProperties: { rowCount: t.rows, columnCount: t.cols, frozenRowCount: t.frozenRows || 0, frozenColumnCount: t.frozenCols || 0 } } },
      })));
    }
    const meta = await this.fetchMeta();
    const sheetId = Object.fromEntries(meta.sheets.map((s) => [s.properties.title, s.properties.sheetId]));

    // Existing formula tabs (repair): make sure they're big enough.
    const grow = [];
    for (const t of layout.tabs) {
      if (created.has(t.title)) continue;
      const g = this.grid(t.title)?.gridProperties;
      if (g && (g.rowCount < t.rows || g.columnCount < t.cols) && [layout.actualsTab, TABS.pva, TABS.tx].includes(t.title)) {
        grow.push({ updateSheetProperties: { properties: { sheetId: sheetId[t.title], gridProperties: { rowCount: Math.max(g.rowCount, t.rows), columnCount: Math.max(g.columnCount, t.cols) } }, fields: 'gridProperties(rowCount,columnCount)' } });
      }
    }
    if (grow.length) await sheetsApi.batchUpdate(this.id, grow);

    // Formulas (parsed by Sheets), then plain data (stored exactly as given). Old formulas are
    // written over, not cleared first, so an interrupted rebuild never leaves a tab blank.
    await sheetsApi.batchUpdateValues(this.id, [layout.txFormulas, layout.actualsValues, layout.pvaValues, layout.walletsValues], 'USER_ENTERED');
    const raw = [];
    if (current !== null) raw.push(layout.pvaPeriod);
    if (created.has(TABS.tx)) raw.push(layout.txHeader);
    if (created.has(TABS.settings)) raw.push(...layout.settingsValues);
    else raw.push({ range: `${q(TABS.settings)}!A6:B6`, values: [['Schema version', SCHEMA_VERSION]] });
    if (created.has(TABS.cats)) raw.push(layout.categoriesValues);
    if (created.has(TABS.rules)) raw.push(layout.rulesValues);
    await sheetsApi.batchUpdateValues(this.id, raw, 'RAW');

    // Then wipe what an older, larger layout left to the right of or below the new one.
    const stale = [];
    for (const [title, end] of Object.entries(layout.ends)) {
      const g = created.has(title) ? null : this.grid(title)?.gridProperties;
      if (!g) continue;
      if (title === layout.actualsTab && g.columnCount > end.cols) stale.push(`${q(title)}!${colLetter(end.cols)}1:${colLetter(g.columnCount - 1)}`);
      if (g.rowCount > end.rows) stale.push(`${q(title)}!A${end.rows + 1}:${colLetter(end.cols - 1)}`);
    }
    if (stale.length) await sheetsApi.batchClear(this.id, stale);

    const chart = meta.sheets.find((s) => s.properties.title === TABS.pva)?.charts?.find((c) => c.spec?.title === CHART_TITLE);
    const fmt = layout.format(sheetId, created, chart?.chartId);
    if (fmt.length) await sheetsApi.batchUpdate(this.id, fmt);
    // Last: the Wallets tab counts as ready (see load) once everything above has worked.
    await sheetsApi.batchUpdateValues(this.id, [layout.checksHeader], 'RAW');
    await this.fetchMeta();
    return { created: [...created], actualsTab: layout.actualsTab };
  }

  // Rewrites the formula tabs from what the sheet holds now, and adds tabs that are missing.
  async rebuild({ keepPeriod = false } = {}) {
    const info = await this.inspect();
    const d = await this.load();
    const plan = info.plans.find((x) => x.tab === d.settings.planTab);
    if (!plan) throw new Error(`The plan tab “${d.settings.planTab}” was not found or has no pay-period rows.`);
    // A plan column added after setup links to the category that has its name.
    const links = [];
    for (const c of d.categories) {
      const column = !c.planHeader && plan.headers.find((x) => !isAutoColumn(x.text) && stripIcon(x.text).toLowerCase() === c.name.toLowerCase());
      if (!column) continue;
      c.planHeader = column.text;
      links.push({ range: `${q(TABS.cats)}!D${c.row}`, values: [[column.text]] });
    }
    if (links.length) await sheetsApi.batchUpdateValues(this.id, links, 'RAW');
    const now = periodLabel(todayISO(), d.settings.cutoff, plan.apos);
    const current = keepPeriod ? null : plan.periods.includes(now) ? now : plan.periods[0];
    return this.setup({ plan, categories: d.categories, accounts: d.accounts, rules: d.rules, cutoff: d.settings.cutoff, current });
  }

  async isSetUp() {
    const meta = await this.fetchMeta();
    const titles = meta.sheets.map((s) => s.properties.title);
    return titles.includes(TABS.settings) && titles.includes(TABS.tx);
  }

  async load() {
    const meta = this.meta || await this.fetchMeta();
    const settingsRes = await sheetsApi.batchGet(this.id, [`${q(TABS.settings)}!A1:D`]);
    const srows = settingsRes.valueRanges[0].values || [];
    const settings = {
      cutoff: toNumber(srows[1]?.[1], 15) || 15,
      planTab: text(srows[2]?.[1]),
      actualsTab: text(srows[3]?.[1]),
      headerRow: toNumber(srows[4]?.[1], 1) || 1,
      schemaVersion: toNumber(srows[5]?.[1], 1),
      apos: "'",
    };
    const accounts = srows.slice(ACCOUNTS_HEADER_ROW)
      .filter((r) => text(r[0]))
      .map((r) => ({ name: text(r[0]), type: text(r[1]) || 'Other', parser: (text(r[2]) || 'card').toLowerCase(), notes: text(r[3]) }));

    const planGrid = this.grid(settings.planTab);
    const ranges = { cats: `${q(TABS.cats)}!A2:E`, rules: `${q(TABS.rules)}!A2:I`, tx: `${q(TABS.tx)}!A2:L` };
    if (planGrid) ranges.plan = `${q(settings.planTab)}!A${settings.headerRow}:${colLetter(planGrid.gridProperties.columnCount - 1)}`;
    if (this.walletsGrid()) ranges.checks = `${q(TABS.wallets)}!A${CHECKS_HEADER_ROW}:E`;
    const res = await sheetsApi.batchGet(this.id, Object.values(ranges));
    const rows = Object.fromEntries(Object.keys(ranges).map((key, i) => [key, res.valueRanges[i].values || []]));

    const categories = rows.cats.map((r, i) => ({
      row: i + 2,
      name: text(r[0]),
      kind: KINDS.includes(text(r[1])) ? text(r[1]) : 'Expense',
      group: text(r[2]) || 'Other',
      planHeader: text(r[3]),
      notes: text(r[4]),
    })).filter((c) => c.name);
    const rules = rows.rules.map((r, i) => ({
      row: i + 2,
      text: text(r[0]),
      type: text(r[1]) || 'contains',
      account: text(r[2]),
      flow: text(r[3]),
      category: text(r[4]),
      rename: text(r[5]),
      enabled: !(r[6] === false || /^(false|no|0)$/i.test(text(r[6]))),
      created: typeof r[7] === 'number' ? isoFromSerial(r[7]) : text(r[7]),
      notes: text(r[8]),
    })).filter((r) => r.text);
    const transactions = rows.tx.map((r, i) => rowToTxn(r, i + 2)).filter(Boolean);
    this.rowById = new Map(transactions.map((t) => [t.id, t.row]));

    // Sheets connected before wallets existed have no Wallets tab yet (the Wallets page adds it).
    const hasWallets = text(rows.checks?.[0]?.[0]) === CHECK_HEADERS[0];
    const checks = hasWallets ? rows.checks.slice(1).map((r, i) => rowToCheck(r, CHECKS_HEADER_ROW + 1 + i)).filter(Boolean) : [];

    const plan = rows.plan ? parsePlanValues(rows.plan, settings.headerRow, categories) : { periods: [], byPeriod: new Map(), header: [] };
    const first = plan.periods[0] && parsePeriodLabel(plan.periods[0]);
    if (first) settings.apos = first.apos;
    return { title: meta.properties.title, spreadsheetId: this.id, settings, accounts, categories, rules, transactions, checks, hasWallets, plan };
  }

  // Can this account edit the sheet? (An empty batch update needs edit rights.)
  async canEdit() {
    try {
      await sheetsApi.batchUpdate(this.id, []);
      return true;
    } catch (e) {
      if (e.status === 403) return false;
      return true; // unknown: let the first real write decide
    }
  }

  async appendTransactions(txns) {
    if (!txns.length) return;
    const values = txns.map((t) => [
      serialOf(t), t.account, t.description, t.amount, t.flow, t.category || '', t.note || '',
      t.ref || '', t.matchId || '', t.id, t.source || '', t.by || '',
    ]);
    const start = await this.writeBelow(TABS.tx, 'L', values, txRowFormats);
    txns.forEach((t, i) => { t.row = start + i; this.rowById.set(t.id, t.row); });
  }

  // Writes rows just below the last used row of a list (columns A..lastCol, data from `firstRow`)
  // and returns the first row number, growing the tab first when needed. Not values.append: its
  // "table" search can stop at a cleared row, and the rows it inserts may copy the header's look
  // instead of the date and peso formats of the rows below it.
  async writeBelow(tab, lastCol, values, rowFormats, firstRow = 2) {
    const res = await sheetsApi.batchGet(this.id, [`${q(tab)}!A${firstRow}:${lastCol}`]);
    // Below the last row that holds something. A checkbox says FALSE in every row, used or not.
    const rows = res.valueRanges[0].values || [];
    let used = rows.length;
    while (used && rows[used - 1].every((v) => v == null || v === '' || typeof v === 'boolean')) used--;
    const start = firstRow + used;
    const end = start + values.length - 1;
    const props = (await this.fetchMeta()).sheets.find((s) => s.properties.title === tab)?.properties;
    if (!props) throw new Error(`The “${tab}” tab is missing from the sheet.`);
    const have = props.gridProperties.rowCount;
    if (end > have) {
      const add = end - have + 1000;
      await sheetsApi.batchUpdate(this.id, [
        { appendDimension: { sheetId: props.sheetId, dimension: 'ROWS', length: add } },
        ...rowFormats(props.sheetId, have, have + add),
      ]);
    }
    await sheetsApi.update(this.id, `${q(tab)}!A${start}:${lastCol}${end}`, values, 'RAW');
    return start;
  }

  async refreshRowIndex() {
    const res = await sheetsApi.batchGet(this.id, [`${q(TABS.tx)}!J2:J`]);
    this.rowById = new Map();
    (res.valueRanges[0].values || []).forEach((r, i) => { if (text(r[0])) this.rowById.set(text(r[0]), i + 2); });
  }

  // updates: [{ id, description?, amount?, category?, note?, matchId?, by?, date? and time? (together) }]
  async updateTransactions(updates) {
    if (!updates.length) return;
    await this.refreshRowIndex(); // rows may have moved if you sorted or edited the sheet
    const COL = { description: 'C', amount: 'D', category: 'F', note: 'G', matchId: 'I', by: 'L' };
    const data = [];
    const missing = [];
    for (const u of updates) {
      const row = this.rowById.get(u.id) ?? (/^R\d+$/.test(u.id) ? Number(u.id.slice(1)) : null);
      if (!row) { missing.push(u.id); continue; }
      if (u.date) data.push({ range: `${q(TABS.tx)}!A${row}`, values: [[serialOf(u)]] });
      for (const [field, col] of Object.entries(COL)) {
        if (field in u) data.push({ range: `${q(TABS.tx)}!${col}${row}`, values: [[u[field] ?? '']] });
      }
    }
    if (data.length) await sheetsApi.batchUpdateValues(this.id, data, 'RAW');
    if (missing.length) throw new Error(`${missing.length} transaction(s) were not found in the sheet (deleted?). Reload to refresh.`);
  }

  // Empties rows found by their ID. They are cleared, not deleted: clearing twice (a retried
  // request) is harmless, while deleting twice would take the next row with it.
  async clearRows(tab, idCol, firstRow, ids) {
    if (!ids.length) return;
    const res = await sheetsApi.batchGet(this.id, [`${q(tab)}!${idCol}${firstRow}:${idCol}`]);
    const want = new Set(ids);
    const last = tab === TABS.tx ? 'L' : idCol;
    const ranges = (res.valueRanges[0].values || [])
      .map((r, i) => (want.has(text(r[0])) ? `${q(tab)}!A${firstRow + i}:${last}${firstRow + i}` : null)).filter(Boolean);
    if (ranges.length) await sheetsApi.batchClear(this.id, ranges);
  }

  async removeTransactions(ids) {
    await this.clearRows(TABS.tx, 'J', 2, ids);
    for (const id of ids) this.rowById.delete(id);
  }

  async addChecks(checks) {
    if (checks.length) await this.writeBelow(TABS.wallets, 'E', checks.map((c) => [serialOf(c), c.account, c.amount, c.note || '', c.id]), checkRowFormats, CHECKS_HEADER_ROW + 1);
  }

  async removeChecks(ids) { await this.clearRows(TABS.wallets, 'E', CHECKS_HEADER_ROW + 1, ids); }

  async addAccount(a) {
    await this.writeBelow(TABS.settings, 'D', [[a.name, a.type, a.parser, a.notes || '']], accountRowFormats, ACCOUNTS_HEADER_ROW + 1);
  }

  async addCategory(c) {
    await this.writeBelow(TABS.cats, 'E', [[c.name, c.kind, c.group, c.planHeader || '', c.notes || '']], categoryRowFormats);
  }

  static ruleRow(r) {
    return [r.text, r.type || 'contains', r.account || '', r.flow || '', r.category, r.rename || '', r.enabled !== false, r.created ? serialFromISO(r.created) : '', r.notes || ''];
  }

  async appendRules(rules) {
    if (!rules.length) return;
    await this.writeBelow(TABS.rules, 'I', rules.map(GoogleStore.ruleRow), ruleRowFormats);
  }

  async replaceRules(rules) {
    await sheetsApi.batchClear(this.id, [`${q(TABS.rules)}!A2:I`]);
    if (rules.length) await sheetsApi.update(this.id, `${q(TABS.rules)}!A2:I${rules.length + 1}`, rules.map(GoogleStore.ruleRow), 'RAW');
  }
}
