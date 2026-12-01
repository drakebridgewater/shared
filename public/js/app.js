// Shared: files, notes and todo lists you can share by link.
// Routes: / (files), /notes, /todos, /s/<id> (one item, also what a shared link opens).

const B = window.Bridgewater;
const $ = (s, el = document) => el.querySelector(s);

/* ---------- small DOM helper ---------- */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "value" || k === "readOnly" || k === "checked" || k === "disabled") el[k] = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const mono = (text) => h("span", { class: "bw-mono" }, text);

/* ---------- api ---------- */
async function api(path, opts = {}) {
  const res = await fetch(`/api/${path}`, {
    method: opts.method,
    headers: opts.body ? { "content-type": "application/json" } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `The server said ${res.status}`), { status: res.status, data });
  return data;
}

/* ---------- formatting ---------- */
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
const fmtDate = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return plural(Math.floor(s / 86400), "day") + " ago";
  return fmtDate(iso);
}
const ext = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase().slice(0, 8) : "file");
const isImage = (f) => /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(f.mime);
const debounce = (fn, ms) => {
  let t;
  const d = () => { clearTimeout(t); t = setTimeout(fn, ms); };
  d.flush = () => { clearTimeout(t); fn(); };
  return d;
};

// Who else can open an item, as the owner chooses it.
const ACCESS = {
  file: [["private", "Only me"], ["view", "Anyone with the link can view"], ["download", "Anyone with the link can view and download"]],
  note: [["private", "Only me"], ["view", "Anyone with the link can view"], ["edit", "Anyone with the link can edit"]],
  todo: [["private", "Only me"], ["view", "Anyone with the link can view"], ["edit", "Anyone with the link can edit"]],
};
const ACCESS_WORD = { private: "private", view: "view link", download: "download link", edit: "edit link" };
const accessStatus = (access) => B.Status({ state: access === "private" ? "private" : "public", label: ACCESS_WORD[access] });

/* ---------- toast ---------- */
// Errors stay until dismissed (the shared toast's err default).
const toast = (message, isError = false) => B.toast({ message, role: isError ? "err" : "ok" });

/* ---------- state and routing ---------- */
const state = { me: { user: null }, labels: {} };
let cleanup = () => {};

function parseRoute(pathname) {
  const p = pathname.replace(/\/+$/, "") || "/";
  if (p === "/") return { view: "files" };
  if (p === "/notes") return { view: "note" };
  if (p === "/todos") return { view: "todo" };
  const m = /^\/s\/([\w-]+)$/.exec(p);
  if (m) return { view: "item", id: m[1] };
  return { view: "missing" };
}

function go(href) {
  history.pushState({}, "", href);
  route();
}

document.addEventListener("click", (e) => {
  const a = e.target.closest("a[href]");
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || /^\/(api|raw|auth)\//.test(url.pathname) || a.hasAttribute("download") || a.target) return;
  e.preventDefault();
  if (url.pathname !== location.pathname) go(url.pathname);
});
window.addEventListener("popstate", () => route());

/* ---------- shell ---------- */
const signInHref = () => `/auth/login?next=${encodeURIComponent(location.pathname)}`;

function renderHeader(r) {
  const me = state.me;
  const props = { user: me.user || "you", signIn: signInHref(), labels: state.labels };
  if (me.user) {
    props.nav = [
      { label: "Files", href: "/", current: r.view === "files" },
      { label: "Notes", href: "/notes", current: r.view === "note" },
      { label: "Todos", href: "/todos", current: r.view === "todo" },
    ];
    props.account = {
      label: (me.name || me.user).split(" ")[0],
      name: me.name || me.user,
      detail: me.email || me.user,
      items: [{ label: "Sign out", href: "/auth/logout" }],
    };
  }
  $("#hdr").replaceChildren(B.Header(props));
}

function pageHead(title, meta, actions = []) {
  return h(
    "div",
    { class: "bw-pagehead" },
    h("div", { class: "bw-pagehead__text" }, h("h1", null, title), meta && h("p", { class: "bw-pagehead__meta" }, meta)),
    actions.length ? h("div", { class: "bw-pagehead__actions" }, actions) : null,
  );
}

