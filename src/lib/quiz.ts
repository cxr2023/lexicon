import type { QuizPaper, QuizProgress, QuizRun } from '../types';

export function questionsIn(paper: QuizPaper) {
  let id = 0;
  return paper.sections.flatMap((section, part) => section.items.map((item, i) => ({
    ...item, id: ++id, part, figure: section.figure && i < section.figure.count ? section.figure : undefined,
  })));
}
export type Questions = ReturnType<typeof questionsIn>;

export function newRun(ids: number[]): QuizRun {
  return { ids, answers: ids.map(() => null), at: ids[0], flags: [] };
}

export function mistakesRun(progress: QuizProgress): QuizRun | undefined {
  const ids = progress.mistakes?.flatMap((answer, i) => answer === null ? [] : [i + 1]);
  if (!ids?.length) return;
  return { ...newRun(ids), answers: ids.map(id => progress.mistakes![id - 1]) };
}

export function wrongIds(questions: Questions, run: QuizRun) {
  return run.ids.filter((id, i) => run.answers[i] !== questions[id - 1].correct);
}

// Keep the latest full paper separate from the last incorrect choice on each question.
// Getting a question right removes it from pending, but never erases its explanation.
export function grade(questions: Questions, progress: QuizProgress, run: QuizRun): QuizProgress {
  if (run.answers.includes(null)) throw new Error('请先完成所有题目。');
  const { run: _draft, ...previous } = progress;
  const mistakes = previous.mistakes?.slice() ?? questions.map(() => null);
  const pending = new Set(previous.pending);
  run.ids.forEach((id, i) => {
    if (run.answers[i] === questions[id - 1].correct) pending.delete(id);
    else {
      mistakes[id - 1] = run.answers[i];
      pending.add(id);
    }
  });
  if (run.ids.length === questions.length) previous.result = run;
  return { ...previous, mistakes, pending: Array.from(pending).sort((a,b) => a-b) };
}
