import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, ArrowRight, BookOpenCheck, Check, Flag, LayoutGrid, X } from 'lucide-react';
import type { Entry, EntryQuiz, QuizRun, Repository, WorkspaceProps } from '../types';
import { grade, mistakesRun, newRun, questionsIn, wrongIds } from '../lib/quiz';
import StudyDialog from './StudyDialog';
import { useQuizSave } from './useQuizSave';
import './quiz.css';

type PanelProps = Pick<WorkspaceProps, 'repository' | 'snapshot' | 'refresh'> & { entry: Entry };
type Mode = 'solve' | 'graded' | 'history';
type Screen = 'question' | 'summary' | 'confirm';
type View = { mode: Mode; run: QuizRun; screen: Screen };
const letters = 'ABCD';
const label = (part: number) => String.fromCharCode(65 + part);

function rich(text: string) {
  return text.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g).map((t, i) =>
    t.startsWith('**') ? <strong key={i}>{t.slice(2,-2)}</strong> :
    t.startsWith('*') ? <em key={i}>{t.slice(1,-1)}</em> : t);
}

export default function QuizPanel({ entry, snapshot, repository, refresh }: PanelProps) {
  const quiz = snapshot.quizzes?.find(q => q.entry_id === entry.id);
  if (!quiz) return null;
  return <QuizLauncher key={entry.id} quiz={quiz} repository={repository} term={entry.term} refresh={refresh} />;
}

type LauncherProps = { quiz: EntryQuiz; term: string; repository: Repository; refresh: () => Promise<void> };
export function QuizLauncher({ quiz, term, repository, refresh, compact = false }: LauncherProps & { compact?: boolean }) {
  const [recent, setRecent] = useState(quiz);
  const active = recent.revision > quiz.revision ? recent : quiz;
  const [session, setSession] = useState<{ paper: EntryQuiz; view: View } | null>(null);
  const { run, result, pending = [] } = active.progress;
  const history = mistakesRun(active.progress);
  const questions = questionsIn(active.paper);
  const total = questions.length;
  const open = (run: QuizRun, mode: Mode = 'solve', screen: Screen = 'question') =>
    setSession({ paper: active, view: { run, mode, screen } });
  function close(saved: EntryQuiz) {
    setRecent(saved);
    setSession(null);
    if (saved.revision !== quiz.revision) void refresh().catch(() => {});
  }
  const start = () => open(run ?? newRun(questions.map(q => q.id)));
  const answered = run?.answers.filter(a => a !== null).length;
  const records = (result || history || (run && !compact)) && <div className="quiz-record">
    {run && !compact && <span>{run.ids.length < total ? '错题练习' : '已答'} {answered} / {run.ids.length}</span>}
    {result && <button onClick={() => open(result, 'graded', 'summary')}>
      {!compact && `上次全卷 ${total - wrongIds(questions, result).length} / ${total} · `}查看解析
    </button>}
    {!!pending.length && !run && <button className="quiz-pending" onClick={() => open(newRun(pending))}>重做错题 · {pending.length}</button>}
    {history && <button onClick={() => open(history, 'history')}>历史错题 · {history.ids.length}</button>}
  </div>;
  return <>
    {compact ? <>
      <button className="study-resource" type="button" aria-haspopup="dialog" onClick={start}>
        <BookOpenCheck size={16} aria-hidden="true" />
        {run ? '继续答题' : result ? '重做全卷' : '互动试卷'}
        <small>{run ? `${answered}/${run.ids.length}` : `${total} 题`}</small>
      </button>
      {records}
    </> : <section className="quiz-panel" aria-label="互动试卷">
      <div className="quiz-intro">
        <BookOpenCheck size={23} aria-hidden="true" />
        <div><strong>互动试卷</strong>
          <p>{total} 道单选题 · 建议 {active.paper.minutes} 分钟</p>
        </div>
        <button className="btn primary" onClick={start}>
          {run ? '继续答题' : result ? '重做全卷' : '开始答题'} <ArrowRight size={15} />
        </button>
      </div>
      {records}
    </section>}
    {session && <PaperDialog initial={session.view} quiz={session.paper} repository={repository}
      term={term} close={close} refresh={refresh} />}
  </>;
}

