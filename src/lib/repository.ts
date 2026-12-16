import { createClient } from '@supabase/supabase-js';
import type { Backup, Entry, QuizProgress, Repository, ReviewInput, Settings, Snapshot, StudyBatch, StudyCard } from '../types';
import { defaultSettings, emptySnapshot, initialState, isReady, nextEligibleReviewAt } from './domain';
import { validateBackup } from './backup';

const url = import.meta.env.VITE_SUPABASE_URL;
const publicKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY;
export const supabase = url && publicKey ? createClient(url, publicKey) : null;
export const DEMO_STORAGE_KEY = 'lexicon-garden-demo-v1';
const clone = <T,>(value: T): T => structuredClone(value);
function fail(message: string): never { throw new Error(message); }
const enabled = (entry: Entry, card: StudyCard, settings: Settings) => isReady(entry) && !entry.suspended &&
  (card.kind === 'recognition' || (card.kind === 'production' && settings.production_enabled && !!entry.meaning_zh.trim()) ||
  (card.kind === 'cloze' && settings.cloze_enabled && /\{\{[^{}]+\}\}/.test(entry.example)));

function maintainCards(snapshot: Snapshot) {
  for (const batch of snapshot.batches.filter(item => !item.completed_at)) {
    batch.entry_ids = batch.entry_ids.filter(id => batch.completed_ids.includes(id) || snapshot.entries.some(entry => entry.id === id && isReady(entry) && !entry.suspended));
    if (batch.entry_ids.every(id => batch.completed_ids.includes(id))) batch.completed_at = new Date().toISOString();
  }
  for (const entry of snapshot.entries.filter(isReady)) {
    const kinds: StudyCard['kind'][] = ['recognition'];
    if (snapshot.settings.production_enabled && entry.meaning_zh.trim()) kinds.push('production');
    if (snapshot.settings.cloze_enabled && /\{\{[^{}]+\}\}/.test(entry.example)) kinds.push('cloze');
    for (const kind of kinds) {
      if (!snapshot.cards.some(card => card.entry_id === entry.id && card.kind === kind)) {
        const until = snapshot.reviews.filter(event => event.entry_id === entry.id && !event.undone)
          .map(event => nextReviewTime(event.reviewed_at, snapshot.settings.timezone)).sort().at(-1);
        snapshot.cards.push({ id: crypto.randomUUID(), entry_id: entry.id, kind, state: initialState(), revision: 1,
          bury_until: until && Date.parse(until) > Date.now() ? until : null });
      }
    }
  }
}

function nextReviewTime(at: string, timezone: string): string {
  return new Date(nextEligibleReviewAt(at, timezone)).toISOString();
}

// Old backups and undo snapshots may contain minute-based schedules. Only live cards
// are normalized: historical before/after states must remain exact for idempotent retries.
function normalizeDailyCards(snapshot: Snapshot) {
  for (const card of snapshot.cards) {
    if (!card.state.last_review || card.state.reps === 0) continue;
    const earliest = nextEligibleReviewAt(card.state.last_review, snapshot.settings.timezone);
    if (Date.parse(card.state.due) < earliest) {
      card.state.due = new Date(earliest).toISOString();
      card.revision += 1;
    }
  }
}

function updateBatches(snapshot: Snapshot, entryId: string, complete: boolean) {
  for (const batch of snapshot.batches) {
    if (!batch.entry_ids.includes(entryId)) continue;
    batch.completed_ids = batch.completed_ids.filter(id => id !== entryId);
    if (complete) batch.completed_ids.push(entryId);
    batch.completed_at = batch.entry_ids.every(id => batch.completed_ids.includes(id)) ? (batch.completed_at || new Date().toISOString()) : null;
  }
}

function validateSettings(settings: Settings) {
  if (!Number.isInteger(settings.batch_size) || settings.batch_size < 1 || settings.batch_size > 100 ||
    typeof settings.retention !== 'number' || settings.retention < 0.7 || settings.retention > 0.99 ||
    ['hide_chinese', 'production_enabled', 'cloze_enabled'].some(key => typeof settings[key as keyof Settings] !== 'boolean')) {
    fail('设置无效：每批数量须为 1–100，目标保持率须为 70%–99%。');
  }
  try { new Intl.DateTimeFormat('en-US', { timeZone: settings.timezone }).format(); }
  catch { fail('学习时区无效。'); }
}

