// Small page dialogs and messages in the page's own style, instead of the browser's confirm/prompt/alert
// boxes (which show the server's address and cannot be styled):
//   if (!(await pozyxUi.ask('Delete this visit?', { ok: 'Delete', danger: true }))) return;
//   const name = await pozyxUi.askText('Write its name:', { placeholder: '…' });   // null when cancelled
//   pozyxUi.toast('Saved.')        pozyxUi.toast('Could not save', 'err')
// Texts go through the page's translation (i18n.js) like everything else on the page.
(function () {
  const css = `
.pz-dlg { border: 1px solid var(--border, #ccc); border-radius: 14px; padding: 0; background: var(--panel, #fff); color: var(--text, #111); width: min(460px, 92vw); box-shadow: 0 18px 50px rgba(0,0,0,.28); }
.pz-dlg::backdrop { background: rgba(0,0,0,.42); }
.pz-dlg form { display: flex; flex-direction: column; gap: 14px; padding: 20px; margin: 0; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
.pz-dlg p { margin: 0; white-space: pre-line; }
.pz-dlg input { font: inherit; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--border, #ccc); background: var(--bg, #fff); color: inherit; width: 100%; box-sizing: border-box; }
.pz-dlg .pz-row { display: flex; justify-content: flex-end; gap: 10px; flex-wrap: wrap; }
.pz-dlg button { font: 600 14px system-ui, sans-serif; padding: 9px 18px; border-radius: 999px; border: 1px solid var(--border, #ccc); background: var(--panel, #fff); color: inherit; cursor: pointer; }
.pz-dlg button.pz-ok { background: var(--accent, #6e2e46); border-color: var(--accent, #6e2e46); color: var(--accent-text, #fff); }
.pz-dlg button.pz-ok.pz-danger { background: var(--danger, #b3261e); border-color: var(--danger, #b3261e); color: #fff; }
.pz-toasts { position: fixed; right: 16px; bottom: 16px; z-index: 2147483000; display: flex; flex-direction: column; gap: 8px; align-items: flex-end; pointer-events: none; }
.pz-toast { background: var(--text, #111); color: var(--panel, #fff); padding: 10px 16px; border-radius: 10px; font: 14px/1.4 system-ui, sans-serif; box-shadow: 0 8px 24px rgba(0,0,0,.25); max-width: min(420px, 90vw); opacity: 0; transform: translateY(8px); transition: opacity .2s, transform .2s; }
.pz-toast.show { opacity: 1; transform: none; }
.pz-toast.err { background: var(--danger, #b3261e); color: #fff; }
`;
  let styled = false;
  function style() { if (styled) return; styled = true; const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s); }
  const tr = (t) => (window.pozyxI18n ? window.pozyxI18n.t(t) : t);
  const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function dialog(msg, { ok = 'OK', cancel = 'Cancel', danger = false, input = null } = {}) {
    style();
    return new Promise((resolve) => {
      const d = document.createElement('dialog');
      d.className = 'pz-dlg';
      d.innerHTML = `<form method="dialog"><p>${esc(tr(msg))}</p>` +
        (input ? `<input type="text" autocomplete="off" value="${esc(input.value || '')}" placeholder="${esc(input.placeholder || '')}">` : '') +
        `<div class="pz-row"><button value="no" type="submit">${esc(tr(cancel))}</button><button value="yes" class="pz-ok${danger ? ' pz-danger' : ''}" type="submit">${esc(tr(ok))}</button></div></form>`;
      document.body.appendChild(d);
      const field = d.querySelector('input');
      d.addEventListener('close', () => {
        const yes = d.returnValue === 'yes';
        resolve(input ? (yes ? field.value : null) : yes);
        d.remove();
      });
      d.showModal();
      (field || d.querySelector('.pz-ok')).focus();
    });
  }
  let box = null;
  function toast(msg, kind = '', ms = 3200) {
    style();
    if (!box) { box = document.createElement('div'); box.className = 'pz-toasts'; box.setAttribute('role', 'status'); document.body.appendChild(box); }
    const t = document.createElement('div');
    // kind 'raw': the text is already translated (e.g. holds a server's own words) and is shown as it is
    const raw = / raw\b|^raw\b/.test(kind);
    t.className = 'pz-toast ' + kind;
    t.textContent = raw ? msg : tr(msg);
    if (raw) t.setAttribute('data-no-i18n', '');
    box.appendChild(t);
    requestAnimationFrame(() => t.classList.add('show'));
    setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, ms);
  }
  window.pozyxUi = {
    ask: (msg, opts) => dialog(msg, opts),
    askText: (msg, opts = {}) => dialog(msg, { ...opts, input: { value: opts.value, placeholder: opts.placeholder } }),
    toast,
  };
})();
