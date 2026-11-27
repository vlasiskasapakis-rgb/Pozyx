// A scanned room "plan" (what scan.html measures) turned into a clean 3D model: floor, walls with
// openings, display cases, and the paintings at their real size and place, each with its own
// material named "<IMAGE NAME>_MAT" (so the model works like the Tériade FBX: paintings can be found
// by name). Units: meters, y up, the floor at y = 0.
//
// plan = {
//   version: 1, name,
//   rooms: [{ corners: [[x, z], ...], height, openings: [{ wall, a, b, top }] }],   // wall i goes from corner i to i+1;
//                                                                                    // a, b: 0..1 along it; top: height of the opening
//   paintings: [{ name, targetId, x, y, z, nx, nz, w, h }],   // centre, facing direction (into the room), size
//   cases: [{ corners: [[x, z] x4], height }],
// }
import * as THREE from 'three';

export const WALL_T = 0.12;          // wall thickness
export const DOOR_TOP = 2.1;         // default top of an opening

const wallMat = () => Object.assign(new THREE.MeshStandardMaterial({ color: 0xd9d6cf, roughness: 0.95 }), { name: 'WALL' });
const floorMat = () => Object.assign(new THREE.MeshStandardMaterial({ color: 0x8d8a84, roughness: 1, side: THREE.DoubleSide }), { name: 'FLOOR' });
const caseMat = () => Object.assign(new THREE.MeshStandardMaterial({ color: 0xbfc4c8, roughness: 0.6 }), { name: 'CASE' });

// Is the polygon listed clockwise when seen from above (y up)? Then the room's inside is on the right
// of each wall going from corner i to i+1.
function signedArea(c) {
  let s = 0;
  for (let i = 0; i < c.length; i++) { const [x1, z1] = c[i], [x2, z2] = c[(i + 1) % c.length]; s += x1 * z2 - x2 * z1; }
  return s / 2;
}
// unit normal of wall i pointing into the room
export function wallInward(corners, i) {
  const [x1, z1] = corners[i], [x2, z2] = corners[(i + 1) % corners.length];
  const dx = x2 - x1, dz = z2 - z1, len = Math.hypot(dx, dz) || 1;
  const s = signedArea(corners) > 0 ? 1 : -1;   // the inside's side depends on the winding
  return [(-dz / len) * s, (dx / len) * s];
}

// a box between two floor points, from y0 to y1, its inner face on the line (pushed out by half the thickness)
function wallPiece(p, q, y0, y1, inward, mat, name) {
  const dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz);
  if (len < 0.01 || y1 - y0 < 0.01) return null;
  const m = new THREE.Mesh(new THREE.BoxGeometry(len + WALL_T, y1 - y0, WALL_T), mat);
  m.position.set((p[0] + q[0]) / 2 - inward[0] * WALL_T / 2, (y0 + y1) / 2, (p[1] + q[1]) / 2 - inward[1] * WALL_T / 2);
  m.rotation.y = -Math.atan2(dz, dx);
  m.name = name;
  return m;
}

// textures: name -> THREE.Texture (or nothing: the painting is drawn in a plain colour)
export function buildScene(plan, { textures = {} } = {}) {
  const root = new THREE.Group();
  root.name = plan.name || 'Scanned room';
  const wm = wallMat(), fm = floorMat(), cm = caseMat();
  (plan.rooms || []).forEach((room, r) => {
    const c = room.corners, h = +room.height || 3;
    if (!c || c.length < 3) return;
    // floor
    const shape = new THREE.Shape(c.map(([x, z]) => new THREE.Vector2(x, -z)));
    const fg = new THREE.ShapeGeometry(shape);
    fg.rotateX(-Math.PI / 2);   // shape in x/-z, turned flat onto the floor
    const floor = new THREE.Mesh(fg, fm);
    floor.name = `Room ${r + 1} floor`;
    root.add(floor);
    // walls, with their openings cut out (and the wall above each opening kept)
    for (let i = 0; i < c.length; i++) {
      const p = c[i], q = c[(i + 1) % c.length], inward = wallInward(c, i);
      const at = (t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      const ops = (room.openings || []).filter(o => o.wall === i).map(o => ({ a: Math.max(0, Math.min(o.a, o.b)), b: Math.min(1, Math.max(o.a, o.b)), top: +o.top || DOOR_TOP })).sort((x, y) => x.a - y.a);
      let t = 0;
      for (const o of ops) {
        const solid = wallPiece(at(t), at(o.a), 0, h, inward, wm, `Room ${r + 1} wall ${i + 1}`);
        if (solid) root.add(solid);
        const header = wallPiece(at(o.a), at(o.b), Math.min(o.top, h), h, inward, wm, `Room ${r + 1} wall ${i + 1} above opening`);
        if (header) root.add(header);
        t = Math.max(t, o.b);
      }
      const last = wallPiece(at(t), at(1), 0, h, inward, wm, `Room ${r + 1} wall ${i + 1}`);
      if (last) root.add(last);
    }
  });
  // display cases
  (plan.cases || []).forEach((cs, k) => {
    const c = cs.corners, h = +cs.height || 1;
    if (!c || c.length < 3) return;
    const shape = new THREE.Shape(c.map(([x, z]) => new THREE.Vector2(x, -z)));
    const g = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, cm);
    m.name = `Case ${k + 1}`;
    root.add(m);
  });
  // paintings: a thin panel just off the wall, facing into the room, named after its AR image
  (plan.paintings || []).forEach((pt) => {
    const tex = textures[pt.name];
    const mat = new THREE.MeshStandardMaterial({ color: tex ? 0xffffff : 0xb8442c, map: tex || null, roughness: 0.8 });
    mat.name = `${pt.name}_MAT`;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(pt.w || 0.6, pt.h || 0.45), mat);
    m.name = pt.name;
    m.position.set(pt.x + (pt.nx || 0) * 0.012, pt.y, pt.z + (pt.nz || 0) * 0.012);
    m.lookAt(m.position.x + (pt.nx || 0), m.position.y, m.position.z + (pt.nz || 0));
    root.add(m);
  });
  return root;
}

// Painting images as textures, scaled to at most `max` px (keeps the GLB small); named after the image
export async function loadTextures(paintings, urlOf, max = 1024) {
  const out = {};
  await Promise.all([...new Set(paintings.map(p => p.name))].map(async (name) => {
    const url = urlOf(name);
    if (!url) return;
    try {
      const img = await new Promise((ok, bad) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => ok(i); i.onerror = bad; i.src = url; });
      const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.name = name;
      out[name] = t;
    } catch (e) { /* missing image: plain colour */ }
  }));
  return out;
}

// The model as a binary glTF (GLB) Blob
export async function exportGlb(object) {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  const buf = await new GLTFExporter().parseAsync(object, { binary: true });
  return new Blob([buf], { type: 'model/gltf-binary' });
}

// Short description for lists
export function planSummary(plan) {
  const rooms = (plan.rooms || []).length, p = (plan.paintings || []).length, c = (plan.cases || []).length;
  let area = 0;
  for (const r of plan.rooms || []) area += Math.abs(signedArea(r.corners || []));
  return { rooms, paintings: p, cases: c, area };
}
