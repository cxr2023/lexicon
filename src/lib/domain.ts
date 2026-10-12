import { createEmptyCard, fsrs, type Card, type State } from 'ts-fsrs';
import type { Entry, FSRSState, RatingValue, Settings, Snapshot, StudyCard } from '../types';

const DAY_MS = 24 * 60 * 60 * 1000;

export function defaultSettings(): Settings {
  return {
    batch_size: 10,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    hide_chinese: false,
    production_enabled: false,
    cloze_enabled: false,
    retention: 0.9,
  };
}

export function emptySnapshot(): Snapshot {
  return { entries: [], cards: [], reviews: [], batches: [], settings: defaultSettings() };
}

export function createEntry(patch: Partial<Entry> = {}): Entry {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(), term: '', ipa_us: '', definition_en: '', meaning_zh: '',
    type: 'word', pos: '', example: '', example_translation: '', usage: '', tags: [],
    source: '', notes: '', favorite: false, suspended: false,
    created_at: now, updated_at: now, revision: 0, ...patch,
  };
}

const unconfirmed = /待确认|待补全|待核实|需确认|\b(?:TBD|TODO)\b|\[uncertain\]/i;
const placeholder = /^(?:[-—–?？…]+|unknown|n\/a|null|undefined)$/i;
export function isReady(entry: Entry): boolean {
  return [entry.term, entry.ipa_us, entry.definition_en].every(value =>
    Boolean(value.trim()) && !unconfirmed.test(value) && !placeholder.test(value.trim()),
  ) && !unconfirmed.test(entry.notes);
}

export function serializeState(card: Card): FSRSState {
  const { due, last_review, ...rest } = card;
  return { ...rest, due: due.toISOString(), ...(last_review ? { last_review: last_review.toISOString() } : {}) };
}

export function initialState(now = new Date()): FSRSState {
  return serializeState(createEmptyCard(now));
}

export function schedule(card: StudyCard, rating: RatingValue, settings: Settings, now = new Date()): FSRSState {
  if (![1, 2, 3, 4].includes(rating)) throw new Error('无效的评分。');
  if (!Number.isFinite(now.getTime())) throw new Error('无效的复习时间。');
  if (card.state.last_review && now < new Date(card.state.last_review)) throw new Error('复习时间不能早于上次复习。');
  const scheduler = fsrs({
    request_retention: settings.retention,
    enable_fuzz: false,
    enable_short_term: false,
    learning_steps: [],
    relearning_steps: [],
  });
  const state: Card = {
    ...card.state, state: card.state.state as State,
    due: new Date(card.state.due),
    last_review: card.state.last_review ? new Date(card.state.last_review) : undefined,
  };
  const next = scheduler.next(state, now, rating).card;
  // FSRS's long-term scheduler already uses whole 24-hour intervals. A 25-hour
  // local day can still contain now + 24h, so also require a new learning day.
  next.due = new Date(Math.max(next.due.getTime(), nextEligibleReviewAt(now, settings.timezone)));
  next.scheduled_days = Math.max(1, next.scheduled_days);
  return serializeState(next);
}

export function previewIntervals(card: StudyCard, settings: Settings, now = new Date()): { rating: RatingValue; label: string; state: FSRSState }[] {
  return ([1, 2, 3, 4] as const).map(rating => {
    const state = schedule(card, rating, settings, now);
    const minutes = Math.max(1, Math.round((new Date(state.due).getTime() - now.getTime()) / 60_000));
    const label = minutes < 60 ? `${minutes} 分钟` : minutes < 1440 ? `${Math.round(minutes / 60)} 小时` : `${Math.round(minutes / 1440)} 天`;
    return { rating, label, state };
  });
}

const dayFormatters = new Map<string, Intl.DateTimeFormat>();
export function learningDay(date: Date | string, timezone: string): string {
  let formatter = dayFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
    if (dayFormatters.size >= 64) dayFormatters.clear();
    dayFormatters.set(timezone, formatter);
  }
  const parts = formatter.formatToParts(typeof date === 'string' ? new Date(date) : date);
  const get = (type: string) => parts.find(part => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Earliest automatic review: 24 elapsed hours and a different account day. */
export function nextEligibleReviewAt(at: Date | string, timezone: string): number {
  const time = typeof at === 'string' ? Date.parse(at) : at.getTime();
  if (!Number.isFinite(time)) throw new Error('无效的复习时间。');
  const earliest = time + DAY_MS;
  const day = learningDay(new Date(time), timezone);
  if (learningDay(new Date(earliest), timezone) !== day) return earliest;
  // Fall-back DST can make the same learning day last 25 hours. Find the first
  // millisecond of the following day instead of relying on the device timezone.
  let lo = earliest, hi = earliest + DAY_MS;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (learningDay(new Date(mid), timezone) === day) lo = mid;
    else hi = mid;
  }
  return hi;
}

