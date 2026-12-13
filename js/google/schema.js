// What Kuwenta adds to your spreadsheet. It never edits your existing tabs: it adds
//   Transactions   – the ledger (one row per GCash / card line), written by the app
//   Categories     – your plan's columns + a few extras, each with a Kind
//   Rules          – "description contains X -> category Y", top to bottom
//   <Plan> Actuals – same pay periods as your plan, filled by SUMIFS from Transactions
//   Plan vs Actual – pick a pay period: plan, actual, left, status, chart
//   Wallets        – what GCash, cash and bank accounts hold now, and every time you counted
//   App Settings   – cutoff day, plan tab name, your accounts
import { colLetter, quoteSheet as q, serialFromISO } from '../util.js';
import { parsePeriodLabel } from '../periods.js';
import { KINDS } from '../categories.js';

export const TABS = { tx: 'Transactions', cats: 'Categories', rules: 'Rules', pva: 'Plan vs Actual', wallets: 'Wallets', settings: 'App Settings' };
export const TX_HEADERS = ['Date', 'Account', 'Description', 'Amount', 'Flow', 'Category', 'Note', 'Ref No', 'Match ID', 'ID', 'Source', 'Categorized By'];
export const RULE_HEADERS = ['Match text', 'Match type', 'Account', 'Flow', 'Category', 'Rename to', 'Enabled', 'Created', 'Notes'];
export const CAT_HEADERS = ['Category', 'Kind', 'Group', 'Plan column header', 'Notes'];
export const ACCOUNT_HEADERS = ['Account', 'Type', 'Statement format', 'Notes'];
export const ACCOUNTS_HEADER_ROW = 8; // App Settings: accounts table header; rows 9+ are accounts
export const CHECK_HEADERS = ['Counted on', 'Wallet', 'Counted', 'Note', 'ID'];
export const CHECKS_HEADER_ROW = 20; // Wallets: the list of counts starts here; balances sit above it
export const SCHEMA_VERSION = 2; // 2 added the Wallets tab
export const CHART_TITLE = 'Plan vs actual for the selected pay period';
export const ACCOUNT_TYPES = ['E-wallet', 'Credit card', 'Bank', 'Cash', 'Other'];
export const PARSERS = ['gcash', 'unionbank', 'bdo', 'metrobank', 'card', 'csv', 'manual'];
export const APP_TABS = Object.values(TABS);

// Finds a semi-monthly plan in a tab's first rows: a header row followed by rows whose first
// cell is a pay-period label ("Nov 1st Half '26").
export function detectPlan(tab, rows) {
  for (let r = 0; r < Math.min(rows.length - 2, 80); r++) {
    if (!parsePeriodLabel(rows[r + 1]?.[0]) || !parsePeriodLabel(rows[r + 2]?.[0])) continue;
    const header = rows[r] || [];
    if (header.filter((c) => String(c ?? '').trim()).length < 3) continue;
    let last = r + 2;
    while (last + 1 < rows.length && parsePeriodLabel(rows[last + 1]?.[0])) last++;
    const headers = header.map((text, j) => ({ col: j, letter: colLetter(j), text: String(text ?? '').trim() })).filter((x) => x.text);
    const lastColIndex = headers.length ? headers[headers.length - 1].col : 0;
    return {
      tab,
      headerRow: r + 1,
      firstRow: r + 2,
      lastRow: last + 1,
      lastColIndex,
      lastCol: colLetter(lastColIndex),
      headers,
      periods: rows.slice(r + 1, last + 1).map((row) => String(row[0]).trim()),
      apos: parsePeriodLabel(rows[r + 1][0]).apos,
    };
  }
  return null;
}

const str = (s) => `"${String(s).replace(/"/g, '""')}"`;
const rgb = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return { red: ((n >> 16) & 255) / 255, green: ((n >> 8) & 255) / 255, blue: (n & 255) / 255 };
};
const grid = (sheetId, r0, r1, c0, c1) => {
  const g = { sheetId };
  if (r0 != null) g.startRowIndex = r0;
  if (r1 != null) g.endRowIndex = r1;
  if (c0 != null) g.startColumnIndex = c0;
  if (c1 != null) g.endColumnIndex = c1;
  return g;
};
const CURRENCY = '"₱"#,##0.00;"-₱"#,##0.00;"-"';
const PESOS = '"₱"#,##0.00;"-₱"#,##0.00'; // zero stays ₱0.00: an empty wallet is a real balance

