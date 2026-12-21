// Walks (narrated tours) of a Digital Twin: shared by the curator's page (app/walks.html) and the
// visitors' page (walk.html).
//
// A walk is an ordered list of the twin's AR images with a narration: an introduction, for each stop
// the text "here" (in front of the picture) and a "bridge" to the next picture, and an ending, in each
// of the twin's languages. All walks of a twin are kept in one file, twins/<twin>/walks/walks.json in
// the "ar" bucket (the owner writes it, anyone may read it), so no new database table is needed and
// the AR editor and the visitor app are not touched.
//
// { version: 1, walks: [ { id, title: {lang: text}, audience, langs: [the languages the curator chose; none: all the twin's], published, minutes,
//     intro: {lang: text}, outro: {lang: text},
//     stops: [ { target_id, here: {lang: text}, bridge: {lang: text}, hint: {m, side, wall, around} | null } ],
//     prompt, updated_at_unix_ms } ] }
//
// hint: where the next picture is, from the visitor standing in front of this one: about m meters,
// side 'ahead' | 'left' | 'right' | 'behind-left' | 'behind-right' | 'behind', wall 'same' | 'opposite' | '' and around (true when the
// way goes round a wall or a case). Worked out from the 3D model of the space (mapping), never guessed.

export const WALKS_FILE = 'walks/walks.json';

export async function loadWalks(db) {
  const r = await fetch(db.fileUrl(WALKS_FILE) + '?t=' + Date.now(), { cache: 'no-store' });
  if (r.status === 404 || r.status === 400) return { version: 1, walks: [] };   // none yet (Supabase answers 400 for a missing file)
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  const data = await r.json().catch(() => null);
  return data && Array.isArray(data.walks) ? data : { version: 1, walks: [] };
}

export async function saveWalks(db, data) {
  const blob = new Blob([JSON.stringify({ version: 1, walks: data.walks })], { type: 'application/json' });
  await db.uploadFile(WALKS_FILE, blob, 'application/json');
}

export const newId = () => { try { return crypto.randomUUID(); } catch (e) { return Date.now().toString(36) + Math.random().toString(36).slice(2, 12); } };

// A text of a walk in a language: that language, else the first one written
export function pick(obj, lang) {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  return obj[lang] || obj[''] || Object.values(obj).find(Boolean) || '';
}

/* ---------- where the next picture is ---------- */
// geo: room_view showRoute(..., { geometry: true }).geo for the stops in order
export function hintsFrom(geo) {
  if (!geo || !geo.stops) return [];
  const H = (v) => v ? [v[0], v[2]] : null;                   // on the floor: x, z
  const norm = (v) => { const l = Math.hypot(v[0], v[1]); return l > 1e-6 ? [v[0] / l, v[1] / l] : null; };
  const out = [];
  for (let i = 0; i < geo.stops.length - 1; i++) {
    const a = geo.stops[i], b = geo.stops[i + 1], leg = geo.legs[i];
    const at = H(a.at), pa = H(a.poster), pb = H(b.poster);
    if (!at || !pa || !pb || !leg) { out.push(null); continue; }
    // the visitor stands at a.at looking at the picture: facing f; their right hand r
    const f = norm([pa[0] - at[0], pa[1] - at[1]]) || (a.face ? norm([-a.face[0], -a.face[2]]) : null);
    if (!f) { out.push(null); continue; }
    const r = [-f[1], f[0]];
    const to = [pb[0] - at[0], pb[1] - at[1]];
    const ahead = to[0] * f[0] + to[1] * f[1], side = to[0] * r[0] + to[1] * r[1];
    const ang = Math.atan2(side, ahead) * 180 / Math.PI;
    const lr = ang > 0 ? 'right' : 'left', abs = Math.abs(ang);
    let where = abs < 35 ? 'ahead' : abs < 110 ? lr : abs < 155 ? 'behind-' + lr : 'behind';
    // the same wall or the opposite one (pictures facing the same way, on one line / facing each other)
    let wall = '';
    if (a.face && b.face) {
      const fa = norm([a.face[0], a.face[2]]), fb = norm([b.face[0], b.face[2]]);
      if (fa && fb) {
        const d = fa[0] * fb[0] + fa[1] * fb[1];
        const off = Math.abs((pb[0] - pa[0]) * fa[0] + (pb[1] - pa[1]) * fa[1]);   // how far out of the first wall's line
        if (d > 0.9 && off < 0.5) { wall = 'same'; where = side >= 0 ? 'right' : 'left'; }
        else if (d < -0.8) wall = 'opposite';
      }
    }
    const straight = Math.hypot(to[0], to[1]);
    const around = !leg.direct && leg.len > straight * 1.35 + 0.5;
    const m = leg.len < 1 ? Math.round(leg.len * 10) / 10 : Math.round(leg.len);
    // very close pictures (the mapping is off by some tens of cm): say just above / below / next to it,
    // not "0.8 m on your right" for one hanging right above. Measured between the two pictures, in 3D.
    let near = '';
    const A = a.poster, B = b.poster;
    if (A && B && A.length > 2 && B.length > 2) {
      const dx = B[0] - A[0], dz = B[2] - A[2], dy = B[1] - A[1];
      const flat = Math.hypot(dx, dz), d3 = Math.hypot(flat, dy);
      if (Math.abs(dy) >= 0.25 && (flat < 0.6 || Math.abs(dy) > flat * 1.5) && d3 < 2) near = dy > 0 ? 'above' : 'below';
      else if (d3 < 1.3) near = (dx * r[0] + dz * r[1]) >= 0 ? 'next-right' : 'next-left';
    }
    out.push(near ? { m, side: where, wall, around: false, near } : { m, side: where, wall, around });
  }
  out.push(null);   // the last stop: no next picture
  return out;
}

