// The 360° view of a mapped space (app/twin.html → 3D space → 360): you stand where a 360° photo of the
// room was taken and look around; the route of a visit, its stops, the phone at each look and the
// pictures it looked at are drawn into the photo where they are. One photo per room: the view moves to
// the photo nearest to the visitor while the route plays, or you switch room with the markers.
//
// Everything is in the model's coordinates (meters, y up, floor at 0): the photos' places too. The
// photos themselves are in the map's own directions and are turned by turnDeg to fit the model.
import * as THREE from 'three';

const ORANGE = 0xe8812a, BLUE = 0x3567d6, GREEN = 0x2fb36b, YELLOW = 0xffc400;

function labelSprite(text, { bg = '#ffffff', fg = '#1b2129', border = '#3567d6', size = 0.045 } = {}) {
  const pad = 14, font = '600 34px system-ui, sans-serif', c = document.createElement('canvas'), ctx = c.getContext('2d');
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + pad * 2, h = 52;
  c.width = w; c.height = h;
  ctx.font = font;
  ctx.fillStyle = bg; ctx.strokeStyle = border; ctx.lineWidth = 4;
  const r = h / 2;
  ctx.beginPath(); ctx.moveTo(r, 2); ctx.arcTo(w - 2, 2, w - 2, h - 2, r - 2); ctx.arcTo(w - 2, h - 2, 2, h - 2, r - 2); ctx.arcTo(2, h - 2, 2, 2, r - 2); ctx.arcTo(2, 2, w - 2, 2, r - 2); ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = fg; ctx.textBaseline = 'middle'; ctx.fillText(text, pad, h / 2 + 1);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, sizeAttenuation: false }));
  s.scale.set(size * w / h, size, 1);
  s.renderOrder = 20;
  return s;
}
function phoneSprite() {
  const c = document.createElement('canvas'); c.width = 48; c.height = 80;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#e8812a'; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.roundRect(4, 4, 40, 72, 9); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#ffffff'; ctx.fillRect(14, 64, 20, 4);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, sizeAttenuation: false }));
  s.scale.set(0.022, 0.036, 1);
  s.renderOrder = 15;
  return s;
}
// a sphere seen from inside, its texture an equirectangular photo (longitude 0 = -z, 90° = +x)
function panoSphere() {
  const g = new THREE.SphereGeometry(40, 96, 48, Math.PI / 2);   // its seam where the photo's is (+z)
  const uv = g.attributes.uv;
  for (let k = 0; k < uv.count; k++) uv.setX(k, 1 - uv.getX(k));
  const m = new THREE.MeshBasicMaterial({ side: THREE.BackSide, depthWrite: false, depthTest: false });
  const mesh = new THREE.Mesh(g, m);
  mesh.renderOrder = -1;
  return mesh;
}

