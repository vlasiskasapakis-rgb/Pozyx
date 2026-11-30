// Recognising an AR image in one camera picture (the same recognition the visitor app uses, MindAR),
// to measure where the picture hangs: its middle, the way it faces and its top, in the phone's AR
// coordinates (WebXR). Used by app/map.html when you tap Mark.
const MINDAR = 'https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image.prod.js';

// K: the camera's pixel focal lengths and centre for a picture of w x h pixels, from the WebXR view's
// projection matrix (column-major). The camera picture of WebXR's "camera-access" lines up with the view.
export function intrinsicsFrom(proj, w, h) {
  return { fx: proj[0] * w / 2, fy: proj[5] * h / 2, cx: (1 - proj[8]) * w / 2, cy: (1 + proj[9]) * h / 2 };
}

export async function createRecognizer(mindBuffer) {
  await import(MINDAR);
  const { Controller } = window.MINDAR.IMAGE;
  let ctl = null, key = '';
  function controllerFor(w, h, K) {
    const k = [w, h, K.fx, K.fy, K.cx, K.cy].map(v => Math.round(v)).join(',');
    if (ctl && k === key) return ctl;
    if (ctl) try { ctl.dispose(); } catch (e) {}
    ctl = new Controller({ inputWidth: w, inputHeight: h, maxTrack: 1 });
    // this camera's own lens instead of MindAR's assumed 45° view, so distances come out right
    ctl.projectionTransform = [[K.fx, 0, K.cx], [0, K.fy, K.cy], [0, 0, 1]];
    ctl.addImageTargetsFromBuffer(mindBuffer.slice(0));
    key = k;
    return ctl;
  }
  return {
    // warm up (the first run builds the graphics programs and is slow)
    async warm(w, h, K) {
      const c = controllerFor(w, h, K), cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      c.dummyRun(cv);
    },
    // canvas: the camera picture (top row first). Returns null, or the pose of image targetIndex:
    // R (3x3, rows) and t in the camera's own axes (x right, y down, z ahead), in the image's pixels,
    // with the image's size in those pixels (dims [w, h])
    async find(canvas, K, targetIndex) {
      const c = controllerFor(canvas.width, canvas.height, K);
      const { featurePoints } = await c.detect(canvas);
      if (!featurePoints || !featurePoints.length) return null;
      let { modelViewTransform: m } = await c.match(featurePoints, targetIndex);
      if (!m) return null;
      // one round of tracking makes it more exact
      try {
        const tr = await c.track(canvas, m, targetIndex);
        const m2 = tr && tr.worldCoords && tr.worldCoords.length >= 4 ? await c.trackUpdate(m, tr) : null;
        if (m2) m = m2;
      } catch (e) {}
      return { R: [m[0].slice(0, 3), m[1].slice(0, 3), m[2].slice(0, 3)], t: [m[0][3], m[1][3], m[2][3]], dims: c.markerDimensions[targetIndex] };
    },
  };
}

// The picture's middle, facing and top in AR coordinates. found: from find(); widthM: its real width
// (meters); view: the WebXR view's pose matrix (column-major 16) when the picture was taken.
export function poseInWorld(found, widthM, view) {
  const { R, t, dims } = found, [mw, mh] = dims, s = widthM / mw;
  const col = (j) => [R[0][j], R[1][j], R[2][j]];
  // in the camera's axes (x right, y down, z ahead)
  const c = [0, 1, 2].map(i => (R[i][0] * mw / 2 + R[i][1] * mh / 2 + t[i]) * s);
  let n = col(2).map(v => -v);                   // the image's z goes into it: its face is the other way
  if (n[0] * c[0] + n[1] * c[1] + n[2] * c[2] > 0) n = n.map(v => -v);   // facing the camera
  const up = col(1).map(v => -v);                // the image's y goes down: its top is the other way
  // camera axes -> WebXR view axes (x right, y up, z back) -> AR world
  const toView = (v) => [v[0], -v[1], -v[2]];
  const M = view;
  const point = (p) => [0, 1, 2].map(i => M[i] * p[0] + M[4 + i] * p[1] + M[8 + i] * p[2] + M[12 + i]);
  const dir = (d) => [0, 1, 2].map(i => M[i] * d[0] + M[4 + i] * d[1] + M[8 + i] * d[2]);
  return { pos: point(toView(c)), normal: dir(toView(n)), up: dir(toView(up)), distance: Math.hypot(...c) };
}

// The middle of the image on the camera picture (pixels), to tell whether it is near the aim
export function centreOnPicture(found, K) {
  const { R, t, dims } = found, [mw, mh] = dims;
  const c = [0, 1, 2].map(i => R[i][0] * mw / 2 + R[i][1] * mh / 2 + t[i]);
  return [K.fx * c[0] / c[2] + K.cx, K.fy * c[1] / c[2] + K.cy];
}
