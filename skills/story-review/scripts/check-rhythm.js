#!/usr/bin/env node
'use strict';

// 节奏体检：把细纲连起来看每章的松紧、分几场、目标字数、有没有爽点、用哪种讲法。
// 只报告、不拦截：单章合不合格由别的检查管，这里只看一串章是不是长成了一个样子。

const fs = require('fs');
const path = require('path');

const PACING = ['爆发', '推进', '蓄势', '缓冲', '日常'];
const PACING_ALIASES = { 过渡: '缓冲', 修炼: '蓄势', 铺垫: '蓄势', 高潮: '爆发', 感情或关系戏: '日常', 感情: '日常', 关系: '日常' };
const RELAXED = new Set(['缓冲', '日常']);
const PACING_MARK = { 爆发: '爆', 推进: '推', 蓄势: '蓄', 缓冲: '缓', 日常: '日' };
const SAME_SHAPE_RUN = 6;
const NO_RELAX_RUN = 12;
const PAYOFF_SHARE = 85;
const MIN_CHAPTERS = 20;
const STRIP_WIDTH = 50;

function usage() {
  return [
    'usage: check-rhythm.js --project DIR [--chapters A-B] [--json] [--strict]',
    '',
    '节奏体检（只报告、不拦截；--strict 时有值得看的地方退出码为 1）：',
    '  读 大纲/细纲_第N章.md 的「松紧」「分场」「字数目标」「爽点」「这章的讲法」，连成一条带子；',
    '  细纲没写「松紧」时，回退读卷纲「情绪弧线」里这一章的类型。',
    '  报：松紧各占多少、多少章没松过、连着多少章分场数相同、有爽点的章占多少、目标字数的范围、同一种讲法最长连用几章。',
  ].join('\n');
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  } catch (_err) {
    return null;
  }
}

