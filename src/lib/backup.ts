import type { Backup, Entry, FSRSState, Settings, Snapshot, StudyCard, WordForms } from '../types';
import { UUID_PATTERN } from './markdown';
import { maxNoteLength } from './noteImages';

type ObjectValue = Record<string, unknown>;
const MAX_FILE_SIZE = 50 * 1024 * 1024;
function fail(path: string, message: string): never { throw new Error(`备份无效：${path} ${message}`); }
function object(value: unknown, path: string, required: string[], optional: string[] = []): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(path, '必须是对象。');
  const data = value as ObjectValue;
  for (const key of required) if (!Object.hasOwn(data, key)) fail(`${path}.${key}`, '缺失。');
  const keys = new Set([...required, ...optional]);
  for (const key of Object.keys(data)) if (!keys.has(key)) fail(`${path}.${key}`, '为不支持的字段。');
  return data;
}
function text(value: unknown, path: string, maximum = 20_000): asserts value is string {
  if (typeof value !== 'string' || value.length > maximum) fail(path, `必须是至多 ${maximum} 个字符的文本。`);
}
function uuid(value: unknown, path: string): asserts value is string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) fail(path, '必须是有效 UUID。');
}
function date(value: unknown, path: string): asserts value is string {
  if (typeof value !== 'string') fail(path, '必须是带时区的有效日期。');
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!parts || !Number.isFinite(Date.parse(value))) fail(path, '必须是带时区的有效日期。');
  const [, year, month, day, hours, minutes, seconds] = parts.map(Number);
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > maxDay || hours > 23 || minutes > 59 || seconds > 59) fail(path, '包含无效的日历日期。');
}
function numeric(value: unknown, path: string, minimum = 0, maximum = 1_000_000_000, integer = false): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum || (integer && !Number.isInteger(value))) fail(path, `必须是 ${minimum} 至 ${maximum} 之间的${integer ? '整数' : '有限数值'}。`);
}
function bool(value: unknown, path: string): asserts value is boolean {
  if (typeof value !== 'boolean') fail(path, '必须是布尔值。');
}
function array(value: unknown, path: string, maximum: number): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) return fail(path, `必须是至多 ${maximum} 项的数组。`);
  return value;
}
function choice(value: unknown, path: string, choices: unknown[]): void {
  if (!choices.includes(value)) fail(path, '包含不支持的取值。');
}
function uniqueIds(values: unknown[], path: string): Set<string> {
  const ids = new Set<string>();
  const normalizedIds = new Set<string>();
  values.forEach((value, index) => {
    uuid(value, `${path}[${index}]`);
    const normalized = value.toLowerCase();
    if (normalizedIds.has(normalized)) fail(path, '包含重复 ID。');
    normalizedIds.add(normalized);
    ids.add(value);
  });
  return ids;
}
function validateState(value: unknown, path: string): FSRSState {
  const state = object(value, path, ['due', 'stability', 'difficulty', 'elapsed_days', 'scheduled_days', 'learning_steps', 'reps', 'lapses', 'state'], ['last_review']);
  date(state.due, `${path}.due`);
  if (state.last_review !== undefined) date(state.last_review, `${path}.last_review`);
  numeric(state.stability, `${path}.stability`, 0, 1_000_000);
  numeric(state.difficulty, `${path}.difficulty`, 0, 10);
  for (const key of ['elapsed_days', 'scheduled_days', 'learning_steps', 'reps', 'lapses', 'state']) numeric(state[key], `${path}.${key}`, 0, key === 'state' ? 3 : 1_000_000_000, true);
  if ((state.lapses as number) > (state.reps as number)) fail(path, '遗忘次数不能超过作答次数。');
  if (state.state !== 0 && (!state.last_review || state.reps === 0)) fail(path, '已学习卡片必须包含上次复习时间与作答次数。');
  if (state.state === 0 && state.reps !== 0) fail(path, '新卡不能包含已有作答次数。');
  return state as unknown as FSRSState;
}
function validateCard(value: unknown, path: string, entryIds: Set<string>): StudyCard {
  const card = object(value, path, ['id', 'entry_id', 'kind', 'state', 'revision', 'bury_until']);
  uuid(card.id, `${path}.id`); uuid(card.entry_id, `${path}.entry_id`);
  if (!entryIds.has(card.entry_id)) fail(path, '引用了不存在的条目。');
  choice(card.kind, `${path}.kind`, ['recognition', 'production', 'cloze']);
  numeric(card.revision, `${path}.revision`, 0, 1_000_000_000, true);
  if (card.bury_until !== null) date(card.bury_until, `${path}.bury_until`);
  validateState(card.state, `${path}.state`);
  return card as unknown as StudyCard;
}
export function validateWordForms(value: unknown, path = 'word_forms'): WordForms {
  const forms = object(value, path, [], ['verb', 'comparison', 'derivatives']);
  const sections = {
    verb: ['base', 'third_person', 'past', 'past_participle', 'present_participle'],
    comparison: ['positive', 'comparative', 'superlative'],
  };
  for (const [name, required] of Object.entries(sections)) {
    if (!Object.hasOwn(forms, name)) continue;
    const section = object(forms[name], `${path}.${name}`, required, ['note']);
    for (const key of required) text(section[key], `${path}.${name}.${key}`, 2000);
    if (Object.hasOwn(section, 'note')) text(section.note, `${path}.${name}.note`, 20_000);
  }
  if (Object.hasOwn(forms, 'derivatives')) {
    array(forms.derivatives, `${path}.derivatives`, 30).forEach((value, index) => {
      const itemPath = `${path}.derivatives[${index}]`;
      const item = object(value, itemPath, ['term', 'pos', 'meaning', 'affix']);
      for (const key of ['term', 'pos', 'meaning', 'affix']) text(item[key], `${itemPath}.${key}`, 2000);
    });
  }
  return forms as unknown as WordForms;
}

