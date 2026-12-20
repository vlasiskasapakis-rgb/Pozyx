// What visitors did on each walk (walk.html records it, supabase/walk_stats.sql), for the twin's
// "Visitor behaviour" tab (app/twin.html): per visitor category, how many started, how many reached the
// end, how long it took; per picture, how many found it, skipped it, the time they spent there and how
// many went no further.
import { loadWalks, walkAudiences } from '../walks.js?v=2026-12-12a';

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const T = (s) => window.pozyxI18n ? window.pozyxI18n.t(s) : s;
const LANG_NAMES = { el: 'Ελληνικά', en: 'English', it: 'Italiano', es: 'Español' };
const $ = (id) => document.getElementById(id);

let db = null, twinId = '', hooks = {}, data = { walks: [] }, targetById = new Map(), audiences = [], cur = null, started = false;
const audName = (id) => { const a = audiences.find(x => x.id === id); return a ? a.name : ''; };

// box: the element to fill (once); the walks and exhibits are read again each time it is opened
export async function openWalkStats(box, dbIn, twin, h = {}) {
  db = dbIn; twinId = twin; hooks = h;
  if (!started) {
    started = true;
    box.innerHTML = `<h2>${esc(T('Visitors on the walks'))}</h2>
      <div class="row">
        <label class="f" style="flex:2; min-width:160px">${esc(T('Walk'))} <select id="stWalk" data-no-i18n></select></label>
        <label class="f" style="flex:1; min-width:120px">${esc(T('Category'))} <select id="stAud"></select></label>
        <label class="f" style="flex:1; min-width:120px">${esc(T('Period'))} <select id="stDays">
          <option value="7">${esc(T('Last 7 days'))}</option><option value="30" selected>${esc(T('Last 30 days'))}</option><option value="365">${esc(T('Last year'))}</option><option value="0">${esc(T('All'))}</option>
        </select></label>
        <button id="stReload" title="${esc(T('Load again'))}" style="align-self:flex-end">↻</button>
      </div>
      <div id="stBody" class="list" style="gap:12px"><p class="muted small">${esc(T('Loading…'))}</p></div>`;
    $('stDays').onchange = loadStats;
    $('stReload').onclick = () => openWalkStats(box, db, twinId);
    $('stAud').onchange = renderStats;
    $('stWalk').onchange = () => { cur = data.walks.find(w => w.id === $('stWalk').value) || null; loadStats(); };
  }
  try {
    const [d, ts, as] = await Promise.all([loadWalks(db),
      db.request('ar_targets?select=id,name,title').catch(() => db.request('ar_targets?select=id,name').catch(() => [])),
      db.request('ar_audiences?select=*&order=sort.asc,created_at_unix_ms.asc').catch(() => [])]);
    data = d; targetById = new Map(ts.map(t => [t.id, t])); audiences = as.filter(a => a.enabled !== false);
  } catch (e) { $('stBody').innerHTML = `<p class="msg err">${esc(T('Could not load the statistics:'))} ${esc(e.message)}</p>`; return; }
  box.hidden = false;
  if (!data.walks.length) { $('stWalk').innerHTML = ''; $('stBody').innerHTML = `<p class="muted small">${esc(T('No walks yet: make one on the Walks page.'))}</p>`; return; }
  const keep = cur && cur.id;
  $('stWalk').innerHTML = data.walks.map(w => `<option value="${esc(w.id)}">${esc(walkName(w))}</option>`).join('');
  cur = data.walks.find(w => w.id === keep) || data.walks[0];
  $('stWalk').value = cur.id;
  loadStats();
}
function walkName(w) {
  const t = w.title;
  const lang = (window.pozyxI18n && window.pozyxI18n.lang) || 'en';
  const s = typeof t === 'string' ? t : t && (t[lang] || t.en || Object.values(t)[0]);
  return s || T('Walk');
}
let stEvents = [], stFor = '', stMissing = false;
async function loadStats() {
  if (!cur) return;
  const id = cur.id, days = +$('stDays').value;
  const since = days ? Date.now() - days * 86400000 : 0;
  $('stBody').innerHTML = `<p class="muted small">${T('Loading…')}</p>`;
  try {
    const rows = [];
    let cols = 'run_id,event,stop_index,target_id,audience,lang,unix_ms,dur_ms,dist_m,angle_h,angle_v';
    try { await db.request(`tw_walk_events?select=${cols}&limit=1`); }
    catch (e) { if (/dist_m|angle_|column/i.test(e.message || '')) cols = 'run_id,event,stop_index,target_id,audience,lang,unix_ms,dur_ms'; else throw e; }   // a database from before the phone's place was kept
    for (let off = 0; ; off += 5000) {   // in pages, for busy walks
      const page = await db.request(`tw_walk_events?select=${cols}&twin_id=eq.${encodeURIComponent(twinId)}&walk_id=eq.${encodeURIComponent(id)}&unix_ms=gte.${since}&order=unix_ms.asc&limit=5000&offset=${off}`);
      rows.push(...page);
      if (page.length < 5000) break;
    }
    if (!cur || cur.id !== id) return;
    stEvents = rows; stFor = id; stMissing = false;
  } catch (e) {
    if (!cur || cur.id !== id) return;
    stEvents = []; stFor = id; stMissing = /walk_events|does not exist|schema cache|404/i.test(e.message || '');
    if (!stMissing) { $('stBody').innerHTML = `<p class="msg err">${esc(T('Could not load the statistics:'))} ${esc(e.message)}</p>`; return; }
  }
  renderStats();
}
const median = (a) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const fmtDur = (ms) => ms == null ? '–' : ms < 60000 ? `${Math.round(ms / 1000)} s` : `${(ms / 60000).toFixed(ms < 600000 ? 1 : 0)} min`;
const pctOf = (a, b) => b ? Math.round(100 * a / b) : 0;
// The runs (one visitor's walk each) of the events, with their category
function runsOf(events) {
  const runs = new Map();
  for (const e of events) {
    let r = runs.get(e.run_id);
    if (!r) runs.set(e.run_id, r = { id: e.run_id, aud: e.audience || '', lang: e.lang || '', events: [], first: e.unix_ms, last: null, finish: null });
    r.events.push(e);
    r.last = e;
    if (e.event === 'finish' && r.finish == null) r.finish = e.unix_ms;
  }
  return [...runs.values()];
}
function summary(runs) {
  const done = runs.filter(r => r.finish != null);
  return { started: runs.length, finished: done.length, dur: median(done.map(r => r.finish - r.first)) };
}
function renderStats() {
  if (!cur || stFor !== cur.id) return;
  const auds = walkAudiences(cur).filter(a => audiences.some(x => x.id === a));
  const runsAll = runsOf(stEvents);
  const seenAuds = [...new Set(runsAll.map(r => r.aud))].filter(a => a && !auds.includes(a));   // categories the walk had before
  const opts = [['', T('All categories')], ...[...auds, ...seenAuds].map(a => [a, audName(a) || a])];
  const keep = $('stAud').value;
  $('stAud').innerHTML = opts.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('');
  $('stAud').value = opts.some(o => o[0] === keep) ? keep : '';
  const aud = $('stAud').value;
  if (stMissing) { $('stBody').innerHTML = `<p class="muted small">${esc(T('The database does not keep walk statistics yet: run supabase/walk_stats.sql (on the university server: deploy/update.sh).'))}</p>`; return; }
  const runs = aud ? runsAll.filter(r => r.aud === aud) : runsAll;
  if (!runs.length) {
    $('stBody').innerHTML = `<p class="muted small">${esc(T('No visitor has taken this walk in this period yet.'))}${cur.published ? '' : ' ' + esc(T('The walk is not on visitors\' phones yet.'))}</p>`;
    return;
  }
  const sm = summary(runs);
  let h = `<div class="kpis">
    <div class="kpi"><b>${sm.started}</b><span>${T('started')}</span></div>
    <div class="kpi"><b>${sm.finished}</b><span>${T('reached the end')}</span></div>
    <div class="kpi"><b>${pctOf(sm.finished, sm.started)}%</b><span>${T('finished')}</span></div>
    <div class="kpi"><b>${fmtDur(sm.dur)}</b><span>${T('time to the end (median)')}</span></div>
  </div>`;
  // per picture, in the walk's order (events are matched by picture, so a new order still fits)
  const rowsHtml = cur.stops.map((s, i) => {
    const tid = s.target_id, t = targetById.get(tid);
    const found = runs.filter(r => r.events.some(e => e.event === 'arrive' && e.target_id === tid)).length;
    const skipped = runs.filter(r => r.events.some(e => e.event === 'skip' && e.target_id === tid) && !r.events.some(e => e.event === 'arrive' && e.target_id === tid)).length;
    const time = median(runs.flatMap(r => r.events.filter(e => e.event === 'leave' && e.target_id === tid && e.dur_ms != null && e.dur_ms < 3600000).map(e => +e.dur_ms)));
    const left = runs.filter(r => r.finish == null && r.last && r.last.target_id === tid && r.last.event !== 'start').length;
    return `<tr><td>${i + 1}</td><td class="nm" data-no-i18n title="${esc(t ? t.name : tid)}">${esc(t ? (String(t.title || '').trim() || t.name) : tid)}</td>
      <td class="n" title="${pctOf(found, runs.length)}%">${found}<div class="bar"><i style="width:${pctOf(found, runs.length)}%"></i></div></td><td class="n">${skipped || ''}</td><td class="n">${fmtDur(time)}</td><td class="n">${left || ''}</td></tr>`;
  }).join('');
  const notFirst = runs.filter(r => r.finish == null && r.last && r.last.event === 'start').length;
  h += `<div class="tscroll"><table class="st"><thead><tr><th>#</th><th>${T('Picture')}</th><th class="n">${T('Found it')}</th><th class="n">${T('Skipped')}</th><th class="n">${T('Time there')}</th><th class="n" title="${esc(T('Visitors who did not go on after this picture (they may still be on the walk)'))}">${T('Went no further')}</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
  if (notFirst) h += `<p class="muted small">${esc(T('Did not find the first picture:'))} ${notFirst}</p>`;
  // the categories side by side
  if (!aud && auds.length + seenAuds.length > 1) {
    h += `<div class="tscroll"><table class="st"><thead><tr><th>${T('Category')}</th><th class="n">${T('started')}</th><th class="n">${T('finished')}</th><th class="n">${T('time to the end (median)')}</th></tr></thead><tbody>` +
      [...auds, ...seenAuds].map(a => { const x = summary(runsAll.filter(r => r.aud === a)); return `<tr><td data-no-i18n>${esc(audName(a) || a)}</td><td class="n">${x.started}</td><td class="n">${x.started ? pctOf(x.finished, x.started) + '%' : '–'}</td><td class="n">${fmtDur(x.dur)}</td></tr>`; }).join('') + '</tbody></table></div>';
  }
  // languages
  const langs = [...new Set(runs.map(r => r.lang).filter(Boolean))];
  if (langs.length > 1) h += `<p class="muted small">${T('Languages:')} <span data-no-i18n>${langs.map(l => `${esc(LANG_NAMES[l] || l)} ${runs.filter(r => r.lang === l).length}`).join(' · ')}</span></p>`;
  h += `<p class="muted small">${esc(T('Times are medians: half the visitors took less, half more. A visitor is counted once per walk.'))}</p>`;
  // each visitor's walk, to delete (tests, staff trying it out): those shown here, or one by one
  const when = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const list = [...runs].sort((a, b) => b.first - a.first);
  h += `<details class="stRuns"><summary>${esc(T('Visitors on this walk'))} (${list.length})</summary>
    <div class="row" style="margin:8px 0"><button class="danger" id="stDelAll">${esc(T('Delete the statistics shown'))}</button></div>
    <div class="tscroll"><table class="st"><thead><tr><th>${T('When')}</th><th>${T('Category')}</th><th>${T('Language')}</th><th class="n">${T('Pictures found')}</th><th class="n">${T('Time')}</th><th></th></tr></thead><tbody>` +
    list.map(r => {
      const found = new Set(r.events.filter(e => e.event === 'arrive').map(e => e.target_id)).size;
      return `<tr><td>${esc(when(r.first))}</td><td data-no-i18n>${esc(audName(r.aud) || r.aud || '–')}</td><td data-no-i18n>${esc(LANG_NAMES[r.lang] || r.lang || '–')}</td>
        <td class="n">${found} / ${cur.stops.length}${r.finish != null ? ' ✓' : ''}</td><td class="n">${fmtDur((r.finish ?? r.last.unix_ms) - r.first)}</td>
        <td class="n" style="white-space:nowrap">${hooks.showRun ? `<button data-run3d="${esc(r.id)}" title="${esc(T('Where this visitor went, in the 3D space'))}">${esc(T('Route in 3D'))}</button> ` : ''}<button class="danger" data-delrun="${esc(r.id)}">${esc(T('Delete'))}</button></td></tr>`;
    }).join('') + '</tbody></table></div></details>';
  const open = document.querySelector('#stBody details.stRuns');
  $('stBody').innerHTML = h;
  if (open && open.open) $('stBody').querySelector('details.stRuns').open = true;
  $('stDelAll').onclick = () => deleteRuns(list.map(r => r.id), T('Delete the statistics of these {} visitors on this walk? This cannot be undone.').replace('{}', list.length));
  $('stBody').querySelectorAll('[data-run3d]').forEach(b => { b.onclick = () => {
    const r = list.find(x => x.id === b.dataset.run3d);
    if (r) hooks.showRun({ ...r, targets: targetById, title: walkName(cur), who: [when(r.first), audName(r.aud) || r.aud, LANG_NAMES[r.lang] || r.lang].filter(Boolean).join(', ') });
  }; });
  $('stBody').querySelectorAll('[data-delrun]').forEach(b => { b.onclick = () => deleteRuns([b.dataset.delrun], T("Delete this visitor's walk from the statistics? This cannot be undone.")); });
}
async function deleteRuns(ids, question) {
  if (!ids.length || !cur) return;
  const ask = window.pozyxUi ? window.pozyxUi.ask(question, { ok: T('Delete'), danger: true }) : Promise.resolve(confirm(question));
  if (!(await ask)) return;
  try {
    for (let i = 0; i < ids.length; i += 50) {   // a few at a time, so the address stays short
      const part = ids.slice(i, i + 50).map(x => /^[\w-]+$/.test(String(x)) ? String(x) : `"${String(x).replace(/"/g, '')}"`).join(',');
      await db.request(`tw_walk_events?twin_id=eq.${encodeURIComponent(twinId)}&walk_id=eq.${encodeURIComponent(cur.id)}&run_id=in.(${encodeURIComponent(part)})`, { method: 'DELETE', prefer: 'return=minimal' });
    }
  } catch (e) { (window.pozyxUi ? window.pozyxUi.toast(T('Could not delete:') + ' ' + e.message, 'err') : alert(e.message)); return; }
  const gone = new Set(ids);
  stEvents = stEvents.filter(e => !gone.has(e.run_id));
  renderStats();
  if (window.pozyxUi) window.pozyxUi.toast(T('Deleted.'));
}