function PaperDialog({ initial, quiz, repository, term, refresh, close }: LauncherProps & {
  initial: View; close: (saved: EntryQuiz) => void;
}) {
  const content = useRef<HTMLDivElement>(null);
  const [view, setView] = useState(initial);
  const [leaving, setLeaving] = useState(false);
  const { progress, save, saving, error, retry, savedQuiz } = useQuizSave(quiz, repository);
  const { run, mode, screen } = view;
  const solving = mode === 'solve', history = mode === 'history';
  const { sections } = quiz.paper;
  const questions = questionsIn(quiz.paper);
  const item = questions[run.at - 1];
  const section = sections[item.part];
  const pos = run.ids.indexOf(run.at);
  const answer = run.answers[pos];
  const flagged = run.flags.includes(run.at);
  const total = run.ids.length;
  const missing = run.ids.filter((_,i) => run.answers[i] === null);
  const wrong = wrongIds(questions, run);
  const score = total - wrong.length;
  const answered = total - missing.length;
  const pending = progress.pending || [];
  const isLast = pos === total - 1;
  const navTitle = history ? '错题目录' : solving ? '核对与交卷' : '答题结果';

  useEffect(() => {
    content.current?.scrollTo(0,0);
    content.current?.focus({ preventScroll: true });
  }, [run.at, mode, screen]);
  useEffect(() => {
    if (leaving && !saving && !error) close(savedQuiz());
  }, [leaving, saving, error, close, savedQuiz]);

  function exit() {
    if (error) {
      if (window.confirm('有尚未同步的作答。放弃这些更改并返回词条？')) {
        void refresh().catch(() => {});
        close(savedQuiz());
      }
    } else if (saving) setLeaving(true);
    else close(savedQuiz());
  }
  function page(screen: Screen) { setView({ ...view, screen }); }
  function show(next: QuizRun) {
    setView({ mode, run: next, screen: 'question' });
    if (solving) save({ ...progress, run: next });
  }
  function go(id: number) {
    if (run.ids.includes(id)) show({ ...run, at: id });
  }
  function choose(index: number) {
    if (!solving || answer === index) return;
    const answers = run.answers.slice();
    answers[pos] = index;
    show({ ...run, answers });
  }
  function submit() {
    if (missing.length || screen !== 'confirm' || !solving) return;
    save(grade(questions, progress, run));
    setView({ run, mode: 'graded', screen: 'summary' });
  }
  function restart(ids: number[]) {
    const fresh = newRun(ids);
    setView({ run: fresh, mode: 'solve', screen: 'question' });
    save({ ...progress, run: fresh });
  }
  function keyboard(e: KeyboardEvent<HTMLDialogElement>) {
    if (leaving || e.repeat || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey || screen !== 'question') return;
    if (solving && /^[a-d]$/i.test(e.key)) { e.preventDefault(); choose(letters.indexOf(e.key.toUpperCase())); }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      go(run.ids[pos + (e.key === 'ArrowRight' ? 1 : -1)]);
    }
  }
  const nav = <button className="btn secondary" onClick={() => page('summary')}><LayoutGrid size={15} />{navTitle}</button>;
  const retryButton = !solving && !progress.run && pending.length > 0 &&
    <button className="btn primary" onClick={() => restart(pending)}>重做错题 · {pending.length}</button>;
  const historyButton = history && !progress.run && !pending.length &&
    <button className="btn primary" onClick={() => restart(run.ids)}>重做历史错题</button>;
  return <StudyDialog className="quiz-dialog" label={term + ' 互动试卷'} onExit={exit} onKeyDown={keyboard}>
    <header className="study-dialog-head">
      <button className="icon-button" aria-label="返回词条" title="返回词条" onClick={exit}><X size={20} /></button>
      <strong lang="en">{term}</strong>
      <span role="status">{error ? '未同步' : saving ? '保存中…' : repository.mode === 'cloud' ? '云端同步' : '本地练习'}</span>
      {screen === 'question' ? nav : <button className="btn secondary" onClick={() => page('question')}>返回题目</button>}
    </header>
    <div className="quiz-meter"><div style={{width: (100 * (solving ? answered : history ? pos+1 : score) / total) + '%'}} /></div>
    {error && <div className="quiz-warning" role="alert">
      {error === 'conflict' ? '进度已在其他设备更新。请返回词条，重新打开最新试卷。' : '作答暂未同步，请保持页面打开。'}
      {error === 'offline' && <button className="text-link" onClick={() => void retry()}>重新保存</button>}
    </div>}
    {leaving && !error && <div className="quiz-warning" role="status">正在保存，完成后返回词条…<button className="text-link" onClick={() => setLeaving(false)}>继续作答</button></div>}
    <div className="quiz-scroll" tabIndex={-1} ref={content} inert={leaving && !error}>
      {screen === 'question' ? <>
        <div className="quiz-row">
          <span className="quiz-counter">{history ? '历史错题' : total < questions.length ? '错题练习' : '第 ' + label(item.part) + ' 部分'}　{pos + 1} / {total}</span>
          {solving ? <button className="quiz-flag" aria-pressed={flagged}
            onClick={() => show({ ...run, flags: flagged ? run.flags.filter(n => n !== run.at) : [...run.flags, run.at] })}>
            <Flag size={14} fill={flagged ? 'currentColor' : 'none'} />{flagged ? '已标记' : '标记疑题'}</button>
            : <span className="quiz-status">{history ? pending.includes(run.at) ? '待巩固' : '已订正' : answer === item.correct ? '回答正确' : '回顾错题'}</span>}
        </div>
        <h2 lang="en">{section.name}</h2>
        <p lang="en" className="quiz-instruction">{section.figure ? item.figure ? 'Use the figure to choose the best answer.' : 'Choose the best answer.' : section.instruction}</p>
        {item.figure && <figure lang="en">
          <strong>{item.figure.title}</strong>
          <img src={item.figure.image} alt={item.figure.alt} />
          <figcaption>{rich(item.figure.caption)}</figcaption>
        </figure>}
        <div className="quiz-stem" id="quiz-prompt" lang="en"><span>{String(item.id).padStart(2,'0')}.</span> {rich(item.stem)}</div>
        <div className="quiz-options" role="group" aria-labelledby="quiz-prompt">
          {item.opts.map((option, i) => {
            const selected = i === answer;
            const good = !solving && i === item.correct;
            const bad = !solving && !good && selected;
            return <button type="button" key={i} className={'quiz-option' + (good ? ' good' : bad ? ' bad' : selected ? ' picked' : '')}
              aria-pressed={selected} disabled={!solving} onClick={() => choose(i)}>
              <span className="quiz-letter">{letters[i]}</span>
              <span lang="en" className={option.includes('/') && /[əɪˈʃ]/.test(option) ? 'ipa' : ''}>{rich(option)}</span>
              {solving && selected && <Check size={16} />}
              {(good || bad) && <small>{bad ? (history ? '上次误选' : '你的选择') : selected ? '答对了' : '正确答案'}</small>}
            </button>;
          })}
        </div>
        {!solving && <div className="quiz-why"><strong>答案 {letters[item.correct]}　·　{section.zh}</strong><p>{item.why}</p></div>}
        <div className="quiz-actions">
          <button className="btn secondary" disabled={!pos} onClick={() => go(run.ids[pos-1])}><ArrowLeft size={15} />上一题</button>
          {history && (retryButton || historyButton)}
          <span className="quiz-keys">{!history && (solving ? 'A–D 选择　·　← → 切换' : '← → 切换题目')}</span>
          <button className="btn primary" onClick={() => isLast ? page('summary') : go(run.ids[pos+1])}>{isLast ? navTitle : '下一题'}<ArrowRight size={15} /></button>
        </div>
      </> : <>
        <div className="quiz-row quiz-result">
          <h2>{history ? '历史错题' : solving ? (screen === 'confirm' ? '确认交卷' : '核对答题卡') : score === total ? '全部答对了' : '答题结果'}</h2>
          {!history && <div className="quiz-score">{solving ? answered : score} / {total}</div>}
        </div>
        <p className="quiz-instruction">{history ? '点选题号，回看上次误选的答案和解析。' :
          !solving ? '每题 1 分。点选题号查看解析，红色为错题。' :
          missing.length ? '还有 ' + missing.length + ' 题未答。点选题号可继续作答。' :
          '每题 1 分。交卷后显示成绩和中文解析，不影响背诵进度。'}</p>
        <div className="quiz-grid">
          {sections.map((s, part) => {
            const ids = run.ids.filter(id => questions[id-1].part === part);
            if (!ids.length) return null;
            const count = ids.filter(id => history ? !pending.includes(id) : solving ? !missing.includes(id) : !wrong.includes(id)).length;
            return <div key={part}>
              <div className="quiz-row"><strong>{label(part)}　{s.zh}</strong><span>{history ? '已订正' : solving ? '已答' : '答对'} {count} / {ids.length}</span></div>
              <div className="quiz-numbers">{ids.map(id => {
                const ready = history ? !pending.includes(id) : solving ? !missing.includes(id) : !wrong.includes(id);
                const marked = run.flags.includes(id);
                return <button key={id} onClick={() => go(id)} className={(ready ? 'answered' : solving ? '' : 'missed') + (marked ? ' marked' : '')}
                  aria-label={'第 ' + id + ' 题，' + (solving ? ready ? '已答' : '未答' : history ? ready ? '已订正' : '待巩固' : ready ? '正确' : '错误') + (marked ? '，已标记' : '')}>{id}</button>;
              })}</div>
            </div>;
          })}
        </div>
        <div className="quiz-actions">
          {!!run.flags.length && <button className="text-link" onClick={() => go(run.flags[0])}><Flag size={14} />已标记 {run.flags.length} 题</button>}
          {solving ? missing.length ?
            <button className="btn primary" onClick={() => go(missing[0])}>去做第 {missing[0]} 题</button> :
            screen === 'confirm' ? <button className="btn primary" onClick={submit}>确认交卷</button> :
            <button className="btn primary" onClick={() => page('confirm')}>提交答案</button>
            : <>
              <button className="btn secondary" onClick={() => go(history ? run.ids[0] : wrong[0] || run.ids[0])}>{wrong.length && !history ? '查看错题' : '查看解析'}</button>
              {retryButton}{historyButton}
              {!history && !progress.run && <button className="btn secondary" onClick={() => restart(questions.map(q => q.id))}>重做全卷</button>}
            </>}
        </div>
      </>}
    </div>
  </StudyDialog>;
}