function focusPage(title, lede, actions) {
  return h("div", { class: "bw-focus" }, h("h1", null, title), h("p", { class: "bw-focus__lede" }, lede), h("div", { class: "bw-focus__actions" }, actions));
}

async function route() {
  cleanup();
  cleanup = () => {};
  const r = parseRoute(location.pathname);
  if (r.view !== "item") state.labels = {};
  renderHeader(r);
  const view = $("#view");
  try {
    if (r.view === "item") return await renderItem(r.id);
    if (r.view === "missing") {
      document.title = "Shared";
      return view.replaceChildren(focusPage("Not here", ["There is no page at ", mono(location.pathname), "."], B.Button({ label: "Go to files", variant: "primary", href: "/" })));
    }
    if (!state.me.user) return renderLanding();
    const items = await api("items");
    if (r.view === "files") renderFiles(items.filter((i) => i.type === "file"));
    else renderDocs(r.view, items.filter((i) => i.type === r.view));
  } catch (err) {
    if (err.status === 401) { state.me = { user: null }; renderHeader(r); return renderLanding(); }
    view.replaceChildren(focusPage("Could not load", err.message, B.Button({ label: "Try again", variant: "primary", onClick: () => route() })));
  }
}

/* ---------- landing ---------- */
function renderLanding() {
  document.title = "Shared";
  $("#view").replaceChildren(
    h("section", { class: "bw-hero" },
      h("h1", { class: "bw-display" }, "Shared"),
      h("p", null, "Files, notes and todo lists you can share by link. Sign in to add your own. Each one stays private until you choose who can view, download or edit it."),
      B.Button({ label: "Sign in", variant: "primary", href: signInHref() })),
    h("div", { class: "bw-page__skyline" }, B.Skyline({ title: "Mt. Hood" })),
  );
}

