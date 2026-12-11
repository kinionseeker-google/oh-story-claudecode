'use strict';
// 写作现场 · 任务页。左边进度，中间正文（实时落笔），右边助手动态与介入。
(function () {
  const PLUGIN = 'story-studio';
  const session = new URLSearchParams(location.search).get('session') || '';
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const esc = (t) => String(t === undefined || t === null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const count = (t) => String(t || '').replace(/\s+/g, '').length;
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const clock = (t) => { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const narrow = () => matchMedia('(max-width:1039px)').matches;
  const root = document.documentElement;
  const bus = new BroadcastChannel(PLUGIN);
  const flat = (p) => String(p || '').split('\\').join('/').toLowerCase();
  const sameP = (a, b) => flat(a) === flat(b);
  // 每条消息都带上「作者手上有没有活」，后台据此决定要不要把页面带到别的章
  const busyNow = () => !!(ui.editing || ui.compose || ui.replyFor || Docs.dirty());
  const post = (type, extra) => bus.postMessage(Object.assign({ to: 'brain', type, session, busy: busyNow() }, extra || {}));

  let st = null;            // 后台给的任务状态
  let loreRaw = {};
  let shown = { path: '', text: '', len: 0, key: '' };
  let anim = 0;
  let ui = { tab: 'feed', editing: null, row: null, openDiff: {}, replyFor: null, showOld: false, compose: null, picked: '' };

  // ── 深浅色：跟着 Cindy 走，也可以手动切 ──
  const hostDark = () => {
    root.style.removeProperty('color-scheme');
    const scheme = getComputedStyle(root).colorScheme || '';
    return /dark/.test(scheme) && !/light/.test(scheme) ? true : /light/.test(scheme) && !/dark/.test(scheme) ? false : matchMedia('(prefers-color-scheme: dark)').matches;
  };
  function applyTheme() {
    const manual = localStorage.getItem('studio-theme');
    const host = hostDark();
    const dark = manual === 'dark' ? true : manual === 'light' ? false : host;
    if (dark !== host) root.style.colorScheme = dark ? 'dark' : 'light';   // 手动切了，滚动条和输入框也跟着换
    const next = dark ? 'dark' : 'light';
    if (root.dataset.theme !== next) root.dataset.theme = next;
  }
  // 点一下换深浅；换回和 Cindy 一样时，重新跟着 Cindy 走
  $('#theme').onclick = () => {
    const want = root.dataset.theme === 'dark' ? 'light' : 'dark';
    if ((want === 'dark') === hostDark()) localStorage.removeItem('studio-theme'); else localStorage.setItem('studio-theme', want);
    applyTheme();
  };
  applyTheme(); setInterval(applyTheme, 1500);

  // ── 栏目切换 ──
  function view(v) {
    document.body.dataset.view = v;
    $$('.switch button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.v === v)));
    const m = v === 'lore' || v === 'team' || v === 'docs' ? v : 'text';
    $$('.mode button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.m === m)));
    if (v === 'lore') Lore.center();
    if (v === 'team') Team.show();
    if (v === 'docs') Docs.show();
  }
  $$('.mode button').forEach((b) => { b.onclick = () => view(b.dataset.m); });
  $$('.switch button').forEach((b) => { b.onclick = () => view(b.dataset.v); });
  function tab(t) { ui.tab = t; $$('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.t === t))); $('#feedP').hidden = t !== 'feed'; $('#notesP').hidden = t !== 'notes'; }
  $$('.tabs button').forEach((b) => { b.onclick = () => tab(b.dataset.t); });
  let toastTimer = 0;
  function toast(text) { const t = $('#toast'); t.textContent = text; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4200); }

  // ── 顶栏与左栏 ──
  const openNotes = () => (st ? st.notes.filter((n) => ['held', 'sent', 'done', 'ask', 'declined'].includes(n.state)) : []);
  function drawTop() {
    const d = st.doc;
    $('#crumbT').textContent = d ? d.name : (st.book ? st.book.name : '写作现场');
    $('#crumbS').textContent = st.book ? st.book.name : (st.known ? '这个文件夹里还没找到书' : '还不知道书稿在哪');
    const n = d ? count(shown.path === d.path ? d.text.slice(0, shown.len) : d.text) : 0;
    $('#wc').textContent = d ? (st.goal ? fmt(n) + ' / ' + fmt(st.goal) + ' 字' : fmt(n) + ' 字') : '';
    const pill = $('#pill'), last = d && d.strokes.length ? d.strokes[d.strokes.length - 1] : null;
    const fresh = last && Date.now() - last.t < 90000;
    pill.className = 'pill' + (st.stop ? ' paused' : st.running ? '' : ' idle');
    $('#pillT').textContent = st.stop ? (st.running ? '已叫停 · 写完手头这段就停' : '已叫停 · 等你放行') : st.running ? (fresh ? '写手正在落笔' : '助手在忙') : '助手没在写';
    const b = $('#stop');
    b.hidden = !st.known;
    b.textContent = st.stop ? '放行' : '叫停';
    b.className = 'btn ' + (st.stop ? 'go' : 'stop');
  }
  $('#stop').onclick = () => { if (st) post('stop', { on: !st.stop }); };
  function drawRail() {
    const r = $('#rail');
    if (!st.known || !st.book) { r.innerHTML = `<p class='hint'>${st.known ? '这个文件夹里还没找到书：' + esc(st.dir) + '。请选书本身那一层（里面有「正文」「大纲」这些文件夹）。' : '还不知道这个任务的书稿在哪。'}</p><button class='btn' data-act='folder'>选择书稿文件夹</button>`; return; }
    const sg = st.stages;
    let h = `<p class='h'>这一章走到哪</p><ol class='steps'>${sg.names.map((name, i) => `<li class='${i === sg.now && st.running ? 'now' : sg.seen[i] ? 'done' : ''}'>${esc(name)}</li>`).join('')}</ol>`;
    if (st.books.length > 1) h += `<select class='booksel' id='booksel' aria-label='换一本书'>${st.books.map((b) => `<option value='${esc(b.dir)}'${b.dir === st.book.dir ? ' selected' : ''}>${esc(b.name)}${b.chapters ? ' · ' + b.chapters + ' 章' : ''}</option>`).join('')}</select>`;
    h += `<p class='h'>${esc(st.book.name)} · 正文</p>`;
    const d = st.doc;
    let list = st.chapters.slice();
    if (d && !list.some((c) => sameP(c.path, d.path))) list.push({ path: d.path, name: d.name, chars: count(d.text) });
    const el = st.elsewhere;
    if (el && !list.some((c) => sameP(c.path, el.path))) list.push({ path: el.path, name: el.name, chars: 0 });
    if (!list.length) h += `<p class='hint'>还没有正文。助手开始写的时候，章节会出现在这里。</p>`;
    else h += `<ul class='ch'>${list.map((c) => {
      const cur = d && sameP(c.path, d.path);
      const away = !cur && el && sameP(c.path, el.path);
      const chars = cur ? count(d.text) : c.chars;
      let extra = '';
      if (cur) {
        if (st.goal) extra += `<div class='bar'><i style='width:${Math.min(100, chars / st.goal * 100)}%'></i></div>`;
        const strokes = d.strokes.slice(-6);
        if (strokes.length) extra += `<ul class='sc'>${strokes.map((s, i) => `<li class='${i === strokes.length - 1 && st.running && Date.now() - s.t < 90000 ? 'now' : ''}'><span>${clock(s.t)} ${s.by === 'author' ? '你改了' : '落笔'}</span><span>${s.chars >= 0 ? '+' : ''}${fmt(s.chars)} 字</span></li>`).join('')}</ul>`;
      }
      return `<li class='${cur ? 'cur' : ''}' data-path='${esc(c.path)}'><div class='t'><span>${esc(c.name)}</span><span class='tag${((cur && !el) || away) && st.running ? ' live' : ''}'>${cur ? (st.running && !el ? '在写' : '在看') : away ? (st.running ? '助手在动' : '助手动过') : ''}</span></div><div class='m'>${fmt(chars)} 字${cur && st.goal ? ' / ' + fmt(st.goal) : ''}</div>${extra}</li>`;
    }).join('')}</ul>`;
    h += `<p class='hint' title='${esc(st.dir)}'>书稿文件夹：${esc(st.dir)}</p><button class='btn' data-act='folder'>换书稿文件夹</button>`;
    r.innerHTML = h;
    const sel = $('#booksel'); if (sel) sel.onchange = () => post('pick-book', { dir: sel.value });
  }
  $('#rail').addEventListener('click', (e) => {
    if (e.target.closest('[data-act=folder]')) { post('pick-folder'); return; }
    const li = e.target.closest('li[data-path]');
    if (li && st && (!st.doc || !sameP(st.doc.path, li.dataset.path))) { closeRow(); post('open-chapter', { path: li.dataset.path }); if (narrow()) view('text'); }
  });

  // ── 正文 ──
  // 把一段里的「介入标记」和「人名」标出来
  function decorate(text, pins, names) {
    const marks = [];
    const add = (from, to, html) => { if (!marks.some((m) => from < m.to && to > m.from)) marks.push({ from, to, html }); };
    pins.forEach((p) => { const i = text.indexOf(p.q); if (i >= 0) add(i, i + p.q.length, `<mark class='pin' data-n='${esc(p.id)}'>${esc(p.q)}</mark>`); });
    names.forEach((n) => { const i = text.indexOf(n.name); if (i >= 0) add(i, i + n.name.length, `<span class='nm' data-c='${esc(n.id)}'>${esc(n.name)}</span>`); });
    marks.sort((a, b) => a.from - b.from);
    let out = '', at = 0;
    for (const m of marks) { out += esc(text.slice(at, m.from)) + m.html; at = m.to; }
    return out + esc(text.slice(at));
  }
  function buildParas(text, opts) {
    const d = st.doc, lines = text.split('\n');
    const pins = opts.plain ? [] : openNotes().filter((n) => n.scope === 'text' && n.quote && sameP(n.file, d.path) && ['held', 'sent', 'ask'].includes(n.state)).map((n) => ({ id: n.id, q: (n.quoteFull || n.quote).replace(/…$/, '') })).filter((p) => p.q.length >= 2 && p.q.length <= 200);
    const names = opts.plain ? [] : Lore.names().sort((a, b) => b.name.length - a.name.length);
    const changes = opts.plain ? [] : d.changes.filter((c) => c.state === 'new' && c.by === 'agent' && c.after);
    let html = '', first = !opts.skipTitle;
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i], t = raw.trim();
      if (!t) continue;
      const head = t.match(/^(#{1,6})\s+(.*)$/);
      if (head) { html += first ? `<h1>${esc(head[2])}</h1>` : `<h2>${esc(head[2])}</h2>`; first = false; continue; }
      first = false;
      if (/^([-*＊—─=]\s*){3,}$/.test(t)) { html += `<div class='scene'></div>`; continue; }
      const cls = ['para'];
      if (d.locked.includes(t)) cls.push('mine');
      const ch = changes.find((c) => c.after.split('\n').map((x) => x.trim()).includes(t));
      if (ch) cls.push('changed');
      if (opts.fresh) cls.push('fresh');
      html += `<p class='${cls.join(' ')}'${ch ? ` data-ch='${esc(ch.id)}'` : ''}>${decorate(t, pins, names)}</p>`;
      if (ch && ch.after.split('\n').map((x) => x.trim()).filter(Boolean).pop() === t) html += changeRow(ch);
    }
    return html;
  }
  function changeRow(ch) {
    const n = ch.note ? st.notes.find((x) => x.id === ch.note) : null;
    const open = !!ui.openDiff[ch.id];
    let h = `<div class='act' data-chrow='${esc(ch.id)}'><span>${n ? '已按你的要求改' : '助手改了这一段'}</span><button class='link' data-cx='diff'>${open ? '收起对照' : '看对照'}</button>`;
    if (n && n.state === 'done') h += `<button class='link' data-cx='accept' data-note='${esc(n.id)}'>接受</button><button class='link sub2' data-cx='redo' data-note='${esc(n.id)}'>退回重改</button><button class='link sub2' data-cx='restore' data-note='${esc(n.id)}'>恢复原文</button>`;
    else h += `<button class='link sub2' data-cx='ok'>知道了</button>`;
    h += `</div>`;
    if (open) h += diffBox(ch.before, ch.after);
    return h;
  }
  const diffBox = (before, after) => `<div class='diff'><small>原文</small>${String(before).split('\n').filter((x) => x.trim()).map((x) => `<p><del>${esc(x)}</del></p>`).join('')}<small>改后</small>${String(after).split('\n').filter((x) => x.trim()).map((x) => `<p>${esc(x)}</p>`).join('') || '<p>（删掉了）</p>'}</div>`;
  function docKey() {
    const d = st.doc;
    return [d.path, d.rev, d.locked.length, d.changes.map((c) => c.id + c.state).join(','), openNotes().map((n) => n.id + n.state).join(','), Object.keys(ui.openDiff).join(','), Lore.names().length].join('|');
  }
  function drawBlank() {
    cancelAnimationFrame(anim); anim = 0;
    shown = { path: '', text: '', len: 0, key: 'blank' + st.known + (st.book ? st.book.dir : '') + st.books.length };
    let h;
    if (!st.known) h = `<div class='blank'><b>还不知道这个任务的书稿在哪</b>选一下书稿所在的文件夹，或者在对话里让助手「打开写作现场」。<br><button class='btn go' data-act='folder'>选择书稿文件夹</button></div>`;
    else if (!st.book) h = `<div class='blank'><b>这个文件夹里还没找到书</b>写作现场会找带「正文」「大纲」「设定」的文件夹。<br><button class='btn' data-act='folder'>换一个文件夹</button></div>`;
    else h = `<div class='blank'><b>《${esc(st.book.name)}》还没有正文</b>助手开始写第一章的时候，这里会实时出现它落下的每一笔。<br>你可以选中一句话提修改，或者点一段亲手改。</div>`;
    if (st.error) h += `<p class='blank err'>${esc(st.error)}</p>`;
    $('#sheet').innerHTML = h;
  }
  function drawDoc() {
    const d = st.doc;
    if (!d) { if (shown.key !== 'blank' + st.known + (st.book ? st.book.dir : '') + st.books.length) drawBlank(); return; }
    if (ui.editing) return;                       // 作者正在亲手改，先不动正文
    const key = docKey();
    const samePath = shown.path === d.path;
    const grows = samePath && d.text.length > shown.text.length && d.text.startsWith(shown.text) && d.kind === 'append';
    const firstWrite = !samePath && d.kind === 'append' && d.from === 0 && d.text.length > 0 && Date.now() - d.at < 15000;
    if (grows || firstWrite) {
      const start = grows ? shown.len : 0;
      shown = { path: d.path, text: d.text, len: start, key };
      typeFrom(start);
      return;
    }
    if (samePath && anim) { shown.text = d.text; shown.key = key; return; }   // 还在落笔，等它落完
    if (shown.key === key) return;
    const keep = samePath ? $('#textPane').scrollTop : 0;
    shown = { path: d.path, text: d.text, len: d.text.length, key };
    closeRow();
    $('#sheet').innerHTML = withHead(d, buildParas(d.text, { skipTitle: !hasTitle(d.text) })) + (d.missing ? `<p class='hint'>这个文件现在不在了。</p>` : '') + rowHtml();
    $('#textPane').scrollTop = keep;
    if (!samePath) {
      // 刚被带到这一章：直接停在助手动过的地方
      const hot = $('#sheet .para.changed');
      if (hot) hot.scrollIntoView({ block: 'center' });
      else if (d.kind === 'append' && d.from > 0 && Date.now() - d.at < 15000) $('#textPane').scrollTop = $('#textPane').scrollHeight;
    }
  }
  const hasTitle = (text) => /^\s*#{1,6}\s+/.test(text);
  const subLine = () => `<div class='sub'>选中一句话，或点一段，就能提要求。${Lore.names().length ? '点带虚线的人名，可以查设定。' : ''}</div>`;
  // 章名在上，提示在章名下面；正文自带章名就用它的
  const withHead = (d, body) => (hasTitle(d.text) && body.includes('</h1>') ? body.replace('</h1>', '</h1>' + subLine()) : `<h1>${esc(d.name)}</h1>` + subLine() + body);
  const rowHtml = () => `<div class='act' id='prow' hidden><span id='rowN'><button class='link' id='bFix'>指定修改这一段</button><button class='link' id='bNote'>批注这一段</button><button class='link sub2' id='bOwn'>亲手改</button></span><span id='rowE' hidden>直接在上面改，改好后点<button class='link' id='bDone'>改完了</button><button class='link sub2' id='bUndo'>不改了</button></span><span id='rowL' hidden>你改过，已上锁，助手不会再动这段<button class='link sub2' id='bUnlock'>解锁</button><button class='link sub2' id='bOwn2'>再改</button></span></div>`;
  // 落笔动画：只重画正在落的那一截
  function typeFrom(start) {
    cancelAnimationFrame(anim);
    const d = st.doc, pane = $('#textPane');
    const cut = d.text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;     // 从这一段的段首开始重画
    const stick = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 160;
    closeRow();
    const headHtml = buildParas(d.text.slice(0, cut), { skipTitle: !hasTitle(d.text) });
    $('#sheet').innerHTML = (headHtml.includes('</h1>') || !hasTitle(d.text) ? `<div id='headTxt'>${withHead(d, headHtml)}</div>` : `<div id='headTxt'>${headHtml}</div>`) + `<div id='tailTxt'></div>`;
    const tail = $('#tailTxt');
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let lastT = 0;
    const step = (ts) => {
      const total = shown.text.length;
      if (reduce) shown.len = total;
      else if (ts - lastT > 32) {
        lastT = ts;
        const left = total - shown.len;
        shown.len = Math.min(total, shown.len + Math.max(1, Math.ceil(left / 240)));   // 再长也在十来秒内落完
      }
      const part = shown.text.slice(cut, shown.len);
      tail.innerHTML = buildParas(part, { skipTitle: !(cut === 0 && hasTitle(shown.text)), plain: true }).replace(/<\/p>$/, `<span class='caret'></span></p>`);
      if (stick) pane.scrollTop = pane.scrollHeight;
      drawTopCount();
      if (shown.len < shown.text.length) { anim = requestAnimationFrame(step); return; }
      anim = 0;
      setTimeout(() => { if (!anim && st && st.doc && st.doc.path === shown.path) { shown.key = ''; const top = pane.scrollTop; drawDoc(); pane.scrollTop = stick ? pane.scrollHeight : top; } }, 900);
    };
    anim = requestAnimationFrame(step);
  }
  function drawTopCount() { if (st && st.doc) { const n = count(shown.text.slice(0, shown.len)); $('#wc').textContent = st.goal ? fmt(n) + ' / ' + fmt(st.goal) + ' 字' : fmt(n) + ' 字'; } }

  // 点一段：提要求 / 亲手改
  function closeRow() { if (ui.row) ui.row.classList.remove('on'); ui.row = null; const r = $('#prow'); if (r) r.hidden = true; }
  function paintRow() {
    const p = ui.row, m = p.classList.contains('mine'), e = p.isContentEditable;
    $('#rowN').hidden = m || e; $('#rowE').hidden = !e; $('#rowL').hidden = !m || e;
  }
  const briefOf = (p) => p.textContent.trim();
  function startEdit() {
    const p = ui.row; if (!p) return;
    ui.editing = { el: p, before: p.textContent.trim(), path: st.doc.path };
    p.classList.remove('on'); p.textContent = ui.editing.before; p.contentEditable = 'plaintext-only';
    if (p.contentEditable !== 'plaintext-only') p.contentEditable = 'true';
    p.focus(); paintRow();
  }
  function endEdit(save) {
    const e = ui.editing; if (!e) return;
    const after = e.el.textContent.replace(/\n+/g, '').trim();
    e.el.contentEditable = 'false';
    ui.editing = null;
    if (save && after && after !== e.before) { post('author-edit', { before: e.before, after, path: e.path }); e.el.classList.add('mine'); }
    closeRow(); shown.key = ''; drawDoc();
  }
  $('#sheet').addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('[data-act=folder]')) { post('pick-folder'); return; }
    if (t.id === 'bFix') { compose('fix', briefOf(ui.row), 'text'); return; }
    if (t.id === 'bNote') { compose('note', briefOf(ui.row), 'text'); return; }
    if (t.id === 'bOwn' || t.id === 'bOwn2') { startEdit(); return; }
    if (t.id === 'bDone') { endEdit(true); return; }
    if (t.id === 'bUndo') { endEdit(false); return; }
    if (t.id === 'bUnlock') { post('unlock', { text: briefOf(ui.row), path: st.doc.path }); closeRow(); return; }
    const cx = t.closest('[data-cx]');
    if (cx) {
      const id = cx.closest('[data-chrow]').dataset.chrow, act = cx.dataset.cx;
      if (act === 'diff') { if (ui.openDiff[id]) delete ui.openDiff[id]; else ui.openDiff[id] = 1; drawDoc(); }
      else if (act === 'ok') post('change-ok', { id });
      else if (act === 'accept' || act === 'restore') post('note-act', { id: cx.dataset.note, act });
      else if (act === 'redo') { ui.replyFor = { id: cx.dataset.note, act: 'redo' }; tab('notes'); if (narrow()) view('side'); drawNotes(); }
      return;
    }
    if (ui.editing) return;
    const nm = t.closest('.nm');
    if (nm && getSelection().isCollapsed) { showPop(nm); return; }
    const pin = t.closest('mark.pin');
    if (pin) { tab('notes'); if (narrow()) view('side'); const c = $(`#cards .card[data-id='${pin.dataset.n}']`); if (c) { c.classList.add('flash'); c.scrollIntoView({ block: 'center' }); setTimeout(() => c.classList.remove('flash'), 1600); } return; }
    const p = t.closest('.para');
    if (!p || !getSelection().isCollapsed || anim || !$('#prow')) return;
    if (ui.row === p) { closeRow(); return; }
    closeRow(); ui.row = p; p.classList.add('on'); p.after($('#prow')); $('#prow').hidden = false; paintRow();
  });
  // 选中文字：浮出「指定修改 / 批注」
  const fl = $('#float');
  const hideF = () => { fl.style.display = 'none'; };
  document.addEventListener('selectionchange', () => {
    const s = getSelection();
    if (!s.rangeCount || s.isCollapsed) { hideF(); return; }
    const r = s.getRangeAt(0), n = r.commonAncestorContainer, el = n.nodeType === 1 ? n : n.parentElement;
    const inSheet = el && el.closest('#sheet') && (el.closest('.para') || el.id === 'sheet' || el.closest('#headTxt'));
    if (!inSheet || (el.closest('.para') && el.closest('.para').isContentEditable) || anim) { hideF(); return; }
    const t = s.toString().trim();
    if (!t) { hideF(); return; }
    ui.picked = t;
    const b = r.getBoundingClientRect();
    fl.style.display = 'flex';
    const w = fl.offsetWidth;
    fl.style.left = Math.max(8, Math.min(innerWidth - w - 8, b.left + b.width / 2 - w / 2)) + 'px';
    fl.style.top = Math.max(8, b.top - fl.offsetHeight - 8) + 'px';
  });
  $$('#float button').forEach((b) => { b.onmousedown = (e) => e.preventDefault(); b.onclick = () => { compose(b.dataset.k, ui.picked, 'text'); getSelection().removeAllRanges(); hideF(); }; });
  $('#textPane').addEventListener('scroll', () => { hideF(); $('#pop').hidden = true; });
  // 人名小卡
  const pop = $('#pop');
  function showPop(el) {
    const c = Lore.card(el.dataset.c); if (!c) return;
    pop.innerHTML = `<b>${esc(c.name)}</b><p>${esc(c.one || '')}</p>${c.now ? `<p>${esc(c.now)}</p>` : ''}<button class='btn' data-open='${esc(c.id)}'>打开角色卡</button>`;
    pop.hidden = false;
    const r = el.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(innerWidth - 258, r.left)) + 'px';
    pop.style.top = Math.max(8, Math.min(innerHeight - pop.offsetHeight - 8, r.bottom + 8)) + 'px';
  }
  document.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]');
    if (o) { pop.hidden = true; view('lore'); Lore.open(o.dataset.open); return; }
    if (!e.target.closest('.nm') && !e.target.closest('#pop')) pop.hidden = true;
  });

  // ── 右栏：助手动态 ──
  const WHO = { writer: ['写手', 'w'], agent: ['助手', 'm'], you: ['你', 'u'], sys: ['提醒', 'u'] };
  function drawFeed() {
    const held = st.notes.filter((n) => n.state === 'held').length, wait = st.notes.filter((n) => ['done', 'ask', 'declined'].includes(n.state)).length;
    $('#next').textContent = wait ? `有 ${wait} 条介入等你看。` : held ? `有 ${held} 条介入留着，助手下次开写时会先收到。` : st.running ? '助手在忙，落笔会实时出现在中间。' : '助手现在没在写。';
    $('#feed').innerHTML = st.feed.length ? st.feed.map((f) => { const w = WHO[f.who] || WHO.agent; return `<li><time>${clock(f.t)}</time><div><span class='who ${w[1]}'>${w[0]}</span> · ${esc(f.text)}</div></li>`; }).join('') : `<li><time></time><div class='hint'>助手一动笔，这里就会有记录。</div></li>`;
  }
  // ── 右栏：介入 ──
  const KIND = { fix: '指定修改', note: '批注', stop: '叫停', lock: '上锁提醒' };
  const CHIP = { held: ['wait', '待送达 · 助手没在写'], sent: ['doing', '助手处理中'], done: ['done', '已改，等你看'], ask: ['ask', '需你定夺'], declined: ['later', '没改，说明了原因'], closed: ['later', '已了结'] };
  function card(n) {
    const chip = CHIP[n.state] || CHIP.closed;
    const label = n.state === 'closed' && n.result ? n.result : chip[1];
    let h = `<div class='card' data-id='${esc(n.id)}'><div class='hd'><span>${KIND[n.kind]}${n.where ? ' · ' + esc(n.where) : ''} · ${clock(n.at)}</span><span class='chip ${chip[0]}'>${esc(label)}</span></div>`;
    if (n.quote) h += `<p class='quote'>${esc(n.quote)}</p>`;
    h += `<p class='say'>${esc(n.text)}${n.always ? '（以后都这样）' : ''}</p>`;
    if (n.reply) h += `<p class='reply'>助手：${esc(n.reply)}</p>`;
    if (n.error) h += `<p class='err'>${esc(n.error)}</p>`;
    if (n.state === 'closed') return h + `</div>`;
    if (n.before && n.after && ui.openDiff['n' + n.id]) h += diffBox(n.before, n.after);
    if (ui.replyFor && ui.replyFor.id === n.id) {
      return h + `<textarea data-reply placeholder='${ui.replyFor.act === 'redo' ? '哪里不对，想怎么改' : '你的决定'}'></textarea><div class='ops'><button class='btn primary' data-a='reply-send'>送给助手</button><button class='btn' data-a='reply-cancel'>取消</button><button class='btn' data-a='ignore'>忽略</button></div></div>`;
    }
    const ops = [];
    const diffBtn = n.before && n.after ? `<button class='btn' data-a='diff'>${ui.openDiff['n' + n.id] ? '收起对照' : '看对照'}</button>` : '';
    if (n.state === 'held') ops.push(`<button class='btn' data-a='send-now'>现在就让助手处理</button>`, `<button class='btn' data-a='drop'>撤回</button>`);
    else if (n.state === 'sent') ops.push(`<button class='btn' data-a='drop'>不用了</button>`);
    else if (n.state === 'done') ops.push(diffBtn, `<button class='btn' data-a='accept'>接受</button>`, `<button class='btn' data-a='redo'>退回重改</button>`, n.before && n.after ? `<button class='btn' data-a='restore'>恢复原文</button>` : '');
    else if (n.state === 'ask' && n.kind === 'lock') ops.push(diffBtn, `<button class='btn' data-a='restore'>恢复我的原文</button>`, `<button class='btn' data-a='accept'>就按助手改的</button>`);
    else if (n.state === 'ask') ops.push(`<button class='btn primary' data-a='decide'>我来定</button>`, `<button class='btn' data-a='accept'>算了，不改</button>`);
    else if (n.state === 'declined') ops.push(`<button class='btn' data-a='accept'>知道了</button>`, `<button class='btn' data-a='redo'>还是要改</button>`);
    // 不管走到哪一步都能忽略：作者自己手动改好了，就不必再走接受或退回
    if (!['held', 'sent'].includes(n.state)) ops.push(`<button class='btn' data-a='ignore'>忽略</button>`);
    return h + `<div class='ops'>${ops.join('')}</div></div>`;
  }
  function drawNotes() {
    const live = st.notes.filter((n) => n.state !== 'closed').sort((a, b) => b.at - a.at);
    const old = st.notes.filter((n) => n.state === 'closed').sort((a, b) => b.at - a.at).slice(0, 20);
    const keepText = $('#cards textarea[data-reply]') ? $('#cards textarea[data-reply]').value : '';
    let h = live.map(card).join('');
    if (!live.length && !old.length && $('#composer').hidden) h = `<p class='hint'>在正文里选中一句话，或点一段，就能给助手提要求：<br>「指定修改」会让它先改这里再接着写；「批注」留到这一章写完后处理。</p>`;
    if (old.length) h += `<p class='old' data-a='old'>${ui.showOld ? '收起' : '看'}已了结的 ${old.length} 条</p>` + (ui.showOld ? old.map(card).join('') : '');
    $('#cards').innerHTML = h;
    const ta = $('#cards textarea[data-reply]'); if (ta) { ta.value = keepText; ta.focus(); }
    const n = st.notes.filter((x) => ['held', 'done', 'ask', 'declined'].includes(x.state)).length;
    $('#nb').textContent = n; $('#nb').hidden = !n;
  }
  $('#cards').addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const a = b.dataset.a;
    if (a === 'old') { ui.showOld = !ui.showOld; drawNotes(); return; }
    const id = b.closest('.card').dataset.id;
    if (a === 'diff') { const k = 'n' + id; if (ui.openDiff[k]) delete ui.openDiff[k]; else ui.openDiff[k] = 1; drawNotes(); }
    else if (a === 'redo' || a === 'decide') { ui.replyFor = { id, act: a }; drawNotes(); }
    else if (a === 'reply-cancel') { ui.replyFor = null; drawNotes(); }
    else if (a === 'reply-send') { const text = $('#cards textarea[data-reply]').value.trim(); if (!text) return; post('note-act', { id, act: ui.replyFor.act, text }); ui.replyFor = null; drawNotes(); }
    else { if (a === 'ignore' && ui.replyFor && ui.replyFor.id === id) ui.replyFor = null; post('note-act', { id, act: a }); }
  });
  function compose(kind, quote, scope) {
    ui.compose = { scope: scope || 'text', quote: String(quote || ''), path: st && st.doc ? st.doc.path : '' };
    $('#cq').textContent = (scope === 'lore' ? '设定 · ' : '') + (quote.length > 160 ? quote.slice(0, 160) + '…' : quote);
    $$('input[name=kind]').forEach((r) => { r.checked = r.value === kind; });
    $('#always').checked = false; $('#composer').hidden = false;
    tab('notes');
    if (narrow()) view('side'); else if (document.body.dataset.view === 'lore') view('text');
    $('#ct').value = ''; $('#notesP').scrollTop = 0; $('#ct').focus();
    if (st) drawNotes();
  }
  $('#cancel').onclick = () => { $('#composer').hidden = true; ui.compose = null; if (st) drawNotes(); };
  $('#send').onclick = () => {
    const text = $('#ct').value.trim();
    if (!text) { $('#ct').focus(); return; }
    post('note-new', { kind: $('input[name=kind]:checked').value, quote: ui.compose.quote, scope: ui.compose.scope, path: ui.compose.path, text, always: $('#always').checked });
    $('#composer').hidden = true; ui.compose = null; closeRow();
  };
  $('#ct').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#send').click(); });

  // ── 收后台消息 ──
  function render() {
    if (!st) return;
    drawTop(); drawRail(); drawDoc(); drawFeed(); drawNotes();
    Team.set(st.team, st.doc);
    Docs.setRoot(st.dir || '', st.known);
  }
  // 全书写到第几章：看正文里最新的那一章，不看眼前翻到哪一章
  function latestNo() {
    let n = 0;
    if (!st) return n;
    st.chapters.forEach((c) => { if (c.no && c.chars > 0 && c.no > n) n = c.no; });
    if (st.doc && st.doc.no && st.doc.text && st.doc.no > n) n = st.doc.no;
    return n;
  }
  function setLore() { Lore.set(loreRaw, latestNo()); if (st && st.doc) { shown.key = ''; drawDoc(); } }
  let gotState = false;
  bus.onmessage = (e) => {
    const m = e.data;
    if (!m || m.to !== 'page') return;
    if (m.type === 'brain-up') { post('hello'); return; }
    if (m.session !== session) return;
    if (m.type === 'state') { const was = latestNo(); st = m.state; gotState = true; render(); if (latestNo() !== was) Lore.set(loreRaw, latestNo()); }
    else if (m.type === 'lore') { loreRaw = m.lore || {}; setLore(); }
    else if (m.type === 'toast') toast(m.text);
    else if (String(m.type).startsWith('docs-')) Docs.on(m);
  };
  let lastBusy = false;
  setInterval(() => { const b = busyNow(); if (b !== lastBusy) { lastBusy = b; post('busy'); } }, 300);
  Lore.init({ compose, ask: () => { post('lore-ask'); toast('已请助手整理设定图，整理好后这里会自动出现。'); } });
  Lore.set({}, 0);
  Team.init({ post, toast });
  Docs.init({ post, toast });
  async function hello() {
    if (!session) { $('#crumbS').textContent = '请从任务里打开这个页面'; return; }
    try { await fetch('/wake'); } catch { /* 叫不醒就等它自己起来 */ }
    post('hello');
  }
  hello();
  const retry = setInterval(() => { if (gotState) { clearInterval(retry); return; } hello(); }, 1500);
  setInterval(() => { if (document.visibilityState !== 'hidden') post('ping'); if (st) { drawTop(); } }, 10000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') post('hello'); });
})();
