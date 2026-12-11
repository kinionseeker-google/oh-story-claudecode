// 写作现场 · 本机书稿读取。只做四件事：找书、列章节、读一章、替换一段。
// stdout 只写协议消息；所有路径都必须落在调用方给的 root 里面。
const readline = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');

const SKIP = new Set(['node_modules', 'opendesign-projects', 'story-studio', '拆文库', '%SystemDrive%']);
const TEXT_EXT = new Set(['.md', '.txt']);
const READ_EXT = new Set(['.md', '.txt', '.json']);
const MAX_READ = 2 * 1024 * 1024;

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function inside(root, target) {
  const base = path.resolve(root);
  const full = path.resolve(target);
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  return fold(full) === fold(base) || fold(full).startsWith(fold(base) + path.sep);
}

function checkRoot(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw fail('BAD_ROOT', '缺少书稿所在的文件夹');
  let stat;
  try { stat = fs.statSync(root); } catch { throw fail('NO_ROOT', '找不到这个文件夹：' + root); }
  if (!stat.isDirectory()) throw fail('NO_ROOT', '这不是文件夹：' + root);
  return path.resolve(root);
}

function checkFile(root, file, exts) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw fail('BAD_PATH', '缺少文件位置');
  if (!inside(root, file)) throw fail('OUTSIDE', '文件不在这本书的文件夹里');
  if (!(exts || TEXT_EXT).has(path.extname(file).toLowerCase())) throw fail('BAD_TYPE', exts ? '只能读 .md、.txt、.json' : '只读写 .md 和 .txt');
  return path.resolve(file);
}

const countChars = (text) => text.replace(/\s+/g, '').length;

function readText(file) {
  const stat = fs.statSync(file);
  if (stat.size > MAX_READ) throw fail('TOO_BIG', '文件太大，超过 2MB');
  let text = fs.readFileSync(file, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return { text, mtime: Math.round(stat.mtimeMs) };
}

function listDir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

const chapterNo = (name) => {
  const m = name.match(/第\s*([0-9]+)\s*[章节回]/) || name.match(/^(\d+)/);
  return m ? Number(m[1]) : null;
};

function chaptersOf(bookDir) {
  const out = [];
  const body = path.join(bookDir, '正文');
  for (const entry of listDir(body)) {
    if (!entry.isFile() || !TEXT_EXT.has(path.extname(entry.name).toLowerCase())) continue;
    const full = path.join(body, entry.name);
    try {
      const { text, mtime } = readText(full);
      out.push({ path: full, name: entry.name.replace(/\.(md|txt)$/i, ''), no: chapterNo(entry.name), chars: countChars(text), mtime });
    } catch { /* 读不了的文件跳过 */ }
  }
  for (const single of ['正文.md', '正文.txt']) {
    const full = path.join(bookDir, single);
    try {
      const { text, mtime } = readText(full);
      out.push({ path: full, name: '正文', no: null, chars: countChars(text), mtime, single: true });
    } catch { /* 没有就算了 */ }
  }
  out.sort((a, b) => {
    if (a.no !== null && b.no !== null && a.no !== b.no) return a.no - b.no;
    if (a.no !== null && b.no === null) return 1;
    if (a.no === null && b.no !== null) return -1;
    return a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true });
  });
  return out;
}

function looksLikeBook(dir) {
  const entries = listDir(dir);
  let score = 0;
  for (const entry of entries) {
    if (entry.isDirectory() && ['正文', '大纲', '设定', '追踪'].includes(entry.name)) score += 2;
    if (entry.isFile() && /^(正文|大纲|设定|小节大纲)\.(md|txt)$/.test(entry.name)) score += 2;
    if (entry.isFile() && /(大纲|卷纲|细纲|设定|根基)/.test(entry.name) && /\.(md|txt)$/i.test(entry.name)) score += 1;
  }
  return score > 0;
}

function findBooks(workdir) {
  const books = [];
  const consider = (dir) => {
    if (!looksLikeBook(dir)) return;
    const chapters = chaptersOf(dir);
    let mtime = 0;
    for (const ch of chapters) mtime = Math.max(mtime, ch.mtime);
    if (!mtime) { try { mtime = Math.round(fs.statSync(dir).mtimeMs); } catch { /* ignore */ } }
    books.push({ dir, name: path.basename(dir), chapters: chapters.length, chars: chapters.reduce((a, c) => a + c.chars, 0), mtime });
  };
  consider(workdir);
  for (const entry of listDir(workdir)) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
    if (['正文', '大纲', '设定', '追踪', '对标', '归档'].includes(entry.name)) continue;   // 这些是一本书里面的文件夹，不是另一本书
    consider(path.join(workdir, entry.name));
  }
  books.sort((a, b) => (b.chapters > 0) - (a.chapters > 0) || b.mtime - a.mtime);
  return books;
}

