import { describe, expect, it } from 'vitest';
import type { ReviewEvent, StudyCard, Snapshot } from '../types';
import { createEntry, defaultSettings, effectiveReviewDue, eligibleCards, emptySnapshot, initialState, isReady, learningDay, manualReviewEntries, nextEligibleReviewAt, nextReviewDue, previewIntervals, schedule } from './domain';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-10-09T14:00:00.000Z');
const entry = createEntry({ term: 'apple', ipa_us: '/ˈæpəl/', definition_en: 'A round fruit.', meaning_zh: '苹果', example: 'An {{apple}}.' });
const makeCard = (kind: StudyCard['kind'] = 'recognition'): StudyCard => ({ id: crypto.randomUUID(), entry_id: entry.id, kind, state: initialState(now), revision: 0, bury_until: null });
const settings = { ...defaultSettings(), timezone: 'America/New_York' };
const snapshotWith = (cards: StudyCard[], reviews: ReviewEvent[] = []): Snapshot => ({ ...emptySnapshot(), settings: { ...settings, production_enabled: true, cloze_enabled: true }, entries: [entry], cards, reviews });
const legacyCard = (state: 1 | 3 = 1, at = now): StudyCard => ({ ...makeCard(), state: { ...initialState(at), stability: 1.5, difficulty: 5, reps: 2, lapses: state === 3 ? 1 : 0, state, learning_steps: 1, last_review: at.toISOString(), due: new Date(at.getTime() + 60_000).toISOString() } });
const eventFor = (card: StudyCard, at = now, undone = false): ReviewEvent => ({ id: crypto.randomUUID(), card_id: card.id, entry_id: card.entry_id, rating: 1, reviewed_at: at.toISOString(), before: { ...card, state: initialState(at) }, after: card, undone });

