import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, Eye, EyeOff } from 'lucide-react';
import { manualReviewEntries } from '../lib/domain';
import type { WorkspaceProps } from '../types';
import WordForms from './WordForms';
import NoteContent from './NoteContent';
import QuizPanel from './QuizPanel';

type Scope = 'today' | 'learned';

export default function ManualReview({ snapshot, repository, refresh, navigate }: Pick<WorkspaceProps, 'snapshot' | 'repository' | 'refresh'> & { navigate: (page: string) => void }) {
  const [scope, setScope] = useState<Scope>('today');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [chineseKey, setChineseKey] = useState<string | null>(null);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    const update = () => setClock(Date.now());
    const timer = window.setInterval(update, 60_000);
    document.addEventListener('visibilitychange', update);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, []);
  const todayEntries = useMemo(() => manualReviewEntries(snapshot, 'today', new Date(clock)), [snapshot, clock]);
  const learnedEntries = useMemo(() => manualReviewEntries(snapshot, 'learned', new Date(clock)), [snapshot, clock]);
  const entries = scope === 'today' ? todayEntries : learnedEntries;
  // Keep the current word through refreshes; if it was deleted, show a valid remaining word.
  const index = Math.max(0, entries.findIndex(entry => entry.id === selectedId));
  const entry = entries[index];
  const viewKey = entry ? `${scope}:${entry.id}:${entry.revision}` : '';
  const revealed = Boolean(entry && revealedKey === viewKey);
  const showChinese = !snapshot.settings.hide_chinese || chineseKey === viewKey;
  useEffect(() => {
    const currentId = entry?.id ?? null;
    if (selectedId !== currentId) setSelectedId(currentId);
  }, [entry?.id, selectedId]);

  const select = (id: string) => { setSelectedId(id); setRevealedKey(null); setChineseKey(null); };
  const move = (offset: number) => {
    const next = entries[index + offset];
    if (next) select(next.id);
  };
  const changeScope = (next: Scope) => { setScope(next); setSelectedId(null); setRevealedKey(null); setChineseKey(null); };
  const toggleAnswer = () => setRevealedKey(revealed ? null : viewKey);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || !entry) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      if (event.key === 'ArrowLeft' && index > 0) { event.preventDefault(); select(entries[index - 1].id); }
      if (event.key === 'ArrowRight' && index < entries.length - 1) { event.preventDefault(); select(entries[index + 1].id); }
      if (event.code === 'Space' && !(target instanceof HTMLElement && /^(BUTTON|A)$/.test(target.tagName))) {
        event.preventDefault(); setRevealedKey(revealed ? null : viewKey);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [entry, entries, index, revealed, viewKey]);

  return <section className="manual-review-page study-page page-enter">
    <div className="study-toolbar"><button className="text-link" onClick={() => navigate('today')}><ArrowLeft size={16} /> 返回今日学习</button><span className="manual-review-mode"><BookOpen size={14} /> 按自己的节奏翻阅</span></div>
    <div className="page-heading manual-review-heading"><p className="eyebrow">ANOTHER LOOK, ANYTIME</p><h1>自主翻阅</h1><p className="muted">学过的内容，随时再看一眼。<br />只翻阅，不评分，也不改变下次复习时间。</p></div>
    <div className="panel manual-review-controls">
      <div className="manual-review-scopes" role="group" aria-label="翻阅范围">
        <button type="button" aria-pressed={scope === 'today'} onClick={() => changeScope('today')}>今天学过<span>{todayEntries.length}</span></button>
        <button type="button" aria-pressed={scope === 'learned'} onClick={() => changeScope('learned')}>全部已学<span>{learnedEntries.length}</span></button>
      </div>
      {!!entries.length && <label className="manual-review-jump"><span>跳转词条</span><select value={entry.id} onChange={event => select(event.target.value)}>{entries.map((item, position) => <option key={item.id} value={item.id}>{position + 1}. {item.term}</option>)}</select></label>}
    </div>
    {entry ? <>
      <div className="manual-review-position"><span>{scope === 'today' ? '今天学过' : '全部已学'} · {entries.length} 个词条</span><span aria-live="polite">{index + 1} / {entries.length}</span></div>
      <article className="flashcard panel manual-review-card" tabIndex={-1} aria-labelledby="manual-review-term">
        <div className="flashcard-meta"><span className="tag">随时翻阅</span>{entry.suspended && <span className="muted">已暂停 · 可翻阅</span>}</div>
        <div className="flashcard-question"><h2 className="english-term" id="manual-review-term" lang="en">{entry.term}</h2>{entry.ipa_us && <p className="ipa big-ipa">{entry.ipa_us}<span>美式</span></p>}<p className="recall-hint">先想一想它的意思，再展开看看。</p></div>
        <div className="reveal-area"><button className={`btn ${revealed ? 'secondary' : 'primary'} reveal-button`} aria-expanded={revealed} aria-controls="manual-review-answer" aria-keyshortcuts="Space" onClick={toggleAnswer}>{revealed ? <EyeOff size={18} /> : <Eye size={18} />}{revealed ? '收起答案' : '显示答案'}<span className="keycap">空格</span></button></div>
        {revealed && <div className="flashcard-answer" id="manual-review-answer" aria-live="polite"><span className="eyebrow">MEANING IN ENGLISH</span><p className="english-definition" lang="en">{entry.definition_en}</p>{entry.meaning_zh && <div className="chinese-answer">{showChinese ? <p>{entry.meaning_zh}</p> : <button className="text-link" onClick={() => setChineseKey(viewKey)}>展开中文释义</button>}</div>}{entry.example && <blockquote><p lang="en">{entry.example.replace(/\{\{|\}\}/g, '')}</p>{entry.example_translation && showChinese && <small>{entry.example_translation}</small>}</blockquote>}{entry.usage && <p className="usage-note">{entry.usage}</p>}<WordForms forms={entry.word_forms} /><QuizPanel entry={entry} repository={repository} snapshot={snapshot} refresh={refresh} />{entry.notes && <div className="manual-review-notes"><span>个人笔记</span><NoteContent notes={entry.notes} /></div>}</div>}
      </article>
      <div className="manual-review-navigation"><button className="btn secondary" disabled={index === 0} aria-keyshortcuts="ArrowLeft" onClick={() => move(-1)}><ArrowLeft size={17} /> 上一个</button><span>← → 切换 · 空格查看答案</span><button className="btn secondary" disabled={index === entries.length - 1} aria-keyshortcuts="ArrowRight" onClick={() => move(1)}>下一个 <ArrowRight size={17} /></button></div>
      {index === entries.length - 1 && <p className="manual-review-end">已到最后一个，随时可以回头再看。</p>}
    </> : <div className="panel empty-state manual-review-empty"><BookOpen size={34} strokeWidth={1.4} /><h2>{scope === 'today' ? '今天还没有学过的内容' : '从第一次相遇开始'}</h2><p>{scope === 'today' ? '完成一次学习或复习后，词条就会出现在这里。' : '已学词条会留在这里，想起时随时翻阅。'}</p><div className="toolbar">{scope === 'today' && learnedEntries.length > 0 && <button className="btn primary" onClick={() => changeScope('learned')}>翻阅全部已学 · {learnedEntries.length} 个</button>}<button className={`btn ${scope === 'today' && learnedEntries.length > 0 ? 'secondary' : 'primary'}`} onClick={() => navigate('today')}>返回今日学习 <ArrowRight size={16} /></button></div></div>}
  </section>;
}
