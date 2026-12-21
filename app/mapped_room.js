// A simple ("abstract") 3D model of a space made only from where its AR images hang, measured with
// an Android phone in app/map.html. Each image becomes a framed picture of its real size, named like
// the AR image (no walls are drawn); the floor spans the images (or the marked room corners).
// The routes of visits (room_view.js) then work as with a full 3D model.
//
// map = { floorY, paintings: [{ name, pos: [x, y, z], normal: [x, z], w, h }], corners: [[x, z], ...], doors: [i, ...] }
// doors: the pieces of the room outline that are doorways (from corner i to corner i + 1, the last to the first).
// gaps: doors added afterwards in a wall: { wall: i (the piece from corner i to i + 1), at: its middle, in
// meters from corner i, w: its width in meters }.
// in the phone's own coordinates (meters, y up). normal: the direction the picture faces.
import * as THREE from 'three';

const PIC_D = 0.03, MARGIN = 1.5, SNAP_DEG = 15;

// A picture's facing: normal n (the way the image faces) and up u (toward the image's top), both
// [x, y, z]. Older maps had only a level normal [x, z] (pictures on walls).
const WALL_NY = 0.35;   // a normal this close to level counts as a picture on a wall
export function frameOf(p) {
  let n = p.normal.length === 2 ? [p.normal[0], 0, p.normal[1]] : [...p.normal];
  let u = p.up ? [...p.up] : [0, 1, 0];
  const len = (v) => Math.hypot(...v) || 1, norm = (v) => { const l = len(v); return v.map(x => x / l); };
  n = norm(n);
  if (Math.abs(n[1]) < WALL_NY) { n = norm([n[0], 0, n[2]]); u = [0, 1, 0]; }   // on a wall: upright
  const d = u[0] * n[0] + u[1] * n[1] + u[2] * n[2];
  u = u.map((x, i) => x - d * n[i]);   // up lies in the picture's plane
  if (len(u) < 1e-3) u = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [0, 0, -1];
  return { n, u: norm(u), wall: Math.abs(n[1]) < WALL_NY };
}

