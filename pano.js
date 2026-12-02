// 360° panoramas from phone photos: where to aim, and stitching the photos into one equirectangular
// image (2:1, longitude across, latitude down), using the phone's own orientation for each photo.
//
// Directions use three.js world axes: y up, the first photo looking along -z. A photo's orientation
// is a quaternion [x, y, z, w] turning the camera's own axes (x right, y up, looking along -z) into
// world axes, as three.js DeviceOrientationControls gives it.

const D = Math.PI / 180;

// Where to aim: a ring at the horizon, rings 45° up and down, straight up and straight down.
// yaw: degrees to the right of the first photo; pitch: degrees up.
export function captureTargets() {
  const t = [];
  for (let i = 0; i < 12; i++) t.push({ yaw: i * 30, pitch: 0 });
  for (let i = 0; i < 8; i++) t.push({ yaw: i * 45 + 22.5, pitch: 45 });
  for (let i = 0; i < 8; i++) t.push({ yaw: i * 45 + 22.5, pitch: -45 });
  t.push({ yaw: 0, pitch: 89 }, { yaw: 0, pitch: -89 });
  return t.map((x, i) => ({ ...x, id: i, dir: dirFrom(x.yaw, x.pitch) }));
}
// unit direction for a yaw (to the right) and pitch (up), in degrees
export function dirFrom(yaw, pitch) {
  const a = yaw * D, b = pitch * D;
  return [Math.sin(a) * Math.cos(b), Math.sin(b), -Math.cos(a) * Math.cos(b)];
}
// 3x3 rotation matrix (row-major) of a quaternion
export function matFromQuat([x, y, z, w]) {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}
// the camera's forward direction (-z) in world axes
export function forwardOf(q) { const m = matFromQuat(q); return [-m[2], -m[5], -m[8]]; }
// a quaternion turned about the vertical axis by `yaw` degrees (used to make the first photo face -z)
export function yawQuat(yawDeg) { const h = yawDeg * D / 2; return [0, Math.sin(h), 0, Math.cos(h)]; }
export function mulQuat(a, b) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}

