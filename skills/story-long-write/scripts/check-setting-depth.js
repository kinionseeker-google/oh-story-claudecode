#!/usr/bin/env node
'use strict';

// 设定体检：查设定层的几处栏目在不在、是不是空的——主题、世界常理、角色卡与势力卡的深度栏目、关系账。
// 只做「有没有填」的确定性核对，不判断填得好不好；全部是提醒，不阻断写作。

const fs = require('fs');
const path = require('path');
const { parseRules } = require('./check-world-logic');

const PROTAGONIST_MARK = '角色定位';
const PROTAGONIST_FIELDS = ['怕什么与放不下什么', '信什么', '招牌与出手', '禀赋与禁区', '会变成什么样', '怎么成长'];
const SUPPORTING_FIELDS = ['他自己要什么', '他信什么', '招牌与出手', '禀赋与禁区', '会变成什么样'];
const FACTION_FIELDS = ['图什么', '怕什么', '靠什么活', '内部矛盾'];
const SHOW_NAMES = 6;

function usage() {
  return [
    'Usage: node check-setting-depth.js [--json] [--strict] --project <书目录>',
    '',
    '核对设定层的栏目有没有填：全书梗概「这本书在问什么」、设定/世界观/世界常理.md、',
    '角色卡与势力卡的深度栏目、关系表「这段关系靠什么立住」。',
    '',
    '退出码：0 已核对（有缺口也是 0，缺口只是提醒）；加 --strict 时有缺口退 1；2 参数或读取错误。',
  ].join('\n');
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  } catch {
    return null;
  }
}

function listMarkdown(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

// 字段算「填了」：出现「字段名：内容」，且内容去掉占位符与标点后非空。
function fieldFilled(text, field) {
  const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = text.match(new RegExp(`^[\\s>*+-]*\\*{0,2}${escaped}\\*{0,2}\\s*[：:]\\s*(.*)$`, 'm'));
  if (!match) return false;
  return match[1].replace(/\[待补充\]|\{[^}]*\}/g, '').replace(/[\s、，,。;；｜|]/g, '').length > 0;
}

// 小节算「填了」：标题下到下一个同级标题之间，有非占位符的实际内容。
function sectionFilled(text, title) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^#{1,6}\s/.test(line) && line.includes(title));
  if (start < 0) return false;
  const level = lines[start].match(/^#+/)[0].length;
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const heading = lines[i].match(/^(#+)\s/);
    if (heading && heading[1].length <= level) break;
    body.push(lines[i]);
  }
  return body
    .filter((line) => !/^\s*\|?\s*[-:|\s]+\|?\s*$/.test(line))
    .some((line) => line.replace(/\{[^}]*\}/g, '').replace(/[\s|：:、，。\-*>]/g, '').replace(/问题|主角的答案|头号对手的答案|另一种答案|关系|一起经历过的事|谁为谁放弃过什么|还欠着什么/g, '').length > 0);
}

function summarize(missingByField, total, noun) {
  const gaps = [];
  // 整类卡片都没有的栏目并成一行：多半是早于这些栏目的旧项目，不逐栏刷屏。
  const absentEverywhere = total > 1 ? [...missingByField].filter(([, names]) => names.length === total).map(([field]) => field) : [];
  if (absentEverywhere.length) {
    gaps.push(`${total} 张${noun}都没有这些栏目：${absentEverywhere.join('、')}（旧卡可只补还会出场的）`);
  }
  for (const [field, names] of missingByField) {
    if (!names.length || absentEverywhere.includes(field)) continue;
    const shown = names.slice(0, SHOW_NAMES).join('、') + (names.length > SHOW_NAMES ? ` 等 ${names.length} 张` : '');
    gaps.push(`${total} 张${noun}里有 ${names.length} 张没填「${field}」：${shown}`);
  }
  return gaps;
}