// Turn and move the measurements so the floor is at y = 0, the middle at x = z = 0 and the walls run
// along the x and z axes (the most common direction is found from the pictures: the facing of those on
// walls, the top edge of those lying down).
// map.lock = { turnDeg, mid }: keep that turn and middle (set while positions are corrected by hand in
// app/map.html, so moving one picture does not move the others). A picture with fixedTurn keeps its
// exact facing (turned by hand) instead of being squared with the room.
// the doorways that are pieces of the outline (a number from 0 to corners - 1, each once)
export function cleanDoors(map) {
  const k = (map.corners || []).length;
  return [...new Set((map.doors || []).map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < k))].sort((a, b) => a - b);
}
export const DOOR_H = 2.1;   // a door's height: the wall goes on above it
export function cleanGaps(map) {
  const cs = map.corners || [], k = cs.length;
  if (k < 3) return [];
  return (map.gaps || []).map(g => ({ wall: Number(g && g.wall), at: Number(g && g.at), w: Number(g && g.w) }))
    .filter(g => Number.isInteger(g.wall) && g.wall >= 0 && g.wall < k && Number.isFinite(g.at) && g.w >= 0.2 && g.w <= 10)
    .map(g => { const [ax, az] = cs[g.wall], [bx, bz] = cs[(g.wall + 1) % k], len = Math.hypot(bx - ax, bz - az); return { ...g, at: Math.max(0, Math.min(len, g.at)) }; });
}
// Panels standing free in the room (partitions, display walls, shaped stands): each a line of points on the floor,
// [[x, z], [x, z], ...], two for a straight panel; a shape closed back on its first point ends with that point again
export const PANEL_T = 0.1;
export function cleanPanels(map) {
  const ok = (c) => Array.isArray(c) && c.length >= 2 && Number.isFinite(+c[0]) && Number.isFinite(+c[1]);
  const out = [];
  for (const q of map.panels || []) {
    if (!Array.isArray(q)) continue;
    const pts = [];
    for (const c of q) { if (!ok(c)) continue; const p = [+c[0], +c[1]], l = pts[pts.length - 1]; if (!l || Math.hypot(p[0] - l[0], p[1] - l[1]) >= 0.05) pts.push(p); }
    let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (pts.length >= 2 && len >= 0.3) out.push(pts);
  }
  return out;
}
// the straight pieces of a panel
export function panelPieces(pts) { const out = []; for (let i = 1; i < pts.length; i++) out.push([pts[i - 1], pts[i]]); return out;
}
// is a picture hanging on one of the panels (then it does not move the room's walls)?
function onPanel(pos, map) {
  return cleanPanels(map).flatMap(panelPieces).some(([a, b]) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], dx = pos[0] - a[0], dz = pos[2] - a[1];
    const s = dx * u[0] + dz * u[1];
    return s > -0.3 && s < len + 0.3 && Math.abs(dx * u[1] - dz * u[0]) < 0.35;
  });
}
// The room's corners moved so each wall lies where its pictures hang: corners on the floor are found a
// little in front of the walls (the phone sees the floor stop short of a wall), while the pictures are
// placed exactly. A wall with pictures on it (facing into the room, near it) is moved to them; the
// corners are then where the walls' lines cross. cs: [[x, z], ...], ps: pictures with pos and normal.
const FIT_NEAR_M = 0.8, FIT_DEG = 25;
// which way round the outline goes: + one way, − the other (its area, with a sign). The inside of each wall
// is on the same side all the way round, also in rooms with corners pointing in (an L, a Z), where the
// middle of the room can be outside some walls
export function turnSign(cs) {
  let a = 0;
  for (let i = 0; i < cs.length; i++) { const p = cs[i], q = cs[(i + 1) % cs.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a >= 0 ? 1 : -1;
}
export function fitCornersToPictures(cs, ps) {
  const L = cs.length;
  if (L < 3) return cs;
  const sg = turnSign(cs);
  const lines = cs.map((A, i) => {
    const B = cs[(i + 1) % L], len = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1, u = [(B[0] - A[0]) / len, (B[1] - A[1]) / len];
    const nn = [-u[1] * sg, u[0] * sg];   // into the room
    return { A, u, nn, d: nn[0] * A[0] + nn[1] * A[1], len, offs: [] };
  });
  for (const p of ps) {
    const f = [p.normal[0], p.normal.length === 2 ? p.normal[1] : p.normal[2]], fy = p.normal.length === 2 ? 0 : p.normal[1], fl = Math.hypot(...f);
    if (Math.abs(fy) > 0.35 || fl < 1e-6) continue;   // not on a wall
    const fx = f[0] / fl, fz = f[1] / fl, P = [p.pos[0], p.pos[2]];
    let best = null;
    for (const l of lines) {
      if (fx * l.nn[0] + fz * l.nn[1] < Math.cos(FIT_DEG * Math.PI / 180)) continue;   // not facing into the room from this wall
      const s = (P[0] - l.A[0]) * l.u[0] + (P[1] - l.A[1]) * l.u[1], off = l.nn[0] * P[0] + l.nn[1] * P[1] - l.d;
      if (s < -0.3 || s > l.len + 0.3 || Math.abs(off) > FIT_NEAR_M) continue;
      if (!best || Math.abs(off) < Math.abs(best.off)) best = { l, off };
    }
    if (best) best.l.offs.push(best.off);
  }
  if (!lines.some(l => l.offs.length)) return cs;
  const mid = (v) => { const o = v.slice().sort((a, b) => a - b); return o[Math.floor(o.length / 2)]; };
  // the walls without pictures move as much as the others did on the whole (the same shortfall)
  const all = mid(lines.filter(l => l.offs.length).map(l => mid(l.offs)));
  for (const l of lines) l.d += l.offs.length ? mid(l.offs) : Math.min(0, all);   // (only outward: the floor stops short, never beyond)
  return cs.map((c, i) => {
    const a = lines[(i - 1 + L) % L], b = lines[i];
    const det = a.nn[0] * b.nn[1] - a.nn[1] * b.nn[0];
    if (Math.abs(det) < 0.2) {   // nearly straight on: move the corner as far as its walls moved
      const move = (l) => l.d - (l.nn[0] * c[0] + l.nn[1] * c[1]);
      const ma = move(a), mb = move(b);
      return [c[0] + a.nn[0] * ma / 2 + b.nn[0] * mb / 2, c[1] + a.nn[1] * ma / 2 + b.nn[1] * mb / 2];
    }
    return [(a.d * b.nn[1] - b.d * a.nn[1]) / det, (a.nn[0] * b.d - b.nn[0] * a.d) / det];
  });
}
// Walls moved in or out by hand (on the computer): { wall index: meters outward, minus inward }. Each corner is
// then where its two walls meet again, so the walls stay joined to the ones beside them.
export function cleanShifts(map, L) {
  const out = {};
  for (const [k, v] of Object.entries(map.wallShift || {})) { const i = +k; if (Number.isInteger(i) && i >= 0 && i < L && Number.isFinite(+v) && +v && Math.abs(+v) <= 5) out[i] = +v; }
  return out;
}
export function shiftWalls(cs, shifts) {
  const L = cs.length;
  if (L < 3 || !Object.keys(shifts).length) return cs;
  const sg = turnSign(cs);
  const lines = cs.map((A, i) => {
    const B = cs[(i + 1) % L], len = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1, u = [(B[0] - A[0]) / len, (B[1] - A[1]) / len];
    const nn = [-u[1] * sg, u[0] * sg];   // into the room
    return { nn, d: nn[0] * A[0] + nn[1] * A[1] - (shifts[i] || 0) };   // outward: away from the room
  });
  return cs.map((c, i) => {
    const a = lines[(i - 1 + L) % L], b = lines[i];
    const det = a.nn[0] * b.nn[1] - a.nn[1] * b.nn[0];
    if (Math.abs(det) < 0.2) {   // nearly straight on: move the corner as far as its walls moved
      const move = (l) => l.d - (l.nn[0] * c[0] + l.nn[1] * c[1]);
      const ma = move(a), mb = move(b);
      return [c[0] + a.nn[0] * ma / 2 + b.nn[0] * mb / 2, c[1] + a.nn[1] * ma / 2 + b.nn[1] * mb / 2];
    }
    return [(a.d * b.nn[1] - b.d * a.nn[1]) / det, (a.nn[0] * b.d - b.nn[0] * a.d) / det];
  });
}
export function normalizeMap(map) {
  const ps = map.paintings.filter(p => p && p.pos).map(p => ({ ...p, ...frameOf(p) }));
  const heading = (p) => p.wall ? [p.n[0], p.n[2]] : [p.u[0], p.u[2]];
  let s = 0, c = 0;
  for (const p of ps) { if (p.object && ps.some(q => !q.object)) continue; const [x, z] = heading(p); if (Math.hypot(x, z) < 0.2) continue; const a = Math.atan2(x, z) * 4; s += Math.sin(a); c += Math.cos(a); }
  const turn = map.lock ? map.lock.turnDeg * Math.PI / 180 : s || c ? -Math.atan2(s, c) / 4 : 0;
  const rotBy = (t) => ([x, z]) => [x * Math.cos(t) + z * Math.sin(t), -x * Math.sin(t) + z * Math.cos(t)];   // about the y axis
  const rot = rotBy(turn);
  const rot3 = (v, r = rot) => { const [x, z] = r([v[0], v[2]]); return [x, v[1], z]; };
  const pts = [...ps.map(p => [p.pos[0], p.pos[2]]), ...(map.corners || [])].map(rot);
  const mid = map.lock ? [...map.lock.mid] : pts.length ? [(Math.min(...pts.map(q => q[0])) + Math.max(...pts.map(q => q[0]))) / 2, (Math.min(...pts.map(q => q[1])) + Math.max(...pts.map(q => q[1]))) / 2] : [0, 0];
  const place = (xz) => { const [x, z] = rot(xz); return [x - mid[0], z - mid[1]]; };
  // a heading within a few degrees of an axis is put exactly on it
  const snapTurn = ([x, z]) => {
    if (Math.hypot(x, z) < 0.2) return 0;
    const a = Math.atan2(x, z), q = Math.round(a / (Math.PI / 2)) * (Math.PI / 2);
    return Math.abs(a - q) < SNAP_DEG * Math.PI / 180 ? -(q - a) : 0;
  };
  return {
    turnDeg: turn * 180 / Math.PI, mid, floorY: map.floorY,
    paintings: ps.map(p => {
      const [x, z] = place([p.pos[0], p.pos[2]]);
      let n = rot3(p.n), u = rot3(p.u);
      const fix = rotBy(p.fixedTurn ? 0 : snapTurn(p.wall ? [n[0], n[2]] : [u[0], u[2]]));
      n = rot3(n, fix); u = rot3(u, fix);
      return { ...p, pos: [x, p.pos[1] - map.floorY, z], normal: n, up: u };
    }),
    // walls fixed by hand on the computer (map.wallsFixed) stay where they are: the pictures no longer pull them
    corners: shiftWalls(map.wallsFixed ? (map.corners || []).map(place) : fitCornersToPictures((map.corners || []).map(place), ps.filter(p => !p.object && !onPanel(p.pos, map)).map(p => { const [x, z] = place([p.pos[0], p.pos[2]]); return { pos: [x, 0, z], normal: rot3(p.n) }; })), cleanShifts(map, (map.corners || []).length)),
    doors: cleanDoors(map),
    gaps: cleanGaps(map),   // lengths along a wall do not change with the turn and shift
    panels: cleanPanels(map).map(q => q.map(place)),
  };
}

// The picture's image, made small enough for the model file
function pictureTexture(img) {
  if (!img) return null;
  const k = Math.min(1, 512 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.name = 'picture';
  return t;
}
const mat = (name, color, map = null) => { const m = new THREE.MeshStandardMaterial({ color: map ? 0xffffff : color, map, roughness: 0.9 }); m.name = name; return m; };

// images: name -> HTMLImageElement / ImageBitmap (optional, to show the pictures)
export function buildMappedRoom(map, images = new Map()) {
  const n = normalizeMap(map), root = new THREE.Group();
  root.name = 'Mapped space';
  const floorMat = mat('FLOOR', 0x9a968e), frameMat = mat('FRAME', 0x3a3530);
  frameMat.name = 'FRAME';
  // floor: the marked corners, or a rectangle around the pictures
  let outline = n.corners.length >= 3 ? n.corners : null;
  if (!outline) {
    const xs = n.paintings.map(p => p.pos[0]), zs = n.paintings.map(p => p.pos[2]);
    const x0 = Math.min(...xs, 0) - MARGIN, x1 = Math.max(...xs, 0) + MARGIN, z0 = Math.min(...zs, 0) - MARGIN, z1 = Math.max(...zs, 0) + MARGIN;
    outline = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  }
  const shape = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, -z)));
  const fg = new THREE.ShapeGeometry(shape);
  fg.rotateX(-Math.PI / 2);
  const floor = new THREE.Mesh(fg, floorMat);
  floor.name = 'Floor';
  root.add(floor);
  // the pictures, with no walls: those on walls hang where they are; those lying down or tilted
  // (a table, a stand) sit on a stand reaching the floor
  const standMat = mat('STAND', 0xcfc8bb);
  for (const p of n.paintings) {
    const N = new THREE.Vector3(...p.normal), U = new THREE.Vector3(...p.up), R = U.clone().cross(N).normalize();
    const w = Math.max(0.05, p.w), h = Math.max(0.05, p.h);
    if (p.object) {
      // a 3D exhibit (a statue, a case): a block standing on the floor, its photo on the front
      const d = Math.max(0.05, +p.object.d || w);
      const face = mat(p.name, 0xc9b48a, pictureTexture(images.get(p.name)));
      const side = standMat.clone(); side.name = p.name;
      const box = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), [side, side, side, side, face, side]);
      box.name = p.name;
      box.userData.exhibit = true;
      box.userData.object = { d };
      box.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(R, U, N));
      box.position.set(p.pos[0], h / 2, p.pos[2]);
      root.add(box);
      continue;
    }
    const face = mat(p.name, 0xc9b48a, pictureTexture(images.get(p.name)));
    const side = frameMat.clone(); side.name = p.name;   // the whole picture has the image's name, so it is found and lights up
    const pic = new THREE.Mesh(new THREE.BoxGeometry(w, h, PIC_D), [side, side, side, side, face, side]);
    pic.name = p.name;
    pic.userData.exhibit = true;   // its facing is read back by room_view.js (local z = facing, y = top)
    const basis = new THREE.Matrix4().makeBasis(R, U, N);
    pic.quaternion.setFromRotationMatrix(basis);
    // the middle of the picture as marked; its back sits on the surface
    const c = new THREE.Vector3(p.pos[0], p.pos[1], p.pos[2]).addScaledVector(N, PIC_D / 2);
    const isWall = Math.abs(p.normal[1]) < 0.35;
    if (isWall) c.y = Math.max(h / 2, c.y);
    pic.position.copy(c);
    root.add(pic);
    if (!isWall) {
      // the stand: under the picture's lowest edge, as wide as the picture seen from above
      pic.updateMatrix();
      const box = new THREE.Box3().setFromObject(pic);
      const top = box.min.y - 0.002;
      if (top > 0.1) {
        const heading = Math.atan2(U.x, U.z), along = Math.hypot(U.x, U.z) > 0.2;
        const sz = new THREE.Vector3(), cen = box.getCenter(new THREE.Vector3());
        // footprint in the picture's own heading, so a turned table is drawn turned
        const g = new THREE.Group();
        g.position.set(cen.x, 0, cen.z);
        g.rotation.y = along ? heading : 0;
        const inv = new THREE.Matrix4().makeRotationY(-(along ? heading : 0));
        const local = box.clone().translate(new THREE.Vector3(-cen.x, 0, -cen.z)).applyMatrix4(inv);
        local.getSize(sz);
        const stand = new THREE.Mesh(new THREE.BoxGeometry(sz.x + 0.2, top, sz.z + 0.2), standMat);
        stand.position.y = top / 2;
        stand.name = 'Stand of ' + p.name;
        g.add(stand);
        root.add(g);
      }
    }
  }
  root.userData.turnDeg = n.turnDeg;
  root.userData.frame = { turnDeg: n.turnDeg, mid: n.mid, floorY: n.floorY };
  // the room corners and doorways, in the model's own coordinates: kept in the file, so a model
  // uploaded again (without its map) still gets its walls
  const rd = (c) => c.map(v => +v.toFixed(3));
  if (n.corners.length >= 3 || n.panels.length) root.userData.outline = { corners: n.corners.length >= 3 ? n.corners.map(rd) : [], doors: n.doors, gaps: n.gaps, panels: n.panels.map(q => q.map(rd)) };
  return root;
}