// Stitch photos into an equirectangular image.
// shots: [{ data: ImageData, q: [x,y,z,w] }]; fovDeg: the camera's angle across the photo's LONG side.
// Each photo is laid onto the sphere where the phone pointed, and overlapping photos are blended
// with weights that fall off towards their edges, so seams are soft. Returns ImageData (w x h).
export async function stitch(shots, { width = 2048, fovDeg = 66, onProgress, seam = false } = {}) {
  const W = width, H = width / 2, n = W * H;
  const acc = new Float32Array(n * 3), wsum = new Float32Array(n);
  const acc2 = seam ? new Float32Array(n) : null, cnt = seam ? new Uint8Array(n) : null;   // for the seam check: brightness spread where photos overlap
  // per column: sin/cos of longitude; per row: sin/cos of latitude
  const sinLon = new Float32Array(W), cosLon = new Float32Array(W), sinLat = new Float32Array(H), cosLat = new Float32Array(H);
  for (let i = 0; i < W; i++) { const lon = ((i + 0.5) / W) * 2 * Math.PI - Math.PI; sinLon[i] = Math.sin(lon); cosLon[i] = Math.cos(lon); }
  for (let j = 0; j < H; j++) { const lat = Math.PI / 2 - ((j + 0.5) / H) * Math.PI; sinLat[j] = Math.sin(lat); cosLat[j] = Math.cos(lat); }
  for (let s = 0; s < shots.length; s++) {
    const { data, q } = shots[s], iw = data.width, ih = data.height, px = data.data;
    const f = (Math.max(iw, ih) / 2) / Math.tan(fovDeg * D / 2);
    const m = matFromQuat(q);   // camera -> world; world -> camera is its transpose
    const fw = [-m[2], -m[5], -m[8]];
    // the part of the sphere this photo can reach: its half-diagonal angle around its centre
    const half = Math.atan(Math.hypot(iw, ih) / 2 / f) + 0.02;
    const cosHalf = Math.cos(half);
    const latF = Math.asin(Math.max(-1, Math.min(1, fw[1])));
    const j0 = Math.max(0, Math.floor((Math.PI / 2 - (latF + half)) / Math.PI * H)), j1 = Math.min(H - 1, Math.ceil((Math.PI / 2 - (latF - half)) / Math.PI * H));
    const edge = Math.min(iw, ih) / 2;
    for (let j = j0; j <= j1; j++) {
      const sl = sinLat[j], cl = cosLat[j];
      for (let i = 0; i < W; i++) {
        // world direction of this pixel: lon 0 = -z, lon 90° = +x
        const dx = cl * sinLon[i], dy = sl, dz = -cl * cosLon[i];
        if (dx * fw[0] + dy * fw[1] + dz * fw[2] < cosHalf) continue;
        // into the camera's axes (transpose)
        const cx = m[0] * dx + m[3] * dy + m[6] * dz, cy = m[1] * dx + m[4] * dy + m[7] * dz, cz = m[2] * dx + m[5] * dy + m[8] * dz;
        if (cz >= -1e-6) continue;   // behind the camera
        const u = iw / 2 + f * cx / -cz, v = ih / 2 - f * cy / -cz;
        if (u < 0 || v < 0 || u >= iw - 1 || v >= ih - 1) continue;
        // weight: 0 at the photo's edges, 1 in the middle (squared for softer seams)
        let wgt = Math.min(u, iw - 1 - u, v, ih - 1 - v) / edge;
        wgt = Math.min(1, wgt) ** 2 + 1e-4;
        // bilinear sample
        const u0 = u | 0, v0 = v | 0, fu = u - u0, fv = v - v0, k = (v0 * iw + u0) * 4, k2 = k + iw * 4;
        const a = (1 - fu) * (1 - fv), b = fu * (1 - fv), c = (1 - fu) * fv, d = fu * fv;
        const o = (j * W + i);
        acc[o * 3] += wgt * (px[k] * a + px[k + 4] * b + px[k2] * c + px[k2 + 4] * d);
        acc[o * 3 + 1] += wgt * (px[k + 1] * a + px[k + 5] * b + px[k2 + 1] * c + px[k2 + 5] * d);
        acc[o * 3 + 2] += wgt * (px[k + 2] * a + px[k + 6] * b + px[k2 + 2] * c + px[k2 + 6] * d);
        wsum[o] += wgt;
        if (seam) {
          const lum = (px[k] + px[k + 1] + px[k + 2]) / 3;
          acc2[o] += wgt * lum * lum;
          if (cnt[o] < 255) cnt[o]++;
        }
      }
    }
    if (onProgress) onProgress((s + 1) / shots.length);
    await new Promise(r => setTimeout(r));   // keep the page responsive
  }
  const out = new ImageData(W, H), od = out.data;
  let holes = 0;
  for (let o = 0; o < n; o++) {
    const w = wsum[o];
    if (w > 0) { od[o * 4] = acc[o * 3] / w; od[o * 4 + 1] = acc[o * 3 + 1] / w; od[o * 4 + 2] = acc[o * 3 + 2] / w; }
    else { od[o * 4] = od[o * 4 + 1] = od[o * 4 + 2] = 128; holes++; }   // not photographed: neutral grey
    od[o * 4 + 3] = 255;
  }
  out.holes = holes / n;
  if (seam) {   // how much overlapping photos disagree (lower = the photos line up better)
    let sum = 0, m = 0;
    for (let o = 0; o < n; o++) {
      if (cnt[o] < 2) continue;
      const w = wsum[o], mean = (acc[o * 3] + acc[o * 3 + 1] + acc[o * 3 + 2]) / 3 / w;
      sum += Math.max(0, acc2[o] / w - mean * mean); m++;
    }
    out.seam = m ? sum / m : Infinity;
  }
  return out;
}