// Per-row number formats and dropdowns of the tabs Kuwenta adds rows to, for rows r0..r1
// (0-based, r1 exclusive; null = to the end). Used when the tabs are made and when they grow.
const CATS_REF = `=${q(TABS.cats)}!$A$2:$A`;
const ACCOUNTS_REF = `=${q(TABS.settings)}!$A$${ACCOUNTS_HEADER_ROW + 1}:$A`;
const numberFmt = (id, r0, r1, c, type, pattern) => ({ repeatCell: { range: grid(id, r0, r1, c, c + 1), cell: { userEnteredFormat: { numberFormat: { type, pattern } } }, fields: 'userEnteredFormat.numberFormat' } });
const listCheck = (id, r0, r1, c, values) => ({ setDataValidation: { range: grid(id, r0, r1, c, c + 1), rule: { condition: { type: 'ONE_OF_LIST', values: values.map((v) => ({ userEnteredValue: v })) }, strict: true, showCustomUi: true } } });
const rangeCheck = (id, r0, r1, c, ref) => ({ setDataValidation: { range: grid(id, r0, r1, c, c + 1), rule: { condition: { type: 'ONE_OF_RANGE', values: [{ userEnteredValue: ref }] }, strict: false, showCustomUi: true } } });

export function txRowFormats(id, r0, r1 = null) {
  return [
    numberFmt(id, r0, r1, 0, 'DATE', 'yyyy-mm-dd'),
    numberFmt(id, r0, r1, 3, 'CURRENCY', CURRENCY),
    numberFmt(id, r0, r1, 14, 'CURRENCY', CURRENCY),
    listCheck(id, r0, r1, 4, ['Out', 'In']),
    rangeCheck(id, r0, r1, 5, CATS_REF),
    rangeCheck(id, r0, r1, 1, ACCOUNTS_REF),
  ];
}

export function ruleRowFormats(id, r0, r1 = null) {
  return [
    listCheck(id, r0, r1, 1, ['contains', 'starts with', 'exact', 'regex']),
    listCheck(id, r0, r1, 3, ['Out', 'In']),
    rangeCheck(id, r0, r1, 2, ACCOUNTS_REF),
    rangeCheck(id, r0, r1, 4, CATS_REF),
    { setDataValidation: { range: grid(id, r0, r1, 6, 7), rule: { condition: { type: 'BOOLEAN' } } } },
    numberFmt(id, r0, r1, 7, 'DATE', 'yyyy-mm-dd'),
  ];
}

export const categoryRowFormats = (id, r0, r1 = null) => [listCheck(id, r0, r1, 1, KINDS)];

export const accountRowFormats = (id, r0, r1 = null) => [listCheck(id, r0, r1, 1, ACCOUNT_TYPES), listCheck(id, r0, r1, 2, PARSERS)];

export const checkRowFormats = (id, r0, r1 = null) => [
  numberFmt(id, r0, r1, 0, 'DATE_TIME', 'yyyy-mm-dd hh:mm'),
  rangeCheck(id, r0, r1, 1, ACCOUNTS_REF),
  numberFmt(id, r0, r1, 2, 'CURRENCY', PESOS),
];