// From the map's coordinates (where the 360° photos were taken) to the model's: the same turn, shift
// and floor as normalizeMap. frame: { turnDeg, mid: [x, z], floorY }.
export function mapToModel(p, frame) {
  const t = frame.turnDeg * Math.PI / 180, [x, y, z] = p;
  return [x * Math.cos(t) + z * Math.sin(t) - frame.mid[0], y - frame.floorY, -x * Math.sin(t) + z * Math.cos(t) - frame.mid[1]];
}

// And back: a point / a direction of the model in the map's coordinates (the inverse of mapToModel)
export function modelToMap(p, frame) {
  const t = frame.turnDeg * Math.PI / 180, x = p[0] + frame.mid[0], z = p[2] + frame.mid[1];
  return [x * Math.cos(t) - z * Math.sin(t), p[1] + frame.floorY, x * Math.sin(t) + z * Math.cos(t)];
}
export function modelDirToMap(d, frame) {
  const t = frame.turnDeg * Math.PI / 180;
  return [d[0] * Math.cos(t) - d[2] * Math.sin(t), d[1], d[0] * Math.sin(t) + d[2] * Math.cos(t)];
}
export const PICTURE_DEPTH = PIC_D;

// Walls, drawn apart from the model (shown or hidden in the views; not in the saved model, so the
// routes and the pictures stay as they are). With the room's corners marked: along them. Otherwise
// from the pictures: those hanging on the same plane make one wall, as long as they reach plus a
// margin, and two walls at a right angle are stretched to meet in the corner when it is near.
// One-sided, facing into the room: seen from outside a wall does not hide what is inside.
const WALL_MARGIN = 0.7, CORNER_REACH = 3, SAME_PLANE_M = 0.3, SAME_DIR = Math.cos(12 * Math.PI / 180);
export function mappedWalls(map) {
  const n = normalizeMap(map), out = new THREE.Group();
  out.name = 'Walls';
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xe9e5dd, roughness: 1, side: THREE.FrontSide });
  wallMat.name = 'WALL';
  const tops = n.paintings.map(p => p.pos[1] + p.h / 2);
  const H = Math.max(3, ...tops.map(t => t + 0.6));
  const segs = [];   // { n: [x, z] facing into the room, d: offset, a, b: from and to along the wall }
  const along = (s) => [s.n[1], -s.n[0]];   // the wall's direction: up × facing
  if (n.corners.length >= 3) {
    const door = new Set(n.doors);
    const sg = turnSign(n.corners);
    n.corners.forEach(([ax, az], i) => {
      const [bx, bz] = n.corners[(i + 1) % n.corners.length], len = Math.hypot(bx - ax, bz - az);
      if (len < 0.05 || door.has(i)) return;   // a doorway: no wall there
      const nn = [-(bz - az) / len * sg, (bx - ax) / len * sg];   // into the room
      const s = { n: nn, d: nn[0] * ax + nn[1] * az }, t = along(s);
      const ta = t[0] * ax + t[1] * az, tb = t[0] * bx + t[1] * bz, dir = tb >= ta ? 1 : -1;
      // the doors added in this wall: the stretches with no wall below the door's height
      const cuts = n.gaps.filter(g => g.wall === i).map(g => { const c = ta + dir * g.at; return [c - g.w / 2, c + g.w / 2]; });
      segs.push({ ...s, a: Math.min(ta, tb), b: Math.max(ta, tb), idx: i, cuts });
    });
  } else {
    const onWall = n.paintings.filter(p => !p.object && Math.abs(p.normal[1]) < 0.35);
    const groups = [];
    for (const p of onWall) {
      const l = Math.hypot(p.normal[0], p.normal[2]), nn = [p.normal[0] / l, p.normal[2] / l], d = nn[0] * p.pos[0] + nn[1] * p.pos[2];
      const g = groups.find(g => g.n[0] * nn[0] + g.n[1] * nn[1] > SAME_DIR && Math.abs(g.d - d) < SAME_PLANE_M);
      if (g) { g.ps.push({ p, nn, d }); g.n = [g.n[0] + nn[0], g.n[1] + nn[1]]; const k = Math.hypot(...g.n); g.n = g.n.map(v => v / k); g.d = g.ps.reduce((s, x) => s + x.d, 0) / g.ps.length; }
      else groups.push({ n: nn, d, ps: [{ p, nn, d }] });
    }
    for (const g of groups) {
      const t = along(g), ss = g.ps.flatMap(({ p }) => { const c = t[0] * p.pos[0] + t[1] * p.pos[2]; return [c - p.w / 2, c + p.w / 2]; });
      segs.push({ n: g.n, d: g.d, a: Math.min(...ss) - WALL_MARGIN, b: Math.max(...ss) + WALL_MARGIN });
    }
    // corners: two walls at about a right angle meet where their lines cross, when that is near both
    for (const s of segs) for (const o of segs) {
      if (s === o || Math.abs(s.n[0] * o.n[0] + s.n[1] * o.n[1]) > 0.3) continue;
      const det = s.n[0] * o.n[1] - s.n[1] * o.n[0];
      if (Math.abs(det) < 1e-6) continue;
      const x = (s.d * o.n[1] - o.d * s.n[1]) / det, z = (s.n[0] * o.d - o.n[0] * s.d) / det;
      const t = along(s), at = t[0] * x + t[1] * z;
      if (at > s.b && at - s.b < CORNER_REACH) s.b = at; else if (at < s.a && s.a - at < CORNER_REACH) s.a = at;
    }
  }
  segs.forEach((s, i) => {
    const len = s.b - s.a;
    if (len < 0.05) return;
    const t = along(s), back = 0.004;   // a little behind the pictures' backs
    const piece = (lo, hi, y0, y1) => {
      if (hi - lo < 0.02 || y1 - y0 < 0.02) return;
      const mid = (lo + hi) / 2, m = new THREE.Mesh(new THREE.PlaneGeometry(hi - lo, y1 - y0), wallMat);
      m.position.set(s.n[0] * (s.d - back) + t[0] * mid, (y0 + y1) / 2, s.n[1] * (s.d - back) + t[1] * mid);
      m.rotation.y = Math.atan2(s.n[0], s.n[1]);
      m.name = `Wall ${i + 1}`;
      m.userData.wall = true;
      if (s.idx != null) m.userData.wallIndex = s.idx;   // the piece of the outline (corner idx to idx + 1)
      out.add(m);
    };
    // the wall, with the doors cut out of it (and the wall above each door)
    const cuts = (s.cuts || []).map(([lo, hi]) => [Math.max(s.a, lo), Math.min(s.b, hi)]).filter(([lo, hi]) => hi > lo).sort((p, q) => p[0] - q[0]);
    let from = s.a;
    for (const [lo, hi] of cuts) {
      piece(from, lo, 0, H);
      piece(Math.max(from, lo), hi, Math.min(DOOR_H, H), H);
      from = Math.max(from, hi);
    }
    piece(from, s.b, 0, H);
  });
  // the panels standing free: as high as the pictures on them need (at least 2.2 m), 10 cm thick
  const panelMat = new THREE.MeshStandardMaterial({ color: 0xe2ddd3, roughness: 1 });
  panelMat.name = 'PANEL';
  n.panels.forEach((pts, i) => {
    const pieces = panelPieces(pts).map(([a, b]) => { const len = Math.hypot(b[0] - a[0], b[1] - a[1]); return { a, b, len, u: [(b[0] - a[0]) / len, (b[1] - a[1]) / len], mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }; });
    const near = n.paintings.filter(p => !p.object && pieces.some(q => { const dx = p.pos[0] - q.mid[0], dz = p.pos[2] - q.mid[1]; return Math.abs(dx * q.u[0] + dz * q.u[1]) < q.len / 2 + 0.3 && Math.abs(dx * q.u[1] - dz * q.u[0]) < 0.4; }));
    const h = Math.max(2.2, ...near.map(p => p.pos[1] + p.h / 2 + 0.3));   // one height for the whole panel
    pieces.forEach((q, k) => {
      // each piece a little longer at both ends, so the pieces meet without a gap at a bend
      const m = new THREE.Mesh(new THREE.BoxGeometry(q.len + PANEL_T, h, PANEL_T), panelMat);
      m.position.set(q.mid[0], h / 2, q.mid[1]);
      m.rotation.y = -Math.atan2(q.u[1], q.u[0]);
      m.name = pieces.length > 1 ? `Panel ${i + 1}.${k + 1}` : `Panel ${i + 1}`;
      m.userData.wall = true; m.userData.panel = i;
      out.add(m);
    });
  });
  return out;
}

