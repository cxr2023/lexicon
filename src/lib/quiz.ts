import type { Entry, EntryQuiz, QuizPaper, QuizProgress, QuizRun, Snapshot } from '../types';

export type QuizLink = { quiz: EntryQuiz; group?: string; lesson?: string };

// Only explicit opt-in tags can link entries. Keep a single writer ID and revision
// for every shortcut, including after restoring a backup or renaming a word.
export function indexQuizzes(entries: Entry[], quizzes: Snapshot['quizzes']) {
  const links = new Map<string, QuizLink>();
  if (!quizzes?.length) return links;
  const direct = new Map(quizzes.map(q => [q.entry_id, q]));
  const groups = new Map<string, string[]>();
  const prefix = '共用试卷·';
  for (const entry of entries) {
    const quiz = direct.get(entry.id);
    if (quiz) links.set(entry.id, { quiz });
    const tags = entry.tags.filter(tag => tag.startsWith(prefix));
    if (tags.length !== 1) continue;
    const name = tags[0].slice(prefix.length).trim();
    if (!name) continue;
    const ids = groups.get(name) ?? [];
    ids.push(entry.id);
    groups.set(name, ids);
  }
  for (const [group, ids] of groups) {
    if (ids.length < 2) continue;
    const owners = ids.filter(id => direct.has(id));
    if (owners.length !== 1) continue; // Never guess between independent papers.
    const owner = entries.find(entry => entry.id === owners[0]);
    const lesson = owner?.tags.includes('共用讲义') ? owner.notes.trim() : '';
    const link = { quiz: direct.get(owners[0])!, group, ...(lesson && { lesson }) };
    for (const id of ids) links.set(id, link);
  }
  return links;
}

export function quizDeletionNotice(entryId: string, link?: QuizLink) {
  if (!link) return '';
  if (!link.group) return '关联的试卷和错题也将删除。';
  return link.quiz.entry_id === entryId
    ? `「${link.group}」共用试卷保存在此词条下，删除后整组将失去${link.lesson ? '讲义、' : ''}这套试卷和所有答题记录。`
    : `「${link.group}」共用${link.lesson ? '讲义、' : ''}试卷和答题记录将保留。`;
}

export function linkedLesson(entry: Entry, link?: QuizLink) {
  return link?.quiz.entry_id === entry.id ? undefined : link?.lesson;
}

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
