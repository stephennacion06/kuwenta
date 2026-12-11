// Turns a dropped file or pasted text into { source, transactions, meta, skipped, lines }.
import { extractPdf, PasswordNeeded } from './pdf-text.js';
import { isGCash, parseGCash } from './gcash.js';
import { detectBank, parseCard, BANK_NAMES } from './card.js';
import { parseCSV, looksLikeCSV, guessMapping, csvToTransactions } from './csv.js';
import { textToDoc } from './common.js';

export { PasswordNeeded, BANK_NAMES };

export const SOURCE_LABEL = { gcash: 'GCash history', unionbank: 'UnionBank card', bdo: 'BDO card', metrobank: 'Metrobank card', card: 'Card statement', generic: 'Statement', csv: 'CSV' };

export function parseDoc(doc, hint = 'auto') {
  const text = doc.text;
  let result;
  if (hint === 'gcash' || (hint === 'auto' && isGCash(text))) result = { source: 'gcash', ...parseGCash(doc) };
  else {
    const bank = hint !== 'auto' && hint !== 'card' ? hint : detectBank(text) || 'generic';
    result = { source: bank, ...parseCard(doc, bank) };
    // Unknown layout that yields nothing as a card statement: try the wallet layout too.
    if (hint === 'auto' && bank === 'generic' && !result.transactions.length) {
      const alt = parseGCash(doc);
      if (alt.transactions.length) result = { source: 'generic', ...alt };
    }
  }
  result.lines = doc.lines.map((l) => l.text);
  return result;
}

export async function readFile(file, { password, hint = 'auto' } = {}) {
  const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
  if (isPdf) {
    const doc = await extractPdf(await file.arrayBuffer(), password);
    if (!doc.text.trim()) throw new Error('No text found in this PDF (it may be a scanned image).');
    return parseDoc(doc, hint);
  }
  const text = await file.text();
  if (/\.csv$/i.test(file.name) || looksLikeCSV(text)) return readCSV(text);
  return parseDoc(textToDoc(text), hint);
}

export function readCSV(text, mapping, options) {
  const rows = parseCSV(text);
  const map = mapping || guessMapping(rows[0] || []);
  return { source: 'csv', ...csvToTransactions(rows, map, options), csv: { header: rows[0] || [], mapping: map, text }, lines: [] };
}

export const parseText = (text, hint = 'auto') => parseDoc(textToDoc(text), hint);