function inspect(project) {
  const gaps = [];
  const setting = path.join(project, '设定');
  const add = (id, where, message) => gaps.push({ id, where, message });

  const synopsis = readText(path.join(setting, '全书梗概.md'));
  if (synopsis === null) add('theme', '设定/全书梗概.md', '还没有全书梗概');
  else if (!sectionFilled(synopsis, '这本书在问什么')) {
    add('theme', '设定/全书梗概.md', '没写「这本书在问什么」：一个没有标准答案的问题，以及主角、头号对手、关键配角各自的答案');
  }

  const worldLogic = readText(path.join(setting, '世界观', '世界常理.md'));
  if (worldLogic === null) {
    add('world-logic', '设定/世界观/世界常理.md', '没有世界常理表：非现实题材建议补建，现实题材可忽略');
  } else if (parseRules(worldLogic).length === 0) {
    add('world-logic', '设定/世界观/世界常理.md', '日常对照表的「不该出现的写法」一列还是空的，章节检查扫不到任何词');
  }

  const roleDir = path.join(setting, '角色');
  const roleFiles = listMarkdown(roleDir);
  if (!roleFiles.length) add('characters', '设定/角色/', '还没有角色卡');
  const leadMissing = new Map(PROTAGONIST_FIELDS.map((field) => [field, []]));
  const supportMissing = new Map(SUPPORTING_FIELDS.map((field) => [field, []]));
  let leads = 0;
  let supports = 0;
  for (const file of roleFiles) {
    const text = readText(path.join(roleDir, file)) || '';
    const isLead = text.includes(PROTAGONIST_MARK);
    const [fields, bucket] = isLead ? [PROTAGONIST_FIELDS, leadMissing] : [SUPPORTING_FIELDS, supportMissing];
    if (isLead) leads += 1;
    else supports += 1;
    for (const field of fields) {
      if (!fieldFilled(text, field)) bucket.get(field).push(file.replace(/\.md$/, ''));
    }
  }
  for (const message of summarize(leadMissing, leads, '主角卡')) add('character-depth', '设定/角色/', message);
  for (const message of summarize(supportMissing, supports, '配角卡')) add('character-depth', '设定/角色/', message);

  const factionDir = path.join(setting, '势力');
  const factionFiles = listMarkdown(factionDir);
  if (!factionFiles.length) {
    add('factions', '设定/势力/', '没有势力卡：反复出场的势力各建一张（图什么、怕什么、靠什么活、内部矛盾）');
  } else {
    const factionMissing = new Map(FACTION_FIELDS.map((field) => [field, []]));
    for (const file of factionFiles) {
      const text = readText(path.join(factionDir, file)) || '';
      for (const field of FACTION_FIELDS) {
        if (!fieldFilled(text, field)) factionMissing.get(field).push(file.replace(/\.md$/, ''));
      }
    }
    for (const message of summarize(factionMissing, factionFiles.length, '势力卡')) add('faction-depth', '设定/势力/', message);
  }

  const relations = readText(path.join(setting, '关系.md'));
  if (relations !== null && !sectionFilled(relations, '这段关系靠什么立住')) {
    add('relationship-ledger', '设定/关系.md', '没写「这段关系靠什么立住」：一起经历过的事、谁为谁放弃过什么、还欠着什么');
  }

  // 诗文典故库是作者选做的：建了才查，没建不提。
  const literary = readText(path.join(setting, '世界观', '诗文典故库.md'));
  if (literary !== null) {
    const literaryFile = '设定/世界观/诗文典故库.md';
    if (!['可以直接引', '自己拟', '不用'].some((field) => fieldFilled(literary, field))) {
      add('literary', literaryFile, '「取材范围」还是空的：哪些可以直接引、哪些自己拟、哪些不用');
    }
    const entries = literary
      .split(/\r?\n/)
      .filter((line) => /^\s*\|/.test(line) && !/^\s*\|?\s*[-:|\s]+\|?\s*$/.test(line) && !/内容\s*\|\s*出处/.test(line))
      .filter((line) => line.replace(/\{[^}]*\}/g, '').replace(/[\s|]/g, '').length > 0);
    if (!entries.length) add('literary', literaryFile, '「备用条目」还没有内容：设定阶段先备一批，写正文时再补');
    const noVoice = roleFiles
      .filter((file) => !fieldFilled(readText(path.join(roleDir, file)) || '', '说话的底色'))
      .map((file) => file.replace(/\.md$/, ''));
    if (noVoice.length) {
      const shown = noVoice.slice(0, 5).join('、') + (noVoice.length > 5 ? ` 等 ${noVoice.length} 人` : '');
      add('literary', '设定/角色/', `角色卡没写「说话的底色」（引什么、哪类话不会从他嘴里出来）：${shown}`);
    }
  }

  return { project, counts: { protagonists: leads, supporting: supports, factions: factionFiles.length }, gaps };
}

function main(argv) {
  let json = false;
  let strict = false;
  let project = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      console.log(usage());
      return 0;
    }
    if (arg === '--json') json = true;
    else if (arg === '--strict') strict = true;
    else if (arg === '--project') {
      project = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--project=')) project = arg.slice('--project='.length);
    else {
      console.error(`ERROR: 未知参数 ${arg}\n\n${usage()}`);
      return 2;
    }
  }
  if (!project) {
    console.error(`ERROR: 缺少 --project\n\n${usage()}`);
    return 2;
  }
  const root = path.resolve(project);
  if (!fs.existsSync(path.join(root, '设定'))) {
    console.error(`ERROR: ${root} 下没有 设定/ 目录`);
    return 2;
  }
  const result = inspect(root);
  if (json) {
    process.stdout.write(`${JSON.stringify({ ok: result.gaps.length === 0, strict, ...result }, null, 2)}\n`);
  } else if (!result.gaps.length) {
    console.log('设定体检：没有缺口。');
  } else {
    console.log(`设定体检：${result.gaps.length} 处缺口（只是提醒，补不补由作者定）`);
    for (const gap of result.gaps) console.log(`- ${gap.where}　${gap.message}`);
  }
  return strict && result.gaps.length ? 1 : 0;
}

module.exports = { inspect, fieldFilled, sectionFilled };

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
