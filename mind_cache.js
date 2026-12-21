// The recognition data of each AR image, kept in its own small file next to the images
// (mindcache/<image file>.mind, MindAR's format with one image). MindAR prepares an image once — when
// the AR editor checks its quality, or the first time it is published — and "Publish to phone" and
// the walks' own files then only join the prepared images (seconds) instead of preparing them all
// again (minutes). The file's name comes from the image's file, so a replaced image (a new file) is
// prepared again and an old cache is never used for it.
export const MINDAR = 'https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image.prod.js';

export const cachePath = (t) => 'mindcache/' + String(t.image_path || t.id).replace(/[^A-Za-z0-9._-]+/g, '_') + '.mind';

// Keeps one image's prepared data (a Compiler that has compiled exactly that image)
export async function saveCache(db, t, compiler) {
  const bytes = compiler.exportData();
  await db.uploadFile(cachePath(t), new Blob([bytes]), 'application/octet-stream');
}

// A 3D exhibit (a statue, a vase…: t.is_object) is recognised from photos of several sides: t.views =
// [{ path, w, h }], its main image being its front. A recognition file lists, for each exhibit, its main
// image and then each of its views, all with the exhibit's id (target_ids has the id once per photo).
export function viewsOf(t) { return t && t.is_object && Array.isArray(t.views) ? t.views.filter(v => v && v.path) : []; }
export function mindEntries(targets) {
  const out = [];
  for (const t of targets) {
    out.push(t);
    for (const v of viewsOf(t)) out.push({ ...t, image_path: v.path, width_px: v.w || t.width_px, height_px: v.h || t.height_px, viewOf: t.id });
  }
  return out;
}
// what the recognition was made from: the views' photos (the main images are in target_ids' order already)
export function viewsSig(targets) { return targets.map(t => viewsOf(t).map(v => v.path).join(',')).filter(Boolean).length ? targets.map(t => t.id + ':' + viewsOf(t).map(v => v.path).join(',')).join('|') : ''; }

// One recognition file (bytes) for these images, in this order. loadImg(t) gives an image element of t;
// say(text) tells how far it is. The images without a prepared file are prepared now and kept.
export async function buildMind(db, targets, loadImg, say = () => {}) {
  const { Compiler } = await import(MINDAR);
  const parts = new Array(targets.length), todo = [];
  say(`Loading the prepared images…`);
  await Promise.all(targets.map(async (t, i) => {
    try {
      const r = await fetch(db.fileUrl(cachePath(t)));
      if (!r.ok) throw new Error(r.status);
      const d = new Compiler().importData(await r.arrayBuffer());
      if (!d || d.length !== 1) throw new Error('not one image');
      parts[i] = d[0];
    } catch (e) { todo.push(i); }
  }));
  todo.sort((a, b) => a - b);
  for (let k = 0; k < todo.length; k++) {
    const t = targets[todo[k]];
    say(`Preparing ${todo.length === 1 ? 'a new image' : `the new images (${k + 1} of ${todo.length})`} for recognition…`);
    const c = new Compiler();
    await c.compileImageTargets([await loadImg(t)], (p) => say(`Preparing ${todo.length === 1 ? 'a new image' : `the new images (${k + 1} of ${todo.length})`} for recognition… ${Math.round(p)}%`));
    parts[todo[k]] = c.data[0];
    saveCache(db, t, c).catch(e => console.warn('mind cache', e));   // next time it is ready
  }
  const all = new Compiler();
  all.data = parts;
  return { bytes: all.exportData(), prepared: todo.length };
}

/* ---------- small pictures for the lists ----------
   Each AR image also gets a small copy (thumbs/<image file>.jpg, 320 px on the long side, a few tens of
   KB) for the lists of the AR editor and the Walks page, which otherwise load every full image. The name
   comes from the image's file, like the recognition data. A list shows <img src=small data-full=full>:
   while a small copy is missing (images uploaded before) the full one shows instead (thumbFallback). */
export const thumbPath = (t) => 'thumbs/' + String(t.image_path || t.id).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/\.[A-Za-z0-9]+$/, '') + '.jpg';
const THUMB_SIDE = 320;

// The small copy of an image (an <img> or a <canvas>), kept
export async function saveThumb(db, t, src) {
  const w0 = src.naturalWidth || src.width, h0 = src.naturalHeight || src.height;
  const s = Math.min(1, THUMB_SIDE / Math.max(w0, h0));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w0 * s)); c.height = Math.max(1, Math.round(h0 * s));
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.8));
  await db.uploadFile(thumbPath(t), blob, 'image/jpeg');
}

// <img> attributes for a list: the small copy, the full image if it is missing
const q = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const thumbAttrs = (db, t) => `src="${q(db.fileUrl(thumbPath(t)))}" data-full="${q(db.fileUrl(t.image_path))}"`;

let fallbackOn = false;
export function thumbFallback() {
  if (fallbackOn) return; fallbackOn = true;
  document.addEventListener('error', (e) => {
    const i = e.target;
    if (i && i.tagName === 'IMG' && i.dataset.full && i.getAttribute('src') !== i.dataset.full) i.src = i.dataset.full;
  }, true);
}

// Makes the missing small copies (images uploaded before), a few at a time, in the background.
// loadImg(t) gives the full image (cross-origin readable). Returns how many were made.
export async function ensureThumbs(db, targets, loadImg) {
  const todo = [];
  await Promise.all(targets.map(async (t) => {
    try { const r = await fetch(db.fileUrl(thumbPath(t)), { method: 'HEAD', cache: 'no-store' }); if (!r.ok) todo.push(t); }
    catch (e) { todo.push(t); }
  }));
  let made = 0;
  const next = async () => {
    for (let t; (t = todo.shift());) {
      try { await saveThumb(db, t, await loadImg(t)); made++; } catch (e) { console.warn('thumb', t.id, e); }
    }
  };
  await Promise.all([next(), next(), next()]);
  return made;
}
