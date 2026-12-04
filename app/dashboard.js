// Visitor behaviour over time and by visitor (app/twin.html, tab Visitor behaviour, all visits): visits
// per day, who visited (categories, languages) and the categories side by side. The numbers per painting
// are in analysis.js below it. Plain HTML bars in the page's colours; every bar shows its exact value on hover.
// rows: the looks (tw_looks) after the page's filters. A visit is one phone (session_id).

const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sec = (ms) => Math.max(0, (+ms || 0) / 1000);
function dur(s) {
  if (s < 60) return `${Math.round(s)} s`;
  const m = Math.floor(s / 60), r = Math.round(s % 60);
  return m < 60 ? `${m} min ${r ? r + ' s' : ''}`.trim() : `${Math.floor(m / 60)} h ${m % 60} min`;
}
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const LANG = { el: 'Ελληνικά', en: 'English', it: 'Italiano', es: 'Español' };

function visitsOf(rows) {
  const by = new Map();
  for (const r of rows) {
    const id = r.session_id || '';
    const v = by.get(id) || { id, start: +r.start_unix_ms, end: +r.end_unix_ms, looks: 0, seconds: 0, images: new Set(), aud: r.audience || '', lang: r.lang || '' };
    v.start = Math.min(v.start, +r.start_unix_ms); v.end = Math.max(v.end, +r.end_unix_ms);
    v.looks++; v.seconds += sec(r.end_unix_ms - r.start_unix_ms);
    if (r.target_name) v.images.add(r.target_name);
    if (!v.aud && r.audience) v.aud = r.audience;
    if (!v.lang && r.lang) v.lang = r.lang;
    by.set(id, v);
  }
  return [...by.values()];
}

export function dashboardData(rows, { totalImages = null } = {}) {
  const visits = visitsOf(rows);
  const lookSecs = rows.map(r => sec(r.end_unix_ms - r.start_unix_ms));
  const images = new Map();
  for (const r of rows) {
    const k = r.target_name || '?';
    const e = images.get(k) || { name: k, seconds: 0, looks: 0, visits: new Set() };
    e.seconds += sec(r.end_unix_ms - r.start_unix_ms); e.looks++; e.visits.add(r.session_id || '');
    images.set(k, e);
  }
  const perDay = new Map();
  for (const v of visits) perDay.set(dayKey(v.start), (perDay.get(dayKey(v.start)) || 0) + 1);
  const days = [];
  if (visits.length) {
    const first = new Date(Math.min(...visits.map(v => v.start))), last = new Date(Math.max(...visits.map(v => v.start)));
    first.setHours(12, 0, 0, 0); last.setHours(12, 0, 0, 0);
    for (let d = new Date(Math.max(first, last - 89 * 864e5)); d <= last; d = new Date(+d + 864e5)) days.push({ key: dayKey(+d), date: +d, visits: perDay.get(dayKey(+d)) || 0 });
  }
  const group = (key, name) => {
    const m = new Map();
    for (const v of visits) {
      const k = v[key] || '';
      const g = m.get(k) || { key: k, name: name(k), visits: 0, seconds: 0, looks: 0, images: 0 };
      g.visits++; g.seconds += sec(v.end - v.start); g.looks += v.looks; g.images += v.images.size;
      g.lookSeconds = (g.lookSeconds || 0) + v.seconds;
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) => b.visits - a.visits);
  };
  return {
    visits: visits.length, looks: rows.length,
    avgVisit: visits.length ? visits.reduce((s, v) => s + sec(v.end - v.start), 0) / visits.length : 0,
    avgLook: lookSecs.length ? lookSecs.reduce((a, b) => a + b, 0) / lookSecs.length : 0,
    imagesSeen: images.size, totalImages,
    days, images: [...images.values()].sort((a, b) => b.seconds - a.seconds),
    categories: group('aud', k => k || 'No category'),
    languages: group('lang', k => LANG[k] || k || 'No language'),
  };
}

// one row of a horizontal bar list: label, bar, value
const barRow = (label, value, max, text, tip) =>
  `<div class="db-row" title="${esc(tip || `${label}: ${text}`)}"><span class="db-label" data-no-i18n>${esc(label)}</span>` +
  `<span class="db-track"><i style="width:${max ? Math.max(1.5, value / max * 100) : 0}%"></i></span><span class="db-val">${esc(text)}</span></div>`;

