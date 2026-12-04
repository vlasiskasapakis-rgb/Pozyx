// A scan made for a Digital Twin (scan.html / center.html opened with ?twin=<id>, from the twin's
// "3D space"): it needs the owner's account, its links lead back to the twin, and Save makes the scan the
// twin's 3D model (room_model). Without ?twin= the pages keep saving to the scans list (room_scans).

const twinId = new URLSearchParams(location.search).get('twin');

// null: not for a twin. Otherwise { id, name } or { error }; sends to the sign-in page when needed.
export async function twinMode(db) {
  if (!twinId) return null;
  const back = `../app/twin.html?id=${encodeURIComponent(twinId)}#space`;
  document.querySelectorAll('a[href="index.html"]').forEach(a => { a.href = back; a.textContent = '← Back to the Digital Twin'; });
  if (!db || !db.configured || !db.configured()) return { error: 'No database set in pozyx_db.js.' };
  if (!db.auth.user) {
    location.href = '../app/index.html?next=' + encodeURIComponent('../scan/' + location.pathname.split('/').pop() + location.search);
    return { error: 'Sign in first.' };
  }
  db.setTwin(twinId);
  try {
    const tw = (await db.request(`twins?select=name&id=eq.${encodeURIComponent(twinId)}`))[0];
    if (!tw) return { error: 'This Digital Twin does not exist or is not yours.' };
    document.querySelectorAll('a[href="' + back + '"]').forEach(a => { a.textContent = `← ${tw.name}`; });
    return { id: twinId, name: tw.name, back };
  } catch (e) { return { error: `Could not load: ${e.message}` }; }
}

// Makes the scan the twin's 3D model. false when the curator keeps the old model.
export async function saveToTwin(db, glb, info, name) {
  const old = (await db.request('room_model?select=*'))[0] || null;
  if (old && old.model_path && !confirm(`Replace the twin's 3D model (${old.model_name})? The images placed on it go too.`)) return false;
  const stamp = Date.now().toString(36), path = `room/${stamp}_scan.glb`, infoPath = `room/${stamp}_scan.json`;
  await db.uploadFile(path, glb, 'model/gltf-binary');
  await db.uploadFile(infoPath, new Blob([JSON.stringify({ name, ...info })], { type: 'application/json' }), 'application/json');
  const cfg = { id: 'current', offset_x: 0, offset_y: 0, offset_z: 0, rotation_deg: 0, scale: 1, z_up: null,
    model_path: path, model_name: name, model_type: 'glb', model_files: { ':scan': infoPath }, updated_at_unix_ms: Date.now() };
  await db.upsert('room_model', [cfg], 'id');
  // the old model's files (a mapped space's 360° photos stay, like when mapping again)
  if (old) db.removeFiles([old.model_path, ...Object.values(old.model_files || {}).flat()].filter(Boolean)).catch(() => {});
  return true;
}
