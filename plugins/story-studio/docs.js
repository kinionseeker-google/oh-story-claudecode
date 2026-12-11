'use strict';
// 写作现场 · 文档页。左边挑一篇稿子，右边整篇改；保存时上一版留底，随时能撤回。
const Docs = (function () {
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (t) => String(t === undefined || t === null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const count = (t) => String(t || '').replace(/\s+/g, '').length;
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const two = (n) => String(n).padStart(2, '0');
  const stamp = (t) => { const d = new Date(t); return two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()); };
  const flat = (p) => String(p || '').split('\\').join('/').toLowerCase();
  const same = (a, b) => flat(a) === flat(b);
  const nameOf = (rel) => rel.slice(rel.lastIndexOf('/') + 1).replace(/\.(md|txt)$/i, '');
  const dirOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
  const zh = (a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true });

  let api = null;
  let known = null, root = '', files = [], dirs = [], full = false, listed = false;
  let pick = null;              // 作者点中的文件夹（新建文档默认放这里）；null=还没点过
  let making = false, creating = false;
  let cur = null;               // { path, rel, text, mtime, versions }
  let loading = '';             // 正在打开的那一篇
  let ask = null;               // 要作者拿主意的事：{ kind:'leave', to } / { kind:'changed', agent } / { kind:'gone' }
  let stale = false, agentOn = false, saving = false;
  let q = '';
  const opened = {};            // 展开的文件夹

  const area = () => $('#dText');
  const dirty = () => !!(cur && area() && area().value !== cur.text);
  const visible = () => document.body.dataset.view === 'docs';

  // ── 左边：稿子列表 ──
  function drawList() {
    const box = $('#dList');
    if (known === false) { box.innerHTML = `<p class='hint'>还不知道稿子在哪个文件夹。</p><button class='btn go' data-a='folder'>选择书稿文件夹</button>`; $('#dRoot').textContent = ''; return; }
    if (!listed) { box.innerHTML = `<p class='hint'>正在找稿子…</p>`; return; }
    $('#dRoot').textContent = root;
    const key = q.trim().toLowerCase();
    const hit = key ? files.filter((f) => f.rel.toLowerCase().includes(key)) : files;
    if (!files.length) { box.innerHTML = `<p class='hint'>这个文件夹里没有 .md 或 .txt 的稿子。点上面的「新建文档」可以建第一篇。</p>`; return; }
    if (!hit.length) { box.innerHTML = `<p class='hint'>没有名字里带「${esc(q.trim())}」的稿子。</p>`; return; }
    const groups = new Map();
    hit.forEach((f) => { const d = dirOf(f.rel); if (!groups.has(d)) groups.set(d, []); groups.get(d).push(f); });
    const dirs = [...groups.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : zh(a, b)));
    const curDir = cur ? dirOf(cur.rel) : null;
    let h = '';
    for (const d of dirs) {
      const list = groups.get(d).sort((a, b) => zh(a.rel, b.rel));
      const open = !!key || dirs.length <= 2 || opened[d] === true || (opened[d] === undefined && (d === curDir || d === ''));
      h += `<details data-d='${esc(d)}'${open ? ' open' : ''}${pick === d ? " class='pick'" : ''}><summary><span>${esc(d || '这个文件夹')}</span><small>${list.length}</small><button type='button' data-new='${esc(d)}' title='在这个文件夹里新建文档' aria-label='在${esc(d || '这个文件夹')}里新建文档'>＋</button></summary><ul>`;
      h += list.map((f) => `<li data-p='${esc(f.path)}' class='${cur && same(cur.path, f.path) ? 'cur' : ''}'><span>${esc(nameOf(f.rel))}</span>${cur && same(cur.path, f.path) && dirty() ? `<i title='有改动没保存'>●</i>` : ''}</li>`).join('');
      h += `</ul></details>`;
    }
    if (full) h += `<p class='hint'>稿子太多，只列了前 4000 篇。用上面的框按名字找。</p>`;
    box.innerHTML = h;
  }

  // ── 右边：整篇编辑 ──
  function drawHead() {
    const has = !!cur;
    $('#dEmpty').hidden = has || !!loading;
    $('#dEdit').hidden = !has;
    if (!has) { $('#dEmpty').innerHTML = known === false ? `<b>还不知道稿子在哪</b>先选一下书稿所在的文件夹。` : `<b>从左边挑一篇稿子</b>正文、大纲、卷纲、设定都可以直接在这里改。<br>每次保存，上一版都会留底，改错了能撤回。`; return; }
    $('#dName').textContent = nameOf(cur.rel);
    $('#dRel').textContent = cur.rel;
    const d = dirty();
    const st = $('#dState');
    st.className = 'dstate' + (stale || agentOn ? ' warn' : d ? ' edit' : '');
    st.textContent = saving ? '正在保存…' : stale ? '这篇稿子刚在别处被改过' : agentOn && d ? '助手正在动笔，保存前留意' : d ? '有改动没保存' : agentOn ? '助手正在动笔' : '已保存';
    $('#dCount').textContent = fmt(count(area().value)) + ' 字';
    $('#dSave').disabled = !d || saving;
    const vs = cur.versions || [];
    const sel = $('#dVer');
    const keep = sel.value;
    sel.innerHTML = vs.length ? vs.map((v, i) => `<option value='${esc(v.id)}'>${stamp(v.at)}${i === 0 ? '（上一版）' : ''}</option>`).join('') : `<option value=''>还没有旧版</option>`;
    if (vs.some((v) => v.id === keep)) sel.value = keep;
    sel.disabled = !vs.length;
    $('#dBack').disabled = !vs.length || saving;
  }
  function drawAsk() {
    const bar = $('#dAsk');
    if (!ask) { bar.hidden = true; return; }
    let h = '';
    if (ask.kind === 'leave') h = `<span>《${esc(nameOf(cur.rel))}》还有改动没保存。</span><button class='btn primary' data-a='leave-save'>保存后再打开</button><button class='btn' data-a='leave-drop'>不保存，直接打开</button><button class='btn' data-a='ask-close'>留在这篇</button>`;
    else if (ask.kind === 'changed') h = `<span>这篇稿子在你打开之后被${ask.agent ? '助手' : '别处'}改过，没有直接保存。</span><button class='btn primary' data-a='force'>用我的这一版</button><button class='btn' data-a='reload'>放弃我的，读最新的</button><button class='btn' data-a='ask-close'>先不动</button><small>选「用我的这一版」时，盘上那一版会留进旧版，能撤回。</small>`;
    else if (ask.kind === 'gone') h = `<span>这篇稿子现在不在了（可能被移走或改了名）。</span><button class='btn' data-a='relist'>重新找稿子</button>`;
    else if (ask.kind === 'back') h = `<span>手上还有改动没保存，撤回会把它丢掉。</span><button class='btn primary' data-a='back-go'>丢掉改动，撤回</button><button class='btn' data-a='ask-close'>先不撤</button>`;
    bar.innerHTML = h; bar.hidden = false;
  }
  // ── 新建文档：选好放哪个文件夹、填个名字，建好就在那个文件夹里 ──
  const dirLabel = (d) => (d ? d : '书稿文件夹（最外层）');
  function defaultDir() { return pick !== null ? pick : cur ? dirOf(cur.rel) : ''; }
  function allDirs() {
    const set = new Set(['']);
    dirs.forEach((d) => set.add(d));
    files.forEach((f) => set.add(dirOf(f.rel)));
    return [...set].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : zh(a, b)));
  }
  function drawNew() {
    const box = $('#dNewBox');
    box.hidden = !making;
    $('#dNew').disabled = known === false || !listed || making;
    if (!making) return;
    const sel = $('#dNewDir');
    const want = sel.dataset.want !== undefined ? sel.dataset.want : defaultDir();
    const list = allDirs();
    sel.innerHTML = list.map((d) => `<option value='${esc(d)}'>${esc(dirLabel(d))}</option>`).join('');
    sel.value = list.includes(want) ? want : '';
    $('#dNewGo').disabled = creating;
    $('#dNewGo').textContent = creating ? '正在建…' : '建好并打开';
  }
  function newMsg(t) { const p = $('#dNewMsg'); p.textContent = t || ''; p.hidden = !t; }
  function startNew(dir) {
    if (known === false || !listed) return;
    making = true; creating = false; newMsg('');
    $('#dNewDir').dataset.want = dir !== undefined ? dir : defaultDir();
    drawNew();
    $('#dNewName').value = '';
    $('#dNewName').focus();
  }
  function stopNew() { making = false; creating = false; delete $('#dNewDir').dataset.want; newMsg(''); drawNew(); }
  function goNew() {
    if (creating) return;
    const name = $('#dNewName').value.trim();
    if (!name) { newMsg('先填个名字。'); $('#dNewName').focus(); return; }
    if (/[\\/<>:"|?*]/.test(name)) { newMsg('名字里不能有 \\ / : * ? " < > | 这些符号。'); return; }
    creating = true; newMsg('');
    $('#dNewDir').dataset.want = $('#dNewDir').value;
    api.post('docs-new', { dir: $('#dNewDir').value, name });
    drawNew();
  }

  function draw() { drawList(); drawHead(); drawAsk(); drawNew(); }

  function load(path) { loading = path; ask = null; api.post('docs-open', { path }); drawHead(); drawAsk(); }
  function open(path) {
    if (cur && same(cur.path, path)) return;
    if (dirty()) { ask = { kind: 'leave', to: path }; drawAsk(); return; }
    load(path);
  }
  function save(force) {
    if (!cur || saving) return;
    if (!force && !dirty()) return;
    saving = true; ask = null;
    api.post('docs-save', { path: cur.path, text: area().value, mtime: cur.mtime, force: !!force });
    drawHead(); drawAsk();
  }
  function relist() { listed = false; drawList(); api.post('docs-list'); }

  function on(m) {
    if (m.type === 'docs-list') {
      known = m.known !== false; root = m.root || ''; files = m.files || []; dirs = m.dirs || []; full = !!m.full; listed = true;
      if (cur) { const f = files.find((x) => same(x.path, cur.path)); if (f) cur.rel = f.rel; }
      draw();
    } else if (m.type === 'docs-file') {
      if (loading && !same(loading, m.path) && !(cur && same(cur.path, m.path))) return;
      loading = '';
      if (m.missing) { ask = { kind: 'gone' }; draw(); return; }
      const f = files.find((x) => same(x.path, m.path));
      const keepScroll = cur && same(cur.path, m.path) ? area().scrollTop : 0;
      cur = { path: m.path, rel: f ? f.rel : m.path, text: m.text.replace(/\r\n/g, '\n'), mtime: m.mtime, versions: m.versions || [] };
      area().value = cur.text; area().scrollTop = keepScroll;
      stale = false; ask = null; saving = false;
      document.querySelector('.docs').classList.add('reading');
      draw();
    } else if (m.type === 'docs-stat') {
      if (!cur || !same(cur.path, m.path)) return;
      agentOn = !!m.agent;
      if (m.mtime && m.mtime !== cur.mtime && !saving) {
        if (!dirty()) { api.post('docs-open', { path: cur.path }); return; }   // 手上没改动，直接跟上最新的
        stale = true;
      } else if (!m.mtime) { if (!ask) ask = { kind: 'gone' }; }
      drawHead(); drawAsk();
    } else if (m.type === 'docs-saved') {
      if (!cur || !same(cur.path, m.path)) return;
      saving = false;
      if (!m.ok) { ask = m.reason === 'missing' ? { kind: 'gone' } : { kind: 'changed', agent: !!m.agent }; draw(); return; }
      const next = ask && ask.kind === 'leave' ? ask.to : (pendingOpen || '');
      pendingOpen = '';
      cur.text = area().value; cur.mtime = m.mtime; cur.versions = m.versions || cur.versions; stale = false; ask = null;
      api.toast(m.same ? '内容没变，不用保存。' : '保存好了，上一版已留底。');
      draw();
      if (next) load(next);
    } else if (m.type === 'docs-restored') {
      if (!cur || !same(cur.path, m.path)) return;
      saving = false;
      if (!m.ok) { api.toast('那一版找不到了，没撤成。'); draw(); return; }
      cur.text = m.text.replace(/\r\n/g, '\n'); cur.mtime = m.mtime; cur.versions = m.versions || []; stale = false; ask = null;
      area().value = cur.text;
      api.toast('已经撤回。撤回之前的那一版也留着，在旧版里。');
      draw();
    } else if (m.type === 'docs-created') {
      creating = false;
      if (!m.ok) { newMsg(m.reason === 'exists' ? '这个文件夹里已经有同名的文档了，换个名字。' : '没建成。'); drawNew(); return; }
      pick = dirOf(m.rel || '');
      opened[pick] = true;
      stopNew();
      api.toast('建好了：' + (m.rel || ''));
      relist();
      open(m.path);
    } else if (m.type === 'docs-error') {
      saving = false; loading = '';
      if (creating) { creating = false; newMsg(m.text || '没建成。'); drawNew(); return; }
      api.toast('没办成：' + (m.text || ''));
      draw();
    }
  }
  let pendingOpen = '';

  function init(a) {
    api = a;
    $('#dList').addEventListener('click', (e) => {
      if (e.target.closest('[data-a=folder]')) { api.post('pick-folder'); return; }
      const nb = e.target.closest('button[data-new]');
      if (nb) { e.preventDefault(); pick = nb.dataset.new; startNew(pick); drawList(); return; }
      const sm = e.target.closest('summary');
      if (sm) { pick = sm.parentElement.dataset.d; $('#dList').querySelectorAll('details').forEach((d) => d.classList.toggle('pick', d.dataset.d === pick)); return; }
      const li = e.target.closest('li[data-p]');
      if (li) { pick = dirOf((files.find((f) => same(f.path, li.dataset.p)) || { rel: '' }).rel); open(li.dataset.p); }
    });
    $('#dNew').onclick = () => startNew();
    $('#dNewGo').onclick = goNew;
    $('#dNewNo').onclick = stopNew;
    $('#dNewDir').addEventListener('change', () => { $('#dNewDir').dataset.want = $('#dNewDir').value; });
    $('#dNewName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); goNew(); } else if (e.key === 'Escape') stopNew(); });
    $('#dList').addEventListener('toggle', (e) => { const d = e.target; if (d.tagName === 'DETAILS' && !q.trim()) opened[d.dataset.d] = d.open; }, true);
    $('#dQ').addEventListener('input', () => { q = $('#dQ').value; drawList(); });
    $('#dFolder').onclick = () => { if (dirty()) { api.toast('先保存或放弃手上的改动，再换文件夹。'); return; } api.post('pick-folder'); };
    $('#dFresh').onclick = relist;
    $('#dLists').onclick = () => document.querySelector('.docs').classList.remove('reading');
    $('#dSave').onclick = () => save(false);
    $('#dBack').onclick = () => {
      if (!cur || !$('#dVer').value) return;
      if (dirty()) { ask = { kind: 'back' }; drawAsk(); return; }
      saving = true; api.post('docs-restore', { path: cur.path, version: $('#dVer').value }); drawHead();
    };
    $('#dAsk').addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]'); if (!b || !ask) return;
      const a = b.dataset.a;
      if (a === 'ask-close') { ask = null; drawAsk(); }
      else if (a === 'leave-save') { pendingOpen = ask.to; save(false); }
      else if (a === 'leave-drop') { const to = ask.to; area().value = cur.text; load(to); }
      else if (a === 'force') save(true);
      else if (a === 'reload') { area().value = cur.text; api.post('docs-open', { path: cur.path }); ask = null; drawAsk(); }
      else if (a === 'relist') { cur = null; ask = null; document.querySelector('.docs').classList.remove('reading'); relist(); draw(); }
      else if (a === 'back-go') { area().value = cur.text; ask = null; saving = true; api.post('docs-restore', { path: cur.path, version: $('#dVer').value }); draw(); }
    });
    area().addEventListener('input', () => { drawHead(); const li = $('#dList li.cur'); if (li && !li.querySelector('i') && dirty()) drawList(); });
    area().addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(false); }
      if (e.key === 'Tab') { e.preventDefault(); const t = area(); const a = t.selectionStart; t.setRangeText('　　', a, t.selectionEnd, 'end'); drawHead(); }
    });
    window.addEventListener('beforeunload', (e) => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });
    setInterval(() => { if (visible() && cur && document.visibilityState !== 'hidden') api.post('docs-stat', { path: cur.path }); }, 4000);
    draw();
  }
  // 换到文档页：列表每次都重新找一遍，新写出来的稿子才看得到
  function show() { relist(); if (cur) api.post('docs-stat', { path: cur.path }); }
  // 书稿文件夹换了：手上的稿子不属于新文件夹，收起来
  function setRoot(dir, isKnown) {
    if (known === null && !isKnown) { known = false; draw(); }
    if (flat(dir) === flat(root) && known === !!isKnown) return;
    if (root && flat(dir) !== flat(root)) { cur = null; ask = null; pick = null; making = false; creating = false; if (area()) area().value = ''; document.querySelector('.docs').classList.remove('reading'); }
    known = !!isKnown; root = dir || '';
    if (visible()) relist(); else { listed = false; draw(); }
  }
  return { init, show, on, setRoot, dirty };
})();
