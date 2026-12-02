/* 联系人领域逻辑：拼音排序键、跨字段搜索索引、标签统计。
   派生字段（sortKey / letter / idx）随记录一起持久化，避免每次启动重复计算。 */

import { pinyin } from '../vendor/pinyin-pro.js';

const HAN = /[\u3400-\u9fff]/;
const FIELDS = ['name', 'phone', 'zip', 'address', 'note'];

function pyParts(text, surname) {
  if (!text) return [];
  return pinyin(String(text), {
    toneType: 'none',
    type: 'array',
    surname,
    nonZh: 'spaced',
  }).filter(Boolean);
}

const digitsOf = (text) => String(text || '').replace(/\D/g, '');

/** 姓名拼音：surname:'head' 修正「单/曾/解/欧阳」等多音字姓氏。 */
function namePinyin(name) {
  return pyParts(name, 'head').join('').replace(/\s+/g, '').toLowerCase();
}

/** 姓名首字母缩写，仅对中文名生成（拉丁名本身已是字母串，无需缩写）。 */
function nameInitials(name) {
  if (!HAN.test(name)) return '';
  return pyParts(name, 'head')
    .filter((part) => HAN.test(part) === false && /^[a-zA-Z]/.test(part))
    .map((part) => part[0])
    .join('')
    .toLowerCase();
}

/** 写入排序键、字母分组与搜索索引（原地修改并返回记录）。 */
export function normalize(record) {
  const key = namePinyin(record.name);
  record.sortKey = key || '～';
  record.letter = /^[a-z]/.test(key) ? key[0].toUpperCase() : '#';

  const addressPy = pyParts(record.address, 'off').join('').replace(/\s+/g, '').toLowerCase();
  const notePy = pyParts(record.note, 'off').join('').replace(/\s+/g, '').toLowerCase();

  record.idx = [
    record.name,
    key,
    nameInitials(record.name),
    record.phone,
    digitsOf(record.phone),
    record.zip,
    record.address,
    addressPy,
    record.note,
    notePy,
    record.tags.join(' '),
  ].filter(Boolean).join('\n').toLowerCase();

  return record;
}

export function compareContacts(a, b) {
  const aHash = a.letter === '#';
  const bHash = b.letter === '#';
  if (aHash !== bHash) return aHash ? 1 : -1;
  if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
  return String(a.name).localeCompare(String(b.name), 'zh');
}

function isSubsequence(haystack, needle) {
  let i = 0;
  for (const ch of haystack) {
    if (ch === needle[i]) i += 1;
    if (i === needle.length) return true;
  }
  return needle.length === 0;
}

function scoreOf(record, tokens) {
  let score = 0;
  for (const token of tokens) {
    let hit = 0;
    if (record.sortKey.startsWith(token)) hit = 40;        // 姓名拼音前缀，最精准
    else if (record.sortKey.includes(token)) hit = 30;     // 姓名拼音包含
    else if (record.name.toLowerCase().includes(token)) hit = 26; // 姓名原文命中
    else if (record.idx.includes(token)) hit = 12;         // 其余字段 / 首字母缩写
    else if (isSubsequence(record.sortKey, token)) hit = 6; // 姓名拼音松散模糊
    if (!hit) return -1;
    score += hit;
  }
  return score;
}

/** 多关键词为「且」关系，命中姓名者排在前。 */
export function searchContacts(list, query) {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return list.slice();

  const hits = [];
  for (const record of list) {
    const score = scoreOf(record, tokens);
    if (score >= 0) hits.push({ record, score });
  }
  hits.sort((a, b) => b.score - a.score || compareContacts(a.record, b.record));
  return hits.map((hit) => hit.record);
}

/** 标签为「任一命中」，选中越多结果越宽，符合筛选直觉。 */
export function filterByTags(list, activeTags) {
  if (!activeTags.length) return list.slice();
  const set = new Set(activeTags);
  return list.filter((record) => record.tags.some((tag) => set.has(tag)));
}

export function groupByLetter(list) {
  const groups = new Map();
  for (const record of list) {
    if (!groups.has(record.letter)) groups.set(record.letter, []);
    groups.get(record.letter).push(record);
  }
  return [...groups.entries()];
}

export function tagStats(list) {
  const counts = new Map();
  for (const record of list) {
    for (const tag of record.tags) counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh'));
}

/** 中国大陆手机号加空格分组，其余原样返回。 */
export function formatPhone(raw) {
  const value = String(raw || '');
  const digits = digitsOf(value);
  if (!/^1[3-9]\d{9}$/.test(digits)) return value;
  if (!/^[\d\s-]+$/.test(value)) return value;
  return `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7)}`;
}

export function avatarChar(name) {
  const first = [...String(name || '').trim()][0] || '?';
  return /[a-z]/i.test(first) ? first.toUpperCase() : first;
}

export { FIELDS };
