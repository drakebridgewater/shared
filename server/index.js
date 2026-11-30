// Shared: files, notes and todo lists you can share by link.
// No dependencies: Node's standard library only. Data lives in DATA_DIR as
// items.json plus one blob per uploaded file.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const FILES = path.join(DATA, 'files');
const MAX_UPLOAD = Number(process.env.MAX_UPLOAD_MB || 2048) * 1024 * 1024;
// Only /auth/login sits behind Authelia, which overwrites Remote-User there.
// Every other route ignores the header, so a spoofed one does nothing.
const TRUST_USER_HEADER = process.env.TRUST_USER_HEADER !== 'false';
const DEV_USER = process.env.DEV_USER || ''; // local testing only
const AUTH_URL = process.env.AUTH_URL || '';
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);
const SECURE_COOKIE = process.env.SECURE_COOKIE !== 'false';
const APP_VERSION = process.env.APP_VERSION || 'dev';

fs.mkdirSync(FILES, { recursive: true });

// ---------- storage ----------
const SECRET = (() => {
  const p = path.join(DATA, 'secret');
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  try { return fs.readFileSync(p, 'utf8').trim(); } catch {}
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(p, s, { mode: 0o600 });
  return s;
})();

const ITEMS_FILE = path.join(DATA, 'items.json');
let items = {};
try { items = JSON.parse(fs.readFileSync(ITEMS_FILE, 'utf8')); } catch {}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 200);
}
function flush() {
  clearTimeout(saveTimer);
  const tmp = ITEMS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(items));
  fs.renameSync(tmp, ITEMS_FILE);
}
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { flush(); process.exit(0); });

const newId = () => crypto.randomBytes(9).toString('base64url'); // 12 chars, unguessable

// ---------- sessions ----------
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
function makeSession(user, name, email) {
  const v = Buffer.from(JSON.stringify({ u: user, n: name, m: email, e: Date.now() + SESSION_DAYS * 864e5 })).toString('base64url');
  return `${v}.${sign(v)}`;
}
function readSession(req) {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [v, s] = m[1].split('.');
  if (!v || !s) return null;
  const a = Buffer.from(sign(v)), b = Buffer.from(s);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const { u, n, m, e } = JSON.parse(Buffer.from(v, 'base64url').toString());
    return e > Date.now() ? { user: u, name: n || u, email: m || '' } : null;
  } catch { return null; }
}
const cookie = (val, maxAge) =>
  `sid=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE_COOKIE ? '; Secure' : ''}`;

// ---------- access ----------
// access: private < view < download < edit. Files use view/download, notes and todos view/edit.
const LEVEL = { private: 0, view: 1, download: 2, edit: 3 };
const ACCESS = { file: ['private', 'view', 'download'], note: ['private', 'view', 'edit'], todo: ['private', 'view', 'edit'] };
function can(item, user, need) {
  if (!item) return false;
  if (user && item.owner === user) return true;
  return LEVEL[item.access] >= LEVEL[need];
}
function role(item, user) {
  if (user && item.owner === user) return 'owner';
  return item.access;
}
function publicView(item, user) {
  const out = { ...item, role: role(item, user) };
  if (out.role !== 'owner') delete out.owner;
  return out;
}
function summary(item) {
  const { content, todos, ...rest } = item;
  if (item.type === 'note') rest.preview = (content || '').slice(0, 140);
  if (item.type === 'todo') rest.count = { done: todos.filter((t) => t.done).length, total: todos.length };
  return rest;
}

// ---------- http helpers ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.heic': 'image/heic', '.bmp': 'image/bmp', '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.txt': 'text/plain', '.woff2': 'font/woff2', '.woff': 'font/woff', '.webmanifest': 'application/manifest+json', '.md': 'text/markdown', '.csv': 'text/csv', '.zip': 'application/zip',
};
const mimeOf = (name) => MIME[path.extname(name).toLowerCase()] || 'application/octet-stream';
// Types the browser may render inline from the raw endpoint. Everything else
// (html, svg, scripts...) is sent as plain text or as an attachment.
const INLINE = /^(image\/(png|jpeg|gif|webp|avif|bmp)|application\/pdf|video\/(mp4|webm|quicktime)|audio\/.+)$/;

function send(res, status, body, headers = {}) {
  const isObj = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isObj ? 'application/json' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isObj ? JSON.stringify(body) : body);
}
async function readJson(req, limit = 5 * 1024 * 1024) {
  let size = 0; const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Too large'), { status: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); }
  catch { throw Object.assign(new Error('Bad JSON'), { status: 400 }); }
}
function serveStatic(res, file, headers = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': mimeOf(file), 'Content-Length': st.size, 'Cache-Control': 'no-cache', ...headers });
    fs.createReadStream(file).pipe(res);
  });
}
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'SAMEORIGIN',
};
const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/');

