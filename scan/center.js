// A simple room model measured from one spot in the middle of the room, with only the phone's camera
// and motion sensors (works on any phone). The phone is held at a known height (eye). Aiming at a floor
// corner: the downward tilt gives the distance (eye / tan(tilt)), the heading gives the direction.
// Aiming at the top of a wall: the upward tilt gives the room's height. A 360° photo taken from the same
// spot is then painted onto the walls and the floor.
// Coordinates: meters, y up, the floor below the phone at (0, 0, 0); directions as three.js (-z ahead).
import * as THREE from 'three';

// q: the phone's orientation (camera looks along -z) as [x, y, z, w]; returns its forward direction
export function forward(q) {
  const [x, y, z, w] = q;
  return [-(2 * (x * z + y * w)), -(2 * (y * z - x * w)), -(1 - 2 * (x * x + y * y))];
}
// A floor point from aiming at it: null when the phone does not point down enough
export function floorPoint(q, eye) {
  const f = forward(q), down = -f[1];
  if (down < Math.sin(5 * Math.PI / 180)) return null;   // nearly level: too far to measure
  const t = eye / down;   // along the ray until it reaches the floor
  return [f[0] * t, f[2] * t];
}
// Corners in order around the spot (by direction), so they can be aimed at in any order
export function sortCorners(c) {
  return [...c].sort((a, b) => Math.atan2(a[0], -a[1]) - Math.atan2(b[0], -b[1]));
}
// Height of the room from aiming at the top of a wall: where the line of sight meets the walls
export function heightFrom(q, eye, corners) {
  const f = forward(q), up = f[1];
  if (up <= 0.05 || corners.length < 3) return null;
  const hl = Math.hypot(f[0], f[2]), dx = f[0] / hl, dz = f[2] / hl;
  let best = Infinity;
  for (let i = 0; i < corners.length; i++) {   // the horizontal ray against each wall line
    const [ax, az] = corners[i], [bx, bz] = corners[(i + 1) % corners.length];
    const ex = bx - ax, ez = bz - az, den = dx * ez - dz * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = (ax * ez - az * ex) / den, s = (ax * dz - az * dx) / den;
    if (t > 0 && s >= 0 && s <= 1) best = Math.min(best, t);
  }
  if (!Number.isFinite(best)) return null;
  return eye + best * up / hl;   // how far up the line of sight is when it reaches the wall
}
export function area(c) {
  let s = 0;
  for (let i = 0; i < c.length; i++) { const [x1, z1] = c[i], [x2, z2] = c[(i + 1) % c.length]; s += x1 * z2 - x2 * z1; }
  return Math.abs(s) / 2;
}

// Paint part of a 360° photo (equirectangular ImageData, taken at eyePos) onto a surface:
// pointAt(u, v) gives the 3D point for texture position u, v (0..1, v = 0 at the top)
function bake(pano, eyePos, w, h, pointAt) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d'), out = ctx.createImageData(w, h), od = out.data, pd = pano.data, PW = pano.width, PH = pano.height;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const [x, y, z] = pointAt((i + 0.5) / w, (j + 0.5) / h);
    const dx = x - eyePos[0], dy = y - eyePos[1], dz = z - eyePos[2], len = Math.hypot(dx, dy, dz) || 1;
    const lon = Math.atan2(dx, -dz), lat = Math.asin(dy / len);
    const pi = Math.min(PW - 1, Math.floor((lon + Math.PI) / (2 * Math.PI) * PW)), pj = Math.min(PH - 1, Math.max(0, Math.floor((Math.PI / 2 - lat) / Math.PI * PH)));
    const k = (pj * PW + pi) * 4, o = (j * w + i) * 4;
    od[o] = pd[k]; od[o + 1] = pd[k + 1]; od[o + 2] = pd[k + 2]; od[o + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// The model: floor and walls (no ceiling, so it is open from above). pano: ImageData or null.
// pxPerM: texture detail.
export function buildRoom({ corners, height = 3, eye = 1.4, pano = null, pxPerM = 160 }) {
  const c = sortCorners(corners), root = new THREE.Group(), eyePos = [0, eye, 0];
  root.name = 'Room (measured from the middle)';
  const size = (m) => Math.max(16, Math.min(2048, Math.round(m * pxPerM)));
  // walls: one quad each, its picture painted from the 360° photo
  for (let i = 0; i < c.length; i++) {
    const [ax, az] = c[i], [bx, bz] = c[(i + 1) % c.length], len = Math.hypot(bx - ax, bz - az);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([ax, 0, az, bx, 0, bz, bx, height, bz, ax, height, az], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.computeVertexNormals();
    const map = pano ? bake(pano, eyePos, size(len), size(height), (u, v) => [ax + (bx - ax) * u, height * (1 - v), az + (bz - az) * u]) : null;
    const mat = new THREE.MeshStandardMaterial({ color: map ? 0xffffff : 0xd9d6cf, map, roughness: 0.95, side: THREE.DoubleSide });
    mat.name = `WALL_${i + 1}`;
    const m = new THREE.Mesh(g, mat);
    m.name = `Wall ${i + 1}`;
    root.add(m);
  }
  // floor
  const xs = c.map(p => p[0]), zs = c.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs), W = maxX - minX, D = maxZ - minZ;
  const shape = new THREE.Shape(c.map(([x, z]) => new THREE.Vector2(x, -z)));
  const fg = new THREE.ShapeGeometry(shape);
  fg.rotateX(-Math.PI / 2);
  const pos = fg.attributes.position, uv = new Float32Array(pos.count * 2);
  for (let k = 0; k < pos.count; k++) { uv[k * 2] = (pos.getX(k) - minX) / W; uv[k * 2 + 1] = 1 - (pos.getZ(k) - minZ) / D; }
  fg.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  const fmap = pano ? bake(pano, eyePos, size(W), size(D), (u, v) => [minX + W * u, 0, minZ + D * v]) : null;
  const fmat = new THREE.MeshStandardMaterial({ color: fmap ? 0xffffff : 0x8d8a84, map: fmap, roughness: 1, side: THREE.DoubleSide });
  fmat.name = 'FLOOR';
  const floor = new THREE.Mesh(fg, fmat);
  floor.name = 'Floor';
  root.add(floor);
  return root;
}
