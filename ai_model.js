// Which AI the AR editor uses: Google Gemini (the curator's own key) or a model of the curator's own with
// an API like OpenAI's (Ollama on their computer, e.g. Gemma or Krikri, or a partner's server). The same
// choice as on the walks page: kept only in this browser (localStorage pozyx.ai.*, pozyx.gemini.key).
const lsGet = (k) => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
const lsSet = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const T = (s) => window.pozyxI18n ? window.pozyxI18n.t(s) : s;

// Gemini is hidden for now (the code stays): it shows again in a browser where localStorage has
// pozyx.gemini.show = 1. While hidden, the AI is always the curator's own model.
export const geminiShown = () => lsGet('pozyx.gemini.show') === '1';
export const own = () => !geminiShown() || lsGet('pozyx.ai.provider') === 'openai';
export const ownCfg = () => ({ url: (lsGet('pozyx.ai.url') || 'http://localhost:11434/v1').replace(/\/+$/, ''), model: lsGet('pozyx.ai.model') || 'ilsp/llama-krikri-8b-instruct:q8_0',
  key: lsGet('pozyx.ai.key'), vision: lsGet('pozyx.ai.vision') === '1' });
export const ownShort = () => ownCfg().model.replace(/^.*\//, '').replace(/:.*$/, '');
export const aiLabel = () => own() ? ownShort() : 'Gemini';
const ownMaxImgs = () => /mistral\.ai/i.test(ownCfg().url) ? 8 : 16;
export const seesPictures = (id) => /gemma3|gemma-3|vision|llava|qwen2\.5vl|qwen2\.5-vl|qwen3-vl|mistral-small3|pixtral|minicpm-v|moondream/i.test(id) && !/krikri|meltemi/i.test(id);
const unreachable = (c) => T(`Cannot reach the model at ${c.url}: is Ollama open, and is this page allowed (OLLAMA_ORIGINS)?`);

async function ownModels(c) {
  const r = await fetch(`${c.url}/models`, { headers: c.key ? { Authorization: 'Bearer ' + c.key } : {}, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status}`);
  return ((await r.json()).data || []).map(m => m.id).filter(id => !/embed/i.test(id)).sort();
}

// One answer from the curator's own model, as text. Parts as Gemini's: {text} and {inline_data}; the
// pictures go only to a model that sees them, each right after the text before it.
// A model of one's own has a small context (Ollama: often 16384 tokens or less). The longest texts are
// shortened in the middle until the whole fits; told it is still too long, it tries again with half as much.
const ownCtx = () => Math.max(2048, +lsGet('pozyx.ai.ctx') || 16384);
const tokensOf = (t) => Math.ceil(String(t || '').length / 2.4);   // Greek takes more tokens than English
export function fitParts(system, parts, budget = ownCtx()) {
  const room = budget - tokensOf(system) - 2500;   // 2500 for the answer
  parts = parts.map(p => ({ ...p }));
  for (let k = 0; k < 400; k++) {
    const texts = parts.filter(p => p.text != null);
    if (texts.reduce((n, p) => n + tokensOf(p.text), 0) <= room) break;
    const big = texts.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    if (big.text.length < 300) break;
    const keep = Math.floor(big.text.length * 0.75), tail = Math.min(800, Math.floor(keep / 3));
    big.text = big.text.slice(0, keep - tail).replace(/\s+\S*$/, '') + ' […] ' + big.text.slice(-tail).replace(/^\S*\s+/, '');
  }
  return parts;
}
const tooLong = (e) => /context length|context window|too long|exceeds/i.test(e.message);
export async function ownChat(system, parts, opts = {}) {
  try { return await ownChatFit(system, fitParts(system, parts), opts); }
  catch (e) { if (!tooLong(e)) throw e; return await ownChatFit(system, fitParts(system, parts, Math.floor(ownCtx() / 2)), opts); }
}
async function ownChatFit(system, parts, { json = false } = {}) {
  const c = ownCfg();
  let n = 0;
  const seq = parts.map(p => p.text != null ? { type: 'text', text: p.text }
    : (c.vision && p.inline_data && ++n <= ownMaxImgs() ? { type: 'image_url', image_url: { url: `data:${p.inline_data.mime_type};base64,${p.inline_data.data}` } } : null)).filter(Boolean);
  const imgs = seq.some(x => x.type === 'image_url');
  let r;
  try {
    r = await fetch(`${c.url}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(900000),
      headers: { 'Content-Type': 'application/json', ...(c.key ? { Authorization: 'Bearer ' + c.key } : {}) },
      body: JSON.stringify({ model: c.model, temperature: json ? 0.3 : 0.5, stream: false, ...(json ? { response_format: { type: 'json_object' } } : {}),
        messages: [{ role: 'system', content: system + (json ? '\nAnswer with JSON only.' : '') },
          { role: 'user', content: imgs ? seq : seq.filter(x => x.type === 'text').map(x => x.text).join('\n\n') }] }) });
  } catch (e) { throw new Error(e.name === 'TimeoutError' ? 'no answer in time' : unreachable(c)); }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const why = (body.error && (body.error.message || body.error)) || body.message || body.detail || '';
    const err = new Error(`${c.model}: ${r.status} ${typeof why === 'string' ? why : JSON.stringify(why)}`.trim());
    err.raw = true;
    throw err;
  }
  return (((body.choices || [])[0] || {}).message || {}).content || '';
}

