// The text read aloud for each AR image: written in the AR editor (under the image, for each visitor
// category and language) and shown on the phone in a card under the picture, read aloud by the phone
// when the visitor points the camera at it. Not drawn in AR over the painting.
//
// Kept in one file per twin, narration/narration.json in the "ar" bucket (the owner writes it, anyone
// may read it), so no new database table is needed:
// { version: 1, texts: { <target id>: { <category id>: { <language code>: text } } } }

export const NARRATION_FILE = 'narration/narration.json';

export async function loadNarration(db) {
  const r = await fetch(db.fileUrl(NARRATION_FILE) + '?t=' + Date.now(), { cache: 'no-store' });
  if (r.status === 404 || r.status === 400) return { version: 1, texts: {} };   // none yet
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  const data = await r.json().catch(() => null);
  return data && data.texts && typeof data.texts === 'object' ? data : { version: 1, texts: {} };
}

export async function saveNarration(db, data) {
  const blob = new Blob([JSON.stringify({ version: 1, texts: data.texts })], { type: 'application/json' });
  await db.uploadFile(NARRATION_FILE, blob, 'application/json');
}

export function narrationText(data, targetId, aud, lang) {
  const t = data && data.texts && data.texts[targetId];
  return (t && t[aud || ''] && t[aud || ''][lang || '']) || '';
}

export function setNarrationText(data, targetId, aud, lang, text) {
  const T = data.texts;
  const a = aud || '', l = lang || '';
  if (!T[targetId]) T[targetId] = {};
  if (!T[targetId][a]) T[targetId][a] = {};
  if (text) T[targetId][a][l] = text;
  else {
    delete T[targetId][a][l];
    if (!Object.keys(T[targetId][a]).length) delete T[targetId][a];
    if (!Object.keys(T[targetId]).length) delete T[targetId];
  }
}

// The phone's voice for a language
export const SPEECH_LANG = { el: 'el-GR', en: 'en-GB', it: 'it-IT', es: 'es-ES', fr: 'fr-FR', de: 'de-DE' };
export function speakText(text, lang) {
  if (!window.speechSynthesis) return;
  speechSynthesis.cancel();
  if (!text) return;
  const u = new SpeechSynthesisUtterance(text);
  const code = SPEECH_LANG[lang] || lang || 'en-GB';
  u.lang = code;
  const v = speechSynthesis.getVoices().find(x => x.lang && x.lang.replace('_', '-').toLowerCase().startsWith(code.slice(0, 2).toLowerCase()));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}

// The text in short pieces for subtitles: sentences (Greek ';' is a question mark), long ones cut at
// a comma or a space so that each piece fits in about two lines on a phone
export function subtitlePieces(text, max = 110) {
  const out = [];
  for (const sent of String(text || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?;…·])\s+/)) {
    let s = sent.trim();
    while (s.length > max) {
      let cut = s.lastIndexOf(', ', max);
      if (cut < max * 0.4) cut = s.lastIndexOf(' ', max);
      if (cut <= 0) cut = max;
      out.push(s.slice(0, cut + (s[cut] === ',' ? 1 : 0)).trim());
      s = s.slice(cut + 1).trim();
    }
    if (s) out.push(s);
  }
  return out;
}
// One piece read aloud; onEnd when it is done (or after a time limit, as some phones never say so)
export function speakPiece(text, lang, onEnd) {
  let done = false;
  const end = () => { if (!done) { done = true; clearTimeout(t); onEnd(); } };
  const t = setTimeout(end, 4000 + text.split(' ').length * 700);
  if (!window.speechSynthesis) { clearTimeout(t); setTimeout(end, readMs(text)); return; }
  const u = new SpeechSynthesisUtterance(text);
  const code = SPEECH_LANG[lang] || lang || 'en-GB';
  u.lang = code;
  const v = speechSynthesis.getVoices().find(x => x.lang && x.lang.replace('_', '-').toLowerCase().startsWith(code.slice(0, 2).toLowerCase()));
  if (v) u.voice = v;
  u.onend = end; u.onerror = end;
  speechSynthesis.speak(u);
}
// How long a piece stays on screen without the voice
export const readMs = (text) => Math.max(2200, text.split(' ').length * 380);
