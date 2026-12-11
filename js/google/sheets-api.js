// Minimal Google Sheets REST v4 client (fetch + bearer token).
import { getToken } from './auth.js';
import { sleep } from '../util.js';

const BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export class SheetsError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

async function request(method, path, { query, body } = {}, attempt = 0) {
  const url = new URL(BASE + path);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v == null) continue;
      for (const item of Array.isArray(v) ? v : [v]) url.searchParams.append(k, item);
    }
  }
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${getToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if ((res.status === 429 || res.status >= 500) && attempt < 4) {
    await sleep(600 * 2 ** attempt);
    return request(method, path, { query, body }, attempt + 1);
  }
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try { const j = await res.json(); msg = j.error?.message || msg; } catch { /* not JSON */ }
    if (res.status === 401) { const e = new SheetsError('Your Google session expired. Sign in again.', 401); e.code = 'signed-out'; throw e; }
    if (res.status === 403) msg = `${msg} (you may only have view access to this sheet)`;
    if (res.status === 404) msg = 'Spreadsheet not found. Check the link on the Settings page.';
    throw new SheetsError(msg, res.status);
  }
  return res.json();
}

const enc = (range) => encodeURIComponent(range);

export const sheetsApi = {
  meta: (id) => request('GET', `/${id}`, {
    query: { fields: 'spreadsheetId,properties(title,locale),sheets(properties(sheetId,title,index,sheetType,gridProperties),charts(chartId))' },
  }),
  batchGet: (id, ranges, { render = 'UNFORMATTED_VALUE', dates = 'SERIAL_NUMBER' } = {}) => request('GET', `/${id}/values:batchGet`, {
    query: { ranges, valueRenderOption: render, dateTimeRenderOption: dates, majorDimension: 'ROWS' },
  }),
  append: (id, range, values, input = 'RAW') => request('POST', `/${id}/values/${enc(range)}:append`, {
    query: { valueInputOption: input, insertDataOption: 'INSERT_ROWS' },
    body: { majorDimension: 'ROWS', values },
  }),
  update: (id, range, values, input = 'RAW') => request('PUT', `/${id}/values/${enc(range)}`, {
    query: { valueInputOption: input },
    body: { majorDimension: 'ROWS', values },
  }),
  batchUpdateValues: (id, data, input = 'RAW') => request('POST', `/${id}/values:batchUpdate`, {
    body: { valueInputOption: input, data },
  }),
  batchClear: (id, ranges) => request('POST', `/${id}/values:batchClear`, { body: { ranges } }),
  batchUpdate: (id, requests) => request('POST', `/${id}:batchUpdate`, { body: { requests } }),
};

export function spreadsheetIdFrom(input) {
  const str = String(input || '').trim();
  const m = /\/spreadsheets\/d\/([a-zA-Z0-9-_]{20,})/.exec(str);
  if (m) return m[1];
  return /^[a-zA-Z0-9-_]{20,}$/.test(str) ? str : null;
}
