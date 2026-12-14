// From points recorded along the bottom of the walls, going once round a room (app/map.html: the
// circle held where the wall meets the floor), to the room's corners: the walk is cut into straight
// stretches, a line is fitted to each, the lines that are nearly square with the room are made exactly
// square, and each corner is where two walls' lines cross. Points are [x, z] in meters.
const THIN_M = 0.05, TOL_M = 0.15, MIN_WALL_M = 0.35, STRAIGHT_DEG = 20, SQUARE_DEG = 12, END_M = 0.2;

// a point may carry a third value: 1 when it was on the wall itself (not the floor before it)
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function thin(raw, step = THIN_M) {
  const out = [];
  for (const p of raw) if (!out.length || dist(out[out.length - 1], p) >= step) out.push(p);
  return out;
}

// Douglas–Peucker between two indices of pts (inclusive), the kept indices go into keep
function simplify(pts, i0, i1, tol, keep) {
  const a = pts[i0], b = pts[i1], len = dist(a, b);
  let best = -1, bd = 0;
  for (let i = i0 + 1; i < i1; i++) {
    const p = pts[i];
    const d = len < 1e-6 ? dist(a, p) : Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len;
    if (d > bd) { bd = d; best = i; }
  }
  if (best > 0 && bd > tol) { keep.add(best); simplify(pts, i0, best, tol, keep); simplify(pts, best, i1, tol, keep); }
}

const turnDeg = (a, b, c) => {
  const u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]];
  const l = Math.hypot(...u) * Math.hypot(...v);
  if (l < 1e-9) return 0;
  return Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / l))) * 180 / Math.PI;
};

// a line through points: its middle and direction (the main axis of the points)
function fitLine(ps) {
  const n = ps.length, c = [ps.reduce((s, p) => s + p[0], 0) / n, ps.reduce((s, p) => s + p[1], 0) / n];
  let xx = 0, xz = 0, zz = 0;
  for (const p of ps) { const dx = p[0] - c[0], dz = p[1] - c[1]; xx += dx * dx; xz += dx * dz; zz += dz * dz; }
  const a = 0.5 * Math.atan2(2 * xz, xx - zz);
  return { c, d: [Math.cos(a), Math.sin(a)] };
}

function cross(l1, l2) {
  const det = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0];
  if (Math.abs(det) < 0.2) return null;   // nearly parallel: no clear corner
  const dx = l2.c[0] - l1.c[0], dz = l2.c[1] - l1.c[1], t = (dx * l2.d[1] - dz * l2.d[0]) / det;
  return [l1.c[0] + l1.d[0] * t, l1.c[1] + l1.d[1] * t];
}

