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
  voiceFor(u, lang);
  speechSynthesis.speak(u);
}

// The text in short pieces for subtitles: sentences (Greek ';' is a question mark); a long sentence is cut
// into pieces of about the same length, at a comma or a space, so no piece is a lone word; very short
// pieces join their neighbour when the two still fit in about two lines on a phone
export function subtitlePieces(text, max = 110) {
  const out = [];
  for (const sent of String(text || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?;…·])\s+/)) {
    let s = sent.trim();
    if (!s) continue;
    let n = Math.ceil(s.length / max);
    while (n > 1) {
      const aim = s.length / n;   // even pieces
      const near = (c) => { let best = -1; for (let k = 0; k < s.length; k++) if (s[k] === c) { if (best < 0 || Math.abs(k - aim) < Math.abs(best - aim)) best = k; } return best; };
      let cut = near(',');
      // a comma is the nicer place, if neither side gets too short or too long
      if (cut < 0 || cut < aim * 0.5 || cut + 1 > max || s.length - cut - 1 > max * (n - 1)) cut = -1;
      if (cut < 0) { cut = s.lastIndexOf(' ', Math.round(aim)); if (cut < aim * 0.5) cut = s.indexOf(' ', Math.round(aim)); }
      if (cut <= 0) break;
      out.push(s.slice(0, cut + (s[cut] === ',' ? 1 : 0)).trim());
      s = s.slice(cut + 1).trim();
      n = Math.ceil(s.length / max);
    }
    if (s) out.push(s);
  }
  // a short piece (a word or two) goes with the piece before or after it
  for (let i = 0; i < out.length; i++) {
    if (out[i].length >= 30 || out.length < 2) continue;
    const prev = i > 0 ? out[i - 1].length : Infinity, next = i < out.length - 1 ? out[i + 1].length : Infinity;
    if (Math.min(prev, next) + out[i].length + 1 > max * 1.1) continue;
    if (prev <= next) { out[i - 1] += ' ' + out[i]; out.splice(i, 1); } else { out[i + 1] = out[i] + ' ' + out[i + 1]; out.splice(i, 1); }
    i = Math.max(-1, i - 2);
  }
  return out;
}
// The best voice the phone has for a language: the phone's list is in no order of quality, so the
// natural-sounding ones (by their names) come first, then the exact country, then the phone's default
const GOOD_VOICE = /natural|neural|enhanced|premium|wavenet|studio|journey|online|network|high/i, POOR_VOICE = /compact|espeak|low|legacy/i;
function voiceScore(v, code) {
  const vl = String(v.lang || '').replace('_', '-').toLowerCase(), c = code.toLowerCase();
  if (!vl.startsWith(c.slice(0, 2))) return -1;
  let n = 0;
  if (vl === c) n += 2;
  if (GOOD_VOICE.test(v.name + ' ' + (v.voiceURI || ''))) n += 4;
  if (POOR_VOICE.test(v.name + ' ' + (v.voiceURI || ''))) n -= 3;
  if (/google|microsoft|apple|siri/i.test(v.name)) n += 1;
  if (v.default) n += 0.5;
  return n;
}
export function bestVoice(lang) {
  if (!window.speechSynthesis) return null;
  const code = SPEECH_LANG[lang] || lang || 'en-GB';
  let best = null, bs = -1;
  for (const v of speechSynthesis.getVoices()) { const sc = voiceScore(v, code); if (sc > bs) { bs = sc; best = v; } }
  return best;
}
// the phone loads its voices a moment after the page: ask for them early
if (window.speechSynthesis) { try { speechSynthesis.getVoices(); speechSynthesis.addEventListener && speechSynthesis.addEventListener('voiceschanged', () => speechSynthesis.getVoices()); } catch (e) {} }
function voiceFor(u, lang) {
  u.lang = SPEECH_LANG[lang] || lang || 'en-GB';
  const v = bestVoice(lang);
  if (v) u.voice = v;
}
// The whole text read aloud in one go (so the voice never stops between pieces), with the subtitle
// following the voice: the phone says which word it is at, where it can; where it cannot, the
// subtitle goes on by the time it takes to say each piece. Without the voice, each piece stays for a
// reading time. onPiece(i, text) for each piece shown, onEnd() at the end. Returns { stop(), get index }.
export function playNarration(text, { lang, voice, from = 0, onPiece, onEnd }) {
  const pieces = subtitlePieces(text);
  let i = Math.min(Math.max(0, from), pieces.length), stopped = false, timer = 0, poll = 0, keep = 0;
  const ctl = { get index() { return i; }, pieces, stop() { stopped = true; clearTimeout(timer); clearInterval(poll); clearInterval(keep); if (window.speechSynthesis) speechSynthesis.cancel(); } };
  const show = (k) => { if (stopped || k === i) return; i = k; if (i < pieces.length) onPiece(i, pieces[i]); };
  const finish = () => { if (stopped) return; ctl.stop(); i = pieces.length; onEnd && onEnd(); };
  if (i >= pieces.length) { setTimeout(finish, 0); return ctl; }
  onPiece(i, pieces[i]);
  const byReading = () => { timer = setTimeout(() => { if (stopped) return; if (i + 1 >= pieces.length) return finish(); show(i + 1); byReading(); }, readMs(pieces[i])); };
  if (!voice || !window.speechSynthesis) { byReading(); return ctl; }   // no voice: each piece for a reading time
  speechSynthesis.cancel();
  const rest = pieces.slice(i);
  const starts = []; let at = 0;   // where each piece starts in the spoken text
  for (const p of rest) { starts.push(at); at += p.length + 1; }
  const first = i;
  const u = new SpeechSynthesisUtterance(rest.join(' '));
  voiceFor(u, lang);
  let heard = false, began = 0;
  // how fast this phone's voice speaks this language, learnt from the texts it has read before
  const key = 'narration.cps.' + (SPEECH_LANG[lang] || lang || 'en') + (u.voice ? '.' + u.voice.name : '');   // each voice has its own speed
  let cps = 15; try { cps = +localStorage.getItem(key) || 15; } catch (e) {}
  const spoken = rest.join(' ').length;
  u.onboundary = (e) => {
    if (e.charIndex == null) return;
    heard = true;
    let k = 0; while (k + 1 < starts.length && starts[k + 1] <= e.charIndex) k++;
    if (first + k > i) show(first + k);   // only forward
    // the voice is a word or two from the next line: show it already
    if (k + 1 < starts.length && starts[k + 1] - e.charIndex <= 8 && first + k + 1 > i) show(first + k + 1);
  };
  u.onstart = () => {
    began = performance.now();
    // where the phone does not say the word: by time, at the speed this voice was found to speak,
    // a little ahead so the line is there when the voice starts it
    poll = setInterval(() => {
      if (stopped) return;
      if (!heard) {
        const chars = ((performance.now() - began) / 1000 + 0.35) * cps;
        let k = 0; while (k + 1 < starts.length && starts[k + 1] <= chars) k++;
        if (first + k > i) show(first + k);
      }
      if (performance.now() - began > 1500 && !speechSynthesis.speaking) finish();   // some phones never say "end"
    }, 250);
    // desktop Chrome stops long texts after about 15 s; a pause and resume now and then keeps it going
    if (!/Android|iPhone|iPad/i.test(navigator.userAgent)) keep = setInterval(() => { if (speechSynthesis.speaking && !speechSynthesis.paused) { speechSynthesis.pause(); speechSynthesis.resume(); } }, 10000);
  };
  u.onend = () => {
    // learn the voice's speed from a whole text read to its end
    const sec = (performance.now() - began) / 1000;
    if (began && !stopped && spoken > 60 && sec > 2) { const v = spoken / sec; if (v > 5 && v < 40) { cps = cps * 0.5 + v * 0.5; try { localStorage.setItem(key, cps.toFixed(1)); } catch (e) {} } }
    finish();
  }; u.onerror = (e) => { if (e && e.error === 'interrupted' || e && e.error === 'canceled') return; finish(); };
  speechSynthesis.speak(u);
  // nothing at all from the voice (blocked, no voices): go on without it
  timer = setTimeout(() => { if (!stopped && !began) { u.onend = u.onerror = u.onboundary = u.onstart = null; speechSynthesis.cancel(); byReading(); } }, 3000);
  return ctl;
}
// How long a piece stays on screen without the voice
export const readMs = (text) => Math.max(2200, text.split(' ').length * 380);
