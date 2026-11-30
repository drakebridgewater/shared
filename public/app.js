// Shared front end: vanilla JS, no build step.
const $app = document.getElementById('app');
let me = { user: null, maxUploadMb: 0 };
let cleanup = () => {};

// ---------- tiny helpers ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v; // only used with constant icon strings
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
}
const ICON = {
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
};
async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: opts.body && typeof opts.body === 'string' ? { 'Content-Type': 'application/json', ...opts.headers } : opts.headers,
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw Object.assign(new Error(data?.error || data || res.statusText), { status: res.status, data });
  return data;
}
let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}
const fmtSize = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`;
function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}
const ext = (name) => (name.includes('.') ? name.split('.').pop().toUpperCase().slice(0, 5) : 'FILE');
const isImage = (f) => /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(f.mime);
const ACCESS_LABEL = {
  file: { private: 'Only me', view: 'Anyone with link can view', download: 'Anyone with link can view & download' },
  note: { private: 'Only me', view: 'Anyone with link can view', edit: 'Anyone with link can edit' },
  todo: { private: 'Only me', view: 'Anyone with link can view', edit: 'Anyone with link can edit' },
};
const debounce = (fn, ms) => { let t; const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; d.flush = () => { clearTimeout(t); fn(); }; d.cancel = () => clearTimeout(t); return d; };

// ---------- theme ----------
const themeBtn = document.getElementById('theme');
function currentTheme() {
  return document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
function paintThemeBtn() { themeBtn.innerHTML = currentTheme() === 'dark' ? ICON.sun : ICON.moon; }
themeBtn.onclick = () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch {}
  paintThemeBtn();
};
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paintThemeBtn);
paintThemeBtn();

// ---------- routing ----------
function go(path) { history.pushState({}, '', path); render(); }
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  e.preventDefault(); go(a.getAttribute('href'));
});
addEventListener('popstate', render);

function renderWho() {
  const who = document.getElementById('who');
  who.replaceChildren(me.user
    ? h('span', {}, me.user, ' · ', h('a', { href: '/auth/logout' }, 'Sign out'))
    : h('a', { href: `/auth/login?next=${encodeURIComponent(location.pathname)}` }, 'Sign in'));
}

async function render() {
  cleanup(); cleanup = () => {};
  const m = /^\/s\/([\w-]+)$/.exec(location.pathname);
  if (m) return renderItem(m[1]);
  if (!me.user) return renderLanding();
  return renderHome();
}

// ---------- landing ----------
function renderLanding() {
  $app.replaceChildren(h('section', { class: 'hero' },
    h('h1', {}, 'Share anything, simply.'),
    h('p', {}, 'Files, notes and todo lists. Sign in to add your own, then choose who can view, download or edit each one.'),
    h('a', { class: 'btn primary lg', href: '/auth/login?next=/' }, 'Sign in'),
    h('div', { class: 'features' }, h('span', {}, '↑ Drag & drop files'), h('span', {}, '✎ Auto-saving notes'), h('span', {}, '✓ Todo lists')),
  ));
}

// ---------- home ----------
let tab = 'files';
try { tab = localStorage.getItem('tab') || 'files'; } catch {}

async function renderHome() {
  const tabs = h('div', { class: 'tabs', role: 'tablist' },
    ...[['files', 'Files'], ['note', 'Notes'], ['todo', 'Todos']].map(([k, label]) =>
      h('button', { role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = k; try { localStorage.setItem('tab', k); } catch {} renderHome(); } }, label)));
  const body = h('div');
  $app.replaceChildren(tabs, body);
  let list = [];
  try { list = await api('/api/items'); } catch (e) { if (e.status === 401) { me.user = null; renderWho(); return renderLanding(); } }
  if (tab === 'files') renderFiles(body, list.filter((i) => i.type === 'file'));
  else renderDocs(body, tab, list.filter((i) => i.type === tab));
}

function accessBadge(item) {
  return item.access === 'private' ? h('span', { class: 'badge' }, 'Private') : h('span', { class: 'badge shared' }, item.access === 'edit' ? 'Can edit' : item.access === 'download' ? 'Download' : 'View');
}

function renderFiles(body, files) {
  const input = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => uploadAll([...input.files]) });
  const drop = h('div', { class: 'drop', tabindex: 0, onclick: () => input.click(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } } },
    h('strong', {}, 'Drop files here'),
    h('span', {}, `or click to choose · up to ${me.maxUploadMb >= 1024 ? `${me.maxUploadMb / 1024} GB` : `${me.maxUploadMb} MB`} each`), input);
  const uploads = h('div', { class: 'uploads' });
  const grid = files.length ? h('div', { class: 'grid' }, files.map(fileCard)) : h('div', { class: 'empty' }, 'No files yet.');
  body.replaceChildren(drop, uploads, h('div', { class: 'list-head' }, h('h2', {}, `${files.length} file${files.length === 1 ? '' : 's'}`)), grid);

  // whole-window drag & drop
  let depth = 0;
  const enter = (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); depth++; document.body.classList.add('dragging'); } };
  const leave = () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } };
  const over = (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
  const dropped = (e) => { e.preventDefault(); depth = 0; document.body.classList.remove('dragging'); if (e.dataTransfer.files.length) uploadAll([...e.dataTransfer.files]); };
  addEventListener('dragenter', enter); addEventListener('dragleave', leave); addEventListener('dragover', over); addEventListener('drop', dropped);
  const onPaste = (e) => { const f = [...(e.clipboardData?.files || [])]; if (f.length) uploadAll(f); };
  addEventListener('paste', onPaste);
  cleanup = () => {
    removeEventListener('dragenter', enter); removeEventListener('dragleave', leave); removeEventListener('dragover', over);
    removeEventListener('drop', dropped); removeEventListener('paste', onPaste); document.body.classList.remove('dragging');
  };

  async function uploadAll(list) {
    let ok = 0;
    await Promise.all(list.map((f) => uploadOne(f, uploads).then(() => ok++, () => {})));
    if (ok) { toast(`Uploaded ${ok} file${ok === 1 ? '' : 's'}`); if (tab === 'files' && location.pathname === '/') renderHome(); }
  }
}

function uploadOne(file, container) {
  const bar = h('i');
  const row = h('div', { class: 'upload' }, h('div', {}, file.name, ' ', h('span', { style: 'color:var(--muted)' }, fmtSize(file.size))), h('div', { class: 'bar' }, bar));
  container.append(row);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) bar.style.width = `${(e.loaded / e.total) * 100}%`; };
    xhr.onload = () => {
      if (xhr.status === 201) { row.remove(); resolve(); }
      else { row.classList.add('err'); let msg = 'failed'; try { msg = JSON.parse(xhr.responseText).error; } catch {} row.firstChild.append(` — ${msg}`); reject(); }
    };
    xhr.onerror = () => { row.classList.add('err'); row.firstChild.append(' — network error'); reject(); };
    xhr.send(file);
  });
}

function fileCard(f) {
  const thumb = isImage(f.file)
    ? h('div', { class: 'thumb' }, h('img', { src: `/raw/${f.id}`, alt: '', loading: 'lazy' }))
    : h('div', { class: 'thumb' }, ext(f.file.name));
  return h('a', { class: 'card', href: `/s/${f.id}`, 'data-link': true }, thumb,
    h('div', { class: 'meta' }, h('div', { class: 'name', title: f.title }, f.title),
      h('div', { class: 'sub' }, fmtSize(f.file.size), ' · ', ago(f.createdAt), accessBadge(f))));
}

function renderDocs(body, type, docs) {
  const noun = type === 'note' ? 'note' : 'list';
  const create = async () => { const item = await api('/api/items', { method: 'POST', body: JSON.stringify({ type }) }); go(`/s/${item.id}`); };
  const grid = docs.length
    ? h('div', { class: 'grid' }, docs.map((d) => h('a', { class: 'card', href: `/s/${d.id}`, 'data-link': true },
        h('div', { class: 'preview' }, type === 'note' ? (d.preview || 'Empty note') : `${d.count.done} of ${d.count.total} done`),
        h('div', { class: 'meta' }, h('div', { class: 'name' }, d.title), h('div', { class: 'sub' }, ago(d.updatedAt), accessBadge(d))))))
    : h('div', { class: 'empty' }, `No ${noun}s yet.`);
  body.replaceChildren(h('div', { class: 'list-head' },
    h('h2', {}, `${docs.length} ${noun}${docs.length === 1 ? '' : 's'}`),
    h('button', { class: 'btn primary', onclick: create }, `New ${noun}`)), grid);
}

// ---------- item page ----------
async function renderItem(id) {
  $app.replaceChildren(h('div', { class: 'empty' }, 'Loading…'));
  let item;
  try { item = await api(`/api/items/${id}`); }
  catch {
    $app.replaceChildren(h('div', { class: 'hero' }, h('h1', {}, 'Not available'),
      h('p', {}, me.user ? 'This item doesn’t exist or isn’t shared.' : 'This item doesn’t exist, isn’t shared, or needs you to sign in.'),
      me.user ? h('a', { class: 'btn', href: '/', 'data-link': true }, 'Back home') : h('a', { class: 'btn primary', href: `/auth/login?next=/s/${id}` }, 'Sign in')));
    return;
  }
  const owner = item.role === 'owner';
  const editable = owner || item.role === 'edit';
  const status = h('span', { class: 'status' });

  const title = h(owner ? 'input' : 'div', { class: 'title', value: item.title, readOnly: !owner, 'aria-label': 'Title' });
  if (!owner) title.textContent = item.title;
  if (owner) {
    const saveTitle = debounce(async () => { item.title = title.value; const upd = await api(`/api/items/${id}`, { method: 'PATCH', body: JSON.stringify({ title: title.value }) }); item.updatedAt = upd.updatedAt; document.title = `${upd.title} · Shared`; }, 500);
    title.oninput = saveTitle;
    title.onkeydown = (e) => { if (e.key === 'Enter') title.blur(); };
  }
  document.title = `${item.title} · Shared`;

  const actions = h('div', { class: 'share' });
  if (owner) {
    const sel = h('select', { 'aria-label': 'Who can access', onchange: async () => {
      const upd = await api(`/api/items/${id}`, { method: 'PATCH', body: JSON.stringify({ access: sel.value }) });
      item.access = upd.access; item.updatedAt = upd.updatedAt;
      toast(sel.value === 'private' ? 'Now private' : 'Sharing updated — copy the link to send it');
    } }, Object.entries(ACCESS_LABEL[item.type]).map(([k, label]) => h('option', { value: k, selected: item.access === k }, label)));
    const copy = h('button', { class: 'btn', onclick: async () => {
      const url = `${location.origin}/s/${id}`;
      try { await navigator.clipboard.writeText(url); toast(item.access === 'private' ? 'Link copied (still private — change access to share)' : 'Link copied'); }
      catch { prompt('Copy this link', url); }
    } }, 'Copy link');
    const del = h('button', { class: 'btn danger', onclick: async () => {
      if (!confirm(`Delete “${item.title}”? This can’t be undone.`)) return;
      await api(`/api/items/${id}`, { method: 'DELETE' }); toast('Deleted'); go('/');
    } }, 'Delete');
    actions.append(sel, copy, del);
  }
  if (item.type === 'file' && (owner || item.role === 'download')) {
    actions.prepend(h('a', { class: 'btn primary', href: `/raw/${id}/${encodeURIComponent(item.file.name)}?dl` }, 'Download'));
  }

  const back = me.user ? h('a', { class: 'icon-btn', href: '/', 'data-link': true, html: ICON.back, 'aria-label': 'Back', title: 'Back' }) : null;
  const head = h('div', { class: 'item-head' }, back, title, item.type !== 'file' ? status : null, actions);
  const body = h('div');
  $app.replaceChildren(head, body);

  if (!owner && !editable && item.type !== 'file') body.append(h('div', { class: 'notice' }, 'View only'));
  if (item.type === 'file') return renderFile(body, item);
  if (item.type === 'note') return renderNote(body, item, editable, status);
  if (item.type === 'todo') return renderTodo(body, item, editable, status);
}

async function renderFile(body, item) {
  const f = item.file; const src = `/raw/${item.id}`;
  const info = h('div', { class: 'file-info' }, `${f.name} · ${fmtSize(f.size)} · uploaded ${ago(item.createdAt)}`);
  let viewer;
  if (isImage(f)) {
    const img = h('img', { src, alt: f.name, onclick: () => img.classList.toggle('zoom') });
    viewer = h('div', { class: 'viewer media' }, img);
  } else if (/^video\//.test(f.mime)) {
    viewer = h('div', { class: 'viewer media' }, h('video', { src, controls: true, playsInline: true, preload: 'metadata' }));
  } else if (/^audio\//.test(f.mime)) {
    viewer = h('div', { class: 'viewer media' }, h('audio', { src, controls: true, preload: 'metadata' }));
  } else if (f.mime === 'application/pdf') {
    viewer = h('div', { class: 'viewer' }, h('iframe', { src, title: f.name }));
  } else if (f.mime.startsWith('text/') || f.textLike) {
    const pre = h('pre', {}, 'Loading…');
    viewer = h('div', { class: 'viewer' }, pre);
    if (f.size > 5 * 1024 * 1024) pre.textContent = 'This file is too large to preview.';
    else fetch(src).then((r) => r.text()).then((t) => { pre.textContent = t || '(empty file)'; }, () => { pre.textContent = 'Could not load preview.'; });
  } else {
    viewer = h('div', { class: 'viewer' }, h('div', { class: 'nopreview' }, h('div', { class: 'ext' }, ext(f.name)), 'No preview for this kind of file.'));
  }
  body.append(viewer, info);
}

// Polls for changes made elsewhere while the page is open and idle.
function poll(item, isBusy, apply) {
  const timer = setInterval(async () => {
    if (document.hidden || isBusy()) return;
    try {
      const fresh = await api(`/api/items/${item.id}`);
      if (fresh.updatedAt !== item.updatedAt && !isBusy()) apply(fresh);
    } catch {}
  }, 4000);
  return () => clearInterval(timer);
}

function renderNote(body, item, editable, status) {
  const ta = h('textarea', { class: 'note', value: item.content, readOnly: !editable, placeholder: editable ? 'Start typing… it saves itself.' : '', spellcheck: true });
  body.append(ta);
  let dirty = false, saving = false;
  const save = debounce(async () => {
    if (!dirty || saving) return;
    saving = true; dirty = false; status.textContent = 'Saving…';
    const content = ta.value;
    try {
      let upd;
      try { upd = await api(`/api/items/${item.id}`, { method: 'PATCH', body: JSON.stringify({ content, baseVersion: item.updatedAt }) }); }
      catch (e) {
        if (e.status !== 409) throw e;
        // Someone else saved meanwhile. You are typing here, so your text wins.
        item.updatedAt = e.data.item.updatedAt;
        upd = await api(`/api/items/${item.id}`, { method: 'PATCH', body: JSON.stringify({ content, baseVersion: item.updatedAt }) });
        toast('This note was also changed elsewhere — kept your version');
      }
      item.updatedAt = upd.updatedAt; item.content = content;
      status.textContent = 'Saved';
    } catch { dirty = true; status.textContent = 'Not saved — retrying'; setTimeout(save, 3000); }
    finally { saving = false; if (dirty) save(); }
  }, 600);
  ta.addEventListener('input', () => { dirty = true; status.textContent = 'Editing…'; save(); });
  ta.addEventListener('blur', () => save.flush());
  const beforeUnload = (e) => { if (dirty || saving) { save.flush(); e.preventDefault(); } };
  addEventListener('beforeunload', beforeUnload);
  const stopPoll = poll(item, () => dirty || saving || document.activeElement === ta, (fresh) => {
    item.updatedAt = fresh.updatedAt; item.content = fresh.content; ta.value = fresh.content; status.textContent = 'Updated';
  });
  status.textContent = editable ? 'Saved' : '';
  if (editable && !item.content) ta.focus();
  cleanup = () => { save.flush(); stopPoll(); removeEventListener('beforeunload', beforeUnload); };
}

function renderTodo(body, item, editable, status) {
  let todos = item.todos;
  let pending = Promise.resolve();
  let busy = 0;
  const box = h('div', { class: 'todos' });
  body.append(box);

  // Every change is an operation on the list, so it can be replayed on a
  // fresher copy when someone else changed the list at the same time.
  const queued = []; // ops applied locally but not yet confirmed by the server
  function change(op) {
    todos = op(structuredClone(todos)); queued.push(op); draw();
    busy++; status.textContent = 'Saving…';
    pending = pending.then(async () => {
      try {
        let upd, sent = queued.length;
        try { upd = await api(`/api/items/${item.id}`, { method: 'PATCH', body: JSON.stringify({ todos, baseVersion: item.updatedAt }) }); }
        catch (e) {
          if (e.status !== 409) throw e;
          // Changed elsewhere: replay every unconfirmed op on the fresh list.
          todos = queued.reduce((list, o) => o(list), e.data.item.todos); item.updatedAt = e.data.item.updatedAt;
          sent = queued.length; draw();
          upd = await api(`/api/items/${item.id}`, { method: 'PATCH', body: JSON.stringify({ todos, baseVersion: item.updatedAt }) });
        }
        item.updatedAt = upd.updatedAt; queued.splice(0, sent);
        status.textContent = 'Saved';
      } catch { status.textContent = 'Not saved'; toast('Could not save — check your connection'); }
      finally { busy--; if (!busy) draw(); }
    });
  }
  const newId = () => Math.random().toString(36).slice(2, 10);

  const input = h('input', { placeholder: 'Add a todo and press Enter', 'aria-label': 'New todo', maxLength: 1000 });
  input.onkeydown = (e) => {
    if (e.key !== 'Enter' || !input.value.trim()) return;
    const t = { id: newId(), text: input.value.trim(), done: false };
    input.value = '';
    change((list) => [...list, t]);
  };

  function draw() {
    const rows = todos.map((t) => {
      const text = h('input', { class: 'text', value: t.text, readOnly: !editable, 'aria-label': 'Todo' });
      text.onkeydown = (e) => { if (e.key === 'Enter') text.blur(); if (e.key === 'Escape') { text.value = t.text; text.blur(); } };
      text.onchange = () => {
        const v = text.value.trim();
        if (!v) change((list) => list.filter((x) => x.id !== t.id));
        else change((list) => list.map((x) => (x.id === t.id ? { ...x, text: v } : x)));
      };
      return h('div', { class: `todo${t.done ? ' done' : ''}` },
        h('input', { type: 'checkbox', checked: t.done, disabled: !editable, 'aria-label': 'Done',
          onchange: (e) => { const done = e.target.checked; change((list) => list.map((x) => (x.id === t.id ? { ...x, done } : x))); } }),
        text,
        editable ? h('button', { class: 'icon-btn', html: ICON.x, 'aria-label': 'Delete', title: 'Delete',
          onclick: () => change((list) => list.filter((x) => x.id !== t.id)) }) : null);
    });
    const left = todos.filter((t) => !t.done).length;
    const doneCount = todos.length - left;
    const focused = document.activeElement === input;
    box.replaceChildren(
      editable ? h('div', { class: 'todo-add' }, input) : null,
      ...rows,
      todos.length ? h('div', { class: 'todo-foot' }, h('span', {}, `${left} left`),
        editable && doneCount ? h('button', { onclick: () => change((list) => list.filter((x) => !x.done)) }, `Clear ${doneCount} done`) : h('span')) : h('div', { class: 'empty' }, 'Nothing to do.'));
    if (focused) input.focus();
  }
  draw();
  status.textContent = editable ? 'Saved' : '';
  if (editable) input.focus();
  const stopPoll = poll(item, () => busy > 0 || (document.activeElement?.closest?.('.todos') && document.activeElement !== input) || input.value, (fresh) => {
    item.updatedAt = fresh.updatedAt; todos = fresh.todos; draw();
  });
  cleanup = stopPoll;
}

// ---------- boot ----------
(async () => {
  try { me = await api('/api/me'); } catch {}
  renderWho();
  render();
})();
