// Full-screen 360° viewer: look around by turning the phone, or by dragging (computer, or a phone
// without motion sensors). openPanoViewer(src, { title }) - src is an image URL or a canvas.
import * as THREE from 'three';

export function deviceQuaternion(alpha, beta, gamma, orient, out = new THREE.Quaternion()) {
  // W3C device orientation (degrees) -> camera quaternion (three.js DeviceOrientationControls)
  const d = Math.PI / 180;
  const euler = new THREE.Euler(beta * d, alpha * d, -gamma * d, 'YXZ');
  out.setFromEuler(euler);
  out.multiply(new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)));   // the camera looks out of the back
  out.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -orient * d));
  return out;
}
export const screenAngle = () => (screen.orientation && typeof screen.orientation.angle === 'number') ? screen.orientation.angle : (window.orientation || 0);

export function openPanoViewer(src, { title = '360° view' } = {}) {
  const wrap = document.createElement('div');
  wrap.style.cssText = 'position:fixed; inset:0; z-index:1000; background:#000; touch-action:none';
  wrap.innerHTML = `<div style="position:absolute; left:0; right:0; top:0; z-index:2; display:flex; align-items:center; gap:10px;
      padding:calc(env(safe-area-inset-top, 0px) + 10px) calc(env(safe-area-inset-right, 0px) + 12px) 10px calc(env(safe-area-inset-left, 0px) + 12px);
      background:linear-gradient(#000a, #0000); color:#fff; font:600 16px/1.3 system-ui, sans-serif">
      <span style="flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap"></span>
      <button type="button" style="font:600 15px system-ui, sans-serif; padding:10px 16px; border-radius:999px; border:0; background:#fff; color:#111">Close</button>
    </div>
    <div style="position:absolute; left:0; right:0; bottom:calc(env(safe-area-inset-bottom, 0px) + 18px); z-index:2; text-align:center; color:#fffc; font:14px system-ui, sans-serif; pointer-events:none">Turn the phone, or drag, to look around</div>`;
  wrap.querySelector('span').textContent = title;
  document.body.appendChild(wrap);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.style.cssText = 'position:absolute; inset:0; width:100%; height:100%';
  wrap.appendChild(renderer.domElement);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(75, 1, 0.1, 100);
  const tex = typeof src === 'string' ? new THREE.TextureLoader().load(src) : new THREE.CanvasTexture(src);
  tex.colorSpace = THREE.SRGBColorSpace;
  // seen from the inside: the geometry is mirrored (a negative mesh scale would not do, three.js
  // corrects it), so the picture is the right way round and faces inwards
  const geo = new THREE.SphereGeometry(50, 64, 40);
  geo.scale(-1, 1, 1);
  const sphere = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex }));
  sphere.rotation.y = -Math.PI / 2;   // the image's centre in front (-z)
  scene.add(sphere);

  // looking direction: the phone's orientation (if it has sensors) plus what the visitor dragged
  let dev = null, yawOff = null, dragYaw = 0, dragPitch = 0, fov = 75;
  const qDev = new THREE.Quaternion(), qYaw = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  const onOri = (e) => {
    if (e.alpha == null) return;
    deviceQuaternion(e.alpha, e.beta, e.gamma, screenAngle(), qDev);
    dev = true;
    if (yawOff === null) {   // start facing the middle of the picture, whichever way the phone points
      const f = new THREE.Vector3(0, 0, -1).applyQuaternion(qDev);
      yawOff = -Math.atan2(-f.x, -f.z);
    }
  };
  window.addEventListener('deviceorientation', onOri);
  let drag = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; renderer.domElement.setPointerCapture(e.pointerId); });
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const k = fov / renderer.domElement.clientHeight * Math.PI / 180;
    dragYaw += (e.clientX - drag.x) * k;
    dragPitch = Math.max(-1.5, Math.min(1.5, dragPitch + (e.clientY - drag.y) * k));
    drag = { x: e.clientX, y: e.clientY };
  });
  renderer.domElement.addEventListener('pointerup', () => { drag = null; });
  renderer.domElement.addEventListener('wheel', (e) => { fov = Math.max(35, Math.min(100, fov + e.deltaY * 0.05)); e.preventDefault(); }, { passive: false });

  const resize = () => {
    const w = wrap.clientWidth, h = wrap.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
  };
  window.addEventListener('resize', resize);
  resize();
  let open = true;
  renderer.setAnimationLoop(() => {
    if (!open) return;
    camera.fov = fov;
    camera.updateProjectionMatrix();
    if (dev) {
      qYaw.setFromAxisAngle(up, (yawOff || 0) + dragYaw);
      camera.quaternion.copy(qYaw).multiply(qDev);
    } else {
      camera.quaternion.setFromEuler(new THREE.Euler(dragPitch, dragYaw, 0, 'YXZ'));
    }
    renderer.render(scene, camera);
  });
  const close = () => {
    open = false;
    renderer.setAnimationLoop(null);
    window.removeEventListener('deviceorientation', onOri);
    window.removeEventListener('resize', resize);
    tex.dispose(); sphere.geometry.dispose(); sphere.material.dispose(); renderer.dispose();
    wrap.remove();
  };
  wrap.querySelector('button').onclick = close;
  return { close };
}