// ---------------------------------------------------------------------------------------
// `current` is the pay period to show on Plan vs Actual; null leaves the one picked there.
export function buildLayout({ plan, categories, accounts, rules, cutoff, current }) {
  const T = q(TABS.tx);
  const S = q(TABS.settings);
  const C = q(TABS.cats);
  const P = q(plan.tab);
  const actualsTab = `${plan.tab} Actuals`;
  const A = q(actualsTab);
  const apos = plan.apos ?? "'";
  const nPeriods = plan.lastRow - plan.firstRow + 1;
  const spendCats = categories.filter((c) => c.kind === 'Expense' || c.kind === 'Debt Payment');
  const actualCats = categories.filter((c) => c.kind !== 'Transfer');

  // ---- Transactions: header + derived columns (array formulas in row 1) ----
  const txHeader = { range: `${T}!A1:L1`, values: [TX_HEADERS] };
  const txFormulas = {
    range: `${T}!M1:P1`,
    values: [[
      `={"Pay Period";ARRAYFORMULA(IF(A2:A="",,MID("JanFebMarAprMayJunJulAugSepOctNovDec",(MONTH(A2:A)-1)*3+1,3)&IF(DAY(A2:A)<=${S}!$B$2," 1st Half "," 2nd Half ")&${str(apos)}&RIGHT(YEAR(A2:A),2)))}`,
      `={"Kind";ARRAYFORMULA(IF(F2:F="",,IFERROR(VLOOKUP(F2:F,${C}!$A$2:$B,2,FALSE),"Expense")))}`,
      `={"Budget Amount";ARRAYFORMULA(IF((A2:A="")+(F2:F=""),,IF(N2:N="Transfer",0,IF(N2:N="Income",IF(E2:E="In",D2:D,-D2:D),IF(N2:N="Debt Payment",D2:D,IF(E2:E="In",-D2:D,D2:D))))))}`,
      `={"Account Type";ARRAYFORMULA(IF(B2:B="",,IFERROR(VLOOKUP(B2:B,${S}!$A$${ACCOUNTS_HEADER_ROW + 1}:$B,2,FALSE),"")))}`,
    ]],
  };

  // ---- App Settings ----
  const settingsValues = [
    { range: `${S}!A1:C6`, values: [
      ['Kuwenta settings (edit column B)', '', ''],
      ['Pay period cutoff day', cutoff, `Day 1–${cutoff} = 1st Half, day ${cutoff + 1}–end = 2nd Half`],
      ['Plan tab', plan.tab, 'Your budget plan (Kuwenta only reads it)'],
      ['Actuals tab', actualsTab, 'Filled by formulas from Transactions'],
      ['Plan header row', plan.headerRow, 'Row with the category headers in the plan tab'],
      ['Schema version', SCHEMA_VERSION, ''],
    ] },
    { range: `${S}!A${ACCOUNTS_HEADER_ROW}:D${ACCOUNTS_HEADER_ROW + accounts.length}`, values: [ACCOUNT_HEADERS, ...accounts.map((a) => [a.name, a.type, a.parser, a.notes || ''])] },
  ];

  // ---- Categories & Rules ----
  const categoriesValues = { range: `${C}!A1:E${categories.length + 1}`, values: [CAT_HEADERS, ...categories.map((c) => [c.name, c.kind, c.group, c.planHeader || '', c.notes || ''])] };
  const rulesValues = { range: `${q(TABS.rules)}!A1:I${rules.length + 1}`, values: [RULE_HEADERS, ...rules.map((r) => [r.text, r.type || 'contains', r.account || '', r.flow || '', r.category, r.rename || '', r.enabled !== false, r.created ? serialFromISO(r.created) : '', r.notes || ''])] };

  // ---- <Plan> Actuals ----
  const firstCat = 7; // column H
  const lastActualCol = colLetter(firstCat + actualCats.length - 1);
  const aRows = [];
  aRows.push([`${plan.tab.toUpperCase()} — ACTUALS (fills itself from the Transactions tab)`]);
  aRows.push([`Do not type here. Import and categorize in Kuwenta; your plan in '${plan.tab}' is never changed. Same pay periods and categories as the plan.`]);
  aRows.push([]);
  aRows.push(['Uncategorized transactions', `=COUNTIFS(${T}!$A$2:$A,"<>",${T}!$F$2:$F,"")`]);
  aRows.push([]);
  aRows.push([]);
  aRows.push(['', 'SUMMARY (AUTO)', '', '', '', '', '', 'BY CATEGORY (AUTO)']);
  aRows.push(['Pay Period', 'Income', 'Spent', 'Net Cash Flow', 'Cumulative Net', 'Paid by Card', 'To Categorize', ...actualCats.map((c) => c.name)]);
  const sumifs = (crit) => `SUMIFS(${T}!$O:$O,${crit})`;
  for (let i = 0; i < nPeriods; i++) {
    const r = 9 + i;
    const per = `${T}!$M:$M,$A${r}`;
    aRows.push([
      `=TRIM(${P}!A${plan.firstRow + i})`,
      `=${sumifs(`${T}!$N:$N,"Income",${per}`)}`,
      `=${sumifs(`${T}!$N:$N,"Expense",${per}`)}+${sumifs(`${T}!$N:$N,"Debt Payment",${per}`)}`,
      `=B${r}-C${r}`,
      `=SUM($D$9:D${r})`,
      `=${sumifs(`${T}!$N:$N,"Expense",${T}!$P:$P,"Credit card",${per}`)}`,
      `=COUNTIFS(${per},${T}!$F:$F,"")`,
      ...actualCats.map((c, j) => `=${sumifs(`${T}!$F:$F,${colLetter(firstCat + j)}$8,${per}`)}`),
    ]);
  }
  const lastPeriodRow = 8 + nPeriods;
  const totalRow = lastPeriodRow + 1;
  const tot = (col) => `=SUM(${col}9:${col}${lastPeriodRow})`;
  aRows.push(['TOTAL', tot('B'), tot('C'), tot('D'), '', tot('F'), tot('G'), ...actualCats.map((_, j) => tot(colLetter(firstCat + j)))]);
  const actualsValues = { range: `${A}!A1:${lastActualCol}${totalRow}`, values: aRows.map((row) => pad(row, firstCat + actualCats.length)) };

  // ---- Plan vs Actual ----
  const pBody = `${P}!$A$${plan.firstRow}:$${plan.lastCol}$${plan.lastRow}`;
  const pPeriods = `${P}!$A$${plan.firstRow}:$A$${plan.lastRow}`;
  const pHeaders = `${P}!$A$${plan.headerRow}:$${plan.lastCol}$${plan.headerRow}`;
  const aBody = `${A}!$A$9:$${lastActualCol}$${lastPeriodRow}`;
  const aPeriods = `${A}!$A$9:$A$${lastPeriodRow}`;
  const aHeaders = `${A}!$A$8:$${lastActualCol}$8`;
  // Plan labels and headers are matched with TRIM on both sides, so stray or doubled spaces
  // in the plan tab ("💵 Wedding ") still line up with the names Kuwenta stores.
  const SEL = 'TRIM($B$4)';
  const pPeriodsT = `ARRAYFORMULA(TRIM(${pPeriods}))`;
  const pHeadersT = `ARRAYFORMULA(TRIM(${pHeaders}))`;
  const planCell = (headerExpr) => `IFERROR(N(INDEX(${pBody},MATCH(${SEL},${pPeriodsT},0),MATCH(TRIM(${headerExpr}),${pHeadersT},0))),0)`;
  const incomeHeaders = categories.filter((c) => c.kind === 'Income' && c.planHeader).map((c) => planCell(str(c.planHeader)));
  const firstCatRow = 13;
  const lastCatRow = firstCatRow + spendCats.length + 14; // room for categories you add later
  const kindSum = (kind) => `SUMIFS(${T}!$O:$O,${T}!$N:$N,"${kind}",${T}!$M:$M,${SEL})`;
  const pv = [];
  pv.push(['PLAN vs ACTUAL']);
  pv.push([`Pick a pay period in B4. Plan comes from '${plan.tab}'; actuals come from the Transactions tab. This tab is all formulas.`]);
  pv.push([]);
  pv.push(['Pay period ▸', current === null ? null : '']); // B4 is written separately (plain text); null = leave it
  pv.push([]);
  pv.push(['', 'Plan', 'Actual', 'Difference']);
  pv.push(['Income', incomeHeaders.length ? `=${incomeHeaders.join('+')}` : '=0', `=${kindSum('Income')}`, '=C7-B7']);
  pv.push(['Spending', `=SUM(B${firstCatRow}:B${lastCatRow})`, `=${kindSum('Expense')}+${kindSum('Debt Payment')}`, '=B8-C8']);
  pv.push(['Net cash flow', '=B7-B8', '=C7-C8', '=C9-B9']);
  pv.push(['To categorize', '', `=COUNTIFS(${T}!$M:$M,${SEL},${T}!$F:$F,"")`, '']);
  pv.push([]);
  pv.push(['Category', 'Plan', 'Actual', 'Left', '% Used', 'Status', '', 'Plan to date', 'Actual to date', 'Left to date', 'Kind']);
  for (let r = firstCatRow; r <= lastCatRow; r++) {
    const a = `$A${r}`;
    const hdr = `IFERROR(VLOOKUP(${a},${C}!$A$2:$D,4,FALSE),"")`;
    pv.push([
      r === firstCatRow ? `=FILTER(${C}!A2:A,${C}!A2:A<>"",(${C}!B2:B="Expense")+(${C}!B2:B="Debt Payment"))` : '',
      `=IF(${a}="",,IF(${hdr}="",0,${planCell(hdr)}))`,
      `=IF(${a}="",,SUMIFS(${T}!$O:$O,${T}!$F:$F,${a},${T}!$M:$M,${SEL}))`,
      `=IF(${a}="",,B${r}-C${r})`,
      `=IF(OR(${a}="",B${r}=0),,C${r}/B${r})`,
      `=IF(${a}="",,IF(AND(B${r}=0,C${r}=0),"—",IF(B${r}=0,"⚠️ Unplanned",IF(C${r}>B${r},"🔴 Over",IF(C${r}>=0.9*B${r},"🟡 Near limit","🟢 OK")))))`,
      '',
      `=IF(${a}="",,IFERROR(LET(hd,${hdr},ri,MATCH(${SEL},${pPeriodsT},0),ci,MATCH(TRIM(hd),${pHeadersT},0),SUM(INDEX(${pBody},1,ci):INDEX(${pBody},ri,ci))),0))`,
      `=IF(${a}="",,IFERROR(LET(ri,MATCH(${SEL},${aPeriods},0),ci,MATCH(${a},${aHeaders},0),SUM(INDEX(${aBody},1,ci):INDEX(${aBody},ri,ci))),0))`,
      `=IF(${a}="",,H${r}-I${r})`,
      `=IF(${a}="",,IFERROR(VLOOKUP(${a},${C}!$A$2:$B,2,FALSE),""))`,
    ]);
  }
  const pvaValues = { range: `${q(TABS.pva)}!A1:K${lastCatRow}`, values: pv.map((row) => pad(row, 11)) };
  const pvaPeriod = { range: `${q(TABS.pva)}!B4`, values: [[current || plan.periods[0] || '']] };

  // ---- Wallets: balances on top (formulas), then one row per time you counted ----
  const W = q(TABS.wallets);
  const firstWallet = 5;
  const lastWallet = 16; // room for 12
  const log = (col) => `$${col}$${CHECKS_HEADER_ROW + 1}:$${col}`;
  const accountCol = (col) => `${S}!$${col}$${ACCOUNTS_HEADER_ROW + 1}:$${col}`;
  const wRows = [
    ['WALLETS'],
    ['Balance now = your last count, plus money in and minus money out recorded since (Transactions tab). Record counts and moves in Kuwenta.'],
    [],
    ['Wallet', 'Balance now', 'Last counted', 'Counted', 'In since', 'Out since'],
  ];
  for (let r = firstWallet; r <= lastWallet; r++) {
    const since = (flow) => { // everything minus "Ignore", because "<>Ignore" might skip lines without a category
      const sum = (more = '') => `SUMIFS(${T}!$D$2:$D,${T}!$B$2:$B,$A${r},${T}!$E$2:$E,"${flow}",${T}!$A$2:$A,">"&($C${r}+0.00001)${more})`;
      return `=IF(ISNUMBER($C${r}),${sum()}-${sum(`,${T}!$F$2:$F,"Ignore"`)},)`;
    };
    wRows.push([
      r === firstWallet ? `=IFERROR(ARRAY_CONSTRAIN(FILTER(${accountCol('A')},${accountCol('A')}<>"",ISERROR(SEARCH("card",${accountCol('B')}))),${lastWallet - firstWallet + 1},1),"")` : '',
      `=IF($A${r}="",,IF(ISNUMBER($C${r}),$D${r}+$E${r}-$F${r},"not counted yet"))`,
      `=IF($A${r}="",,IF(COUNTIFS(${log('B')},$A${r})=0,"",MAXIFS(${log('A')},${log('B')},$A${r})))`,
      `=IF(ISNUMBER($C${r}),LET(same,FILTER(${log('C')},${log('B')}=$A${r},${log('A')}=$C${r}),INDEX(same,ROWS(same))),)`,
      since('In'),
      since('Out'),
    ]);
  }
  wRows.push(['Money on hand', `=SUM(B${firstWallet}:B${lastWallet})`]);
  const walletsValues = { range: `${W}!A1:F${lastWallet + 1}`, values: wRows.map((row) => pad(row, 6)) };
  const checksHeader = { range: `${W}!A${CHECKS_HEADER_ROW - 1}:E${CHECKS_HEADER_ROW}`, values: [pad(['Every time you counted'], 5), CHECK_HEADERS] };

  const tabs = [
    { title: TABS.tx, rows: 3000, cols: 16, frozenRows: 1 },
    { title: TABS.cats, rows: 200, cols: 5, frozenRows: 1 },
    { title: TABS.rules, rows: 1000, cols: 9, frozenRows: 1 },
    { title: actualsTab, rows: Math.max(totalRow + 10, 60), cols: Math.max(firstCat + actualCats.length + 2, 26), frozenRows: 8, frozenCols: 1 },
    { title: TABS.pva, rows: Math.max(lastCatRow + 5, 60), cols: 26 },
    { title: TABS.wallets, rows: 1000, cols: 8 },
    { title: TABS.settings, rows: 60, cols: 6 },
  ];
  // Where the formulas end, so a rebuild can clear what an older, larger layout left behind.
  const ends = { [actualsTab]: { rows: totalRow, cols: firstCat + actualCats.length }, [TABS.pva]: { rows: lastCatRow, cols: 11 } };

  // Looks and dropdowns. Most are for tabs that were just created; the ones that depend on how
  // many categories there are run every time, so a category added later gets the same look.
  function format(sheetId, created, chartId = null) {
    const req = [];
    const header = (id, row, c0, c1) => req.push({ repeatCell: {
      range: grid(id, row, row + 1, c0, c1),
      cell: { userEnteredFormat: { textFormat: { bold: true, foregroundColorStyle: { rgbColor: rgb('#ffffff') } }, backgroundColorStyle: { rgbColor: rgb('#1f3a5f') }, wrapStrategy: 'WRAP', verticalAlignment: 'MIDDLE' } },
      fields: 'userEnteredFormat(textFormat,backgroundColorStyle,wrapStrategy,verticalAlignment)',
    } });
    const number = (id, r0, r1, c0, c1, type, pattern) => req.push({ repeatCell: { range: grid(id, r0, r1, c0, c1), cell: { userEnteredFormat: { numberFormat: { type, pattern } } }, fields: 'userEnteredFormat.numberFormat' } });
    const note = (id, row) => req.push({ repeatCell: { range: grid(id, row, row + 1, 0, 1), cell: { userEnteredFormat: { textFormat: { italic: true, foregroundColorStyle: { rgbColor: rgb('#5f6368') } } } }, fields: 'userEnteredFormat.textFormat' } });
    const width = (id, c0, c1, px) => req.push({ updateDimensionProperties: { range: { sheetId: id, dimension: 'COLUMNS', startIndex: c0, endIndex: c1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
    const hide = (id, c0, c1) => req.push({ updateDimensionProperties: { range: { sheetId: id, dimension: 'COLUMNS', startIndex: c0, endIndex: c1 }, properties: { hiddenByUser: true }, fields: 'hiddenByUser' } });
    const bold = (id, r0, r1, c0, c1, size) => req.push({ repeatCell: { range: grid(id, r0, r1, c0, c1), cell: { userEnteredFormat: { textFormat: { bold: true, ...(size ? { fontSize: size } : {}) } } }, fields: 'userEnteredFormat.textFormat' } });
    const rangeRule = (id, r0, r1, c0, c1, ref, strict = false) => req.push({ setDataValidation: { range: grid(id, r0, r1, c0, c1), rule: { condition: { type: 'ONE_OF_RANGE', values: [{ userEnteredValue: ref }] }, strict, showCustomUi: true } } });
    const protect = (id, description, unprotected = []) => req.push({ addProtectedRange: { protectedRange: { range: { sheetId: id }, description, warningOnly: true, unprotectedRanges: unprotected } } });

    const tx = sheetId[TABS.tx];
    if (created.has(TABS.tx)) {
      header(tx, 0, 0, 16);
      req.push(...txRowFormats(tx, 1));
      width(tx, 0, 1, 96); width(tx, 1, 2, 120); width(tx, 2, 3, 320); width(tx, 3, 4, 110); width(tx, 4, 5, 56);
      width(tx, 5, 6, 190); width(tx, 6, 7, 180); width(tx, 7, 9, 120); width(tx, 10, 12, 150); width(tx, 12, 13, 130);
      hide(tx, 9, 10); // ID
      req.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [grid(tx, 1, null, 0, 12)], booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=AND($A2<>"",$F2="")' }] }, format: { backgroundColorStyle: { rgbColor: rgb('#fff4d6') } } } } } });
      req.push({ addProtectedRange: { protectedRange: { range: grid(tx, null, null, 12, 16), description: 'Kuwenta formulas (Pay Period, Kind, Budget Amount, Account Type)', warningOnly: true } } });
    }
    const cats = sheetId[TABS.cats];
    if (created.has(TABS.cats)) {
      header(cats, 0, 0, 5);
      width(cats, 0, 1, 220); width(cats, 1, 2, 120); width(cats, 2, 3, 130); width(cats, 3, 4, 240); width(cats, 4, 5, 380);
      req.push(...categoryRowFormats(cats, 1));
    }
    const rl = sheetId[TABS.rules];
    if (created.has(TABS.rules)) {
      header(rl, 0, 0, 9);
      width(rl, 0, 1, 220); width(rl, 1, 2, 110); width(rl, 2, 3, 140); width(rl, 3, 4, 70); width(rl, 4, 5, 190); width(rl, 5, 6, 160); width(rl, 7, 8, 100); width(rl, 8, 9, 200);
      req.push(...ruleRowFormats(rl, 1));
    }
    const act = sheetId[actualsTab];
    const lastC = firstCat + actualCats.length;
    header(act, 7, 0, lastC);
    number(act, 8, totalRow, 1, 6, 'CURRENCY', CURRENCY);
    number(act, 8, totalRow, 7, lastC, 'CURRENCY', CURRENCY);
    number(act, 8, totalRow, 6, 7, 'NUMBER', '0;-0;"-"');
    bold(act, totalRow - 1, totalRow, 0, lastC);
    if (created.has(actualsTab)) {
      bold(act, 0, 1, 0, 1, 13);
      note(act, 1);
      bold(act, 6, 7, 0, lastC);
      width(act, 0, 1, 150); width(act, 1, lastC, 118);
      protect(act, 'Kuwenta actuals — filled by formulas');
    }
    const pva = sheetId[TABS.pva];
    number(pva, firstCatRow - 1, lastCatRow, 1, 4, 'CURRENCY', CURRENCY);
    number(pva, firstCatRow - 1, lastCatRow, 4, 5, 'PERCENT', '0%');
    number(pva, firstCatRow - 1, lastCatRow, 7, 10, 'CURRENCY', CURRENCY);
    const chartRows = [firstCatRow - 2, firstCatRow - 1 + spendCats.length]; // header row .. last category row (0-based, end exclusive)
    const column = (c) => ({ sourceRange: { sources: [grid(pva, chartRows[0], chartRows[1], c, c + 1)] } });
    const spec = {
      title: CHART_TITLE,
      basicChart: {
        chartType: 'BAR',
        legendPosition: 'BOTTOM_LEGEND',
        headerCount: 1,
        axis: [{ position: 'BOTTOM_AXIS', title: 'Pesos' }],
        domains: [{ domain: column(0) }],
        series: [
          { series: column(1), targetAxis: 'BOTTOM_AXIS', colorStyle: { rgbColor: rgb('#9aa0a6') } },
          { series: column(2), targetAxis: 'BOTTOM_AXIS', colorStyle: { rgbColor: rgb('#257de0') } },
        ],
      },
    };
    if (chartId != null) req.push({ updateChartSpec: { chartId, spec } });
    if (created.has(TABS.pva)) {
      bold(pva, 0, 1, 0, 1, 14);
      note(pva, 1);
      bold(pva, 3, 4, 0, 2, 12);
      req.push({ repeatCell: { range: grid(pva, 3, 4, 1, 2), cell: { userEnteredFormat: { backgroundColorStyle: { rgbColor: rgb('#fff4d6') } } }, fields: 'userEnteredFormat.backgroundColorStyle' } });
      rangeRule(pva, 3, 4, 1, 2, `=${pPeriods}`, true);
      header(pva, 5, 0, 4);
      number(pva, 6, 9, 1, 4, 'CURRENCY', CURRENCY);
      bold(pva, 6, 10, 0, 1);
      header(pva, 11, 0, 11);
      width(pva, 0, 1, 210); width(pva, 1, 5, 112); width(pva, 5, 6, 130); width(pva, 6, 7, 24); width(pva, 7, 10, 122);
      hide(pva, 10, 11);
      protect(pva, 'Kuwenta plan vs actual — formulas (B4 is yours to change)', [grid(pva, 3, 4, 1, 2)]);
      req.push({ addChart: { chart: {
        spec,
        position: { overlayPosition: { anchorCell: { sheetId: pva, rowIndex: 3, columnIndex: 12 }, widthPixels: 620, heightPixels: Math.max(360, 26 * spendCats.length + 120) } },
      } } });
    }
    const wal = sheetId[TABS.wallets];
    if (created.has(TABS.wallets)) {
      bold(wal, 0, 1, 0, 1, 14);
      note(wal, 1);
      header(wal, 3, 0, 6);
      number(wal, firstWallet - 1, lastWallet + 1, 1, 2, 'CURRENCY', PESOS);
      number(wal, firstWallet - 1, lastWallet, 2, 3, 'DATE_TIME', 'yyyy-mm-dd hh:mm');
      number(wal, firstWallet - 1, lastWallet, 3, 6, 'CURRENCY', PESOS);
      bold(wal, lastWallet, lastWallet + 1, 0, 2, 12);
      bold(wal, CHECKS_HEADER_ROW - 2, CHECKS_HEADER_ROW - 1, 0, 1, 12);
      header(wal, CHECKS_HEADER_ROW - 1, 0, 5);
      req.push(...checkRowFormats(wal, CHECKS_HEADER_ROW));
      width(wal, 0, 1, 150); width(wal, 1, 3, 140); width(wal, 3, 4, 170); width(wal, 4, 6, 120);
      req.push({ addProtectedRange: { protectedRange: { range: grid(wal, 0, lastWallet + 1, 0, 6), description: 'Kuwenta wallets — balances are formulas; counts go in the list below', warningOnly: true } } });
    }
    const st = sheetId[TABS.settings];
    if (created.has(TABS.settings)) {
      bold(st, 0, 1, 0, 1, 12);
      bold(st, 1, 6, 0, 1);
      req.push({ repeatCell: { range: grid(st, 1, 6, 1, 2), cell: { userEnteredFormat: { backgroundColorStyle: { rgbColor: rgb('#fff4d6') } } }, fields: 'userEnteredFormat.backgroundColorStyle' } });
      header(st, ACCOUNTS_HEADER_ROW - 1, 0, 4);
      req.push(...accountRowFormats(st, ACCOUNTS_HEADER_ROW));
      width(st, 0, 1, 210); width(st, 1, 2, 170); width(st, 2, 3, 170); width(st, 3, 4, 320);
    }
    return req;
  }

  return {
    actualsTab,
    tabs,
    txHeader,
    txFormulas,
    settingsValues,
    categoriesValues,
    rulesValues,
    actualsValues,
    pvaValues,
    pvaPeriod,
    walletsValues,
    checksHeader,
    ends,
    format,
  };
}

function pad(row, n) {
  const out = [...row];
  while (out.length < n) out.push('');
  return out;
}