describe('learning eligibility', () => {
  it('requires IPA and English definition but not Chinese', () => {
    expect(isReady({ ...entry, meaning_zh: '' })).toBe(true);
    expect(isReady({ ...entry, ipa_us: '' })).toBe(false);
    expect(isReady({ ...entry, definition_en: '待确认' })).toBe(false);
    expect(isReady({ ...entry, ipa_us: 'TODO' })).toBe(false);
    expect(isReady({ ...entry, notes: '读音待确认' })).toBe(false);
  });

  it('excludes new recognition and disables optional directions by default', () => {
    const snapshot = { ...emptySnapshot(), settings, entries: [entry], cards: [makeCard(), makeCard('production'), makeCard('cloze')] };
    expect(eligibleCards(snapshot, now)).toEqual([]);
  });

  it('hides old short-term cards and new siblings until a full 24 hours have elapsed', () => {
    const recognition = legacyCard();
    const production = makeCard('production');
    const cloze = makeCard('cloze');
    const snapshot = snapshotWith([recognition, production, cloze], [eventFor(recognition)]);
    const original = structuredClone(snapshot);
    for (const time of [now.getTime() + 60_000, Date.parse('2026-10-10T04:00:00Z'), now.getTime() + DAY - 1]) {
      expect(eligibleCards(snapshot, new Date(time))).toEqual([]);
    }
    expect(new Set(eligibleCards(snapshot, new Date(now.getTime() + DAY)).map(card => card.id))).toEqual(new Set(snapshot.cards.map(card => card.id)));
    expect(effectiveReviewDue(recognition, snapshot)).toBe(now.getTime() + DAY);
    expect(snapshot).toEqual(original);
  });

  it('also honors live sibling timestamps when review history is absent', () => {
    const recognition = legacyCard(3, new Date(now.getTime() - 2 * DAY));
    const production = { ...makeCard('production'), state: { ...initialState(now), reps: 1, state: 2, stability: 1, difficulty: 5, last_review: now.toISOString() } };
    const snapshot = snapshotWith([recognition, production]);
    expect(effectiveReviewDue(recognition, snapshot)).toBe(now.getTime() + DAY);
    expect(eligibleCards(snapshot, new Date(now.getTime() + DAY - 1))).toEqual([]);
    expect(eligibleCards(snapshot, new Date(now.getTime() + DAY))).toHaveLength(2);
  });

  it('uses effective due time for sorting and preserves longer scheduled intervals', () => {
    const legacy = legacyCard();
    const laterEntry = createEntry({ ...entry, id: crypto.randomUUID(), term: 'pear' });
    const later = { ...legacyCard(3, new Date(now.getTime() - 5 * DAY)), entry_id: laterEntry.id };
    later.state.due = new Date(now.getTime() + 4 * DAY).toISOString();
    const snapshot = { ...snapshotWith([later, legacy]), entries: [entry, laterEntry] };
    expect(effectiveReviewDue(later, snapshot)).toBe(now.getTime() + 4 * DAY);
    expect(eligibleCards(snapshot, new Date(now.getTime() + 5 * DAY)).map(card => card.id)).toEqual([legacy.id, later.id]);
  });

  it('ignores undone history while preserving the previous active review constraint', () => {
    const recognition = legacyCard(1, new Date(now.getTime() - 2 * DAY));
    const activeAt = new Date(now.getTime() - DAY);
    const active = eventFor(recognition, activeAt);
    const undone = eventFor(recognition, now, true);
    const snapshot = snapshotWith([recognition], [active, undone]);
    expect(effectiveReviewDue(recognition, snapshot)).toBe(now.getTime());
    expect(eligibleCards(snapshot, now)).toEqual([recognition]);
  });

  it('respects explicit bury timestamps and legacy account-date-only values', () => {
    const card = legacyCard(1, new Date(now.getTime() - 3 * DAY));
    card.bury_until = '2026-10-10T18:00:00.000Z';
    expect(effectiveReviewDue(card, snapshotWith([card]))).toBe(Date.parse(card.bury_until));
    card.bury_until = '2026-10-10';
    const snapshot = snapshotWith([card]);
    expect(effectiveReviewDue(card, snapshot)).toBe(Date.parse('2026-10-10T04:00:00.000Z'));
    expect(eligibleCards(snapshot, new Date('2026-10-10T03:59:59.999Z'))).toEqual([]);
    expect(eligibleCards(snapshot, new Date('2026-10-10T04:00:00.000Z'))).toEqual([card]);
  });

  it('excludes suspended, draft, orphaned, disabled and contentless optional cards', () => {
    const card = legacyCard(1, new Date(now.getTime() - 3 * DAY));
    const snapshot = snapshotWith([card, makeCard('production'), makeCard('cloze')]);
    snapshot.entries = [{ ...entry, suspended: true }];
    expect(eligibleCards(snapshot, now)).toEqual([]);
    snapshot.entries = [{ ...entry, suspended: false, ipa_us: '' }];
    expect(eligibleCards(snapshot, now)).toEqual([]);
    snapshot.entries = [];
    expect(eligibleCards(snapshot, now)).toEqual([]);
    snapshot.entries = [{ ...entry, meaning_zh: '', example: '' }];
    expect(eligibleCards(snapshot, now)).toEqual([card]);
    snapshot.entries = [entry];
    snapshot.settings = settings;
    expect(eligibleCards(snapshot, now)).toEqual([card]);
  });

  it('finds the next future review across enabled directions, excluding paused, draft and unlearned entries', () => {
    const paused = createEntry({ ...entry, id: crypto.randomUUID(), term: 'paused', suspended: true });
    const draft = createEntry({ ...entry, id: crypto.randomUUID(), term: 'draft', ipa_us: '' });
    const fresh = createEntry({ ...entry, id: crypto.randomUUID(), term: 'fresh' });
    const overdue = createEntry({ ...entry, id: crypto.randomUUID(), term: 'overdue' });
    const recognition = legacyCard(1, new Date(now.getTime() - 3 * DAY));
    recognition.state.due = new Date(now.getTime() + 5 * DAY).toISOString();
    const production = { ...makeCard('production'), bury_until: new Date(now.getTime() + 2 * DAY).toISOString() };
    const cloze = { ...makeCard('cloze'), bury_until: new Date(now.getTime() + DAY).toISOString() };
    const excluded = [paused, draft, overdue].map(item => ({ ...legacyCard(1, new Date(now.getTime() - 3 * DAY)), entry_id: item.id,
      state: { ...recognition.state, due: new Date(now.getTime() + (item === overdue ? -1 : 1) * 3600000).toISOString() } }));
    const newCards = [makeCard(), makeCard('production')].map(card => ({ ...card, entry_id: fresh.id,
      state: { ...card.state, due: new Date(now.getTime() + 60000).toISOString() } }));
    const snapshot = { ...snapshotWith([recognition, production, cloze, ...excluded, ...newCards]), entries: [entry, paused, draft, fresh, overdue] };
    snapshot.settings.cloze_enabled = false;
    const original = structuredClone(snapshot);
    expect(nextReviewDue(snapshot, now)).toBe(now.getTime() + 2 * DAY);
    expect(snapshot).toEqual(original);
    snapshot.settings.cloze_enabled = true;
    expect(nextReviewDue(snapshot, now)).toBe(now.getTime() + DAY);
    snapshot.settings.production_enabled = false;
    snapshot.settings.cloze_enabled = false;
    expect(nextReviewDue(snapshot, now)).toBe(now.getTime() + 5 * DAY);
    snapshot.entries = snapshot.entries.map(item => item.id === entry.id ? { ...item, suspended: true } : item);
    expect(nextReviewDue(snapshot, now)).toBeUndefined();
  });
});