function sameSubmission(event: Snapshot['reviews'][number], input: ReviewInput) {
  return event.card_id === input.card_id && event.before.revision === input.expected_revision && event.rating === input.rating &&
    event.reviewed_at === input.reviewed_at && Object.keys(event.after.state).length === Object.keys(input.next_state).length &&
    Object.entries(event.after.state).every(([key, value]) => input.next_state[key as keyof typeof input.next_state] === value);
}

function sameCard(left: StudyCard, right: StudyCard) {
  return (['id', 'entry_id', 'kind', 'revision', 'bury_until'] as const).every(key => left[key] === right[key]) &&
    Object.keys(left.state).length === Object.keys(right.state).length &&
    Object.entries(left.state).every(([key, value]) => right.state[key as keyof typeof right.state] === value);
}

function submit(snapshot: Snapshot, input: ReviewInput) {
  const previous = snapshot.reviews.find(event => event.id === input.operation_id);
  if (previous) {
    if (previous.undone || !sameSubmission(previous, input)) fail('此提交编号已使用，请刷新后重新评分。');
    return;
  }
  if (!Number.isFinite(Date.parse(input.reviewed_at)) || !Number.isFinite(Date.parse(input.next_state.due)) ||
    Date.parse(input.next_state.due) < nextEligibleReviewAt(input.reviewed_at, snapshot.settings.timezone)) {
    fail('复习调度间隔无效，请刷新页面后重试。');
  }
  const card = snapshot.cards.find(item => item.id === input.card_id);
  if (!card) fail('词条已被删除，请刷新学习队列。');
  if (card.revision !== input.expected_revision) fail('学习进度已在其他页面更新，请刷新后重试。');
  const entry = snapshot.entries.find(item => item.id === card.entry_id)!;
  if (!enabled(entry, card, snapshot.settings)) fail('该词条已暂停、尚未补全或此题型已关闭。');
  if (![1, 2, 3, 4].includes(input.rating) || !Number.isFinite(Date.parse(input.reviewed_at)) ||
    input.next_state.reps !== card.state.reps + 1 || input.next_state.last_review !== input.reviewed_at ||
    Date.parse(input.next_state.due) < Date.parse(input.reviewed_at)) fail('评分数据无效，请刷新后重试。');
  const lastReviews = [
    ...snapshot.cards.filter(item => item.entry_id === card.entry_id && item.state.reps > 0).map(item => item.state.last_review),
    ...snapshot.reviews.filter(event => event.entry_id === card.entry_id && !event.undone).map(event => event.reviewed_at),
  ].filter((at): at is string => !!at);
  if (lastReviews.some(at => Date.parse(input.reviewed_at) < nextEligibleReviewAt(at, snapshot.settings.timezone))) {
    fail('复习调度间隔无效，请刷新页面后重试。');
  }
  const before = clone(card);
  card.state = clone(input.next_state);
  card.revision += 1;
  card.bury_until = null;
  snapshot.reviews.push({ id: input.operation_id, card_id: card.id, entry_id: card.entry_id, rating: input.rating,
    reviewed_at: input.reviewed_at, before, after: clone(card), undone: false });
  if (card.kind === 'recognition') updateBatches(snapshot, card.entry_id, true);
  const until = nextReviewTime(input.reviewed_at, snapshot.settings.timezone);
  for (const sibling of snapshot.cards.filter(other => other.entry_id === card.entry_id && other.id !== card.id)) {
    if (!sibling.bury_until || sibling.bury_until < until) { sibling.bury_until = until; sibling.revision += 1; }
  }
}

function undo(snapshot: Snapshot, id: string) {
  const event = snapshot.reviews.find(item => item.id === id);
  if (!event) fail('这条评分已不存在。');
  if (event.undone) return;
  const latest = [...snapshot.reviews].reverse().find(item => !item.undone);
  const card = snapshot.cards.find(item => item.id === event.card_id);
  const normalizedAfter = clone(event.after);
  normalizeDailyCards({ ...snapshot, cards: [normalizedAfter] });
  if (latest?.id !== id || !card || (card.revision !== event.after.revision && !sameCard(card, normalizedAfter))) {
    fail('已有更新的学习操作，无法撤销这条评分。');
  }
  Object.assign(card, clone(event.before), { revision: card.revision + 1 });
  event.undone = true;
  if (card.kind === 'recognition' && event.before.state.reps === 0) {
    // Starting the next untouched batch must not make the previous rating impossible to undo.
    snapshot.batches = snapshot.batches.filter(batch => batch.completed_at || batch.completed_ids.length > 0 || batch.entry_ids.includes(card.entry_id));
    updateBatches(snapshot, card.entry_id, false);
  }
  for (const sibling of snapshot.cards.filter(other => other.entry_id === card.entry_id && other.id !== card.id)) {
    const relevant = snapshot.reviews.filter(other => !other.undone && other.entry_id === card.entry_id && other.card_id !== sibling.id);
    const until = relevant.reduce<string | null>((best, other) => {
      const value = nextReviewTime(other.reviewed_at, snapshot.settings.timezone);
      return !best || value > best ? value : best;
    }, null);
    if (sibling.bury_until !== until) { sibling.bury_until = until; sibling.revision += 1; }
  }
}

