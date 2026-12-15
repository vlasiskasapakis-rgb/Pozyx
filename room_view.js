// "Room" view for the Pozyx live map: the real space as a 3D model (GLB, in meters) with the
// visitor as a 1.7 m figure, the trail, the anchors and the phone taps.
//
// Pozyx coordinates (mm): x, y along the floor, z up; origin = floor below anchor A1.
// Here (meters, y up): (x, z, -y). The room model is moved, turned and scaled by the alignment
// settings so that it lines up with that.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshBVH } from 'three-mesh-bvh';

const P = (x, y, z) => new THREE.Vector3(x / 1000, z / 1000, -y / 1000);   // Pozyx mm -> room meters
const FIGURE_HEIGHT = 1.7;
const GLOW = new THREE.Color(0x33ff66);   // looked-at images glow this colour
const GLOW_FADE_S = 0.25;
// Detail levels: drawing sharpness (pixel ratio) and the largest texture size
const QUALITY = {
  high: { pixelRatio: () => Math.min(window.devicePixelRatio || 1, 2), maxTexture: Infinity },
  balanced: { pixelRatio: () => Math.min(window.devicePixelRatio || 1, 1), maxTexture: 2048 },
  light: { pixelRatio: () => 0.75, maxTexture: 1024 },
};

// Names compared in capitals with every run of other characters as "_":
// "Miro A2.jpg" -> "MIRO_A2_JPG", "textures/miro-a2.png" -> "TEXTURES_MIRO_A2_PNG"
const norm = (n) => String(n || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
// An image's name, without a file extension: "MIRO A2.jpg" -> "MIRO_A2"
export const imageKey = (name) => norm(String(name || '').replace(/\.(jpe?g|png|webp|gif|bmp|ktx2|basis|tga|tiff?)$/i, ''));
// A model name belongs to an image when it contains the image's name as a whole part:
// "MIRO_A2" matches MIRO_A2.jpg, MIRO_A2.001, MIRO_A2_baseColor, Mat_MIRO_A2, textures/MIRO_A2.png,
// but not MIRO_A20.
const namesMatch = (n, k) => !!k && (n === k || n.startsWith(k + '_') || n.endsWith('_' + k) || n.includes('_' + k + '_'));

// getState() returns { anchors: Map id->{x,y,z}, tags: Map id->{pos,trail,color}, showTrail, tapMarks: [{x,y,z,label}], look: text }
export function createRoomView(container, getState, initialQuality = 'balanced') {
  let quality = QUALITY[initialQuality] ? initialQuality : 'balanced';
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(QUALITY[quality].pixelRatio());
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);
  const label = document.createElement('div');
  label.className = 'roomlabel';
  label.hidden = true;
  container.appendChild(label);
  // the plan from above, in a corner: the floor, the walls (doors are the gaps), the pictures, the route,
  // the visitors and where the view looks from; a click on it moves the view there
  const planCv = document.createElement('canvas');
  planCv.className = 'roomplan';
  planCv.hidden = true;
  planCv.title = 'The plan from above: click to move the view there';
  planCv.setAttribute('aria-label', 'Plan of the space from above');
  Object.assign(planCv.style, { position: 'absolute', top: '10px', right: '10px', width: '200px', height: '200px', borderRadius: '10px',
    background: 'rgba(28, 30, 34, 0.78)', boxShadow: '0 2px 10px rgba(0,0,0,0.25)', cursor: 'crosshair', zIndex: 2 });
  container.appendChild(planCv);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(getComputedStyle(document.body).getPropertyValue('--grid').trim() || '#ebe9e2');
  const hemi = new THREE.HemisphereLight(0xffffff, 0x8a8a80, 2.0);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(4, 10, 6);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 500);
  camera.position.set(6, 6, 8);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.target.set(2, 0, -2);
  // Draw only when something changed (view turned, visitor moved, a glow fading), not 60 times a second
  let needsRender = true, lastStateKey = '';
  controls.addEventListener('change', () => { needsRender = true; });

  // the room model, inside a group that carries the alignment
  const modelGroup = new THREE.Group();
  scene.add(modelGroup);
  let model = null, mappedMap = null;
  const floorGrid = new THREE.GridHelper(20, 20, 0xb4b2a9, 0xd3d1c7);   // shown while there is no model
  floorGrid.position.set(5, 0, -5);
  scene.add(floorGrid);
  const axes = new THREE.AxesHelper(1);   // Pozyx origin: red = x (towards A2), blue = -y
  scene.add(axes);

  // anchors, figures, trails, tap marks
  const dyn = new THREE.Group();
  scene.add(dyn);
  const anchorMat = new THREE.MeshStandardMaterial({ color: 0x1d9e75 });
  const tapMat = new THREE.MeshStandardMaterial({ color: 0xb4531a });
  const figures = new Map();   // tag id -> {group, trail, last}

  // Each tag is shown as the phone it is fixed to (at the measured position, turned like the
  // phone), as a person (a 1.7 m figure standing behind it), or both: see setShowAs()
  let showAs = 'phone';
  const PHONE_SCALE = 1.5;   // a little larger than a real phone, so it is easy to see
  const PERSON_BEHIND = 0.35;   // meters between the phone and the person's centre
  function makeFigure(color) {
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.6 });
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 1.06, 6, 16), mat);   // 1.42 m tall
    body.position.y = 0.71;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 14), mat);
    head.position.y = FIGURE_HEIGHT - 0.13;
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.14, 12), mat);   // shows the walking direction
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, FIGURE_HEIGHT - 0.14, 0.15);
    const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.3, 24), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.18 }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.01;
    shadow.userData.shadow = true;
    g.add(body, head, nose, shadow);
    // the phone: screen towards +z, back camera looking along -z, top along +y
    const phone = new THREE.Group();
    const caseMesh = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.155, 0.009), mat);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.067, 0.142), new THREE.MeshBasicMaterial({ color: 0x1a1a1a }));
    screen.position.z = 0.0046;
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.004, 16), new THREE.MeshBasicMaterial({ color: 0x111111 }));
    lens.rotation.x = Math.PI / 2;
    lens.position.set(-0.022, 0.06, -0.006);
    phone.add(caseMesh, screen, lens);
    phone.scale.setScalar(PHONE_SCALE);
    phone.rotation.order = 'YXZ';
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.14, 0.18, 32), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2;   // on the floor below the phone, to find it from above
    const stem = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ color, dashSize: 0.06, gapSize: 0.05 }));
    const trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.7 }));
    // where the phone's camera points: a see-through cone from the phone (or the head)
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.45, 2, 24, 1, true),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false }));
    cone.visible = false;
    scene.add(g, phone, ring, stem, trail, cone);
    return { group: g, phone, ring, stem, trail, cone, heading: 0, last: null };
  }

  let dynSig = null;
  const boxGeo = new THREE.BoxGeometry(0.12, 0.12, 0.12), tapGeo = new THREE.OctahedronGeometry(0.1);
  const poleMat = new THREE.LineDashedMaterial({ color: 0x1d9e75, dashSize: 0.08, gapSize: 0.06 });
  function rebuildMarkers(state, sig) {
    dynSig = sig;
    dyn.traverse(o => { if (o.isLine) o.geometry.dispose(); });
    dyn.clear();
    for (const a of state.anchors.values()) {
      const p = P(a.x, a.y, a.z);
      const box = new THREE.Mesh(boxGeo, anchorMat);
      box.position.copy(p);
      const pole = new THREE.Line(new THREE.BufferGeometry().setFromPoints([p, new THREE.Vector3(p.x, 0, p.z)]), poleMat);
      pole.computeLineDistances();
      dyn.add(box, pole);
    }
    for (const m of state.tapMarks || []) {
      const d = new THREE.Mesh(tapGeo, tapMat);
      d.position.copy(P(m.x, m.y, 0)).setY(0.1);
      dyn.add(d);
    }
  }

  function updateDynamic(state) {
    // anchors (a small box at their height with a line to the floor) and tap marks,
    // rebuilt only when they change
    const sig = [...state.anchors.values()].map(a => `${a.x},${a.y},${a.z}`).join(';') + '|' +
      (state.tapMarks || []).map(m => `${m.x},${m.y}`).join(';');
    if (sig !== dynSig) rebuildMarkers(state, sig);
    const showPhone = showAs !== 'person', showPerson = showAs !== 'phone';
    const seen = new Set();
    let labelText = '', labelPos = null;
    for (const [id, t] of state.tags) {
      if (!t.pos) continue;
      seen.add(id);
      let f = figures.get(id);
      if (!f) { f = makeFigure(t.color); figures.set(id, f); }
      const floor = P(t.pos.x, t.pos.y, 0);
      const phonePos = P(t.pos.x, t.pos.y, Number.isFinite(t.pos.z) && t.pos.z > 0 ? t.pos.z : 1200);   // the tag is on the phone
      const dir = !labelPos && state.dir ? state.dir : null;   // the phone carries the first tag
      if (dir) f.heading = Math.atan2(Math.cos(dir.angle), -Math.sin(dir.angle));   // faces where the phone points
      else if (f.last && f.last.distanceTo(floor) > 0.03) f.heading = Math.atan2(floor.x - f.last.x, floor.z - f.last.z);   // or where it walks
      f.last = floor.clone();
      const forward = new THREE.Vector3(Math.sin(f.heading), 0, Math.cos(f.heading));
      // the phone, turned like the real one (direction, tilt, roll)
      f.phone.visible = f.ring.visible = f.stem.visible = showPhone;
      f.phone.position.copy(phonePos);
      f.phone.rotation.set(dir ? dir.pitch : 0, f.heading + Math.PI, dir ? dir.roll || 0 : 0);   // + PI: the camera looks along -z
      f.ring.position.copy(floor).setY(0.012);
      f.stem.geometry.dispose();
      f.stem.geometry = new THREE.BufferGeometry().setFromPoints([phonePos, floor]);
      f.stem.computeLineDistances();
      // the person stands behind the phone
      f.group.visible = showPerson;
      f.group.position.copy(floor).addScaledVector(forward, showPhone ? -PERSON_BEHIND : 0);
      f.group.rotation.y = f.heading;
      for (const m of f.group.children) if (m.material && !m.userData.shadow) { m.material.transparent = showPhone; m.material.opacity = showPhone ? 0.35 : 1; }   // faint behind the phone
      f.cone.visible = !!dir;
      if (dir) {
        const d = new THREE.Vector3(Math.cos(dir.pitch) * Math.cos(dir.angle), Math.sin(dir.pitch), -Math.cos(dir.pitch) * Math.sin(dir.angle));
        const from = showPhone ? phonePos : floor.clone().setY(FIGURE_HEIGHT - 0.15);
        f.cone.position.copy(from).addScaledVector(d, 1);   // the cone is 2 m long, its tip at the camera
        f.cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().negate());
      }
      const pts = state.showTrail ? t.trail.map(q => P(q.x, q.y, 0).setY(0.03)) : [];
      f.trail.geometry.dispose();
      f.trail.geometry = new THREE.BufferGeometry().setFromPoints(pts);
      if (!labelPos) {
        labelPos = showPhone ? phonePos.clone().add(new THREE.Vector3(0, 0.3, 0)) : floor.clone().setY(FIGURE_HEIGHT + 0.25);
        labelText = id + (state.look ? ' · ' + state.look : '');
      }
    }
    for (const [id, f] of figures) if (!seen.has(id)) { f.group.visible = f.phone.visible = f.ring.visible = f.stem.visible = f.cone.visible = false; f.trail.geometry = new THREE.BufferGeometry(); }
    // label above the first figure's head
    if (labelPos) {
      const v = labelPos.project(camera);
      label.hidden = v.z > 1;
      label.style.left = ((v.x + 1) / 2 * container.clientWidth) + 'px';
      label.style.top = ((1 - v.y) / 2 * container.clientHeight) + 'px';
      label.textContent = labelText;
    } else label.hidden = true;
  }

  function resize() {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    needsRender = true;
  }
  const resizeObs = new ResizeObserver(resize);
  resizeObs.observe(container);

  let running = false, lastFrame = performance.now();
  function frame() {
    if (!running) return;
    const now = performance.now(), dt = (now - lastFrame) / 1000;
    lastFrame = now;
    controls.update();
    const state = getState();
    let key = `${state.look}|${state.showTrail}|${dynSig}|${state.dir ? state.dir.angle.toFixed(3) + ',' + state.dir.pitch.toFixed(3) : ''}`;
    for (const [id, t] of state.tags) if (t.pos) key += `|${id}:${t.pos.x},${t.pos.y},${t.trail.length}`;
    if (key !== lastStateKey) { lastStateKey = key; needsRender = true; }
    if (routePlay) { stepRoutePlay(dt); needsRender = true; }
    if (needsRender) { updateDynamic(state); placePlanLabels(); placeRouteLabels(); }
    if (model && updateGlow(routePlay ? routePlay.look : state.lookImage, dt)) needsRender = true;
    if (needsRender) {
      placeRoomLights();
      renderer.render(scene, camera);
      if (miniOn) drawMiniPlan();
      needsRender = false;
    }
    requestAnimationFrame(frame);
  }

  // Frames the model (or the anchors when there is no model)
  function resetView() {
    const box = new THREE.Box3();
    if (model) box.setFromObject(modelGroup);
    for (const a of getState().anchors.values()) box.expandByPoint(P(a.x, a.y, a.z));
    if (box.isEmpty()) box.set(new THREE.Vector3(0, 0, -5), new THREE.Vector3(5, 2.5, 0));
    const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3()).length();
    controls.target.copy(c);
    needsRender = true;
    camera.position.copy(c).add(new THREE.Vector3(size * 0.45, size * 0.55, size * 0.6));
    camera.near = Math.max(0.02, size / 500);
    camera.far = size * 20;
    camera.updateProjectionMatrix();
  }

  const loader = new GLTFLoader();
  const draco = new DRACOLoader();
  draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/libs/draco/gltf/');
  loader.setDRACOLoader(draco);
  loader.setMeshoptDecoder(MeshoptDecoder);

  // align = {ox, oy, oz, rot (degrees around the vertical), scale}
  function setAlign(a) {
    needsRender = true;
    modelGroup.position.set(+a.ox || 0, +a.oy || 0, +a.oz || 0);
    modelGroup.rotation.set(0, (+a.rot || 0) * Math.PI / 180, 0);
    modelGroup.scale.setScalar(Math.abs(+a.scale) || 1);
    mirrorGroup.scale.x = +a.scale < 0 ? -1 : 1;   // a negative scale means mirrored
  }

  // The model sits in "upright" (turns a Z-up model to Y-up), inside "mirrorGroup" (flips the model's
  // own x when mirrored), inside modelGroup (the alignment)
  const mirrorGroup = new THREE.Group(), upright = new THREE.Group();
  modelGroup.add(mirrorGroup);
  mirrorGroup.add(upright);
  // things drawn with the model but not part of it (the walls of a mapped space): not looked at by the routes
  const decor = new THREE.Group();
  upright.add(decor);
  function setUpright(zUp) { upright.rotation.set(zUp ? -Math.PI / 2 : 0, 0, 0); needsRender = true; }

  // GLB: one file. FBX: opts.files maps texture file names (lower case) to their addresses, because
  // an FBX refers to its textures by the path they had on the computer that made it.
  // Returns {zUp} for FBX: whether the model was found (or set) to be Z-up.
  // Large model files are stored gzip-compressed (name ending .gz) and/or in pieces (parts):
  // download the pieces, join them and unpack
  // The file server answers 429 (too many requests) or 5xx when busy: wait and try again
  async function fetchPatiently(u, onWait) {
    for (let k = 0; ; k++) {
      const res = await fetch(u);
      if (res.ok || !(res.status === 429 || res.status >= 500) || k >= 5) return res;
      const after = +res.headers.get('retry-after');
      const wait = Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : 2000 * 2 ** k;
      if (onWait) onWait(wait);
      await new Promise(r => setTimeout(r, wait));
    }
  }
  // A model's file never changes (a new upload gets a new name), so the browser keeps it: the 3D view,
  // the walks and the AR editor open it again from this computer instead of downloading it each time.
  // Only the last few models are kept.
  const MODEL_CACHE = 'pozyx-models-v1', MODEL_CACHE_KEEP = 4;
  async function cachedFetch(u, onWait) {
    let cache = null;
    try { cache = await caches.open(MODEL_CACHE); const hit = await cache.match(u); if (hit) return hit; } catch (e) { cache = null; }
    const res = await fetchPatiently(u, onWait);
    if (res.ok && cache) {
      cache.put(u, res.clone()).then(async () => {
        const keys = await cache.keys();
        for (const k of keys.slice(0, Math.max(0, keys.length - MODEL_CACHE_KEEP))) await cache.delete(k);
      }).catch(e => console.warn('model cache', e));
    }
    return res;
  }
  async function fetchModelData(url, parts, onProgress, onWait) {
    const urls = parts && parts.length ? parts : [url];
    const blobs = [];
    for (let i = 0; i < urls.length; i++) {
      const res = await cachedFetch(urls[i], onWait);
      if (!res.ok) throw new Error(`could not download the model (${res.status}${res.status === 429 ? ': the file server says too many requests; check Usage in Supabase, then try again in a few minutes' : res.status === 404 || res.status === 400 ? ': the file is missing' : ''})`);
      const total = +res.headers.get('content-length') || 0;
      const reader = res.body.getReader(), chunks = [];
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.length;
        if (onProgress && total) onProgress({ loaded: i + loaded / total, total: urls.length });
      }
      blobs.push(new Blob(chunks));
    }
    let stream = new Blob(blobs).stream();
    if (url.endsWith('.gz')) stream = stream.pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer();
  }

  async function loadModel(url, onProgress, opts = {}) {
    const progress = (e) => { if (onProgress && e.total) onProgress(e.loaded / e.total); };
    const packed = url.endsWith('.gz') || !!(opts.parts && opts.parts.length);   // compressed or in pieces
    let root, result = {};
    if (opts.type === 'fbx') {
      const manager = new THREE.LoadingManager();
      manager.addHandler(/\.tga$/i, new TGALoader(manager));
      manager.setURLModifier((u) => {
        if (u === url || u.startsWith('blob:') || u.startsWith('data:')) return u;
        const base = decodeURIComponent(u.split(/[\\/]/).pop().split('?')[0]).toLowerCase();
        return (opts.files && opts.files[base]) || u;
      });
      const texturesDone = new Promise((res) => { manager.onLoad = res; });
      const fbxLoader = new FBXLoader(manager);
      root = packed ? fbxLoader.parse(await fetchModelData(url, opts.parts, progress, opts.onWait), '') : await fbxLoader.loadAsync(url, progress);
      // some exporters leave out surface normals, which makes everything black: work them out
      root.traverse((o) => { if (o.isMesh && !o.geometry.attributes.normal) o.geometry.computeVertexNormals(); });
      // FBX units: UnitScaleFactor = centimeters per unit (1 = cm, 100 = m); assume cm when missing
      root.scale.multiplyScalar((root.userData.unitScaleFactor || 1) / 100);
      let zUp = opts.zUp;
      if (zUp === null || zUp === undefined) {   // a room is wider than it is tall: if "up" is not the smallest side, it is Z-up
        const size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
        zUp = size.y > Math.min(size.x, size.z);
      }
      result.zUp = zUp;
      setUpright(zUp);
      texturesDone.then(() => {
        if (model !== root) return;
        indexGlow();
        limitTextures();
        needsRender = true;
        if (opts.onTextures) opts.onTextures();
      });
    } else {
      const binary = packed || /\.glb(\?|$)/i.test(url);   // one file: downloaded once, then from this computer
      root = (binary ? await loader.parseAsync(await fetchModelData(url, opts.parts, progress, opts.onWait), '') : await loader.loadAsync(url, progress)).scene;
      setUpright(false);
    }
    planMeshes = [];
    clearRooms();
    clearRoute();
    navGrid = null;
    exhibitFrames = framesIn(root);
    // a model made by mapping the images (app/map.html) keeps its pictures, room corners and doorways:
    // read them before the parts are merged, so its walls can be drawn without the map file
    mappedMap = null;
    let mapped = false;
    root.traverse((o) => { if (o.userData && o.userData.frame && o.userData.frame.mid) mapped = true; });
    if (mapped) try { const { mapFromModel } = await import('./app/mapped_room.js?v=2026-12-24a'); mappedMap = mapFromModel(root); } catch (e) { mappedMap = null; }
    const merged = mergeByMaterial(root);   // fewer, bigger parts draw much faster
    stats = { parts: merged.before, drawn: merged.group.children.length };
    root = merged.group;
    if (model) { upright.remove(model); freeObject(model); }
    model = root;
    upright.add(model);
    floorGrid.visible = false;
    indexGlow();
    limitTextures();
    resetView();
    return result;
  }

  // Exhibits whose way of facing is known (models from app/map.html: objects with userData.exhibit):
  // the middle, the direction the image faces (n) and its top (u), in the model's own space. With them a
  // look's distance and angles put the phone in the right place for any exhibit, also one lying on a
  // table or tilted, not only an upright painting.
  let exhibitFrames = new Map();
  function framesIn(root) {
    const out = new Map();
    root.updateMatrixWorld(true);
    root.traverse((o) => {
      if (!o.userData || !o.userData.exhibit || !o.name) return;
      const e = o.matrixWorld.elements;
      out.set(imageKey(o.name), {
        c: new THREE.Vector3(e[12], e[13], e[14]),
        u: new THREE.Vector3(e[4], e[5], e[6]).normalize(),
        n: new THREE.Vector3(e[8], e[9], e[10]).normalize(),
      });
    });
    return out;
  }
  // the frame in the room's coordinates (after the model's alignment), or null
  function exhibitFrame(name) {
    const f = exhibitFrames.get(imageKey(name));
    if (!f || !model) return null;
    model.updateMatrixWorld(true);
    const m = model.matrixWorld, nm = new THREE.Matrix3().getNormalMatrix(m);
    const c = f.c.clone().applyMatrix4(m), n = f.n.clone().applyMatrix3(nm).normalize(), u = f.u.clone().applyMatrix3(nm).normalize();
    return { c, n, u, r: u.clone().cross(n).normalize() };   // r: the image's right-hand side
  }
  // where the phone was, from a look's distance and angles: h left − / right +, v below − / above +
  function phoneFrom(f, dist, hDeg, vDeg) {
    const h = hDeg * Math.PI / 180, v = (vDeg || 0) * Math.PI / 180;
    const dir = f.n.clone().multiplyScalar(Math.cos(h) * Math.cos(v)).addScaledVector(f.r, Math.sin(h) * Math.cos(v)).addScaledVector(f.u, Math.sin(v));
    return f.c.clone().addScaledVector(dir.normalize(), dist);
  }

  // Objects that share a material are joined into one (in the model's own position), so the
  // browser handles tens of parts instead of thousands. The objects' names are kept on the
  // material, for the glow. Animated, mirrored and multi-material objects stay as they are.
  let stats = null;
  function mergeByMaterial(root) {
    root.updateMatrixWorld(true);
    const groups = new Map(), keep = [];
    let before = 0;
    root.traverse((o) => {
      if (!o.isMesh) return;
      before++;
      const m = o.material;
      for (const mm of [].concat(m)) if (mm && o.name) (mm.userData.objectNames ||= new Set()).add(o.name);
      if (o.isSkinnedMesh || o.isInstancedMesh || Array.isArray(m) || o.morphTargetInfluences || o.matrixWorld.determinant() < 0) { keep.push(o); return; }
      const g = o.geometry;
      const key = m.uuid + '|' + Object.keys(g.attributes).sort().join(',') + (g.index ? '|i' : '|n');
      if (!groups.has(key)) groups.set(key, { material: m, geos: [] });
      groups.get(key).geos.push(g.clone().applyMatrix4(o.matrixWorld));
    });
    const out = new THREE.Group();
    for (const { material, geos } of groups.values()) {
      const one = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      if (one) { out.add(new THREE.Mesh(one, material)); if (geos.length > 1) geos.forEach(g => g.dispose()); }
      else geos.forEach(g => out.add(new THREE.Mesh(g, material)));   // could not be joined
    }
    for (const o of keep) out.attach(o);
    root.traverse((o) => { if (o.isMesh && !keep.includes(o)) o.geometry.dispose(); });
    return { group: out, before };
  }

  // Textures bigger than the detail level allows are drawn smaller (the original is kept, to go back)
  function limitTextures() {
    if (!model) return;
    const max = QUALITY[quality].maxTexture;
    const done = new Set();
    model.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) for (const k of MAPS) {
        const t = m && m[k];
        if (!t || done.has(t)) continue;
        done.add(t);
        const img = t.userData.original || t.image;
        if (!img || !img.width) continue;
        if (!t.userData.file) {   // remember the file name: the smaller copy has none
          const src = img.currentSrc || img.src;
          if (src && !/^(blob|data):/.test(src)) t.userData.file = decodeURIComponent(src.split('?')[0].split('/').pop());
        }
        const big = Math.max(img.width, img.height);
        if (big <= max) {
          if (t.userData.original) { t.image = t.userData.original; delete t.userData.original; t.needsUpdate = true; }
          continue;
        }
        const k2 = max / big, c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * k2));
        c.height = Math.max(1, Math.round(img.height * k2));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        t.userData.original = img;
        t.image = c;
        t.needsUpdate = true;
      }
    });
    needsRender = true;
  }
  function setQuality(q) {
    if (!QUALITY[q]) return;
    quality = q;
    renderer.setPixelRatio(QUALITY[q].pixelRatio());
    resize();
    limitTextures();
  }

  // Parts of the model that light up when the visitor looks at an image: materials whose
  // texture names, material name or object name contain the image's name (see namesMatch)
  let glowEntries = [];          // every material, once: {mat, names, color, emissive, w}
  const glowCache = new Map();   // image key -> entries that belong to it
  const MAPS = ['map', 'emissiveMap', 'aoMap', 'lightMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'alphaMap'];
  function indexGlow() {
    glowEntries = [];
    glowCache.clear();
    const seen = new Map();   // a material shared by several objects is handled once
    model.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) {
        if (!m) continue;
        let e = seen.get(m);
        if (!e) {
          e = { mat: m, names: new Set(), textures: new Set(), color: m.color ? m.color.clone() : null, emissive: m.emissive ? m.emissive.clone() : null, w: 0 };
          seen.set(m, e);
          glowEntries.push(e);
          if (m.name) e.names.add(norm(m.name));
          for (const n of m.userData.objectNames || []) e.names.add(norm(n));
          for (const k of MAPS) {
            if (!m[k]) continue;
            const src = m[k].image && (m[k].image.currentSrc || m[k].image.src);
            const file = m[k].userData.file || (src && !/^(blob|data):/.test(src) ? decodeURIComponent(src.split('?')[0].split('/').pop()) : '');
            for (const n of [m[k].name, file]) if (n) { e.names.add(norm(n)); e.textures.add(n); }
          }
        }
        if (o.name) e.names.add(norm(o.name));
      }
    });
  }
  function entriesFor(imageName) {
    const k = imageKey(imageName);
    if (!glowCache.has(k)) glowCache.set(k, glowEntries.filter(e => [...e.names].some(n => namesMatch(n, k))));
    return glowCache.get(k);
  }
  function updateGlow(lookImage, dt) {
    const on = new Set(lookImage ? entriesFor(lookImage) : []);
    const step = Math.min(1, dt / GLOW_FADE_S);
    let changed = false;
    for (const e of glowEntries) {
      const goal = on.has(e) ? 1 : 0;
      if (e.w === goal) continue;
      changed = true;
      e.w = goal > e.w ? Math.min(1, e.w + step) : Math.max(0, e.w - step);
      if (e.color) e.mat.color.copy(e.color).lerp(GLOW, e.w * 0.55);
      if (e.emissive) e.mat.emissive.copy(e.emissive).add(GLOW.clone().multiplyScalar(e.w * 0.45));
    }
    return changed;
  }
  // which of these image names have something to light up in the model
  function glowMatches(names) {
    return names.map(n => ({ name: n, found: entriesFor(n).length > 0 }));
  }
  // texture and material names in the model, to compare with the image names
  function modelNames() {
    const textures = new Set(), materials = new Set();
    let unnamedTextures = 0;
    for (const e of glowEntries) {
      if (e.mat.name) materials.add(e.mat.name);
      for (const t of e.textures) textures.add(t);
      for (const k of MAPS) {
        const t = e.mat[k];
        const src = t && t.image && (t.image.currentSrc || t.image.src);
        if (t && !t.name && !t.userData.file && !(src && !/^(blob|data):/.test(src))) unnamedTextures++;
      }
    }
    return { textures: [...textures].sort(), materials: [...materials].sort(), unnamedTextures };
  }
  // free the model's memory (geometry, picking trees, textures): a big model left behind holds hundreds of MB
  function freeObject(root) {
    const texs = new Set();
    root.traverse((o) => {
      if (o.geometry) { if (o.geometry.boundsTree) o.geometry.boundsTree = null; o.geometry.dispose(); }
      for (const m of [].concat(o.material || [])) {
        for (const k in m) { const v = m[k]; if (v && v.isTexture) texs.add(v); }
        m.dispose();
      }
    });
    for (const t of texs) t.dispose();
  }
  function removeModel() {
    if (model) { upright.remove(model); freeObject(model); }
    model = null;
    glowEntries.length = 0; glowCache.clear();
    decor.clear();
    floorGrid.visible = true;
    needsRender = true;
  }

  /* ---------- anchor planning (before installing) ---------- */
  // Proposed anchors in room coordinates (meters: x, z along the floor, h = height above the
  // model's floor) and a floor map of how many of them a phone held at PLAN_PHONE_H can see with no
  // wall, partition or display case in between: green 4+, yellow 3, red 2 or fewer.
  const PLAN_PHONE_H = 1.3, PLAN_CELL = 0.4;
  const planGroup = new THREE.Group();
  planGroup.visible = false;
  scene.add(planGroup);
  let plan = [], planFloorY = 0, planLabels = [], coverageRun = 0, onCoverage = null;
  const planMat = new THREE.MeshStandardMaterial({ color: 0xe8812a, emissive: 0x7a3a00 });
  const planPoleMat = new THREE.LineDashedMaterial({ color: 0xe8812a, dashSize: 0.08, gapSize: 0.06 });
  const planGeo = new THREE.OctahedronGeometry(0.13);

  function modelBox() { return new THREE.Box3().setFromObject(modelGroup); }
  let planCentre = null;   // a floor point inside the room being planned (the model's middle unless picked)
  // The room's inside: from its centre at 1.5 m, the nearest wall to the left, right, front and back
  function roomInterior() {
    if (!planMeshes.length) prepareRays();
    const b = modelBox(), c = planCentre ? planCentre.clone() : b.getCenter(new THREE.Vector3());
    planFloorY = b.min.y;
    const y = planFloorY + 1.5;
    const side = (ox, oz, dx, dz, fallback) => {
      const d = firstHit(new THREE.Vector3(ox, y, oz), new THREE.Vector3(dx, 0, dz), 100);
      return d === null ? fallback : d;
    };
    // First guess from the centre, then 7 parallel rays across that width: a partition or a display
    // case only stops some of them, so the second farthest wall counts (one ray out of a door is ignored)
    let r = {
      x0: c.x - side(c.x, c.z, -1, 0, c.x - b.min.x), x1: c.x + side(c.x, c.z, 1, 0, b.max.x - c.x),
      z0: c.z - side(c.x, c.z, 0, -1, c.z - b.min.z), z1: c.z + side(c.x, c.z, 0, 1, b.max.z - c.z),
    };
    const across = (a0, a1) => [...Array(7)].map((_, k) => a0 + (a1 - a0) * (k + 0.5) / 7);
    const far = list => { list.sort((p, q) => q - p); return list[Math.min(1, list.length - 1)]; };
    const zs = across(r.z0, r.z1), xs = across(r.x0, r.x1);
    return {
      x0: c.x - Math.min(c.x - b.min.x, far(zs.map(z => side(c.x, z, -1, 0, 0)))),
      x1: c.x + Math.min(b.max.x - c.x, far(zs.map(z => side(c.x, z, 1, 0, 0)))),
      z0: c.z - Math.min(c.z - b.min.z, far(xs.map(x => side(x, c.z, 0, -1, 0)))),
      z1: c.z + Math.min(b.max.z - c.z, far(xs.map(x => side(x, c.z, 0, 1, 0)))),
    };
  }
  // Four corners alternating high and low, and a high anchor on a stand in the middle
  function suggestPlan() {
    const room = rooms.find(r => r.id === roomId);
    if (room) return suggestForRoom(room);
    const r = roomInterior(), i = 0.3;
    const x0 = r.x0 + i, x1 = r.x1 - i, z0 = r.z0 + i, z1 = r.z1 - i;
    return [{ x: x0, z: z1, h: 2.7 }, { x: x1, z: z1, h: 1.0 }, { x: x1, z: z0, h: 2.7 }, { x: x0, z: z0, h: 1.0 }, { x: (x0 + x1) / 2, z: (z0 + z1) / 2, h: 2.7 }];
  }
  // Click on the floor of the room to plan (when the model has several rooms)
  function pickPlanCentre(done) {
    pick((local, hit) => {
      planCentre = hit.world.clone();
      const r = roomAt(planCentre);
      if (r) selectRoom(r.id);
      if (done) done(r ? r.id : null);
    });
  }

  /* ---------- reading the rooms of the model ----------
     A grid over the model at ROOM_PROBE_H (above door height, below the ceiling): two neighbouring
     spots are in the same room when nothing is between them at that height. Partitions and display
     cases are lower, so they do not split a room; walls and the wall above a door do. Areas where
     looking sideways finds nothing (outside the building) and tiny areas (inside walls) are dropped. */
  const ROOM_PROBE_H = 2.2, ROOM_MIN_AREA = 3;
  const ROOM_COLORS = [0x4c8bf5, 0xa66cf0, 0x22b8c9, 0xe06aa4, 0x8fae3a, 0xd99a2b, 0x6f7bd9, 0x3fae8a];
  let rooms = [], roomId = null, roomGrid = null, roomLabels = [], roomsMesh = null, onRoomClick = null;
  const roomsGroup = new THREE.Group();
  planGroup.add(roomsGroup);
  function clearRooms() {
    rooms = []; roomId = null; roomGrid = null;
    roomsGroup.clear();
    roomLabels.forEach(l => l.remove());
    roomLabels = [];
  }
  async function findRooms(progress) {
    clearRooms();
    if (!model) return [];
    prepareRays();
    const b = modelBox();
    planFloorY = b.min.y;
    const W = b.max.x - b.min.x, D = b.max.z - b.min.z;
    const cell = Math.max(0.3, Math.sqrt(W * D / 30000));   // at most ~30 000 spots
    const nx = Math.max(1, Math.ceil(W / cell)), nz = Math.max(1, Math.ceil(D / cell)), n = nx * nz;
    const y = planFloorY + Math.min(ROOM_PROBE_H, (b.max.y - planFloorY) * 0.8);
    const cx = i => b.min.x + (i + 0.5) * cell, cz = j => b.min.z + (j + 0.5) * cell;
    const floorAt = new Float32Array(n).fill(NaN), openX = new Uint8Array(n), openZ = new Uint8Array(n);
    const o = new THREE.Vector3(), down = new THREE.Vector3(0, -1, 0), px = new THREE.Vector3(1, 0, 0), pz = new THREE.Vector3(0, 0, 1);
    let t0 = performance.now();
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < nz; j++) {
        const k = i * nz + j;
        o.set(cx(i), y, cz(j));
        const d = firstHit(o, down, y - planFloorY + 0.3);
        if (d === null) continue;
        floorAt[k] = y - d;
        if (i + 1 < nx) openX[k] = firstHit(o, px, cell) === null ? 1 : 0;
        if (j + 1 < nz) openZ[k] = firstHit(o, pz, cell) === null ? 1 : 0;
      }
      if (performance.now() - t0 > 25) {
        if (progress) progress(Math.round(i / nx * 90));
        await new Promise(r => setTimeout(r));
        t0 = performance.now();
      }
    }
    // join open neighbours into areas
    const lab = new Int32Array(n).fill(-1), areas = [];
    for (let k0 = 0; k0 < n; k0++) {
      if (lab[k0] >= 0 || Number.isNaN(floorAt[k0])) continue;
      const id = areas.length, list = [k0];
      lab[k0] = id;
      for (let q = 0; q < list.length; q++) {
        const k = list[q], i = Math.floor(k / nz), j = k % nz;
        const nb = [];
        if (i + 1 < nx && openX[k]) nb.push(k + nz);
        if (i > 0 && openX[k - nz]) nb.push(k - nz);
        if (j + 1 < nz && openZ[k]) nb.push(k + 1);
        if (j > 0 && openZ[k - 1]) nb.push(k - 1);
        for (const m of nb) if (lab[m] < 0 && !Number.isNaN(floorAt[m])) { lab[m] = id; list.push(m); }
      }
      areas.push(list);
    }
    // keep real rooms
    const dirs = [px, pz, new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, -1)];
    const found = [];
    areas.forEach((list, id) => {
      if (list.length * cell * cell < ROOM_MIN_AREA) return;
      const step = Math.max(1, Math.floor(list.length / 30));
      let tried = 0, open = 0;
      for (let q = 0; q < list.length; q += step) {
        const k = list[q];
        o.set(cx(Math.floor(k / nz)), y, cz(k % nz));
        tried++;
        if (dirs.some(d => firstHit(o, d, 1000) === null)) open++;
      }
      if (open / tried > 0.25) return;   // open to the outside: not a room
      const cells = list.map(k => {
        const fy = floorAt[k];
        return { x: cx(Math.floor(k / nz)), z: cz(k % nz), fy, walk: fy - planFloorY < 0.4 };
      });
      if (cells.filter(c => c.walk).length < cells.length * 0.3) return;
      found.push({ area: id, cells });
    });
    found.sort((p, q) => q.cells.length - p.cells.length);
    rooms = found.map((r, idx) => describeRoom(r.cells, idx, cell));
    const areaToRoom = new Map(found.map((r, idx) => [r.area, idx]));
    roomGrid = { b, cell, nx, nz, lab, areaToRoom };
    renderRooms();
    if (progress) progress(100);
    return rooms.map(r => ({ id: r.id, name: r.name, area: r.area, w: r.w, d: r.d, centre: r.centre }));
  }
  // Size and main directions of a room: the turn (0-89°) whose bounding rectangle is smallest, so a
  // rotated room still gets its real corners and an L-shaped one stays square to its walls
  function describeRoom(cells, idx, cell) {
    let mx = 0, mz = 0;
    for (const c of cells) { mx += c.x; mz += c.z; }
    mx /= cells.length; mz /= cells.length;
    let bestArea = Infinity, u, v, u0, u1, v0, v1;
    for (let deg = 0; deg < 90; deg += 3) {
      const a = deg * Math.PI / 180, cu = [Math.cos(a), Math.sin(a)], cv = [-cu[1], cu[0]];
      let a0 = Infinity, a1 = -Infinity, e0 = Infinity, e1 = -Infinity;
      for (const c of cells) {
        const p = c.x * cu[0] + c.z * cu[1], q = c.x * cv[0] + c.z * cv[1];
        if (p < a0) a0 = p; if (p > a1) a1 = p; if (q < e0) e0 = q; if (q > e1) e1 = q;
      }
      if ((a1 - a0) * (e1 - e0) < bestArea - 1e-6) { bestArea = (a1 - a0) * (e1 - e0); u = cu; v = cv; u0 = a0; u1 = a1; v0 = e0; v1 = e1; }
    }
    // the middle: the walkable spot nearest the average (an L-shaped room's average can be outside it)
    let centre = null, best = Infinity;
    for (const c of cells) {
      const d = (c.x - mx) ** 2 + (c.z - mz) ** 2 + (c.walk ? 0 : 4);
      if (d < best) { best = d; centre = c; }
    }
    return {
      id: idx + 1, name: `Room ${idx + 1}`, cells, cell, u, v,
      area: cells.length * cell * cell, w: u1 - u0 + cell, d: v1 - v0 + cell,
      centre: { x: centre.x, z: centre.z }, color: ROOM_COLORS[idx % ROOM_COLORS.length],
    };
  }
  function roomAt(p) {
    if (!roomGrid) return null;
    const { b, cell, nx, nz, lab, areaToRoom } = roomGrid;
    const i0 = Math.floor((p.x - b.min.x) / cell), j0 = Math.floor((p.z - b.min.z) / cell);
    // the clicked spot, or the nearest spot of a room around it (a click on a wall or a case)
    for (let r = 0; r <= 3; r++) {
      for (let i = i0 - r; i <= i0 + r; i++) for (let j = j0 - r; j <= j0 + r; j++) {
        if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
        const idx = areaToRoom.get(lab[i * nz + j]);
        if (idx !== undefined) return rooms[idx];
      }
    }
    return null;
  }
  function selectRoom(id) {
    const r = rooms.find(x => x.id === id);
    roomId = r ? r.id : null;
    if (r) planCentre = new THREE.Vector3(r.centre.x, planFloorY, r.centre.z);
    renderRooms();
    return !!r;
  }
  // Corners of the room along its own directions, alternating high and low, plus the middle
  function suggestForRoom(r) {
    const corner = (su, sv) => {
      let best = null, bv = -Infinity;
      for (const c of r.cells) {
        const val = su * (c.x * r.u[0] + c.z * r.u[1]) + sv * (c.x * r.v[0] + c.z * r.v[1]);
        if (val > bv) { bv = val; best = c; }
      }
      return best;
    };
    const cs = [corner(-1, 1), corner(1, 1), corner(1, -1), corner(-1, -1)];
    return [...cs.map((c, i) => ({ x: c.x, z: c.z, h: i % 2 ? 1.0 : 2.7 })), { x: r.centre.x, z: r.centre.z, h: 2.7 }];
  }
  // Every room's floor tinted in its own colour with a clickable name; the chosen one shows coverage
  function renderRooms() {
    roomsGroup.clear();
    roomLabels.forEach(l => l.remove());
    roomLabels = [];
    const others = rooms.filter(r => r.id !== roomId);
    const total = others.reduce((n, r) => n + r.cells.length, 0);
    if (total) {
      const cell = rooms[0].cell;
      const quad = new THREE.PlaneGeometry(cell * 0.92, cell * 0.92).rotateX(-Math.PI / 2);
      roomsMesh = new THREE.InstancedMesh(quad, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.3, depthWrite: false }), total);
      const mtx = new THREE.Matrix4(), col = new THREE.Color();
      let k = 0;
      for (const r of others) for (const c of r.cells) {
        mtx.makeTranslation(c.x, c.fy + 0.02, c.z);
        roomsMesh.setMatrixAt(k, mtx);
        roomsMesh.setColorAt(k++, col.set(r.color));
      }
      roomsGroup.add(roomsMesh);
    }
    for (const r of rooms) {
      const l = document.createElement('div');
      l.className = 'roomlabel roomtag' + (r.id === roomId ? ' chosen' : '');
      l.textContent = r.id === roomId ? `${r.name} (planning)` : r.name;
      l.style.borderColor = '#' + new THREE.Color(r.color).getHexString();
      l.title = `${r.area.toFixed(0)} m², about ${r.w.toFixed(1)} × ${r.d.toFixed(1)} m. Click to plan this room.`;
      l.hidden = !planGroup.visible;
      l.onclick = () => { if (onRoomClick) onRoomClick(r.id); };
      container.appendChild(l);
      roomLabels.push(l);
    }
    needsRender = true;
  }
  function setPlan(list) {
    plan = list.map(a => ({ x: +a.x, z: +a.z, h: +a.h }));
    renderPlan();
    computeCoverage();
  }
  function showPlan(on) {
    planGroup.visible = !!on;
    for (const l of planLabels) l.hidden = !on;
    for (const l of roomLabels) l.hidden = !on;
    needsRender = true;
    if (on) computeCoverage();
  }
  function renderPlan() {
    planGroup.clear();
    planGroup.add(roomsGroup);
    if (coverageMesh) planGroup.add(coverageMesh);
    planLabels.forEach(l => l.remove());
    planLabels = [];
    if (!model) return;
    planFloorY = modelBox().min.y;
    plan.forEach((a, i) => {
      const top = new THREE.Vector3(a.x, planFloorY + a.h, a.z);
      const m = new THREE.Mesh(planGeo, planMat);
      m.position.copy(top);
      const pole = new THREE.Line(new THREE.BufferGeometry().setFromPoints([top, new THREE.Vector3(a.x, planFloorY, a.z)]), planPoleMat);
      pole.computeLineDistances();
      planGroup.add(m, pole);
      const l = document.createElement('div');
      l.className = 'roomlabel planlabel';
      l.textContent = `A${i + 1} · ${a.h.toFixed(1)} m`;
      l.hidden = !planGroup.visible;
      container.appendChild(l);
      planLabels.push(l);
    });
    needsRender = true;
  }
  function placePlanLabels() {
    if (!planGroup.visible) return;
    rooms.forEach((r, i) => {
      const l = roomLabels[i];
      if (!l) return;
      const v = new THREE.Vector3(r.centre.x, planFloorY + 0.4, r.centre.z).project(camera);
      l.hidden = v.z > 1;
      l.style.left = ((v.x + 1) / 2 * container.clientWidth) + 'px';
      l.style.top = ((1 - v.y) / 2 * container.clientHeight) + 'px';
    });
    plan.forEach((a, i) => {
      const v = new THREE.Vector3(a.x, planFloorY + a.h + 0.25, a.z).project(camera), l = planLabels[i];
      if (!l) return;
      l.hidden = v.z > 1;
      l.style.left = ((v.x + 1) / 2 * container.clientWidth) + 'px';
      l.style.top = ((1 - v.y) / 2 * container.clientHeight) + 'px';
    });
  }
  // Move anchor i to the next click: on a wall it goes 25 cm out from it (as on a bracket)
  function movePlanAnchor(i, done) {
    pick((local, hit) => {
      const n = hit.normal, flat = new THREE.Vector3(n.x, 0, n.z);
      const p = hit.world.clone();
      if (Math.abs(n.y) < 0.5 && flat.lengthSq() > 0) p.addScaledVector(flat.normalize(), 0.25);
      plan[i] = { ...plan[i], x: p.x, z: p.z };
      renderPlan();
      computeCoverage();
      if (done) done(plan);
    });
  }

  // Line of sight is checked against the model on both sides of every surface, sped up with a
  // bounding volume tree per mesh (built once)
  let planMeshes = [];
  const localRay = new THREE.Ray(), worldRay = new THREE.Ray(), hitBox = new THREE.Vector3();
  function prepareRays() {
    planMeshes = [];
    model.updateMatrixWorld(true);
    model.traverse((o) => {
      if (!o.isMesh || !o.geometry.attributes.position) return;
      if (!o.geometry.boundsTree) o.geometry.boundsTree = new MeshBVH(o.geometry);
      o.userData.inv = o.matrixWorld.clone().invert();
      o.userData.box = new THREE.Box3().setFromObject(o).expandByScalar(0.01);
      planMeshes.push(o);
    });
  }
  function firstHit(origin, dir, far) {   // distance to the nearest surface along dir, or null
    let best = null;
    worldRay.set(origin, dir);
    for (const m of planMeshes) {
      // skip parts whose box the ray misses or only reaches beyond what was already found
      // (from inside a box, intersectBox gives the exit point, so that case is never skipped)
      if (!m.userData.box.containsPoint(origin)) {
        const bh = worldRay.intersectBox(m.userData.box, hitBox);
        if (!bh || bh.distanceTo(origin) > (best === null ? far : best)) continue;
      }
      localRay.copy(worldRay).applyMatrix4(m.userData.inv);
      const h = m.geometry.boundsTree.raycastFirst(localRay, THREE.DoubleSide);
      if (!h) continue;
      const d = h.point.applyMatrix4(m.matrixWorld).distanceTo(origin);
      if (d <= far && (best === null || d < best)) best = d;
    }
    return best;
  }
  let coverageMesh = null;
  async function computeCoverage() {
    const run = ++coverageRun;
    if (!model || !planGroup.visible || !plan.length) return;
    await new Promise(r => setTimeout(r, 30));   // let several quick changes settle
    if (run !== coverageRun) return;
    prepareRays();
    const room = rooms.find(x => x.id === roomId);
    const down = new THREE.Vector3(0, -1, 0), cells = [];
    planFloorY = modelBox().min.y;
    let spots, size = PLAN_CELL;
    if (room) { spots = room.cells.filter(c => c.walk); size = room.cell; }
    else {   // no rooms read: a grid inside the walls around the centre
      const r = roomInterior();
      spots = [];
      for (let x = r.x0 + PLAN_CELL / 2; x < r.x1; x += PLAN_CELL) for (let z = r.z0 + PLAN_CELL / 2; z < r.z1; z += PLAN_CELL) spots.push({ x, z });
    }
    const tops = plan.map(a => new THREE.Vector3(a.x, planFloorY + a.h, a.z));
    let t0 = performance.now();
    for (const { x, z } of spots) {
      {
        // the floor below this spot: the first surface under phone height, low enough to stand on
        const start = new THREE.Vector3(x, planFloorY + PLAN_PHONE_H, z);
        const fd = firstHit(start, down, PLAN_PHONE_H + 0.5);
        if (fd === null || PLAN_PHONE_H - fd > 0.4) continue;   // outside the model, or on a case or wall top
        const floorY = start.y - fd, eye = new THREE.Vector3(x, floorY + PLAN_PHONE_H, z);
        let seen = 0;
        for (const top of tops) {
          const d = top.clone().sub(eye), len = d.length();
          if (firstHit(eye, d.normalize(), len - 0.2) === null) seen++;
        }
        cells.push({ x, z, y: floorY + 0.03, seen });
        if (performance.now() - t0 > 25) {   // keep the page responsive
          await new Promise(r => setTimeout(r));
          if (run !== coverageRun) return;
          t0 = performance.now();
        }
      }
    }
    if (coverageMesh) { planGroup.remove(coverageMesh); coverageMesh.geometry.dispose(); }
    const quad = new THREE.PlaneGeometry(size * 0.92, size * 0.92).rotateX(-Math.PI / 2);
    coverageMesh = new THREE.InstancedMesh(quad, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false }), Math.max(1, cells.length));
    const mtx = new THREE.Matrix4(), col = new THREE.Color();
    const count = { good: 0, ok: 0, bad: 0 };
    cells.forEach((c, i) => {
      mtx.makeTranslation(c.x, c.y, c.z);
      coverageMesh.setMatrixAt(i, mtx);
      const k = c.seen >= 4 ? 'good' : c.seen === 3 ? 'ok' : 'bad';
      count[k]++;
      coverageMesh.setColorAt(i, col.set(k === 'good' ? 0x2fbf71 : k === 'ok' ? 0xf2c14e : 0xe5534b));
    });
    coverageMesh.count = cells.length;
    planGroup.add(coverageMesh);
    needsRender = true;
    let far = 0;
    for (let i = 0; i < tops.length; i++) for (let j = i + 1; j < tops.length; j++) far = Math.max(far, tops[i].distanceTo(tops[j]));
    if (onCoverage) onCoverage({ ...count, total: cells.length, maxDistance: far, room: room ? room.name : null });
  }

  /* ---------- route from looks (no Pozyx needed) ----------
     The visitor's walk rebuilt from the posters they scanned, in order: each poster is found in the
     model by its material/texture/object name (as for the glow), the visitor is placed on the floor
     in front of it, and the walk between two posters goes around walls, partitions and cases
     (a shortest path over a floor grid, checked with the same line-of-sight rays as the planner). */
  const routeGroup = new THREE.Group();
  scene.add(routeGroup);
  const ROUTE_COLOR = 0x3567d6;
  let routeGroups = [], routeLabels = [], routeStops = [], routePts = [], routeLen = 0, routePlay = null, navGrid = null;
  // simple drawing (walks page): the walk's line and each stop's number on its painting; one stop can be lit
  let routeSimple = false, posterBadges = [], litStop = -1, litName = '';
  function clearRoute() {
    routeGroup.clear();
    routeLabels.forEach(l => l.remove());
    routeLabels = []; routeStops = []; routeGroups = []; stopDashGroups = []; routePts = []; routeLen = 0; routePlay = null;
    posterBadges = []; litStop = -1; litName = '';
    playPhone.visible = false;
    needsRender = true;
  }
  // The real size of an exhibit in the model, in meters: { w, h } (null when it is not in the model).
  // The smallest part that uses the image's material is measured: across the image and up it when its
  // facing is known (models from app/map.html), else along its longest level direction and its height
  // (or, lying flat, its two level directions). Includes the model's alignment scale.
  function exhibitSize(name) {
    const mats = new Set(entriesFor(name).map(e => e.mat));
    if (!mats.size || !model) return null;
    model.updateMatrixWorld(true);
    let best = null;
    const v = new THREE.Vector3();
    model.traverse((o) => {
      if (!o.isMesh || !o.geometry.attributes.position) return;
      const g = o.geometry, pos = g.attributes.position, idx = g.index, ranges = [];
      if (Array.isArray(o.material)) { for (const gr of g.groups) if (mats.has(o.material[gr.materialIndex])) ranges.push([gr.start, gr.count]); }
      else if (mats.has(o.material)) ranges.push([0, idx ? idx.count : pos.count]);
      if (!ranges.length) return;
      const ids = new Set();   // each corner once (triangles share them; counted twice they would tilt the measuring)
      for (const [start, count] of ranges) {
        const end = Math.min(start + count, idx ? idx.count : pos.count);
        for (let i = start; i < end; i++) ids.add(idx ? idx.getX(i) : i);
      }
      const pts = [], box = new THREE.Box3(), list = [...ids], step = Math.max(1, Math.floor(list.length / 20000));
      for (let i = 0; i < list.length; i += step) { const p = v.fromBufferAttribute(pos, list[i]).applyMatrix4(o.matrixWorld).clone(); pts.push(p); box.expandByPoint(p); }
      const sz = box.getSize(new THREE.Vector3()), area = sz.x * sz.y + sz.y * sz.z + sz.x * sz.z;
      if (pts.length && (!best || area < best.area)) best = { pts, area };
    });
    if (!best) return null;
    const range = (dir) => { let lo = Infinity, hi = -Infinity; for (const p of best.pts) { const d = p.dot(dir); if (d < lo) lo = d; if (d > hi) hi = d; } return hi - lo; };
    const f = exhibitFrame(name);
    if (f) return { w: range(f.r), h: range(f.u) };
    // the longest level direction (principal axis of the points seen from above)
    let mx = 0, mz = 0; for (const p of best.pts) { mx += p.x; mz += p.z; } mx /= best.pts.length; mz /= best.pts.length;
    let sxx = 0, szz = 0, sxz = 0; for (const p of best.pts) { const dx = p.x - mx, dz = p.z - mz; sxx += dx * dx; szz += dz * dz; sxz += dx * dz; }
    const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz);
    const a = new THREE.Vector3(Math.cos(ang), 0, Math.sin(ang)), b = new THREE.Vector3(-Math.sin(ang), 0, Math.cos(ang));
    const wa = range(a), wb = range(b), hy = range(new THREE.Vector3(0, 1, 0));
    if (hy < 0.25 * Math.max(wa, 0.01)) return { w: Math.max(wa, wb), h: Math.min(wa, wb), flat: true };   // lying flat
    return { w: wa, h: hy };
  }
  // the smallest part of the model that uses the image's material (the poster, not a whole wall)
  function partBox(name) {
    const mats = new Set(entriesFor(name).map(e => e.mat));
    if (!mats.size) return null;
    let best = null;
    model.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    model.traverse((o) => {
      if (!o.isMesh || !o.geometry.attributes.position) return;
      const g = o.geometry, pos = g.attributes.position, idx = g.index, ranges = [];
      if (Array.isArray(o.material)) { for (const gr of g.groups) if (mats.has(o.material[gr.materialIndex])) ranges.push([gr.start, gr.count]); }
      else if (mats.has(o.material)) ranges.push([0, idx ? idx.count : pos.count]);
      if (!ranges.length) return;
      const box = new THREE.Box3();
      for (const [start, count] of ranges) {
        const end = Math.min(start + count, idx ? idx.count : pos.count);
        for (let i = start; i < end; i++) box.expandByPoint(v.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(o.matrixWorld));
      }
      const sz = box.getSize(new THREE.Vector3()), area = sz.x * sz.y + sz.y * sz.z + sz.x * sz.z;
      if (!box.isEmpty() && (!best || area < best.area)) best = { box, area };
    });
    return best && best.box;
  }
  // the floor grid for walking: a spot is walkable when the first surface below 1.8 m is the floor;
  // a step to the next spot is free when nothing is in the way at knee (0.4 m) and chest (1.1 m) height
  async function buildNav(progress) {
    prepareRays();
    const b = modelBox();
    planFloorY = b.min.y;
    const W = b.max.x - b.min.x, D = b.max.z - b.min.z;
    const cell = Math.max(0.25, Math.sqrt(W * D / 40000));
    const nx = Math.max(1, Math.ceil(W / cell)), nz = Math.max(1, Math.ceil(D / cell)), n = nx * nz;
    const fy = new Float32Array(n).fill(NaN), o = new THREE.Vector3(), down = new THREE.Vector3(0, -1, 0);
    let t0 = performance.now();
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < nz; j++) {
        o.set(b.min.x + (i + 0.5) * cell, planFloorY + 1.8, b.min.z + (j + 0.5) * cell);
        const d = firstHit(o, down, 2.3);
        if (d !== null && o.y - d - planFloorY < 0.35) fy[i * nz + j] = o.y - d;
      }
      if (performance.now() - t0 > 25) { if (progress) progress(Math.round(i / nx * 100)); await new Promise(r => setTimeout(r)); t0 = performance.now(); }
    }
    navGrid = { b, cell, nx, nz, fy, edges: new Map() };
  }
  const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  function clearBetween(p, q) {   // nothing in the way between two floor points, at knee and chest height
    const d = new THREE.Vector3(q.x - p.x, 0, q.z - p.z), len = d.length();
    if (len < 1e-6) return true;
    d.divideScalar(len);
    for (const h of [0.4, 1.1]) if (firstHit(new THREE.Vector3(p.x, p.y + h, p.z), d, len) !== null) return false;
    return true;
  }
  function navPoint(k) {
    const { b, cell, nz, fy } = navGrid, i = Math.floor(k / nz), j = k % nz;
    return new THREE.Vector3(b.min.x + (i + 0.5) * cell, fy[k], b.min.z + (j + 0.5) * cell);
  }
  function navOpen(k, m) {
    const key = k < m ? k * 1e7 + m : m * 1e7 + k, { edges } = navGrid;
    if (!edges.has(key)) edges.set(key, clearBetween(navPoint(k), navPoint(m)));
    return edges.get(key);
  }
  function navNeighbours(k) {
    const { nx, nz, fy } = navGrid, i = Math.floor(k / nz), j = k % nz, out = [];
    for (const [di, dj] of NB) {
      const a = i + di, c = j + dj;
      if (a < 0 || c < 0 || a >= nx || c >= nz) continue;
      const m = a * nz + c;
      if (Number.isNaN(fy[m])) continue;
      if (di && dj && (Number.isNaN(fy[a * nz + j]) || Number.isNaN(fy[i * nz + c]))) continue;
      out.push([m, di && dj ? Math.SQRT2 : 1]);
    }
    return out;
  }
  // the walkable spot nearest to a point, with room to move (not a spot inside a wall)
  function navNearest(p) {
    const { b, cell, nx, nz, fy } = navGrid;
    const i0 = Math.floor((p.x - b.min.x) / cell), j0 = Math.floor((p.z - b.min.z) / cell);
    for (let r = 0; r < 12; r++) {
      let best = null, bd = Infinity;
      for (let i = i0 - r; i <= i0 + r; i++) for (let j = j0 - r; j <= j0 + r; j++) {
        if (i < 0 || j < 0 || i >= nx || j >= nz || (Math.abs(i - i0) !== r && Math.abs(j - j0) !== r)) continue;
        const k = i * nz + j;
        if (Number.isNaN(fy[k])) continue;
        if (navNeighbours(k).filter(([m]) => navOpen(k, m)).length < 3) continue;
        const q = navPoint(k), d = (q.x - p.x) ** 2 + (q.z - p.z) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
      if (best !== null) return best;
    }
    return null;
  }
  async function navPath(a, z) {   // A* from spot a to spot z; null when there is no way through
    const { nz } = navGrid, goal = navPoint(z);
    const h = (k) => { const q = navPoint(k); return Math.hypot(q.x - goal.x, q.z - goal.z) / navGrid.cell; };
    const g = new Map([[a, 0]]), from = new Map(), heap = [[h(a), a]], done = new Set();
    const push = (e) => { heap.push(e); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    let t0 = performance.now(), steps = 0;
    while (heap.length) {
      const [, k] = pop();
      if (k === z) { const path = [k]; let c = k; while (from.has(c)) { c = from.get(c); path.push(c); } return path.reverse().map(navPoint); }
      if (done.has(k)) continue;
      done.add(k);
      if (++steps > 200000) break;
      for (const [m, cost] of navNeighbours(k)) {
        if (done.has(m) || !navOpen(k, m)) continue;
        const ng = g.get(k) + cost;
        if (ng < (g.has(m) ? g.get(m) : Infinity)) { g.set(m, ng); from.set(m, k); push([ng + h(m), m]); }
      }
      if (performance.now() - t0 > 25) { await new Promise(r => setTimeout(r)); t0 = performance.now(); }
    }
    return null;
  }
  function smooth(pts) {   // straighten the grid steps: go straight wherever nothing is in the way
    if (pts.length < 3) return pts;
    const out = [pts[0]];
    let i = 0;
    while (i < pts.length - 1) {
      let j = pts.length - 1;
      while (j > i + 1 && !clearBetween(pts[i], pts[j])) j--;
      out.push(pts[j]);
      i = j;
    }
    return out;
  }
  function floorAt(p) {
    const top = new THREE.Vector3(p.x, planFloorY + 1.8, p.z), d = firstHit(top, new THREE.Vector3(0, -1, 0), 2.3);
    return new THREE.Vector3(p.x, d !== null && top.y - d - planFloorY < 0.35 ? top.y - d : planFloorY, p.z);
  }
  // where the visitor stood: on the open side of the poster, about a meter out
  function standingSpot(box, frame) {
    if (frame) {   // known facing: in front of it (for one lying flat: on the side of the image's bottom edge)
      const f = new THREE.Vector3(frame.n.x, 0, frame.n.z);
      if (f.length() < 0.3) f.set(-frame.u.x, 0, -frame.u.z);
      if (f.length() > 1e-3) {
        f.normalize();
        const c = frame.c, y = Math.min(Math.max(c.y, planFloorY + 0.8), planFloorY + 2.2);
        const half = Math.abs(f.x) * box.getSize(new THREE.Vector3()).x / 2 + Math.abs(f.z) * box.getSize(new THREE.Vector3()).z / 2;
        const o = new THREE.Vector3(c.x, y, c.z).addScaledVector(f, half + 0.05);
        const hit = firstHit(o, f, 10), room = hit === null ? 10 : hit;
        if (room > 0.4) {
          const p = o.addScaledVector(f, Math.max(0.3, Math.min(1.2, room - 0.4)));
          return { spot: p, poster: c.clone(), face: f, flat: Math.abs(frame.n.y) < 0.35 };
        }
      }
    }
    const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
    const flat = Math.min(s.x, s.z) < 0.25 * Math.max(s.x, s.z, 0.01);
    const dirs = flat ? (s.x < s.z ? [[1, 0], [-1, 0]] : [[0, 1], [0, -1]])
      : [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
    const y = Math.min(Math.max(c.y, planFloorY + 0.8), planFloorY + 2.2);
    let best = null;
    for (const [dx, dz] of dirs) {
      const d = new THREE.Vector3(dx, 0, dz).normalize();
      const half = Math.abs(d.x) * s.x / 2 + Math.abs(d.z) * s.z / 2;
      const o = new THREE.Vector3(c.x, y, c.z).addScaledVector(d, half + 0.05);
      const hit = firstHit(o, d, 10), room = hit === null ? 10 : hit;
      if (!best || room > best.room) best = { d, o, room };
    }
    const p = best.o.clone().addScaledVector(best.d, Math.max(0.3, Math.min(1.2, best.room - 0.4)));
    return { spot: p, poster: c, face: best.d.clone(), flat };
  }
  // list: [{name, seconds, label}] in visiting order. Returns what was found.
  // opts.dryRun: only work the walk out (its length), nothing is drawn and a route shown stays
  async function showRoute(list, progress, opts = {}) {
    if (!opts.dryRun) { clearRoute(); routeSimple = !!opts.simple; }
    if (!model) return null;
    // a free walk (opts.noPath) needs no way between the exhibits, so no reading of the floor either
    if (!navGrid && !opts.noPath) await buildNav(p => progress && progress(`Reading the floor of the model… ${p}%`));
    const stops = [], missing = [];
    for (const it of list) {
      const box = partBox(it.name);
      if (!box && !it.pos) { missing.push(it.name); continue; }
      const frame = exhibitFrame(it.name);
      const est = box ? standingSpot(box, frame) : null;
      // where the visitor stood: measured by Pozyx when there is a recording, otherwise in front of the poster.
      // A Pozyx position is only used when it fits: within 4 m of the poster, with the poster in view
      // (a tag that lost signal or had not settled can report a spot far away)
      let pos = it.pos, rejected = '';
      if (pos && est) {
        const m = floorAt(P(pos.x, pos.y, 0)), eye = m.clone().setY(m.y + 1.4);
        const far = Math.hypot(m.x - est.poster.x, m.z - est.poster.z);
        const toPoster = est.poster.clone().sub(eye), len = toPoster.length();
        const hidden = len > 0.3 && firstHit(eye, toPoster.normalize(), len - 0.25) !== null;
        if (far > 4) rejected = `Pozyx put the phone ${far.toFixed(1)} m from it`;
        else if (hidden) rejected = 'Pozyx put the phone where it cannot be seen';
        if (rejected) pos = null;
      }
      // no (fitting) Pozyx position: the camera's distance and left/right angle put the phone in front of
      // the painting (the painting faces out from its wall; h − from the left, + from the right)
      let cameraSpot = null;
      if (!pos && est && frame && it.dist && it.angleH != null) {   // any exhibit whose facing is known (mapped)
        const c = phoneFrom(frame, it.dist, it.angleH, it.angleV), out = c.clone().sub(frame.c), len = out.length();
        const free = len > 0.06 ? firstHit(frame.c.clone().addScaledVector(out.normalize(), 0.05), out, len - 0.05) : null;
        if (free === null) cameraSpot = floorAt(c);
      } else if (!pos && est && est.flat && it.dist && it.angleH != null) {   // upright paintings only (not ones lying in a case)
        const h = it.angleH * Math.PI / 180, v = (it.angleV || 0) * Math.PI / 180;
        const right = new THREE.Vector3(0, 1, 0).cross(est.face).normalize();
        const out = est.face.clone().multiplyScalar(Math.cos(h)).addScaledVector(right, Math.sin(h));
        const c = est.poster.clone().addScaledVector(out, it.dist * Math.cos(v));
        const free = firstHit(est.poster.clone().addScaledVector(out, 0.05), out, it.dist * Math.cos(v));
        if (free === null) cameraSpot = floorAt(c);   // only when nothing is in between (a wall, a case)
      }
      const spot = pos ? floorAt(P(pos.x, pos.y, 0)) : cameraSpot || est.spot;
      const k = navGrid ? navNearest(spot) : null;
      const poster = est ? est.poster : spot.clone().setY(spot.y + 1.5);
      stops.push({ ...it, poster, k, frame, face: est ? est.face : null, flat: !!(est && est.flat), measured: !!pos, cameraPlaced: !!cameraSpot, rejected, at: pos || cameraSpot || k === null ? floorAt(new THREE.Vector3(spot.x, planFloorY, spot.z)) : navPoint(k) });
    }
    // the walk, stop by stop
    const pts = [], legs = [];
    // opts.noPath: only the numbered exhibits, no way between them (a free walk, any order)
    for (let i = 0; i < (opts.noPath ? 0 : stops.length); i++) {
      if (progress) progress(`Working out the walk… ${i + 1} of ${stops.length}`);
      if (i === 0) { pts.push(stops[0].at); continue; }
      const a = stops[i - 1], z = stops[i];
      let leg, len = 0, direct = false, measured = false;
      if (Array.isArray(a.legPts) && a.measured && z.measured) {   // the walk recorded by Pozyx (no points: did not move)
        leg = [a.at, ...a.legPts.map(q => floorAt(P(q.x, q.y, 0))), z.at];
        measured = true;
      } else {
        leg = a.k !== null && z.k !== null && a.k !== z.k ? await navPath(a.k, z.k) : null;
        direct = !leg;
        leg = direct ? [a.at, z.at] : smooth(leg);
      }
      for (let q = 1; q < leg.length; q++) len += leg[q].distanceTo(leg[q - 1]);
      if (measured && Number.isFinite(a.legLen)) len = a.legLen;   // measured with noise filtering
      legs.push({ len, direct, pts: leg });
      a.walk = len; a.direct = direct; a.walkMeasured = measured;
      for (let q = 1; q < leg.length; q++) pts.push(leg[q]);
      z.ptIndex = pts.length - 1;
    }
    if (stops.length) stops[0].ptIndex = 0;
    // opts.geometry: where each stop is and the walk between them (meters, model axes, y up), for the
    // walks page to say where the next picture is
    const v3 = (p) => p ? [p.x, p.y, p.z] : null;
    const geo = opts.geometry ? {
      stops: stops.map(s => ({ name: s.name, at: v3(s.at), poster: v3(s.poster), face: v3(s.face), wallFace: s.frame ? v3(s.frame.n) : null })),
      legs: legs.map(l => ({ len: l.len, direct: l.direct, pts: l.pts.map(v3) })),
    } : undefined;
    if (opts.dryRun) return { stops: stops.length, missing, total: legs.reduce((t, l) => t + l.len, 0), geo };
    routeStops = stops; routePts = pts;
    routeLen = legs.reduce((t, l) => t + l.len, 0);
    drawRoute();
    const groupOf = new Map();
    routeGroups.forEach((g, n) => g.idx.forEach(i => groupOf.set(i, g.idx)));
    return { lookPhones: lookPhoneCount, stops: stops.map((s, i) => ({ rejected: s.rejected || '', dist: s.dist || null, distRange: s.distRange || null, angleH: s.angleH, angleV: s.angleV, cameraPlaced: !!s.cameraPlaced, sameSpotAs: (groupOf.get(i) || [i])[0] !== i ? groupOf.get(i)[0] + 1 : 0, name: s.name, label: s.label, seconds: s.seconds, walk: s.walk || 0, direct: !!s.direct, walkMeasured: !!s.walkMeasured, measured: s.measured })), missing, total: routeLen, geo };
  }
  function drawRoute() {
    const mat = new THREE.MeshBasicMaterial({ color: ROUTE_COLOR, transparent: true, opacity: 0.85, depthTest: false });
    const lift = (p) => new THREE.Vector3(p.x, p.y + 0.06, p.z);
    for (let i = 1; i < routePts.length; i++) {
      const a = lift(routePts[i - 1]), b = lift(routePts[i]), len = a.distanceTo(b);
      if (len < 1e-3) continue;
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, len, 8), mat);
      tube.position.copy(a).add(b).multiplyScalar(0.5);
      tube.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
      tube.renderOrder = 5;
      routeGroup.add(tube);
      // arrows every 1.5 m show the walking direction
      for (let t = 0.75; t < len; t += 1.5) {
        const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.2, 12), mat);
        arrow.position.copy(a).lerp(b, t / len);
        arrow.quaternion.copy(tube.quaternion);
        arrow.renderOrder = 5;
        routeGroup.add(arrow);
      }
    }
    if (routeSimple) { drawPosterBadges(); return; }
    const lookLine = (a, b) => lookDashes(a, b, routeGroup);
    // stops at (almost) the same spot, like a poster visited twice, share one marker: "1 · 6"
    routeGroups = [];
    routeStops.forEach((s, i) => {
      const g = routeGroups.find(q => q.at.distanceTo(s.at) < 0.45);
      if (g) g.idx.push(i); else routeGroups.push({ at: s.at, idx: [i], poster: s.poster, name: s.name });
    });
    // "1–7", "2 · 6", "1–3 · 5"
    const nums = (idx) => {
      const n = idx.map(i => i + 1), out = [];
      for (let i = 0; i < n.length; i++) {
        let j = i;
        while (j + 1 < n.length && n[j + 1] === n[j] + 1) j++;
        out.push(j - i >= 2 ? `${n[i]}–${n[j]}` : j > i ? `${n[i]} · ${n[j]}` : `${n[i]}`);
        i = j;
      }
      return out.join(' · ');
    };
    routeGroups.forEach((g) => {
      const first = g.idx[0] === 0;
      const disc = new THREE.Mesh(new THREE.CircleGeometry(0.15, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: first ? 0x2fbf71 : ROUTE_COLOR, depthTest: false }));
      disc.position.copy(lift(g.at));
      disc.renderOrder = 6;
      const num = numberSprite(nums(g.idx), first ? '#2fbf71' : '#3567d6');
      num.position.copy(g.at).setY(g.at.y + 0.45);
      routeGroup.add(disc, num);
      // a dotted line from the spot to every poster looked at from there
      const seenPosters = [];
      for (const i of g.idx) {
        const pp = routeStops[i].poster;
        if (seenPosters.some(q => q.distanceTo(pp) < 0.05)) continue;
        seenPosters.push(pp);
        // a painting with phones at its looks gets its lines from those phones instead (see drawLookPhones)
        const hasPhones = (routeStops[i].looks || []).some(lk => lookPhoneSpot(routeStops[i], lk));
        const dashes = new THREE.Group();
        dashes.userData.stopDashes = hasPhones;
        lookDashes(lift(g.at).setY(g.at.y + 1.4), pp, dashes);
        routeGroup.add(dashes);
        if (hasPhones) stopDashGroups.push(dashes);
      }
      const l = document.createElement('div');
      l.className = 'roomlabel routelabel';
      const names = [...new Set(g.idx.map(i => routeStops[i].name))];
      const secs = g.idx.reduce((t, i) => t + (routeStops[i].seconds || 0), 0);
      const st = g.idx.some(i => routeStops[i].seconds != null) ? ` · ${Math.round(secs)} s` : '';   // no times: a planned walk
      // several posters scanned from one spot: a short label, the full list on hover
      l.textContent = names.length <= 2
        ? `${nums(g.idx)} · ${names.join(' / ')}${st}${g.idx.length === 1 && routeStops[g.idx[0]].dist ? ` · ${routeStops[g.idx[0]].dist.toFixed(1)} m` : ''}`
        : `${nums(g.idx)} · ${names.length} posters from here${st}`;
      l.title = g.idx.map(i => `${i + 1}. ${routeStops[i].name} · ${Math.round(routeStops[i].seconds || 0)} s${routeStops[i].dist ? ` · ${routeStops[i].dist.toFixed(1)} m away` : ''}`).join('\n');
      container.appendChild(l);
      routeLabels.push(l);
    });
    drawLookPhones();
    for (const g of stopDashGroups) g.visible = !showLookPhones;
    routeDot = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 14), new THREE.MeshBasicMaterial({ color: 0xe8812a, depthTest: false }));
    routeDot.renderOrder = 7;
    routeDot.visible = false;
    routeGroup.add(routeDot);
    needsRender = true;
  }
  // the stop numbers on the paintings themselves (a painting in the walk twice: "2 · 6")
  function drawPosterBadges() {
    posterBadges = [];
    routeStops.forEach((s, i) => {
      const b = posterBadges.find(q => q.poster.distanceTo(s.poster) < 0.05);
      if (b) b.idx.push(i); else posterBadges.push({ poster: s.poster, face: s.face || (s.frame && s.frame.n) || null, idx: [i] });
    });
    for (const b of posterBadges) {
      b.text = b.idx.map(i => i + 1).join(' · ');
      b.pos = b.poster.clone();
      if (b.face) b.pos.addScaledVector(b.face, 0.08);   // just in front of the painting
      b.sprite = numberSprite(b.text, '#3567d6');
      b.sprite.position.copy(b.pos);
      routeGroup.add(b.sprite);
    }
    if (litStop >= 0) highlightStop(litStop);
    needsRender = true;
  }
  // light one stop (from the walks page's list): its number turns orange and bigger
  function highlightStop(i) {
    litStop = Number.isInteger(i) && i >= 0 && i < routeStops.length ? i : -1;
    litName = litStop >= 0 ? routeStops[litStop].name : '';
    for (const b of posterBadges) {
      const on = b.idx.includes(litStop);
      if (b.lit === on) continue;
      b.lit = on;
      routeGroup.remove(b.sprite);
      b.sprite.material.map.dispose(); b.sprite.material.dispose();
      b.sprite = numberSprite(b.text, on ? '#e8812a' : '#3567d6');
      if (on) b.sprite.scale.multiplyScalar(1.6);
      b.sprite.renderOrder = on ? 9 : 8;
      b.sprite.position.copy(b.pos);
      routeGroup.add(b.sprite);
    }
    needsRender = true;
  }
  // what was looked at: yellow dashes to the painting (thin tubes, since WebGL lines are 1 px)
  let lookMat = null, dashGeo = null;
  function lookDashes(a, b, parent) {
    lookMat ||= new THREE.MeshBasicMaterial({ color: 0xffc400, depthTest: false });
    dashGeo ||= new THREE.CylinderGeometry(0.018, 0.018, 1, 6);
    const d = b.clone().sub(a), len = d.length(), dir = d.normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    for (let t = 0; t < len; t += 0.2) {
      const piece = Math.min(0.12, len - t);
      const m = new THREE.Mesh(dashGeo, lookMat);
      m.scale.set(1, piece, 1);
      m.quaternion.copy(q);
      m.position.copy(a).addScaledVector(dir, t + piece / 2);
      m.renderOrder = 5;
      parent.add(m);
    }
  }
  let onRouteEnd = null;
  let routeDot = null, showLookPhones = true, lookPhoneGroup = null, lookPhoneCount = 0;
  // Where the phone was during each single look, from the camera: the measured distance and the
  // left/right and up/down angles from the painting's centre (upright paintings on walls), drawn as a
  // small phone at its real height, facing the painting, with a line to it and a dot on the floor
  function lookPhoneSpot(s, lk) {
    if (s.frame && lk.dist > 0 && lk.h != null) return phoneFrom(s.frame, lk.dist, lk.h, lk.v);
    if (!s.flat || !s.face || !(lk.dist > 0) || lk.h == null) return null;
    const h = lk.h * Math.PI / 180, v = (lk.v || 0) * Math.PI / 180;
    const right = new THREE.Vector3(0, 1, 0).cross(s.face).normalize();
    const dir = s.face.clone().multiplyScalar(Math.cos(h) * Math.cos(v)).addScaledVector(right, Math.sin(h) * Math.cos(v)).add(new THREE.Vector3(0, Math.sin(v), 0));
    return s.poster.clone().addScaledVector(dir.normalize(), lk.dist);
  }
  function drawLookPhones() {
    lookPhoneGroup = new THREE.Group();
    lookPhoneGroup.visible = showLookPhones;
    routeGroup.add(lookPhoneGroup);
    lookPhoneCount = 0;

    const lineMat = new THREE.LineBasicMaterial({ color: 0xe8812a, transparent: true, opacity: 0.8, depthTest: false });
    const trailMat = new THREE.LineBasicMaterial({ color: 0xe8812a, transparent: true, opacity: 0.55, depthTest: false });
    const dotGeo = new THREE.CircleGeometry(0.05, 16).rotateX(-Math.PI / 2), dotMat = new THREE.MeshBasicMaterial({ color: 0xe8812a, transparent: true, opacity: 0.6, depthTest: false });
    routeStops.forEach((s) => {
      for (const lk of s.looks || []) {
        const p = lookPhoneSpot(s, lk);
        if (!p) continue;
        lookPhoneCount++;
        const phone = new THREE.Sprite(phoneIconMat());   // same size on screen at any zoom
        phone.scale.set(0.024, 0.04, 1);
        phone.position.copy(p);
        phone.renderOrder = 7;
        const floor = floorAt(p);
        const dot = new THREE.Mesh(dotGeo, dotMat);
        dot.position.copy(floor).setY(floor.y + 0.03);
        dot.renderOrder = 6;
        lookPhoneGroup.add(phone, dot, new THREE.Line(new THREE.BufferGeometry().setFromPoints([p, floor]), lineMat));
        // the phone's movement during the look (newer looks only): a thin orange trail
        const trail = (lk.path || []).map(q => lookPhoneSpot(s, { dist: q.d, h: q.h, v: q.v })).filter(Boolean);
        if (trail.length >= 2) lookPhoneGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(trail), trailMat));
        lookDashes(p, s.poster, lookPhoneGroup);   // the yellow look line starts at the phone
      }
    });
  }
  let phoneIcon = null;
  function phoneIconMat() {   // an orange phone drawn once, shared by all the look markers
    if (phoneIcon) return phoneIcon;
    const c = document.createElement('canvas');
    c.width = 48; c.height = 80;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(2, 2, 44, 76, 10); g.fill();
    g.fillStyle = '#e8812a'; g.beginPath(); g.roundRect(6, 6, 36, 68, 7); g.fill();
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(24, 66, 3.5, 0, Math.PI * 2); g.fill();
    g.fillRect(17, 11, 14, 3);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    phoneIcon = new THREE.SpriteMaterial({ map: t, depthTest: false, sizeAttenuation: false });
    return phoneIcon;
  }
  let stopDashGroups = [];   // stop-to-painting lines that the phones replace while they are shown
  function setLookPhones(on) {
    showLookPhones = !!on;
    if (lookPhoneGroup) lookPhoneGroup.visible = showLookPhones;
    for (const g of stopDashGroups) g.visible = !showLookPhones;
    needsRender = true;
  }
  // a round number badge that always faces the camera and is drawn on top
  function numberSprite(text, color) {
    text = String(text);
    const c = document.createElement('canvas'), wide = Math.max(64, 20 + text.length * 19);
    c.width = wide; c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = color; g.beginPath(); g.roundRect(2, 2, wide - 4, 60, 30); g.fill();
    g.lineWidth = 4; g.strokeStyle = '#ffffff'; g.stroke();
    g.fillStyle = '#ffffff'; g.font = `bold ${text.length > 2 ? 28 : 34}px system-ui, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, wide / 2, 34);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, sizeAttenuation: false }));   // same size on screen at any zoom
    sp.scale.set(0.045 * wide / 64, 0.045, 1);
    sp.renderOrder = 8;
    return sp;
  }
  // labels that would cover each other are moved up until they are free (earlier stops keep their place)
  let showRouteLabels = true;
  function setRouteLabels(on) { showRouteLabels = !!on; needsRender = true; }
  function placeRouteLabels() {
    if (!showRouteLabels) { for (const l of routeLabels) l.hidden = true; return; }
    const W = container.clientWidth, H = container.clientHeight, placed = [];
    routeGroups.forEach((s, i) => {
      const l = routeLabels[i];
      if (!l) return;
      const v = new THREE.Vector3(s.at.x, s.at.y + 0.75, s.at.z).project(camera);
      l.classList.toggle('now', !!routePlay && s.idx.includes(routePlay.stop));
      if (v.z > 1) { l.hidden = true; return; }
      l.hidden = false;
      const w = l.offsetWidth || 120, h = l.offsetHeight || 22, x = (v.x + 1) / 2 * W;
      let y = (1 - v.y) / 2 * H;
      for (let tries = 0; tries < 30; tries++) {
        const hit = placed.find(r => Math.abs(r.x - x) < (r.w + w) / 2 + 2 && Math.abs(r.y - y) < (r.h + h) / 2 + 2);
        if (!hit) break;
        y = hit.y - (hit.h + h) / 2 - 3;
      }
      placed.push({ x, y, w, h });
      l.style.left = x + 'px';
      l.style.top = y + 'px';
    });
  }
  // a dot walks the route (2 m/s), stopping at each poster while it lights up
  function playRoute(on) {
    if (!routeDot || routePts.length < 1) return false;
    if (!on) playPhone.visible = false;
    routePlay = on ? { d: 0, wait: 1.2, stop: 0, look: routeStops[0] ? routeStops[0].name : '' } : null;
    playPhone.visible = false;
    if (on && routeStops[0]) startStopTrack(routePlay, 0);
    routeDot.visible = !!on;
    if (on) routeDot.position.copy(routePts[0]).setY(routePts[0].y + 0.25);
    needsRender = true;
    return !!on;
  }
  // At a stop, the phone's recorded movement during its looks is played back (3 times faster, between
  // 1.5 and 8 s); stops without a recorded movement wait as before
  const playPhone = new THREE.Sprite();
  playPhone.visible = false;
  playPhone.renderOrder = 9;
  scene.add(playPhone);
  function startStopTrack(p, k) {
    const s = routeStops[k];
    p.track = null;
    if (!s || !showLookPhones) return;
    const pts = [];
    let t0 = 0;
    for (const lk of s.looks || []) {
      const path = (lk.path || []).map(q => ({ t: t0 + q.t / 1000, pos: lookPhoneSpot(s, { dist: q.d, h: q.h, v: q.v }) })).filter(q => q.pos);
      if (path.length < 2) continue;
      pts.push(...path);
      t0 = path[path.length - 1].t + 0.5;
    }
    if (pts.length < 2) return;
    const dur = pts[pts.length - 1].t - pts[0].t;
    p.track = pts;
    p.trackStart = pts[0].t;
    p.trackDur = dur;
    p.wait = p.waitTotal = Math.max(1.5, Math.min(8, dur / 3));
    playPhone.material = phoneIconMat();
    playPhone.scale.set(0.034, 0.056, 1);   // a bit bigger than the look markers
    playPhone.visible = true;
    movePlayPhone(p, 0);
  }
  function movePlayPhone(p, frac) {
    const tt = p.trackStart + frac * p.trackDur, tr = p.track;
    let i = 1;
    while (i < tr.length - 1 && tr[i].t < tt) i++;
    const a = tr[i - 1], b = tr[i], k = b.t > a.t ? Math.min(1, Math.max(0, (tt - a.t) / (b.t - a.t))) : 1;
    playPhone.position.copy(a.pos).lerp(b.pos, k);
  }
  function stepRoutePlay(dt) {
    const p = routePlay;
    if (p.wait > 0) {
      p.wait -= dt;
      if (p.track) movePlayPhone(p, 1 - Math.max(0, p.wait) / p.waitTotal);   // the phone repeats what it did there
      if (p.wait <= 0) { p.look = ''; p.track = null; playPhone.visible = false; }
      return;
    }
    if (p.finished) { routePlay = null; needsRender = true; if (onRouteEnd) onRouteEnd(); return; }   // after the last painting lit up
    p.d += dt * 2;
    let left = p.d, i = 1;
    for (; i < routePts.length; i++) { const L = routePts[i].distanceTo(routePts[i - 1]); if (left <= L) break; left -= L; }
    if (i >= routePts.length) {   // the end: the last painting lights up like the others, then Play stops there
      const last = routePts[routePts.length - 1], k = routeStops.length - 1;
      routeDot.position.copy(last).setY(last.y + 0.25);
      p.stop = k;
      p.look = routeStops[k].name;
      p.wait = Math.min(3, 0.8 + (routeStops[k].seconds || 0) / 10);
      startStopTrack(p, k);
      p.finished = true;
      return;
    }
    const a = routePts[i - 1], b = routePts[i], L = a.distanceTo(b) || 1;
    routeDot.position.copy(a).lerp(b, left / L).setY(a.y + (b.y - a.y) * left / L + 0.25);
    // arrived at the next stop?
    const next = routeStops.findIndex((s, k) => k > p.stop && s.ptIndex !== undefined && s.ptIndex <= i - 1);
    if (next > p.stop) { p.stop = next; p.wait = Math.min(3, 0.8 + (routeStops[next].seconds || 0) / 10); startStopTrack(p, next); p.look = routeStops[next].name; routeDot.position.copy(routePts[routeStops[next].ptIndex]).setY(routePts[routeStops[next].ptIndex].y + 0.25); p.d = 0; for (let q = 1; q <= routeStops[next].ptIndex; q++) p.d += routePts[q].distanceTo(routePts[q - 1]); }
  }

  // Two-point alignment: the caller asks for a click on the model; the point comes back in the
  // model's own coordinates (before alignment)
  const ray = new THREE.Raycaster();
  let pickCb = null, down = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!pickCb || !model || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;   // a drag, not a click
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), camera);
    const hit = ray.intersectObject(model, true)[0];
    if (!hit) return;
    const cb = pickCb;
    pickCb = null;
    renderer.domElement.style.cursor = '';
    const normal = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
    cb(modelGroup.worldToLocal(hit.point.clone()), { world: hit.point.clone(), normal });
  });
  function pick(cb) { pickCb = cb; renderer.domElement.style.cursor = cb ? 'crosshair' : ''; }

  // Wheel: fly toward the point under the pointer (not toward the middle of the room), with a minimum
  // step, so it never slows to a stop; the turning point stays straight ahead, as deep as what is there.
  const wheelRay = new THREE.Ray(), wheelLocal = new THREE.Ray(), wheelInv = new THREE.Matrix4();
  function wheelHit(origin, dir) {   // distance to the model along dir (BVH per mesh, built once), or null
    if (!model) return null;
    let best = null;
    wheelRay.set(origin, dir);
    model.traverse((o) => {
      if (!o.isMesh || !o.visible || !o.geometry.attributes.position) return;
      if (!o.geometry.boundsTree) o.geometry.boundsTree = new MeshBVH(o.geometry);
      wheelLocal.copy(wheelRay).applyMatrix4(wheelInv.copy(o.matrixWorld).invert());
      const h = o.geometry.boundsTree.raycastFirst(wheelLocal, THREE.DoubleSide);
      if (!h) return;
      const d = h.point.applyMatrix4(o.matrixWorld).distanceTo(origin);
      if (best === null || d < best) best = d;
    });
    return best;
  }
  controls.enableZoom = false;
  renderer.domElement.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), camera);
    const dir = ray.ray.direction.clone();
    const toTarget = camera.position.distanceTo(controls.target);
    const dist = wheelHit(camera.position, dir) ?? toTarget;
    const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    const amt = Math.max(-1, Math.min(1, px / 120));          // one notch ≈ 1
    if (amt > 0 && camera.position.length() > camera.far / 3) return;   // far enough out
    const step = -amt * Math.max(0.08, Math.min(dist * 0.2, 3));
    camera.position.addScaledVector(dir, step);
    const fwd = camera.getWorldDirection(new THREE.Vector3());
    const ahead = wheelHit(camera.position, fwd);
    controls.target.copy(camera.position).addScaledVector(fwd, Math.max(0.4, ahead ?? toTarget - step));
    controls.update();
    needsRender = true;
  }, { passive: false });

  // Alignment that puts model point p1 on the floor below A1 and p2 in the direction of A2
  // (scale is kept). a1, a2 = anchor positions in mm.
  function alignFromPoints(m1, m2, a1, a2, scale) {
    const s = Math.abs(+scale) || 1;
    const p1 = new THREE.Vector3(m1.x, m1.y, m1.z), p2 = new THREE.Vector3(m2.x, m2.y, m2.z);
    const w1 = P(a1.x, a1.y, 0), w2 = P(a2.x, a2.y, 0);
    const angModel = Math.atan2(-(p2.z - p1.z), p2.x - p1.x);
    const angWorld = Math.atan2(-(w2.z - w1.z), w2.x - w1.x);
    const rot = angWorld - angModel;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot);
    const p1w = p1.clone().multiplyScalar(s).applyQuaternion(q);
    const modelDist = Math.hypot(p2.x - p1.x, p2.z - p1.z) * s, pozyxDist = Math.hypot(w2.x - w1.x, w2.z - w1.z);
    let deg = rot * 180 / Math.PI;
    deg = ((deg + 540) % 360) - 180;
    return { ox: w1.x - p1w.x, oy: -p1w.y, oz: w1.z - p1w.z, rot: deg, scale: s, modelDist, pozyxDist };
  }  // Mirror the model (or undo it) while the floor points below A1 and A2 stay where they are, so the
  // model flips over the A1-A2 line: for when the visitor moves to the wrong side of the room
  // (Pozyx's own calibration cannot tell left from right)
  function mirrorKeepingAnchors(a, a1, a2) {
    setAlign(a);
    modelGroup.updateMatrixWorld(true);
    const m1 = modelGroup.worldToLocal(P(a1.x, a1.y, 0)), m2 = modelGroup.worldToLocal(P(a2.x, a2.y, 0));
    m1.x = -m1.x; m2.x = -m2.x;   // the same model spots after flipping the model's x
    const r = alignFromPoints(m1, m2, a1, a2, a.scale);
    return { ox: r.ox, oy: r.oy, oz: r.oz, rot: r.rot, scale: -(+a.scale || 1) };
  }

  /* ---------- room lights (setRoomLight): lamps under the ceiling, the walls and pictures shaded ---------- */
  // Lamps spread over the model's floor, a little below its top (or 2.8 m up); in a space made by mapping
  // (small, simple) the first lamp casts shadows too, so the pictures and walls stand out
  let roomLightOn = true, lightSig = '';
  const lamps = new THREE.Group();
  scene.add(lamps);
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  function placeRoomLights() {
    const sig = `${roomLightOn}|${model ? model.uuid : ''}|${decor.children.length}|${modelGroup.matrixWorld.elements.map(e => e.toFixed(3)).join(',')}`;
    if (sig === lightSig) return;
    lightSig = sig;
    for (const l of [...lamps.children]) { lamps.remove(l); if (l.shadow && l.shadow.map) l.shadow.map.dispose(); }
    const on = roomLightOn && !!model;
    hemi.intensity = on ? 1.1 : 2.0; sun.intensity = on ? 0.6 : 1.4;
    renderer.shadowMap.enabled = false;
    if (!on) return;
    const box = modelBox();
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3()), y = box.min.y + Math.min(Math.max(size.y * 0.85, 2.2), 2.8);
    // one lamp per about 25 m² of floor, up to 3 × 3
    const nx = Math.max(1, Math.min(3, Math.round(size.x / 5))), nz = Math.max(1, Math.min(3, Math.round(size.z / 5)));
    const shadows = !!mappedMap;
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const l = new THREE.PointLight(0xfff2dc, 7 / Math.sqrt(nx * nz), 0, 1.2);
      l.position.set(box.min.x + size.x * (i + 0.5) / nx, y, box.min.z + size.z * (j + 0.5) / nz);
      if (shadows && i === 0 && j === 0) {
        l.position.set(box.min.x + size.x / 2, y, box.min.z + size.z / 2);
        l.castShadow = true; l.shadow.mapSize.set(1024, 1024); l.shadow.bias = -0.002; l.shadow.radius = 4;
      }
      lamps.add(l);
    }
    if (shadows) {
      renderer.shadowMap.enabled = true;
      const set = (o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } };
      model.traverse(set); decor.traverse(set);
      // the materials learn about the shadows
      const mats = new Set();
      [model, decor].forEach(g => g.traverse(o => { if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m && mats.add(m)); }));
      for (const m of mats) m.needsUpdate = true;
    }
  }
  function setRoomLight(on) { roomLightOn = !!on; lightSig = ''; needsRender = true; }

  /* ---------- the plan from above (setMiniPlan) ---------- */
  let miniOn = false, miniGeo = null, miniSig = '', miniView = null;
  const PLAN_PX = 200, PLAN_DPR = Math.min(2, window.devicePixelRatio || 1);
  planCv.width = planCv.height = Math.round(PLAN_PX * PLAN_DPR);
  // everything in the room's coordinates, seen from above (x, z): worked out again only when the model,
  // its alignment or the walls change
  function planGeometry() {
    scene.updateMatrixWorld(true);
    const floor = [], walls = [], v = new THREE.Vector3();
    let floorY = Infinity;
    const vertsOf = (o) => {
      const pos = o.geometry.attributes.position, out = [];
      for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld); out.push([v.x, v.y, v.z]); }
      return out;
    };
    if (model) model.traverse((o) => {   // the floor of a mapped space (its own material, kept when joined)
      if (!o.isMesh || !o.geometry.attributes.position) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      if (!(o.name === 'Floor' || mats.some(m => m && /^FLOOR/i.test(m.name || '')))) return;
      const vs = vertsOf(o), idx = o.geometry.index;
      const n = idx ? idx.count : vs.length;
      for (let i = 0; i + 2 < n; i += 3) {
        const t = [0, 1, 2].map(k => vs[idx ? idx.getX(i + k) : i + k]);
        floor.push(t.map(q => [q[0], q[2]]));
        for (const q of t) floorY = Math.min(floorY, q[1]);
      }
    });
    if (!isFinite(floorY)) floorY = 0;
    decor.traverse((o) => {   // the walls: each piece as the line it stands on (the parts above doors left out)
      if (!o.isMesh || (o.userData.wallIndex == null && o.userData.panel == null) || !o.geometry.attributes.position) return;   // walls and the panels standing free
      const vs = vertsOf(o);
      if (Math.min(...vs.map(q => q[1])) > floorY + 1.2) return;
      let a = vs[0], b = vs[0], best = -1;
      for (const p of vs) for (const q of vs) { const d = (p[0] - q[0]) ** 2 + (p[2] - q[2]) ** 2; if (d > best) { best = d; a = p; b = q; } }
      if (best > 0.01) walls.push([[a[0], a[2]], [b[0], b[2]]]);
    });
    const pics = [];
    for (const key of exhibitFrames.keys()) {
      const f = exhibitFrame(key);
      if (!f || Math.abs(f.n.y) > 0.7) continue;
      const sz = exhibitSize(key), w = (sz && sz.w) || 0.6;
      pics.push({ c: [f.c.x, f.c.z], r: [f.r.x, f.r.z], n: [f.n.x, f.n.z], w });
    }
    const pts = [...floor.flat(), ...walls.flat(), ...pics.map(p => p.c)];
    if (!pts.length || (!floor.length && !walls.length)) return null;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    return { floor, walls, pics, x0, x1, z0, z1 };
  }
  function drawMiniPlan() {
    const sig = `${model ? model.uuid : ''}|${decor.children.length}|${decor.visible}|${exhibitFrames.size}|${modelGroup.matrixWorld.elements.map(e => e.toFixed(3)).join(',')}`;
    if (sig !== miniSig) { miniSig = sig; miniGeo = planGeometry(); }
    planCv.hidden = !miniGeo;
    if (!miniGeo) return;
    const g = miniGeo, x = planCv.getContext('2d'), W = planCv.width, pad = 14 * PLAN_DPR;
    const k = (W - 2 * pad) / Math.max(g.x1 - g.x0, g.z1 - g.z0, 1);
    const P = (px, pz) => [W / 2 + (px - (g.x0 + g.x1) / 2) * k, W / 2 + (pz - (g.z0 + g.z1) / 2) * k];
    miniView = { k, cx: (g.x0 + g.x1) / 2, cz: (g.z0 + g.z1) / 2, W };
    x.clearRect(0, 0, W, W);
    x.fillStyle = 'rgba(205, 200, 190, 0.9)';   // the floor
    x.beginPath();   // all its triangles as one shape (no seams between them)
    for (const t of g.floor) { t.forEach(([a, b], i) => { const [u, w] = P(a, b); i ? x.lineTo(u, w) : x.moveTo(u, w); }); x.closePath(); }
    x.fill('nonzero');
    x.strokeStyle = '#4a4f57'; x.lineWidth = 3.5 * PLAN_DPR; x.lineCap = 'round';   // the walls
    for (const [a, b] of g.walls) { const [u1, w1] = P(...a), [u2, w2] = P(...b); x.beginPath(); x.moveTo(u1, w1); x.lineTo(u2, w2); x.stroke(); }
    x.strokeStyle = '#d4a24a'; x.lineWidth = 3 * PLAN_DPR;   // the pictures, a little in front of their wall
    for (const p of g.pics) {
      const c = [p.c[0] + p.n[0] * 0.08, p.c[1] + p.n[1] * 0.08], h = Math.max(p.w, 0.25) / 2;
      const [u1, w1] = P(c[0] - p.r[0] * h, c[1] - p.r[1] * h), [u2, w2] = P(c[0] + p.r[0] * h, c[1] + p.r[1] * h);
      x.beginPath(); x.moveTo(u1, w1); x.lineTo(u2, w2); x.stroke();
    }
    if (routePts.length > 1) {   // the route, and its stops numbered
      x.strokeStyle = '#3987e5'; x.lineWidth = 2 * PLAN_DPR; x.beginPath();
      routePts.forEach((q, i) => { const [u, w] = P(q.x, q.z); i ? x.lineTo(u, w) : x.moveTo(u, w); }); x.stroke();
      x.font = `bold ${10 * PLAN_DPR}px system-ui, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
      routeStops.forEach((st, i) => {
        const at = st.at || (st.ptIndex != null && routePts[st.ptIndex]);
        if (!at) return;
        const [u, w] = P(at.x, at.z);
        x.fillStyle = '#3987e5'; x.beginPath(); x.arc(u, w, 7 * PLAN_DPR, 0, Math.PI * 2); x.fill();
        x.fillStyle = '#fff'; x.fillText(String(i + 1), u, w + 0.5);
      });
    }
    for (const f of figures.values()) {   // the visitors
      if (!f.group.visible) continue;
      const [u, w] = P(f.group.position.x, f.group.position.z);
      x.fillStyle = '#3fd47a'; x.beginPath(); x.arc(u, w, 5 * PLAN_DPR, 0, Math.PI * 2); x.fill();
    }
    // where the view looks from, and which way
    const cp = camera.position, d = new THREE.Vector3();
    camera.getWorldDirection(d);
    let [cu, cw] = P(cp.x, cp.z);
    const m = 8 * PLAN_DPR;   // outside the plan (looking from far off): at its edge
    cu = Math.max(m, Math.min(W - m, cu)); cw = Math.max(m, Math.min(W - m, cw));
    const ang = Math.atan2(d.z, d.x), half = (camera.fov * camera.aspect / 2) * Math.PI / 180, L = 26 * PLAN_DPR;
    x.fillStyle = 'rgba(255, 255, 255, 0.28)'; x.beginPath(); x.moveTo(cu, cw);
    x.arc(cu, cw, L, ang - Math.min(half, 1.2), ang + Math.min(half, 1.2)); x.closePath(); x.fill();
    x.fillStyle = '#fff'; x.beginPath(); x.arc(cu, cw, 4.5 * PLAN_DPR, 0, Math.PI * 2); x.fill();
  }
  planCv.addEventListener('click', (e) => {   // the view moves there (looking the same way)
    if (!miniView) return;
    const b = planCv.getBoundingClientRect(), s = miniView.W / b.width;
    const px = (e.clientX - b.left) * s, pz = (e.clientY - b.top) * s;
    const wx = miniView.cx + (px - miniView.W / 2) / miniView.k, wz = miniView.cz + (pz - miniView.W / 2) / miniView.k;
    const dx = wx - controls.target.x, dz = wz - controls.target.z;
    controls.target.x += dx; controls.target.z += dz; camera.position.x += dx; camera.position.z += dz;
    controls.update(); needsRender = true;
  });
  function setMiniPlan(on) { miniOn = !!on; miniSig = ''; if (!miniOn) planCv.hidden = true; needsRender = true; }

  return {
    _camera: camera, _controls: controls,   // for testing
    setMiniPlan, setRoomLight,
    get lamps() { return lamps.children.length; },   // for testing
    get miniPlan() { return miniOn && !planCv.hidden ? { walls: miniGeo.walls.length, floor: miniGeo.floor.length, pics: miniGeo.pics.length } : null; },   // for testing
    show() { if (!running) { running = true; needsRender = true; resize(); requestAnimationFrame(frame); } },
    hide() { running = false; label.hidden = true; },
    // everything let go: model, WebGL context, canvas (for a view used once, e.g. to measure)
    dispose() {
      running = false; resizeObs.disconnect(); removeModel(); decor.clear();
      controls.dispose(); renderer.dispose(); renderer.forceContextLoss();
      renderer.domElement.remove(); label.remove();
    },
    setDecor(obj) { decor.clear(); if (obj) decor.add(obj); needsRender = true; },
    setDecorVisible(v) { decor.visible = !!v; needsRender = true; },
    loadModel, removeModel, setAlign, mirrorKeepingAnchors, setUpright, resetView, pick, alignFromPoints, glowMatches, modelNames, exhibitSize,
    get hasModel() { return !!model; },
    get hasExhibits() { return exhibitFrames.size > 0; },
    get model() { return model; },
    get mappedMap() { return mappedMap; },
    get stats() { return stats; },
    suggestPlan, setPlan, showPlan, movePlanAnchor, pickPlanCentre, findRooms, selectRoom,
    showRoute, clearRoute, playRoute, setLookPhones, setRouteLabels, highlightStop,
    // the route as shown, in room coordinates: for drawing it elsewhere (the 360° view of app/twin.html)
    routeData() {
      return {
        pts: routePts.map(p => p.clone()),
        stops: routeStops.map((s) => ({
          name: s.name, seconds: s.seconds || 0, ptIndex: s.ptIndex, at: s.at ? s.at.clone() : null, poster: s.poster ? s.poster.clone() : null,
          frame: s.frame ? { c: s.frame.c.clone(), n: s.frame.n.clone(), u: s.frame.u.clone(), r: s.frame.r.clone() } : null,
          phones: (s.looks || []).map(lk => lookPhoneSpot(s, lk)).filter(Boolean).map(p => p.clone()),
        })),
      };
    },
    get routePlaying() { return !!routePlay; },
    set onRouteEnd(fn) { onRouteEnd = fn; },
    get playPhonePos() { return playPhone.visible ? playPhone.position.toArray().map(v => +v.toFixed(2)) : null; },   // for testing
    get roomId() { return roomId; },
    roomAt(p) { const r = roomAt(p); return r ? r.id : null; },
    set onRoomClick(fn) { onRoomClick = fn; },
    get planCentre() { return planCentre; },
    set planCentre(p) { planCentre = p ? new THREE.Vector3(p.x, p.y || 0, p.z) : null; },
    get plan() { return plan; },
    set onCoverage(fn) { onCoverage = fn; },
    setShowAs(v) { if (['phone', 'person', 'both'].includes(v)) { showAs = v; needsRender = true; lastStateKey = ''; } },
    setQuality,
  };
}