/* ---------- files ---------- */
function renderFiles(files) {
  document.title = "Files · Shared";
  const shared = files.filter((f) => f.access !== "private").length;
  const input = h("input", { type: "file", multiple: true, hidden: true, onChange: () => { uploadAll([...input.files]); input.value = ""; } });
  const mb = state.me.maxUploadMb;
  const drop = h("button", { type: "button", class: "drop", onClick: () => input.click() },
    h("strong", null, "Drop files here"),
    h("span", null, `Or choose files, or paste. Up to ${mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`} each.`));
  const uploads = h("ul", { class: "uploads", hidden: true });
  const rows = files.length
    ? B.Rows({
        rows: files.map((f) => ({
          name: f.title,
          href: `/s/${f.id}`,
          tile: true,
          icon: isImage(f.file) ? `/raw/${f.id}` : undefined,
          host: `${ext(f.file.name)} · ${fmtSize(f.file.size)} · ${ago(f.createdAt)}`,
          state: f.access === "private" ? "private" : "public",
          stateLabel: ACCESS_WORD[f.access],
        })),
      })
    : B.State({ title: "No files yet", message: "Drop files above, choose them or paste." });
  $("#view").replaceChildren(
    pageHead("Files", [mono(plural(files.length, "file")), shared ? ` · ${shared} shared` : null],
      [B.Button({ label: "Upload files", variant: "primary", onClick: () => input.click() })]),
    input, drop, uploads, rows,
  );

  // Drop anywhere on the window, or paste.
  let depth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
  const enter = (e) => { if (hasFiles(e)) { e.preventDefault(); depth++; document.body.classList.add("dragging"); } };
  const leave = () => { if (--depth <= 0) { depth = 0; document.body.classList.remove("dragging"); } };
  const over = (e) => { if (hasFiles(e)) e.preventDefault(); };
  const dropped = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; document.body.classList.remove("dragging");
    uploadAll([...e.dataTransfer.files]);
  };
  const paste = (e) => { const f = [...(e.clipboardData?.files || [])]; if (f.length) uploadAll(f); };
  const on = [["dragenter", enter], ["dragleave", leave], ["dragover", over], ["drop", dropped], ["paste", paste]];
  on.forEach(([ev, fn]) => window.addEventListener(ev, fn));
  cleanup = () => { on.forEach(([ev, fn]) => window.removeEventListener(ev, fn)); document.body.classList.remove("dragging"); };

  async function uploadAll(list) {
    if (!list.length) return;
    uploads.hidden = false;
    const results = await Promise.allSettled(list.map((f) => uploadOne(f, uploads)));
    const ok = results.filter((r) => r.status === "fulfilled").length;
    if (ok) toast(`${plural(ok, "file")} uploaded`);
    if (ok && location.pathname === "/") route();
  }
}

function uploadOne(file, list) {
  // Slides until the browser reports how much is sent.
  const bar = B.Progress({ label: file.name, text: fmtSize(file.size) });
  const row = h("li", { class: "upload" }, bar);
  list.append(row);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/upload");
    xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name));
    let sent = {};
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      sent = { value: e.loaded, max: e.total };
      bar.update({ ...sent, text: `${fmtSize(e.loaded)} / ${fmtSize(e.total)}` });
    };
    const fail = (msg) => { bar.update({ ...sent, failed: true, text: msg }); reject(new Error(msg)); };
    xhr.onload = () => {
      if (xhr.status === 201) { row.remove(); resolve(); return; }
      let msg = "not uploaded";
      try { msg = JSON.parse(xhr.responseText).error; } catch {}
      fail(msg);
    };
    xhr.onerror = () => fail("not uploaded, the connection dropped");
    xhr.send(file);
  });
}

/* ---------- notes and todo lists ---------- */
function renderDocs(type, docs) {
  const note = type === "note";
  document.title = `${note ? "Notes" : "Todos"} · Shared`;
  const create = async () => {
    try {
      const item = await api("items", { method: "POST", body: { type } });
      go(`/s/${item.id}`);
    } catch (err) { toast(`Not created. ${err.message}`, true); }
  };
  const rows = docs.length
    ? B.Rows({
        rows: docs.map((d) => ({
          name: d.title,
          href: `/s/${d.id}`,
          host: note ? (d.preview || "Empty").split("\n")[0] : `${d.count.done} of ${d.count.total} done`,
          state: d.access === "private" ? "private" : "public",
          stateLabel: ACCESS_WORD[d.access],
        })),
      })
    : B.State({ title: note ? "No notes yet" : "No todo lists yet", message: note ? "New note starts one." : "New list starts one." });
  $("#view").replaceChildren(
    pageHead(note ? "Notes" : "Todos", mono(note ? plural(docs.length, "note") : plural(docs.length, "list")),
      [B.Button({ label: note ? "New note" : "New list", variant: "primary", onClick: create })]),
    rows,
  );
}

/* ---------- one item ---------- */
async function renderItem(id) {
  const view = $("#view");
  let item;
  try {
    item = await api(`items/${id}`);
  } catch {
    document.title = "Not shared · Shared";
    view.replaceChildren(focusPage("Not shared",
      state.me.user ? "This link does not exist, or its owner has not shared it." : "This link does not exist, its owner has not shared it, or you need to sign in.",
      state.me.user ? B.Button({ label: "Go to files", variant: "primary", href: "/" }) : B.Button({ label: "Sign in", variant: "primary", href: signInHref() })));
    return;
  }
  const owner = item.role === "owner";
  const editable = owner || item.role === "edit";
  const saved = h("span");

  const setTitle = (t) => {
    item.title = t;
    document.title = `${t} · Shared`;
    state.labels = { [`/s/${id}`]: t };
    renderHeader({ view: "item" });
  };
  setTitle(item.title);

  // Page head: what it is, then its actions, primary last.
  const meta = item.type === "file"
    ? [mono(`${ext(item.file.name)} · ${fmtSize(item.file.size)}`), ` · added ${ago(item.createdAt)}`]
    : [mono(item.type === "note" ? "note" : "todo list"), " · ", saved];
  const actions = [];
  if (owner) {
    actions.push(B.Button({ label: "Delete", variant: "danger", onClick: () => remove(item) }));
    actions.push(B.Button({ label: "Rename", variant: "secondary", onClick: () => rename(item, setTitle, head) }));
  }
  if (item.type === "file" && (owner || item.role === "download")) {
    actions.push(B.Button({ label: "Download", variant: "primary", href: `/raw/${id}/${encodeURIComponent(item.file.name)}?dl` }));
  }
  const head = pageHead(item.title, meta, actions);

  const main = h("div");
  const side = h("aside", { class: "side" }, owner ? shareBox(item) : visitorBox(item), facts(item));
  view.replaceChildren(head, h("div", { class: "bw-split" }, main, side));

  if (item.type === "file") renderFile(main, item);
  else if (item.type === "note") renderNote(main, item, editable, saved);
  else renderTodo(main, item, editable, saved);
}

function facts(item) {
  const rows = [];
  if (item.type === "file") {
    rows.push(["File", item.file.name], ["Size", fmtSize(item.file.size)], ["Type", item.file.mime]);
  }
  rows.push(["Added", fmtDate(item.createdAt)]);
  if (item.type !== "file") rows.push(["Changed", fmtDate(item.updatedAt)]);
  return h("section", null, h("h2", null, "Details"), h("dl", { class: "bw-facts" }, rows.flatMap(([k, v]) => [h("dt", null, k), h("dd", null, v)])));
}

function visitorBox(item) {
  const words = { view: "You can view this.", download: "You can view and download this.", edit: "You can view and edit this. Changes save for everyone with the link." };
  return h("section", null, h("h2", null, "Access"), accessStatus(item.access), h("p", { class: "hint" }, words[item.access]));
}

function shareBox(item) {
  const link = `${location.origin}/s/${item.id}`;
  const status = h("div", null, accessStatus(item.access));
  const hint = h("p", { class: "hint" });
  const paintHint = () => {
    hint.textContent = item.access === "private" ? "Only you can open the link. Choose who else can, then copy it." : "Anyone you send the link to can open it, without signing in.";
  };
  paintHint();
  const field = B.Field({
    label: "Who can open this",
    type: "select",
    value: item.access,
    options: ACCESS[item.type].map(([value, label]) => ({ value, label })),
  });
  field.control.value = item.access;
  field.control.addEventListener("change", async () => {
    const access = field.control.value;
    try {
      const upd = await api(`items/${item.id}`, { method: "PATCH", body: { access } });
      item.access = upd.access;
      item.updatedAt = upd.updatedAt;
      status.replaceChildren(accessStatus(item.access));
      paintHint();
      toast(access === "private" ? "Now private" : "Sharing changed. Copy the link to send it.");
    } catch (err) {
      field.control.value = item.access;
      toast(`Not changed. ${err.message}`, true);
    }
  });
  const copy = B.Button({
    label: "Copy link",
    variant: "secondary",
    onClick: async () => {
      try {
        await navigator.clipboard.writeText(link);
        toast(item.access === "private" ? "Link copied. It is still private." : "Link copied");
      } catch {
        window.prompt("Copy this link", link);
      }
    },
  });
  return h("section", { class: "share" }, h("h2", null, "Sharing"), field, status, h("p", null, copy), hint);
}

function rename(item, setTitle, head) {
  const field = B.Field({ label: "Name", type: "text", value: item.title });
  const dlg = B.Dialog(
    {
      title: "Rename",
      actions: [{ label: "Cancel", value: "cancel" }, { label: "Save", value: "save", variant: "primary" }],
      onClose: async (v) => {
        dlg.remove();
        const title = field.control.value.trim();
        if (v !== "save" || !title || title === item.title) return;
        try {
          const upd = await api(`items/${item.id}`, { method: "PATCH", body: { title } });
          item.updatedAt = upd.updatedAt;
          setTitle(upd.title);
          $("h1", head).textContent = upd.title;
          toast("Renamed");
        } catch (err) { toast(`Not renamed. ${err.message}`, true); }
      },
    },
    field,
  );
  field.control.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); dlg.close("save"); } });
  dlg.showModal();
  field.control.select();
}

async function remove(item) {
  const noun = item.type === "file" ? "file" : item.type === "note" ? "note" : "list";
  const ok = await B.confirm({
    title: `Delete ${item.title}?`,
    message: item.access === "private" ? "This cannot be undone." : "This cannot be undone. The shared link will stop working.",
    confirm: `Delete ${noun}`,
  });
  if (!ok) return;
  try {
    await api(`items/${item.id}`, { method: "DELETE" });
    toast(`${item.title} deleted`);
    go(item.type === "file" ? "/" : item.type === "note" ? "/notes" : "/todos");
  } catch (err) { toast(`Not deleted. ${err.message}`, true); }
}

/* ---------- file viewer ---------- */
function renderFile(main, item) {
  const f = item.file;
  const src = `/raw/${item.id}`;
  let inner;
  if (isImage(f)) {
    inner = h("img", { src, alt: f.name });
    inner.addEventListener("click", () => inner.classList.toggle("zoom"));
  } else if (/^video\//.test(f.mime)) {
    inner = h("video", { src, controls: true, playsinline: true, preload: "metadata" });
  } else if (/^audio\//.test(f.mime)) {
    inner = h("audio", { src, controls: true, preload: "metadata" });
  } else if (f.mime === "application/pdf") {
    inner = h("iframe", { src, title: f.name });
  } else if (f.mime.startsWith("text/") || f.textLike) {
    inner = h("pre", null, "Loading");
    if (f.size > 5 * 1024 * 1024) inner.textContent = "This file is too large to show here.";
    else fetch(src).then((r) => r.text()).then((t) => { inner.textContent = t || "This file is empty."; }, () => { inner.textContent = "Could not load this file."; });
  } else {
    inner = h("p", { class: "none" }, `There is no preview for ${ext(f.name)} files.`);
  }
  main.append(h("div", { class: "viewer" }, inner));
}

// Checks for changes made elsewhere while the page is open and idle.
function poll(item, busy, apply) {
  const timer = setInterval(async () => {
    if (document.hidden || busy()) return;
    try {
      const fresh = await api(`items/${item.id}`);
      if (fresh.updatedAt !== item.updatedAt && !busy()) apply(fresh);
    } catch {}
  }, 4000);
  return () => clearInterval(timer);
}

// Save feedback: done or failed is a shared Notice; in-between states are a quiet word.
function setSaved(el, text, error = false) {
  const done = text === "saved" || text === "updated";
  el.replaceChildren(error || done ? B.Notice({ role: error ? "err" : "ok", message: text }) : h("span", { class: "bw-comment" }, text));
}

/* ---------- note ---------- */
function renderNote(main, item, editable, saved) {
  const ta = h("textarea", { class: "note", "aria-label": "Note", readOnly: !editable, placeholder: editable ? "Start typing. It saves as you go." : "", spellcheck: "true" });
  ta.value = item.content;
  main.append(ta);
  if (!editable) { setSaved(saved, "view only"); }
  else setSaved(saved, "saved");

  let dirty = false, saving = false;
  const save = debounce(async () => {
    if (!dirty || saving) return;
    saving = true; dirty = false;
    setSaved(saved, "saving");
    const content = ta.value;
    try {
      let upd;
      try {
        upd = await api(`items/${item.id}`, { method: "PATCH", body: { content, baseVersion: item.updatedAt } });
      } catch (err) {
        if (err.status !== 409) throw err;
        // Saved elsewhere meanwhile. You are typing here, so your text wins.
        item.updatedAt = err.data.item.updatedAt;
        upd = await api(`items/${item.id}`, { method: "PATCH", body: { content, baseVersion: item.updatedAt } });
        toast("This note also changed somewhere else. Your version is kept.");
      }
      item.updatedAt = upd.updatedAt;
      item.content = content;
      setSaved(saved, "saved");
    } catch {
      dirty = true;
      setSaved(saved, "not saved, retrying", true);
      setTimeout(save, 3000);
    } finally {
      saving = false;
      if (dirty) save();
    }
  }, 600);
  ta.addEventListener("input", () => { dirty = true; setSaved(saved, "editing"); save(); });
  ta.addEventListener("blur", () => save.flush());
  const beforeUnload = (e) => { if (dirty || saving) { save.flush(); e.preventDefault(); } };
  window.addEventListener("beforeunload", beforeUnload);
  const stop = poll(item, () => dirty || saving || document.activeElement === ta, (fresh) => {
    item.updatedAt = fresh.updatedAt; item.content = fresh.content; ta.value = fresh.content;
    setSaved(saved, "updated");
  });
  if (editable && !item.content) ta.focus();
  cleanup = () => { if (dirty) save.flush(); stop(); window.removeEventListener("beforeunload", beforeUnload); };
}

/* ---------- todo list ---------- */
function renderTodo(main, item, editable, saved) {
  let todos = item.todos;
  let pending = Promise.resolve();
  let busy = 0;
  const queued = []; // changes shown here but not yet confirmed by the server
  setSaved(saved, editable ? "saved" : "view only");

  // Each change is a function of the list, so it can be replayed on a fresher
  // copy when someone else changed the list at the same time.
  function change(op) {
    todos = op(structuredClone(todos));
    queued.push(op);
    draw();
    busy++;
    setSaved(saved, "saving");
    pending = pending.then(async () => {
      try {
        let upd, sent = queued.length;
        try {
          upd = await api(`items/${item.id}`, { method: "PATCH", body: { todos, baseVersion: item.updatedAt } });
        } catch (err) {
          if (err.status !== 409) throw err;
          todos = queued.reduce((list, o) => o(list), err.data.item.todos);
          item.updatedAt = err.data.item.updatedAt;
          sent = queued.length;
          draw();
          upd = await api(`items/${item.id}`, { method: "PATCH", body: { todos, baseVersion: item.updatedAt } });
        }
        item.updatedAt = upd.updatedAt;
        queued.splice(0, sent);
        setSaved(saved, "saved");
      } catch (err) {
        setSaved(saved, "not saved", true);
        toast(`Not saved. ${err.message}`, true);
      } finally {
        busy--;
        if (!busy) draw();
      }
    });
  }
  const newId = () => Math.random().toString(36).slice(2, 10);

  const add = B.Field({ label: "New todo", type: "text", placeholder: "Add a todo and press Enter" });
  add.classList.add("todo-new");
  const input = add.control;
  input.maxLength = 1000;
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !input.value.trim()) return;
    const t = { id: newId(), text: input.value.trim(), done: false };
    input.value = "";
    change((list) => [...list, t]);
  });
  const list = h("ul", { class: "todos" });
  const foot = h("div", { class: "todo-foot" });
  main.append(editable ? add : null, list, foot);

  function draw() {
    list.replaceChildren(...todos.map((t) => {
      const text = h("input", { class: "todo__text", "aria-label": "Todo", readOnly: !editable, value: t.text });
      text.addEventListener("keydown", (e) => {
        if (e.key === "Enter") text.blur();
        if (e.key === "Escape") { text.value = t.text; text.blur(); }
      });
      text.addEventListener("change", () => {
        const v = text.value.trim();
        if (!v) change((l) => l.filter((x) => x.id !== t.id));
        else if (v !== t.text) change((l) => l.map((x) => (x.id === t.id ? { ...x, text: v } : x)));
      });
      const box = h("input", { type: "checkbox", "aria-label": `Done: ${t.text}`, checked: t.done, disabled: !editable });
      box.addEventListener("change", () => { const done = box.checked; change((l) => l.map((x) => (x.id === t.id ? { ...x, done } : x))); });
      return h("li", { class: "todo", "data-done": t.done || null }, box, text,
        editable ? B.Button({ label: "Delete", variant: "quiet", size: "sm", ariaLabel: `Delete ${t.text}`, onClick: () => change((l) => l.filter((x) => x.id !== t.id)) }) : null);
    }));
    const left = todos.filter((t) => !t.done).length;
    const done = todos.length - left;
    foot.replaceChildren(
      todos.length ? h("span", { class: "hint" }, mono(`${left} left`)) : h("span", { class: "hint" }, "Nothing to do."),
      editable && done ? B.Button({ label: `Clear ${done} done`, variant: "quiet", size: "sm", onClick: () => change((l) => l.filter((x) => !x.done)) }) : null,
    );
  }
  draw();
  if (editable) input.focus();
  const stop = poll(item, () => busy > 0 || input.value || (document.activeElement?.classList.contains("todo__text")), (fresh) => {
    item.updatedAt = fresh.updatedAt; todos = fresh.todos; draw();
  });
  cleanup = stop;
}

/* ---------- start ---------- */
(async () => {
  try { state.me = await fetch("/api/me").then((r) => r.json()); } catch {}
  $("#foot-host").replaceChildren(mono(`${location.host} · ${state.me.version || "dev"}`));
  route();
})();
