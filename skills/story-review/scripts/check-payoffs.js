#!/usr/bin/env node
'use strict';

// 伏笔与高潮体检：只报告、不拦截。
// 伏笔一侧查到期没收、久未提起、没有回收计划、没留谜面、追踪与卷纲对不上；
// 高潮一侧查全书高潮表与各卷高潮场景卡在不在、哪张卡什么都没收、哪条长线没挂在高潮上、强度有没有起伏。

const fs = require('fs');
const path = require('path');

const DEFAULT_STALE = 50;
const HIGH_INTENSITY = 8;
const LOW_INTENSITY = 5;

function usage() {
  return [
    'usage: check-payoffs.js --project DIR [--stale N] [--json] [--strict]',
    '',
    '伏笔与高潮体检（只报告、不拦截；--strict 时有缺口退出码为 1）：',
    '  伏笔：到期没收、久未提起（默认 50 章，--stale 可改）、没有回收计划、没留「埋的是什么」、追踪与卷纲伏笔表对不上。',
    '  高潮：大纲「全书高潮」与卷纲「本卷高潮场景」在不在、哪张高潮卡没收任何伏笔、哪条伏笔没挂在高潮上、强度有没有起伏。',
  ].join('\n');
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  } catch (_err) {
    return null;
  }
}

const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function parseVolumeNumber(text) {
  const found = /第\s*([0-9一二两三四五六七八九十零〇]+)\s*卷/.exec(text);
  if (!found) return null;
  const raw = found[1];
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === '十') return 10;
  const tens = raw.indexOf('十');
  if (tens < 0) return CN_DIGITS[raw] ?? null;
  const head = tens === 0 ? 1 : CN_DIGITS[raw.slice(0, tens)];
  const tail = tens === raw.length - 1 ? 0 : CN_DIGITS[raw.slice(tens + 1)];
  return head === undefined || tail === undefined ? null : head * 10 + tail;
}

function sectionBody(text, word) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^#{1,6}\s/.test(line) && line.includes(word));
  if (start < 0) return null;
  const level = lines[start].match(/^#+/)[0].length;
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const heading = lines[i].match(/^(#+)\s/);
    if (heading && heading[1].length <= level) break;
    body.push(lines[i]);
  }
  return body;
}

// 取小节里第一张表：表头一行、数据行若干；模板占位行（只有 {…}）不算数据。
function tableOf(body) {
  if (!body) return null;
  const rows = body
    .filter((line) => /^\s*\|/.test(line))
    .map((line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim()));
  if (rows.length < 2) return null;
  const header = rows[0];
  const data = rows
    .slice(1)
    .filter((cells) => !cells.every((cell) => /^[-:\s]*$/.test(cell)))
    .filter((cells) => cells.some((cell) => cell.replace(/\{[^}]*\}/g, '').replace(/[第章卷\s—-]/g, '').length > 0));
  const column = (...words) => header.findIndex((name) => words.some((word) => name.includes(word)));
  return { header, data, column };
}

function chaptersIn(cell) {
  const out = [];
  const re = /第?\s*(\d+)\s*(?:[-–—~～至]\s*第?\s*(\d+))?\s*章/g;
  let found;
  while ((found = re.exec(cell || '')) !== null) {
    out.push([Number(found[1]), Number(found[2] || found[1])]);
  }
  return out;
}

function idsIn(cell) {
  return (cell || '').match(/F\d{3,}/g) || [];
}

function loadVolumes(project) {
  const dir = path.join(project, '大纲');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((name) => /^卷纲_第.+卷\.md$/.test(name));
  } catch (_err) {
    return [];
  }
  const volumes = [];
  for (const name of names) {
    const text = readText(path.join(dir, name));
    if (text === null) continue;
    const range = /章节范围[：:]\s*第\s*(\d+)\s*[-–—~至]\s*(\d+)\s*章/.exec(text);
    volumes.push({
      name,
      number: parseVolumeNumber(name),
      range: range ? [Number(range[1]), Number(range[2])] : null,
      text,
    });
  }
  return volumes.sort((a, b) => (a.number || 0) - (b.number || 0));
}

