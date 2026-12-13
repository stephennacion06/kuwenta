// CSV exports (online banking downloads, spreadsheets you kept yourself).
import { isoFromParts, round2, toNumber } from '../util.js';
import { parseDateAt, cleanDesc } from './common.js';

export function parseCSV(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  const src = String(text || '').replace(/^﻿/, '');
  const delim = (src.split('\n')[0].match(/;/g) || []).length > (src.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim()));
}

export const looksLikeCSV = (text) => {
  const lines = String(text || '').split(/\r?\n/).filter(Boolean).slice(0, 5);
  return lines.length >= 2 && lines.every((l) => (l.match(/,|;/g) || []).length >= 2);
};

export function guessMapping(header) {
  const idx = (re) => header.findIndex((h) => re.test(String(h).trim()));
  return {
    date: idx(/^(transaction\s*)?date|posted|posting date|value date/i),
    description: idx(/desc|details|particulars|merchant|narration|remarks|transaction$/i),
    amount: idx(/^amount|amount\s*\(php\)|php amount|^value$/i),
    debit: idx(/debit|withdraw|money out|^out$|charges?/i),
    credit: idx(/credit|deposit|money in|^in$|payments?/i),
    ref: idx(/ref|reference|trace/i),
  };
}

export function csvToTransactions(rows, mapping, { positiveIs = 'out' } = {}) {
  const transactions = [];
  const skipped = [];
  const now = new Date().getFullYear();
  for (const r of rows.slice(1)) {
    const d = parseDateAt(String(r[mapping.date] ?? ''));
    const description = cleanDesc(r[mapping.description]);
    let amount = null, flow = null;
    if (mapping.debit >= 0 || mapping.credit >= 0) {
      const dr = mapping.debit >= 0 ? toNumber(r[mapping.debit], 0) : 0;
      const cr = mapping.credit >= 0 ? toNumber(r[mapping.credit], 0) : 0;
      if (dr) { amount = Math.abs(dr); flow = 'Out'; } else if (cr) { amount = Math.abs(cr); flow = 'In'; }
    }
    if (amount == null && mapping.amount >= 0) {
      const v = toNumber(r[mapping.amount], NaN);
      if (Number.isFinite(v) && v !== 0) {
        amount = Math.abs(v);
        const positiveOut = positiveIs === 'out';
        flow = (v > 0) === positiveOut ? 'Out' : 'In';
      }
    }
    if (!d || amount == null || !description) { skipped.push(r.join(' | ')); continue; }
    transactions.push({
      date: isoFromParts(d.y ?? now, d.m, d.d),
      time: d.time,
      description,
      amount: round2(amount),
      flow,
      ref: mapping.ref >= 0 ? String(r[mapping.ref] ?? '').trim() : '',
    });
  }
  return { kind: 'csv', transactions, meta: {}, skipped };
}