// The hint in plain English, for Gemini to put into words in the narration (and as a fallback)
const NEAR_EN = { above: 'just above this picture', below: 'just below this picture', 'next-right': 'right next to this picture, on its right', 'next-left': 'right next to this picture, on its left' };
export function hintEnglish(h) {
  if (!h) return '';
  if (h.near && NEAR_EN[h.near]) return `very close: ${NEAR_EN[h.near]}`;
  const side = { ahead: 'ahead of you', behind: 'behind you', left: 'to your left', right: 'to your right', 'behind-left': 'behind you, on the left', 'behind-right': 'behind you, on the right' }[h.side];
  const wall = h.wall === 'same' ? `on the same wall, ${side}` : h.wall === 'opposite' ? 'on the opposite wall' + (h.side !== 'ahead' && h.side !== 'behind' ? `, ${side}` : '') : side;
  return `about ${h.m} m, ${wall}${h.around ? ' (the way goes round a wall or a case)' : ''}`;
}

// Short, for the phone and the editor (i18n.js translates it: the patterns are in the dictionary)
const NEAR_SHORT = { above: 'just above this one', below: 'just below this one', 'next-right': 'right next to it, on the right', 'next-left': 'right next to it, on the left' };
export function hintShort(h) {
  if (!h) return '';
  if (h.near && NEAR_SHORT[h.near]) return NEAR_SHORT[h.near];
  const side = { ahead: 'ahead', behind: 'behind you', left: 'on your left', right: 'on your right', 'behind-left': 'behind you, left', 'behind-right': 'behind you, right' }[h.side];
  const wall = h.wall === 'same' ? `same wall, ${side}` : h.wall === 'opposite' ? `opposite wall` : side;
  return `≈ ${h.m} m · ${wall}`;
}

/* ---------- the walk's own recognition file ----------
   When the curator saves a walk, app/walks.html makes a MindAR file with only the walk's pictures
   (walk.mind = { path, target_ids, sig }): much smaller than the twin's published file with all of
   them, so the phone downloads and starts faster. sig notes each picture's image file: when one is
   replaced in the AR editor the walk's file is out of date and the walk page uses the published one
   until the walk is saved again. */
// A free walk: the visitor sees the exhibits in any order, each with its own text; no way from one to the next.
// A walk of all the exhibits is free unless the curator turned it off.
export function isFree(w) { return !!w && (w.free != null ? !!w.free : !!w.all); }
export function walkTargetIds(w) { return [...new Set((w.stops || []).map(s => s.target_id))]; }
// the photos of a 3D exhibit's other sides (mind_cache.js viewsOf): part of what a recognition file is made of
const viewPaths = (t) => t && t.is_object && Array.isArray(t.views) && t.views.length ? '+' + t.views.map(v => v && v.path).filter(Boolean).join('+') : '';
// Which photo of its exhibit each place of a recognition file is: 0 its main image, 1… the photos of a
// 3D exhibit's other sides (in t.views' order), as mind_cache.js mindEntries lists them
export function viewIndexes(ids) { const seen = new Map(); return ids.map(id => { const k = seen.get(id) || 0; seen.set(id, k + 1); return k; }); }
// the shape of that photo (for "is the middle of the screen on it"), as the exhibit itself otherwise
export function photoOf(t, k) { const v = k > 0 && t && t.is_object && Array.isArray(t.views) ? t.views.filter(x => x && x.path)[k - 1] : null; return v ? { ...t, width_px: v.w || t.width_px, height_px: v.h || t.height_px, viewOf: t.id } : t; }
export function mindSig(w, targetById) {
  // the order does not matter (the file lists its own pictures in target_ids): reordering keeps it
  return walkTargetIds(w).sort().map(id => { const t = targetById.get(id); return id + '=' + (t ? t.image_path : '') + viewPaths(t); }).join('|');
}
export function walkMindOk(w, targetById) {
  return !!(w.mind && w.mind.path && Array.isArray(w.mind.target_ids) && w.mind.sig === mindSig(w, targetById));
}

/* ---------- visitor categories of a walk ----------
   A walk can be for several visitor categories (w.audiences; older walks: [w.audience]): the same
   pictures and order, a narration for each. The texts of the category w.audience are in the walk's own
   fields (intro, outro, the stops' here and bridge); those of the others in w.alt[category] =
   { intro, outro, stops: { <target id>: { here, bridge } } }. The title is the same for all. */
export function walkAudiences(w) {
  return Array.isArray(w.audiences) && w.audiences.length ? w.audiences : [w.audience || ''];
}
// Puts the texts of category aud in the walk's own fields (in place), keeping the others in w.alt
export function switchAudience(w, aud) {
  aud = aud || '';
  if ((w.audience || '') === aud) return w;
  w.alt = w.alt && typeof w.alt === 'object' ? w.alt : {};
  const out = { intro: w.intro || {}, outro: w.outro || {}, stops: {} };
  for (const s of w.stops) out.stops[s.target_id] = { here: s.here || {}, bridge: s.bridge || {} };
  w.alt[w.audience || ''] = out;
  const inn = w.alt[aud] || {};
  delete w.alt[aud];
  w.intro = inn.intro || {};
  w.outro = inn.outro || {};
  for (const s of w.stops) { const x = (inn.stops || {})[s.target_id] || {}; s.here = x.here || {}; s.bridge = x.bridge || {}; }
  w.audience = aud;
  return w;
}
// Every text object of the walk, of every category (to see which languages it has)
export function walkTextObjects(w) {
  const alts = Object.values(w.alt || {});
  return [w.title, w.intro, ...w.stops.map(x => x.here), ...alts.flatMap(a => [a.intro, ...Object.values(a.stops || {}).map(x => x.here)])];
}