// Match PostgreSQL jsonb equality for retrying an accepted write after its response was lost.
function progressKey(progress: QuizProgress) {
  return JSON.stringify(progress, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

let demoQueue: Promise<unknown> = Promise.resolve();
export function createDemoRepository(seed?: Snapshot): Repository {
  const read = (): Snapshot => {
    const raw = localStorage.getItem(DEMO_STORAGE_KEY);
    if (raw) {
      try { return validateBackup({ version: 1, exported_at: new Date().toISOString(), data: JSON.parse(raw) }).data; }
      catch { return fail('本地演示数据无法读取。请先导出浏览器存储数据后再重置演示。'); }
    }
    const initial = clone(seed || emptySnapshot());
    maintainCards(initial);
    localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(initial));
    return initial;
  };
  const transact = <T,>(action: (snapshot: Snapshot) => T): Promise<T> => {
    const execute = async () => {
      const work = () => {
        const snapshot = read();
        snapshot.quizzes ??= [];
        normalizeDailyCards(snapshot);
        const result = action(snapshot);
        normalizeDailyCards(snapshot);
        // Validate the entire graph before committing a mutation; failed imports are atomic.
        validateBackup({ version: 1, exported_at: new Date().toISOString(), data: snapshot });
        localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(snapshot));
        return clone(result);
      };
      if (typeof window !== 'undefined' && typeof navigator !== 'undefined' && navigator.locks) return navigator.locks.request(DEMO_STORAGE_KEY, work);
      return work();
    };
    const queued = demoQueue.then(execute, execute);
    demoQueue = queued.catch(() => undefined);
    return queued;
  };
  return {
    mode: 'demo',
    load: () => transact(snapshot => clone(snapshot)),
    saveEntries: entries => transact(snapshot => {
      if (new Set(entries.map(entry => entry.id)).size !== entries.length) fail('一次保存不能包含重复的词条 ID。');
      for (const incoming of entries) {
        const existing = snapshot.entries.find(entry => entry.id === incoming.id);
        if ((!existing && incoming.revision !== 0) || (existing && existing.revision !== incoming.revision)) {
          fail('词条已修改或删除，请刷新后重试。');
        }
        const saved = { ...clone(incoming), created_at: existing?.created_at || incoming.created_at,
          updated_at: new Date().toISOString(), revision: incoming.revision + 1 };
        if (existing) Object.assign(existing, saved); else snapshot.entries.push(saved);
      }
      maintainCards(snapshot);
    }),
    saveQuizProgress: (entryId, expectedRevision, progress) => transact(snapshot => {
      const quiz = snapshot.quizzes?.find(item => item.entry_id === entryId);
      if (!quiz) throw Object.assign(new Error('试卷已被删除，请刷新词库。'), { code: 'PT409' });
      if (quiz.revision !== expectedRevision) {
        if (expectedRevision > 0 && quiz.revision === expectedRevision + 1 && progressKey(quiz.progress) === progressKey(progress)) return quiz.revision;
        throw Object.assign(new Error('答题进度已在其他页面更新，请刷新后重试。'), { code: 'PT409' });
      }
      quiz.progress = clone(progress);
      quiz.revision += 1;
      return quiz.revision;
    }),
    startBatch: () => transact(snapshot => {
      const pending = snapshot.batches.find(batch => !batch.completed_at && batch.entry_ids.some(id => !batch.completed_ids.includes(id)));
      if (pending) return pending;
      const ids = snapshot.entries.filter(entry => isReady(entry) && !entry.suspended && snapshot.cards.some(card =>
        card.entry_id === entry.id && card.kind === 'recognition' && card.state.reps === 0))
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)).slice(0, snapshot.settings.batch_size).map(entry => entry.id);
      if (!ids.length) return null;
      const batch: StudyBatch = { id: crypto.randomUUID(), entry_ids: ids, completed_ids: [], created_at: new Date().toISOString(), completed_at: null };
      snapshot.batches.push(batch);
      return batch;
    }),
    submitReview: input => transact(snapshot => submit(snapshot, input)),
    undoReview: id => transact(snapshot => undo(snapshot, id)),
    deleteEntry: (id, revision) => transact(snapshot => {
      const entry = snapshot.entries.find(item => item.id === id);
      if (!entry) return;
      if (entry.revision !== revision) fail('词条已更新，请刷新后再删除。');
      snapshot.entries = snapshot.entries.filter(item => item.id !== id);
      snapshot.cards = snapshot.cards.filter(item => item.entry_id !== id);
      snapshot.reviews = snapshot.reviews.filter(item => item.entry_id !== id);
      snapshot.quizzes = snapshot.quizzes?.filter(item => item.entry_id !== id);
      for (const batch of snapshot.batches) {
        batch.entry_ids = batch.entry_ids.filter(value => value !== id);
        batch.completed_ids = batch.completed_ids.filter(value => value !== id);
        if (batch.entry_ids.every(value => batch.completed_ids.includes(value))) batch.completed_at ||= new Date().toISOString();
      }
    }),
    saveSettings: settings => transact(snapshot => { validateSettings(settings); snapshot.settings = clone(settings); maintainCards(snapshot); }),
    restoreBackup: backup => transact(snapshot => {
      const restored = clone(validateBackup(backup).data);
      validateSettings(restored.settings);
      // Move all revisions beyond both snapshots so an in-flight pre-restore mutation cannot win.
      const liveRevision = [snapshot.entries, snapshot.cards, restored.entries, restored.cards]
        .reduce((maximum, records) => records.reduce((inner, record) => Math.max(inner, record.revision), maximum), 0);
      // Skip the single revision reserved for legacy due normalization; restored history
      // must never pass the narrowly scoped migration-only undo exception.
      const revision = restored.reviews.reduce((maximum, event) => Math.max(maximum, event.before.revision, event.after.revision), liveRevision) + 2;
      for (const entry of restored.entries) entry.revision = revision;
      for (const card of restored.cards) card.revision = revision;
      const liveQuizzes = snapshot.quizzes ?? [];
      // Legacy backups predate quizzes. Keep only quizzes whose entries survive the restore.
      if (!restored.quizzes) {
        const ids = new Set(restored.entries.map(item => item.id));
        restored.quizzes = liveQuizzes.filter(quiz => ids.has(quiz.entry_id));
      }
      const quizRevision = [...liveQuizzes, ...restored.quizzes]
        .reduce((max, quiz) => Math.max(max, quiz.revision), 0) + 2;
      for (const quiz of restored.quizzes) quiz.revision = quizRevision;
      Object.assign(snapshot, restored);
      maintainCards(snapshot);
    }),
  };
}