// returns { corners: [[x, z], ...] (corner 1 nearest to where the walk started), gap: how far the end
// of the walk is from its start, in meters } or null when there is too little to go on
// opts (for outlines that are less exact, e.g. from the depth camera): tol, minWall, straightDeg
export function traceToCorners(raw, opts = {}) {
  const squareDeg = opts.squareDeg || SQUARE_DEG, tol = opts.tol || TOL_M, minWall = opts.minWall || MIN_WALL_M, straight = opts.straightDeg || STRAIGHT_DEG;
  const pts = thin(raw || []);
  if (pts.length < 12) return null;
  const n = pts.length, loop = [...pts, pts[0]];
  // the walk as a closed loop: split at its start and the point farthest from it
  let far = 1;
  for (let i = 1; i < n; i++) if (dist(pts[0], pts[i]) > dist(pts[0], pts[far])) far = i;
  const keep = new Set([0, far]);
  simplify(loop, 0, far, tol, keep);
  simplify(loop, far, n, tol, keep);
  let vs = [...keep].filter(i => i < n).sort((a, b) => a - b);
  // drop bends that are nearly straight, and walls too short to be walls
  for (let changed = true; changed && vs.length > 3;) {
    changed = false;
    for (let k = 0; k < vs.length && vs.length > 3; k++) {
      const a = pts[vs[(k - 1 + vs.length) % vs.length]], b = pts[vs[k]], c = pts[vs[(k + 1) % vs.length]];
      if (turnDeg(a, b, c) < straight || dist(a, b) < minWall) { vs.splice(k, 1); changed = true; break; }
    }
  }
  if (vs.length < 3) return null;
  // a line for each wall, from the points along it (not those right at its ends)
  const lines = [];
  for (let k = 0; k < vs.length; k++) {
    const i0 = vs[k], i1 = vs[(k + 1) % vs.length], a = pts[i0], b = pts[i1], along = [];
    for (let i = i0; ; i = (i + 1) % n) {
      const p = pts[i];
      if (dist(p, a) > END_M && dist(p, b) > END_M) along.push(p);
      if (i === i1) break;
    }
    // points on the wall itself are exact; those on the floor stop a little short of it
    const onWall = along.filter(p => p[2]);
    if (onWall.length >= 5) along.splice(0, along.length, ...onWall);
    lines.push(along.length >= 3 ? { ...fitLine(along), len: dist(a, b) } : { ...fitLine([a, b]), len: dist(a, b) });
  }
  // square with the room: the main direction, from the walls weighted by their length
  // (from the longest wall and those square with it, so a slanted wall does not tilt the others)
  const ang = (l) => Math.atan2(l.d[1], l.d[0]);
  const off = (a, m0) => { const q = m0 + Math.round((a - m0) / (Math.PI / 2)) * (Math.PI / 2); return a - q; };
  const longest = lines.reduce((x, l) => (l.len > x.len ? l : x), lines[0]), m0 = ang(longest);
  let s = 0, w = 0;
  for (const l of lines) { const o = off(ang(l), m0); if (Math.abs(o) < squareDeg * Math.PI / 180) { s += o * l.len; w += l.len; } }
  const main = opts.mainRad != null ? opts.mainRad : m0 + (w ? s / w : 0);   // or given (the depth scan finds it)
  for (const l of lines) {
    const a = Math.atan2(l.d[1], l.d[0]), q = main + Math.round((a - main) / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(a - q) < squareDeg * Math.PI / 180) l.d = [Math.cos(q), Math.sin(q)];
  }
  // two walls in a row that now run the same way are one wall (the longer one's line is kept)
  for (let k = 0; vs.length > 3 && k < vs.length;) {
    const m1 = vs.length, a = lines[(k - 1 + m1) % m1], b = lines[k];
    if (Math.abs(a.d[0] * b.d[1] - a.d[1] * b.d[0]) < 0.05 && a.d[0] * b.d[0] + a.d[1] * b.d[1] > 0) {
      const keepL = a.len >= b.len ? a : b;
      lines[(k - 1 + m1) % m1] = { ...keepL, len: a.len + b.len };
      lines.splice(k, 1); vs.splice(k, 1);
    } else k++;
  }
  // a short wall between two that run the same way is a small step (a pillar, a niche, noise): away with
  // it, the two become one (only when asked: opts.notchM, the longest such step)
  for (let k = 0; opts.notchM && vs.length > 4 && k < vs.length;) {
    const m1 = vs.length, a = lines[(k - 1 + m1) % m1], b = lines[k], c = lines[(k + 1) % m1];
    if (b.len < opts.notchM && Math.abs(a.d[0] * c.d[1] - a.d[1] * c.d[0]) < 0.05 && a.d[0] * c.d[0] + a.d[1] * c.d[1] > 0) {
      const keepL = a.len >= c.len ? a : c;
      lines[(k - 1 + m1) % m1] = { ...keepL, len: a.len + b.len + c.len };
      const kc = (k + 1) % m1;   // b and c go (c's start, b's start)
      const drop = [k, kc].sort((x, y) => y - x);
      for (const q of drop) { lines.splice(q, 1); vs.splice(q, 1); }
      k = 0;
    } else k++;
  }
  const m = vs.length;
  // each corner: where the wall before it and the wall after it cross (or the bend itself)
  let corners = vs.map((v, k) => {
    const p = cross(lines[(k - 1 + m) % m], lines[k]);
    return p && dist(p, pts[v]) < 1.5 ? p : pts[v].slice(0, 2);
  });
  // corner 1: the one nearest to where the walk started
  let first = 0;
  corners.forEach((p, k) => { if (dist(p, raw[0]) < dist(corners[first], raw[0])) first = k; });
  corners = [...corners.slice(first), ...corners.slice(0, first)].map(p => p.map(v => +v.toFixed(3)));
  return { corners, gap: +dist(raw[0], raw[raw.length - 1]).toFixed(2) };
}
