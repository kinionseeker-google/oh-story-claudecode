#!/usr/bin/env node
'use strict';

// 世界常理扫描：读本书 设定/世界观/世界常理.md「日常对照表」里「不该出现的写法」一列，
// 逐词扫正文并给出行号与本世界的对应写法。只做确定性的字面匹配，不判断情节逻辑；
// 命中属于需复核项（例外场合可保留），由 storyctl.js chapter check 汇总。

const fs = require('fs');
const path = require('path');
const { loadStyleWhitelist, maskStyleText } = require('./style-whitelist');

const RULE_ID = 'world-term';
const RULES_RELATIVE = path.join('设定', '世界观', '世界常理.md');
const BANNED_HEADER = '不该出现';
const HOW_HEADER = '本世界';
const EMPTY_TERMS = new Set(['无', '暂无', '没有', '略', '—', '-']);

function usage() {
  return [
    'Usage: node check-world-logic.js [--check] [--json] [--rules FILE] <正文文件...>',
    '',
    '按本书 设定/世界观/世界常理.md「日常对照表」的「不该出现的写法」一列逐词扫正文。',
    '  --rules FILE  指定世界常理表；缺省按正文所在书目录定位',
    '  --json        输出 {"rules": 路径或 null, "terms": 词数, "findings": [...]}',
    '',
    '退出码：0 无命中或本书没有世界常理表；1 有命中；2 参数或读取错误。',
    '命中为 review_required：改成本世界的写法，或属例外场合时在 commit 时附 --ack world-term:<理由>。',
  ].join('\n');
}

function bookRootOf(file) {
  const parent = path.dirname(path.resolve(file));
  return path.basename(parent) === '正文' ? path.dirname(parent) : parent;
}

function splitRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return null;
  const cells = trimmed.replace(/^\|/, '').replace(/\|\s*$/, '').split('|');
  return cells.map((cell) => cell.trim());
}

function isSeparator(cells) {
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function cleanTerm(raw) {
  return raw
    .replace(/[`*「」『』“”‘’"']/g, '')
    .replace(/^(如|例如|比如)[:：]/, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .trim();
}

// 返回 [{ term, category, how }]；同一个词只保留首次出现的那一行。
function parseRules(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const rules = [];
  const seen = new Set();
  let bannedIndex = -1;
  let howIndex = -1;
  let fence = false;
  for (const line of lines) {
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const cells = splitRow(line);
    if (!cells) {
      bannedIndex = -1;
      howIndex = -1;
      continue;
    }
    if (bannedIndex < 0) {
      const at = cells.findIndex((cell) => cell.includes(BANNED_HEADER));
      if (at >= 0) {
        bannedIndex = at;
        howIndex = cells.findIndex((cell) => cell.includes(HOW_HEADER));
      }
      continue;
    }
    if (isSeparator(cells)) continue;
    const category = cells[0] || '';
    const how = howIndex >= 0 ? cells[howIndex] || '' : '';
    const bannedCell = cells[bannedIndex] || '';
    if (/[{}｛｝]/.test(bannedCell)) continue; // 没填的模板占位行整格跳过
    for (const piece of bannedCell.split(/[、，,；;\/]+/)) {
      const term = cleanTerm(piece);
      if ([...term].length < 2 || EMPTY_TERMS.has(term) || seen.has(term)) continue;
      seen.add(term);
      rules.push({ term, category, how: /[{}｛｝]/.test(how) ? '' : how });
    }
  }
  // 长词优先，避免「油灯」先于「青铜油灯」占位。
  return rules.sort((a, b) => b.term.length - a.term.length);
}

function scanFile(file, rules, display) {
  const whitelist = loadStyleWhitelist(file);
  const lines = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/);
  const findings = [];
  lines.forEach((original, index) => {
    if (index === 0 && /^#{1,6}\s/.test(original)) return; // 标题行不扫
    if (/^\s*<!--.*-->\s*$/.test(original)) return;
    const chars = maskStyleText(original, whitelist).split('');
    for (const rule of rules) {
      const probe = chars.join('');
      for (let at = probe.indexOf(rule.term); at !== -1; at = probe.indexOf(rule.term, at + 1)) {
        chars.fill('？', at, at + rule.term.length);
        const start = Math.max(0, at - 12);
        const where = rule.category ? `「${rule.category}」` : '日常对照表';
        const fix = rule.how ? `本世界的写法：${rule.how}` : '改成本世界的版本';
        findings.push({
          file: display,
          line: index + 1,
          column: at + 1,
          type: RULE_ID,
          severity: 'review_required',
          review: 'semantic',
          term: rule.term,
          category: rule.category,
          message: `出现世界常理表${where}里不该出现的「${rule.term}」。${fix}；确属例外场合则保留，提交时附 --ack ${RULE_ID}:<理由>。`,
          excerpt: original.slice(start, at + rule.term.length + 12),
        });
      }
    }
  });
  return findings.sort((a, b) => a.line - b.line || a.column - b.column);
}

function main(argv) {
  const files = [];
  let json = false;
  let rulesPath = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      console.log(usage());
      return 0;
    }
    if (arg === '--json') json = true;
    else if (arg === '--check') continue;
    else if (arg === '--rules') {
      rulesPath = argv[i + 1];
      i += 1;
      if (!rulesPath) {
        console.error('ERROR: --rules 需要一个文件路径');
        return 2;
      }
    } else if (arg.startsWith('--rules=')) rulesPath = arg.slice('--rules='.length);
    else if (arg.startsWith('--')) {
      console.error(`ERROR: 未知参数 ${arg}\n\n${usage()}`);
      return 2;
    } else files.push(arg);
  }
  if (!files.length) {
    console.error(`ERROR: 缺少正文文件\n\n${usage()}`);
    return 2;
  }

  const findings = [];
  let usedRules = null;
  let termCount = 0;
  try {
    for (const file of files) {
      const resolvedRules = rulesPath ? path.resolve(rulesPath) : path.join(bookRootOf(file), RULES_RELATIVE);
      if (!fs.existsSync(resolvedRules)) {
        if (rulesPath) {
          console.error(`ERROR: 找不到世界常理表：${resolvedRules}`);
          return 2;
        }
        continue; // 本书没有世界常理表：不扫
      }
      const rules = parseRules(fs.readFileSync(resolvedRules, 'utf8'));
      usedRules = resolvedRules;
      termCount = Math.max(termCount, rules.length);
      findings.push(...scanFile(file, rules, file));
    }
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    return 2;
  }

  if (json) {
    process.stdout.write(`${JSON.stringify({ rules: usedRules, terms: termCount, findings }, null, 2)}\n`);
  } else if (!usedRules) {
    console.log('本书没有 设定/世界观/世界常理.md，跳过世界常理扫描。');
  } else if (!findings.length) {
    console.log(`世界常理：${termCount} 个词，0 处命中。`);
  } else {
    for (const row of findings) {
      console.log(`${row.file}:${row.line}:${row.column}  [${row.severity}] ${row.type}  ${row.message}  (${row.excerpt})`);
    }
  }
  return findings.length ? 1 : 0;
}

module.exports = { parseRules, scanFile, RULE_ID };

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