// ── 文档页：列出稿子、整篇保存、留旧版 ──
const HIST = '.写作现场旧版';
const KEEP = 20;
const DOC_SKIP = new Set(['node_modules', 'opendesign-projects', 'story-studio', '%SystemDrive%']);

function listDocs(root) {
  const out = [];
  const dirs = [];
  let full = false;
  const walk = (dir, depth) => {
    if (full || depth > 6) return;
    if (dir !== root && dirs.length < 2000) dirs.push(path.relative(root, dir).split(path.sep).join('/'));
    for (const entry of listDir(dir)) {
      if (out.length >= 4000) { full = true; return; }
      if (entry.name.startsWith('.')) continue;
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!DOC_SKIP.has(entry.name)) walk(p, depth + 1); continue; }
      if (!entry.isFile() || !TEXT_EXT.has(path.extname(entry.name).toLowerCase())) continue;
      let stat;
      try { stat = fs.statSync(p); } catch { continue; }
      out.push({ path: p, rel: path.relative(root, p).split(path.sep).join('/'), size: stat.size, mtime: Math.round(stat.mtimeMs) });
    }
  };
  walk(root, 0);
  return { files: out, dirs, full };
}
function histDir(root, file) {
  const rel = path.relative(root, file).split(path.sep).join('／').replace(/[<>:"|?*]/g, '_');
  return path.join(root, HIST, rel);
}
// 书稿文件夹换过层级时，旧版还留在文件旁边那个留底文件夹里：两处都认
function histDirs(root, file) {
  const dirs = [histDir(root, file)];
  const near = path.join(path.dirname(file), HIST, path.basename(file));
  if (near !== dirs[0]) dirs.push(near);
  return dirs;
}
function versionsOf(root, file) {
  const out = [];
  for (const dir of histDirs(root, file)) {
    for (const e of listDir(dir)) {
      if (!e.isFile() || !/^\d{13}\.bak$/.test(e.name) || out.some((v) => v.id === e.name.slice(0, 13))) continue;
      let size = 0; try { size = fs.statSync(path.join(dir, e.name)).size; } catch { /* ignore */ }
      out.push({ id: e.name.slice(0, 13), at: Number(e.name.slice(0, 13)), size });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}
function keepOld(root, file) {
  let old;
  try { old = fs.readFileSync(file); } catch { return; }
  const dir = histDir(root, file);
  fs.mkdirSync(dir, { recursive: true });
  let stamp = Date.now();
  while (fs.existsSync(path.join(dir, stamp + '.bak'))) stamp += 1;
  fs.writeFileSync(path.join(dir, stamp + '.bak'), old);
  versionsOf(root, file).slice(KEEP).forEach((v) => { for (const d of histDirs(root, file)) { try { fs.unlinkSync(path.join(d, v.id + '.bak')); } catch { /* ignore */ } } });
}
function writeWhole(file, data) {
  const tmp = file + '.studio-tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
  return Math.round(fs.statSync(file).mtimeMs);
}

const METHODS = {
  files(params) {
    const root = checkRoot(params.root);
    return listDocs(root);
  },
  // 新建一篇空稿子：放进作者选的那个文件夹，重名就不动。
  create(params) {
    const root = checkRoot(params.root);
    const rel = String(params.dir || '').split('\\').join('/').replace(/^\/+|\/+$/g, '');
    const dir = rel ? path.join(root, ...rel.split('/')) : root;
    if (!inside(root, dir)) throw fail('OUTSIDE', '这个文件夹不在书稿文件夹里');
    let dstat;
    try { dstat = fs.statSync(dir); } catch { throw fail('NO_DIR', '找不到这个文件夹：' + (rel || root)); }
    if (!dstat.isDirectory()) throw fail('NO_DIR', '这不是文件夹：' + rel);
    let name = String(params.name || '').trim();
    if (!name) throw fail('BAD_NAME', '还没填名字');
    if (/[\\/<>:"|?*\u0000-\u001f]/.test(name) || name.startsWith('.') || /[. ]$/.test(name)) throw fail('BAD_NAME', '名字里不能有 \\ / : * ? " < > | 这些符号，也不能以点开头或结尾');
    if (name.length > 120) throw fail('BAD_NAME', '名字太长了');
    if (!TEXT_EXT.has(path.extname(name).toLowerCase())) name += '.md';
    const file = path.join(dir, name);
    if (!inside(root, file)) throw fail('OUTSIDE', '文件不在书稿文件夹里');
    const title = name.replace(/\.(md|txt)$/i, '');
    const text = /\.md$/i.test(name) ? '# ' + title + '\n\n' : '';
    try { fs.writeFileSync(file, text, { encoding: 'utf8', flag: 'wx' }); } catch (error) {
      if (error.code === 'EEXIST') return { ok: false, reason: 'exists', path: file };
      throw error;
    }
    return { ok: true, path: file, rel: path.relative(root, file).split(path.sep).join('/'), mtime: Math.round(fs.statSync(file).mtimeMs) };
  },
  versions(params) {
    const root = checkRoot(params.root);
    const file = checkFile(root, params.path);
    return { versions: versionsOf(root, file) };
  },
  // 整篇保存。盘上的文件在作者打开之后变过，就不写，交回去让作者定。
  save(params) {
    const root = checkRoot(params.root);
    const file = checkFile(root, params.path);
    let text = String(params.text ?? '');
    let raw = null;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (raw === null) return { ok: false, reason: 'missing' };
    const mtime = Math.round(fs.statSync(file).mtimeMs);
    if (!params.force && Number(params.mtime) !== mtime) return { ok: false, reason: 'changed', mtime };
    const bom = raw.charCodeAt(0) === 0xfeff;
    text = text.replace(/\r\n/g, '\n');
    if (raw.includes('\r\n')) text = text.replace(/\n/g, '\r\n');
    if (bom) text = '﻿' + text;
    if (text === raw) return { ok: true, same: true, mtime, versions: versionsOf(root, file) };
    keepOld(root, file);
    const next = writeWhole(file, text);
    return { ok: true, mtime: next, versions: versionsOf(root, file) };
  },
  // 撤回到某个旧版：先把眼下这一版也留一份，再换回去。
  restore(params) {
    const root = checkRoot(params.root);
    const file = checkFile(root, params.path);
    const id = String(params.version || '');
    if (!/^\d{13}$/.test(id)) throw fail('BAD_ARGS', '缺少要撤回到的那一版');
    let data = null;
    for (const d of histDirs(root, file)) { try { data = fs.readFileSync(path.join(d, id + '.bak')); break; } catch { /* 看下一处 */ } }
    if (data === null) return { ok: false, reason: 'gone' };
    keepOld(root, file);
    const mtime = writeWhole(file, data);
    let text = data.toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { ok: true, text, mtime, versions: versionsOf(root, file) };
  },
  books(params) {
    const root = checkRoot(params.root);
    return { books: findBooks(root) };
  },
  scan(params) {
    const root = checkRoot(params.root);
    const book = checkRoot(params.book);
    if (!inside(root, book)) throw fail('OUTSIDE', '这本书不在任务的文件夹里');
    return { book: { dir: book, name: path.basename(book) }, chapters: chaptersOf(book) };
  },
  read(params) {
    const root = checkRoot(params.root);
    const file = checkFile(root, params.path, READ_EXT);
    try { return readText(file); } catch (error) {
      if (error.code === 'ENOENT') return { missing: true };
      throw error;
    }
  },
  stat(params) {
    const root = checkRoot(params.root);
    const out = {};
    for (const item of Array.isArray(params.paths) ? params.paths.slice(0, 64) : []) {
      try { out[item] = Math.round(fs.statSync(checkFile(root, item)).mtimeMs); } catch { out[item] = 0; }
    }
    return { mtimes: out };
  },
  // 把文件里唯一的一处 before 换成 after。找不到或不止一处都不动文件。
  replace(params) {
    const root = checkRoot(params.root);
    const file = checkFile(root, params.path);
    const before = String(params.before || '');
    const after = String(params.after ?? '');
    if (!before) throw fail('BAD_ARGS', '缺少原文');
    const { text } = readText(file);
    const first = text.indexOf(before);
    if (first < 0) return { ok: false, reason: 'not_found' };
    if (text.indexOf(before, first + before.length) >= 0) return { ok: false, reason: 'ambiguous' };
    const next = text.slice(0, first) + after + text.slice(first + before.length);
    const tmp = file + '.studio-tmp';
    fs.writeFileSync(tmp, next, 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true, text: next, mtime: Math.round(fs.statSync(file).mtimeMs) };
  }
};

readline.createInterface({ input: process.stdin }).on('line', function (line) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const handler = METHODS[request.method];
  if (!handler) {
    reply({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  try {
    reply({ jsonrpc: '2.0', id: request.id, result: handler(request.params || {}) });
  } catch (error) {
    reply({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: String(error && error.message || error), data: { code: error && error.code || 'FAILED' } } });
  }
});