// ---------- file download ----------
function serveBlob(req, res, item, download) {
  const file = path.join(FILES, item.id);
  fs.stat(file, (err, st) => {
    if (err) return send(res, 404, 'File missing');
    let type = item.file.mime;
    const inline = !download && INLINE.test(type);
    if (!download && !inline && (type.startsWith('text/') || item.file.textLike)) type = 'text/plain; charset=utf-8';
    else if (!download && !inline) type = 'application/octet-stream';
    const disp = `${download || !inline ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(item.file.name)}`;
    const headers = {
      'Content-Type': type,
      'Content-Disposition': type.startsWith('text/plain') && !download ? 'inline' : disp,
      'Content-Security-Policy': 'sandbox; default-src none; img-src data:; media-src data:; style-src unsafe-inline',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && st.size > 0) {
      let start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
      let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
      start = Math.max(0, start); end = Math.min(end, st.size - 1);
      if (start > end) return send(res, 416, 'Bad range', { 'Content-Range': `bytes */${st.size}` });
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

const TEXT_EXT = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.log', '.json', '.yml', '.yaml', '.toml', '.ini',
  '.conf', '.cfg', '.env', '.xml', '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rb',
  '.go', '.rs', '.java', '.kt', '.swift', '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.sh', '.zsh', '.bash', '.sql',
  '.svg', '.gitignore', '.dockerfile', '.lua', '.r', '.pl', '.vue', '.svelte']);

async function handleUpload(req, res, user) {
  let name = 'file';
  try { name = decodeURIComponent(req.headers['x-filename'] || 'file'); } catch {}
  name = path.basename(name).replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'file';
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_UPLOAD) return send(res, 413, { error: `Files up to ${MAX_UPLOAD / 1048576} MB` });
  const id = newId();
  const tmp = path.join(FILES, `${id}.part`);
  let size = 0;
  try {
    await pipeline(req, async function* (src) {
      for await (const c of src) {
        size += c.length;
        if (size > MAX_UPLOAD) throw Object.assign(new Error('Too large'), { status: 413 });
        yield c;
      }
    }, fs.createWriteStream(tmp));
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    return send(res, e.status || 400, { error: e.status === 413 ? 'File too large' : 'Upload failed' });
  }
  await fsp.rename(tmp, path.join(FILES, id));
  const ext = path.extname(name).toLowerCase();
  const now = new Date().toISOString();
  items[id] = {
    id, type: 'file', owner: user, title: name, access: 'private', createdAt: now, updatedAt: now,
    file: { name, size, mime: mimeOf(name), textLike: TEXT_EXT.has(ext) || /^(readme|license|makefile|dockerfile)$/i.test(name) },
  };
  save();
  send(res, 201, publicView(items[id], user));
}

// ---------- routes ----------
async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const session = readSession(req);
  const user = session ? session.user : null;
  const m = (re) => re.exec(p);
  let r;

  if (p === '/healthz') return send(res, 200, 'ok');

  // Sign-in: Traefik puts Authelia in front of this one path.
  if (p === '/auth/login') {
    const fromAuthelia = TRUST_USER_HEADER && req.headers['remote-user'];
    const who = fromAuthelia || DEV_USER;
    if (!who) return send(res, 401, 'Sign-in is not configured: no Remote-User header from Authelia.');
    const name = (fromAuthelia && req.headers['remote-name']) || who;
    const email = (fromAuthelia && req.headers['remote-email']) || '';
    const sid = makeSession(String(who).toLowerCase(), String(name).slice(0, 100), String(email).slice(0, 200));
    return send(res, 302, '', { Location: safeNext(url.searchParams.get('next')), 'Set-Cookie': cookie(sid, SESSION_DAYS * 86400) });
  }
  if (p === '/auth/logout') {
    const home = `https://${req.headers.host}/`;
    const to = AUTH_URL ? `${AUTH_URL.replace(/\/$/, '')}/logout?rd=${encodeURIComponent(home)}` : '/';
    return send(res, 302, '', { Location: to, 'Set-Cookie': cookie('', 0) });
  }

  if (p === '/api/me') return send(res, 200, { user, name: session?.name || null, email: session?.email || null, version: APP_VERSION, maxUploadMb: MAX_UPLOAD / 1048576 });

  // Writes need a same-origin request (cookies are SameSite=Lax, this is belt and braces).
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: 'Cross-origin request' });
  }

  if (p === '/api/items' && req.method === 'GET') {
    if (!user) return send(res, 401, { error: 'Sign in' });
    const mine = Object.values(items).filter((i) => i.owner === user).map(summary)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return send(res, 200, mine);
  }
  if (p === '/api/items' && req.method === 'POST') {
    if (!user) return send(res, 401, { error: 'Sign in' });
    const body = await readJson(req);
    if (!['note', 'todo'].includes(body.type)) return send(res, 400, { error: 'type must be note or todo' });
    const id = newId(); const now = new Date().toISOString();
    items[id] = {
      id, type: body.type, owner: user, access: 'private', createdAt: now, updatedAt: now,
      title: String(body.title || (body.type === 'note' ? 'Untitled note' : 'Todo list')).slice(0, 200),
      ...(body.type === 'note' ? { content: '' } : { todos: [] }),
    };
    save();
    return send(res, 201, publicView(items[id], user));
  }
  if (p === '/api/upload' && req.method === 'POST') {
    if (!user) return send(res, 401, { error: 'Sign in' });
    return handleUpload(req, res, user);
  }

  if ((r = m(/^\/api\/items\/([\w-]+)$/))) {
    const item = items[r[1]];
    if (!can(item, user, 'view')) return send(res, 404, { error: 'Not found or not shared' });
    if (req.method === 'GET') return send(res, 200, publicView(item, user));
    if (req.method === 'DELETE') {
      if (role(item, user) !== 'owner') return send(res, 403, { error: 'Only the owner can delete' });
      delete items[item.id]; save();
      if (item.type === 'file') await fsp.rm(path.join(FILES, item.id), { force: true });
      return send(res, 200, { ok: true });
    }
    if (req.method === 'PATCH') {
      const body = await readJson(req);
      const owner = role(item, user) === 'owner';
      const editor = owner || (item.type !== 'file' && item.access === 'edit');
      if (!editor) return send(res, 403, { error: 'Read only' });
      // Optimistic concurrency for content edits: reject stale writes.
      if (body.baseVersion !== undefined && body.baseVersion !== item.updatedAt &&
          ('content' in body || 'todos' in body)) {
        return send(res, 409, { error: 'Changed elsewhere', item: publicView(item, user) });
      }
      if (owner && typeof body.title === 'string') item.title = body.title.slice(0, 200) || item.title;
      if (owner && typeof body.access === 'string' && ACCESS[item.type].includes(body.access)) item.access = body.access;
      if (item.type === 'note' && typeof body.content === 'string') item.content = body.content.slice(0, 2_000_000);
      if (item.type === 'todo' && Array.isArray(body.todos)) {
        item.todos = body.todos.slice(0, 2000).map((t) => ({
          id: String(t.id || newId()).slice(0, 24), text: String(t.text || '').slice(0, 1000), done: !!t.done,
        }));
      }
      item.updatedAt = new Date().toISOString();
      save();
      return send(res, 200, publicView(item, user));
    }
    return send(res, 405, { error: 'Method not allowed' });
  }

  if ((r = m(/^\/raw\/([\w-]+)(?:\/[^/]*)?$/)) && (req.method === 'GET' || req.method === 'HEAD')) {
    const item = items[r[1]];
    const download = url.searchParams.has('dl');
    if (!item || item.type !== 'file' || !can(item, user, download ? 'download' : 'view')) return send(res, 404, 'Not found or not shared');
    return serveBlob(req, res, item, download);
  }

  // The prompt links each path segment, so /s needs somewhere to go.
  if (p === '/s' || p === '/s/') return send(res, 302, '', { Location: '/' });
  // Pages: one HTML shell; the client routes / and /s/:id.
  if (req.method === 'GET' && (p === '/' || p === '/notes' || p === '/todos' || /^\/s\/[\w-]+$/.test(p))) {
    return serveStatic(res, path.join(PUBLIC, 'index.html'), SECURITY_HEADERS);
  }
  if (req.method === 'GET') {
    const file = path.join(PUBLIC, path.normalize(p));
    if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'Not found');
    return serveStatic(res, file, SECURITY_HEADERS);
  }
  send(res, 404, 'Not found');
}

http.createServer((req, res) => {
  route(req, res).catch((e) => {
    if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'Server error' });
    if (!e.status) console.error(e);
  });
}).listen(PORT, HOST, () => console.log(`shared listening on http://${HOST}:${PORT} (data: ${DATA})`));