// The camera's angle is not known exactly (it differs between phones): try a range and keep the one
// where overlapping photos agree best, on a small version of the panorama
// Phone main cameras see about 60-75° across the long side; plain scenes (white walls, the same
// pattern everywhere) give no clear answer, and then the usual value is used.
export const DEFAULT_FOV = 66;
export async function estimateFov(shots, { from = 54, to = 80, onProgress } = {}) {
  let best = null, worst = 0, steps = 0;
  const total = Math.ceil((to - from) / 3) + 1 + 5;
  const tryFov = async (f) => {
    const r = await stitch(shots, { width: 384, fovDeg: f, seam: true });
    if (onProgress) onProgress(++steps / total);
    if (!best || r.seam < best.seam) best = { fov: f, seam: r.seam };
    if (Number.isFinite(r.seam)) worst = Math.max(worst, r.seam);
  };
  for (let f = from; f <= to; f += 3) await tryFov(f);
  // no clear winner (less than 15% better than the worst): keep the usual angle
  if (!best || !Number.isFinite(best.seam) || worst - best.seam < 0.15 * worst) return DEFAULT_FOV;
  const c = best.fov;
  for (const f of [c - 2, c - 1, c + 1, c + 2]) if (f >= from && f <= to) await tryFov(f);
  return best.fov;
}

// For testing: what a camera with orientation q would see of an equirectangular image (nearest pixel)
export function viewFromEquirect(eq, q, { width = 480, height = 640, fovDeg = 66 } = {}) {
  const out = new ImageData(width, height), m = matFromQuat(q), f = (Math.max(width, height) / 2) / Math.tan(fovDeg * D / 2);
  for (let v = 0; v < height; v++) for (let u = 0; u < width; u++) {
    const cx = (u + 0.5 - width / 2) / f, cy = -(v + 0.5 - height / 2) / f, cz = -1;
    const x = m[0] * cx + m[1] * cy + m[2] * cz, y = m[3] * cx + m[4] * cy + m[5] * cz, z = m[6] * cx + m[7] * cy + m[8] * cz;
    const len = Math.hypot(x, y, z), lon = Math.atan2(x, -z), lat = Math.asin(y / len);
    const i = Math.min(eq.width - 1, Math.floor((lon + Math.PI) / (2 * Math.PI) * eq.width)), j = Math.min(eq.height - 1, Math.floor((Math.PI / 2 - lat) / Math.PI * eq.height));
    const k = (j * eq.width + i) * 4, o = (v * width + u) * 4;
    out.data[o] = eq.data[k]; out.data[o + 1] = eq.data[k + 1]; out.data[o + 2] = eq.data[k + 2]; out.data[o + 3] = 255;
  }
  return out;
}
// a quaternion that makes the camera look at yaw/pitch (degrees), upright
export function quatFromYawPitch(yaw, pitch) {
  const qy = yawQuat(-yaw), hp = pitch * D / 2, qx = [Math.sin(hp), 0, 0, Math.cos(hp)];
  return mulQuat(qy, qx);
}