export function createCloudRepository(): Repository {
  const client = supabase;
  if (!client) throw new Error('尚未配置 Supabase。请配置环境变量，或明确选择本地演示。');
  const call = async <T,>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
    const { data, error } = await client.rpc(name, args);
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return data as T;
  };
  return {
    mode: 'cloud',
    load: async () => {
      const args = { p_timezone: defaultSettings().timezone };
      const data = await call<Snapshot>('load_snapshot_with_quizzes', args).catch(error => {
        // Only the missing-function response identifies a pre-quiz installation.
        if (error.code !== 'PGRST202') throw error;
        return call<Snapshot>('load_snapshot', args);
      });
      return validateBackup({ version: 1, exported_at: new Date().toISOString(), data }).data;
    },
    saveEntries: entries => call('save_entries', { p_entries: entries }),
    saveQuizProgress: (entryId, expectedRevision, progress) => call<number>('save_quiz_progress', {
      p_entry_id: entryId, p_expected_revision: expectedRevision, p_progress: progress,
    }),
    startBatch: () => call<StudyBatch | null>('start_next_batch'),
    submitReview: input => call('submit_review', { p_input: input }),
    undoReview: reviewId => call('undo_review', { p_review_id: reviewId }),
    deleteEntry: (id, revision) => call('delete_entry', { p_entry_id: id, p_expected_revision: revision }),
    saveSettings: settings => { validateSettings(settings); return call('save_settings', { p_settings: settings }); },
    restoreBackup: backup => call('restore_backup', { p_backup: validateBackup(backup) }),
  };
}