function analyze(project, staleAfter) {
  const gaps = [];
  const notes = [];
  const add = (id, where, message, items = []) => gaps.push({ id, where, message, items });

  const volumes = loadVolumes(project);
  const stateText = readText(path.join(project, '追踪', '_tracking-state.json'));
  let state = null;
  if (stateText !== null) {
    try {
      state = JSON.parse(stateText);
    } catch (_err) {
      notes.push('追踪/_tracking-state.json 读不出来，伏笔一侧没查');
    }
  }

  // —— 卷纲里的伏笔表与高潮场景卡 ——
  const plannedIds = new Map();
  const climaxPaid = new Set();
  const climaxCards = [];
  for (const volume of volumes) {
    const foreshadowTable = tableOf(sectionBody(volume.text, '本卷伏笔'));
    if (foreshadowTable) {
      const planCol = foreshadowTable.column('打算怎么收', '怎么收');
      if (planCol < 0 && foreshadowTable.data.length) {
        add('foreshadow-plan-column', volume.name, '伏笔表没有「打算怎么收」一列：写清落在哪个高潮、用什么方式收');
      }
      const plantCol = foreshadowTable.column('埋在');
      for (const cells of foreshadowTable.data) {
        const id = idsIn(cells[0])[0];
        if (!id) continue;
        const planted = chaptersIn(plantCol >= 0 ? cells[plantCol] : '').map((span) => span[0]);
        if (!plannedIds.has(id)) plannedIds.set(id, { volume: volume.name, planted: planted.length ? Math.min(...planted) : null });
      }
    }

    const climaxTable = tableOf(sectionBody(volume.text, '本卷高潮场景'));
    if (!climaxTable || !climaxTable.data.length) {
      add('climax-cards', volume.name, '没有「本卷高潮场景」：每卷 2–4 张，写清铺垫链、场面、在这里收的伏笔、余波');
    } else {
      const payCol = climaxTable.column('收的伏笔', '伏笔');
      const empty = [];
      for (const cells of climaxTable.data) {
        const spans = chaptersIn(cells[0]);
        const paid = idsIn(payCol >= 0 ? cells[payCol] : '');
        paid.forEach((id) => climaxPaid.add(id));
        climaxCards.push({ volume: volume.name, where: cells[0], spans, paid });
        if (!paid.length) empty.push(cells[0]);
      }
      if (empty.length) {
        add('climax-without-payoff', volume.name, '这些高潮没有收任何伏笔，回头看是不是只是场面大', empty);
      }
    }

    // 情绪弧线带数字强度一列时，看有没有起伏
    const arc = tableOf(sectionBody(volume.text, '情绪弧线'));
    if (arc && arc.data.length >= 20) {
      const scores = [];
      for (const cells of arc.data) {
        const numeric = cells.slice(1).find((cell) => /^\d{1,2}$/.test(cell));
        if (numeric !== undefined) scores.push(Number(numeric));
      }
      if (scores.length >= 20) {
        const high = scores.filter((n) => n >= HIGH_INTENSITY).length;
        const low = scores.filter((n) => n <= LOW_INTENSITY).length;
        const share = Math.round((high / scores.length) * 100);
        notes.push(`${volume.name} 强度：${scores.length} 章里 ${HIGH_INTENSITY} 分以上占 ${share}%，${LOW_INTENSITY} 分以下 ${low} 章`);
        if (share >= 60 && low * 20 < scores.length) {
          add('no-valleys', volume.name, `${share}% 的章强度在 ${HIGH_INTENSITY} 分以上、松下来的章只有 ${low} 章：一直绷着，高潮就立不起来`);
        }
      }
    }
  }

  // —— 全书高潮表 ——
  const bookOutline = readText(path.join(project, '大纲', '大纲.md'));
  if (bookOutline !== null) {
    const bookClimax = tableOf(sectionBody(bookOutline, '全书高潮'));
    if (!bookClimax || !bookClimax.data.length) {
      add('book-climax', '大纲/大纲.md', '没有「全书高潮」表：每卷一个主高潮，写清舞台、怎么赢、读者记住的那一幕、兑现哪条长线、比上一个高在哪');
    } else {
      const payCol = bookClimax.column('兑现');
      for (const cells of bookClimax.data) idsIn(payCol >= 0 ? cells[payCol] : cells.join(' ')).forEach((id) => climaxPaid.add(id));
    }
  }

  // —— 追踪里的伏笔 ——
  let last = 0;
  if (state && state.foreshadow) {
    last = Number(state.last_committed_chapter) || 0;
    const rows = Object.values(state.foreshadow);
    const open = rows.filter((row) => row.status === '已埋');
    const label = (row) => `${row.id}（埋第${row.planted_chapter}章）`;
    const currentVolume = volumes.find((volume) => volume.range && volume.range[0] <= last + 1 && last + 1 <= volume.range[1]);

    const overdue = open.filter((row) => row.planned_resolution_chapter && row.planned_resolution_chapter <= last);
    if (overdue.length) {
      add('overdue', '追踪/伏笔.md', '计划回收章已过、还没收', overdue.map((row) => `${label(row)}计划第${row.planned_resolution_chapter}章收`));
    }
    if (currentVolume && currentVolume.number) {
      const lateVolume = open.filter((row) => row.planned_resolution_volume && row.planned_resolution_volume < currentVolume.number);
      if (lateVolume.length) {
        add('overdue', '追踪/伏笔.md', '计划回收的那一卷已经写完、还没收', lateVolume.map((row) => `${label(row)}计划第${row.planned_resolution_volume}卷收`));
      }
    }
    const stale = open
      .filter((row) => last - row.updated_chapter >= staleAfter)
      .sort((a, b) => a.updated_chapter - b.updated_chapter);
    if (stale.length) {
      add('stale', '追踪/伏笔.md', `${staleAfter} 章以上没被提起`, stale.map((row) => `${label(row)}上次在第${row.updated_chapter}章，已隔 ${last - row.updated_chapter} 章`));
    }
    const noPlan = open.filter((row) => !row.planned_resolution_chapter && !row.planned_resolution_volume);
    if (noPlan.length) {
      add('no-plan', '追踪/伏笔.md', '没有回收计划（章号定不下来可以先写到卷）', noPlan.map(label));
    }
    const noHook = open.filter((row) => !row.hook);
    if (noHook.length) {
      add('no-hook', '追踪/伏笔.md', '没留「埋的是什么」（老记录只有最新进展）：照卷纲伏笔表，在下次提交里补 hook', noHook.map((row) => row.id));
    }
    if (rows.length >= 10) {
      const top = rows.filter((row) => row.importance === '高').length;
      if (top * 5 >= rows.length * 4) {
        add('flat-importance', '追踪/伏笔.md', `${rows.length} 条伏笔里 ${top} 条标「高」：重要度分不出先后，续写状态卡挑不出该先顾哪条`);
      }
    }
    const tracked = new Set(rows.map((row) => row.id));
    if (plannedIds.size) {
      const unplanned = rows.filter((row) => !plannedIds.has(row.id)).map((row) => row.id);
      if (unplanned.length) {
        add('not-in-volume-plan', '大纲/卷纲', '写作中新增、卷纲伏笔表里没有的伏笔：按号追加进对应卷的伏笔表', unplanned);
      }
      const missing = [...plannedIds].filter(([id, info]) => !tracked.has(id) && info.planted !== null && info.planted <= last);
      if (missing.length) {
        add('not-in-tracking', '追踪/伏笔.md', '卷纲计划的埋设章已经写过、追踪里却没有登记', missing.map(([id, info]) => `${id}（${info.volume}，计划第${info.planted}章埋）`));
      }
    }
    if (climaxCards.length) {
      const loose = open.filter((row) => row.importance === '高' && !climaxPaid.has(row.id));
      if (loose.length) {
        add('not-tied-to-climax', '大纲/卷纲', '重要度高、却没挂在任何高潮上的伏笔：容易被一句话带过', loose.map(label));
      }
    }
    // 时间线：一直标着「部分揭示」却很久没动过的事件，多半是忘了改状态，或其实只是这一章的流水账。
    const events = Object.entries(state.timeline || {}).map(([id, event]) => ({ id, ...event }));
    const halfOpen = events.filter((event) => event.reveal_status === '部分揭示');
    const forgotten = halfOpen.filter((event) => last - event.updated_chapter >= staleAfter * 2);
    if (events.length >= 20 && forgotten.length * 5 >= events.length) {
      add(
        'timeline-stale-open',
        '追踪/时间线',
        `${events.length} 条时间线事件里 ${forgotten.length} 条标着「部分揭示」却 ${staleAfter * 2} 章以上没动过：` +
          '读者其实已经知道的改成「已揭示」，真还压着的留着（它们的编号列在 作者真相.md 开头）'
      );
    }
  } else if (stateText === null) {
    notes.push('还没有追踪数据（尚未写正文），伏笔一侧只核对了卷纲');
  }

  return {
    project,
    last_committed_chapter: last,
    counts: { volumes: volumes.length, climax_cards: climaxCards.length, planned_foreshadows: plannedIds.size },
    notes,
    gaps,
  };
}

