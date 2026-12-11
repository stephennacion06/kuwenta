// Reads a PDF entirely inside the browser (Mozilla pdf.js) and rebuilds its text lines with
// x-positions. Nothing is uploaded; the password is used once and never stored.
import { CONFIG } from '../config.js';

const CDN = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${CONFIG.pdfjsVersion}`;
let pdfjsPromise = null;

function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(`${CDN}/build/pdf.min.mjs`).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = `${CDN}/build/pdf.worker.min.mjs`;
      return lib;
    }).catch((e) => {
      pdfjsPromise = null;
      throw new Error(`Could not load the PDF reader (${e.message}). Check your internet connection.`);
    });
  }
  return pdfjsPromise;
}

export class PasswordNeeded extends Error {
  constructor(wrong) {
    super(wrong ? 'That password did not open the PDF.' : 'This PDF is password-protected.');
    this.wrong = wrong;
  }
}

export async function extractPdf(buffer, password) {
  const lib = await loadPdfjs();
  const task = lib.getDocument({
    data: new Uint8Array(buffer.slice(0)), // copy: pdf.js may detach the buffer it is given
    password: password || undefined,
    cMapUrl: `${CDN}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${CDN}/standard_fonts/`,
    isEvalSupported: false,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    if (e && e.name === 'PasswordException') throw new PasswordNeeded(Boolean(password));
    throw e;
  }
  const pages = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items = content.items
        .filter((it) => typeof it.str === 'string' && it.str.trim())
        .map((it) => ({
          str: it.str,
          x: it.transform[4],
          y: it.transform[5],
          w: it.width,
          h: Math.abs(it.transform[3]) || it.height || 9,
        }));
      pages.push(groupLines(items, p));
    }
  } finally {
    doc.destroy();
  }
  const lines = pages.flat();
  return { pages, lines, text: lines.map((l) => l.text).join('\n') };
}

// Items -> visual lines (same baseline, within a tolerance), top to bottom, left to right.
export function groupLines(items, page = 1) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    const tol = Math.max(2, Math.min(it.h, last ? last.h : it.h) * 0.45);
    if (last && Math.abs(last.y - it.y) <= tol) last.items.push(it);
    else lines.push({ y: it.y, h: it.h, page, items: [it] });
  }
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    line.text = joinItems(line.items);
    // a y that keeps decreasing across pages, so "distance to previous line" works everywhere
    line.y = line.y - page * 10000;
  }
  return lines;
}

function joinItems(items) {
  let out = '';
  let prevEnd = null;
  for (const it of items) {
    if (prevEnd != null) {
      const gap = it.x - prevEnd;
      const fs = it.h || 9;
      out += gap > fs * 1.2 ? '   ' : gap > fs * 0.12 ? ' ' : '';
    }
    out += it.str;
    prevEnd = it.x + (it.w || 0);
  }
  return out.replace(/\s+$/, '');
}
