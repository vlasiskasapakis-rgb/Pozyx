// Connection to the Supabase database, shared by pozyx_live_map.html and sync_marker.html.
//
// Fill in the two values from Supabase: Project Settings → API (or "API Keys"):
//   url: the Project URL, e.g. https://abcdefghijkl.supabase.co
//   key: the anon public key (starts with eyJ...) or the publishable key (sb_publishable_...)
// This key is meant to be public. Never put the secret / service_role key here.
// Leave them empty to run both pages without a database.
window.POZYX_DB = {
  url: 'https://aawyndzgltaqrhcdwqfi.supabase.co',
  key: 'sb_publishable_AE8aSJSJV0Jh1HZINeai-A_IykYcd_Z',
};

// Older pages use the tables below directly. With a Digital Twin (app/, accounts.sql) the same calls are
// sent to that twin's own tables and files: pozyxDb.setTwin(id) switches this on.
const TWIN_TABLES = { ar_targets: 'tw_targets', ar_overlays: 'tw_overlays', ar_published: 'tw_published', looks: 'tw_looks', room_model: 'tw_room', ar_audiences: 'tw_audiences', ar_languages: 'tw_languages' };
const ONE_PER_TWIN = new Set(['tw_published', 'tw_room']);   // their single row was id = 'current'