describe('FSRS day-level scheduling', () => {
  it('schedules every first rating at least one day later without mutating input', () => {
    const card = makeCard();
    const copy = structuredClone(card);
    const previews = previewIntervals(card, settings, now);
    expect(previews.map(item => item.rating)).toEqual([1, 2, 3, 4]);
    for (const item of previews) {
      expect(Date.parse(item.state.due) - now.getTime()).toBeGreaterThanOrEqual(DAY);
      expect(item.state.state).toBe(2);
      expect(item.state.learning_steps).toBe(0);
      expect(item.state.scheduled_days).toBeGreaterThanOrEqual(1);
      expect(item.label).toMatch(/天$/);
    }
    expect(schedule(card, 1, settings, now).due).toBe('2026-10-10T14:00:00.000Z');
    expect(card).toEqual(copy);
  });

  it('accepts legacy learning/relearning and review states and removes all minute steps', () => {
    const newCard = makeCard();
    const review = { ...newCard, state: schedule(newCard, 4, settings, now) };
    const at = new Date('2026-11-02T14:00:00Z');
    for (const card of [newCard, legacyCard(1), review, legacyCard(3)]) {
      for (const preview of previewIntervals(card, settings, at)) {
        expect(preview.state.reps).toBe(card.state.reps + 1);
        expect(Number.isFinite(preview.state.stability)).toBe(true);
        expect(preview.state.last_review).toBe(at.toISOString());
        expect(preview.state.state).toBe(2);
        expect(preview.state.learning_steps).toBe(0);
        expect(Date.parse(preview.state.due)).toBeGreaterThanOrEqual(at.getTime() + DAY);
      }
    }
    const forgotten = schedule(review, 1, settings, at);
    expect(forgotten.lapses).toBe(review.state.lapses + 1);
    expect(forgotten.state).toBe(2);
  });

  it('retains FSRS longer intervals and calculates elapsed days at the actual overdue review time', () => {
    const card = legacyCard();
    card.state = { ...card.state, state: 2, stability: 100, difficulty: 4, scheduled_days: 60, reps: 20, last_review: '2026-07-01T14:00:00.000Z', due: '2026-08-30T14:00:00.000Z' };
    const next = schedule(card, 3, settings, now);
    expect(next.elapsed_days).toBe(100);
    expect(next.reps).toBe(21);
    expect(next.stability).toBeGreaterThan(10);
    expect(next.scheduled_days).toBeGreaterThan(1);
    expect(Date.parse(next.due)).toBeGreaterThan(now.getTime() + DAY);
    expect(next.last_review).toBe(now.toISOString());
  });

  it('keeps a full 24-hour minimum even at high retention and rejects invalid or stale input', () => {
    const card = makeCard();
    for (const rating of [1, 2, 3, 4] as const) expect(Date.parse(schedule(card, rating, { ...settings, retention: 0.99 }, now).due)).toBeGreaterThanOrEqual(now.getTime() + DAY);
    card.state = schedule(card, 3, settings, now);
    expect(() => schedule(card, 3, settings, new Date('2026-10-08T00:00:00Z'))).toThrow('不能早于');
    expect(() => schedule(card, 3, settings, new Date('invalid'))).toThrow('无效');
  });
});

