// Languages of the pages: Ελληνικά, English, Italiano, Español.
//
// The pages are written in English. This script shows them in the chosen language by translating every
// text on the page (and title, placeholder and aria-label attributes, and alert/confirm/prompt
// messages) from the dictionary in i18n_dict.js, also text the page changes while it runs. A text
// made from a template, like `${n} images ready`, is found by its pattern ("{} images ready"); the
// values in it are translated too when they are texts of the dictionary. Texts not in the dictionary
// stay in English. Anything inside an element with data-no-i18n (and what people type) is left alone.
//
// The language is kept in localStorage 'pozyx.lang' (all pages and frames follow it) and starts from
// the browser's language. A <select data-lang-picker> anywhere on a page becomes a language picker.
(function () {
  const LANGS = { el: 'Ελληνικά', en: 'English', it: 'Italiano', es: 'Español' };
  const KEY = 'pozyx.lang';
  const fromBrowser = () => {
    for (const l of navigator.languages || [navigator.language || 'en']) { const c = String(l).slice(0, 2).toLowerCase(); if (LANGS[c]) return c; }
    return 'en';
  };
  let lang = (() => { try { const s = localStorage.getItem(KEY); return LANGS[s] ? s : fromBrowser(); } catch (e) { return fromBrowser(); } })();

  // dictionary: English -> { el, it, es }; patterns hold {} for values, translations {1}, {2}… in any order
  const exact = new Map(), patterns = [];
  function load(dict) {
    for (const [en, tr] of Object.entries(dict || {})) {
      const k = en.replace(/\s+/g, ' ').trim();
      if (!k) continue;
      if (k.includes('{}')) {
        const parts = k.split('{}').map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        const fixed = k.replace(/\{\}/g, '').length;
        patterns.push({ re: new RegExp('^' + parts.join('([\\s\\S]*?)') + '$'), tr, fixed });
      } else exact.set(k, tr);
    }
    patterns.sort((a, b) => b.fixed - a.fixed);   // the most specific pattern first
    cache.clear();
  }
  const cache = new Map();
  function core(s) {
    const e = exact.get(s);
    if (e) return e[lang] || null;
    for (const p of patterns) {
      const m = p.re.exec(s);
      if (!m) continue;
      const out = p.tr[lang];
      if (!out) return null;
      return out.replace(/\{(\d+)\}/g, (x, i) => { const v = m[+i]; return v == null ? '' : tr(v); });
    }
    return null;
  }
  // translate one text, keeping its spaces around it
  function tr(s) {
    if (lang === 'en' || s == null) return s;
    s = String(s);
    if (!/[A-Za-z]/.test(s)) return s;
    if (cache.has(s)) return cache.get(s);
    const lead = s.match(/^\s*/)[0], trail = s.slice(lead.length).match(/\s*$/)[0];
    const body = s.slice(lead.length, s.length - trail.length).replace(/\s+/g, ' ');
    let t = core(body);
    if (t == null) {   // a sentence that ends with a dot or colon added after the template
      const m = body.match(/^(.*?)([.:!?…]+)$/);
      if (m) { const u = core(m[1]); if (u != null) t = u + m[2]; }
    }
    const res = t == null ? s : lead + t + trail;
    if (cache.size > 5000) cache.clear();
    cache.set(s, res);
    return res;
  }

  // ---- the page ----
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'NOSCRIPT']);
  const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
  const orig = new WeakMap();   // text node or element -> { text | attrs: {name: [english, shown]} }
  function skipped(el) {
    for (let e = el; e && e.nodeType === 1; e = e.parentNode) {
      if (SKIP.has(e.nodeName) || (e.hasAttribute && e.hasAttribute('data-no-i18n')) || e.isContentEditable) return true;
    }
    return false;
  }
  let busy = false;
  function doText(n) {
    const o = orig.get(n);
    let en = n.data;
    if (o && n.data === o.shown) en = o.en;   // our own translation: start from its English
    const t = tr(en);
    orig.set(n, { en, shown: t });
    if (n.data !== t) n.data = t;
  }
  function doAttrs(el) {
    if (!el.hasAttribute) return;
    let o = orig.get(el);
    for (const a of ATTRS) {
      if (!el.hasAttribute(a)) continue;
      const v = el.getAttribute(a);
      if (!o) { o = {}; orig.set(el, o); }
      let en = v;
      if (o[a] && v === o[a][1]) en = o[a][0];
      const t = tr(en);
      o[a] = [en, t];
      if (v !== t) el.setAttribute(a, t);
    }
  }
  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { if (!skipped(root.parentNode)) doText(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1 && skipped(root)) return;
    if (root.nodeType === 1) doAttrs(root);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => n.nodeType === 1 && (SKIP.has(n.nodeName) || n.hasAttribute('data-no-i18n') || n.isContentEditable) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    for (let n = w.nextNode(); n; n = w.nextNode()) { if (n.nodeType === 3) doText(n); else doAttrs(n); }
  }
  function run(fn) { busy = true; try { fn(); } finally { obs.takeRecords(); busy = false; } }
  const obs = new MutationObserver((list) => {
    if (busy) return;
    run(() => {
      for (const m of list) {
        if (m.type === 'characterData') { if (!skipped(m.target.parentNode)) doText(m.target); }
        else if (m.type === 'attributes') { if (!skipped(m.target)) doAttrs(m.target); }
        else for (const n of m.addedNodes) walk(n);
      }
    });
  });
  function start() {
    run(() => walk(document.documentElement));
    obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    document.documentElement.lang = lang;
    pickers();
  }

  // ---- messages ----
  for (const f of ['alert', 'confirm', 'prompt']) {
    const real = window[f];
    if (typeof real !== 'function') continue;
    window[f] = function (msg, ...rest) { return real.call(window, tr(msg), ...rest); };
  }

  // ---- choosing the language ----
  const listeners = [];
  function setLang(l, fromOutside) {
    if (!LANGS[l] || l === lang) return;
    lang = l;
    cache.clear();
    if (!fromOutside) try { localStorage.setItem(KEY, l); } catch (e) {}
    document.documentElement.lang = l;
    run(() => walk(document.documentElement));   // every text again, from its English
    document.querySelectorAll('select[data-lang-picker]').forEach(s => { s.value = l; });
    for (const f of listeners) try { f(l); } catch (e) {}
  }
  function pickers() {
    document.querySelectorAll('select[data-lang-picker]:not([data-ready])').forEach(s => {
      s.setAttribute('data-ready', '');
      s.setAttribute('data-no-i18n', '');
      if (!s.getAttribute('aria-label')) s.setAttribute('aria-label', 'Language');
      s.innerHTML = Object.entries(LANGS).map(([c, n]) => `<option value="${c}">${n}</option>`).join('');
      s.value = lang;
      s.addEventListener('change', () => setLang(s.value));
    });
  }
  window.addEventListener('storage', (e) => { if (e.key === KEY && LANGS[e.newValue]) setLang(e.newValue, true); });

  // Usual visitor categories in the four languages: a category named with one of these gets its
  // name in the other languages by itself (the curator can still write their own).
  const CATS = [
    ['Παιδιά', 'Children', 'Bambini', 'Niños'], ['Ενήλικες', 'Adults', 'Adulti', 'Adultos'],
    ['Ηλικιωμένοι', 'Seniors', 'Anziani', 'Mayores'], ['Οικογένειες', 'Families', 'Famiglie', 'Familias'],
    ['Μαθητές', 'Pupils', 'Alunni', 'Alumnos'], ['Φοιτητές', 'Students', 'Studenti', 'Estudiantes'],
    ['Έφηβοι', 'Teenagers', 'Adolescenti', 'Adolescentes'], ['Ειδικοί', 'Experts', 'Esperti', 'Expertos'],
    ['Εκπαιδευτικοί', 'Teachers', 'Insegnanti', 'Profesores'], ['Τουρίστες', 'Tourists', 'Turisti', 'Turistas'],
    ['Ερευνητές', 'Researchers', 'Ricercatori', 'Investigadores'], ['Επισκέπτες', 'Visitors', 'Visitatori', 'Visitantes'],
    ['Γενικό κοινό', 'General public', 'Pubblico generale', 'Público general'], ['Σχολεία', 'Schools', 'Scuole', 'Escuelas'],
    ['Άτομα με αναπηρία', 'People with disabilities', 'Persone con disabilità', 'Personas con discapacidad'],
    ['Άτομα με προβλήματα όρασης', 'Visually impaired', 'Ipovedenti', 'Personas con discapacidad visual'],
    ['Άτομα με προβλήματα ακοής', 'Hearing impaired', 'Persone con disabilità uditiva', 'Personas con discapacidad auditiva'],
  ].map(([el, en, it, es]) => ({ el, en, it, es }));
  const norm = (x) => String(x || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  function knownNames(name) {
    const n = norm(name);
    if (!n) return null;
    return CATS.find(c => Object.values(c).some(v => norm(v) === n)) || null;
  }

  window.pozyxI18n = {
    LANGS, t: tr, load, setLang, pickers,
    get lang() { return lang; },
    onChange(f) { listeners.push(f); },
    // a name given in several languages ({el: …, en: …}), with a fallback
    // (a usual category name is known in every language)
    pick(names, fallback) {
      if (names && names[lang]) return names[lang];
      const k = knownNames(fallback) || (names && Object.values(names).map(knownNames).find(Boolean));
      if (k) return k[lang];
      return fallback || (names && Object.values(names).find(Boolean)) || '';
    },
    knownNames,
  };
  if (window.POZYX_I18N) load(window.POZYX_I18N);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