function validateEntry(value: unknown, path: string): Entry {
  const entry = object(value, path, ['id', 'term', 'ipa_us', 'definition_en', 'meaning_zh', 'type', 'pos', 'example', 'example_translation', 'usage', 'tags', 'source', 'notes', 'favorite', 'suspended', 'created_at', 'updated_at', 'revision'], ['word_forms']);
  uuid(entry.id, `${path}.id`);
  text(entry.term, `${path}.term`, 2000);
  if (!entry.term.trim()) fail(`${path}.term`, '不能为空。');
  for (const key of ['ipa_us', 'definition_en', 'meaning_zh', 'pos', 'example', 'example_translation', 'usage', 'source']) text(entry[key], `${path}.${key}`);
  text(entry.notes, `${path}.notes`, maxNoteLength);
  choice(entry.type, `${path}.type`, ['word', 'phrase', 'idiom', 'sentence']);
  bool(entry.favorite, `${path}.favorite`); bool(entry.suspended, `${path}.suspended`);
  date(entry.created_at, `${path}.created_at`); date(entry.updated_at, `${path}.updated_at`);
  numeric(entry.revision, `${path}.revision`, 0, 1_000_000_000, true);
  const tags = array(entry.tags, `${path}.tags`, 200);
  tags.forEach((tag, index) => text(tag, `${path}.tags[${index}]`, 200));
  if (Object.hasOwn(entry, 'word_forms')) validateWordForms(entry.word_forms, `${path}.word_forms`);
  return entry as unknown as Entry;
}

function quizText(value: unknown, path: string) {
  if (typeof value !== 'string' || !value || value.length > 4000 || (value.length > 2000 && Array.from(value).length > 2000)) {
    fail(path, '必须是 1–2000 个字符的文本。');
  }
}