window.pozyxDb = {
  twin: null,       // the Digital Twin the page works on (uuid), or null for the older tables
  useAuth: false,   // send the signed-in user's token (app pages and the editor of a twin)

  setTwin(id, { auth = true } = {}) { this.twin = id || null; this.useAuth = !!(id && auth); },

  configured() {
    const c = window.POZYX_DB;
    return !!(c && c.url && c.key);
  },

  // keepalive lets a small upload finish even if the page is closed right after (max 64 KB)
  // anon: true sends the request without the signed-in user (e.g. to read the older tables)
  async request(path, { method = 'GET', body, prefer, keepalive = false, anon = false } = {}) {
    const c = window.POZYX_DB;
    path = this.scopePath(path, method);
    const headers = { apikey: c.key, 'Content-Type': 'application/json', ...(await this.authHeader(anon)) };
    if (prefer) headers.Prefer = prefer;
    const res = await fetch(c.url.replace(/\/+$/, '') + '/rest/v1/' + path, {
      method, headers, keepalive, body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try { const j = await res.json(); if (j.message) msg = j.message; } catch (e) {}
      throw new Error(msg);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  },

  // How far this device's clock is from the database server's clock, in ms to ADD to Date.now().
  // Asks the server for its time a few times and keeps the fastest answer (least network delay).
  async measureClock(rounds = 8) {
    let best = null;
    for (let i = 0; i < rounds; i++) {
      const sent = Date.now(), p0 = performance.now();
      const server = +(await this.request('rpc/server_time_ms', { method: 'POST', body: {} }));
      const rtt = performance.now() - p0;
      const offset = server - (sent + rtt / 2);
      if (Number.isFinite(offset) && (!best || rtt < best.rtt)) best = { offset, rtt };
    }
    if (!best) throw new Error('no answer from the server clock');
    best.at = Date.now();
    return best;   // {offset, rtt, at}; accurate to about rtt / 2
  },

  // Insert rows, or update them if a row with the same key is already there (safe to retry).
  upsert(table, rows, onConflict, { keepalive = false } = {}) {
    let prefer = 'resolution=merge-duplicates,return=minimal';
    if (this.twin && TWIN_TABLES[table]) {
      rows = rows.map(r => ({ ...r, twin_id: this.twin }));
      if (ONE_PER_TWIN.has(TWIN_TABLES[table])) onConflict = 'twin_id';
      // visitors (not signed in) add looks through add_looks() in accounts.sql: they may add looks but
      // not read or change them. A look is only sent when it is finished, so a repeat is just skipped.
      if (table === 'looks' && !this.useAuth) {
        return this.request('rpc/add_looks', { method: 'POST', body: { rows }, keepalive }).catch((e) => {
          throw /add_looks/.test(e.message) ? new Error('run the updated supabase/accounts.sql in Supabase') : e;
        });
      }
      if (table === 'looks') prefer = 'resolution=ignore-duplicates,return=minimal';
    }
    return this.request(`${table}?on_conflict=${onConflict}`, { method: 'POST', body: rows, prefer, keepalive });
  },

  /* ---------- Digital Twins: the same calls on the twin's own tables ---------- */
  scopePath(path, method) {
    if (!this.twin) return path;
    const i = path.indexOf('?'), table = i < 0 ? path : path.slice(0, i);
    const to = TWIN_TABLES[table];
    if (!to) return path;
    let params = i < 0 ? [] : path.slice(i + 1).split('&').filter(Boolean);
    if (ONE_PER_TWIN.has(to)) params = params.filter(p => p !== 'id=eq.current');
    if (method !== 'POST') params.push('twin_id=eq.' + encodeURIComponent(this.twin));
    return to + (params.length ? '?' + params.join('&') : '');
  },
  // where a file of the twin is kept: twins/<twin>/<path as the page names it>
  scopeFile(path) {
    return this.twin && !String(path).startsWith('twins/') ? `twins/${this.twin}/${path}` : path;
  },

  /* ---------- accounts (Supabase Auth): email and password ---------- */
  auth: {
    KEY: 'pozyx.auth',
    get session() { try { return JSON.parse(localStorage.getItem(this.KEY) || 'null'); } catch (e) { return null; } },
    set session(s) { try { if (s) localStorage.setItem(this.KEY, JSON.stringify(s)); else localStorage.removeItem(this.KEY); } catch (e) {} },
    get user() { const s = this.session; return s && s.user ? s.user : null; },
    async call(path, body, token) {
      const c = window.POZYX_DB;
      const headers = { apikey: c.key, 'Content-Type': 'application/json' };
      if (token) headers.Authorization = 'Bearer ' + token;
      const res = await fetch(c.url.replace(/\/+$/, '') + '/auth/v1/' + path, { method: 'POST', headers, body: JSON.stringify(body || {}) });
      const text = await res.text();
      let j = null;
      try { j = text ? JSON.parse(text) : null; } catch (e) {}
      if (!res.ok) throw new Error((j && (j.msg || j.error_description || j.message || j.error)) || `${res.status} ${res.statusText}`);
      return j;
    },
    keep(j) {
      if (!j || !j.access_token) return null;
      const s = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (+j.expires_in || 3600), user: j.user ? { id: j.user.id, email: j.user.email } : (this.user || null) };
      this.session = s;
      return s;
    },
    // resolves with the session, or null when the email must be confirmed first
    async signUp(email, password, redirectTo) {
      const j = await this.call('signup' + (redirectTo ? '?redirect_to=' + encodeURIComponent(redirectTo) : ''), { email, password });
      return this.keep(j);
    },
    async signIn(email, password) { return this.keep(await this.call('token?grant_type=password', { email, password })); },
    async resetPassword(email, redirectTo) { await this.call('recover' + (redirectTo ? '?redirect_to=' + encodeURIComponent(redirectTo) : ''), { email }); },
    async setPassword(password) {
      const c = window.POZYX_DB, token = await this.token();
      const res = await fetch(c.url.replace(/\/+$/, '') + '/auth/v1/user', { method: 'PUT', headers: { apikey: c.key, 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ password }) });
      if (!res.ok) { let m = `${res.status}`; try { const j = await res.json(); m = j.msg || j.message || m; } catch (e) {} throw new Error(m); }
    },
    async signOut() {
      const s = this.session;
      this.session = null;
      if (s) try { await this.call('logout', {}, s.access_token); } catch (e) {}
    },
    // after the link in a confirmation or password email: the session is in the address (#access_token=...)
    fromAddress() {
      const h = new URLSearchParams(location.hash.slice(1));
      if (!h.get('access_token')) return h.get('error_description') ? { error: h.get('error_description') } : null;
      let user = null;
      try { const p = JSON.parse(atob(h.get('access_token').split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); user = { id: p.sub, email: p.email }; } catch (e) {}
      const s = this.keep({ access_token: h.get('access_token'), refresh_token: h.get('refresh_token'), expires_in: h.get('expires_in'), expires_at: +h.get('expires_at') || 0, user });
      history.replaceState(null, '', location.pathname + location.search);
      return { session: s, type: h.get('type') };
    },
    refreshing: null,
    // a valid access token (renewed a minute before it runs out), or null when signed out
    async token() {
      const s = this.session;
      if (!s) return null;
      if (s.expires_at - 60 > Date.now() / 1000) return s.access_token;
      if (!this.refreshing) this.refreshing = this.call('token?grant_type=refresh_token', { refresh_token: s.refresh_token })
        .then(j => this.keep(j), (e) => { if (/invalid|not found|revoked|expired/i.test(e.message)) this.session = null; throw e; })
        .finally(() => { this.refreshing = null; });
      const n = await this.refreshing;
      return n ? n.access_token : null;
    },
  },
  async authHeader(anon) {
    const c = window.POZYX_DB;
    if (this.useAuth && !anon) { const t = await this.auth.token(); if (t) return { Authorization: 'Bearer ' + t }; }
    return c.key.startsWith('eyJ') ? { Authorization: 'Bearer ' + c.key } : {};   // older anon keys
  },

  /* ---------- file storage (bucket "ar") ---------- */

  // fetch, waiting and trying again when the server is busy (429 too many requests, or 5xx)
  async fetchPatiently(url, init, tries = 5) {
    for (let k = 0; ; k++) {
      const res = await fetch(url, init);
      if (res.ok || !(res.status === 429 || res.status >= 500) || k >= tries) return res;
      const after = +res.headers.get('retry-after');
      await new Promise(r => setTimeout(r, Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : 2000 * 2 ** k));
    }
  },

  // Public address of a stored file
  fileUrl(path) {
    path = this.scopeFile(path);
    return window.POZYX_DB.url.replace(/\/+$/, '') + '/storage/v1/object/public/ar/' + path.split('/').map(encodeURIComponent).join('/');
  },

  // Upload (or replace) a file; resolves with its path
  async uploadFile(path, blob, contentType) {
    const c = window.POZYX_DB;
    const headers = { apikey: c.key, 'Content-Type': contentType || blob.type || 'application/octet-stream', 'x-upsert': 'true', ...(await this.authHeader()) };
    const res = await this.fetchPatiently(c.url.replace(/\/+$/, '') + '/storage/v1/object/ar/' + this.scopeFile(path).split('/').map(encodeURIComponent).join('/'), {
      method: 'POST', headers, body: blob,
    });
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try { const j = await res.json(); if (j.message || j.error) msg = j.message || j.error; } catch (e) {}
      throw new Error(`upload failed: ${msg}`);
    }
    return path;
  },

  async removeFiles(paths) {
    const c = window.POZYX_DB;
    if (!paths.length) return;
    const headers = { apikey: c.key, 'Content-Type': 'application/json', ...(await this.authHeader()) };
    await fetch(c.url.replace(/\/+$/, '') + '/storage/v1/object/ar', { method: 'DELETE', headers, body: JSON.stringify({ prefixes: paths.map(p => this.scopeFile(p)) }) });
  },

  remove(table, column, value) {
    return this.request(`${table}?${column}=eq.${encodeURIComponent(value)}`, { method: 'DELETE', prefer: 'return=minimal' });
  },
};