const HTML = `<dialog id="aiModelDlg" style="border:1px solid var(--border);border-radius:14px;background:var(--panel);color:var(--text);width:min(560px,94vw);padding:16px">
  <form method="dialog" style="display:flex;flex-direction:column;gap:8px">
    <h2 style="margin:0;font-size:16px">AI model</h2>
    <p class="hint">Which AI writes in the AR editor and in the walks. It is kept only in this browser on this computer.</p>
    <label id="amGemPick"><input type="radio" name="aiProv" value="gemini"> Google Gemini</label>
    <label id="amGemRow" style="display:flex;flex-direction:column;gap:4px">Gemini API key (free at aistudio.google.com → Get API key) <input id="amGemKey" type="password" placeholder="AIza…" autocomplete="off"></label>
    <label><input type="radio" name="aiProv" value="openai"> A model of your own (Ollama, e.g. Krikri, or a partner's server compatible with OpenAI)</label>
    <div id="amOwnRows" style="display:flex;flex-direction:column;gap:6px">
      <label style="display:flex;flex-direction:column;gap:4px">Address <input id="amUrl" placeholder="http://localhost:11434/v1" data-no-i18n></label>
      <label style="display:flex;flex-direction:column;gap:4px">Model <select id="amModelSel" data-no-i18n></select><input id="amModel" placeholder="gemma3:27b" data-no-i18n hidden></label>
      <p id="amModelsMsg" class="hint"></p>
      <label style="display:flex;flex-direction:column;gap:4px">Key (only if the server asks for one) <input id="amKey" type="password" autocomplete="off"></label>
      <label><input type="checkbox" id="amVision"> This model sees pictures (Krikri does not)</label>
      <div><button type="button" id="amTest">Test the connection</button> <span id="amTestMsg" class="hint"></span></div>
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end"><button value="cancel" formnovalidate>Cancel</button><button value="ok" class="primary">Save</button></div>
  </form>
</dialog>`;