function validatePaper(value: unknown, path: string): number {
  const paper = object(value, path, ['minutes', 'sections']);
  numeric(paper.minutes, `${path}.minutes`, 1, 300, true);
  const sections = array(paper.sections, `${path}.sections`, 26);
  if (!sections.length) fail(path, '试卷至少需要一个部分。');
  let total = 0;
  sections.forEach((section, i) => {
    const part = `${path}.sections[${i}]`;
    const group = object(section, part, ['name', 'zh', 'instruction', 'items'], ['figure']);
    for (const key of ['name', 'zh', 'instruction']) quizText(group[key], `${part}.${key}`);
    const items = array(group.items, `${part}.items`, 100);
    if (!items.length) fail(part, '每个部分至少需要一道题。');
    total += items.length;
    if (total > 100) fail(path, '试卷最多 100 题。');
    if (Object.hasOwn(group, 'figure')) {
      const fig = `${part}.figure`;
      const figure = object(group.figure, fig, ['title', 'image', 'alt', 'caption', 'count']);
      for (const key of ['title', 'alt', 'caption']) quizText(figure[key], `${fig}.${key}`);
      numeric(figure.count, `${fig}.count`, 1, items.length, true);
      text(figure.image, `${fig}.image`, 100_000);
      if (!/^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/.test(figure.image)) fail(fig, '图示必须是内嵌的 SVG 图片。');
    }
    items.forEach((item, j) => {
      const at = `${part}.items[${j}]`;
      const question = object(item, at, ['stem', 'opts', 'correct', 'why']);
      for (const key of ['stem', 'why']) quizText(question[key], `${at}.${key}`);
      const options = array(question.opts, `${at}.opts`, 4);
      if (options.length !== 4) fail(at, '每题必须有四个选项。');
      options.forEach((option, k) => quizText(option, `${at}.opts[${k}]`));
      numeric(question.correct, `${at}.correct`, 0, 3, true);
    });
  });
  // Match PostgreSQL jsonb::text, which adds one space after each structural comma or colon.
  let spaces = 0;
  const json = JSON.stringify(paper, (_, item) => {
    if (item && typeof item === 'object') {
      const n = Object.keys(item).length;
      spaces += Math.max(0, n - 1) + (Array.isArray(item) ? 0 : n);
    }
    return item;
  });
  if (new TextEncoder().encode(json).byteLength + spaces > 250_000) fail(path, '试卷过大。');
  return total;
}

function validateQuizProgress(value: unknown, path: string, total: number) {
  const progress = object(value, path, [], ['run', 'result', 'mistakes', 'pending']);
  function questionIds(raw: unknown, key: string) {
    const ids = array(raw, key, total);
    for (const id of ids) numeric(id, key, 1, total, true);
    if (new Set(ids).size !== ids.length) fail(key, '题号不能重复。');
    return ids;
  }
  function answers(raw: unknown, key: string, count: number, completed = false) {
    const choices = array(raw, key, count);
    if (choices.length !== count) fail(key, '答案数量和题数不匹配。');
    for (const answer of choices) if (completed || answer !== null) numeric(answer, key, 0, 3, true);
  }
  for (const key of ['run', 'result']) {
    if (!Object.hasOwn(progress, key)) continue;
    const at = `${path}.${key}`;
    const run = object(progress[key], at, ['ids', 'answers', 'flags', 'at']);
    const ids = questionIds(run.ids, `${at}.ids`);
    if (!ids.length || (key === 'result' && ids.length !== total)) fail(at, '题目数量无效。');
    choice(run.at, `${at}.at`, ids);
    for (const id of questionIds(run.flags, `${at}.flags`)) choice(id, `${at}.flags`, ids);
    answers(run.answers, `${at}.answers`, ids.length, key === 'result');
  }
  if (Object.hasOwn(progress, 'mistakes')) answers(progress.mistakes, `${path}.mistakes`, total);
  if (Object.hasOwn(progress, 'pending')) questionIds(progress.pending, `${path}.pending`);
}

export function validateSettings(value: unknown, path = 'settings'): Settings {
  const settings = object(value, path, ['batch_size', 'timezone', 'hide_chinese', 'production_enabled', 'cloze_enabled', 'retention']);
  numeric(settings.batch_size, `${path}.batch_size`, 1, 100, true);
  numeric(settings.retention, `${path}.retention`, 0.7, 0.99);
  for (const key of ['hide_chinese', 'production_enabled', 'cloze_enabled']) bool(settings[key], `${path}.${key}`);
  text(settings.timezone, `${path}.timezone`, 100);
  try { new Intl.DateTimeFormat('en-US', { timeZone: settings.timezone as string }).format(new Date()); }
  catch { fail(`${path}.timezone`, '不是有效时区。'); }
  return settings as unknown as Settings;
}

