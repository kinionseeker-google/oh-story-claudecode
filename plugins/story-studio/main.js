'use strict';
// 写作现场 · 后台逻辑。旁听助手的写作动作，整理成页面要看的状态；收发作者的介入；保存设定图。
const PLUGIN = 'story-studio';
const bus = new BroadcastChannel(PLUGIN);
const sessions = new Map();
const loreCache = new Map();
const debug = [];
const STAGES = ['读资料', '写正文', '自检修改', '登记追踪'];
const LIVE_STATES = /running|working|streaming|thinking|generating|busy|in_progress|executing|tool/i;
const now = () => Date.now();
const norm = (p) => String(p || '').replace(/\\/g, '/');
const base = (p) => norm(p).split('/').pop() || '';
const dirOf = (p) => norm(p).split('/').slice(0, -1).join('/');
const count = (t) => String(t || '').replace(/\s+/g, '').length;
const clip = (t, n) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const same = (a, b) => norm(a).toLowerCase() === norm(b).toLowerCase();
const paras = (t) => String(t || '').split(/\n+/).map((x) => x.trim()).filter(Boolean);

function hash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(16);
}
function safeId(id) {
  const s = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
  return /^[a-zA-Z0-9_]/.test(s) ? s : 's_' + s;
}
const seen = {};
function note(kind, data) {
  seen[kind] = (seen[kind] || 0) + 1;
  debug.push({ t: now(), kind, data });
  if (debug.length > 60) debug.shift();
}
function brief(value, depth) {
  if (typeof value === 'string') return value.length > 90 ? value.slice(0, 90) + '…(' + value.length + ')' : value;
  if (!value || typeof value !== 'object') return value;
  if ((depth || 0) > 3) return '…';
  if (Array.isArray(value)) return value.slice(0, 4).map((v) => brief(v, (depth || 0) + 1));
  const out = {};
  for (const key of Object.keys(value).slice(0, 14)) out[key] = brief(value[key], (depth || 0) + 1);
  return out;
}

// ── 宿主能力的薄封装 ──
async function nodeCall(method, params) {
  const res = await cindy.node.request({ method, params, timeoutMs: 20000 });
  if (!res || !res.ok) throw new Error((res && res.message) || '读书稿失败');
  return res.result;
}
async function hostTool(tool, args) {
  let res;
  try { res = await cindy.host.call('cindy_helper', tool, args); } catch (error) { return { ok: false, message: String(error && error.message || error) }; }
  const text = res && Array.isArray(res.content) ? (res.content.find((c) => c && c.type === 'text') || {}).text : '';
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res || res.isError || res.ok === false) return { ok: false, message: (data && (data.message || data.error)) || (res && res.message) || text || '宿主没有接受这次请求', data };
  return { ok: true, data, text };
}
async function loadData(path) {
  try {
    const res = await cindy.fs({ op: 'read', root: 'data', path });
    if (!res || !res.ok) return null;
    return JSON.parse(res.content);
  } catch { return null; }
}
async function saveData(path, value) {
  // 存不下不影响当前显示，只记一笔方便排查
  try {
    const res = await cindy.fs({ op: 'write', root: 'data', path, content: JSON.stringify(value) });
    if (res && res.ok === false) note('save-failed', { path, message: res.message || res.errorCode || '' });
  } catch (error) { note('save-failed', { path, message: String(error && error.message || error) }); }
}

// ── 任务状态 ──
function sess(id) {
  let s = sessions.get(id);
  if (!s) {
    s = { id, workdir: '', book: '', books: [], chapters: [], doc: null, feed: [], notes: [], seq: 0,
      stages: [0, 0, 0, 0], stageNow: -1, running: false, stop: false, goal: 0, lastAgentAt: 0, lastSeen: 0,
      loaded: null, pending: [], error: '', scanAt: 0, follow: true, kept: {}, last: '', busy: false, elsewhere: null, opening: null };
    sessions.set(id, s);
  }
  return s;
}
async function ready(s) {
  if (!s.loaded) {
    s.loaded = loadData('sessions/' + safeId(s.id) + '.json').then((saved) => {
      if (!saved) return;
      if (!s.workdir) s.workdir = bookRoot(saved.workdir || '');
      if (!s.book) s.book = saved.book || '';
      s.notes = saved.notes || [];
      s.feed = s.feed.concat(saved.feed || []).slice(0, 80);
      s.seq = Math.max(s.seq, saved.seq || 0);
      s.goal = s.goal || saved.goal || 0;
      s.stop = !!saved.stop;
      s.kept = saved.kept || {};
      // 旧版只记了最后看的那一章，接过来
      if (saved.doc && saved.doc.path && !s.kept[docKey(saved.doc.path)]) s.kept[docKey(saved.doc.path)] = { path: saved.doc.path, locked: saved.doc.locked || [], changes: saved.doc.changes || [], strokes: saved.doc.strokes || [], at: 0 };
      s.last = saved.last || (saved.doc && saved.doc.path) || '';
    });
  }
  await s.loaded;
  await teamsReady();
  return s;
}
const saveTimers = new Map();
function persist(s) {
  clearTimeout(saveTimers.get(s.id));
  saveTimers.set(s.id, setTimeout(() => {
    stash(s);
    const kept = {};
    Object.keys(s.kept).sort((a, b) => (s.kept[b].at || 0) - (s.kept[a].at || 0)).slice(0, 60).forEach((k) => {
      const v = s.kept[k];
      if ((v.locked || []).length || (v.changes || []).length || (v.strokes || []).length) kept[k] = v;
    });
    saveData('sessions/' + safeId(s.id) + '.json', { workdir: s.workdir, book: s.book, notes: s.notes.slice(-80), feed: s.feed.slice(0, 60), seq: s.seq, goal: s.goal, stop: s.stop, kept, last: s.last });
  }, 600));
}
function snapshot(s) {
  const d = s.doc;
  return {
    id: s.id, known: !!s.workdir, dir: s.workdir, book: s.book ? { dir: s.book, name: base(s.book) } : null,
    books: s.books, chapters: s.chapters, running: s.running, stop: s.stop, goal: s.goal, error: s.error,
    doc: d && { path: d.path, name: d.name, no: d.no, text: d.text, rev: d.rev, from: d.from, kind: d.kind, at: d.at,
      strokes: d.strokes.slice(-12), changes: d.changes.slice(-12), locked: d.locked, missing: !!d.missing },
    feed: s.feed.slice(0, 40), notes: s.notes.filter((n) => n.state !== 'dropped'), elsewhere: s.elsewhere,
    stages: { names: STAGES, now: s.stageNow, seen: s.stages.map((x) => x > 0) },
    team: teamView(s)
  };
}
const emitTimers = new Map();
function emit(s) {
  if (emitTimers.has(s.id)) return;
  emitTimers.set(s.id, setTimeout(() => {
    emitTimers.delete(s.id);
    bus.postMessage({ to: 'page', type: 'state', session: s.id, state: snapshot(s) });
    persist(s);
  }, 120));
}
function feed(s, who, text) {
  const top = s.feed[0];
  if (top && top.who === who && top.text === text && now() - top.t < 60000) { top.t = now(); return; }
  s.feed.unshift({ t: now(), who, text });
  if (s.feed.length > 80) s.feed.length = 80;
}
function stage(s, index) {
  s.stages[index] += 1;
  s.stageNow = index;
}
function setRunning(s, on, why) {
  if (s.running === on) return;
  s.running = on;
  note('running', { session: s.id, on, why });
  if (on) setTimeout(() => deliverHeld(s), 1500);
  emit(s);
}