// Stitch photos whose exact camera is known (WebXR: app/map.html): each shot has its rotation
// m (3x3 row-major, camera axes -> world; camera looks along -z, y up) and lens K {fx, fy, cx, cy} in its
// own pixels. Same equirectangular layout and soft seams as stitch(); `step` lets the page breathe.
export async function stitchPosed(shots, { width = 3072, onProgress, seam = false } = {}) {
  const W = width, H = width / 2, n = W * H;
  const acc = new Float32Array(n * 3), wsum = new Float32Array(n);
  const acc2 = seam ? new Float32Array(n) : null, cnt = seam ? new Uint8Array(n) : null;
  const sinLon = new Float32Array(W), cosLon = new Float32Array(W), sinLat = new Float32Array(H), cosLat = new Float32Array(H);
  for (let i = 0; i < W; i++) { const lon = ((i + 0.5) / W) * 2 * Math.PI - Math.PI; sinLon[i] = Math.sin(lon); cosLon[i] = Math.cos(lon); }
  for (let j = 0; j < H; j++) { const lat = Math.PI / 2 - ((j + 0.5) / H) * Math.PI; sinLat[j] = Math.sin(lat); cosLat[j] = Math.cos(lat); }
  let t0 = performance.now();
  for (let s = 0; s < shots.length; s++) {
    const { data, m, K } = shots[s], iw = data.width, ih = data.height, px = data.data;
    const fw = [-m[2], -m[5], -m[8]];
    const half = Math.atan(Math.hypot(Math.max(K.cx, iw - K.cx) / K.fx, Math.max(K.cy, ih - K.cy) / K.fy)) + 0.02;
    const cosHalf = Math.cos(half);
    const latF = Math.asin(Math.max(-1, Math.min(1, fw[1])));
    const j0 = Math.max(0, Math.floor((Math.PI / 2 - (latF + half)) / Math.PI * H)), j1 = Math.min(H - 1, Math.ceil((Math.PI / 2 - (latF - half)) / Math.PI * H));
    const edge = Math.min(iw, ih) / 2;
    for (let j = j0; j <= j1; j++) {
      const sl = sinLat[j], cl = cosLat[j];
      for (let i = 0; i < W; i++) {
        const dx = cl * sinLon[i], dy = sl, dz = -cl * cosLon[i];
        if (dx * fw[0] + dy * fw[1] + dz * fw[2] < cosHalf) continue;
        const cx = m[0] * dx + m[3] * dy + m[6] * dz, cy = m[1] * dx + m[4] * dy + m[7] * dz, cz = m[2] * dx + m[5] * dy + m[8] * dz;
        if (cz >= -1e-6) continue;
        const u = K.cx + K.fx * cx / -cz, v = K.cy - K.fy * cy / -cz;
        if (u < 0 || v < 0 || u >= iw - 1 || v >= ih - 1) continue;
        let wgt = Math.min(u, iw - 1 - u, v, ih - 1 - v) / edge;
        wgt = Math.min(1, wgt) ** 2 + 1e-4;
        const u0 = u | 0, v0 = v | 0, fu = u - u0, fv = v - v0, k = (v0 * iw + u0) * 4, k2 = k + iw * 4;
        const a = (1 - fu) * (1 - fv), b = fu * (1 - fv), c = (1 - fu) * fv, d = fu * fv;
        const o = j * W + i;
        const r = px[k] * a + px[k + 4] * b + px[k2] * c + px[k2 + 4] * d;
        const g = px[k + 1] * a + px[k + 5] * b + px[k2 + 1] * c + px[k2 + 5] * d;
        const bl = px[k + 2] * a + px[k + 6] * b + px[k2 + 2] * c + px[k2 + 6] * d;
        acc[o * 3] += wgt * r; acc[o * 3 + 1] += wgt * g; acc[o * 3 + 2] += wgt * bl;
        wsum[o] += wgt;
        if (seam) { const lum = (r + g + bl) / 3; acc2[o] += wgt * lum * lum; if (cnt[o] < 255) cnt[o]++; }
      }
      if (performance.now() - t0 > 30) { await new Promise(res => setTimeout(res)); t0 = performance.now(); }
    }
    if (onProgress) onProgress((s + 1) / shots.length);
  }
  const out = new ImageData(W, H), od = out.data;
  let holes = 0;
  for (let o = 0; o < n; o++) {
    const w = wsum[o];
    if (w > 0) { od[o * 4] = acc[o * 3] / w; od[o * 4 + 1] = acc[o * 3 + 1] / w; od[o * 4 + 2] = acc[o * 3 + 2] / w; }
    else { od[o * 4] = od[o * 4 + 1] = od[o * 4 + 2] = 128; holes++; }
    od[o * 4 + 3] = 255;
  }
  out.holes = holes / n;
  if (seam) {
    let sum = 0, c = 0;
    for (let o = 0; o < n; o++) {
      if (cnt[o] < 2) continue;
      const w = wsum[o], mean = (acc[o * 3] + acc[o * 3 + 1] + acc[o * 3 + 2]) / 3 / w;
      sum += Math.max(0, acc2[o] / w - mean * mean); c++;
    }
    out.seam = c ? sum / c : Infinity;
  }
  return out;
}
