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