function latestEntryReviews(snapshot: Snapshot): Map<string, number> {
  const latest = new Map<string, number>();
  const remember = (entryId: string, at: string | undefined) => {
    if (!at) return;
    const time = Date.parse(at);
    if (Number.isFinite(time) && time > (latest.get(entryId) ?? -Infinity)) latest.set(entryId, time);
  };
  for (const event of snapshot.reviews) if (!event.undone) remember(event.entry_id, event.reviewed_at);
  // Old backups can retain a studied card without its complete history.
  for (const card of snapshot.cards) remember(card.entry_id, card.state.last_review);
  return latest;
}

function buryTime(until: string | null, timezone: string): number {
  if (!until) return -Infinity;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) return Date.parse(until);
  // Legacy backups used a local YYYY-MM-DD value rather than a UTC timestamp.
  const utc = Date.parse(until);
  let lo = utc - 36 * 60 * 60 * 1000, hi = utc + 36 * 60 * 60 * 1000;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (learningDay(new Date(mid), timezone) < until) lo = mid;
    else hi = mid;
  }
  return hi;
}

function effectiveDue(card: StudyCard, settings: Settings, latestReview: number | undefined): number {
  const ownReview = card.state.last_review ? Date.parse(card.state.last_review) : -Infinity;
  const latest = Math.max(latestReview ?? -Infinity, ownReview);
  return Math.max(Date.parse(card.state.due), buryTime(card.bury_until, settings.timezone),
    Number.isFinite(latest) ? nextEligibleReviewAt(new Date(latest), settings.timezone) : -Infinity);
}

/** Compute compatibility constraints without changing any card or history. */
export function effectiveReviewDue(card: StudyCard, snapshot: Snapshot): number {
  return effectiveDue(card, snapshot.settings, latestEntryReviews(snapshot).get(card.entry_id));
}

/** Find the next automatic review with one pass over history, rather than one per card. */
export function nextReviewDue(snapshot: Snapshot, now = new Date()): number | undefined {
  const entries = new Map(snapshot.entries.map(entry => [entry.id, entry]));
  const studied = new Set(snapshot.cards.filter(card => card.kind === 'recognition' && card.state.reps > 0).map(card => card.entry_id));
  const latest = latestEntryReviews(snapshot);
  let next: number | undefined;
  for (const card of snapshot.cards) {
    const entry = entries.get(card.entry_id);
    if (!entry || !isReady(entry) || entry.suspended || !isCardEnabled(card, entry, snapshot.settings)) continue;
    if (!(card.state.reps > 0 || (card.kind !== 'recognition' && studied.has(card.entry_id)))) continue;
    const due = effectiveDue(card, snapshot.settings, latest.get(card.entry_id));
    if (due > now.getTime() && (next === undefined || due < next)) next = due;
  }
  return next;
}

/** Read-only browsing includes paused entries and never alters FSRS progress. */
export function manualReviewEntries(snapshot: Snapshot, scope: 'today' | 'learned', now = new Date()): Entry[] {
  const today = learningDay(now, snapshot.settings.timezone);
  const selected = new Set<string>();
  const latest = latestEntryReviews(snapshot);
  for (const event of snapshot.reviews) {
    if (!event.undone && (scope === 'learned' || learningDay(event.reviewed_at, snapshot.settings.timezone) === today)) selected.add(event.entry_id);
  }
  for (const card of snapshot.cards) {
    if (card.kind !== 'recognition' || card.state.reps <= 0) continue;
    if (scope === 'learned' || (card.state.last_review && learningDay(card.state.last_review, snapshot.settings.timezone) === today)) selected.add(card.entry_id);
  }
  return snapshot.entries.filter(entry => selected.has(entry.id) && isReady(entry))
    .sort((a, b) => (latest.get(b.id) ?? -Infinity) - (latest.get(a.id) ?? -Infinity)
      || Date.parse(b.created_at) - Date.parse(a.created_at) || a.term.localeCompare(b.term) || a.id.localeCompare(b.id));
}

export function hasCloze(entry: Entry): boolean { return /\{\{[^{}]+\}\}/.test(entry.example); }
export function isCardEnabled(card: StudyCard, entry: Entry, settings: Settings): boolean {
  return card.kind === 'recognition' ||
    (card.kind === 'production' && settings.production_enabled && Boolean(entry.meaning_zh.trim())) ||
    (card.kind === 'cloze' && settings.cloze_enabled && hasCloze(entry));
}

export function eligibleCards(snapshot: Snapshot, now = new Date()): StudyCard[] {
  const { settings } = snapshot;
  const entries = new Map(snapshot.entries.map(entry => [entry.id, entry]));
  const studied = new Set(snapshot.cards.filter(card => card.kind === 'recognition' && card.state.reps > 0).map(card => card.entry_id));
  const latest = latestEntryReviews(snapshot);
  const due = new Map(snapshot.cards.map(card => [card.id, effectiveDue(card, settings, latest.get(card.entry_id))]));
  return snapshot.cards.filter(card => {
    const entry = entries.get(card.entry_id);
    if (!entry || !isReady(entry) || entry.suspended || !isCardEnabled(card, entry, settings)) return false;
    if (due.get(card.id)! > now.getTime()) return false;
    return card.state.state > 0 || (card.kind !== 'recognition' && studied.has(entry.id));
  }).sort((a, b) => due.get(a.id)! - due.get(b.id)! || a.id.localeCompare(b.id));
}