describe('account learning days and elapsed time', () => {
  it('uses account timezone and handles DST midnight boundaries', () => {
    expect(learningDay('2026-10-09T02:00:00Z', 'America/New_York')).toBe('2026-10-08');
    expect(learningDay('2026-10-09T02:00:00Z', 'Asia/Shanghai')).toBe('2026-10-09');
    expect(learningDay('2026-11-01T04:30:00Z', 'America/New_York')).toBe('2026-11-01');
    expect(learningDay('2026-11-02T04:30:00Z', 'America/New_York')).toBe('2026-11-01');
  });

  it('waits beyond 24 hours when fall-back DST would still be the same learning day', () => {
    const at = new Date('2026-11-01T04:30:00.000Z');
    const earliest = Date.parse('2026-11-02T05:00:00.000Z');
    expect(nextEligibleReviewAt(at, settings.timezone)).toBe(earliest);
    const card = makeCard();
    const next = schedule(card, 1, settings, at);
    expect(Date.parse(next.due)).toBe(earliest);
    expect(learningDay(next.due, settings.timezone)).not.toBe(learningDay(at, settings.timezone));
    const old = legacyCard(3, at);
    const snapshot = snapshotWith([old, makeCard('production')]);
    expect(eligibleCards(snapshot, new Date(at.getTime() + DAY))).toEqual([]);
    expect(eligibleCards(snapshot, new Date(earliest))).toHaveLength(2);
  });

  it('does not shorten the elapsed minimum at spring-forward or just after local midnight', () => {
    const at = new Date('2026-03-08T05:30:00.000Z');
    expect(nextEligibleReviewAt(at, settings.timezone)).toBe(at.getTime() + DAY);
    const late = new Date('2026-10-10T03:50:00.000Z');
    const card = legacyCard(1, late);
    expect(eligibleCards(snapshotWith([card]), new Date('2026-10-10T04:00:00.000Z'))).toEqual([]);
    expect(effectiveReviewDue(card, snapshotWith([card]))).toBe(late.getTime() + DAY);
  });
});

describe('manual review lists', () => {
  it('includes paused entries and reviews from every kind, excluding drafts, deleted and undone-only entries', () => {
    const today = new Date('2026-10-09T20:00:00.000Z');
    const paused = createEntry({ ...entry, id: crypto.randomUUID(), term: 'paused', suspended: true });
    const draft = createEntry({ ...entry, id: crypto.randomUUID(), term: 'draft', ipa_us: '' });
    const undone = createEntry({ ...entry, id: crypto.randomUUID(), term: 'undone' });
    const fresh = createEntry({ ...entry, id: crypto.randomUUID(), term: 'fresh' });
    const regularCard = legacyCard();
    const pausedCard = { ...makeCard('production'), entry_id: paused.id, state: { ...initialState(now), reps: 1, state: 2 } };
    const draftCard = { ...makeCard(), entry_id: draft.id };
    const undoneCard = { ...makeCard(), entry_id: undone.id };
    const deletedCard = { ...makeCard(), entry_id: crypto.randomUUID() };
    const snapshot: Snapshot = { ...snapshotWith([regularCard, pausedCard, draftCard, undoneCard, deletedCard], [
      eventFor(regularCard), eventFor(pausedCard, new Date('2026-10-09T18:00:00Z')),
      eventFor(draftCard), eventFor(deletedCard), eventFor(undoneCard, now, true),
    ]), entries: [entry, paused, draft, undone, fresh] };
    const copy = structuredClone(snapshot);
    expect(manualReviewEntries(snapshot, 'today', today).map(item => item.id)).toEqual([paused.id, entry.id]);
    expect(manualReviewEntries(snapshot, 'learned', today).map(item => item.id)).toEqual([paused.id, entry.id]);
    expect(snapshot).toEqual(copy);
  });

  it('uses the account day and falls back to recognition progress when history is absent', () => {
    const at = new Date('2026-10-09T02:00:00.000Z'); // New York: Oct 8, Shanghai: Oct 9.
    const oldEntry = createEntry({ ...entry, id: crypto.randomUUID(), term: 'old' });
    const boundaryEntry = createEntry({ ...entry, id: crypto.randomUUID(), term: 'boundary' });
    const recent = legacyCard(1, new Date('2026-10-09T01:00:00.000Z'));
    const old = { ...legacyCard(1, new Date('2026-10-08T03:59:59.000Z')), entry_id: oldEntry.id };
    const boundary = { ...legacyCard(1, new Date('2026-10-08T05:00:00.000Z')), entry_id: boundaryEntry.id };
    const snapshot = { ...snapshotWith([recent, old, boundary]), entries: [entry, oldEntry, boundaryEntry] };
    expect(manualReviewEntries(snapshot, 'today', at).map(item => item.id)).toEqual([entry.id, boundaryEntry.id]);
    expect(manualReviewEntries(snapshot, 'learned', at).map(item => item.id)).toEqual([entry.id, boundaryEntry.id, oldEntry.id]);
    snapshot.settings = { ...settings, timezone: 'Asia/Shanghai', production_enabled: true, cloze_enabled: true };
    expect(manualReviewEntries(snapshot, 'today', at).map(item => item.id)).toEqual([entry.id]);
  });
});
