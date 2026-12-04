#!/usr/bin/env node
'use strict';

// 技法汇总：只读已落盘的章节摘要（「讲法」「日常用词」「出手记录」「场外行动」「取舍」五行）与原文，不调模型。
// 产出 剧情/讲法.md（每种讲法用了多少、隔几章换一次、示范章）
// 与 设定/世界观/世界常理.md（本世界的日常用词按出现章数排序 + 原文零命中的凡俗词候选）。

const fs = require('fs');
const path = require('path');

const GENERATED_MARK = '<!-- 由 craft_digest.js 生成';
const OPENINGS = ['中段切入', '结果先行', '旁人视角先行', '双线交叉', '信息差', '悬念扣留', '压缩与定格', '留白收场', '顺叙'];
const OPENING_ALIASES = { 倒叙: '结果先行', 插叙: '结果先行', 旁观视角: '旁人视角先行', 他人视角: '旁人视角先行', 双线: '双线交叉', 平铺: '顺叙', 按时间顺序: '顺叙' };
const CATEGORIES = ['照明取暖', '钱货交易', '赶路载具', '传信通讯', '疗伤治病', '计时度量', '称谓官职', '文书凭证', '饮食起居', '争端裁决'];
// 古风凡俗词表：修仙、玄幻、高武等非现实古风题材里最容易被顺手写进去的现实用词。
// 其他题材（科幻、都市异能）用 --mundane-file 换成自己的表，每行「类别：词、词」。
const ANCIENT_MUNDANE = {
  照明取暖: ['油灯', '蜡烛', '烛台', '火折子', '灯笼', '火把', '炭盆'],
  钱货交易: ['铜钱', '铜板', '银两', '银子', '碎银', '银票', '文钱'],
  赶路载具: ['马车', '驿站', '骡车', '轿子', '牛车', '车夫', '船夫'],
  传信通讯: ['书信', '信鸽', '驿卒', '飞鸽传书', '家书', '捎口信'],
  疗伤治病: ['郎中', '大夫', '汤药', '药铺', '抓药', '煎药', '金疮药'],
  计时度量: ['更夫', '打更', '铜壶滴漏', '日晷'],
  称谓官职: ['下官', '草民', '老爷', '衙役', '捕快', '县令', '官府', '卑职'],
  文书凭证: ['笔墨', '账本', '画押', '状纸', '收据', '路引', '砚台'],
  饮食起居: ['灶台', '柴火', '米缸', '炊烟', '客栈', '茶摊', '酒肆'],
  争端裁决: ['衙门', '报官', '官司', '升堂', '公堂', '告状'],
};
const TOP_TERMS = 8;
const SAMPLE_CHAPTERS = 3;

