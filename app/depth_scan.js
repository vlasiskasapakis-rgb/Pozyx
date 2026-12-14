// A room measured with the phone's depth camera (WebXR depth sensing, ARCore Depth) while walking round
// it: points in 5 cm cubes, and from them the room's walls and corners.
//   createDepthScan(): collects the points of each frame (app/map.html, app/scan_depth.html)
//   extractRoom(): the corners, worked out from where the wall points pile up
import { traceToCorners } from './room_trace.js?v=2026-12-22a';

export const CELL = 0.05;
const key = (i, j, k) => i + ',' + j + ',' + k;

// 4×4 matrices, column-major as WebXR gives them
const mul = (m, v) => [0, 1, 2, 3].map(r => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * v[3]);
export function invert(a) {
  const b = new Array(16);
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3], a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11], a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  det = 1 / det;
  b[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det; b[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  b[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det; b[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  b[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det; b[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  b[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det; b[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  b[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det; b[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  b[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det; b[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  b[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det; b[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  b[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det; b[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return b;
}

// opts: maxM (farther points are less exact), grid (points per frame), keepRaw (every frame's depths,
// for checking the measuring afterwards), toMap(p) (into the mapping's coordinates)
export function createDepthScan({ maxM = 3, gridX = 32, gridY = 24, keepRaw = false, toMap = null } = {}) {
  const vox = new Map(), path = [], raw = [];
  let samples = 0, frames = 0, proj = null;
  return {
    vox, path, raw,
    get samples() { return samples; }, get frames() { return frames; },
    addPose(x, z) { const l = path[path.length - 1]; if (!l || Math.hypot(x - l[0], z - l[1]) > 0.1) path.push([+x.toFixed(3), +z.toFixed(3)]); },
    addView(view, depth) {
      const inv = invert(view.projectionMatrix), cam = view.transform.matrix;
      if (!inv) return;
      frames++;
      const ds = keepRaw ? new Array(gridX * gridY).fill(0) : null;
      for (let gy = 0; gy < gridY; gy++) for (let gx = 0; gx < gridX; gx++) {
        const u = (gx + 0.5) / gridX, v = (gy + 0.5) / gridY;
        let d;
        try { d = depth.getDepthInMeters(u, v); } catch (e) { continue; }
        if (ds) ds[gy * gridX + gx] = d > 0 ? Math.round(d * 1000) : 0;
        if (!(d > 0.3 && d < maxM)) continue;
        const p = mul(inv, [u * 2 - 1, 1 - v * 2, -1, 1]), dx = p[0] / p[3], dy = p[1] / p[3], dz = p[2] / p[3];
        if (dz >= 0) continue;
        const k = d / -dz;
        let w = mul(cam, [dx * k, dy * k, dz * k, 1]);
        if (toMap) w = toMap([w[0], w[1], w[2]]);
        const id = key(Math.floor(w[0] / CELL), Math.floor(w[1] / CELL), Math.floor(w[2] / CELL));
        vox.set(id, (vox.get(id) || 0) + 1);
        samples++;
      }
      if (ds) {
        if (!proj) proj = Array.from(view.projectionMatrix, v => +v.toFixed(6));
        raw.push({ m: Array.from(cam, v => +v.toFixed(5)), d: ds });
      }
    },
    clear() { vox.clear(); path.length = 0; raw.length = 0; samples = 0; frames = 0; },
    voxels() { return [...vox].map(([id, n]) => [...id.split(',').map(Number), n]); },
    rawData() { return { grid: [gridX, gridY], proj, frames: raw }; },
  };
}

// the floor when nothing else gives it: the lowest level with many points (below the eyes)
export function floorFromVoxels(voxels, eyeY) {
  const byY = new Map();
  for (const [, j, , n] of voxels) byY.set(j, (byY.get(j) || 0) + n);
  let best = null;
  for (const [j, n] of byY) if ((j + 0.5) * CELL < eyeY - 0.8 && (!best || n > best.n)) best = { j, n };
  return best ? (best.j + 0.5) * CELL : null;
}

// the points of the walls seen from above: [x, z, how many], from LOW to HIGH above the floor (above
// most furniture: desks, benches, showcases)
export function wallColumns(voxels, floorY, low = 1.2, high = 2.6) {
  const cols = new Map();
  const lo = Math.floor((floorY + low) / CELL), hi = Math.floor((floorY + high) / CELL);
  for (const [i, j, k, n] of voxels) {
    if (j < lo || j > hi) continue;
    const c = i + ',' + k;
    cols.set(c, (cols.get(c) || 0) + n);
  }
  return [...cols].map(([c, n]) => { const [i, k] = c.split(',').map(Number); return [(i + 0.5) * CELL, (k + 0.5) * CELL, n]; });
}

// The room's corners from the wall points and the path walked:
// 1. the room's main direction (where the points line up best with two square directions)
// 2. turned to it, on a 5 cm grid: the walls are the squares with many points
// 3. the inside: everything reachable from where you walked without crossing a wall
// 4. its outline, made into straight walls and corners (as when recording the walls by walking)
// 5. each wall moved to where its points are thickest, the corners where the walls cross
// returns { corners: [[x, z], ...], turnDeg, size: [w, d] } or null
export function extractRoom(voxels, floorY, path) {
  let pts = wallColumns(voxels, floorY);
  if (pts.length < 200) pts = wallColumns(voxels, floorY, 0.3, 2.6);
  if (pts.length < 200 || !path || path.length < 2) return null;
  // 1. the main direction
  let best = { a: 0, s: -1 };
  for (let deg = 0; deg < 90; deg += 1) {
    const t = deg * Math.PI / 180, ct = Math.cos(t), st = Math.sin(t), hu = new Map(), hv = new Map();
    for (const [x, z, n] of pts) {
      const u = Math.round((x * ct + z * st) / CELL), v = Math.round((-x * st + z * ct) / CELL);
      hu.set(u, (hu.get(u) || 0) + n); hv.set(v, (hv.get(v) || 0) + n);
    }
    let s = 0; for (const h of [hu, hv]) for (const n of h.values()) s += n * n;
    if (s > best.s) best = { a: deg, s };
  }
  const t = best.a * Math.PI / 180, ct = Math.cos(t), st = Math.sin(t);
  const rot = ([x, z]) => [x * ct + z * st, -x * st + z * ct], back = ([u, v]) => [u * ct - v * st, u * st + v * ct];
  // 2. the grid of wall points, turned
  const R = pts.map(([x, z, n]) => [...rot([x, z]), n]), P = path.map(rot);
  const all = [...R, ...P];
  const u0 = Math.min(...all.map(p => p[0])) - 0.5, v0 = Math.min(...all.map(p => p[1])) - 0.5;
  const W = Math.ceil((Math.max(...all.map(p => p[0])) + 0.5 - u0) / CELL), H = Math.ceil((Math.max(...all.map(p => p[1])) + 0.5 - v0) / CELL);
  if (W * H > 4e6) return null;
  const G = new Float32Array(W * H);
  for (const [u, v, n] of R) { const i = Math.floor((u - u0) / CELL), j = Math.floor((v - v0) / CELL); if (i >= 0 && j >= 0 && i < W && j < H) G[j * W + i] += n; }
  const nz = [...G].filter(v => v > 0).sort((a, b) => a - b);
  const thr = Math.max(3, nz[Math.floor(nz.length * 0.5)] * 0.5);
  const wall = new Uint8Array(W * H);
  for (let q = 0; q < W * H; q++) if (G[q] >= thr) wall[q] = 1;
  // the walls a little thicker, so small gaps in them do not let the inside leak out; when it still leaks
  // (reaches the edge: an open door), thicker still, up to 60 cm each way (a door 1.2 m wide)
  let inside = null;
  for (const r of [2, 4, 6, 9, 12]) {
    const thick = new Uint8Array(W * H);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) if (wall[j * W + i])
      for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) { const a = i + di, b = j + dj; if (a >= 0 && b >= 0 && a < W && b < H) thick[b * W + a] = 1; }
    // 3. the inside, from the path
    inside = new Uint8Array(W * H);
    const stack = [];
    for (const [u, v] of P) { const i = Math.floor((u - u0) / CELL), j = Math.floor((v - v0) / CELL); if (i > 0 && j > 0 && i < W - 1 && j < H - 1 && !thick[j * W + i]) stack.push(j * W + i); }
    let leaked = false;
    while (stack.length) {
      const q = stack.pop();
      if (inside[q] || thick[q]) continue;
      inside[q] = 1;
      const i = q % W, j = (q - i) / W;
      if (i === 0 || j === 0 || i === W - 1 || j === H - 1) leaked = true;
      if (i > 0) stack.push(q - 1); if (i < W - 1) stack.push(q + 1); if (j > 0) stack.push(q - W); if (j < H - 1) stack.push(q + W);
    }
    if (!leaked) break;
    if (r === 12) return null;
  }
  // smoothed: bumps and notches smaller than about 30 cm are not walls (furniture, people, noise)
  const grow = (src, val, rad) => {
    const out = new Uint8Array(W * H);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      let hit = false;
      for (let dj = -rad; dj <= rad && !hit; dj++) for (let di = -rad; di <= rad && !hit; di++) {
        const a = i + di, b = j + dj;
        if (di * di + dj * dj <= rad * rad && a >= 0 && b >= 0 && a < W && b < H && src[b * W + a] === val) hit = true;
      }
      out[j * W + i] = val ? (hit ? 1 : 0) : (hit ? 0 : 1);
    }
    return out;
  };
  const RAD = 6;
  let sm = grow(inside, 0, RAD); sm = grow(sm, 1, RAD);       // open: away with what sticks out
  sm = grow(sm, 1, RAD); sm = grow(sm, 0, RAD);               // close: fill the notches
  inside.set(sm);
  // 4. its outline (going round the edge of the inside), then straight walls
  let start = -1;
  for (let q = 0; q < W * H && start < 0; q++) if (inside[q]) start = q;
  if (start < 0) return null;
  const isIn = (i, j) => i >= 0 && j >= 0 && i < W && j < H && inside[j * W + i] === 1;
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const outline = [];
  let ci = start % W, cj = (start - ci) / W, from = 4, guard = 0;
  do {
    outline.push([u0 + (ci + 0.5) * CELL, v0 + (cj + 0.5) * CELL]);
    let moved = false;
    for (let s = 0; s < 8; s++) {
      const d = (from + 1 + s) % 8, a = ci + dirs[d][0], b = cj + dirs[d][1];
      if (isIn(a, b)) { ci = a; cj = b; from = (d + 4) % 8; moved = true; break; }
    }
    if (!moved) break;
  } while ((ci + cj * W !== start || outline.length < 3) && ++guard < 200000);
  const shape = traceToCorners(outline, { tol: 0.3, minWall: 0.6, straightDeg: 25, squareDeg: 46, mainRad: 0, notchM: 1.0 });
  if (!shape || shape.corners.length < 3) return null;
  // 5. each wall to where its points are thickest (looking from a little inside to well outside)
  const cs = shape.corners, L = cs.length;
  const cx = cs.reduce((s, c) => s + c[0], 0) / L, cz = cs.reduce((s, c) => s + c[1], 0) / L;
  const lines = cs.map((A, i) => {
    const B = cs[(i + 1) % L], len = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1, uu = [(B[0] - A[0]) / len, (B[1] - A[1]) / len];
    let nn = [-uu[1], uu[0]];
    if (nn[0] * (cx - A[0]) + nn[1] * (cz - A[1]) < 0) nn = [-nn[0], -nn[1]];   // into the room
    let bestO = 0, bestN = -1;
    for (let o = -0.3; o <= 0.8001; o += CELL) {
      let n = 0;
      for (let s = len * 0.1; s <= len * 0.9; s += CELL) {
        const x = A[0] + uu[0] * s - nn[0] * o, z = A[1] + uu[1] * s - nn[1] * o, i = Math.floor((x - u0) / CELL), j = Math.floor((z - v0) / CELL);
        if (i >= 0 && j >= 0 && i < W && j < H) n += G[j * W + i];
      }
      if (n > bestN) { bestN = n; bestO = o; }
    }
    return { nn, d: nn[0] * A[0] + nn[1] * A[1] - bestO };
  });
  let corners = cs.map((c, i) => {
    const a = lines[(i - 1 + L) % L], b = lines[i], det = a.nn[0] * b.nn[1] - a.nn[1] * b.nn[0];
    if (Math.abs(det) < 0.2) return c;
    return [(a.d * b.nn[1] - b.d * a.nn[1]) / det, (a.nn[0] * b.d - b.nn[0] * a.d) / det];
  });
  // corners almost on top of each other (a wall of a few cm after the moving) are one corner
  for (let k = 0; corners.length > 3 && k < corners.length;) {
    const a = corners[k], b = corners[(k + 1) % corners.length];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.4) { corners[k] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; corners.splice((k + 1) % corners.length, 1); k = 0; }
    else k++;
  }
  const us = corners.map(c => c[0]), vs = corners.map(c => c[1]);
  return { corners: corners.map(back).map(p => p.map(v => +v.toFixed(3))), turnDeg: best.a, size: [+(Math.max(...us) - Math.min(...us)).toFixed(2), +(Math.max(...vs) - Math.min(...vs)).toFixed(2)] };
}
