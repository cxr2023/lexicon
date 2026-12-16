import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDemoRepository } from './repository';
import { createEntry, defaultSettings, emptySnapshot, initialState, nextEligibleReviewAt, schedule } from './domain';
import { exportBackup } from './backup';
import type { Repository, ReviewInput, Snapshot, StudyCard } from '../types';

const values = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value),
  removeItem: (key: string) => values.delete(key),
} });
const entry = (index: number) => createEntry({ term: `word ${index}`, ipa_us: '/wɝd/', definition_en: `A vocabulary item ${index}.`,
  created_at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString() });
async function answer(repository: Repository, entryId: string, now = new Date(), kind: StudyCard['kind'] = 'recognition'): Promise<ReviewInput> {
  const data = await repository.load();
  const card = data.cards.find(card => card.entry_id === entryId && card.kind === kind)!;
  return { operation_id: crypto.randomUUID(), card_id: card.id, expected_revision: card.revision,
    rating: 3, reviewed_at: now.toISOString(), next_state: schedule(card, 3, data.settings, now) };
}
beforeEach(() => { values.clear(); });

describe('explicit demo transactional persistence', () => {
  it('isolates quiz progress, retries lost responses and restores new and legacy backups safely', async () => {
    const item = { ...entry(1), revision: 1 };
    const question = { stem: 'Pick one.', opts: ['A', 'B', 'C', 'D'], correct: 1, why: '解释' };
    const paper = { minutes: 1, sections: [{ name: 'Part', zh: '分组', instruction: 'Choose.', items: [question] }] };
    const quiz = { entry_id: item.id, revision: 1, paper, progress: {} };
    const repository = createDemoRepository({ ...emptySnapshot(), entries: [item], quizzes: [quiz] });
    await repository.startBatch();
    const original = await repository.load();
    const progress = { run: { ids: [1], flags: [1], answers: [0], at: 1 } };
    await expect(repository.saveQuizProgress(item.id, 1, progress)).resolves.toBe(2);
    const retry = { run: { at: 1, ids: [1], flags: [1], answers: [0] } };
    await expect(repository.saveQuizProgress(item.id, 1, retry)).resolves.toBe(2);
    await expect(repository.saveQuizProgress(item.id, 1, {})).rejects.toMatchObject({ code: 'PT409' });
    await expect(repository.saveQuizProgress(item.id, 2, { pending: [2] })).rejects.toThrow('progress');
    const saved = await createDemoRepository().load();
    expect(saved).toEqual({ ...original, quizzes: [{ ...quiz, revision: 2, progress }] });
    const legacy = exportBackup(original);
    delete legacy.data.quizzes;
    await repository.restoreBackup(legacy);
    expect((await repository.load()).quizzes).toEqual([{ ...quiz, revision: 4, progress }]);
    await expect(repository.saveQuizProgress(item.id, 2, progress)).rejects.toMatchObject({ code: 'PT409' });
    const incoming = exportBackup(original);
    incoming.data.quizzes![0].revision = 8;
    await repository.restoreBackup(incoming);
    const restored = await repository.load();
    expect(restored.quizzes).toEqual([{ ...quiz, revision: 10 }]);
    await repository.deleteEntry(item.id, restored.entries[0].revision);
    expect((await repository.load()).quizzes).toEqual([]);
    await expect(repository.saveQuizProgress(item.id, 10, progress)).rejects.toMatchObject({ code: 'PT409' });
    await repository.restoreBackup(incoming);
    await repository.restoreBackup(exportBackup(emptySnapshot()));
    expect((await repository.load()).quizzes).toEqual([]);
  });
  it('learns successive 10-item batches without a daily cap and restores pending work', async () => {
    const repository = createDemoRepository();
    await repository.saveEntries(Array.from({ length: 24 }, (_, index) => entry(index)));
    const first = (await repository.startBatch())!;
    expect(first.entry_ids).toHaveLength(10);
    expect((await createDemoRepository().startBatch())?.id).toBe(first.id);
    for (const id of first.entry_ids) await repository.submitReview(await answer(repository, id));
    const second = (await repository.startBatch())!;
    expect(second.entry_ids).toHaveLength(10);
    expect(second.entry_ids.some(id => first.entry_ids.includes(id))).toBe(false);
    for (const id of second.entry_ids) await repository.submitReview(await answer(repository, id));
    const third = (await repository.startBatch())!;
    expect(third.entry_ids).toHaveLength(4);
    for (const id of third.entry_ids) await repository.submitReview(await answer(repository, id));
    expect(await repository.startBatch()).toBe(null);
  });

  it('requires IPA and English, and preserves card progress when content is edited', async () => {
    const repository = createDemoRepository();
    const ready = entry(1), draft = { ...entry(2), ipa_us: '' }, uncertain = { ...entry(3), definition_en: '待确认' };
    await repository.saveEntries([ready, draft, uncertain]);
    let data = await repository.load();
    expect(data.cards).toHaveLength(1);
    await repository.submitReview(await answer(repository, ready.id));
    data = await repository.load();
    const original = data.cards[0];
    await repository.saveEntries([{ ...data.entries[0], ipa_us: '/nʊ/' }]);
    expect((await repository.load()).cards[0]).toEqual(original);
  });

  it('deduplicates retries, rejects competing versions and never resurrects deleted entries', async () => {
    const repository = createDemoRepository();
    await repository.saveEntries([entry(0), entry(1)]);
    const data = await repository.load();
    const batch = (await repository.startBatch())!;
    const input = await answer(repository, batch.entry_ids[0]);
    await repository.submitReview(input);
    await repository.submitReview(input);
    expect((await repository.load()).reviews).toHaveLength(1);
    await expect(repository.submitReview({ ...input, operation_id: crypto.randomUUID() })).rejects.toThrow('进度');
    await repository.deleteEntry(data.entries[0].id, data.entries[0].revision);
    const deleted = await repository.load();
    expect(deleted.entries).toHaveLength(1);
    expect(deleted.cards).toHaveLength(1);
    expect(deleted.reviews).toHaveLength(0);
    expect(deleted.batches[0].entry_ids).toHaveLength(1);
    expect(deleted.batches[0].completed_ids).toHaveLength(0);
    await expect(repository.saveEntries([data.entries[0]])).rejects.toThrow('删除');
    await expect(repository.submitReview(input)).rejects.toThrow('删除');
  });

  it('buries siblings to next account day and undoes rating and completion together', async () => {
    const repository = createDemoRepository();
    await repository.saveSettings({ ...defaultSettings(), production_enabled: true, cloze_enabled: true, timezone: 'America/New_York' });
    await repository.saveEntries([{ ...entry(0), meaning_zh: '词', example: 'A {{word}} here.' }]);
    const batch = (await repository.startBatch())!;
    const input = await answer(repository, batch.entry_ids[0]);
    await repository.submitReview(input);
    let data = await repository.load();
    expect(data.cards.filter(card => card.kind !== 'recognition').every(card => !!card.bury_until)).toBe(true);
    expect(data.batches[0].completed_at).toBeTruthy();
    await repository.undoReview(input.operation_id);
    data = await repository.load();
    expect(data.cards.every(card => card.bury_until === null)).toBe(true);
    expect(data.cards[0].state.reps).toBe(0);
    expect(data.batches[0].completed_ids).toHaveLength(0);
    expect(data.batches[0].completed_at).toBeNull();
    await expect(repository.submitReview(input)).rejects.toThrow('编号');
  });

  it('also buries optional cards enabled after a same-day recognition review', async () => {
    const repository = createDemoRepository();
    await repository.saveEntries([{ ...entry(0), meaning_zh: '词' }]);
    const data = await repository.load();
    await repository.submitReview(await answer(repository, data.entries[0].id));
    await repository.saveSettings({ ...data.settings, production_enabled: true });
    const production = (await repository.load()).cards.find(card => card.kind === 'production')!;
    expect(Date.parse(production.bury_until!)).toBeGreaterThan(Date.now());
  });

  it('reopens previous batch on undo without leaving two active batches', async () => {
    const repository = createDemoRepository();
    await repository.saveSettings({ ...defaultSettings(), batch_size: 1 });
    await repository.saveEntries([entry(0), entry(1)]);
    const batch = (await repository.startBatch())!;
    const input = await answer(repository, batch.entry_ids[0]);
    await repository.submitReview(input);
    await repository.startBatch();
    await repository.undoReview(input.operation_id);
    expect((await repository.load()).batches).toHaveLength(1);
    expect((await repository.startBatch())?.id).toBe(batch.id);
  });

  it('drops ineligible pending items without refilling the current batch', async () => {
    const repository = createDemoRepository();
    await repository.saveSettings({ ...defaultSettings(), batch_size: 1 });
    await repository.saveEntries([entry(0), entry(1)]);
    const batch = (await repository.startBatch())!;
    const data = await repository.load();
    await repository.saveEntries([{ ...data.entries[0], suspended: true }]);
    const next = (await repository.startBatch())!;
    expect(next.id).not.toBe(batch.id);
    expect(next.entry_ids).toEqual([data.entries[1].id]);
  });

  it('restores atomically, rejects malformed backups and invalidates stale submissions', async () => {
    const repository = createDemoRepository();
    await repository.saveEntries([entry(0)]);
    const original = await repository.load();
    const stale = await answer(repository, original.entries[0].id);
    await repository.restoreBackup(exportBackup(original));
    await expect(repository.submitReview(stale)).rejects.toThrow('进度');
    await expect(repository.saveEntries([original.entries[0]])).rejects.toThrow('修改');
    const current = await repository.load();
    const invalid = exportBackup(current);
    invalid.data.entries = [];
    await expect(repository.restoreBackup(invalid)).rejects.toThrow('引用');
    expect(await repository.load()).toEqual(current);
  });

  it('rejects old minute schedules and repeat or sibling reviews before the next eligible day', async () => {
    const repository = createDemoRepository();
    await repository.saveSettings({ ...defaultSettings(), production_enabled: true, timezone: 'America/New_York' });
    const item = { ...entry(0), meaning_zh: '词' };
    await repository.saveEntries([item]);
    const at = new Date('2026-11-01T04:30:00.000Z'); // 00:30 before the 25-hour DST day.
    const input = await answer(repository, item.id, at);
    const minute = { ...input, next_state: { ...input.next_state, due: new Date(+at + 60000).toISOString() } };
    await expect(repository.submitReview(minute)).rejects.toThrow('复习调度间隔无效，请刷新页面后重试');
    expect((await repository.load()).reviews).toHaveLength(0);
    await repository.submitReview(input);
    await repository.submitReview(input);
    const after = await repository.load();
    expect(after.reviews).toHaveLength(1);
    expect(after.cards.find(card => card.kind === 'production')?.bury_until).toBe('2026-11-02T05:00:00.000Z');
    for (const kind of ['recognition', 'production'] as const) {
      // Exactly 24 elapsed hours still lands on the same New York calendar day.
      await expect(repository.submitReview(await answer(repository, item.id, new Date(+at + 86400000), kind)))
        .rejects.toThrow('复习调度间隔无效');
    }
    expect(await repository.load()).toEqual(after);
    const next = await answer(repository, item.id, new Date(nextEligibleReviewAt(at, after.settings.timezone)));
    await repository.submitReview(next);
    expect((await repository.load()).reviews).toHaveLength(2);
    await repository.undoReview(next.operation_id);
    expect((await repository.load()).cards.find(card => card.id === input.card_id)?.state).toEqual(input.next_state);
  });

  it('normalizes legacy live due dates without changing history and preserves retry and undo safety', async () => {
    const at = new Date('2026-01-01T12:00:00.000Z');
    const snapshot: Snapshot = emptySnapshot();
    snapshot.settings.timezone = 'America/New_York';
    const item = { ...entry(0), revision: 1 };
    const before: StudyCard = { id: crypto.randomUUID(), entry_id: item.id, kind: 'recognition', state: initialState(at), revision: 1, bury_until: null };
    const nextState = { ...schedule(before, 3, snapshot.settings, at), state: 1, scheduled_days: 0, learning_steps: 1,
      due: new Date(+at + 600000).toISOString() };
    const after = { ...before, state: nextState, revision: 2 };
    const input: ReviewInput = { operation_id: crypto.randomUUID(), card_id: before.id, expected_revision: 1, rating: 3,
      reviewed_at: at.toISOString(), next_state: nextState };
    snapshot.entries.push(item); snapshot.cards.push(after);
    snapshot.reviews.push({ id: input.operation_id, card_id: after.id, entry_id: item.id, rating: 3,
      reviewed_at: input.reviewed_at, before, after: structuredClone(after), undone: false });
    const repository = createDemoRepository(snapshot);
    const migrated = await repository.load();
    expect(migrated.cards[0].state).toEqual({ ...nextState, due: '2026-01-02T12:00:00.000Z' });
    expect(migrated.cards[0].revision).toBe(3);
    expect(Date.parse(migrated.cards[0].state.due)).toBeLessThan(Date.now());
    expect(migrated.reviews).toEqual(snapshot.reviews);
    await repository.submitReview(input); // A committed minute-based retry predates the policy.
    expect(await repository.load()).toEqual(migrated);
    await repository.undoReview(input.operation_id);
    expect((await repository.load()).cards[0].state).toEqual(before.state);
    await repository.restoreBackup(exportBackup(snapshot));
    const restored = await repository.load();
    expect(restored.cards[0].state.due).toBe('2026-01-02T12:00:00.000Z');
    expect(restored.reviews).toEqual(snapshot.reviews);
    await expect(repository.undoReview(input.operation_id)).rejects.toThrow('无法撤销');
    // Even a backup with pre-normalized due but unchanged historical versions cannot
    // make a restore look like the one-revision migration-only undo exception.
    values.clear();
    const normalizedBackup = exportBackup(snapshot);
    normalizedBackup.data.cards[0].state.due = '2026-01-02T12:00:00.000Z';
    const fresh = createDemoRepository();
    await fresh.restoreBackup(normalizedBackup);
    await expect(fresh.undoReview(input.operation_id)).rejects.toThrow('无法撤销');
  });
});