function usage() {
  return [
    'Usage: node craft_digest.js --root <拆文目录> [--write] [--force] [--json] [--mundane-file FILE]',
    '',
    '汇总章节摘要里的「讲法」「日常用词」「出手记录」「场外行动」「取舍」五行，并在 原文/原文.txt 里数凡俗词出现次数。',
    '  --write         写出 剧情/讲法.md、主角不在场时.md、取舍.md 与 设定/世界观/世界常理.md、出手与场面.md（缺省只打印汇总）',
    '  --force         目标文件不是本脚本生成的也覆盖（缺省拒绝覆盖手写文件）',
    '  --mundane-file  换用自己的凡俗词表，每行「类别：词、词」；缺省用内置古风词表',
    '',
    '退出码：0 完成；2 参数或读取错误。摘要里没有这两行时照常退 0 并说明没有可汇总的内容。',
  ].join('\n');
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

function fieldValue(text, name) {
  const match = new RegExp(`^\\*\\*${name}\\*\\*\\s*[：:]\\s*(\\S.*)$`, 'm').exec(text);
  return match ? match[1].trim() : '';
}

function loadSummaries(root) {
  const dir = path.join(root, '章节');
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const rows = [];
  for (const name of names) {
    const match = /^第(\d+)章_摘要\.md$/.exec(name);
    if (!match) continue;
    const text = readText(path.join(dir, name)) || '';
    rows.push({ chapter: Number(match[1]), narrative: fieldValue(text, '讲法'),
      daily: fieldValue(text, '日常用词'),
      moves: fieldValue(text, '出手记录'),
      offscreen: fieldValue(text, '场外行动'),
      choices: fieldValue(text, '取舍'),
      scenes: fieldValue(text, '分场'),
      rhythm: fieldValue(text, '三维节奏'),
      tones: [...text.matchAll(/基调[：:]\s*([^\s|｜]+)/g)].map((found) => found[1]),
      points: (text.match(/^P\d+ \*\*/gm) || []).length,
    });
  }
  return rows.sort((a, b) => a.chapter - b.chapter);
}

function openingOf(value) {
  const head = value.split(/[｜|]/)[0].replace(/^切入\s*[：:]?\s*/, '').trim();
  for (const name of OPENINGS) if (head.includes(name)) return name;
  for (const [alias, name] of Object.entries(OPENING_ALIASES)) if (head.includes(alias)) return name;
  return head ? '其他' : '';
}

function narrativeDigest(rows) {
  const tagged = rows.map((row) => ({ chapter: row.chapter, opening: openingOf(row.narrative), raw: row.narrative })).filter((row) => row.opening);
  const counts = new Map();
  const samples = new Map();
  let longest = { opening: '', length: 0, from: 0, to: 0 };
  let run = { opening: '', length: 0, from: 0, to: 0 };
  let switches = 0;
  let previous = null;
  for (const row of tagged) {
    counts.set(row.opening, (counts.get(row.opening) || 0) + 1);
    if (!samples.has(row.opening)) samples.set(row.opening, []);
    if (samples.get(row.opening).length < SAMPLE_CHAPTERS) samples.get(row.opening).push(row.chapter);
    const contiguous = previous && row.chapter === previous.chapter + 1 && row.opening === previous.opening;
    run = contiguous ? { ...run, length: run.length + 1, to: row.chapter } : { opening: row.opening, length: 1, from: row.chapter, to: row.chapter };
    if (previous && row.opening !== previous.opening) switches += 1;
    if (run.length > longest.length) longest = { ...run };
    previous = row;
  }
  const distribution = [...counts].sort((a, b) => b[1] - a[1]).map(([opening, count]) => ({
    opening,
    count,
    share: tagged.length ? Math.round((count / tagged.length) * 100) : 0,
    samples: samples.get(opening),
  }));
  return {
    chapters_with_field: tagged.length,
    chapters_total: rows.length,
    distribution,
    longest_run: longest,
    average_run: tagged.length ? Number((tagged.length / (switches + 1)).toFixed(1)) : 0,
  };
}

function parseDaily(value) {
  const pairs = [];
  if (!value || value === '无') return pairs;
  for (const part of value.split(/[；;]/)) {
    const match = /^\s*([^：:]+)[：:]\s*(.+)$/.exec(part);
    if (!match) continue;
    const category = match[1].trim();
    for (const term of match[2].split(/[、，,]/).map((item) => item.replace(/[「」“”"'`]/g, '').trim())) {
      if ([...term].length >= 2 && term !== '无') pairs.push([category, term]);
    }
  }
  return pairs;
}

function dailyDigest(rows) {
  const byCategory = new Map();
  let chaptersWithField = 0;
  for (const row of rows) {
    const pairs = parseDaily(row.daily);
    if (!pairs.length) continue;
    chaptersWithField += 1;
    const seen = new Set();
    for (const [category, term] of pairs) {
      const key = `${category}\u0000${term}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!byCategory.has(category)) byCategory.set(category, new Map());
      byCategory.get(category).set(term, (byCategory.get(category).get(term) || 0) + 1);
    }
  }
  const categories = {};
  for (const [category, terms] of byCategory) {
    categories[category] = [...terms].sort((a, b) => b[1] - a[1]).map(([term, chapters]) => ({ term, chapters }));
  }
  return { chapters_with_field: chaptersWithField, categories };
}

function loadMundane(file) {
  if (!file) return ANCIENT_MUNDANE;
  const text = readText(file);
  if (text === null) throw new Error(`读不到凡俗词表：${file}`);
  const table = {};
  for (const line of text.split('\n')) {
    const match = /^\s*[-*]?\s*([^：:#|]+)[：:]\s*(.+)$/.exec(line);
    if (!match) continue;
    const terms = match[2].split(/[、，,]/).map((item) => item.trim()).filter((item) => [...item].length >= 2);
    if (terms.length) table[match[1].trim()] = terms;
  }
  if (!Object.keys(table).length) throw new Error(`凡俗词表里没有可用的「类别：词、词」行：${file}`);
  return table;
}

function countOccurrences(text, term) {
  let count = 0;
  for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + term.length)) count += 1;
  return count;
}

function mundaneScan(root, table) {
  const original = readText(path.join(root, '原文', '原文.txt'));
  if (original === null) return { scanned: false, absent: {}, present: {} };
  const absent = {};
  const present = {};
  for (const [category, terms] of Object.entries(table)) {
    for (const term of terms) {
      const count = countOccurrences(original, term);
      const bucket = count === 0 ? absent : present;
      if (!bucket[category]) bucket[category] = [];
      bucket[category].push(count === 0 ? term : { term, count, context: contextOf(original, original.indexOf(term), term.length) });
    }
  }
  return { scanned: true, absent, present };
}

// 「人物｜…｜…；人物｜…｜…」式的多条记录：分号分条，竖线分段，空段与「无」记为空串。
function parseEntries(value, size) {
  if (!value || value.trim() === '无') return [];
  const entries = [];
  for (const part of value.split(/[；;]/)) {
    const cells = part.split(/[｜|]/).map((cell) => cell.trim());
    if (!cells[0] || cells[0] === '无') continue;
    while (cells.length < size) cells.push('');
    entries.push(cells.slice(0, size).map((cell) => (cell === '无' ? '' : cell)));
  }
  return entries;
}

function firstFilled(values) {
  return values.find((item) => item) || '';
}

function uniqueFilled(values, limit) {
  return [...new Set(values.filter((item) => item))].slice(0, limit);
}

// 命中词前后各取十来个字，供人一眼判断是不是真的在用这个词（字面匹配会把「一把火把」当成火把）。
function contextOf(text, at, length) {
  if (at < 0) return '';
  return text.slice(Math.max(0, at - 10), at + length + 10).replace(/\s+/g, ' ').trim();
}

// 同一招在不同章常被写成略有出入的说法：去掉括注与首尾空白后再归并。
function normalizeMove(raw) {
  const cleaned = String(raw || '').replace(/[（(][^）)]*[）)]/g, '').replace(/[「」『』“”"']/g, '').trim();
  return cleaned || '（未具名）';
}

// 出手记录：人物｜招名｜起手｜声光｜代价｜靠什么赢
// （旧格式第三段是「首次/再次」，认出后跳过；首次亮相一律由脚本按章号判，不采信提取时的自述。）
function movesDigest(rows) {
  const people = new Map();
  let chaptersWithField = 0;
  for (const row of rows) {
    const entries = parseEntries(row.moves, 7);
    if (!entries.length) continue;
    chaptersWithField += 1;
    for (const cells of entries) {
      const legacy = /^(首次|再次|首|再)$/.test(cells[2]);
      const [opening, look, cost, edge] = legacy ? cells.slice(3, 7) : cells.slice(2, 6);
      const person = cells[0];
      const key = normalizeMove(cells[1]);
      if (!people.has(person)) people.set(person, new Map());
      const moves = people.get(person);
      if (!moves.has(key)) moves.set(key, { move: key, chapters: [], debut: row.chapter, openings: [], looks: [], costs: [], edges: [] });
      const item = moves.get(key);
      item.chapters.push(row.chapter);
      item.openings.push(opening);
      item.looks.push(look);
      item.costs.push(cost);
      item.edges.push(edge);
    }
  }
  const table = [...people].map(([person, moves]) => {
    const list = [...moves.values()].sort((a, b) => b.chapters.length - a.chapters.length || a.debut - b.debut);
    return {
      person,
      uses: list.reduce((sum, item) => sum + item.chapters.length, 0),
      moves: list.map((item) => ({
        move: item.move,
        uses: item.chapters.length,
        debut: item.debut,
        chapters: [...new Set(item.chapters)],
        opening: firstFilled(item.openings),
        look: firstFilled(item.looks),
        costs: uniqueFilled(item.costs, 2),
        edges: uniqueFilled(item.edges, 2),
      })),
    };
  });
  return { chapters_with_field: chaptersWithField, people: table.sort((a, b) => b.uses - a.uses) };
}

function renderMoves(digest, title) {
  // 出手两次以上的人进主表；只露过一手的路人与一次性对手折成一行，不占表。
  const main = digest.people.filter((entry) => entry.uses >= 2);
  const minor = digest.people.filter((entry) => entry.uses < 2);
  const rows = main.map((entry) => {
    const top = entry.moves[0];
    const names = entry.moves.slice(0, 4).map((item) => `${item.move}（${item.uses} 次）`).join('、');
    const costs = uniqueFilled(entry.moves.flatMap((item) => item.costs), 2).join('；');
    return `| ${cell(entry.person)} | ${cell(names)} | ${cell(top.opening)} | ${cell(top.look)} | ${cell(costs)} |`;
  });
  const debutRows = main
    .flatMap((entry) => entry.moves.map((item) => ({ chapter: item.debut, line: `| 第${item.debut}章 | ${cell(entry.person)} | ${cell(item.move)} | ${item.uses > 1 ? `之后第${item.chapters.slice(1).join('、')}章再用` : '只用过这一次'} | ${cell(item.edges.join('；'))} |` })))
    .sort((a, b) => a.chapter - b.chapter)
    .map((item) => item.line);
  return [
    `# 出手与场面：${title}`,
    '',
    `${GENERATED_MARK}，统计自 ${digest.chapters_with_field} 章摘要的「出手记录」行；同一招按招名归并，首次亮相按章号判定，起手与声光取第一次记下的写法。只借「怎么写」，招式本身不搬。 -->`,
    '',
    '## 招牌路数表',
    '| 门派或人物 | 核心路数 | 起手特征 | 固定声光 | 代价与破绽 |',
    '|---|---|---|---|---|',
    ...rows,
    '',
    ...(minor.length
      ? ['## 只出手一次的', minor.map((entry) => `${entry.person}（${entry.moves[0].move}）`).join('、'), '']
      : []),
    '## 首次亮相在哪几章',
    '想看对标书怎么写一招的第一次出场、再次出现时又怎么写，按章号读原文。',
    '',
    '| 首次亮相 | 人物 | 招或手段 | 之后 | 靠什么赢 |',
    '|---|---|---|---|---|',
    ...debutRows,
    '',
  ].join('\n');
}

// 场外行动：谁｜做了什么｜对主角的影响
function offscreenDigest(rows) {
  const events = [];
  const actors = new Map();
  for (const row of rows) {
    for (const [actor, action, impact] of parseEntries(row.offscreen, 3)) {
      events.push({ chapter: row.chapter, actor, action, impact });
      actors.set(actor, (actors.get(actor) || 0) + 1);
    }
  }
  return {
    chapters_with_field: new Set(events.map((item) => item.chapter)).size,
    events,
    actors: [...actors].sort((a, b) => b[1] - a[1]).map(([actor, count]) => ({ actor, count })),
  };
}

// 取舍：谁｜在什么之间选｜放弃了什么｜为了什么
function choicesDigest(rows) {
  const choices = [];
  const people = new Map();
  for (const row of rows) {
    for (const [person, between, gaveUp, forWhat] of parseEntries(row.choices, 4)) {
      choices.push({ chapter: row.chapter, person, between, gave_up: gaveUp, for_what: forWhat });
      people.set(person, (people.get(person) || 0) + 1);
    }
  }
  return {
    chapters_with_field: new Set(choices.map((item) => item.chapter)).size,
    choices,
    people: [...people].sort((a, b) => b[1] - a[1]).map(([person, count]) => ({ person, count })),
  };
}

function cell(value) {
  return String(value || '').replace(/\|/g, '／').replace(/\n/g, ' ');
}

// 招名在原文里站住了吗：拿提取到的招名回原文数出现次数，并看有没有带书名号或引号。
// 0 次＝提取时概括的说法，原文只写了动作没给名字；带书名号或反复出现的才算立住的招名。
function namingDigest(original, digest) {
  if (original === null) return [];
  const rows = [];
  for (const entry of digest.people.filter((item) => item.uses >= 2)) {
    for (const move of entry.moves) {
      const name = move.move;
      const quoted = ['《', '「', '『', '“'].some((open, index) => original.includes(open + name + ['》', '」', '』', '”'][index]));
      rows.push({ person: entry.person, move: name, count: name === '（未具名）' ? 0 : countOccurrences(original, name), quoted });
    }
  }
  return rows;
}

function renderNaming(naming) {
  if (!naming.length) return '';
  const verdict = (row) => {
    if (row.quoted) return '立住了（带书名号或引号）';
    if (row.count >= 3) return '立住了（反复出现）';
    if (row.count >= 1) return '只是一句描述';
    return '原文没有这个说法，是提取时概括的';
  };
  const unnamed = new Map();
  for (const row of naming) {
    if (!unnamed.has(row.person)) unnamed.set(row.person, { total: 0, standing: 0 });
    const tally = unnamed.get(row.person);
    tally.total += 1;
    if (row.quoted || row.count >= 3) tally.standing += 1;
  }
  const faceless = [...unnamed].filter(([, tally]) => tally.standing === 0).map(([person]) => person);
  return [
    '## 招名在原文里站住了吗',
    '拿上面的招名回原文数次数，只是如实列出来。不是每一招都要有名字：一次性的出手写清动作就够；要不要给谁的看家本事起名，由作者定。',
    '',
    '| 人物 | 招或手段 | 原文出现次数 | 判断 |',
    '|---|---|---:|---|',
    ...naming.map((row) => `| ${cell(row.person)} | ${cell(row.move)} | ${row.count} | ${verdict(row)} |`),
    '',
    faceless.length ? `目前没有立住招名的：${faceless.join('、')}（供参考，不是毛病）。` : '主表里的人都至少有一个立住的招名。',
    '',
  ].join('\n');
}

function renderOffscreen(digest, title) {
  return [
    `# 主角不在场时：${title}`,
    '',
    `${GENERATED_MARK}，统计自 ${digest.chapters_with_field} 章摘要的「场外行动」行。看的是：谁有自己的事在办，世界在主角不看的地方怎么动。 -->`,
    '',
    '## 谁在自己动',
    '| 人物或势力 | 场外行动次数 |',
    '|---|---:|',
    ...digest.actors.map((item) => `| ${cell(item.actor)} | ${item.count} |`),
    '',
    '## 逐条记录',
    '| 章 | 谁 | 做了什么 | 对主角的影响 |',
    '|---|---|---|---|',
    ...digest.events.map((item) => `| 第${item.chapter}章 | ${cell(item.actor)} | ${cell(item.action)} | ${cell(item.impact)} |`),
    '',
  ].join('\n');
}

function renderChoices(digest, title) {
  return [
    `# 取舍：${title}`,
    '',
    `${GENERATED_MARK}，统计自 ${digest.chapters_with_field} 章摘要的「取舍」行。同一个人反复放弃同一类东西，就是他信什么；全书反复出现的两难，就是这本书在问什么。 -->`,
    '',
    '## 谁在做选择',
    '| 人物 | 取舍次数 |',
    '|---|---:|',
    ...digest.people.map((item) => `| ${cell(item.person)} | ${item.count} |`),
    '',
    '## 逐条记录',
    '| 章 | 谁 | 在什么之间选 | 放弃了什么 | 为了什么 |',
    '|---|---|---|---|---|',
    ...digest.choices.map((item) => `| 第${item.chapter}章 | ${cell(item.person)} | ${cell(item.between)} | ${cell(item.gave_up)} | ${cell(item.for_what)} |`),
    '',
  ].join('\n');
}

function renderNarrative(digest, title) {
  const lines = [
    `# 讲法分布：${title}`,
    '',
    `${GENERATED_MARK}，统计自 ${digest.chapters_with_field} 章摘要的「讲法」行（共 ${digest.chapters_total} 章摘要）；改了摘要后重跑覆盖。 -->`,
    '',
    '## 每种讲法用了多少',
    '| 讲法 | 章数 | 占比 | 示范章 |',
    '|---|---:|---:|---|',
    ...digest.distribution.map((row) => `| ${row.opening} | ${row.count} | ${row.share}% | ${row.samples.map((n) => `第${n}章`).join('、')} |`),
    '',
    '## 换讲法的节奏',
    `- 平均连用 ${digest.average_run} 章换一次讲法。`,
    `- 同一种讲法最长连用 ${digest.longest_run.length} 章（${digest.longest_run.opening}，第${digest.longest_run.from}–${digest.longest_run.to}章）。`,
    '',
    '## 怎么用',
    '排细纲填「这章的讲法」时对照上表：对标书常用哪几种、隔几章换一次；想看具体写法，按示范章号读对应的章节摘要或原文。只借讲法，不照搬情节。',
    '',
  ];
  return lines.join('\n');
}

function renderWorldLogic(daily, scan, title) {
  const categories = [...new Set([...CATEGORIES, ...Object.keys(daily.categories), ...Object.keys(scan.absent)])];
  const rows = categories
    .filter((category) => daily.categories[category] || scan.absent[category])
    .map((category) => {
      const used = (daily.categories[category] || []).slice(0, TOP_TERMS).map((item) => item.term).join('、');
      const banned = (scan.absent[category] || []).join('、');
      return `| ${category} | ${used} | ${banned} |`;
    });
  const presentRows = Object.entries(scan.present).flatMap(([category, items]) => items.map((item) => `| ${category} | ${item.term} | ${item.count} | ${cell(item.context)} |`));
  const lines = [
    `# 世界常理（起步表）：${title}`,
    '',
    `${GENERATED_MARK}，「本世界怎么做」来自 ${daily.chapters_with_field} 章摘要的「日常用词」行，按出现章数排序取前 ${TOP_TERMS} 个；「不该出现的写法」是凡俗词表里在原文中一次都没出现的词。抄进本书 设定/世界观/世界常理.md 后按本书改。 -->`,
    '',
    '## 日常对照表',
    '| 类别 | 本世界怎么做 | 不该出现的写法 |',
    '|---|---|---|',
    ...rows,
    '',
    '## 原文里出现过的凡俗词',
    scan.scanned
      ? '这些词在原文里出现过。先看上下文是不是真的在用这个词（字面匹配会把「一把火把」当成火把），确实在用的再回原文看是什么场合，决定写不写进「允许例外的场合」。'
      : '没有找到 原文/原文.txt，未做凡俗词扫描；上表右列为空，需要自己填。',
    '',
    ...(presentRows.length ? ['| 类别 | 词 | 出现次数 | 第一处上下文 |', '|---|---|---:|---|', ...presentRows, ''] : []),
    '## 允许例外的场合',
    '{对照上一节，写明哪些地方、哪类人可以出现凡俗事物}',
    '',
    '## 全书底线',
    '{三到六条不可违背的世界事实，一条一行；这一节脚本提取不了，由作者写}',
    '',
  ];
  return lines.join('\n');
}

function writeGenerated(file, content, force) {
  const existing = readText(file);
  if (existing !== null && !existing.includes(GENERATED_MARK) && !force) {
    return { file, written: false, reason: '已有手写文件，未覆盖（确认要覆盖加 --force）' };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  return { file, written: true };
}

const RELAXED_TONES = new Set(['轻松', '温馨', '甜']);
const PAYOFF_TONES = new Set(['爽', '热血']);

function quantile(sorted, fraction) {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] : null;
}

function spread(values) {
  const sorted = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return { min: sorted[0], p25: quantile(sorted, 0.25), median: quantile(sorted, 0.5), p75: quantile(sorted, 0.75), max: sorted[sorted.length - 1] };
}

function longestRun(items, keyOf) {
  let best = { length: 0, key: null, from: null, to: null };
  let current = null;
  for (const item of items) {
    const key = keyOf(item);
    if (key === null || key === undefined) {
      current = null;
      continue;
    }
    if (current && current.key === key && item.chapter === current.to + 1) {
      current.length += 1;
      current.to = item.chapter;
    } else {
      current = { length: 1, key, from: item.chapter, to: item.chapter };
    }
    if (current.length > best.length) best = { ...current };
  }
  return best;
}

// 单章字数取自 chapter_index.csv；标题里可能有逗号，按带引号的 CSV 读。
function chapterLengths(root) {
  const text = readText(path.join(root, 'chapter_index.csv'));
  if (!text) return [];
  const parse = (line) => {
    const cells = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') {
        cells.push(cell);
        cell = '';
      } else cell += ch;
    }
    cells.push(cell);
    return cells;
  };
  const lines = text.split('\n').filter((line) => line.trim());
  const header = parse(lines[0]);
  const at = header.indexOf('char_count');
  if (at < 0) return [];
  return lines.slice(1).map((line) => Number(parse(line)[at])).filter((n) => n > 0);
}

// 节奏统计：全从已落盘的逐章摘要里数，不重读原文。基调是逐章提取时打的标签，看的是占比与起伏，不看单章。
function rhythmDigest(rows, root) {
  const toned = rows.filter((row) => row.tones.length);
  if (!toned.length) return { chapters: 0 };
  const share = (count, total) => (total ? Math.round((count / total) * 100) : 0);

  const toneCount = new Map();
  for (const row of toned) for (const tone of row.tones) toneCount.set(tone, (toneCount.get(tone) || 0) + 1);
  const totalTones = [...toneCount.values()].reduce((sum, n) => sum + n, 0);
  const toneShare = [...toneCount].sort((a, b) => b[1] - a[1]).map(([tone, count]) => ({ tone, share: share(count, totalTones) }));

  const shaped = toned.map((row) => {
    const tally = new Map();
    for (const tone of row.tones) tally.set(tone, (tally.get(tone) || 0) + 1);
    const dominant = [...tally].sort((a, b) => b[1] - a[1])[0][0];
    const relaxed = row.tones.filter((tone) => RELAXED_TONES.has(tone)).length * 2 >= row.tones.length;
    const payoff = row.tones.some((tone) => PAYOFF_TONES.has(tone));
    return { chapter: row.chapter, dominant, relaxed, payoff };
  });
  const relaxedChapters = shaped.filter((row) => row.relaxed);
  const payoffChapters = shaped.filter((row) => row.payoff).map((row) => row.chapter);
  const gaps = payoffChapters.slice(1).map((chapter, index) => chapter - payoffChapters[index]);

  const strengthOf = (text) => {
    const digit = /情绪[^｜|]*?(\d)\s*\/\s*5/.exec(text);
    if (digit) return Number(digit[1]) >= 4 ? '强' : Number(digit[1]) <= 2 ? '弱' : '中';
    const word = /情绪[^｜|]*?(强|中|弱)/.exec(text);
    return word ? word[1] : null;
  };
  const strengths = { 强: 0, 中: 0, 弱: 0 };
  let strengthKnown = 0;
  for (const row of rows) {
    const level = strengthOf(row.rhythm || '');
    if (level) {
      strengths[level] += 1;
      strengthKnown += 1;
    }
  }

  const sceneRows = rows
    .map((row) => ({ chapter: row.chapter, scenes: Number((/(\d+)\s*场/.exec(row.scenes || '') || [])[1]) }))
    .filter((row) => row.scenes > 0);
  const sceneCount = {};
  for (const row of sceneRows) sceneCount[row.scenes] = (sceneCount[row.scenes] || 0) + 1;

  return {
    chapters: toned.length,
    range: [toned[0].chapter, toned[toned.length - 1].chapter],
    tone_share: toneShare,
    relaxed_chapter_share_pct: share(relaxedChapters.length, toned.length),
    longest_without_relaxed: longestRun(shaped, (row) => (row.relaxed ? null : '紧')),
    longest_same_dominant: longestRun(shaped, (row) => row.dominant),
    payoff_chapter_share_pct: share(payoffChapters.length, toned.length),
    payoff_gap: spread(gaps),
    strength: strengthKnown ? { known: strengthKnown, ...Object.fromEntries(Object.entries(strengths).map(([k, v]) => [k, share(v, strengthKnown)])) } : null,
    scenes: sceneRows.length ? { known: sceneRows.length, count: sceneCount, longest_same: longestRun(sceneRows, (row) => row.scenes) } : null,
    points_per_chapter: spread(toned.map((row) => row.points).filter((n) => n > 0)),
    chapter_length: spread(chapterLengths(root)),
  };
}

function renderRhythm(digest, title) {
  const lines = [
    `${GENERATED_MARK}，重跑会覆盖 -->`,
    `# 节奏统计：${title}`,
    '',
    `> 从第 ${digest.range[0]}–${digest.range[1]} 章共 ${digest.chapters} 份逐章摘要里数出来的。基调是逐章提取时打的标签，单章可能有出入，看的是占比与起伏。给新书定松紧和爽点间隔时拿它当刻度，不照搬数字。`,
    '',
    '## 松与紧',
    '',
    `- 情节点基调占比：${digest.tone_share.slice(0, 8).map((row) => `${row.tone} ${row.share}%`).join('、')}`,
    `- 整章以轻松、温馨、甜为主的章占 ${digest.relaxed_chapter_share_pct}%`,
    `- 最长连着 ${digest.longest_without_relaxed.length} 章没有松过（第 ${digest.longest_without_relaxed.from}–${digest.longest_without_relaxed.to} 章）`,
    `- 同一种主基调最长连着 ${digest.longest_same_dominant.length} 章（${digest.longest_same_dominant.key}，第 ${digest.longest_same_dominant.from}–${digest.longest_same_dominant.to} 章）`,
  ];
  if (digest.strength) {
    lines.push(`- 情绪强度：强 ${digest.strength['强']}%、中 ${digest.strength['中']}%、弱 ${digest.strength['弱']}%（${digest.strength.known} 章有标）`);
  }
  lines.push('', '## 爽点间隔', '', `- 含爽或热血情节点的章占 ${digest.payoff_chapter_share_pct}%`);
  if (digest.payoff_gap) {
    lines.push(`- 两次之间隔几章：中位 ${digest.payoff_gap.median} 章，一半在 ${digest.payoff_gap.p25}–${digest.payoff_gap.p75} 章，最长隔 ${digest.payoff_gap.max} 章`);
  }
  lines.push('', '## 篇幅与分场', '');
  if (digest.chapter_length) {
    const c = digest.chapter_length;
    lines.push(`- 单章字数（全书）：中位 ${c.median}，一半的章在 ${c.p25}–${c.p75}，最短 ${c.min}、最长 ${c.max}`);
  }
  if (digest.points_per_chapter) {
    const p = digest.points_per_chapter;
    lines.push(`- 每章情节点：中位 ${p.median} 个，一半的章在 ${p.p25}–${p.p75} 个`);
  }
  if (digest.scenes) {
    const s = digest.scenes;
    lines.push(
      `- 每章几场（${s.known} 章有标）：${Object.entries(s.count).map(([n, c]) => `${n} 场 ${c} 章`).join('、')}；同一场数最长连着 ${s.longest_same.length} 章`
    );
  } else {
    lines.push('- 每章几场：摘要里没有「分场」一行（旧版拆文成果），没法数');
  }
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  const args = { root: null, write: false, force: false, json: false, mundaneFile: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      console.log(usage());
      return 0;
    }
    if (arg === '--write') args.write = true;
    else if (arg === '--force') args.force = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--root') args.root = argv[(i += 1)];
    else if (arg === '--mundane-file') args.mundaneFile = argv[(i += 1)];
    else {
      console.error(`ERROR: 未知参数 ${arg}\n\n${usage()}`);
      return 2;
    }
  }
  if (!args.root) {
    console.error(`ERROR: 缺少 --root\n\n${usage()}`);
    return 2;
  }
  const root = path.resolve(args.root);
  if (!fs.existsSync(root)) {
    console.error(`ERROR: 找不到拆文目录：${root}`);
    return 2;
  }
  let table;
  try {
    table = loadMundane(args.mundaneFile);
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    return 2;
  }
  const rows = loadSummaries(root);
  const narrative = narrativeDigest(rows);
  const daily = dailyDigest(rows);
  const scan = mundaneScan(root, table);
  const moves = movesDigest(rows);
  const offscreen = offscreenDigest(rows);
  const choices = choicesDigest(rows);
  const naming = namingDigest(readText(path.join(root, '原文', '原文.txt')), moves);
  const rhythm = rhythmDigest(rows, root);
  const title = path.basename(root);
  const outputs = [];
  if (args.write) {
    if (narrative.chapters_with_field) {
      outputs.push(writeGenerated(path.join(root, '剧情', '讲法.md'), renderNarrative(narrative, title), args.force));
    }
    if (daily.chapters_with_field || scan.scanned) {
      outputs.push(writeGenerated(path.join(root, '设定', '世界观', '世界常理.md'), renderWorldLogic(daily, scan, title), args.force));
    }
    if (moves.chapters_with_field) {
      outputs.push(writeGenerated(path.join(root, '设定', '世界观', '出手与场面.md'), renderMoves(moves, title) + renderNaming(naming), args.force));
    }
    if (offscreen.chapters_with_field) {
      outputs.push(writeGenerated(path.join(root, '剧情', '主角不在场时.md'), renderOffscreen(offscreen, title), args.force));
    }
    if (choices.chapters_with_field) {
      outputs.push(writeGenerated(path.join(root, '剧情', '取舍.md'), renderChoices(choices, title), args.force));
    }
    if (rhythm.chapters) {
      outputs.push(writeGenerated(path.join(root, '剧情', '节奏统计.md'), renderRhythm(rhythm, title), args.force));
    }
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ root, summaries: rows.length, narrative, daily, mundane: scan, moves, naming, offscreen, choices, rhythm, outputs }, null, 2)}\n`);
    return 0;
  }
  console.log(`章节摘要 ${rows.length} 份；有「讲法」的 ${narrative.chapters_with_field} 份，有「日常用词」的 ${daily.chapters_with_field} 份，「出手记录」${moves.chapters_with_field} 份，「场外行动」${offscreen.chapters_with_field} 份，「取舍」${choices.chapters_with_field} 份。`);
  if (!narrative.chapters_with_field && !daily.chapters_with_field) {
    console.log('摘要里没有这两行（旧版拆文成果），讲法分布与日常用词无可汇总；凡俗词扫描仍可用。');
  }
  for (const row of narrative.distribution) console.log(`讲法 ${row.opening}：${row.count} 章（${row.share}%）`);
  if (rhythm.chapters) {
    console.log(`节奏：松章占 ${rhythm.relaxed_chapter_share_pct}%，含爽点的章占 ${rhythm.payoff_chapter_share_pct}%，最长连着 ${rhythm.longest_without_relaxed.length} 章没松过。`);
  }
  if (scan.scanned) {
    const absent = Object.values(scan.absent).reduce((sum, list) => sum + list.length, 0);
    const present = Object.values(scan.present).reduce((sum, list) => sum + list.length, 0);
    console.log(`凡俗词扫描：${absent} 个词原文零命中（候选禁词），${present} 个词出现过（可能属于例外场合）。`);
  } else {
    console.log('凡俗词扫描：没有 原文/原文.txt，跳过。');
  }
  for (const item of outputs) console.log(item.written ? `已写出 ${item.file}` : `未写 ${item.file}：${item.reason}`);
  if (!args.write) console.log('加 --write 写出汇总文件（剧情/讲法.md、节奏统计.md、主角不在场时.md、取舍.md，设定/世界观/世界常理.md、出手与场面.md）。');
  return 0;
}

module.exports = { rhythmDigest, narrativeDigest, dailyDigest, mundaneScan, movesDigest, namingDigest, offscreenDigest, choicesDigest, parseDaily, parseEntries, openingOf };

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
