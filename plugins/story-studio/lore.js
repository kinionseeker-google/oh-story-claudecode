'use strict';
// 写作现场 · 设定页：人物关系 / 势力 / 角色卡 / 境界 / 地点 / 伏笔。数据来自助手整理的设定图。
window.Lore = (function () {
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const esc = (t) => String(t === undefined || t === null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const arr = (v) => (Array.isArray(v) ? v : []);
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null));
  const TABS = ['graph', 'fac', 'cards', 'realm', 'place', 'fore'];
  let hooks = { compose() {}, ask() {} };
  let L = null;
  let ui = { tab: 'graph', showSec: true, selC: '', det: 'c', detName: '', selR: 0, selP: '', selF: '', scale: 'book', fsF: 'all' };
  let G = { pos: {}, regs: [], w: 760, h: 500 };

  // ── 整理数据 ──
  function build(raw, cur) {
    const d = raw || {};
    const chars = arr(d.characters).filter((c) => c && c.name).map((c, i) => Object.assign({}, c, { id: String(c.id || 'c' + i) }));
    const facs = arr(d.factions).filter((f) => f && f.name).map((f, i) => Object.assign({}, f, { id: String(f.id || 'f' + i) }));
    const places = arr(d.places).filter((p) => p && p.name).map((p, i) => Object.assign({}, p, { id: String(p.id || 'p' + i), group: p.group || '其他' }));
    const fs = arr(d.foreshadows).filter((f) => f && f.text).map((f, i) => Object.assign({}, f, { id: String(f.id || 'F' + (i + 1)), pv: num(f.plant) ? 0 : (num(f.plantVolume) || 0), plant: num(f.plant) || (num(f.plantVolume) ? 0 : 1), pays: arr(f.pays) }));
    const vols = arr(d.volumes).map((v, i) => Object.assign({ name: '第 ' + (i + 1) + ' 卷' }, typeof v === 'string' ? { name: v } : v));
    const seg = arr(d.segments).filter((s) => s && num(s.start) && num(s.end)).map((s) => Object.assign({}, s, { start: num(s.start), end: num(s.end) }));
    const realm = d.realm && arr(d.realm.steps).length ? Object.assign({}, d.realm, { steps: arr(d.realm.steps).filter((s) => s && s.name) }) : null;
    const C = {}; chars.forEach((c) => { C[c.id] = c; });
    const F = {}; facs.forEach((f) => { F[f.id] = f; });
    const rel = arr(d.relations).filter((r) => r && C[r.a] && C[r.b]);
    const flows = arr(d.flows).filter((f) => f && f.from && f.to);
    const now = Math.max(num(d.current && d.current.chapter) || 0, cur || 0);   // 设定图里记的和正文实际写到的，取靠后的
    return { chars, facs, places, fs, vols, seg, realm, C, F, rel, flows, now, empty: !chars.length && !facs.length && !places.length && !fs.length && !realm };
  }
  const query = () => $('#lq').value.trim();
  const fname = (c) => (L.F[c.faction] ? L.F[c.faction].name : (c.later ? '后几卷出场' : (c.faction || '')));
  const hit = (c, q) => !q || (c.name + (c.one || '') + (c.want || '') + fname(c)).includes(q);
  const meta = (a, b) => [a, b].filter(Boolean).join(' · ');

  // ── 时间线 ──
  const nV = () => Math.max(1, L.vols.length);
  function volRange(i) { const v = L.vols[i] || {}; const s = num(v.start), e = num(v.end); return s && e && e >= s ? [s, e] : null; }
  function volOf(ch) { for (let i = 0; i < L.vols.length; i++) { const r = volRange(i); if (r && ch >= r[0] && ch <= r[1]) return i + 1; } return 0; }
  // 现在是第几卷：先看正文写到第几章；写过了上一卷的末章、下一卷还没定章号，就算下一卷；都看不出来再看剧情分段
  function curVol() {
    const now = L.now || 0;
    const v = now ? volOf(now) : 0;
    if (v) return v;
    if (now) { for (let i = L.vols.length - 1; i >= 0; i--) { const r = volRange(i); if (r && now > r[1]) return Math.min(i + 2, nV()); } }
    if (L.seg.length) { const s = volOf(L.seg[0].start); if (s) return s; }
    return 1;
  }
  // 剧情分段是不是当前这一卷的（写到下一卷、分段还没换时不能拿旧的来用）
  const segNow = () => { if (!L.seg.length) return false; const s = volOf(L.seg[0].start); return !s || s === curVol(); };
  function volSpan() {
    if (segNow()) return [Math.min(...L.seg.map((s) => s.start)), Math.max(...L.seg.map((s) => s.end))];
    return volRange(curVol() - 1) || [1, 100];
  }
  const hasVolScale = () => segNow() || !!volRange(curVol() - 1);
  const scale = () => (ui.scale === 'vol' && hasVolScale() ? 'vol' : 'book');
  // 章号在横轴上的位置（百分比）。位置算不出来返回 null。
  function X(ch) {
    if (!ch) return null;
    if (scale() === 'vol') { const [a, b] = volSpan(); return Math.max(0, Math.min(100, (ch - a) / (b - a + 1) * 100)); }
    const v = volOf(ch);
    if (v) { const r = volRange(v - 1); return (v - 1 + (ch - r[0]) / (r[1] - r[0] + 1)) / nV() * 100; }
    const last = volRange(L.vols.length - 1);
    return last ? Math.max(0, Math.min(100, (ch - 1) / last[1] * 100)) : null;
  }
  const volMid = (v, k, n) => (v - 1 + (k + 1) / (n + 1)) / nV() * 100;
  const tpl = () => (scale() === 'book' ? `repeat(${nV()},minmax(0,1fr))` : (segNow() ? L.seg.map((s) => `minmax(0,${s.end - s.start + 1}fr)`).join(' ') : '1fr'));
  const nowLine = () => { const x = X(L.now); return x === null || !L.now ? '' : `<i class='nowl' style='left:${x}%'></i>`; };
  const lane = (label, cells, cls) => `<div class='tlr ${cls || ''}'><div class='tll'>${label}</div><div class='tlt grid' style='grid-template-columns:${tpl()}'>${cells.map((c) => `<div class='tlc' title='${esc(String(c).replace(/<[^>]+>/g, ' '))}'>${c}</div>`).join('')}${nowLine()}</div></div>`;
  function headRow() {
    if (scale() === 'book') return lane('', (L.vols.length ? L.vols : [{ name: '全书' }]).map((v, i) => `<b>第 ${i + 1} 卷</b>${esc(v.name)}`), 'hd nw');
    return lane('第几章', segNow() ? L.seg.map((s) => String(s.start)) : [String(volSpan()[0])], 'tick');
  }
  const points = (label, evs) => `<div class='tlr'><div class='tll'>${esc(label)}</div><div class='tlt'>${evs.map((e) => { const x = X(num(e.chapter)); return x === null ? '' : `<span class='tlp' style='left:${x}%' title='第 ${esc(e.chapter)} 章：${esc(e.text)}'>${esc(e.chapter)}</span>`; }).join('')}${nowLine()}</div></div>`;
  const swHtml = () => (hasVolScale() ? `<div class='ltabs'><button data-sc='book' aria-selected='${scale() === 'book'}'>全书</button><button data-sc='vol' aria-selected='${scale() === 'vol'}'>第 ${curVol()} 卷</button></div>` : '');
  const nowLegend = () => (L.now ? `<span><i class='v'></i>写到这里（第 ${L.now} 章）</span>` : '');
  const segList = () => (segNow() ? `<p class='h' style='margin-top:20px'>第 ${curVol()} 卷的 ${L.seg.length} 段</p><ol class='route'>${L.seg.map((s) => `<li><button disabled><small>第 ${s.start}–${s.end} 章${s.place ? ' · ' + esc(s.place) : ''}</small><b>${esc(s.name)}</b></button></li>`).join('')}</ol>` : '');

  // ── 境界 ──
  function realmSteps() {
    const steps = L.realm.steps.map((s, i) => ({ i, name: s.name, ch: num(s.chapter), vol: num(s.volume), note: s.note || '' }));
    steps.forEach((s) => { if (s.ch && !s.vol) s.vol = volOf(s.ch) || 0; });
    if (scale() === 'vol') {
      const [a, b] = volSpan();
      return steps.filter((s) => s.ch && s.ch <= b && (s.ch >= a || s.i === 0)).map((s) => Object.assign(s, { x: X(Math.max(a, s.ch)), sure: true }));
    }
    // 全书：章已定的按章放；只定到卷的，在这一卷剩下的位置里均分
    let lastX = 0;
    for (let v = 1; v <= nV(); v++) {
      const inVol = steps.filter((s) => s.vol === v);
      const loose = inVol.filter((s) => !s.ch || X(s.ch) === null);
      inVol.filter((s) => !loose.includes(s)).forEach((s) => { s.x = X(s.ch); s.sure = true; lastX = Math.max(lastX, s.x); });
      const from = Math.max(lastX, (v - 1) / nV() * 100), to = v / nV() * 100;
      loose.forEach((s, k) => { s.x = from + (to - from) * (k + 1) / (loose.length + 1); s.sure = false; lastX = s.x; });
    }
    const placed = steps.filter((s) => typeof s.x === 'number');
    const rest = steps.filter((s) => typeof s.x !== 'number');
    rest.forEach((s, k) => { s.x = lastX + (100 - lastX) * (k + 1) / (rest.length + 1); s.sure = false; });
    return placed.concat(rest).sort((p, q) => p.x - q.x || p.i - q.i);
  }
  function drawRealm() {
    const box = $('#lrealm');
    if (!L.realm) { box.innerHTML = blank('境界', '助手整理设定图时，会把主角的境界按全书时间线排在这里。'); return; }
    const book = scale() === 'book', H = book ? 24 : 40, vis = realmSteps();
    let st = '';
    vis.forEach((r, k) => {
      const x0 = r.x, x1 = k < vis.length - 1 ? vis[k + 1].x : 100, un = r.sure ? '' : ' un';
      st += `<i class='st${un}' style='left:${x0}%;width:${Math.max(0, x1 - x0)}%;bottom:${k * H + 22}px'></i>`;
      if (k) st += `<i class='sr${un}' style='left:${x0}%;bottom:${(k - 1) * H + 22}px;height:${H}px'></i>`;
      st += `<button class='sl${r.i === ui.selR ? ' sel' : ''}' data-rl='${r.i}' style='left:${x0}%;bottom:${k * H + 2}px'>${esc(r.name)}</button>`;
    });
    let rows = '';
    if (book) {
      arr(L.realm.lanes).forEach((ln) => { if (ln && ln.name) rows += lane(esc(ln.name), Array.from({ length: nV() }, (_, i) => esc(arr(ln.cells)[i] || ''))); });
      if (L.vols.some((v) => v.place) && !arr(L.realm.lanes).some((ln) => ln && ln.name === '在哪儿')) rows += lane('在哪儿', L.vols.map((v) => esc(v.place || '')), 'nw');
    } else arr(L.realm.events).forEach((ev) => { if (ev && ev.name) rows += points(ev.name, arr(ev.items)); });
    const anyLoose = vis.some((r) => !r.sure);
    box.innerHTML = `<div class='tbar'>${swHtml()}</div><div class='gwrap'><div class='tl'>${headRow()}<div class='tlr'><div class='tll'>${esc(L.realm.who || '主角')}的境界</div><div class='tlt' style='height:${Math.max(1, vis.length - 1) * H + 44}px'>${st}${nowLine()}</div></div>${rows}</div></div><div class='legend'><span><i></i>章已定</span>${anyLoose ? `<span><i class='d'></i>只定到卷，卷内按先后均分画</span>` : ''}${nowLegend()}<span>${book ? '点境界名看说明' : '圆圈里是章号，鼠标停上去看是什么事'}</span></div>${book ? '' : segList()}`;
  }
  // ── 地点 ──
  function drawPlace() {
    const box = $('#lplace');
    if (!L.places.length) { box.innerHTML = blank('地点', '助手整理设定图时，会把故事里的地方按区域摆在这里。'); return; }
    const q = query();
    const groups = [...new Set(L.places.map((p) => p.group))];
    const reached = (p) => p.on || arr(p.events).some((e) => num(e.chapter) && L.now && num(e.chapter) <= L.now);
    const btn = (p) => { const ok = !q || (p.name + (p.one || '') + p.group).includes(q); return `<button class='pbtn${reached(p) ? '' : ' off'}${p.id === ui.selP ? ' sel' : ''}${ok ? '' : ' dim'}' data-pl='${esc(p.id)}'><b>${esc(p.name)}</b><small>${esc(p.when || '')}</small></button>`; };
    const route = (segNow() ? L.seg : []).filter((s) => s.place);
    box.innerHTML = `<div class='map'>${groups.map((g, i) => `<div class='mreg${groups.length > 2 && i >= 2 ? ' mc' : ''}'><h4>${esc(g)}</h4><div class='mpl'>${L.places.filter((p) => p.group === g).map(btn).join('')}</div></div>`).join('')}</div><div class='legend'><span><i></i>已写到</span><span><i class='d'></i>还没写到</span><span>点一个地方，看这里发生的事和常在这里的人</span></div>${route.length ? `<p class='h' style='margin-top:20px'>第 ${curVol()} 卷的行踪</p><ol class='route'>${route.map((s) => `<li><button ${s.placeId && L.places.some((p) => p.id === s.placeId) ? `data-pl='${esc(s.placeId)}'` : 'disabled'} title='${esc(s.name)}'><small>第 ${s.start}–${s.end} 章</small><b>${esc(s.place)}</b></button></li>`).join('')}</ol>` : ''}`;
  }
  // ── 伏笔 ──
  function fsEnds(f) {
    const loose = f.pays.filter((p) => !num(p.chapter));
    return f.pays.map((p) => {
      const ch = num(p.chapter), v = num(p.volume);
      if (p.book) return [100, '全书', 0];
      if (ch) { const x = X(ch); return [x === null ? 100 : x, '第 ' + ch + ' 章', 1]; }
      if (v) return [scale() === 'book' ? volMid(v, 0, 1) : 100, '第 ' + v + ' 卷', 0];
      return [100, '未定', 0];
    }).concat(loose.length === f.pays.length && !f.pays.length ? [[100, '未定', 0]] : []);
  }
  const inVol = (f) => f.pays.length > 0 && f.pays.every((p) => { const ch = num(p.chapter); return ch && volOf(ch) === curVol(); });
  const FSF = { all: () => true, now: (f) => f.plant === (L.now || 1), v1: inVol, cross: (f) => !inVol(f), later: (f) => f.pv > curVol(), paid: (f) => f.state === 'paid' };
  // 伏笔走到哪一步：已回收 / 已埋 / 这一章要埋 / 计划中 / 后几卷才埋
  const FS_ORDER = ['now', 'planted', 'planned', 'later', 'paid'];
  const FS_WORD = { now: '这一章要埋', planted: '已埋', planned: '计划中', later: '后几卷才埋', paid: '已回收' };
  const fsState = (f) => (f.state === 'paid' ? 'paid' : f.state === 'planted' || (!f.pv && L.now && f.plant < L.now) ? 'planted' : f.pv > curVol() ? 'later' : (!f.pv && L.now && f.plant === L.now ? 'now' : 'planned'));
  const plantWord = (f) => (f.pv ? '第 ' + f.pv + ' 卷埋' : '第 ' + f.plant + ' 章埋');
  function drawFore() {
    const box = $('#lfore');
    if (!L.fs.length) { box.innerHTML = blank('伏笔', '助手整理设定图时，会把每条伏笔从埋到收画成一条线。'); return; }
    const q = query();
    const names = { all: '全部', now: '这一章要埋', v1: '本卷内收完', cross: '跨卷才收', later: '后几卷才埋', paid: '已回收' };
    const chips = Object.keys(FSF).map((k) => `<button class='pillb${ui.fsF === k ? ' on' : ''}' data-fl='${k}'>${names[k]} ${L.fs.filter(FSF[k]).length}</button>`).join('');
    const span = scale() === 'vol' ? volSpan() : null;
    const list = L.fs.filter(FSF[ui.fsF]).filter((f) => !q || f.text.includes(q)).filter((f) => (f.pv ? !span || f.pv === curVol() : !span || (f.plant >= span[0] && f.plant <= span[1])))
      .map((f) => ({ f, s: fsState(f) })).sort((x, y) => FS_ORDER.indexOf(x.s) - FS_ORDER.indexOf(y.s) || (x.f.pv || 0) - (y.f.pv || 0) || x.f.plant - y.f.plant);
    let lastS = '';
    const rows = list.map(({ f, s }) => {
      const a = f.pv ? (span ? 0 : volMid(f.pv, 0, 2)) : X(f.plant) || 0, ends = fsEnds(f).slice().sort((x, y) => x[0] - y[0]), last = ends[ends.length - 1] || [a, '', 0];
      // 标题取冒号前半句，后半句放第二行；每个收点都标上在哪收，挨得太近的只标靠后的那个
      const cut = f.text.search(/[：:]/), title = cut > 0 && cut <= 24 ? f.text.slice(0, cut) : f.text, more = cut > 0 && cut <= 24 ? f.text.slice(cut + 1).trim() : '';
      const tags = ends.map((e, i) => (i === ends.length - 1 || ends[i + 1][0] - e[0] >= 9 ? `<span class='fe' style='left:${e[0]}%'>${esc(e[1])}</span>` : '')).join('');
      const head = ui.fsF === 'all' && s !== lastS ? `<div class='fgh'>${FS_WORD[s]} · ${list.filter((x) => x.s === s).length}</div>` : '';
      lastS = s;
      return `${head}<div class='tlr fr${f.id === ui.selF ? ' sel' : ''}' data-fs='${esc(f.id)}'><div class='tll' title='${esc(f.text)}'><span class='ftag ${s}'>${FS_WORD[s]}</span><b>${esc(f.id)} ${esc(title)}</b>${more ? `<small>${esc(more)}</small>` : ''}<em>${plantWord(f)} → ${ends.length ? esc([...new Set(ends.map((e) => e[1]))].join('、')) + '收' : '在哪收还没定'}</em></div><div class='tlt'><i class='fl' style='left:${a}%;width:${Math.max(0, last[0] - a)}%'></i><i class='fd o' style='left:${a}%' title='${plantWord(f)}'></i>${ends.map((e) => `<i class='fd${e[2] ? '' : ' u'}' style='left:${e[0]}%' title='${esc(e[1])}收'></i>`).join('')}${tags}${nowLine()}</div></div>`;
    }).join('');
    box.innerHTML = `<div class='tbar'>${swHtml()}<div class='chips'>${chips}</div></div>` + (rows ? `<div class='gwrap'><div class='tl fs'>${headRow()}${rows}</div></div><div class='legend'><span><span class='dot o'></span>埋（只定到卷的，画在那一卷靠前的位置）</span><span><span class='dot'></span>收，章已定</span><span><span class='dot u'></span>收，只定到卷</span>${nowLegend()}</div>` : `<p class='empty'>${ui.fsF === 'paid' && !q ? '还没有已回收的伏笔。' : '没找到。'}</p>`);
  }
  // ── 人物关系图：按势力分区自动摆位 ──
  const pillW = (c) => c.name.length * (c.hero ? 15 : 13) + (c.hero ? 34 : 22);
  // 每个人在哪几卷出场：设定图里写了 vols 就用它；没写就从「何时出场」里认卷号；都没有的，算当前这一卷
  const CN = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  function volsOf(c) {
    if (c.hero) return L.vols.length ? L.vols.map((_, i) => i + 1) : [1];
    const list = arr(c.vols).map(num).filter(Boolean);
    if (list.length) return list;
    const out = [];
    String(c.when || '').replace(/第\s*([一二三四五六七八九十]|\d+)\s*卷/g, (_, n) => { out.push(CN[n] || num(n)); return ''; });
    if (out.length) return out;
    return c.later ? [] : [curVol()];
  }
  const graphVol = () => (ui.gv && ui.gv <= nV() ? ui.gv : curVol());
  function layout() {
    const cols = [24, 268, 512], cw = 224, gap = 34;
    const slots = [[1, 2], [0, 0], [2, 0], [0, 2], [2, 2], [1, 0], [0, 1], [2, 1]];
    const gv = graphVol();
    const on = L.chars.filter((c) => volsOf(c).includes(gv));
    const hero = L.chars.find((c) => c.hero) || on[0];
    const pos = {}, regs = [];
    if (!hero) { G = { pos, regs, w: 760, h: 500, c: [380, 250] }; return; }
    const groups = [];
    const push = (name, list) => { if (list.length) groups.push({ name, list }); };
    const heroFac = L.F[hero.faction];
    if (heroFac) push(heroFac.name, on.filter((c) => c !== hero && c.faction === heroFac.id));
    L.facs.filter((f) => f !== heroFac).forEach((f) => push(f.name, on.filter((c) => c !== hero && c.faction === f.id)));
    const loose = on.filter((c) => c !== hero && !L.F[c.faction]);
    // 没有势力的角色围着主角放；放不下的归到「其他」
    const ringAt = [[-110, 50], [110, 50], [-110, -50], [110, -50], [0, 72], [0, -72]];
    const inRing = loose.slice(0, ringAt.length);
    let rest = loose.slice(ringAt.length);
    // 势力多过八块时，人少的几块并成「其他」，一个人也不丢
    if (groups.length + (rest.length ? 1 : 0) > slots.length) {
      groups.sort((x, y) => y.list.length - x.list.length);
      groups.splice(slots.length - 1).forEach((g) => { rest = rest.concat(g.list); });
    }
    push('其他', rest);
    // 先算每一块要几行，再定每一排的高度
    const rowsOf = (g) => { let x = 12, n = 1; g.list.forEach((c) => { const w = pillW(c); if (x + w > cw - 8 && x > 12) { x = 12; n++; } x += w + 10; }); return n; };
    const top = (cy) => (cy === 0 ? 68 : 50);
    const rowH = [0, inRing.length ? 190 : 110, 0];
    groups.forEach((g, gi) => { const cy = slots[gi][1]; g.rows = rowsOf(g); rowH[cy] = Math.max(rowH[cy], top(cy) + (g.rows - 1) * 46 + 38); });
    const rowsY = [18, 0, 0];
    rowsY[1] = rowsY[0] + (rowH[0] ? rowH[0] + gap : 0);
    rowsY[2] = rowsY[1] + rowH[1] + gap;
    const center = [380, rowsY[1] + rowH[1] / 2];
    pos[hero.id] = [center[0], center[1], false];
    inRing.forEach((c, i) => { pos[c.id] = [center[0] + ringAt[i][0], center[1] + ringAt[i][1], ringAt[i][1] < 0]; });
    groups.forEach((g, gi) => {
      const [cx, cy] = slots[gi], x0 = cols[cx], y0 = rowsY[cy];
      regs.push([g.name, x0, y0, cw, rowH[cy]]);
      let x = x0 + 12, y = y0 + top(cy);
      g.list.forEach((c) => {
        const w = pillW(c);
        if (x + w > x0 + cw - 8 && x > x0 + 12) { x = x0 + 12; y += 46; }
        pos[c.id] = [x + w / 2, y, cy === 0]; x += w + 10;
      });
    });
    G = { pos, regs, w: 760, h: rowsY[2] + (rowH[2] || 0) + 18, c: center, hero: hero.id, vol: gv };
  }
  // 连线：连着主角的走直线；其余的向外弯一点，免得从别人身上穿过去
  function geo(e) {
    const a = G.pos[e.a], b = G.pos[e.b], mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const center = (p) => p[0] === G.c[0] && p[1] === G.c[1];
    if (center(a) || center(b)) return { a, b, c: mid };
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
    let nx = -dy / len, ny = dx / len;
    if (nx * (mid[0] - G.c[0]) + ny * (mid[1] - G.c[1]) < 0) { nx = -nx; ny = -ny; }
    const bow = Math.min(110, len * 0.3);
    return { a, b, c: [Math.round(mid[0] + nx * bow), Math.round(mid[1] + ny * bow)] };
  }
  const along = (g, t) => [(1 - t) * (1 - t) * g.a[0] + 2 * t * (1 - t) * g.c[0] + t * t * g.b[0], (1 - t) * (1 - t) * g.a[1] + 2 * t * (1 - t) * g.c[1] + t * t * g.b[1]];
  // 连线上的字：沿线挑一个不压住人名、也不压住别的字的位置
  function placeLabels(list) {
    const boxes = [];
    L.chars.forEach((c) => { const p = G.pos[c.id]; if (!p) return; const w = pillW(c) + 8, up = !!p[2]; boxes.push([p[0] - w / 2, p[1] - (up ? 34 : 20), p[0] + w / 2, p[1] + (up ? 20 : 34)]); });
    G.regs.forEach((r) => boxes.push([r[1] + 8, r[2] + 8, r[1] + 20 + r[0].length * 12, r[2] + 28]));
    const hits = (b) => boxes.reduce((n, o) => n + (b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1] ? 1 : 0), 0);
    return list.map((e) => {
      const g = geo(e), w = String(e.label).length * 12 + 10;
      let best = null;
      const dx = g.b[0] - g.a[0], dy = g.b[1] - g.a[1], len = Math.hypot(dx, dy) || 1;
      // 先沿线找空位；线太短找不到，就挪到线的旁边
      search: for (const off of [0, 15, -15]) for (const t of [0.5, 0.42, 0.58, 0.34, 0.66, 0.27, 0.73, 0.2, 0.8]) {
        const q = along(g, t), p = [q[0] - dy / len * off, q[1] + dx / len * off * (Math.abs(dx) > Math.abs(dy) ? 1 : 0.6)];
        const box = [p[0] - w / 2, p[1] - 9, p[0] + w / 2, p[1] + 9], n = hits(box);
        if (!best || n < best.n) best = { n, p, box };
        if (!n) break search;
      }
      boxes.push(best.box);
      return [e, Math.round(best.p[0]), Math.round(best.p[1])];
    });
  }
  function pill(c, q) {
    const p = G.pos[c.id]; if (!p) return '';
    const big = c.id === G.hero, w = c.name.length * (big ? 15 : 13) + (big ? 34 : 22), h = big ? 38 : 30;
    return `<g class='nd${c.on || big ? '' : ' off'}${big ? ' hero' : ''}${c.id === ui.selC ? ' sel' : ''}${hit(c, q) ? '' : ' dim'}' data-id='${esc(c.id)}' tabindex='0' role='button' aria-label='${esc(c.name)}'><rect x='${p[0] - w / 2}' y='${p[1] - h / 2}' width='${w}' height='${h}' rx='${h / 2}'/><text class='nmt' x='${p[0]}' y='${p[1] + (big ? 5.5 : 4.5)}' text-anchor='middle'>${esc(c.name)}</text>${big || !c.when ? '' : `<text class='when' x='${p[0]}' y='${p[2] ? p[1] - h / 2 - 6 : p[1] + h / 2 + 13}' text-anchor='middle'>${esc(c.when)}</text>`}</g>`;
  }
  function drawGraph() {
    const box = $('#lgraph');
    if (!L.chars.length) { box.innerHTML = blank('人物关系', '助手整理设定图时，会把人物按势力分区画成关系图。'); return; }
    const q = query();
    const eds = L.rel.filter((e) => (ui.showSec || !e.secret) && G.pos[e.a] && G.pos[e.b]);
    const on = (e) => e.a === ui.selC || e.b === ui.selC;
    const reg = G.regs.map((r) => `<g class='reg'><rect x='${r[1]}' y='${r[2]}' width='${r[3]}' height='${r[4]}' rx='14'/><text x='${r[1] + 14}' y='${r[2] + 21}'>${esc(r[0])}</text></g>`).join('');
    const lines = eds.map((e) => { const g = geo(e); return `<path class='ed${e.secret ? ' sec' : ''}${on(e) ? ' hot' : ''}' d='M${g.a[0]} ${g.a[1]} Q${g.c[0]} ${g.c[1]} ${g.b[0]} ${g.b[1]}'/>`; }).join('');
    const nodes = L.chars.map((c) => pill(c, q)).join('');
    const labels = placeLabels(eds.filter((e) => (on(e) || e.secret) && e.label)).map(([e, x, y]) => `<text class='el' x='${x}' y='${y + 4}' text-anchor='middle'>${esc(e.label)}</text>`).join('');
    const gv = graphVol();
    const chips = nV() > 1 ? `<div class='tbar'><div class='chips'>${L.vols.map((v, i) => `<button class='pillb${gv === i + 1 ? ' on' : ''}' data-gv='${i + 1}' title='${esc(v.name || '')}'>第 ${i + 1} 卷 ${L.chars.filter((c) => volsOf(c).includes(i + 1)).length}</button>`).join('')}</div></div>` : '';
    const hidden = L.chars.filter((c) => !volsOf(c).length);
    box.innerHTML = `${chips}<div class='gwrap'><svg class='g' id='g' viewBox='0 0 ${G.w} ${G.h}' role='img' aria-label='人物关系图'>${reg}${lines}${nodes}${labels}</svg></div><div class='legend'><span><i></i>已出场</span><span><i class='d'></i>还没出场</span>${ui.showSec && eds.some((e) => e.secret) ? `<span><i class='s'></i>作者侧的真相，正文还没揭</span>` : ''}<span>${nV() > 1 ? '上面换一卷，看那一卷出场的人；' : ''}点一个人，看他的关系和角色卡</span></div>${hidden.length ? `<div class='laterrow'><span>还没定在哪一卷出场：</span>${hidden.map((c) => `<button class='pillb' data-c='${esc(c.id)}'>${esc(c.name)}</button>`).join('')}</div>` : ''}`;
  }
  // ── 势力 / 角色卡 ──
  function drawFac() {
    const box = $('#lfac');
    if (!L.facs.length) { box.innerHTML = blank('势力', '助手整理设定图时，会把各方势力和它们之间的往来列在这里。'); return; }
    const q = query();
    const flow = L.flows.filter((f) => ui.showSec || !f.secret).map((f) => `<li><b>${esc(f.from)} → ${esc(f.to)}</b><span>${esc(f.label || '')}</span>${f.secret ? '<em>作者侧</em>' : ''}</li>`).join('');
    const cards = L.facs.filter((f) => !q || (f.name + (f.one || '') + (f.doing || '')).includes(q) || L.chars.some((c) => c.faction === f.id && c.name.includes(q))).map((f) => {
      const mem = L.chars.filter((c) => c.faction === f.id && c.name !== f.name).map((c) => `<button class='pillb' data-c='${esc(c.id)}'>${esc(c.name)}</button>`).join('');
      return `<div class='fcard'><h3>${esc(f.name)}</h3><p>${esc(f.one || '')}</p>${f.doing || f.hit ? `<dl>${f.doing ? `<dt>眼下在做</dt><dd>${esc(f.doing)}</dd>` : ''}${f.hit ? `<dt>波及主角</dt><dd>${esc(f.hit)}</dd>` : ''}</dl>` : ''}${mem ? `<div class='mem'>${mem}</div>` : ''}${ui.showSec && f.secret ? `<div class='secb'><b>作者侧的真相</b>${esc(f.secret)}</div>` : ''}</div>`;
    }).join('');
    box.innerHTML = `${flow ? `<p class='h'>势力之间</p><ul class='flow'>${flow}</ul>` : ''}<p class='h'>各方势力</p>${cards ? `<div class='fgrid'>${cards}</div>` : `<p class='empty'>没找到。</p>`}`;
  }
  function drawCards() {
    const box = $('#lcards');
    if (!L.chars.length) { box.innerHTML = blank('角色卡', '助手整理设定图时，会给每个角色一张卡。'); return; }
    const q = query();
    const cards = L.chars.filter((c) => hit(c, q)).map((c) => `<button class='ccard${c.id === ui.selC ? ' sel' : ''}' data-c='${esc(c.id)}'><b>${esc(c.name)}</b><small>${esc(meta(fname(c), c.when))}</small><span>${esc(c.one || '')}</span></button>`).join('');
    box.innerHTML = cards ? `<div class='cgrid'>${cards}</div>` : `<p class='empty'>没找到。</p>`;
  }
  // ── 右侧详情 ──
  const foot = (src) => `<p class='src'><span>${src ? '来自：' + esc(src) : ''}</span><button class='link' id='loreFix'>设定有出入？提给助手</button></p>`;
  const evList = (ev) => `<ul class='arc'>${arr(ev).map((e) => `<li><span>第 ${esc(e.chapter)} 章</span><span>${esc(e.text)}</span></li>`).join('')}</ul>`;
  const careList = (list) => `<ul class='care'>${arr(list).map((a) => `<li>${esc(a)}</li>`).join('')}</ul>`;
  const secBox = (title, text) => (ui.showSec && text ? `<div class='secb'><b>${title}</b>${esc(text)}</div>` : '');
  function detC() {
    const c = L.C[ui.selC] || L.chars[0];
    if (!c) { $('#ld').innerHTML = `<p class='empty'>点左边的一个人，看角色卡。</p>`; return; }
    ui.detName = c.name;
    const rel = L.rel.filter((e) => (e.a === c.id || e.b === c.id) && (ui.showSec || !e.secret)).map((e) => { const o = L.C[e.a === c.id ? e.b : e.a]; return `<li><button data-c='${esc(o.id)}'>${esc(o.name)}</button><span>${esc(e.label || '')}${e.secret ? '（作者侧）' : ''}</span></li>`; }).join('');
    const arcT = ['卷初', '让他变的事', '卷末'];
    let h = `<p class='h'>角色卡</p><h2>${esc(c.name)}</h2><p class='meta'>${esc(meta(fname(c), c.when))}</p><p class='one'>${esc(c.one || '')}</p>`;
    const vs = c.hero ? [] : volsOf(c);
    if (vs.length > 1 || (vs.length === 1 && vs[0] !== curVol())) h += `<p class='sect'>在哪几卷出场</p><p>第 ${vs.join('、')} 卷</p>`;
    if (c.want) h += `<p class='sect'>想要什么</p><p>${esc(c.want)}</p>`;
    if (c.now) h += `<p class='sect'>眼下</p><p>${esc(c.now)}</p>`;
    if (arr(c.arc).length) h += `<p class='sect'>这一卷怎么变</p><ul class='arc'>${c.arc.map((a, i) => `<li><span>${arcT[i] || ''}</span><span>${esc(a)}</span></li>`).join('')}</ul>`;
    if (arr(c.care).length) h += `<p class='sect'>写的时候注意</p>${careList(c.care)}`;
    h += secBox('作者侧的真相', c.secret);
    // 档案里的整段原文：外貌、功法、短板、说话方式等，一栏一栏照录
    arr(c.more).forEach((m) => { if (m && m.text) h += `<p class='sect'>${esc(m.label || '档案')}</p><p class='long'>${esc(m.text)}</p>`; });
    if (rel) h += `<p class='sect'>关系</p><ul class='rel'>${rel}</ul>`;
    $('#ld').innerHTML = h + foot(c.src);
  }
  function detR() {
    if (!L.realm) { $('#ld').innerHTML = `<p class='empty'>还没有境界的资料。</p>`; return; }
    const steps = L.realm.steps, r = steps[ui.selR] || steps[0];
    ui.detName = r.name;
    const where = (x, i) => { const ch = num(x.chapter), v = num(x.volume) || (ch ? volOf(ch) : 0); return !i && (!ch || ch <= 1) ? '开篇' : [v ? '第 ' + v + ' 卷' : '', ch ? '第 ' + ch + ' 章' : '章节未定'].filter(Boolean).join(' · '); };
    let h = `<p class='h'>境界</p><h2>${esc(r.name)}</h2><p class='meta'>${where(r, steps.indexOf(r))}</p><p class='one'>${esc(r.note || '')}</p><p class='sect'>整条阶梯</p><ol class='ladder'>${steps.map((x, i) => `<li class='${x === r ? 'cur' : ''}'><button data-rl='${i}'>${esc(x.name)}</button><span>${where(x, i)}</span></li>`).join('')}</ol>`;
    if (arr(L.realm.care).length) h += `<p class='sect'>修行上要记住的</p>${careList(L.realm.care)}`;
    h += secBox('作者侧的真相', L.realm.secret);
    arr(L.realm.events).forEach((ev) => { if (ev && ev.name && arr(ev.items).length) h += `<p class='sect'>${esc(ev.name)}</p>${evList(ev.items)}`; });
    $('#ld').innerHTML = h + foot(L.realm.src);
  }
  function detP() {
    const p = L.places.find((x) => x.id === ui.selP) || L.places[0];
    if (!p) { $('#ld').innerHTML = `<p class='empty'>还没有地点的资料。</p>`; return; }
    ui.detName = p.name;
    let h = `<p class='h'>地点</p><h2>${esc(p.name)}</h2><p class='meta'>${esc(meta(p.group, p.when))}</p><p class='one'>${esc(p.one || '')}</p>`;
    if (arr(p.events).length) h += `<p class='sect'>这里的事</p>${evList(p.events)}`;
    const who = arr(p.who).filter((id) => L.C[id]);
    if (who.length) h += `<p class='sect'>常在这里的人</p><div class='mem' style='margin-top:0'>${who.map((id) => `<button class='pillb' data-c='${esc(id)}'>${esc(L.C[id].name)}</button>`).join('')}</div>`;
    if (arr(p.care).length) h += `<p class='sect'>写的时候注意</p>${careList(p.care)}`;
    $('#ld').innerHTML = h + secBox('作者侧的真相', p.secret) + foot(p.src);
  }
  function detF() {
    const f = L.fs.find((x) => x.id === ui.selF) || L.fs[0];
    if (!f) { $('#ld').innerHTML = `<p class='empty'>还没有伏笔的资料。</p>`; return; }
    ui.detName = f.text;
    const ends = f.pays.map((p) => (p.book ? '贯穿全书' : num(p.chapter) ? '第 ' + p.chapter + ' 章' : num(p.volume) ? '第 ' + p.volume + ' 卷，章节未定' : '未定'));
    const state = FS_WORD[fsState(f)];
    const late = f.state !== 'paid' && L.now && f.pays.some((p) => num(p.chapter) && num(p.chapter) < L.now);
    let h = `<p class='h'>伏笔</p><h2 class='long'>${esc(f.text)}</h2><p class='meta'>${plantWord(f)} · ${state}</p><p class='sect'>预计在哪收</p>${ends.length ? careList(ends) : '<p>还没定。</p>'}`;
    h += secBox('打算怎么收（作者侧）', f.how);
    if (late) h += `<p class='err'>已经写过该收的章了，这条还没标成「已收」，留意一下。</p>`;
    $('#ld').innerHTML = h + foot('编号 ' + f.id);
  }
  function drawDetail() { ({ c: detC, r: detR, p: detP, f: detF })[ui.det](); }
  const blank = (what, why) => `<div class='blank'><b>还没有「${what}」的资料</b>${why}<br><button class='btn go' data-ask='1'>请助手整理设定图</button></div>`;
  function drawAll() {
    if (!L) return;
    layout(); drawGraph(); drawFac(); drawCards(); drawRealm(); drawPlace(); drawFore(); drawDetail();
  }
  const scrollDet = () => { if (matchMedia('(max-width:1179px)').matches) $('#ld').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  function select(id, user) { ui.selC = id; ui.det = 'c'; if (L.C[id] && G && !G.pos[id]) { const vs = volsOf(L.C[id]); if (vs.length) { ui.gv = vs[0]; layout(); } } drawGraph(); drawCards(); drawDetail(); if (user) scrollDet(); }
  function tab(t) {
    ui.tab = t;
    $$('#ltabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.l === t)));
    TABS.forEach((k) => { $('#l' + k).hidden = k !== t; });
    ui.det = { realm: 'r', place: 'p', fore: 'f' }[t] || 'c';
    if (L) drawDetail();
    if (t === 'graph') center();
  }
  function center() { const w = $('#lgraph .gwrap'); if (w) w.scrollLeft = Math.max(0, 380 * (w.scrollWidth / 760) - w.clientWidth / 2); }

  function init(h) {
    hooks = Object.assign(hooks, h);
    $$('#ltabs button').forEach((b) => { b.onclick = () => tab(b.dataset.l); });
    $('#lq').oninput = () => { if (L) { drawGraph(); drawFac(); drawCards(); drawPlace(); drawFore(); } };
    $('#secret').onchange = (e) => { ui.showSec = e.target.checked; drawAll(); };
    const lore = $('.lore');
    lore.addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest('[data-ask]')) { hooks.ask(); return; }
      if (!L) return;
      const n = t.closest('.nd'); if (n) { select(n.dataset.id, true); return; }
      const sc = t.closest('[data-sc]'); if (sc) { ui.scale = sc.dataset.sc; drawRealm(); drawFore(); return; }
      const gvb = t.closest('[data-gv]'); if (gvb) { ui.gv = +gvb.dataset.gv; layout(); drawGraph(); center(); return; }
      const fl = t.closest('[data-fl]'); if (fl) { ui.fsF = fl.dataset.fl; drawFore(); return; }
      const rl = t.closest('[data-rl]'); if (rl) { ui.selR = +rl.dataset.rl; ui.det = 'r'; drawRealm(); drawDetail(); scrollDet(); return; }
      const pl = t.closest('[data-pl]'); if (pl) { ui.selP = pl.dataset.pl; ui.det = 'p'; drawPlace(); drawDetail(); scrollDet(); return; }
      const fs = t.closest('[data-fs]'); if (fs) { ui.selF = fs.dataset.fs; ui.det = 'f'; drawFore(); drawDetail(); scrollDet(); return; }
      const c = t.closest('[data-c]'); if (c) { select(c.dataset.c, true); return; }
      if (t.id === 'loreFix') hooks.compose('fix', ui.detName, 'lore');
    });
    lore.addEventListener('keydown', (e) => { const n = e.target.closest && e.target.closest('.nd'); if (n && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(n.dataset.id, true); } });
    const tip = $('#tip');
    lore.addEventListener('mousemove', (e) => {
      const n = e.target.closest && e.target.closest('.nd');
      if (!n || !L || !L.C[n.dataset.id]) { tip.style.display = 'none'; return; }
      const c = L.C[n.dataset.id];
      tip.innerHTML = `<b>${esc(c.name)}</b>${esc(c.one || '')}`; tip.style.display = 'block';
      tip.style.left = Math.min(innerWidth - tip.offsetWidth - 8, e.clientX + 14) + 'px';
      tip.style.top = Math.min(innerHeight - tip.offsetHeight - 8, e.clientY + 16) + 'px';
    });
    lore.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
  }
  function set(raw, cur) {
    L = build(raw, cur);
    if (!L.C[ui.selC]) { const hero = L.chars.find((c) => c.hero) || L.chars[0]; ui.selC = hero ? hero.id : ''; }
    if (!L.places.some((p) => p.id === ui.selP)) ui.selP = L.places[0] ? L.places[0].id : '';
    if (!L.fs.some((f) => f.id === ui.selF)) ui.selF = L.fs[0] ? L.fs[0].id : '';
    const e = $('#lempty');
    e.hidden = !L.empty;
    if (L.empty) e.innerHTML = `<div class='blank'><b>这本书还没有设定图</b>设定图是助手从大纲、卷纲、设定和追踪记录里整理出来的：人物关系、势力、角色卡、境界、地点、伏笔。<br><button class='btn go' data-ask='1'>请助手整理设定图</button></div>`;
    TABS.forEach((k) => { $('#l' + k).hidden = L.empty || k !== ui.tab; });
    $('#ld').hidden = L.empty;
    if (!L.empty) drawAll();
  }
  return {
    init, set, tab, center,
    setCurrent(ch) { if (L && ch && L.now !== ch && !(L._fixedNow)) { /* 由 set 统一处理 */ } },
    names() { return L ? L.chars.filter((c) => c.name.length >= 2).map((c) => ({ id: c.id, name: c.name })) : []; },
    card(id) { return L && L.C[id] ? L.C[id] : null; },
    open(id) { tab('cards'); select(id, false); },
    laterCount() { return L ? L.fs.filter(FSF.later).length : 0; },
    fore(filter) { if (!L) return; ui.fsF = FSF[filter] ? filter : 'all'; ui.scale = 'book'; tab('fore'); drawRealm(); drawFore(); }
  };
})();