export function renderDashboard(el, d) {
  const maxDay = Math.max(1, ...d.days.map(x => x.visits));
  const fmtDay = (ms) => new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short' });
  const maxCat = Math.max(0, ...d.categories.map(x => x.visits)), maxLang = Math.max(0, ...d.languages.map(x => x.visits));
  const cmp = d.categories.filter(c => c.visits);
  const maxCmp = Math.max(0, ...cmp.map(c => c.lookSeconds / Math.max(1, c.looks)));
  el.innerHTML = `
  <div class="db-grid">
    <section class="db-card db-two"><h3>Visits per day</h3>
      ${d.days.length > 1 ? `<div class="db-days" role="img" aria-label="Visits per day">${d.days.map(x =>
        `<span class="db-day" title="${esc(fmtDay(x.date))}: ${x.visits}"><i style="height:${x.visits ? Math.max(3, x.visits / maxDay * 100) : 0}%"></i></span>`).join('')}</div>
        <div class="db-axis"><span>${esc(fmtDay(d.days[0].date))}</span><span>max ${maxDay}</span><span>${esc(fmtDay(d.days[d.days.length - 1].date))}</span></div>`
        : `<p class="muted small">All on ${esc(d.days[0] ? fmtDay(d.days[0].date) : '–')}: ${d.visits} visit${d.visits === 1 ? '' : 's'}.</p>`}
    </section>
    <section class="db-card"><h3>Who visited</h3>
      <p class="db-sub">Visitor category</p>
      ${d.categories.map(x => barRow(x.name, x.visits, maxCat, String(x.visits), `${x.name}: ${x.visits} visit${x.visits === 1 ? '' : 's'}`)).join('')}
      <p class="db-sub">Language</p>
      ${d.languages.map(x => barRow(x.name, x.visits, maxLang, String(x.visits), `${x.name}: ${x.visits} visit${x.visits === 1 ? '' : 's'}`)).join('')}
    </section>
    ${cmp.length > 1 ? `<section class="db-card db-wide"><h3>Visitor categories side by side</h3>
      <div class="db-scroll"><table class="db-table"><thead><tr><th>Category</th><th>Visits</th><th>Average visit</th><th>Images per visit</th><th>Average look</th><th></th></tr></thead><tbody>
      ${cmp.map(c => { const al = c.lookSeconds / Math.max(1, c.looks);
        return `<tr><td data-no-i18n>${esc(c.name)}</td><td>${c.visits}</td><td>${esc(dur(c.seconds / c.visits))}</td><td>${(c.images / c.visits).toFixed(1)}</td><td>${esc(dur(al))}</td>` +
          `<td class="db-bar"><span class="db-track"><i style="width:${maxCmp ? Math.max(1.5, al / maxCmp * 100) : 0}%"></i></span></td></tr>`; }).join('')}
      </tbody></table></div></section>` : ''}
  </div>`;
}

export const DASHBOARD_CSS = `
.db-grid { display: grid; grid-template-columns: 1fr; gap: 12px; }
.db-card { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.db-wide { grid-column: 1 / -1; }
@media (min-width: 1000px) { .db-grid { grid-template-columns: 2fr 1fr; } }
.db-card h3 { margin: 0 0 4px; font-size: 15px; }
.db-sub { margin: 6px 0 0; font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
.db-row { display: grid; grid-template-columns: minmax(80px, 34%) 1fr auto; gap: 10px; align-items: center; font-size: 13px; padding: 2px 0; }
.db-row:hover { background: var(--soft); border-radius: 6px; }
.db-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-val { font-variant-numeric: tabular-nums; color: var(--muted); min-width: 52px; text-align: right; }
.db-track { display: block; height: 10px; background: transparent; }
.db-track i { display: block; height: 100%; background: var(--accent); border-radius: 0 4px 4px 0; }
.db-days { display: flex; align-items: flex-end; gap: 2px; height: 140px; border-bottom: 1px solid var(--border); }
.db-day { flex: 1; height: 100%; display: flex; align-items: flex-end; min-width: 2px; }
.db-day:hover { background: var(--soft); }
.db-day i { display: block; width: 100%; background: var(--accent); border-radius: 4px 4px 0 0; }
.db-axis { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); }
.db-scroll { overflow-x: auto; }
.db-table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
.db-table th { text-align: left; font-weight: 600; color: var(--muted); padding: 4px 10px 6px 0; border-bottom: 1px solid var(--border); white-space: nowrap; }
.db-table td { padding: 6px 10px 6px 0; border-bottom: 1px solid var(--border); white-space: nowrap; }
.db-table td.db-bar { width: 30%; min-width: 80px; }
`;
