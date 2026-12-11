'use strict';
// 写作现场 · 分工页。角色是项目里定好的那几个；作者给每个角色选模型，点了「交给 TA」才开工。
const Team = (function () {
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (t) => String(t === undefined || t === null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clock = (t) => { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const STATE = { none: ['later', '还没选模型'], ready: ['later', '待命'], busy: ['doing', '在忙'], idle: ['later', '闲着'], wait: ['ask', '在等你回话'], error: ['wait', '上次没交成'] };
  const JOB = { sending: ['later', '正在交'], sent: ['doing', 'TA 在做'], done: ['done', '做完了'], blocked: ['ask', '卡住了，等你定'], failed: ['wait', '没交成'] };
  let api = null, data = null, chapter = null;
  let rolesKey = '', jobsKey = '', dirty = false;
  let confirmDel = '';
  const extras = {};            // 每个角色「这次另外交代」里还没送出的话
  let names = {};               // 模型 id → Cindy 里显示的名字

  const typing = () => { const a = document.activeElement; return !!(a && a.closest && a.closest('#tRoles') && /^(INPUT|TEXTAREA)$/.test(a.tagName)); };
  function modelName(r) {
    if (!r.route) return '';
    const nice = names[(r.route.providerId || '') + '|' + r.route.model] || names['|' + r.route.model] || r.route.model;
    return nice + (r.route.effort ? ' · ' + r.route.effort : '') + (r.route.fastMode ? ' · Fast' : '');
  }
  function roleCard(r) {
    const chip = STATE[r.state] || STATE.ready;
    const c = !!r.custom;
    let h = `<div class='card role${c ? ' mine' : ''}' data-id='${esc(r.id)}'><div class='hd'>`;
    h += c ? `<input class='rname' value='${esc(r.name)}' maxlength='16' aria-label='角色名'>` : `<b class='rtitle'>${esc(r.name)}<small>${esc(r.id)}</small></b>`;
    h += `<span class='chip ${chip[0]}'>${chip[1]}</span></div>`;
    if (!c) h += `<p class='rduty'>${esc(r.duty)}</p>`;
    h += `<div class='tf'>用哪个模型<button class='rpick${r.route ? '' : ' empty'}' data-a='pick' aria-label='给${esc(r.name)}选模型'><span>${r.route ? esc(modelName(r)) : '选一个模型'}</span><i aria-hidden='true'>▾</i></button></div>`;
    if (r.auto) h += `<p class='hint rauto'>项目默认的模型，点上面可以换。</p>`;
    else if (r.fallback) h += `<p class='hint rauto'>你自己选的。<button class='link' data-a='reset'>改回项目默认（${esc(r.fallback)}）</button></p>`;
    if (c) h += `<label class='tf'>固定交代<textarea class='rbrief' placeholder='这个角色是干什么的；每次交活都会带上'>${esc(r.brief)}</textarea></label>`;
    h += `<label class='tf'>这次交代<textarea class='rextra' placeholder='${c ? '这一次另外要 TA 做什么（可选）' : '这一次要 TA 做什么；不写就按角色职责处理眼前这一章'}'>${esc(extras[r.id] || '')}</textarea></label>`;
    h += `<div class='ops'><button class='btn primary' data-a='send'${r.route ? '' : ' disabled'}>交给 TA</button>${r.route ? '' : `<span class='hint rwhy'>先选一个模型</span>`}${c ? `<button class='rdel' data-a='del'>${confirmDel === r.id ? '再点一次，确认删掉' : '删掉这个角色'}</button>` : ''}</div>`;
    if (r.route && r.state === 'ready') h += `<p class='hint tip2'>第一次交活时，会用这个模型新开一个任务来干。</p>`;
    return h + `</div>`;
  }
  function jobCard(j) {
    const chip = JOB[j.state] || JOB.sent;
    const label = j.state === 'sent' && j.runState === 'waiting' ? ['ask', 'TA 在等你回话'] : j.state === 'done' && j.unreported ? ['done', 'TA 停下了'] : chip;
    let h = `<div class='card job' data-id='${esc(j.id)}'><div class='hd'><span>${esc(j.roleName)}${j.model ? ' → ' + esc(j.model) : ''} · ${clock(j.at)}</span><span class='chip ${label[0]}'>${label[1]}</span></div>`;
    if (j.where) h += `<p class='quote'>《${esc(j.where)}》</p>`;
    h += `<p class='say'>${esc(j.text)}</p>`;
    if (j.reply) h += `<p class='reply'>${j.unreported ? 'TA 最后说：' : 'TA 回报：'}${esc(j.reply)}</p>`;
    else if (j.state === 'sent' && j.preview) h += `<p class='reply live'>TA 正在说：${esc(j.preview)}</p>`;
    if (j.state === 'sent' && j.runState === 'waiting') h += `<p class='hint'>去 Cindy 左边的任务列表里打开这个任务，回它一句。</p>`;
    if (j.error) h += `<p class='err'>${esc(j.error)}</p>`;
    const ops = [];
    if (['failed', 'done', 'blocked'].includes(j.state)) ops.push(`<button class='btn' data-a='again'>再交一次</button>`);
    if (j.state !== 'sending') ops.push(`<button class='btn' data-a='close'>${['done', 'failed'].includes(j.state) ? '知道了' : '不用了'}</button>`);
    return h + `<div class='ops'>${ops.join('')}</div></div>`;
  }
  function drawRoles(force) {
    const key = JSON.stringify([data.roles, confirmDel, Object.keys(names).length]);
    if (!force && key === rolesKey) return;
    if (typing()) { dirty = true; return; }      // 作者正在填，先不动
    rolesKey = key; dirty = false;
    $('#tRoles').innerHTML = data.roles.length ? data.roles.map(roleCard).join('') : '';
  }
  function drawJobs() {
    const key = JSON.stringify(data.jobs);
    if (key === jobsKey) return;
    jobsKey = key;
    $('#tJobs').innerHTML = data.jobs.length ? data.jobs.map(jobCard).join('') : `<p class='hint'>还没有交出去的活。交出去之后，对方做到哪、回报了什么，都会出现在这里。</p>`;
  }
  function draw() {
    const box = $('#tBody'), wait = $('#tWait');
    if (!data) { box.hidden = true; wait.hidden = false; return; }
    box.hidden = false; wait.hidden = true;
    $('#tNow').textContent = chapter ? '眼前这一章：《' + chapter.name + '》。交活时会把它一起带上。' : '眼前还没有打开哪一章，交活时只带你写的交代。';
    const e = $('#tErr'); e.hidden = data.canTasks !== false; e.textContent = data.canTasks === false ? '这个版本的 Cindy 还不支持由插件新开任务，交活会失败。请先更新 Cindy。' : '';
    drawRoles(false); drawJobs();
  }
  // 调出 Cindy 自己的模型选择器；页面调不出来时请后台去开
  async function pick(card, btn) {
    const id = card.dataset.id, role = data.roles.find((r) => r.id === id);
    const ui = window.cindyUI;
    if (!ui || typeof ui.pickModel !== 'function') { api.post('team-pick', { id }); return; }
    const b = btn.getBoundingClientRect();
    let res;
    try { res = await ui.pickModel(Object.assign({ anchor: { x: b.x, y: b.y, width: b.width, height: b.height } }, role && role.route ? { initial: role.route } : {})); }
    catch (error) { res = { ok: false, errorCode: 'FAILED', message: String(error && error.message || error) }; }
    if (res && res.ok && res.route) api.post('team-role', { id, patch: { route: res.route } });
    else if (res && !res.ok && res.errorCode === 'UNAVAILABLE') api.post('team-pick', { id });
    else if (res && !res.ok && res.errorCode && res.errorCode !== 'CANCELLED') api.toast('没选成：' + (res.message || res.errorCode));
  }
  async function loadNames() {
    try {
      const res = await (await fetch('/agent-models')).json();
      if (!res || !res.ok || !Array.isArray(res.models)) return;
      const map = {};
      for (const m of res.models) { if (!m || !m.id) continue; map[(m.providerId || '') + '|' + m.id] = m.name || m.id; if (!map['|' + m.id]) map['|' + m.id] = m.name || m.id; }
      names = map;
      if (data) drawRoles(false);
    } catch { /* 拿不到名字就显示模型 id */ }
  }

  function init(hooks) {
    api = hooks;
    const roles = $('#tRoles');
    roles.addEventListener('change', (e) => {
      const card = e.target.closest('.role'); if (!card) return;
      const id = card.dataset.id, t = e.target;
      if (t.classList.contains('rname')) api.post('team-role', { id, patch: { name: t.value.trim() } });
      else if (t.classList.contains('rbrief')) api.post('team-role', { id, patch: { brief: t.value } });
    });
    roles.addEventListener('input', (e) => { const card = e.target.closest('.role'); if (card && e.target.classList.contains('rextra')) extras[card.dataset.id] = e.target.value; });
    roles.addEventListener('focusout', () => { setTimeout(() => { if (dirty && data && !typing()) drawRoles(true); }, 0); });
    roles.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]'); if (!b || b.disabled) return;
      const card = b.closest('.role'), id = card.dataset.id;
      if (b.dataset.a === 'pick') pick(card, b);
      else if (b.dataset.a === 'reset') api.post('team-reset', { id });
      else if (b.dataset.a === 'send') {
        // 刚改的固定交代可能还没存上，一起带过去
        if ($('.rbrief', card)) api.post('team-role', { id, patch: { brief: $('.rbrief', card).value } });
        api.post('team-send', { id, extra: $('.rextra', card).value, path: chapter ? chapter.path : '' });
        delete extras[id]; $('.rextra', card).value = '';
        api.toast('正在交给 TA，进展会出现在下面「交出去的活」里。');
      } else if (b.dataset.a === 'del') {
        if (confirmDel !== id) { confirmDel = id; drawRoles(true); setTimeout(() => { if (confirmDel === id) { confirmDel = ''; if (data) drawRoles(false); } }, 4000); return; }
        confirmDel = ''; delete extras[id]; api.post('team-del', { id });
      }
    });
    $('#tAdd').onclick = () => api.post('team-add');
    $('#tJobs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      api.post('team-job', { id: b.closest('.job').dataset.id, act: b.dataset.a });
    });
    // 有活在外面的时候，不管停在哪一页都盯着进展
    setInterval(() => { if (document.visibilityState !== 'hidden' && data && data.jobs.some((j) => j.state === 'sent')) api.post('team-tick'); }, 4000);
    loadNames();
  }
  // doc：眼前打开的那一章（{path, name}），没有就传 null
  function set(team, doc) { data = team || null; chapter = doc ? { path: doc.path, name: doc.name } : null; draw(); }
  function show() { if (api) api.post('team-open'); if (!Object.keys(names).length) loadNames(); }
  return { init, set, show };
})();