function render(result) {
  const lines = [];
  lines.push(`伏笔与高潮体检：${result.project}`);
  lines.push(
    `已写到第 ${result.last_committed_chapter} 章；卷纲 ${result.counts.volumes} 份，高潮场景卡 ${result.counts.climax_cards} 张，卷纲登记伏笔 ${result.counts.planned_foreshadows} 条`
  );
  for (const note of result.notes) lines.push(`· ${note}`);
  if (!result.gaps.length) {
    lines.push('没有发现缺口。');
    return lines.join('\n');
  }
  for (const gap of result.gaps) {
    lines.push(`- [${gap.where}] ${gap.message}${gap.items.length ? `（${gap.items.length} 条）` : ''}`);
    if (gap.items.length && gap.items.every((item) => item.length <= 20)) {
      lines.push(`    ${gap.items.join('、')}`);
      continue;
    }
    for (const item of gap.items.slice(0, 12)) lines.push(`    ${item}`);
    if (gap.items.length > 12) lines.push(`    …另有 ${gap.items.length - 12} 条`);
  }
  lines.push(`共 ${result.gaps.length} 处（只报告、不拦截，逐条由作者判断）`);
  return lines.join('\n');
}

function main(argv) {
  let json = false;
  let strict = false;
  let project = null;
  let staleAfter = DEFAULT_STALE;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      console.log(usage());
      return 0;
    }
    if (arg === '--json') json = true;
    else if (arg === '--strict') strict = true;
    else if (arg === '--project') project = argv[(i += 1)];
    else if (arg === '--stale') staleAfter = Number(argv[(i += 1)]);
    else {
      console.error(`unknown argument: ${arg}\n${usage()}`);
      return 2;
    }
  }
  if (!project || !Number.isFinite(staleAfter) || staleAfter < 1) {
    console.error(usage());
    return 2;
  }
  if (!fs.existsSync(project)) {
    console.error(`project not found: ${project}`);
    return 2;
  }
  const result = analyze(path.resolve(project), staleAfter);
  console.log(json ? JSON.stringify(result, null, 2) : render(result));
  return strict && result.gaps.length ? 1 : 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { analyze, parseVolumeNumber, tableOf, sectionBody };
