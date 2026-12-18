import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NotebookText, X } from 'lucide-react';
import type { Entry, WorkspaceProps } from '../types';
import NoteContent from './NoteContent';
import QuizPanel from './QuizPanel';
import { indexQuizzes, linkedLesson } from '../lib/quiz';
import StudyDialog from './StudyDialog';

type Props = Pick<WorkspaceProps, 'snapshot' | 'repository' | 'refresh'> & { entry: Entry };

export default function StudyResources({ entry, snapshot, repository, refresh }: Props) {
  const links = useMemo(() => indexQuizzes(snapshot.entries, snapshot.quizzes), [snapshot.entries, snapshot.quizzes]);
  const link = links.get(entry.id);
  const lesson = linkedLesson(entry, link);
  const hasNotes = Boolean(entry.notes.trim() || lesson);
  if (!hasNotes && !link) return null;
  return <div key={entry.id} className="study-resources" role="group" aria-label="词条资料">
    {hasNotes && <StudyNotes entry={entry} lesson={lesson} />}
    <QuizPanel compact link={link} term={entry.term} repository={repository} refresh={refresh} />
  </div>;
}

function StudyNotes({ entry, lesson }: { entry: Entry; lesson?: string }) {
  const [open, setOpen] = useState(false);
  const reading = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open) reading.current?.focus({ preventScroll: true });
  }, [open]);
  const close = () => setOpen(false);
  return <>
    <button className="study-resource" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <NotebookText size={16} aria-hidden="true" />查看笔记
    </button>
    {open && <StudyDialog className="notes-dialog" label={entry.term + ' 个人笔记'} onExit={close}>
      <header className="study-dialog-head">
        <button className="icon-button" aria-label="关闭笔记" title="关闭笔记" onClick={close}><X size={20} /></button>
        <strong lang="en">{entry.term}</strong>
        <span>{lesson ? '笔记与讲义' : '个人笔记'}</span>
      </header>
      <div ref={reading} className="notes-scroll" tabIndex={0}>
        {entry.notes && <NoteContent notes={entry.notes} />}
        {lesson && <NoteContent notes={lesson} />}
      </div>
    </StudyDialog>}
  </>;
}