export function validateBackup(value: unknown): Backup {
  const backup = object(value, 'backup', ['version', 'exported_at', 'data']);
  if (backup.version !== 1) fail('version', '版本不受支持，请使用版本 1 的备份。');
  date(backup.exported_at, 'exported_at');
  const snapshot = object(backup.data, 'data', ['entries', 'cards', 'reviews', 'batches', 'settings'], ['quizzes']);
  const entries = array(snapshot.entries, 'entries', 50_000).map((entry, index) => validateEntry(entry, `entries[${index}]`));
  const entryIds = uniqueIds(entries.map(entry => entry.id), 'entries');
  if (Object.hasOwn(snapshot, 'quizzes')) {
    const quizzes = array(snapshot.quizzes, 'quizzes', 50_000).map((value, i) => {
      const path = `quizzes[${i}]`;
      const quiz = object(value, path, ['entry_id', 'revision', 'paper', 'progress']);
      uuid(quiz.entry_id, `${path}.entry_id`);
      if (!entryIds.has(quiz.entry_id)) fail(path, '引用了不存在的条目。');
      numeric(quiz.revision, `${path}.revision`, 1, 1_000_000_000, true);
      const total = validatePaper(quiz.paper, `${path}.paper`);
      validateQuizProgress(quiz.progress, `${path}.progress`, total);
      return quiz.entry_id;
    });
    uniqueIds(quizzes, 'quizzes');
  }
  const cards = array(snapshot.cards, 'cards', 150_000).map((card, index) => validateCard(card, `cards[${index}]`, entryIds));
  uniqueIds(cards.map(card => card.id), 'cards');
  const cardById = new Map(cards.map(card => [card.id, card]));
  const cardKinds = new Set<string>();
  for (const card of cards) {
    const key = `${card.entry_id.toLowerCase()}:${card.kind}`;
    if (cardKinds.has(key)) fail('cards', '同一条目的同一题型只能有一张卡片。');
    cardKinds.add(key);
  }
  const reviews = array(snapshot.reviews, 'reviews', 200_000).map((value, index) => {
    const path = `reviews[${index}]`;
    const review = object(value, path, ['id', 'card_id', 'entry_id', 'rating', 'reviewed_at', 'before', 'after', 'undone']);
    uuid(review.id, `${path}.id`); uuid(review.card_id, `${path}.card_id`); uuid(review.entry_id, `${path}.entry_id`);
    choice(review.rating, `${path}.rating`, [1, 2, 3, 4]); date(review.reviewed_at, `${path}.reviewed_at`); bool(review.undone, `${path}.undone`);
    const referenced = cardById.get(review.card_id);
    if (!referenced || referenced.entry_id !== review.entry_id) fail(path, '引用的卡片或条目不存在或不匹配。');
    for (const key of ['before', 'after']) {
      const card = validateCard(review[key], `${path}.${key}`, entryIds);
      if (card.id !== review.card_id || card.entry_id !== review.entry_id || card.kind !== referenced.kind) fail(`${path}.${key}`, '卡片身份与复习记录不匹配。');
    }
    return review;
  });
  uniqueIds(reviews.map(review => review.id), 'reviews');
  const batches = array(snapshot.batches, 'batches', 50_000).map((value, index) => {
    const path = `batches[${index}]`;
    const batch = object(value, path, ['id', 'entry_ids', 'completed_ids', 'created_at', 'completed_at']);
    uuid(batch.id, `${path}.id`); date(batch.created_at, `${path}.created_at`);
    if (batch.completed_at !== null) date(batch.completed_at, `${path}.completed_at`);
    const ids = uniqueIds(array(batch.entry_ids, `${path}.entry_ids`, 100), `${path}.entry_ids`);
    const completed = uniqueIds(array(batch.completed_ids, `${path}.completed_ids`, 100), `${path}.completed_ids`);
    for (const id of ids) if (!entryIds.has(id)) fail(path, '批次引用了不存在的条目。');
    for (const id of completed) if (!ids.has(id)) fail(path, '已完成条目不属于该批次。');
    return batch;
  });
  uniqueIds(batches.map(batch => batch.id), 'batches');
  if (batches.filter(batch => batch.completed_at === null).length > 1) fail('batches', '不能存在多个未结束的学习批次。');
  validateSettings(snapshot.settings);
  return backup as unknown as Backup;
}

export function parseBackup(text: string): Backup {
  if (new TextEncoder().encode(text).byteLength > MAX_FILE_SIZE) throw new Error('备份不能超过 50 MB。');
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('无法读取备份，请选择有效的 JSON 文件。'); }
  return validateBackup(value);
}
export function exportBackup(snapshot: Snapshot): Backup {
  return validateBackup({ version: 1, exported_at: new Date().toISOString(), data: structuredClone(snapshot) });
}
export function downloadText(filename: string, text: string, mime = 'text/plain;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = filename;
  document.body.append(anchor); anchor.click(); anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