export function createPanoView(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);
  renderer.domElement.style.touchAction = 'none';
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(75, 1, 0.05, 100);
  camera.rotation.order = 'YXZ';
  const sphere = panoSphere();
  scene.add(sphere);
  const overlay = new THREE.Group(), markers = new THREE.Group();
  scene.add(overlay, markers);
  const loader = new THREE.TextureLoader();
  loader.setCrossOrigin('anonymous');

  let panos = [], cur = -1, route = null, running = false, needs = true;
  let yaw = 0, pitch = -0.15, fov = 75, onChange = null, onPlayEnd = null;
  const texCache = new Map();

  function resize() {
    const w = container.clientWidth || 1, h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    needs = true;
  }
  new ResizeObserver(resize).observe(container);

  /* ---------- looking around ---------- */
  let drag = null;
  renderer.domElement.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, yaw, pitch, moved: false };
    renderer.domElement.setPointerCapture(e.pointerId);
  });
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const k = (fov * Math.PI / 180) / (container.clientHeight || 1);
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    yaw = drag.yaw + dx * k; pitch = Math.max(-1.45, Math.min(1.45, drag.pitch + dy * k));
    follow = false;
    needs = true;
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (drag && !drag.moved) pickMarker(e);
    drag = null;
  });
  renderer.domElement.addEventListener('wheel', (e) => {
    e.preventDefault();
    fov = Math.max(30, Math.min(100, fov + e.deltaY * 0.05));
    camera.fov = fov; camera.updateProjectionMatrix(); needs = true;
  }, { passive: false });
  // a click on another room's marker goes there
  const ray = new THREE.Raycaster();
  function pickMarker(e) {
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), camera);
    const hit = ray.intersectObjects(markers.children, true).find(h => h.object.userData.pano != null);
    if (hit) go(hit.object.userData.pano, true);
  }

  /* ---------- rooms ---------- */
  function setPanos(list) {
    panos = list.map(p => ({ ...p, c: new THREE.Vector3(...p.center) }));
    cur = -1;
    drawMarkers();
  }
  function go(i, keepLook) {
    if (i === cur || !panos[i]) return;
    const p = panos[i];
    cur = i;
    camera.position.copy(p.c);
    sphere.position.copy(p.c);
    sphere.rotation.y = (p.turnDeg || 0) * Math.PI / 180;   // the photo's directions are the map's: turned to the model's
    let t = texCache.get(p.url);
    if (!t) {
      t = loader.load(p.url, () => { needs = true; });
      t.colorSpace = THREE.SRGBColorSpace;
      t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
      texCache.set(p.url, t);
    }
    sphere.material.map = t; sphere.material.needsUpdate = true;
    if (!keepLook && route && route.pts.length) {   // face the route
      const m = route.pts.reduce((a, q) => a.add(q), new THREE.Vector3()).divideScalar(route.pts.length);
      yaw = Math.atan2(-(m.x - p.c.x), -(m.z - p.c.z));
    }
    drawMarkers();
    needs = true;
    if (onChange) onChange(i, p);
  }
  function drawMarkers() {
    markers.clear();
    panos.forEach((p, i) => {
      if (i === cur) return;
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.32, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false }));
      ring.position.set(p.c.x, 0.02, p.c.z);
      ring.userData.pano = i;
      ring.renderOrder = 5;
      const label = labelSprite(`↗ ${p.name}`, { border: '#5b6570', size: 0.04 });
      label.position.set(p.c.x, 0.5, p.c.z);
      label.userData.pano = i;
      markers.add(ring, label);
    });
  }
  // the room photo nearest to a spot (staying in the current one unless another is clearly nearer)
  function nearest(p) {
    let best = cur, bd = cur >= 0 ? Math.hypot(p.x - panos[cur].c.x, p.z - panos[cur].c.z) - 0.6 : Infinity;
    panos.forEach((q, i) => { const d = Math.hypot(p.x - q.c.x, p.z - q.c.z); if (d < bd) { bd = d; best = i; } });
    return best;
  }

  /* ---------- the route ---------- */
  let dot = null, stopMarks = [];
  function setRoute(data) {
    overlay.clear();
    route = data && data.pts && data.pts.length ? data : null;
    stopMarks = [];
    play(false);
    if (!route) { needs = true; return; }
    const pts = route.pts.map(p => new THREE.Vector3(p.x, 0.03, p.z));
    const lineMat = new THREE.MeshBasicMaterial({ color: BLUE, transparent: true, opacity: 0.85, depthTest: false });
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], len = a.distanceTo(b);
      if (len < 1e-3) continue;
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, len, 8), lineMat);
      seg.position.copy(a).add(b).multiplyScalar(0.5);
      seg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
      seg.renderOrder = 6;
      overlay.add(seg);
    }
    route.stops.forEach((s, i) => {
      const at = s.at || (s.ptIndex != null ? route.pts[s.ptIndex] : null);
      if (!at) return;
      const first = i === 0, last = i === route.stops.length - 1;
      const disc = new THREE.Mesh(new THREE.CircleGeometry(0.15, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: first ? GREEN : BLUE, transparent: true, opacity: 0.9, depthTest: false }));
      disc.position.set(at.x, 0.035, at.z);
      disc.renderOrder = 7;
      const label = labelSprite(`${i + 1} · ${s.name} · ${Math.round(s.seconds)} s`, { border: first ? '#2fb36b' : last ? '#b3261e' : '#3567d6' });
      label.position.set(at.x, 0.45, at.z);
      overlay.add(disc, label);
      // the picture looked at: a ring around it, and the phone of each look with a line to it
      let glow = null;
      if (s.poster) {
        glow = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.24, 40), new THREE.MeshBasicMaterial({ color: YELLOW, transparent: true, opacity: 0.0, depthTest: false, side: THREE.DoubleSide }));
        glow.position.copy(s.poster);
        if (s.frame) glow.lookAt(s.poster.clone().add(s.frame.n)); else glow.lookAt(at.x, s.poster.y, at.z);
        glow.renderOrder = 8;
        overlay.add(glow);
        for (const ph of s.phones || []) {
          const sp = phoneSprite(); sp.position.copy(ph); overlay.add(sp);
          const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([ph, s.poster]), new THREE.LineDashedMaterial({ color: YELLOW, dashSize: 0.08, gapSize: 0.05, depthTest: false }));
          l.computeLineDistances(); l.renderOrder = 9; overlay.add(l);
        }
      }
      stopMarks.push({ glow, at, s });
    });
    dot = new THREE.Mesh(new THREE.SphereGeometry(0.12, 24, 16), new THREE.MeshBasicMaterial({ color: BLUE, depthTest: false }));
    dot.renderOrder = 12;
    dot.visible = false;
    overlay.add(dot);
    // show the room where the visit starts
    const start = route.stops[0] && (route.stops[0].at || route.pts[0]);
    if (start && panos.length) go(nearest(start));
    needs = true;
  }
  function lightStop(k) { stopMarks.forEach((m, i) => { if (m.glow) m.glow.material.opacity = i === k ? 0.95 : 0.0; }); needs = true; }

  /* ---------- playing the walk ---------- */
  const SPEED = 1.4;   // m/s on screen
  let playing = null, follow = true;
  function play(on) {
    if (!on || !route) { playing = null; if (dot) dot.visible = false; lightStop(-1); return false; }
    const cum = [0];
    for (let i = 1; i < route.pts.length; i++) cum.push(cum[i - 1] + route.pts[i].distanceTo(route.pts[i - 1]));
    playing = { d: 0, cum, stop: 0, wait: Math.min(3, 0.8 + (route.stops[0] ? route.stops[0].seconds : 0) / 10) };
    follow = true;
    dot.visible = true;
    lightStop(0);
    return true;
  }
  function stepPlay(dt) {
    const p = playing, pts = route.pts, cum = p.cum;
    if (p.wait > 0) { p.wait -= dt; }
    else {
      p.d += SPEED * dt;
      // reached the next stop?
      const nx = route.stops.findIndex((s, k) => k > p.stop && s.ptIndex != null && cum[s.ptIndex] <= p.d);
      if (nx > p.stop) { p.stop = nx; p.d = cum[route.stops[nx].ptIndex]; p.wait = Math.min(3, 0.8 + route.stops[nx].seconds / 10); lightStop(nx); }
      if (p.d >= cum[cum.length - 1]) {
        p.d = cum[cum.length - 1];
        if (p.wait <= 0) { playing = null; if (onPlayEnd) onPlayEnd(); }
      }
    }
    let i = 1;
    while (i < cum.length - 1 && cum[i] < p.d) i++;
    const a = pts[i - 1] || pts[0], b = pts[i] || pts[0], L = cum[i] - cum[i - 1] || 1, f = Math.max(0, Math.min(1, (p.d - cum[i - 1]) / L));
    const pos = a.clone().lerp(b, f);
    dot.position.set(pos.x, 0.12, pos.z);
    // the room photo where the visitor is, looking toward them
    if (panos.length) { const k = nearest(pos); if (k !== cur) go(k, true); }
    if (follow && cur >= 0) {
      const want = Math.atan2(-(pos.x - panos[cur].c.x), -(pos.z - panos[cur].c.z));
      let d = want - yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      yaw += d * Math.min(1, dt * 2.5);
    }
  }

  /* ---------- drawing ---------- */
  let last = 0;
  function frame(t) {
    if (!running) return;
    const dt = Math.min(0.1, (t - last) / 1000 || 0); last = t;
    if (playing) { stepPlay(dt); needs = true; }
    if (needs) {
      camera.rotation.set(pitch, yaw, 0);
      renderer.render(scene, camera);
      needs = false;
    }
    requestAnimationFrame(frame);
  }
  return {
    show() { if (!running) { running = true; resize(); requestAnimationFrame(frame); } },
    hide() { running = false; },
    setPanos, setRoute, go: (i) => go(i, true), play,
    get playing() { return !!playing; },
    get current() { return cur; },
    set onChange(fn) { onChange = fn; },
    set onPlayEnd(fn) { onPlayEnd = fn; },
    look(yawDeg, pitchDeg) { yaw = yawDeg * Math.PI / 180; pitch = pitchDeg * Math.PI / 180; needs = true; },   // for testing
    get canvas() { return renderer.domElement; },
    // for testing: where a room point is on the canvas (pixels), after drawing
    screenOf(p) { camera.rotation.set(pitch, yaw, 0); camera.updateMatrixWorld(); const v = new THREE.Vector3(...p).project(camera); renderer.render(scene, camera); return [(v.x + 1) / 2 * renderer.domElement.width, (1 - v.y) / 2 * renderer.domElement.height, v.z]; },
    setOverlay(on) { overlay.visible = markers.visible = on; needs = true; },
  };
}