// A map read back from a model made here (a mapped GLB that was downloaded and uploaded again, so
// its map file is gone): every object marked as an exhibit gives a picture (its name, middle, facing,
// top and size), and the model's frame, when it is in the file, gives the phone's coordinates back.
// The room corners and doorways come back too when the model has them (made after they were kept in
// the file); the 360° photos are not in the model, so they are not in the map.
export function mapFromModel(root) {
  root.updateMatrixWorld(true);
  let base = null;
  root.traverse((o) => { if (!base && o.userData && o.userData.frame && o.userData.frame.mid) base = o; });
  const f = base ? base.userData.frame : null;
  const frame = f ? { turnDeg: +f.turnDeg || 0, mid: [+f.mid[0] || 0, +f.mid[1] || 0], floorY: +f.floorY || 0 } : { turnDeg: 0, mid: [0, 0], floorY: 0 };
  const toBase = new THREE.Matrix4().copy((base || root).matrixWorld).invert();
  const paintings = [];
  root.traverse((o) => {
    if (!o.userData || !o.userData.exhibit || !o.name || paintings.some(p => p.name === o.name)) return;
    const m = new THREE.Matrix4().multiplyMatrices(toBase, o.matrixWorld), e = m.elements;
    const N = new THREE.Vector3(e[8], e[9], e[10]).normalize(), U = new THREE.Vector3(e[4], e[5], e[6]).normalize();
    // its size: the box of its own shape (the picture and its frame, PICTURE_DEPTH deep)
    const box = new THREE.Box3();
    o.traverse((c) => {
      if (!c.isMesh) return;
      c.geometry.computeBoundingBox();
      const b = c.geometry.boundingBox.clone();
      if (c !== o) b.applyMatrix4(new THREE.Matrix4().copy(o.matrixWorld).invert().multiply(c.matrixWorld));
      box.union(b);
    });
    if (box.isEmpty()) return;
    const sz = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3()).applyMatrix4(m);
    const obj = o.userData.object;   // a 3D exhibit: its middle is the middle of the block
    const c = obj ? mid : mid.addScaledVector(N, -PIC_D / 2);   // the marked middle: the back of the picture
    paintings.push({ name: o.name, pos: modelToMap([c.x, c.y, c.z], frame), normal: modelDirToMap(N.toArray(), frame), up: modelDirToMap(U.toArray(), frame),
      w: +sz.x.toFixed(3), h: +sz.y.toFixed(3), fixedTurn: true, ...(obj ? { object: { d: +sz.z.toFixed(3) } } : {}) });
  });
  const ol = base && base.userData.outline, okPt = (c) => Array.isArray(c) && c.length === 2 && c.every(Number.isFinite);
  const toMapXZ = ([x, z]) => { const p = modelToMap([x, 0, z], frame); return [p[0], p[2]]; };
  const panels = ol && Array.isArray(ol.panels) ? cleanPanels({ panels: ol.panels }).map(q => q.map(toMapXZ)) : [];
  const corners = ol && Array.isArray(ol.corners) && ol.corners.every(okPt) && ol.corners.length >= 3
    ? ol.corners.map(([x, z]) => { const p = modelToMap([x, 0, z], frame); return [p[0], p[2]]; }) : [];
  const doors = corners.length ? cleanDoors({ corners, doors: ol.doors }) : [];
  const gaps = corners.length ? cleanGaps({ corners, gaps: ol.gaps }) : [];
  // the model's walls were already put onto the pictures when it was made: kept as they are
  return { floorY: frame.floorY, paintings, corners, doors, gaps, panels, ...(corners.length >= 3 ? { wallsFixed: true } : {}), panos: [], lock: { turnDeg: frame.turnDeg, mid: frame.mid } };
}
