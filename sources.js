// The museum's own sources for a space (books, catalogues, notes): PDF with text, Word (.docx), .txt or .md.
// Only the text is kept, in short passages with their page, in the space's files (sources/<id>.json, listed
// in sources/index.json; the ids are random). The AI fills in "About the pictures" from the passages that
// talk about each picture, so it writes from the museum's material and not from what it remembers.
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
const MAMMOTH = 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js';
const INDEX = 'sources/index.json';
const CHUNK = 1200;   // characters in a passage (about 300 words)

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ς/g, 'σ');
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

async function getJson(db, path) {
  const r = await fetch(db.fileUrl(path) + '?t=' + Date.now(), { cache: 'no-store' });
  if (r.status === 400 || r.status === 404) return null;
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}
const putJson = (db, path, obj) => db.uploadFile(path, new Blob([JSON.stringify(obj)], { type: 'application/json' }), 'application/json');

export async function listSources(db) { return ((await getJson(db, INDEX)) || {}).sources || []; }

// the text of a file as pages: [{ p, text }] (p is null when the file has no pages)
async function pagesOf(file, onProgress) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf')) {
    const pdfjs = await import(PDFJS + 'pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const out = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i), tc = await page.getTextContent();
      let text = '';
      for (const it of tc.items) text += (it.str || '') + (it.hasEOL ? '\n' : ' ');
      out.push({ p: i, text });
      if (onProgress) onProgress(i / doc.numPages);
    }
    return out;
  }
  if (name.endsWith('.docx')) {
    if (!window.mammoth) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = MAMMOTH; s.onload = ok; s.onerror = () => no(new Error('could not load the Word reader')); document.head.appendChild(s); });
    const r = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    return [{ p: null, text: r.value || '' }];
  }
  if (/\.(txt|md|text)$/.test(name)) return [{ p: null, text: await file.text() }];
  throw new Error('only PDF, Word (.docx) and text (.txt) files');
}

// passages of about CHUNK characters, cut at sentence ends where possible, each with its page
function chunksOf(pages) {
  const out = [];
  for (const { p, text } of pages) {
    const t = text.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
    let i = 0;
    while (i < t.length) {
      let end = Math.min(t.length, i + CHUNK);
      if (end < t.length) { const cut = t.lastIndexOf('. ', end); if (cut > i + CHUNK * 0.5) end = cut + 1; }
      const piece = t.slice(i, end).trim();
      if (piece.length > 40) out.push({ p, t: piece });
      i = end;
    }
  }
  return out;
}

export async function addSource(db, file, onProgress) {
  const pages = await pagesOf(file, onProgress);
  const chunks = chunksOf(pages), chars = chunks.reduce((s, c) => s + c.t.length, 0);
  if (chars < 200) throw new Error('no text found in it (a scanned PDF needs text recognition first)');
  const id = newId(), entry = { id, name: file.name, pages: pages.filter(x => x.p).length || null, passages: chunks.length, added: Date.now() };
  await putJson(db, `sources/${id}.json`, { name: file.name, chunks });
  const list = await listSources(db);
  await putJson(db, INDEX, { sources: [...list, entry] });
  cache.delete(id);
  return entry;
}

export async function removeSource(db, id) {
  const list = await listSources(db);
  await putJson(db, INDEX, { sources: list.filter(s => s.id !== id) });
  try { await db.removeFiles([`sources/${id}.json`]); } catch (e) {}
  cache.delete(id);
}

const cache = new Map();   // id -> { name, chunks with their words }
async function allChunks(db) {
  const out = [];
  for (const s of await listSources(db)) {
    if (!cache.has(s.id)) {
      const j = await getJson(db, `sources/${s.id}.json`);
      if (!j) continue;
      cache.set(s.id, { name: s.name, chunks: j.chunks.map(c => ({ ...c, n: norm(c.t) })) });
    }
    const c = cache.get(s.id);
    for (const ch of c.chunks) out.push({ src: c.name, ...ch });
  }
  return out;
}

// The passages that talk most about these words (a title, a name…): whole phrases count most, rarer
// words more than common ones. Returns [{ src, p, t }] up to maxChars characters, best first.
const STOP = new Set('the and of in on at to a an with for from by is it its this that his her their von van der de la le les el los las del di da des du et und y o e il lo gli una uno και το τα του της των τον την με σε για από ένα μια ο η οι'.split(' '));
export async function searchSources(db, phrases, maxChars = 12000) {
  const chunks = await allChunks(db);
  if (!chunks.length) return [];
  const ph = [...new Set(phrases.map(norm).map(s => s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).filter(s => s.length > 2))];
  const words = [...new Set(ph.flatMap(s => s.split(' ')).filter(w => w.length > 2 && !STOP.has(w) && !/^\d{1,2}$/.test(w)))];
  if (!words.length) return [];
  const df = new Map(words.map(w => [w, chunks.filter(c => c.n.includes(w)).length]));
  const scored = chunks.map(c => {
    let s = 0;
    for (const w of words) if (c.n.includes(w)) s += Math.log(1 + chunks.length / (1 + df.get(w)));
    for (const p of ph) if (p.includes(' ') && c.n.replace(/[^\p{L}\p{N}]+/gu, ' ').includes(p)) s += 6;
    return { c, s };
  }).filter(x => x.s > 0).sort((a, b) => b.s - a.s);
  const out = []; let n = 0;
  for (const { c } of scored) { if (n + c.t.length > maxChars) break; out.push({ src: c.src, p: c.p, t: c.t }); n += c.t.length; }
  return out;
}
