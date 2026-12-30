// Disk copy of everything unPOINT keeps in the browser. The browser may clear its storage (it does when the disk
// is nearly full); this folder is outside the browser, so the app can bring everything back by itself.
// The dev server (and `vite preview`) answers under /__store/. Folder: ~/unPOINT-data, or $UNPOINT_DATA.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.env.UNPOINT_DATA || path.join(os.homedir(), 'unPOINT-data');
const STORES = new Set(['session', 'sounds', 'audio', 'peaks', 'corpus', 'refaudio', 'clatter', 'clatterfiles', 'capmeta', 'capsrc', 'soundmap', 'local']);
// what is deleted from these goes to the trash folder; the others can be made again and are erased
const TRASH = new Set(['session', 'sounds', 'audio', 'corpus', 'refaudio', 'clatter', 'clatterfiles']);

const nameOf = (k) => encodeURIComponent(k).replace(/\*/g, '%2A').replace(/^\./, '%2E');
const dirOf = (s) => path.join(ROOT, s);
/** the files of one key (the same key may have been written with another extension before) */
function filesOf(s, k) {
  const base = nameOf(k) + '.';
  try { return fs.readdirSync(dirOf(s)).filter((f) => f.startsWith(base) && !f.slice(base.length).includes('.') && !f.endsWith('.tmp')); } catch { return []; }
}
function remove(s, file) {
  const from = path.join(dirOf(s), file);
  if (!TRASH.has(s)) { fs.rmSync(from, { force: true }); return; }
  const td = path.join(ROOT, 'trash', s);
  fs.mkdirSync(td, { recursive: true });
  fs.renameSync(from, path.join(td, file));
}

function handle(req, res, next) {
  if (!req.url || !req.url.startsWith('/__store/')) return next();
  const send = (code, body, type = 'application/json') => { res.statusCode = code; res.setHeader('Content-Type', type); res.setHeader('Cache-Control', 'no-store'); res.end(body); };
  // only the app itself may ask: another web page cannot send this header without permission
  if (req.headers['x-unpoint'] !== '1') return send(403, '{"error":"forbidden"}');
  try {
    const u = new URL(req.url, 'http://x');
    const op = u.pathname.slice('/__store/'.length);
    if (op === 'ping') return send(200, JSON.stringify({ ok: true, root: ROOT }));
    const s = u.searchParams.get('s') || '';
    if (!STORES.has(s)) return send(400, '{"error":"unknown store"}');
    const k = u.searchParams.get('k') ?? '';
    if (op === 'list') {
      let out = [];
      try {
        out = fs.readdirSync(dirOf(s)).filter((f) => !f.endsWith('.tmp') && f.includes('.')).map((f) => {
          const at = f.lastIndexOf('.');
          return { k: decodeURIComponent(f.slice(0, at)), ext: f.slice(at + 1) };
        });
      } catch { /* nothing kept yet */ }
      return send(200, JSON.stringify(out));
    }
    if (!k || nameOf(k).length > 230) return send(400, '{"error":"bad key"}');
    if (op === 'get') {
      const f = filesOf(s, k)[0];
      if (!f) return send(404, '{"error":"not found"}');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Ext', f.slice(f.lastIndexOf('.') + 1));
      return fs.createReadStream(path.join(dirOf(s), f)).on('error', () => res.destroy()).pipe(res);
    }
    if (op === 'put') {
      const ext = (u.searchParams.get('ext') || 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin';
      fs.mkdirSync(dirOf(s), { recursive: true });
      const file = `${nameOf(k)}.${ext}`;
      const tmp = path.join(dirOf(s), `${file}.${Date.now()}.tmp`);
      const w = fs.createWriteStream(tmp);
      const fail = (e) => { try { fs.rmSync(tmp, { force: true }); } catch { /* */ } if (!res.writableEnded) send(500, JSON.stringify({ error: String(e && e.code === 'ENOSPC' ? 'the disk is full' : e) })); };
      w.on('error', fail);
      req.on('error', fail);
      req.on('aborted', () => { w.destroy(); try { fs.rmSync(tmp, { force: true }); } catch { /* */ } });
      w.on('finish', () => {
        try {
          // the whole file is there: only now does it take the place of the old one
          for (const old of filesOf(s, k)) if (old !== file) fs.rmSync(path.join(dirOf(s), old), { force: true });
          fs.renameSync(tmp, path.join(dirOf(s), file));
          send(200, '{"ok":true}');
        } catch (e) { fail(e); }
      });
      return req.pipe(w);
    }
    if (op === 'del') {
      for (const f of filesOf(s, k)) remove(s, f);
      return send(200, '{"ok":true}');
    }
    return send(404, '{"error":"unknown"}');
  } catch (e) { return send(500, JSON.stringify({ error: String(e) })); }
}

export function diskStore() {
  return {
    name: 'unpoint-disk-store',
    configureServer(server) { server.middlewares.use(handle); },
    configurePreviewServer(server) { server.middlewares.use(handle); },
  };
}
