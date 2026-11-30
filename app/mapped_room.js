// A simple ("abstract") 3D model of a space made only from where its AR images hang, measured with
// an Android phone in app/map.html. Each image becomes a framed picture of its real size, named like
// the AR image, on a short piece of wall; the floor spans the images (or the marked room corners).
// The routes of visits (room_view.js) then work as with a full 3D model.
//
// map = { floorY, paintings: [{ name, pos: [x, y, z], normal: [x, z], w, h }], corners: [[x, z], ...] }
// in the phone's own coordinates (meters, y up). normal: the direction the picture faces.
import * as THREE from 'three';

const WALL_H = 3, WALL_T = 0.1, SLAB_EXTRA = 1.2, PIC_D = 0.03, MARGIN = 1.5, SNAP_DEG = 15;

// Turn and move the measurements so the floor is at y = 0, the middle at x = z = 0 and the walls run
// along the x and z axes (the most common wall direction is found from the pictures' facing).
export function normalizeMap(map) {
  const ps = map.paintings.filter(p => p && p.pos);
  let s = 0, c = 0;
  for (const p of ps) { const a = Math.atan2(p.normal[0], p.normal[1]) * 4; s += Math.sin(a); c += Math.cos(a); }
  const turn = ps.length ? -Math.atan2(s, c) / 4 : 0;
  const cos = Math.cos(turn), sin = Math.sin(turn);
  const rot = ([x, z]) => [x * cos + z * sin, -x * sin + z * cos];   // about the y axis by `turn`
  const pts = [...ps.map(p => [p.pos[0], p.pos[2]]), ...(map.corners || [])].map(rot);
  const mid = pts.length ? [(Math.min(...pts.map(q => q[0])) + Math.max(...pts.map(q => q[0]))) / 2, (Math.min(...pts.map(q => q[1])) + Math.max(...pts.map(q => q[1]))) / 2] : [0, 0];
  const place = (xz) => { const [x, z] = rot(xz); return [x - mid[0], z - mid[1]]; };
  const snap = (n) => {
    let a = Math.atan2(n[0], n[1]);
    const q = Math.round(a / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(a - q) < SNAP_DEG * Math.PI / 180) a = q;
    return [Math.sin(a), Math.cos(a)];
  };
  return {
    turnDeg: turn * 180 / Math.PI,
    paintings: ps.map(p => {
      const [x, z] = place([p.pos[0], p.pos[2]]);
      return { ...p, pos: [x, p.pos[1] - map.floorY, z], normal: snap(rot(p.normal)) };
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
  const wallMat = mat('WALL', 0xe4e1da), floorMat = mat('FLOOR', 0x9a968e), frameMat = mat('FRAME', 0x3a3530);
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
  // walls along the marked corners
  if (n.corners.length >= 3) {
    n.corners.forEach(([ax, az], i) => {
      const [bx, bz] = n.corners[(i + 1) % n.corners.length], len = Math.hypot(bx - ax, bz - az);
      if (len < 0.05) return;
      const w = new THREE.Mesh(new THREE.BoxGeometry(len, WALL_H, WALL_T), wallMat);
      w.position.set((ax + bx) / 2, WALL_H / 2, (az + bz) / 2);
      w.rotation.y = -Math.atan2(bz - az, bx - ax);
      w.name = `Wall ${i + 1}`;
      root.add(w);
    });
  }
  // the pictures, each on its own piece of wall
  for (const p of n.paintings) {
    const g = new THREE.Group();
    g.position.set(p.pos[0], 0, p.pos[2]);
    g.rotation.y = Math.atan2(p.normal[0], p.normal[1]);   // local +z = the way the picture faces
    const w = Math.max(0.05, p.w), h = Math.max(0.05, p.h), y = Math.max(h / 2, p.pos[1]);
    const slab = new THREE.Mesh(new THREE.BoxGeometry(w + SLAB_EXTRA, WALL_H, WALL_T), wallMat);
    slab.position.set(0, WALL_H / 2, -WALL_T / 2 - 0.005);
    slab.name = 'Wall behind ' + p.name;
    g.add(slab);
    const face = mat(p.name, 0xc9b48a, pictureTexture(images.get(p.name)));
    const side = frameMat.clone(); side.name = p.name;   // the whole picture has the image's name, so it is found and lights up
    const pic = new THREE.Mesh(new THREE.BoxGeometry(w, h, PIC_D), [side, side, side, side, face, side]);
    pic.position.set(0, y, PIC_D / 2);
    pic.name = p.name;
    g.add(pic);
    root.add(g);
  }
  root.userData.turnDeg = n.turnDeg;
  return root;
}
