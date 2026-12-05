// A simple ("abstract") 3D model of a space made only from where its AR images hang, measured with
// an Android phone in app/map.html. Each image becomes a framed picture of its real size, named like
// the AR image (no walls are drawn); the floor spans the images (or the marked room corners).
// The routes of visits (room_view.js) then work as with a full 3D model.
//
// map = { floorY, paintings: [{ name, pos: [x, y, z], normal: [x, z], w, h }], corners: [[x, z], ...] }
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
export function normalizeMap(map) {
  const ps = map.paintings.filter(p => p && p.pos).map(p => ({ ...p, ...frameOf(p) }));
  const heading = (p) => p.wall ? [p.n[0], p.n[2]] : [p.u[0], p.u[2]];
  let s = 0, c = 0;
  for (const p of ps) { const [x, z] = heading(p); if (Math.hypot(x, z) < 0.2) continue; const a = Math.atan2(x, z) * 4; s += Math.sin(a); c += Math.cos(a); }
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
    corners: (map.corners || []).map(place),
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
