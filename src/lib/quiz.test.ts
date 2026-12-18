import { describe, expect, it } from 'vitest';
import { grade, indexQuizzes, linkedLesson, mistakesRun, newRun, questionsIn, quizDeletionNotice } from './quiz';
import { createEntry } from './domain';

const item = { stem: 'Choose one.', opts: ['a', 'b', 'c', 'd'], why: '说明', correct: 1 };
const section = { name: 'Meaning', zh: '词义', instruction: 'Select one.', items: [item, item] };
const figure = { title: 'Plot', image: 'data:image/svg+xml;base64,YQ==', alt: 'Plot', caption: 'Trend', count: 1 };
const questions = questionsIn({ minutes: 3, sections: [section, { ...section, figure }] });
const all = newRun(questions.map(q => q.id));

describe('shared quizzes', () => {
  const tag = '共用试卷·water';
  const owner = createEntry({ term: 'water', tags: ['nature', tag] });
  const alias = createEntry({ term: 'watery', tags: [tag] });
  const other = createEntry({ term: 'water', tags: ['nature'] });
  const quiz = { entry_id: owner.id, paper: { minutes: 2, sections: [section] }, revision: 3, progress: { pending: [1] } };

  it('uses one source of progress across explicit shortcuts only', () => {
    const links = indexQuizzes([alias, other, owner], [quiz]);
    expect(links.size).toBe(2);
    expect(links.get(alias.id)?.quiz).toBe(quiz);
    expect(links.get(owner.id)).toBe(links.get(alias.id));
    expect(quizDeletionNotice(alias.id, links.get(alias.id))).toContain('保留');
    expect(quizDeletionNotice(owner.id, links.get(owner.id))).toContain('整组');
    expect(indexQuizzes([alias, other], [quiz]).size).toBe(0);
    expect(indexQuizzes([owner, alias], undefined).size).toBe(0);
  });
  it('never combines independent papers or guesses between groups', () => {
    const second = { ...quiz, entry_id: other.id };
    const both = { ...other, tags: [tag] };
    const links = indexQuizzes([owner, alias, both], [quiz, second]);
    expect(links.get(owner.id)).toEqual({ quiz });
    expect(links.get(other.id)).toEqual({ quiz: second });
    expect(links.has(alias.id)).toBe(false);
    const ambiguous = { ...alias, tags: [tag, '共用试卷·river'] };
    expect(indexQuizzes([owner, ambiguous], [quiz]).has(alias.id)).toBe(false);
  });
  it('shares only explicitly marked lessons and keeps the owners copy unique', () => {
    const source = { ...owner, notes: '# Text' };
    expect(linkedLesson(alias, indexQuizzes([source, alias], [quiz]).get(alias.id))).toBeUndefined();
    const links = indexQuizzes([{ ...source, tags: [tag, '共用讲义'] }, alias], [quiz]);
    expect(linkedLesson(alias, links.get(alias.id))).toBe(source.notes);
    expect(linkedLesson(owner, links.get(owner.id))).toBeUndefined();
    expect(quizDeletionNotice(owner.id, links.get(owner.id))).toContain('讲义');
  });
});

describe('entry quiz', () => {
  it('uses stable one-based numbers and only shows the figure for its own items', () => {
    expect(questions.map(q => q.id)).toEqual([1,2,3,4]);
    expect(questions.filter(q => q.figure).map(q => q.id)).toEqual([3]);
    expect(() => grade(questions, {}, all)).toThrow('请先完成');
  });
  it('keeps prior errors and full answers through multiple attempts', () => {
    const first = { ...all, answers: [0,1,2,1], flags: [3] };
    const result = grade(questions, { run: first }, first);
    expect(result).toEqual({ result: first, mistakes: [0,null,2,null], pending: [1,3] });
    const retry = { ...newRun(result.pending!), answers: [1,3] };
    const next = grade(questions, result, retry);
    expect(next).toEqual({ result: first, mistakes: [0,null,3,null], pending: [3] });
    expect(mistakesRun(next)).toEqual({ ids: [1,3], answers: [0,3], flags: [], at: 1 });
    const perfect = { ...all, answers: [1,1,1,1] };
    expect(grade(questions, next, perfect)).toEqual({ result: perfect, mistakes: [0,null,3,null], pending: [] });
    expect(result.mistakes).toEqual([0,null,2,null]);
  });
});
