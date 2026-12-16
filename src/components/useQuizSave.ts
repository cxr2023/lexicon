import { useEffect, useRef, useState } from 'react';
import type { EntryQuiz, QuizProgress, Repository } from '../types';

// One optimistic writer per open paper. A lost response must be retried with the
// identical request, even if the user has answered more questions in the meantime.
export function useQuizSave(quiz: EntryQuiz, repository: Repository) {
  const [progress, setProgress] = useState(quiz.progress);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<'offline' | 'conflict' | null>(null);
  const queue = useRef({ saved: quiz, latest: quiz.progress, busy: false, retry: null as QuizProgress | null });

  async function flush() {
    const q = queue.current;
    if (q.busy) return;
    q.busy = true;
    setSaving(true);
    setError(null);
    try {
      while (q.retry || q.latest !== q.saved.progress) {
        const next = q.retry ?? q.latest;
        q.retry = next;
        const revision = await repository.saveQuizProgress(q.saved.entry_id, q.saved.revision, next);
        q.saved = { ...q.saved, revision, progress: next };
        q.retry = null;
      }
    } catch (err) {
      setError((err as {code?:string})?.code === 'PT409' ? 'conflict' : 'offline');
    } finally {
      q.busy = false;
      setSaving(false);
    }
  }

  function save(next: QuizProgress) {
    setProgress(next);
    queue.current.latest = next;
    if (!error) void flush();
  }

  useEffect(() => {
    if (!saving && !error) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = true; }
    function reconnect() { if (error === 'offline') void flush(); }
    window.addEventListener('beforeunload', warn);
    window.addEventListener('online', reconnect);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('online', reconnect);
    };
  }, [saving, error]);

  return { progress, save, saving, error, retry: flush, savedQuiz: () => queue.current.saved };
}