function field(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^\\s*[-*+]\\s*\\*{0,2}${escaped}\\*{0,2}\\s*[：:]\\s*(.*)$`, 'm').exec(text);
  if (!match) return '';
  return match[1].replace(/\[待补充\]|\{[^}]*\}/g, '').trim();
}

function pacingOf(value) {
  if (!value) return null;
  for (const name of PACING) if (value.includes(name)) return name;
  for (const [alias, name] of Object.entries(PACING_ALIASES)) if (value.includes(alias)) return name;
  return null;
}

// 卷纲「情绪弧线」里逐章的类型：细纲没写松紧的老书用它回退。
function loadArcPacing(project) {
  const dir = path.join(project, '大纲');
  const byChapter = new Map();
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((name) => /^卷纲_第.+卷\.md$/.test(name));
  } catch (_err) {
    return byChapter;
  }
  for (const name of names) {
    const text = readText(path.join(dir, name)) || '';
    const start = text.search(/^#{1,6}\s.*情绪弧线/m);
    if (start < 0) continue;
    const rest = text.slice(start).split('\n').slice(1);
    for (const line of rest) {
      if (/^#{1,6}\s/.test(line)) break;
      const row = /^\|\s*第?\s*(\d+)\s*章?\s*\|(.*)$/.exec(line);
      if (!row) continue;
      const pacing = pacingOf(row[2].split('|').slice(0, 2).join(' '));
      if (pacing) byChapter.set(Number(row[1]), pacing);
    }
  }
  return byChapter;
}

function loadOutlines(project, range) {
  const dir = path.join(project, '大纲');
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch (_err) {
    return [];
  }
  const arc = loadArcPacing(project);
  const rows = [];
  for (const name of names) {
    const match = /^细纲_第0*(\d+)章\.md$/.exec(name);
    if (!match) continue;
    const chapter = Number(match[1]);
    if (range && (chapter < range[0] || chapter > range[1])) continue;
    const text = readText(path.join(dir, name)) || '';
    const scenesBlock = /^#{2,6}\s*分场.*\n([\s\S]*?)(?=^#{2,6}\s|(?![\s\S]))/m.exec(text);
    const scenes = scenesBlock ? (scenesBlock[1].match(/^\s*[-*+]\s*第[一二三四五六七八九十\d]+场/gm) || []).length : 0;
    const target = /字数目标[：:]\s*(?:约\s*)?(\d[\d,，]*)/.exec(text);
    const payoff = field(text, '爽点');
    const own = pacingOf(field(text, '松紧'));
    rows.push({
      chapter,
      pacing: own || arc.get(chapter) || null,
      pacing_source: own ? '细纲' : arc.has(chapter) ? '卷纲情绪弧线' : null,
      scenes: scenes || null,
      target: target ? Number(target[1].replace(/[,，]/g, '')) : null,
      payoff: payoff ? !/^(?:无|暂无)$|无显性爽点|无爽点|松章|过场章|本章无/.test(payoff) : null,
      narrative: (field(text, '这章的讲法').match(/中段切入|结果先行|旁人视角先行|双线交叉|信息差|悬念扣留|压缩与定格|留白收场|顺叙/) || [null])[0],
    });
  }
  return rows.sort((a, b) => a.chapter - b.chapter);
}

function longestRun(rows, keyOf) {
  let best = { length: 0, key: null, from: null, to: null };
  let current = null;
  for (const row of rows) {
    const key = keyOf(row);
    if (key === null || key === undefined) {
      current = null;
      continue;
    }
    if (current && current.key === key && row.chapter === current.to + 1) {
      current.length += 1;
      current.to = row.chapter;
    } else {
      current = { length: 1, key, from: row.chapter, to: row.chapter };
    }
    if (current.length > best.length) best = { ...current };
  }
  return best;
}

function quantile(sorted, fraction) {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] : null;
}

function share(count, total) {
  return total ? Math.round((count / total) * 100) : 0;
}

function analyze(project, range) {
  const rows = loadOutlines(project, range);
  const gaps = [];
  const add = (id, message) => gaps.push({ id, message });
  const result = { project, chapters: rows.length, range: rows.length ? [rows[0].chapter, rows[rows.length - 1].chapter] : null, gaps };
  if (!rows.length) return result;

  // 松紧
  const paced = rows.filter((row) => row.pacing);
  const pacingCount = Object.fromEntries(PACING.map((name) => [name, paced.filter((row) => row.pacing === name).length]));
  const relaxed = paced.filter((row) => RELAXED.has(row.pacing)).length;
  const noRelax = longestRun(paced, (row) => (RELAXED.has(row.pacing) ? null : '紧'));
  result.pacing = {
    known: paced.length,
    from_outline: rows.filter((row) => row.pacing_source === '细纲').length,
    from_volume_arc: rows.filter((row) => row.pacing_source === '卷纲情绪弧线').length,
    count: pacingCount,
    relaxed_share_pct: share(relaxed, paced.length),
    longest_without_relaxed: noRelax,
  };
  if (rows.length - paced.length > 0) {
    add('pacing-missing', `${rows.length - paced.length} 章细纲没写「松紧」，卷纲情绪弧线里也查不到这一章的类型`);
  }
  if (paced.length >= MIN_CHAPTERS && noRelax.length >= NO_RELAX_RUN) {
    add('no-relief', `第 ${noRelax.from}–${noRelax.to} 章连着 ${noRelax.length} 章没有一章缓冲或日常`);
  }

  // 分场
  const staged = rows.filter((row) => row.scenes);
  const sceneCount = {};
  for (const row of staged) sceneCount[row.scenes] = (sceneCount[row.scenes] || 0) + 1;
  const sameScenes = longestRun(staged, (row) => row.scenes);
  result.scenes = { known: staged.length, count: sceneCount, longest_same: sameScenes };
  if (staged.length >= MIN_CHAPTERS && sameScenes.length >= SAME_SHAPE_RUN) {
    add('same-scene-count', `第 ${sameScenes.from}–${sameScenes.to} 章连着 ${sameScenes.length} 章都是 ${sameScenes.key} 场`);
  }

  // 篇幅
  const targets = rows.map((row) => row.target).filter((n) => n).sort((a, b) => a - b);
  result.targets = { known: targets.length, min: targets[0] || null, p25: quantile(targets, 0.25), median: quantile(targets, 0.5), p75: quantile(targets, 0.75), max: targets[targets.length - 1] || null };
  if (targets.length >= MIN_CHAPTERS && result.targets.p75 - result.targets.p25 < 200) {
    add('flat-length', `目标字数挤在一起：一半的章落在 ${result.targets.p25}–${result.targets.p75} 字之间，松章与爆发章没有拉开`);
  }

  // 爽点
  const judged = rows.filter((row) => row.payoff !== null);
  const withPayoff = judged.filter((row) => row.payoff).length;
  const payoffRun = longestRun(judged, (row) => (row.payoff ? '有' : null));
  result.payoff = { known: judged.length, with_payoff: withPayoff, share_pct: share(withPayoff, judged.length), longest_every_chapter: payoffRun };
  if (judged.length >= MIN_CHAPTERS && result.payoff.share_pct >= PAYOFF_SHARE) {
    add('payoff-every-chapter', `${result.payoff.share_pct}% 的章都排了爽点，最长连着 ${payoffRun.length} 章（第 ${payoffRun.from}–${payoffRun.to} 章）章章有：爽点太密就没有落差`);
  }

  // 讲法
  const told = rows.filter((row) => row.narrative);
  const sameNarrative = longestRun(told, (row) => row.narrative);
  result.narrative = { known: told.length, longest_same: sameNarrative };
  if (told.length >= MIN_CHAPTERS && sameNarrative.length >= SAME_SHAPE_RUN) {
    add('same-narrative', `第 ${sameNarrative.from}–${sameNarrative.to} 章连着 ${sameNarrative.length} 章都用「${sameNarrative.key}」`);
  }

  // 带子：一章一个字，五十章一行
  const strip = [];
  for (let i = 0; i < rows.length; i += STRIP_WIDTH) {
    const chunk = rows.slice(i, i + STRIP_WIDTH);
    strip.push(`第${String(chunk[0].chapter).padStart(3, ' ')}章起 ${chunk.map((row) => (row.pacing ? PACING_MARK[row.pacing] : '·')).join('')}`);
  }
  result.strip = strip;
  return result;
}

function render(result) {
  const lines = [`节奏体检：${result.project}`];
  if (!result.chapters) {
    lines.push('没有找到细纲（大纲/细纲_第N章.md）。');
    return lines.join('\n');
  }
  lines.push(`细纲 ${result.chapters} 章（第 ${result.range[0]}–${result.range[1]} 章）`);
  const p = result.pacing;
  if (p.known) {
    const source = p.from_volume_arc ? `（${p.from_outline} 章取自细纲，${p.from_volume_arc} 章取自卷纲情绪弧线）` : '';
    lines.push(`· 松紧${source}：${PACING.map((name) => `${name} ${p.count[name]}`).join('、')}；缓冲与日常合计占 ${p.relaxed_share_pct}%`);
    if (p.longest_without_relaxed.length) {
      lines.push(`· 最长没松过：第 ${p.longest_without_relaxed.from}–${p.longest_without_relaxed.to} 章，连着 ${p.longest_without_relaxed.length} 章`);
    }
  }
  const s = result.scenes;
  if (s.known) {
    lines.push(`· 分场：${Object.entries(s.count).map(([n, c]) => `${n} 场 ${c} 章`).join('、')}；最长连着 ${s.longest_same.length} 章都是 ${s.longest_same.key} 场`);
  }
  const t = result.targets;
  if (t.known) lines.push(`· 目标字数：中位 ${t.median}，一半的章在 ${t.p25}–${t.p75}，最少 ${t.min}、最多 ${t.max}`);
  const y = result.payoff;
  if (y.known) lines.push(`· 爽点：${y.known} 章里 ${y.with_payoff} 章排了爽点（${y.share_pct}%）`);
  const n = result.narrative;
  if (n.known) lines.push(`· 讲法：${n.known} 章写了讲法，同一种最长连用 ${n.longest_same.length} 章（${n.longest_same.key}）`);
  if (p.known) {
    lines.push('松紧带子（爆 推 蓄 缓 日，· 是没标）：');
    for (const row of result.strip) lines.push(`  ${row}`);
  }
  if (!result.gaps.length) {
    lines.push('没有发现值得看的地方。');
  } else {
    lines.push('值得看一眼的地方（只报告、不拦截）：');
    for (const gap of result.gaps) lines.push(`- ${gap.message}`);
  }
  return lines.join('\n');
}

function main(argv) {
  let json = false;
  let strict = false;
  let project = null;
  let range = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      console.log(usage());
      return 0;
    }
    if (arg === '--json') json = true;
    else if (arg === '--strict') strict = true;
    else if (arg === '--project') project = argv[(i += 1)];
    else if (arg === '--chapters') {
      const found = /^(\d+)-(\d+)$/.exec(String(argv[(i += 1)] || ''));
      if (!found) {
        console.error(`--chapters 要写成 起-止\n${usage()}`);
        return 2;
      }
      range = [Number(found[1]), Number(found[2])];
    } else {
      console.error(`unknown argument: ${arg}\n${usage()}`);
      return 2;
    }
  }
  if (!project) {
    console.error(usage());
    return 2;
  }
  if (!fs.existsSync(project)) {
    console.error(`project not found: ${project}`);
    return 2;
  }
  const result = analyze(path.resolve(project), range);
  console.log(json ? JSON.stringify(result, null, 2) : render(result));
  return strict && result.gaps.length ? 1 : 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { analyze, pacingOf, longestRun };