it('uses the private snapshot RPC and only falls back on installations missing the new RPC', async () => {
  const rpc = vi.fn();
  vi.resetModules();
  vi.stubEnv('VITE_SUPABASE_URL', 'https://example.org');
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'example');
  vi.doMock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc }) }));
  try {
    const repository = (await import('./repository')).createCloudRepository();
    const snapshot = { ...emptySnapshot(), quizzes: [] };
    rpc.mockResolvedValueOnce({ data: snapshot });
    await expect(repository.load()).resolves.toEqual(snapshot);
    expect(rpc).toHaveBeenCalledWith('load_snapshot_with_quizzes', { p_timezone: expect.any(String) });
    rpc.mockResolvedValueOnce({ error: { code: '42501', message: '拒绝访问' } });
    await expect(repository.load()).rejects.toMatchObject({ code: '42501' });
    expect(rpc).toHaveBeenCalledTimes(2);
    rpc.mockResolvedValueOnce({ error: { code: 'PGRST202' } }).mockResolvedValueOnce({ data: emptySnapshot() });
    await expect(repository.load()).resolves.toEqual(emptySnapshot());
    expect(rpc).toHaveBeenLastCalledWith('load_snapshot', { p_timezone: expect.any(String) });
    const id = crypto.randomUUID();
    rpc.mockResolvedValueOnce({ data: 3 });
    await expect(repository.saveQuizProgress(id, 2, {})).resolves.toBe(3);
    expect(rpc).toHaveBeenLastCalledWith('save_quiz_progress', { p_entry_id: id, p_expected_revision: 2, p_progress: {} });
    rpc.mockResolvedValueOnce({ error: { code: 'PT409', message: '版本冲突' } });
    await expect(repository.saveQuizProgress(id, 1, {})).rejects.toMatchObject({ code: 'PT409' });
  } finally {
    vi.doUnmock('@supabase/supabase-js');
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});
