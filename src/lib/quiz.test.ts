import { describe, expect, it } from 'vitest';
import { grade, mistakesRun, newRun, questionsIn } from './quiz';

const item = { stem: 'Choose one.', opts: ['a', 'b', 'c', 'd'], why: '说明', correct: 1 };
const section = { name: 'Meaning', zh: '词义', instruction: 'Select one.', items: [item, item] };
const figure = { title: 'Plot', image: 'data:image/svg+xml;base64,YQ==', alt: 'Plot', caption: 'Trend', count: 1 };
const questions = questionsIn({ minutes: 3, sections: [section, { ...section, figure }] });
const all = newRun(questions.map(q => q.id));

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