// ── 书与章 ──
const isBody = (p) => /\/正文\/[^/]+\.(md|txt)$/i.test(norm(p)) || /\/正文\.(md|txt)$/i.test(norm(p));
const bookOf = (p) => { const n = norm(p); const i = n.lastIndexOf('/正文'); return i > 0 ? n.slice(0, i) : dirOf(n); };
const chapterNo = (name) => { const m = String(name).match(/第\s*([0-9]+)\s*[章节回]/) || String(name).match(/^(\d+)/); return m ? Number(m[1]) : null; };
const chapterName = (p) => base(p).replace(/\.(md|txt)$/i, '');
function kindOfPath(p) {
  const n = norm(p);
  if (isBody(n)) return 'body';
  if (/\/追踪\//.test(n)) return 'track';
  if (/细纲|大纲|卷纲/.test(n)) return 'outline';
  if (/\/设定\/|设定\.md$|根基/.test(n)) return 'lore';
  if (/\/对标\/|\/拆文库\//.test(n)) return 'ref';
  if (/\/\.story\//.test(n)) return 'memory';
  return 'other';
}
const PATH_WORD = { body: '正文', track: '追踪记录', outline: '大纲', lore: '设定', ref: '对标资料', memory: '写作习惯', other: '文件' };

// 作者常把「正文」那一层当成书稿文件夹选进来：退回到书本身那一层
const bookRoot = (dir) => { const d = norm(dir).replace(/\/+$/, ''); return /\/正文$/.test(d) ? d.slice(0, -3) : d; };
const within = (root, p) => { const r = norm(root).toLowerCase(), f = norm(p).toLowerCase(); return !!r && (f === r || f.startsWith(r + '/')); };
async function refreshBooks(s) {
  if (!s.workdir) return;
  try {
    const res = await nodeCall('books', { root: s.workdir });
    s.books = res.books.map((b) => ({ dir: norm(b.dir), name: b.name, chapters: b.chapters, chars: b.chars }));
    if (!s.book || !s.books.some((b) => same(b.dir, s.book))) s.book = s.books.length ? s.books[0].dir : '';
    s.error = '';
  } catch (error) { s.error = String(error.message || error); }
}
async function refreshChapters(s) {
  if (!s.workdir || !s.book) { s.chapters = []; return; }
  try {
    const res = await nodeCall('scan', { root: s.workdir, book: s.book });
    s.chapters = res.chapters.map((c) => ({ path: norm(c.path), name: c.name, no: c.no, chars: c.chars, mtime: c.mtime }));
    s.scanAt = now();
    s.error = '';
  } catch (error) { s.error = String(error.message || error); }
}
function newDoc(path, text) {
  return { path: norm(path), name: chapterName(path), no: chapterNo(base(path)), text: text || '', rev: 1, from: (text || '').length,
    kind: 'load', at: now(), mtime: 0, strokes: [], changes: [], locked: [], missing: false };
}
// 每一章各自记着：上了锁的段落、还没看过的改动、落笔记录。换章不丢。
const docKey = (p) => norm(p).toLowerCase();
function stash(s) {
  const d = s.doc;
  if (!d) return;
  s.kept[docKey(d.path)] = { path: d.path, locked: d.locked.slice(-60), changes: d.changes.filter((c) => c.state === 'new').slice(-10), strokes: d.strokes.slice(-12), at: now() };
  s.last = d.path;
}
function recall(s, doc) {
  const k = s.kept[docKey(doc.path)];
  if (!k) return;
  doc.locked = (k.locked || []).filter((t) => doc.missing || !doc.text || doc.text.includes(t));
  doc.changes = (k.changes || []).slice();
  doc.strokes = (k.strokes || []).slice();
}
function setDoc(s, doc) {
  stash(s);
  s.doc = doc;
  if (doc) { s.last = doc.path; if (s.elsewhere && same(s.elsewhere.path, doc.path)) s.elsewhere = null; }
}
// 没开着的那一章：直接在它的记录里加锁、解锁
function lockIn(s, path, add, drop) {
  const key = docKey(path);
  const k = s.kept[key] || (s.kept[key] = { path: norm(path), locked: [], changes: [], strokes: [], at: now() });
  k.locked = (k.locked || []).filter((t) => !(drop || []).includes(t));
  for (const t of add || []) if (t && !k.locked.includes(t)) k.locked.push(t);
  k.at = now();
}
function allLocks(s) {
  stash(s);
  const out = [];
  for (const k of Object.keys(s.kept)) for (const t of s.kept[k].locked || []) out.push({ where: relPath(s, s.kept[k].path || k), text: clip(t, 60) });
  return out.slice(-60);
}
function touch(doc, kind, from) {
  doc.rev += 1; doc.kind = kind; doc.from = from; doc.at = now();
}
function commonPrefix(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}
// 段落级对比：返回 [{before:[段], after:[段]}]
function diffParas(a, b) {
  const A = paras(a), B = paras(b);
  const n = A.length, m = B.length;
  if (n * m > 400000) return [{ before: A, after: B }];
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const hunks = [];
  let i = 0, j = 0, cur = null;
  const open = () => { if (!cur) { cur = { before: [], after: [] }; hunks.push(cur); } return cur; };
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { cur = null; i++; j++; }
    else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) open().after.push(B[j++]);
    else open().before.push(A[i++]);
  }
  return hunks;
}
function addChange(s, doc, before, after, by) {
  const b = String(before || '').trim(), a = String(after || '').trim();
  if (b === a) return null;
  const change = { id: 'c' + (++s.seq), t: now(), before: b, after: a, by, state: 'new', note: '' };
  doc.changes.push(change);
  if (doc.changes.length > 40) doc.changes.shift();
  if (by === 'agent') {
    // 助手动了作者上锁的段落：单独提醒
    const hit = doc.locked.filter((text) => b.includes(text) && !a.includes(text));
    if (hit.length) {
      doc.locked = doc.locked.filter((text) => !hit.includes(text));
      const n = { id: 'L' + (++s.seq), kind: 'lock', scope: 'text', file: doc.path, where: doc.name, quote: clip(hit[0], 120), text: '这一段是你亲手改过并上锁的，助手还是改了它。',
        always: false, at: now(), state: 'ask', before: b, after: a, reply: '', change: change.id };
      s.notes.push(n);
      feed(s, 'sys', '助手改动了你上锁的一段，去「介入」里看要不要恢复');
    }
    // 对上作者提过的修改要求
    const target = s.notes.find((n) => n.state === 'sent' && n.kind !== 'stop' && n.scope === 'text' && n.quote && same(n.file, doc.path)
      && (b.includes(n.quoteFull || n.quote) || (n.quoteFull || n.quote).includes(b)));
    if (target) {
      target.before = b; target.after = a; target.change = change.id; target.auto = true; target.state = 'done';
      target.reply = target.reply || '';
      change.note = target.id;
    }
  }
  return change;
}
function applyNewText(s, doc, next, by) {
  const prev = doc.text;
  if (next === prev) return false;
  const before = count(prev), after = count(next);
  if (!prev || next.startsWith(prev)) {
    doc.text = next;
    touch(doc, by === 'author' ? 'author' : 'append', prev.length);
    doc.strokes.push({ t: now(), chars: after - before, total: after, by });
    if (by === 'author') lockAuthor(s, doc, diffParas(prev, next));
    return true;
  }
  const hunks = diffParas(prev, next);
  doc.text = next;
  touch(doc, by === 'author' ? 'author' : 'edit', commonPrefix(prev, next));
  if (by === 'author') lockAuthor(s, doc, hunks);
  else for (const h of hunks) {
    if (!h.before.length) { doc.strokes.push({ t: now(), chars: count(h.after.join('')), total: after, by }); continue; }
    addChange(s, doc, h.before.join('\n'), h.after.join('\n'), 'agent');
  }
  return true;
}
function lockAuthor(s, doc, hunks) {
  let n = 0;
  for (const h of hunks) for (const text of h.after) { if (!doc.locked.includes(text)) { doc.locked.push(text); n++; } }
  for (const h of hunks) doc.locked = doc.locked.filter((text) => !h.before.includes(text) || h.after.includes(text));
  if (doc.locked.length > 80) doc.locked = doc.locked.slice(-80);
  return n;
}
// 助手改某一章的时候页面没开着它：打开时补上，改动照样能看对照
function settlePending(s, doc) {
  const mine = s.pending.filter((e) => same(e.file, doc.path));
  if (!mine.length) return;
  s.pending = s.pending.filter((e) => !same(e.file, doc.path));
  const disk = doc.text;
  // 盘上已经是改后的：从改后的文字反推出原文
  let before = disk;
  for (const e of mine.slice().reverse()) if (e.prev && e.next && before.includes(e.next)) before = before.replace(e.next, () => e.prev);
  if (before !== disk) { doc.text = before; applyNewText(s, doc, disk, 'agent'); return; }
  // 盘上还没改：先把这几处套上去，抢先一步显示
  let after = disk;
  for (const e of mine) if (e.prev && after.includes(e.prev)) after = after.replace(e.prev, () => e.next);
  if (after !== disk) applyNewText(s, doc, after, 'agent');
}
function openDoc(s, path, opts) {
  const p = norm(path);
  if (opts && opts.follow === false) s.follow = false;
  if (s.doc && same(s.doc.path, p)) return Promise.resolve(s.doc);
  if (s.opening && same(s.opening.path, p)) return s.opening.job;
  const job = (async () => {
    const doc = newDoc(p, '');
    try {
      const res = await nodeCall('read', { root: s.workdir, path: p });
      if (res.missing) doc.missing = true; else { doc.text = res.text; doc.mtime = res.mtime; doc.from = res.text.length; }
    } catch (error) { s.error = String(error.message || error); }
    recall(s, doc);
    setDoc(s, doc);
    settlePending(s, doc);
    return doc;
  })();
  s.opening = { path: p, job };
  job.finally(() => { if (s.opening && s.opening.job === job) s.opening = null; });
  return job;
}
// 助手动的不是眼前这一章：作者手上没活就跟过去；正在提要求或亲手改，就只提醒，不打断
const isBusy = (s) => s.busy && now() - s.lastSeen < 30000;
function say(s, text) { bus.postMessage({ to: 'page', type: 'toast', session: s.id, text }); }
function pointAt(s, file) {
  if (s.elsewhere && same(s.elsewhere.path, file)) return;
  s.elsewhere = { path: norm(file), name: chapterName(file), at: now() };
  say(s, '助手正在动《' + chapterName(file) + '》。手上的事做完，点左边那一章就能看。');
}
async function follow(s, file) {
  if (s.doc && same(s.doc.path, file)) return true;
  if (isBusy(s)) { pointAt(s, file); return false; }
  const had = !!s.doc;
  await openDoc(s, file);
  s.follow = true;
  if (had) say(s, '助手在动《' + chapterName(file) + '》，已经跟过去。');
  return true;
}
// 对一下盘上的真实内容。助手正在写就算助手改的；助手没在写而文件变了，算作者亲手改的。
async function rescan(s, reason) {
  if (!s.workdir || s.scanning) { s.rescanAgain = true; return; }
  s.scanning = true;
  try {
    if (!s.books.length) await refreshBooks(s);
    await refreshChapters(s);
    // 写手是另起的程序时旁听不到它落笔：靠盘上哪一章刚变过来跟
    const seenMt = s.mt; s.mt = {};
    for (const c of s.chapters) s.mt[docKey(c.path)] = c.mtime;
    if (seenMt && (s.running || now() - s.lastAgentAt < 20000)) {
      const moved = s.chapters.filter((c) => seenMt[docKey(c.path)] !== c.mtime && !(s.doc && same(s.doc.path, c.path)) && now() - ((s.mine || {})[docKey(c.path)] || 0) > 15000)
        .sort((a, b) => b.mtime - a.mtime)[0];
      if (moved) { const fresh = !seenMt[docKey(moved.path)]; stage(s, fresh ? 1 : 2); feed(s, 'writer', (fresh ? '落笔 ' : '在改 ') + '《' + chapterName(moved.path) + '》'); await follow(s, moved.path); }
    }
    if (!s.doc && s.chapters.length) {
      const pick = (s.last && s.chapters.find((c) => same(c.path, s.last))) || s.chapters.slice().sort((a, b) => b.mtime - a.mtime)[0];
      await openDoc(s, pick.path);
    } else if (s.doc) {
      const res = await nodeCall('read', { root: s.workdir, path: s.doc.path });
      if (res.missing) { s.doc.missing = true; }
      else {
        s.doc.missing = false; s.doc.mtime = res.mtime;
        const byAgent = (s.running || now() - s.lastAgentAt < 20000) && now() - ((s.mine || {})[docKey(s.doc.path)] || 0) > 15000;
        const pending = s.pending.filter((e) => same(e.file, s.doc.path));
        s.pending = s.pending.filter((e) => !same(e.file, s.doc.path));
        if (res.text !== s.doc.text) {
          if (pending.length) {
            // 之前没来得及预览的修改：从改后的文字反推出原文
            let prev = res.text;
            for (const e of pending.slice().reverse()) if (e.next && prev.includes(e.next)) prev = prev.replace(e.next, e.prev);
            if (!s.doc.text) s.doc.text = prev;
          }
          const changed = applyNewText(s, s.doc, res.text, byAgent ? 'agent' : 'author');
          if (changed && !byAgent) feed(s, 'you', '你在别处改了《' + s.doc.name + '》，改过的段落已上锁');
        }
      }
    }
  } catch (error) { s.error = String(error.message || error); note('rescan-error', { reason, message: s.error }); }
  s.scanning = false;
  emit(s);
  if (s.rescanAgain) { s.rescanAgain = false; setTimeout(() => rescan(s, 'again'), 200); }
}
const rescanTimers = new Map();
function rescanSoon(s, ms, reason) {
  clearTimeout(rescanTimers.get(s.id));
  rescanTimers.set(s.id, setTimeout(() => rescan(s, reason), ms));
}
async function adoptWorkdir(s, dir) {
  const d = bookRoot(dir);
  if (!d || same(d, s.workdir)) return;
  setDoc(s, null);
  s.workdir = d; s.books = []; s.book = ''; s.chapters = []; s.last = ''; s.mt = null;
  await refreshBooks(s);
  rescanSoon(s, 50, 'workdir');
}
function adoptBookFromFile(s, file) {
  const book = bookOf(file);
  if (!s.workdir) { s.workdir = dirOf(book) || book; s.books = []; }
  else if (!within(s.workdir, book)) { setDoc(s, null); s.workdir = book; s.books = []; s.last = ''; s.mt = null; }   // 记下的文件夹里装不下这本书：换到书本身
  if (!same(book, s.book)) { s.book = book; s.chapters = []; refreshBooks(s).then(() => { if (s.books.some((b) => same(b.dir, book))) s.book = book; }); }
}

// ── 旁听助手的动作 ──
function onToolUse(s, name, input, truncated) {
  s.lastAgentAt = now();
  if (!s.running) setRunning(s, true, 'tool');
  const file = norm(input.file_path || input.path || input.notebook_path || '');
  const kind = file ? kindOfPath(file) : '';
  const label = file ? '《' + chapterName(file) + '》' : '';
  if (name === 'Write' || name === 'Edit' || name === 'MultiEdit') {
    if (kind !== 'body') {
      if (kind === 'track') { stage(s, 3); feed(s, 'agent', '登记了追踪记录 ' + label); }
      else feed(s, 'agent', (name === 'Write' ? '写了' : '改了') + PATH_WORD[kind] + ' ' + label);
      return;
    }
    adoptBookFromFile(s, file);
    const sameDoc = s.doc && same(s.doc.path, file);
    if (name === 'Write') {
      const text = String(input.content || '');
      const big = truncated || text.length >= 9990;
      const away = '（你手上有活，页面没有跳过去）';
      if (!sameDoc) {
        // 写的不是眼前这一章
        const known = s.chapters.some((c) => same(c.path, file) && c.chars > 0);
        if (isBusy(s)) { pointAt(s, file); stage(s, known ? 2 : 1); feed(s, 'writer', (known ? '在重写 ' : '在写 ') + label + away); return; }
        if (big || known) {
          // 已有的章，或者内容太长：先读出盘上的原样，再对出改了哪里
          stage(s, known ? 2 : 1); feed(s, 'writer', (known ? '在重写 ' : '落笔 ') + label);
          follow(s, file).then((ok) => { if (ok && !big && s.doc && same(s.doc.path, file)) applyNewText(s, s.doc, text, 'agent'); emit(s); });
          return;
        }
        const fresh = newDoc(file, '');
        recall(s, fresh);
        const had = !!s.doc;
        setDoc(s, fresh);
        fresh.kind = 'append'; fresh.from = 0; s.follow = true;
        if (had) say(s, '助手开始写《' + chapterName(file) + '》，已经跟过去。');
      } else if (big) { s.pending.push({ file, prev: '', next: '' }); stage(s, 1); feed(s, 'writer', '落笔 ' + label); return; }
      const doc = s.doc;
      const before = count(doc.text);
      applyNewText(s, doc, text, 'agent');
      stage(s, s.stages[1] && before > 0 && count(text) <= before ? 2 : 1);
      feed(s, 'writer', (before ? '续写 ' : '开始写 ') + label + '，现在 ' + count(text) + ' 字');
      return;
    }
    const edits = name === 'MultiEdit' ? (Array.isArray(input.edits) ? input.edits : []) : [input];
    if (!sameDoc) {
      // 改的不是眼前这一章：先把这几处记下，跟过去（或等作者点开）时再对出来
      for (const e of edits) s.pending.push({ file, prev: String(e.old_string || ''), next: String(e.new_string || '') });
      if (s.pending.length > 60) s.pending.splice(0, s.pending.length - 60);
      const growing = edits.length > 0 && edits.every((e) => String(e.old_string || '') && String(e.new_string || '').startsWith(String(e.old_string || '')));
      stage(s, growing ? 1 : 2);
      if (isBusy(s)) { pointAt(s, file); feed(s, 'writer', (growing ? '在续写 ' : '在改 ') + label + '（你手上有活，页面没有跳过去）'); }
      else { feed(s, 'writer', (growing ? '在续写 ' : '在改 ') + label); follow(s, file).then(() => emit(s)); }
      return;
    }
    for (const e of edits) {
      const prev = String(e.old_string || ''), next = String(e.new_string || '');
      if (truncated || !prev || !s.doc.text.includes(prev)) { s.pending.push({ file, prev, next }); continue; }
      const doc = s.doc;
      const at = doc.text.indexOf(prev);
      const text = e.replace_all ? doc.text.split(prev).join(next) : doc.text.slice(0, at) + next + doc.text.slice(at + prev.length);
      const appendOnly = next.startsWith(prev) && at + prev.length === doc.text.length;
      if (appendOnly) applyNewText(s, doc, text, 'agent');
      else {
        // 把改动撑开到整段，方便作者看对照
        const hunks = diffParas(doc.text, text);
        doc.text = text; touch(doc, 'edit', at);
        for (const h of hunks) {
          if (!h.before.length) doc.strokes.push({ t: now(), chars: count(h.after.join('')), total: count(text), by: 'agent' });
          else addChange(s, doc, h.before.join('\n'), h.after.join('\n'), 'agent');
        }
      }
      if (appendOnly) { stage(s, 1); feed(s, 'writer', '续写 ' + label + '，现在 ' + count(text) + ' 字'); }
      else { stage(s, 2); feed(s, 'writer', '改了' + label + '里的一处：「' + clip(prev, 24) + '」'); }
    }
    return;
  }
  if (name === 'Read') { if (file) { stage(s, s.stageNow > 0 ? s.stageNow : 0); if (!s.stages[1]) s.stageNow = 0; feed(s, 'agent', '读了' + PATH_WORD[kind] + ' ' + label); } return; }
  if (name === 'Grep' || name === 'Glob') { feed(s, 'agent', '在查「' + clip(input.pattern || '', 24) + '」'); return; }
  if (name === 'Agent' || name === 'Task') {
    const who = String(input.subagent_type || '');
    if (/narrative|writer/.test(who)) stage(s, 1); else if (/consistency|review|check/.test(who)) stage(s, 2);
    feed(s, 'agent', '请了帮手' + (who ? '（' + who + '）' : '') + '：' + clip(input.description || input.prompt || '', 40));
    return;
  }
  if (name === 'Skill') { const sk = String(input.skill || ''); if (/deslop|review/.test(sk)) stage(s, 2); feed(s, 'agent', '用上了「' + sk + '」这套流程'); return; }
  if (name === 'Bash' || name === 'PowerShell') {
    const text = String(input.description || input.command || '');
    if (/追踪|tracking|登记/.test(text + String(input.command || ''))) stage(s, 3);
    feed(s, 'agent', '在跑一步处理：' + clip(text, 40));
  }
}
function onToolEvent(data) {
  if (!data || !data.sessionId) return;
  const s = sess(data.sessionId);
  const p = data.payload || {};
  note('tool', { session: data.sessionId, type: data.eventType, truncated: !!data.truncated, payload: brief(p) });
  ready(s).then(() => {
    if (data.eventType === 'tool_use') {
      const name = String(p.toolName || p.name || p.tool || '');
      try { onToolUse(s, name, p.input || p.args || {}, !!data.truncated); } catch (error) { note('tool-error', String(error && error.stack || error)); }
      emit(s);
    } else if (data.eventType === 'tool_result' || data.eventType === 'tool_result_full') {
      s.lastAgentAt = now();
      if (s.workdir) rescanSoon(s, 350, 'result');
    }
  });
}

// ── 作者的介入 ──
const KIND_NAME = { fix: '指定修改', note: '批注', stop: '叫停', lock: '上锁提醒' };
function relPath(s, file) {
  const f = norm(file), w = norm(s.workdir);
  return w && f.toLowerCase().startsWith(w.toLowerCase() + '/') ? f.slice(w.length + 1) : f;
}
function noteMessage(s, n, extra) {
  const lines = ['【作者介入 · ' + KIND_NAME[n.kind] + ' #' + n.id + '】（来自「写作现场」）'];
  if (n.scope === 'lore') lines.push('针对：设定「' + n.quote + '」');
  else {
    if (n.file) lines.push('位置：' + relPath(s, n.file));
    if (n.quote) lines.push('原文：「' + (n.quoteFull || n.quote) + '」');
  }
  lines.push((extra ? extra + '：' : '要求：') + n.text);
  if (n.always) lines.push('作者说「以后都这样」：这一条同时按作者记忆管理记进写作习惯。');
  if (n.kind === 'fix') lines.push('怎么处理：先放下手头的新内容，改完这一处再接着写。只改指到的地方；和细纲、设定冲突时不要硬改，把冲突说清楚请作者定；作者上锁的段落不要动。');
  else lines.push('怎么处理：不用现在停笔，这一章写完后统一处理；只是提醒、不需要改的，也回一句。');
  lines.push('处理完回报：调用插件 ' + PLUGIN + ' 的 resolve_intervention，id 填 "' + n.id + '"，status 填 done（已改）/ needs_decision（要作者定）/ declined（没改，说明原因），note 写一句话。');
  return lines.join('\n');
}
async function deliver(s, n, text) {
  if (!s.running) { n.state = 'held'; return 'held'; }
  const res = await hostTool('steer_session', { session_id: s.id, message: text });
  if (res.ok) { n.state = 'sent'; n.sentAt = now(); return 'sent'; }
  note('steer-failed', res.message);
  n.state = 'held'; n.error = clip(res.message, 120);
  return 'held';
}
async function deliverHeld(s) {
  const held = s.notes.filter((n) => n.state === 'held');
  if (!held.length || !s.running) return;
  for (const n of held) await deliver(s, n, n.pendingText || noteMessage(s, n));
  if (held.some((n) => n.state === 'sent')) feed(s, 'you', '助手开写了，之前留着的 ' + held.filter((n) => n.state === 'sent').length + ' 条介入已送到');
  emit(s);
}
async function sendNow(s, n, text) {
  const res = await hostTool('send_to_session', { target_session_id: s.id, message: text });
  if (res.ok) { n.state = 'sent'; n.sentAt = now(); n.error = ''; }
  else n.error = clip(res.message, 120);
  return res.ok;
}
async function newNote(s, m) {
  const quote = String(m.quote || '').trim();
  // 以作者提要求时看着的那一章为准（页面可能刚被带到别的章）
  const file = m.scope === 'lore' ? '' : norm(m.path || (s.doc ? s.doc.path : ''));
  const n = { id: (m.kind === 'note' ? 'B' : 'A') + (++s.seq), kind: m.kind === 'note' ? 'note' : 'fix', scope: m.scope === 'lore' ? 'lore' : 'text',
    file, where: m.scope === 'lore' ? '设定' : (file ? chapterName(file) : ''),
    quote: clip(quote, 160), quoteFull: quote.length > 160 ? quote.slice(0, 1200) : '', text: String(m.text || '').trim().slice(0, 2000),
    always: !!m.always, at: now(), state: 'held', reply: '', before: '', after: '', error: '' };
  s.notes.push(n);
  const how = await deliver(s, n, noteMessage(s, n));
  feed(s, 'you', (n.kind === 'fix' ? '提了一条指定修改' : '留了一条批注') + (how === 'sent' ? '，已送到助手手上' : '，助手现在没在写，先留着'));
  emit(s);
}
async function noteAct(s, m) {
  const n = s.notes.find((x) => x.id === m.id);
  if (!n) return;
  const doc = s.doc;
  if (m.act === 'drop') { n.state = 'dropped'; feed(s, 'you', '撤回了一条' + KIND_NAME[n.kind]); }
  else if (m.act === 'accept') {
    n.state = 'closed'; n.result = '已接受';
    if (doc) for (const c of doc.changes) if (c.id === n.change) c.state = 'ok';
    feed(s, 'you', '接受了这次修改');
  } else if (m.act === 'ignore') {
    // 作者自己已经处理过（比如手动改好了）：不管这条走到哪一步，直接了结
    n.state = 'closed'; n.result = '已忽略'; n.error = '';
    if (doc) for (const c of doc.changes) if (c.id === n.change) c.state = 'ok';
    feed(s, 'you', '忽略了一条' + KIND_NAME[n.kind]);
  } else if (m.act === 'send-now') {
    const ok = await sendNow(s, n, n.pendingText || noteMessage(s, n));
    feed(s, 'you', ok ? '把这条介入交给助手，助手会开工处理' : '没送出去，稍后再试');
  } else if (m.act === 'redo' || m.act === 'decide') {
    const text = String(m.text || '').trim() || (m.act === 'redo' ? '改得不对，请重改。' : '');
    if (!text) return;
    const head = m.act === 'redo' ? '【作者退回重改 #' + n.id + '】' : '【作者定夺 #' + n.id + '】';
    const body = [head + '（来自「写作现场」）'];
    if (n.file) body.push('位置：' + relPath(s, n.file));
    if (n.quote) body.push('原文：「' + (n.after || n.quoteFull || n.quote) + '」');
    body.push('最初的要求：' + n.text);
    body.push((m.act === 'redo' ? '这次的意见：' : '作者的决定：') + text);
    body.push('处理完回报：调用插件 ' + PLUGIN + ' 的 resolve_intervention，id 填 "' + n.id + '"。');
    n.pendingText = body.join('\n'); n.reply = ''; n.result = '';
    const how = await deliver(s, n, n.pendingText);
    if (how !== 'sent') await sendNow(s, n, n.pendingText);
    feed(s, 'you', m.act === 'redo' ? '退回重改' : '给了决定：' + clip(text, 30));
  } else if (m.act === 'restore') {
    if (!n.before || !n.after || !n.file) return;
    let ok = false;
    try {
      const res = await nodeCall('replace', { root: s.workdir, path: n.file, before: n.after, after: n.before });
      ok = !!res.ok;
      if (ok && doc && same(doc.path, n.file)) { doc.text = res.text; touch(doc, 'author', 0); paras(n.before).forEach((t) => { if (!doc.locked.includes(t)) doc.locked.push(t); }); }
      else if (ok) lockIn(s, n.file, paras(n.before));
    } catch (error) { note('restore-error', String(error.message || error)); }
    if (ok) { n.state = 'closed'; n.result = '已恢复原文'; feed(s, 'you', '恢复成了原文，这一段已上锁'); }
    else { n.error = '这段后来又变过，没法直接恢复。可以点「退回重改」让助手恢复。'; }
  }
  emit(s);
}
async function stopToggle(s, on) {
  s.stop = on;
  const text = on
    ? '【作者叫停】（来自「写作现场」）写完手头这一段就停笔，不要开新的一场，也不要往下一章写；停下后说一句写到哪了，等作者放行。'
    : '【作者放行】（来自「写作现场」）可以接着往下写了。';
  const n = { state: 'held' };
  let how = await deliver(s, n, text);
  if (how !== 'sent' && !on) how = (await sendNow(s, n, text)) ? 'sent' : 'held';
  feed(s, 'you', on ? (how === 'sent' ? '叫停：助手写完手头这一段就停' : '叫停：助手现在没在写，下次开写时会先收到这句话') : '放行，助手接着写');
  if (on && how !== 'sent') s.notes.push({ id: 'S' + (++s.seq), kind: 'stop', scope: 'text', file: '', where: '', quote: '', text: '下次开写前先停一下，等我放行。', always: false, at: now(), state: 'held', pendingText: text, reply: '' });
  emit(s);
}
async function authorEdit(s, m) {
  // 改的是作者动手时看着的那一章，哪怕页面这会儿已经被带到别的章
  const path = norm(m.path || (s.doc ? s.doc.path : ''));
  if (!path || !m.before || m.before === m.after) return;
  try {
    const res = await nodeCall('replace', { root: s.workdir, path, before: m.before, after: m.after });
    if (!res.ok) { bus.postMessage({ to: 'page', type: 'toast', session: s.id, text: res.reason === 'ambiguous' ? '这段文字在文中不止一处，没法确定改哪一处。' : '这段刚被改动过，请再点一次。' }); rescanSoon(s, 50, 'edit-miss'); return; }
    const doc = s.doc && same(s.doc.path, path) ? s.doc : null;
    const t0 = String(m.before).trim(), t = String(m.after).trim();
    if (doc) {
      doc.text = res.text; doc.mtime = res.mtime; touch(doc, 'author', 0);
      doc.locked = doc.locked.filter((x) => x !== t0);
      if (t && !doc.locked.includes(t)) doc.locked.push(t);
    } else lockIn(s, path, [t], [t0]);
    feed(s, 'you', '亲手改了一段，这段已上锁');
  } catch (error) { bus.postMessage({ to: 'page', type: 'toast', session: s.id, text: '没改成：' + String(error.message || error) }); }
  emit(s);
}

// ── 设定图 ──
const LORE_KEYS = ['title', 'current', 'volumes', 'segments', 'factions', 'flows', 'characters', 'relations', 'realm', 'places', 'foreshadows', 'sources'];
const loreFile = (book) => 'lore/' + hash(norm(book).toLowerCase()) + '.json';
async function getLore(book) {
  if (!book) return null;
  const key = norm(book).toLowerCase();
  if (!loreCache.has(key)) loreCache.set(key, (await loadData(loreFile(book))) || { book: norm(book), lore: {}, updatedAt: 0 });
  return loreCache.get(key);
}
async function pushLore(s) {
  const entry = await getLore(s.book);
  bus.postMessage({ to: 'page', type: 'lore', session: s.id, book: s.book, lore: entry ? entry.lore : {}, updatedAt: entry ? entry.updatedAt : 0 });
}
const LORE_GUIDE = [
  'lore 是一个对象，只写有把握的内容，缺的栏目留空；每次可以只传要改的栏目（整栏替换）。内容多时，可以先把它写成任务文件夹里的一个 .json 文件，再用 set_lore 的 file 传路径。',
  'current: {chapter: 写到第几章}',
  'volumes: [{name, place?, start?, end?}]  全书各卷；start/end 是章号',
  'segments: [{name, start, end, place?, placeId?}]  当前这一卷的剧情分段',
  'factions: [{id, name, one, doing?, hit?, secret?}]  势力；secret 是作者侧的真相（读者还不知道）',
  'flows: [{from, to, label, secret?}]  势力之间的往来，from/to 写势力名',
  'characters: [{id, name, faction?(势力 id), when?(何时出场), on?(是否已出场), hero?, later?(后几卷才出场), vols?[在哪几卷出场，写卷号；人物关系图按卷画，不写就从 when 里认], one, want?, now?, arc?[卷初,让他变的事,卷末], care?[], secret?, more?[{label, text}](档案里的整段原文，如外貌、功法、短板、说话方式，一栏一条，照录不改写), src?}]',
  'relations: [{a, b, label, secret?}]  a/b 写角色 id',
  'realm: {who, steps:[{name, chapter?, volume?, note?}], care?[], secret?, lanes?:[{name, cells:[每卷一格]}], events?:[{name, items:[{chapter, text}]}], src?}',
  'places: [{id, name, group, when?, on?, one, events?:[{chapter, text}], who?:[角色 id], care?[], secret?, src?}]',
  'foreshadows: [{id, text, plant(埋的章号；后几卷才埋的不填 plant，改填 plantVolume: 卷号), pays:[{chapter}|{volume}|{book:true}], how?, state?(planned/planted/paid)}]'
].join('\n');

// ── 分工：角色固定为项目里部署的那几个，作者只选模型、点了才开工；每个对话各排各的 ──
const ROLES = [
  { id: 'story-architect', name: '故事架构师', duty: '定题材和核心梗，搭世界观，排卷纲细纲，设计钩子、悬念和反转；也可以审已有内容的结构问题。' },
  { id: 'character-designer', name: '角色设计师', duty: '做角色设定、语言风格、动机链、人物弧线和角色关系；也可以审角色是否走样、对话好不好。' },
  { id: 'narrative-writer', name: '叙事写手', duty: '写正文、续写、改章，执行情绪弧线，做去 AI 味和格式检查。' },
  { id: 'consistency-checker', name: '一致性检查员', duty: '只检查不创作：查设定矛盾、时间线冲突、伏笔断线、角色属性不一致，给出分级的冲突报告。' },
  { id: 'story-explorer', name: '资料查询员', duty: '只查询不修改：从书稿里查角色状态、伏笔进度、设定出现的位置、时间线和写作进度。' },
  { id: 'story-researcher', name: '资料研究员', duty: '上网查外部事实和细节，整理成带来源的参考资料；不代写故事。' },
  { id: 'chapter-extractor', name: '章节提取员', duty: '拆文用：一次读一个连续章节块，提取章节事实和跨章剧情点。' }
];
const isFixed = (id) => ROLES.some((def) => def.id === id);
const OLD_ROLE = { 'narrative-writer': 'writer', 'consistency-checker': 'review' };   // 早先版本的角色，把选好的模型接过来
const TEAM_FILE = 'team/all.json';
let teamsObj = null, teamsJob = null, teamSaveTimer = 0;
function teamsReady() {
  if (!teamsJob) teamsJob = loadData(TEAM_FILE).then((v) => { teamsObj = (v && v.teams) || {}; });
  return teamsJob;
}
// 分工跟着对话走：每个任务各排各的，互不相干
const teamKey = (s) => 'task:' + s.id;
function teamOf(s) {
  if (!teamsObj) return null;
  const k = teamKey(s);
  if (!teamsObj[k]) teamsObj[k] = { roles: [], jobs: [], seq: 0 };
  const T = teamsObj[k];
  // 前 7 个是项目里联动好的，固定不动；后面是作者自己加的
  if (T.roles.length < ROLES.length || ROLES.some((def, i) => T.roles[i].id !== def.id)) {
    const had = T.roles || [];
    const fixed = ROLES.map((def) => {
      const old = had.find((r) => r.id === def.id) || had.find((r) => r.id === OLD_ROLE[def.id]) || {};
      return { id: def.id, name: def.name, route: old.route || null, task: old.task || null };
    });
    T.roles = fixed.concat(had.filter((r) => r.custom && !isFixed(r.id)));
  }
  return T;
}
function saveTeams(T) {
  if (T) T.touched = true;
  clearTimeout(teamSaveTimer);
  teamSaveTimer = setTimeout(() => {
    const out = {};
    // 没动过的默认分工不用存
    for (const k of Object.keys(teamsObj || {})) if (k.startsWith('task:') && teamsObj[k].touched) out[k] = Object.assign({}, teamsObj[k], { jobs: teamsObj[k].jobs.slice(-40) });
    saveData(TEAM_FILE, { teams: out });
  }, 500);
}
// 模型：整份选择原样留着，交给 Cindy 开任务时原样交回
const routeKey = (r) => (r ? [r.agentKind, r.providerId, r.model, r.effort, r.fastMode, r.agentDeviceId || '', r.modelGroup || ''].join('|') : '');
// 模型组存的是一串 ["来源","group/名字"]，显示时只留看得懂的部分
function modelName(model) {
  const raw = String(model || '');
  if (raw[0] !== '[') return raw;
  try { const parts = JSON.parse(raw); if (Array.isArray(parts) && parts.length) return parts.map((p) => String(p).replace(/^group\//, '')).join(' · '); } catch { /* 不是那种写法，原样显示 */ }
  return raw;
}
const routeLabel = (r) => (r ? (modelName(r.model) || '选好的模型') + (r.effort ? ' · ' + r.effort : '') + (r.fastMode ? ' · Fast' : '') : '');
function cleanRoute(r) {
  if (!r || typeof r !== 'object' || !r.model || !r.agentKind) return null;
  const out = {};
  for (const k of ['agentKind', 'providerId', 'model', 'effort', 'fastMode', 'agentDeviceId', 'modelGroup']) if (r[k] !== undefined) out[k] = r[k];
  return out;
}
// 默认模型按项目里定的分工来（AGENTS.md「模型分工」）：正文交给 Gemini 4 Neon 最高档，
// 其余几个看项目 .claude/agents/<角色>.md 里的 model 一行；读不到项目时用下面这份。
const ROLE_MODEL = { 'story-architect': 'opus', 'character-designer': 'opus', 'consistency-checker': 'opus', 'narrative-writer': 'gemini-4-neon@xhigh',
  'story-researcher': 'haiku', 'chapter-extractor': 'haiku', 'story-explorer': 'haiku' };
const KIND = { 'claude-code': 'cc', claude: 'cc' };            // 模型目录里的叫法 → 开任务时的叫法
const ENGINE_ROUTE = { 'gemini-4-neon': 'acp-plugin:_root__cindy-antigravity-acp:agy' };   // Antigravity 插件引擎
let catalog = null, catalogAt = 0;
async function loadCatalog() {
  if (catalog && now() - catalogAt < 300000) return catalog;
  try {
    const res = await (await fetch('/agent-models')).json();
    if (res && res.ok && Array.isArray(res.models)) { catalog = res.models; catalogAt = now(); }
    else note('models-failed', brief(res));
  } catch (error) { note('models-failed', String(error && error.message || error)); }
  return catalog || [];
}
const verOf = (id) => (String(id).match(/\d+/g) || []).map(Number);
function newer(a, b) { const x = verOf(a), y = verOf(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; }
// 把「opus」「haiku」「gemini-4-neon@xhigh」这样的写法，对到 Cindy 里现在能用的那一个模型上
function resolveModel(spec, list) {
  const [want, effort] = String(spec || '').toLowerCase().split('@');
  if (!want) return null;
  const family = /^(opus|haiku|sonnet)$/.test(want);
  const idOf = (m) => String(m.id).toLowerCase();
  const hits = list.filter((m) => m && m.id && m.agent && (family ? new RegExp('(^|[^a-z])' + want + '([^a-z]|$)').test(idOf(m)) && /claude/.test(idOf(m)) : idOf(m) === want));
  if (!hits.length) {
    // 插件引擎提供的模型不在这份目录里：按项目现在实际在用的那条路线给
    const via = ENGINE_ROUTE[want];
    return via ? { agentKind: 'acp', providerId: via, model: want, effort: effort || '', fastMode: false } : null;
  }
  const own = (m) => (family ? /^(cc|claude)/.test(String(m.agent)) : String(m.agent) === 'acp') ? 1 : 0;
  hits.sort((a, b) => (own(b) - own(a)) || ((b.visible !== false) - (a.visible !== false)) || newer(b.id, a.id));
  const m = hits[0];
  const efforts = (Array.isArray(m.efforts) ? m.efforts : []).map((e) => (typeof e === 'string' ? e : e && (e.id || e.value)));
  return { agentKind: KIND[m.agent] || m.agent, providerId: m.providerId, model: m.id, effort: effort && efforts.includes(effort) ? effort : (m.defaultEffort || ''), fastMode: false };
}
async function roleDefaults(s) {
  if (s.teamDefaults && now() - (s.teamDefaultsAt || 0) < 300000) return s.teamDefaults;
  const list = await loadCatalog();
  const out = {}, specs = Object.assign({}, ROLE_MODEL);
  for (const def of ROLES) {
    if (def.id !== 'narrative-writer') {
      const found = await agentDef(s, def.id);
      if (found) {
        try {
          const res = await nodeCall('read', { root: found.root, path: found.root + '/.claude/agents/' + def.id + '.md' });
          const hit = res && res.text ? res.text.slice(0, 3000).match(/^model:\s*([^\s#]+)/m) : null;
          if (hit) specs[def.id] = hit[1];
        } catch { /* 读不到就用上面那份 */ }
      }
    }
    const route = resolveModel(specs[def.id], list);
    if (route) out[def.id] = route;
  }
  if (list.length) { s.teamDefaults = out; s.teamDefaultsAt = now(); }
  return out;
}
// 作者没自己选过的角色，跟着项目默认走；选过的不动
async function applyDefaults(s) {
  const T = teamOf(s);
  if (!T) return;
  const defs = await roleDefaults(s);
  for (const r of T.roles) {
    const d = defs[r.id];
    if (r.custom || !d) continue;
    if ((!r.route || r.auto) && routeKey(r.route) !== routeKey(d)) { r.route = d; r.auto = true; }
    else if (!r.route) r.auto = true;
  }
}
const tasksOk = () => !!(cindy.tasks && typeof cindy.tasks.create === 'function');
async function tk(method, params) {
  try {
    if (!cindy.tasks || typeof cindy.tasks[method] !== 'function') return { ok: false, code: 'UNSUPPORTED', message: '这个版本的 Cindy 还不支持由插件新开任务，请先更新 Cindy。' };
    const res = await cindy.tasks[method](params);
    if (res && res.ok === false) { const e = res.error || res; note('tasks-' + method, brief(e)); return { ok: false, code: String(e.code || e.errorCode || ''), message: String(e.message || '') }; }
    return { ok: true, data: res && res.ok === true && res.data !== undefined ? res.data : res };
  } catch (error) {
    note('tasks-' + method, { code: error && error.code, message: String(error && error.message || error) });
    return { ok: false, code: String((error && error.code) || ''), message: String(error && error.message || error) };
  }
}
function failText(res) {
  if (res.code === 'NO_HANDOFF') return '写作现场还没拿到给当前任务递话的许可。更新插件时 Cindy 弹出的确认点「允许」，再交一次。';
  if (res.code === 'PERMISSION_DENIED') return '还没允许写作现场新开任务。Cindy 弹出确认时点「允许」，再交一次。';
  if (res.code === 'ROUTE_UNAVAILABLE') return '这个模型现在用不了，换一个模型再交。';
  if (res.code === 'TASK_BUSY') return '那边正忙着，过一会儿再交一次。';
  return clip(res.message || res.code || '没送出去', 160);
}
function roleState(T, r) {
  if (!r.route) return 'none';
  const mine = T.jobs.filter((j) => j.role === r.id);
  const open = mine.filter((j) => ['sending', 'sent'].includes(j.state));
  if (open.length) return open.some((j) => j.runState === 'waiting') ? 'wait' : 'busy';
  const last = mine[mine.length - 1];
  if (last && last.state === 'failed') return 'error';
  return r.task && r.task.key === routeKey(r.route) ? 'idle' : 'ready';
}
function teamView(s) {
  const T = teamOf(s);
  if (!T) return null;
  return {
    canTasks: tasksOk(),
    roles: T.roles.map((r, i) => (r.custom
      ? { id: r.id, name: r.name, custom: true, brief: r.brief || '', route: r.route || null, model: routeLabel(r.route), state: roleState(T, r) }
      : { id: r.id, name: r.name, duty: ROLES[i].duty, route: r.route || null, model: routeLabel(r.route), state: roleState(T, r), auto: !!(r.auto && r.route),
        fallback: !r.auto && s.teamDefaults && s.teamDefaults[r.id] ? routeLabel(s.teamDefaults[r.id]) : '' })),
    jobs: T.jobs.filter((j) => j.state !== 'closed').slice(-30).reverse()
  };
}
// 干活的任务沿用这个对话的放手程度，不会比它更宽
async function permFor(s) {
  const caps = await tk('capabilities');
  if (!caps.ok || !caps.data || caps.data.createPermissionMode !== true) return null;
  const rt = await hostTool('get_session_runtime', { session_id: s.id });
  const mode = rt.ok && rt.data ? String(rt.data.permission_mode || '') : '';
  return mode === 'auto' || mode === 'bypassPermissions' ? 'auto' : null;
}
async function ensureTask(s, T, role) {
  const key = routeKey(role.route);
  if (role.task && role.task.key === key) {
    const got = await tk('get', { taskId: role.task.taskId });
    if (got.ok && got.data) { if (got.data.revision !== undefined) role.task.revision = got.data.revision; return { ok: true }; }
    if (got.code !== 'TASK_NOT_FOUND') return got;
    role.task = null;       // 那个任务被删了，重新开一个
  }
  const perm = await permFor(s);
  const make = (withPerm) => tk('create', Object.assign({ requestKey: 'ss-role-' + safeId(s.id).slice(0, 24) + '-' + role.id + '-' + (++T.seq),
    title: clip('写作现场 · ' + role.name + (s.book ? ' · ' + base(s.book) : ''), 60), route: role.route }, withPerm ? { permissionMode: perm } : {}));
  let res = await make(!!perm);
  // 宿主不让新任务沿用这边的放手程度时，退回普通权限再开一次
  if (!res.ok && perm) res = await make(false);
  if (!res.ok) return res;
  if (!res.data || !res.data.taskId) return { ok: false, code: 'FAILED', message: '任务没开成。' };
  role.task = { taskId: String(res.data.taskId), revision: res.data.revision, key };
  return { ok: true };
}
// 角色规定写在项目里：从书或任务的文件夹往上找到项目，把那份规定原样带给干活的任务
async function agentDef(s, id) {
  const seen = new Set();
  for (const start of [s.book, s.workdir]) {
    let dir = norm(start || '').replace(/\/+$/, '');
    for (let up = 0; dir && up < 5; up++, dir = dirOf(dir)) {
      if (seen.has(dir.toLowerCase()) || !/\//.test(dir)) continue;
      seen.add(dir.toLowerCase());
      for (const rel of ['/.agents/agents/' + id + '/agent.md', '/.claude/agents/' + id + '.md']) {
        try {
          const res = await nodeCall('read', { root: dir, path: dir + rel });
          if (res && !res.missing && res.text) return { root: dir, path: dir + rel, text: res.text };
        } catch { /* 这一层没有，接着往上找 */ }
      }
    }
  }
  return null;
}
function handoffMessage(s, job, def, attached) {
  const lines = ['【作者分工 · ' + job.roleName + ' #' + job.id + '】（来自「写作现场」）'];
  if (job.custom) lines.push('这一次由你担任「' + job.roleName + '」，这是作者自己加的角色，只做下面交代的事。');
  else lines.push('这一次由你担任这个项目里的「' + job.roleName + '」（' + job.role + '）。' + (def ? '角色规定在 ' + def.path + (attached ? '，全文也附在这条消息的附带资料里' : '，动手前先读它') + '；严格按它写的职责和禁区来做，不要越界。' : '只做这个角色分内的事。'));
  if (def) lines.push('项目根目录：' + def.root + '（不在你的工作目录里，规定里说的「项目根」就是它，一律按完整路径读写）');
  if (s.book) lines.push('书：《' + base(s.book) + '》，在 ' + s.book);
  if (job.file) lines.push('这一章：' + job.file);
  lines.push('交代：' + job.text);
  lines.push('做完回报：调用插件 ' + PLUGIN + ' 的 report_handoff，id 填 "' + job.id + '"，status 填 done（做完了）/ blocked（卡住了，要作者定），note 写结论。作者会在「写作现场」的分工页看到；没交代的事不要顺手做。');
  return lines.join('\n');
}
// 协同：不另开独立任务，交给这个任务里的助手，由它在本任务下起一个协同成员来干
function orcaBrief(s, job, role, def) {
  const r = role.route || {};
  const model = [r.model ? '模型 ' + r.model : '', r.modelGroup ? '模型组 ' + r.modelGroup : '', r.agentKind ? '引擎 ' + r.agentKind : '', r.providerId ? '来源 ' + r.providerId : '', r.effort ? '思考强度 ' + r.effort : '', r.fastMode ? 'Fast' : ''].filter(Boolean).join('，');
  const lines = ['【作者分工 · 协同 · ' + job.roleName + ' #' + job.id + '】（来自「写作现场」）'];
  lines.push('作者在「写作现场」的分工页点了「交给 TA」。这件活不由你自己做，也不要另开独立任务：请用 cindy_orca 在当前任务下安排一位协同成员来做。');
  lines.push('1. 没有协同团队就先建一个；已经有名叫「' + job.roleName + '」的协同成员就接着用它，没有才新建，名字就叫「' + job.roleName + '」。');
  lines.push('2. 这位成员用作者在分工页选定的模型（' + (job.model || '未标明') + '）：' + (model || '按分工页显示的名字选') + '。引擎和来源都写明时以它们为准（模型组只作参考）。先用 cindy_orca 的模型清单对到同一个再建；对不上就停下告诉作者，不要自己换别的模型。');
  lines.push('3. 把下面「给协同成员的话」原样交给它，不要改写、不要加料。');
  lines.push('4. 它做完会自己回报到分工页；你只需在它卡住或需要作者定夺时转告作者。');
  lines.push('—— 给协同成员的话 ——');
  lines.push(handoffMessage(s, job, def, false));
  return lines.join('\n');
}
async function teamSend(s, role, text, file, viaTool) {
  const T = teamOf(s);
  const job = { id: 'T' + (++T.seq) + now().toString(36).slice(-3), role: role.id, roleName: role.name, custom: !!role.custom || undefined, model: routeLabel(role.route), target: '', runId: '', runState: '',
    file, where: file ? chapterName(file) : '', text, at: now(), state: 'sending', reply: '', preview: '', error: '', from: s.id };
  T.jobs.push(job);
  if (T.jobs.length > 60) T.jobs.splice(0, T.jobs.length - 60);
  emit(s);
  // 协同交接：消息送到这个任务，由这里的助手起协同成员；作者在对话里点名时（viaTool）直接把话回给它
  job.orca = true;
  const def = role.custom ? null : await agentDef(s, role.id);
  job.brief = orcaBrief(s, job, role, def);
  let res = viaTool ? { ok: true } : await hostTool('send_to_session', { target_session_id: s.id, message: job.brief });
  if (!res.ok) res = { ok: false, code: /PERMISSION_DENIED/.test(String(res.message || '')) ? 'NO_HANDOFF' : '', message: res.message || '没能把这件活送到当前任务' };
  if (res.ok) job.state = 'sent';
  else { job.state = 'failed'; job.error = failText(res); }
  feed(s, 'you', res.ok ? '把' + (job.where ? '《' + job.where + '》' : '一件活') + '交给了「' + role.name + '」（' + job.model + '，协同）' : '交给「' + role.name + '」没送出去');
  saveTeams(T);
  emit(s);
  if (res.ok) setTimeout(() => refreshTeam(s), 1500);
}
// 对方没单独回报就停下了：把它最后说的话拿回来
async function lastWords(job, run) {
  const page = await tk('readMessages', { taskId: job.target, limit: 20 });
  if (!page.ok || !page.data) return '';
  const list = page.data.messages || page.data.items || (Array.isArray(page.data) ? page.data : []);
  const textOf = (m) => (typeof m.text === 'string' ? m.text : typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((c) => (c && c.text) || '').join('') : '');
  const hit = (run.outputMessageId && list.find((m) => m && m.id === run.outputMessageId)) || list.filter((m) => m && /assistant|agent/.test(String(m.role || m.type || ''))).pop();
  return hit ? clip(textOf(hit), 1200) : '';
}
async function refreshTeam(s) {
  const T = teamOf(s);
  if (!T || s.teamBusy) return;
  s.teamBusy = true;
  let changed = false;
  try {
    for (const job of T.jobs) {
      if (job.state !== 'sent' || !job.runId || now() - (job.polledAt || 0) < 3500) continue;
      job.polledAt = now();
      const got = await tk('getRun', { runId: job.runId });
      if (!got.ok || !got.data || job.state !== 'sent') continue;
      const run = got.data, status = String(run.status || '');
      const preview = run.preview && run.preview.text ? clip(String(run.preview.text).slice(-400), 220) : '';
      const runState = /wait|permission|question/i.test(status) ? 'waiting' : 'running';
      if (preview !== job.preview || runState !== job.runState) { job.preview = preview; job.runState = runState; changed = true; }
      if (/complet|finish|succe|done/i.test(status)) {
        // 正常应该由对方调用 report_handoff；没调就按它最后说的话收尾
        const words = await lastWords(job, run);
        if (job.state === 'sent') { job.state = 'done'; job.reply = words; job.unreported = true; job.preview = ''; job.doneAt = now(); changed = true; saveTeams(T); feed(s, 'agent', '「' + job.roleName + '」停下了' + (words ? '：' + clip(words, 40) : '')); }
      } else if (/fail|error|cancel|interrupt/i.test(status)) {
        job.state = 'failed'; job.preview = ''; job.error = clip((run.error && (run.error.message || run.error)) || '这一轮没跑完，可以再交一次。', 160); changed = true; saveTeams(T);
      }
    }
  } catch (error) { note('team-error', String(error && error.message || error)); }
  s.teamBusy = false;
  if (changed) emit(s);
}
async function teamAct(s, m) {
  await teamsReady();
  const T = teamOf(s);
  if (!T) return;
  if (m.type === 'team-open' || m.type === 'team-tick') { if (m.type === 'team-open') await applyDefaults(s); await refreshTeam(s); if (m.type === 'team-open') emit(s); return; }
  if (m.type === 'team-reset') {
    // 改回项目默认的模型
    const role = T.roles.find((r) => r.id === m.id);
    if (!role || role.custom) return;
    role.auto = true; role.route = null;
    await applyDefaults(s);
    saveTeams(T); emit(s);
    return;
  }
  if (m.type === 'team-add') {
    if (T.roles.length >= ROLES.length + 8) { say(s, '自己加的角色最多 8 个。'); return; }
    T.roles.push({ id: 'r' + (++T.seq), custom: true, name: '新角色', brief: '', route: null, task: null });
  } else if (m.type === 'team-del') {
    // 项目里联动好的那 7 个删不掉
    const role = T.roles.find((r) => r.id === m.id);
    if (!role || !role.custom) return;
    T.roles = T.roles.filter((r) => r !== role);
  } else if (m.type === 'team-role' || m.type === 'team-pick') {
    // 固定角色能改的只有模型；自己加的还能改名字和固定交代
    const role = T.roles.find((r) => r.id === m.id);
    const p = m.patch || {};
    if (!role) return;
    if (m.type === 'team-pick') {
      // 页面自己调不出选择器时，由后台请 Cindy 打开
      if (typeof cindy.pickModel !== 'function') { say(s, '这个版本的 Cindy 调不出模型选择器，请先更新 Cindy。'); return; }
      const picked = await cindy.pickModel(role.route ? { initial: role.route } : {});
      if (!picked || !picked.ok) { if (picked && picked.errorCode && picked.errorCode !== 'CANCELLED') say(s, '没选成：' + (picked.message || picked.errorCode)); return; }
      p.route = picked.route;
    }
    if (role.custom && typeof p.name === 'string') role.name = clip(p.name, 16) || role.name;
    if (role.custom && typeof p.brief === 'string') role.brief = p.brief.trim().slice(0, 2000);
    if (p.route !== undefined) { role.route = cleanRoute(p.route); role.auto = false; }
  } else if (m.type === 'team-send') {
    const role = T.roles.find((r) => r.id === m.id);
    if (!role) return;
    if (!role.route) { say(s, '先给「' + role.name + '」选一个模型。'); return; }
    const extra = String(m.extra || '').trim().slice(0, 4000);
    let text = extra || '按你这个角色的职责，处理上面这一章。';
    if (role.custom) {
      text = role.brief && extra ? role.brief + '\n这次另外交代：' + extra : (role.brief || extra);
      if (!text) { say(s, '先写一句要「' + role.name + '」做什么。'); return; }
    }
    await teamSend(s, role, text, norm(m.path || (s.doc ? s.doc.path : '')));
    return;
  } else if (m.type === 'team-job') {
    const job = T.jobs.find((j) => j.id === m.id);
    if (!job) return;
    if (m.act === 'close') job.state = 'closed';
    else if (m.act === 'again') {
      const role = T.roles.find((r) => r.id === job.role);
      if (!role || !role.route) { say(s, '「' + job.roleName + '」现在没选模型。'); return; }
      job.state = 'closed';
      await teamSend(s, role, job.text, job.file);
      return;
    }
  } else return;
  saveTeams(T);
  emit(s);
}
// 干活的任务来回报：按编号找到那件活，告诉排了这份分工的页面
function findJob(id, caller) {
  let hit = null;
  for (const k of Object.keys(teamsObj || {})) for (const j of teamsObj[k].jobs) {
    if (j.id !== id) continue;
    if (j.target === caller) return { T: teamsObj[k], job: j };
    hit = hit || { T: teamsObj[k], job: j };
  }
  return hit;
}

// ── 文档页：作者自己挑一篇稿子，整篇改，保存时留旧版 ──
async function docsAct(s, m) {
  const back = (type, extra) => bus.postMessage(Object.assign({ to: 'page', type, session: s.id }, extra || {}));
  if (!s.workdir) { back('docs-list', { known: false, files: [] }); return; }
  const root = s.workdir;
  const path = m.path ? norm(m.path) : '';
  const agentBusy = () => s.running || now() - s.lastAgentAt < 20000;
  try {
    if (m.type === 'docs-list') {
      const res = await nodeCall('files', { root });
      back('docs-list', { known: true, root, full: !!res.full, dirs: res.dirs || [], files: res.files.map((f) => ({ path: norm(f.path), rel: f.rel, size: f.size, mtime: f.mtime })) });
    } else if (m.type === 'docs-open') {
      const res = await nodeCall('read', { root, path });
      if (res.missing) { back('docs-file', { path, missing: true }); return; }
      const v = await nodeCall('versions', { root, path });
      back('docs-file', { path, text: res.text, mtime: res.mtime, versions: v.versions });
    } else if (m.type === 'docs-stat') {
      const res = await nodeCall('stat', { root, paths: [path] });
      back('docs-stat', { path, mtime: res.mtimes[path] || 0, agent: agentBusy() });
    } else if (m.type === 'docs-save') {
      (s.mine || (s.mine = {}))[docKey(path)] = now();
      const res = await nodeCall('save', { root, path, text: String(m.text ?? ''), mtime: m.mtime, force: !!m.force });
      if (!res.ok) { back('docs-saved', { path, ok: false, reason: res.reason, mtime: res.mtime || 0, agent: agentBusy() }); return; }
      back('docs-saved', { path, ok: true, same: !!res.same, mtime: res.mtime, versions: res.versions });
      if (!res.same) { feed(s, 'you', '亲手改了《' + chapterName(path) + '》，上一版已留底'); rescanSoon(s, 80, 'docs-save'); emit(s); }
    } else if (m.type === 'docs-new') {
      const res = await nodeCall('create', { root, dir: String(m.dir || ''), name: String(m.name || '') });
      if (!res.ok) { back('docs-created', { ok: false, reason: res.reason, path: res.path ? norm(res.path) : '' }); return; }
      (s.mine || (s.mine = {}))[docKey(res.path)] = now();
      back('docs-created', { ok: true, path: norm(res.path), rel: res.rel });
      feed(s, 'you', '新建了《' + chapterName(norm(res.path)) + '》'); rescanSoon(s, 80, 'docs-new'); emit(s);
    } else if (m.type === 'docs-restore') {
      (s.mine || (s.mine = {}))[docKey(path)] = now();
      const res = await nodeCall('restore', { root, path, version: String(m.version || '') });
      if (!res.ok) { back('docs-restored', { path, ok: false }); return; }
      back('docs-restored', { path, ok: true, text: res.text, mtime: res.mtime, versions: res.versions });
      feed(s, 'you', '把《' + chapterName(path) + '》撤回到了旧版'); rescanSoon(s, 80, 'docs-restore'); emit(s);
    }
  } catch (error) {
    back('docs-error', { path, text: String(error && error.message || error) });
  }
}

// ── 页面来的消息 ──
async function resolveWorkdir(s) {
  if (s.workdir) return;
  try {
    const res = await hostTool('get_session_runtime', { session_id: s.id });
    const dir = res.ok && res.data && (res.data.working_dir || res.data.workingDir || res.data.workdir);
    if (dir) await adoptWorkdir(s, dir);
  } catch { /* 拿不到就等别的线索 */ }
}
bus.onmessage = async (event) => {
  const m = event.data;
  if (!m || m.to !== 'brain' || !m.session) return;
  const s = await ready(sess(m.session));
  s.lastSeen = now();
  if (typeof m.busy === 'boolean') s.busy = m.busy;   // 作者正在提要求或亲手改
  try {
    if (m.type === 'hello') {
      await resolveWorkdir(s);
      syncRunning(s);
      if (s.workdir) { if (!s.books.length) await refreshBooks(s); await rescan(s, 'hello'); }
      emit(s); pushLore(s);
    } else if (m.type === 'ping') {
      /* 只续活 */
    } else if (m.type === 'pick-folder') {
      const picked = await cindy.pick({ mode: 'directory', title: '选择书稿所在的文件夹' });
      if (picked && picked.ok && picked.path) { await adoptWorkdir(s, picked.path); pushLore(s); }
      else if (picked && !picked.ok && picked.errorCode !== 'CANCELLED') bus.postMessage({ to: 'page', type: 'toast', session: s.id, text: '没能选文件夹：' + (picked.message || '') });
      emit(s);
    } else if (m.type === 'pick-book') {
      if (s.books.some((b) => same(b.dir, m.dir))) { setDoc(s, null); s.book = norm(m.dir); s.last = ''; s.chapters = []; await rescan(s, 'book'); pushLore(s); }
    } else if (m.type === 'open-chapter') {
      await openDoc(s, m.path, { follow: false }); emit(s);
    } else if (m.type === 'note-new') await newNote(s, m);
    else if (m.type === 'note-act') await noteAct(s, m);
    else if (m.type === 'stop') await stopToggle(s, !!m.on);
    else if (m.type === 'author-edit') await authorEdit(s, m);
    else if (m.type === 'unlock') {
      if (s.doc && (!m.path || same(s.doc.path, m.path))) s.doc.locked = s.doc.locked.filter((t) => t !== m.text);
      else if (m.path) lockIn(s, m.path, [], [m.text]);
      emit(s);
    }
    else if (String(m.type).startsWith('docs-')) await docsAct(s, m);
    else if (String(m.type).startsWith('team-')) await teamAct(s, m);
    else if (m.type === 'change-ok') { if (s.doc) { for (const c of s.doc.changes) if (c.id === m.id) c.state = 'ok'; emit(s); } }
    else if (m.type === 'lore-ask') {
      const text = '【作者请求 · 整理设定图】（来自「写作现场」）请读这本书（' + (s.book ? base(s.book) : '当前这本') + '）的大纲、卷纲、设定和追踪记录，把人物、关系、势力、境界、地点、伏笔整理成设定图：先调用插件 ' + PLUGIN + ' 的 get_lore 看格式，再用 set_lore 写进去。只写文档里有依据的内容，拿不准的留空。';
      const n = { state: 'held' };
      const how = await deliver(s, n, text);
      const ok = how === 'sent' || await sendNow(s, n, text);
      feed(s, 'you', ok ? '请助手整理设定图' : '没送出去，稍后再试');
      emit(s);
    }
  } catch (error) {
    note('page-error', String(error && error.stack || error));
    bus.postMessage({ to: 'page', type: 'toast', session: s.id, text: '出了点问题：' + String(error && error.message || error) });
  }
};

// ── 宿主来的消息 ──
function done(msg, result) { return cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result }); }
function bad(msg, code, message) { return cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, errorCode: code, message }); }
const openNotes = (s) => s.notes.filter((n) => ['held', 'sent'].includes(n.state) && n.kind !== 'lock');
const noteView = (s, n) => ({ id: n.id, kind: KIND_NAME[n.kind], where: n.file ? relPath(s, n.file) : n.where, quote: n.quoteFull || n.quote, ask: n.text, always: n.always || undefined });

async function onToolCall(msg) {
  const args = msg.args || {};
  const ctx = args.session_context || {};
  if (!ctx.session_id) return bad(msg, 'NO_TASK', '这个工具要在写作任务里调用。');
  const s = await ready(sess(ctx.session_id));
  if (ctx.workdir && ctx.workdir_is_local && !s.workdir) await adoptWorkdir(s, ctx.workdir);
  if (!ctx.workdir_is_local && !s.workdir) return bad(msg, 'REMOTE_TASK', '书稿在另一台电脑上，写作现场目前只支持本机的书稿。');
  if (msg.tool === 'open_studio') {
    if (Number(args.target_chars) > 0) s.goal = Math.round(Number(args.target_chars));
    if (args.book_folder) await adoptWorkdir(s, norm(String(args.book_folder)));
    let opened = { ok: false };
    try { opened = await cindy.taskView({ sessionId: ctx.session_id }); } catch (error) { opened = { ok: false, message: String(error.message || error) }; }
    await rescan(s, 'open');
    return done(msg, { opened: !!opened.ok, message: opened.ok ? '已在任务右侧打开「写作现场」。' : '没能自动打开：' + (opened.message || opened.errorCode || '') + '。作者可以在任务右侧栏的「+」里手动打开「写作现场」。',
      book: s.book ? base(s.book) : null, chapters: s.chapters.length, pending_interventions: openNotes(s).map((n) => noteView(s, n)) });
  }
  if (msg.tool === 'list_interventions') {
    return done(msg, { stop_requested: s.stop, interventions: openNotes(s).map((n) => noteView(s, n)),
      locked_paragraphs: allLocks(s), rule: '指定修改先改再续写；批注本章写完后处理；上锁的段落不要动；处理完逐条用 resolve_intervention 回报。' });
  }
  if (msg.tool === 'resolve_intervention') {
    const n = s.notes.find((x) => x.id === String(args.id || '').replace(/^#/, ''));
    if (!n) return bad(msg, 'NOT_FOUND', '没有这个编号的介入。先用 list_interventions 看现有的编号。');
    const status = String(args.status || 'done');
    n.reply = String(args.note || '').slice(0, 600);
    if (args.before && args.after) { n.before = String(args.before).trim(); n.after = String(args.after).trim(); }
    n.state = status === 'needs_decision' ? 'ask' : status === 'declined' ? 'declined' : (n.kind === 'note' && !n.after ? 'closed' : 'done');
    if (n.state === 'closed') n.result = '已处理';
    n.error = '';
    feed(s, 'agent', (n.state === 'ask' ? '有一条介入要你定夺' : n.state === 'declined' ? '有一条介入没改，说明了原因' : '处理完一条' + KIND_NAME[n.kind]) + (n.reply ? '：' + clip(n.reply, 40) : ''));
    emit(s);
    return done(msg, { ok: true, remaining: openNotes(s).length });
  }
  if (msg.tool === 'hand_off') {
    // 作者在对话里点了名：按分工页上给这个角色设的模型交出去，和在页面上点「交给 TA」是同一条路
    await teamsReady();
    const T = teamOf(s);
    if (!T) return bad(msg, 'FAILED', '分工还没准备好，稍后再试。');
    await applyDefaults(s);
    const want = String(args.role || '').trim();
    const role = T.roles.find((r) => r.id === want || r.name === want);
    if (!role) return bad(msg, 'NOT_FOUND', '分工里没有「' + want + '」。现有：' + T.roles.map((r) => r.name).join('、'));
    if (!role.route) return bad(msg, 'NO_MODEL', '「' + role.name + '」还没选模型，请作者先在分工页选一个。');
    const ask = String(args.ask || '').trim().slice(0, 4000);
    if (!ask) return bad(msg, 'NO_ASK', '要写清这次交代什么。');
    await teamSend(s, role, role.custom && role.brief ? role.brief + '\n这次另外交代：' + ask : ask, norm(args.chapter || ''), true);
    const job = T.jobs[T.jobs.length - 1];
    if (!job || job.state === 'failed') return bad(msg, 'FAILED', '没送出去：' + ((job && job.error) || '原因不明'));
    return done(msg, { id: job.id, role: role.name, model: job.model, state: '已记到分工页，等你安排协同成员', next: job.brief });
  }
  if (msg.tool === 'get_team') {
    await teamsReady();
    await refreshTeam(s);
    const own = teamOf(s);
    const stateName = { sending: '正在交出去', sent: '正在做', done: '做完了', blocked: '卡住了，等作者定', failed: '没成' };
    const sentOut = own ? own.jobs.filter((j) => j.state !== 'closed').slice(-10).map((j) => ({ id: j.id, role: j.roleName, model: j.model, state: (stateName[j.state] || j.state) + (j.state === 'sent' && j.runState === 'waiting' ? '（在等确认）' : ''),
      reply: j.reply || undefined, doing: j.state === 'sent' ? j.preview || undefined : undefined, error: j.error || undefined, unreported: j.unreported || undefined })) : [];
    const mine = [], roles = [];
    for (const k of Object.keys(teamsObj || {})) {
      const T = teamsObj[k];
      const here = k === teamKey(s) && !!T.touched;
      for (const r of T.roles) { const yours = !!(r.task && r.task.taskId === s.id); if (yours || here) roles.push({ role: r.name, model: routeLabel(r.route) || '还没选模型', yours }); }
      for (const j of T.jobs) if (j.target === s.id && ['sent', 'blocked'].includes(j.state)) mine.push({ id: j.id, role: j.roleName, chapter: j.file || undefined, ask: j.text, state: j.state === 'blocked' ? '你报过卡住了，等作者定' : '还没回报' });
    }
    return done(msg, { roles, handed_to_you: mine, sent_from_here: sentOut, rule: '分工由作者在「写作现场」里排，点到谁谁才动手；只做交给你的活，做完逐件用 report_handoff 回报。' });
  }
  if (msg.tool === 'report_handoff') {
    const hit = findJob(String(args.id || '').replace(/^#/, ''), s.id);
    if (!hit) return bad(msg, 'NOT_FOUND', '没有这个编号的活。先用 get_team 看交给你的活和编号。');
    const { T, job } = hit;
    const blocked = String(args.status || 'done') === 'blocked';
    job.state = blocked ? 'blocked' : 'done';
    job.reply = String(args.note || '').slice(0, 1200);
    job.unreported = false; job.preview = ''; job.doneAt = now(); job.error = '';
    saveTeams(T);
    for (const other of sessions.values()) if (teamOf(other) === T) {
      feed(other, 'agent', '「' + job.roleName + '」' + (blocked ? '卡住了，等你定' : '做完了') + (job.reply ? '：' + clip(job.reply, 40) : ''));
      if (now() - other.lastSeen < 30000) say(other, '「' + job.roleName + '」' + (blocked ? '卡住了，去「分工」里看要你定什么。' : '做完了，结果在「分工」里。'));
      emit(other);
    }
    return done(msg, { ok: true, remaining: T.jobs.filter((j) => j.target === s.id && j.state === 'sent').length });
  }
  if (msg.tool === 'get_lore' || msg.tool === 'set_lore') {
    if (!s.books.length) await refreshBooks(s);
    let book = s.book;
    if (args.book) {
      const hit = s.books.find((b) => b.name === String(args.book));
      if (!hit) return bad(msg, 'NO_BOOK', '没找到叫「' + args.book + '」的书。现有：' + (s.books.map((b) => b.name).join('、') || '无'));
      book = hit.dir;
    }
    if (!book) return bad(msg, 'NO_BOOK', '这个任务的文件夹里还没找到书。');
    const entry = await getLore(book);
    if (msg.tool === 'get_lore') return done(msg, { book: base(book), lore: entry.lore, format: LORE_GUIDE });
    let incoming = args.lore && typeof args.lore === 'object' && Object.keys(args.lore).length ? args.lore : null;
    if (!incoming && args.file) {
      const f = String(args.file);
      const full = /^([a-zA-Z]:)?[\\/]/.test(f) ? norm(f) : norm(s.workdir + '/' + f);
      try {
        const res = await nodeCall('read', { root: s.workdir, path: full });
        if (res.missing) return bad(msg, 'NO_FILE', '没找到这个文件：' + f);
        incoming = JSON.parse(res.text);
      } catch (error) { return bad(msg, 'BAD_FILE', '读不了这个设定图文件（要放在任务文件夹里，内容是 JSON）：' + String(error.message || error)); }
    }
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return bad(msg, 'BAD_ARGS', 'lore 必须是一个对象（或用 file 给出任务文件夹里的 .json 文件）。格式：\n' + LORE_GUIDE);
    const next = args.replace ? {} : Object.assign({}, entry.lore);
    const taken = [];
    for (const key of LORE_KEYS) if (incoming[key] !== undefined) { next[key] = incoming[key]; taken.push(key); }
    if (!taken.length) return bad(msg, 'BAD_ARGS', '没有认得的栏目。格式：\n' + LORE_GUIDE);
    if (JSON.stringify(next).length > 900000) return bad(msg, 'TOO_BIG', '设定图太大了，请精简到关键内容。');
    entry.lore = next; entry.updatedAt = now(); entry.book = norm(book);
    await saveData(loreFile(book), entry);
    for (const other of sessions.values()) if (same(other.book, book)) pushLore(other);
    feed(s, 'agent', '更新了设定图（' + taken.length + ' 栏）');
    emit(s);
    return done(msg, { ok: true, book: base(book), updated: taken });
  }
  if (msg.tool === 'diagnose') {
    let probe;
    if (args.probe === 'runtime') probe = await hostTool('get_session_runtime', { session_id: s.id });
    else if (args.probe === 'tasks') probe = { tasks: tasksOk(), pickModel: typeof cindy.pickModel === 'function', capabilities: await tk('capabilities') };
    else if (args.probe === 'models') {
      const list = await loadCatalog();
      s.teamDefaultsAt = 0;
      const defs = await roleDefaults(s);
      probe = { count: list.length, sample: list.slice(0, 2).map((m) => brief(m)), agents: [...new Set(list.map((m) => m && m.agent))],
        defaults: Object.fromEntries(ROLES.map((r) => [r.id, defs[r.id] ? defs[r.id].agentKind + ' / ' + defs[r.id].providerId + ' / ' + routeLabel(defs[r.id]) : '没对上']))  };
    }
    else if (args.probe === 'newtask') {
      // 真开一个空任务再收起来，看「由插件新开任务」这条路通不通；不发消息，不花模型额度
      const via = args.role ? (await roleDefaults(s))[String(args.role)] : null;
      const made = await tk('create', Object.assign({ requestKey: 'ss-probe-' + now().toString(36), title: '写作现场 · 连通测试（可删）' }, via ? { route: via } : {}));
      const put = made.ok && made.data && made.data.taskId ? await tk('archive', { taskId: made.data.taskId }) : null;
      probe = { create: made, archive: put };
    }
    else if (args.probe === 'send') probe = await hostTool('send_to_session', { target_session_id: s.id, message: '【写作现场 · 连通测试】这是一条测试消息，说明分工页的活能送到你手上；不需要处理。' });
    else if (args.probe === 'steer') probe = await hostTool('steer_session', { session_id: s.id, message: '【写作现场 · 连通测试】这是一条测试消息，说明作者的介入能送到你手上；不需要处理。' });
    if (probe) probe = brief(probe);
    const kept = s.book ? await getLore(s.book) : null;
    const lore = kept ? Object.fromEntries(Object.keys(kept.lore).map((k) => [k, Array.isArray(kept.lore[k]) ? kept.lore[k].length : 1])) : null;
    return done(msg, { probe, seen, lore, session: { id: s.id, workdir: s.workdir, book: s.book, running: s.running, chapters: s.chapters.length, doc: s.doc && { path: s.doc.path, chars: count(s.doc.text), rev: s.doc.rev }, notes: s.notes.length, error: s.error, pageSeenAgoMs: s.lastSeen ? now() - s.lastSeen : null },
      recent: debug.slice(-Math.min(40, Number(args.limit) || 15)) });
  }
  return bad(msg, 'UNKNOWN_TOOL', '没有这个工具。');
}

cindy.onHostMessage((msg) => {
  if (!msg) return;
  if (msg.type === 'tool-call') { onToolCall(msg).catch((error) => bad(msg, 'FAILED', String(error && error.message || error))); return; }
  if (msg.type !== 'event') return;
  const data = msg.data || {};
  if (msg.name === 'did-tool-execution') { onToolEvent(data); return; }
  if (msg.name === 'did-session-switched') { if (data.sessionId && data.workdir) ready(sess(data.sessionId)).then((s) => { if (!s.workdir) return adoptWorkdir(s, data.workdir); }); return; }   // 作者选过书稿文件夹就不再跟着任务的目录变

  if (msg.name === 'did-turn-start' || msg.name === 'did-turn-end') {
    note('turn', { name: msg.name, data: brief(data) });
    if (data.sessionId && sessions.has(data.sessionId)) { const s = sess(data.sessionId); setRunning(s, msg.name === 'did-turn-start', 'turn'); if (!s.running) rescanSoon(s, 400, 'turn-end'); }
    return;
  }
  if (msg.name === 'did-task-state-changed') {
    note('state', brief(data));
    if (!data.sessionId || !sessions.has(data.sessionId)) return;
    const s = sess(data.sessionId);
    const activity = data.state && data.state.activity;
    if (activity === null) { setRunning(s, false, 'state'); rescanSoon(s, 400, 'state'); }
    else if (activity) {
      const word = JSON.stringify(activity);
      if (/completed|idle|"done"|cancel|interrupted|"error"|failed|ended/i.test(word)) { setRunning(s, false, 'state'); rescanSoon(s, 400, 'state'); }
      else if (LIVE_STATES.test(word)) setRunning(s, true, 'state');
    }
  }
});

// 页面开着的时候，隔几秒对一下盘上的内容，接住作者在别处的手改
// 助手到底在不在干活，以 Cindy 报的任务状态为准；旁听到的动作只用来抢先一步显示
async function syncRunning(s) {
  if (s.syncing || now() - (s.syncAt || 0) < 3500) return;
  s.syncing = true; s.syncAt = now();
  try {
    const res = await hostTool('get_session_runtime', { session_id: s.id });
    if (res.ok && res.data && typeof res.data.active === 'boolean') {
      const on = res.data.active === true;
      if (on !== s.running) { setRunning(s, on, 'runtime'); if (!on) rescanSoon(s, 300, 'runtime'); }
    }
  } catch { /* 查不到就沿用旁听到的 */ }
  s.syncing = false;
}
setInterval(() => {
  for (const s of sessions.values()) {
    if (now() - s.lastSeen > 30000) continue;
    syncRunning(s);
    if (!s.workdir) continue;
    if (s.doc && !s.scanning) {
      nodeCall('stat', { root: s.workdir, paths: [s.doc.path] }).then((res) => {
        const m = res.mtimes[s.doc.path] || 0;
        if (m !== s.doc.mtime || now() - s.scanAt > 20000) rescan(s, 'poll');
      }).catch(() => {});
    } else if (!s.doc && now() - s.scanAt > 6000) rescan(s, 'poll');
  }
}, 2500);

bus.postMessage({ to: 'page', type: 'brain-up' });