// The dialog to choose the AI; resolves true when saved
export function chooseModel() {
  if (!document.getElementById('aiModelDlg')) document.body.insertAdjacentHTML('beforeend', HTML);
  const $ = (id) => document.getElementById(id);
  return new Promise((done) => {
    const d = $('aiModelDlg'), f = d.querySelector('form'), c = ownCfg(), OTHER = '__other__';
    const prov = () => (f.querySelector('input[name=aiProv]:checked') || {}).value || 'gemini';
    const show = () => { $('amGemRow').hidden = prov() !== 'gemini' || !geminiShown(); $('amGemPick').hidden = !geminiShown(); $('amOwnRows').hidden = prov() !== 'openai'; };
    const read = () => ({ url: ($('amUrl').value.trim() || 'http://localhost:11434/v1').replace(/\/+$/, ''), model: $('amModel').value.trim() || c.model, key: $('amKey').value.trim() });
    const pickModel = (guess) => {
      const v = $('amModelSel').value, other = v === OTHER;
      $('amModel').hidden = !other;
      if (!other) { $('amModel').value = v; if (guess) $('amVision').checked = seesPictures(v); }
    };
    const fillModels = async () => {
      const sel = $('amModelSel'), want = $('amModel').value.trim() || c.model, cc = { ...read(), model: want };
      $('amModelsMsg').textContent = T('Looking for the models…');
      let ids = [];
      try { ids = await ownModels(cc); $('amModelsMsg').textContent = ids.length ? '' : T('The server has no models yet (Ollama: ollama pull …).'); }
      catch (e) { $('amModelsMsg').textContent = e instanceof TypeError ? unreachable(cc) : e.message; }
      if (want && !ids.includes(want)) ids.push(want);
      sel.innerHTML = ids.map(id => `<option value="${esc(id)}">${esc(id)}${seesPictures(id) ? ' · 🖼' : ''}</option>`).join('') + `<option value="${OTHER}">${esc(T('Another name…'))}</option>`;
      sel.value = want || ids[0] || OTHER; pickModel(false);
    };
    f.querySelectorAll('input[name=aiProv]').forEach(i => { i.checked = i.value === (own() ? 'openai' : 'gemini'); i.onchange = () => { show(); if (prov() === 'openai') fillModels(); }; });
    $('amGemKey').value = lsGet('pozyx.gemini.key'); $('amUrl').value = lsGet('pozyx.ai.url'); $('amModel').value = lsGet('pozyx.ai.model');
    $('amKey').value = c.key; $('amVision').checked = c.vision; $('amTestMsg').textContent = ''; show();
    $('amModelSel').onchange = () => pickModel(true);
    $('amUrl').onchange = fillModels;
    $('amTest').onclick = async () => {
      const m = $('amTestMsg'), cc = read(); m.textContent = T('Testing…');
      try { const ids = await ownModels(cc); m.textContent = ids.length && !ids.includes(cc.model) ? T(`the model is not there; it has: ${ids.slice(0, 6).join(', ')}`) : '✓ ' + T('The model answers.'); }
      catch (e) { m.textContent = e instanceof TypeError ? unreachable(cc) : e.message; }
    };
    d.onclose = () => {
      if (d.returnValue === 'ok') {
        lsSet('pozyx.ai.provider', prov() === 'openai' ? 'openai' : '');
        lsSet('pozyx.gemini.key', $('amGemKey').value.trim());
        lsSet('pozyx.ai.url', $('amUrl').value.trim()); lsSet('pozyx.ai.model', $('amModel').value.trim());
        lsSet('pozyx.ai.key', $('amKey').value.trim()); lsSet('pozyx.ai.vision', $('amVision').checked ? '1' : '');
      }
      done(d.returnValue === 'ok');
    };
    if (own()) fillModels(); else $('amModelSel').innerHTML = '';
    d.returnValue = ''; d.showModal();
  });
}

// While Gemini is hidden: the texts that name it name the curator's own model instead
const OWN_ONLY = "Which model of your own writes (Ollama on your computer, e.g. Gemma or Krikri, or a partner's server). Kept only in this browser";
export function nameOwnModel(root = document) {
  if (geminiShown()) return;
  const name = ownShort();
  const fix = (t) => (window.pozyxI18n ? window.pozyxI18n.t(t) : t).replace(/Google Gemini|Gemini/g, name);
  for (const el of root.querySelectorAll('#btnAiKey')) { el.title = window.pozyxI18n ? window.pozyxI18n.t(OWN_ONLY) : OWN_ONLY; el.setAttribute('data-no-i18n', ''); }
  for (const el of root.querySelectorAll('[title*="Gemini"]')) el.title = fix(el.title);
  const walk = document.createTreeWalker(root.body || root, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) {
    if (!/Gemini/.test(n.nodeValue) || n.parentElement.closest('script,style,dialog#aiModelDlg')) continue;
    n.parentElement.setAttribute('data-no-i18n', '');
    n.nodeValue = fix(n.nodeValue.trim()) + (/\s$/.test(n.nodeValue) ? ' ' : '');
  }
}
export const withOwnName = (text) => geminiShown() || !own() ? text : (window.pozyxI18n ? window.pozyxI18n.t(text) : text).replace(/Google Gemini|Gemini/g, ownShort());
