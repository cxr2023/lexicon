import { expect, test, type Page } from '@playwright/test';
import { createEntry, emptySnapshot, initialState } from '../src/lib/domain';
import type { Snapshot } from '../src/types';

const key = 'lexicon-garden-demo-v1';
const stems = [
  'What does **bank** mean in “the bank of the river”?',
  'Which phrase has the same meaning as “on the riverbank”?',
  'Which expression names a place beside a river?',
];
const explanations = ['这里指河岸。', 'by the river 表示在河边。', 'riverbank 是河岸。'];

async function openQuizDemo(page: Page, route: string) {
  const data = emptySnapshot();
  data.entries = ['The land beside a river.', 'A place that holds money.'].map((definition_en, index) =>
    createEntry({ term: 'bank', ipa_us: '/bæŋk/', definition_en, revision: 1,
      created_at: new Date(Date.UTC(2026, 0, 1 + index)).toISOString() }));
  data.cards = data.entries.map(entry => ({
    id: crypto.randomUUID(), entry_id: entry.id, kind: 'recognition',
    state: initialState(), revision: 1, bury_until: null,
  }));
  data.quizzes = [{
    entry_id: data.entries[0].id, revision: 1, progress: {},
    paper: { minutes: 2, sections: [{
      name: 'Word meanings', zh: '词义', instruction: 'Choose one answer.',
      items: stems.map((stem, i) => ({
        stem, correct: 0, why: explanations[i],
        opts: [['land', 'water', 'a boat', 'a shop'], ['by the river', 'in a shop', 'at sea', 'in the sky'],
          ['a riverbank', 'a bank card', 'a bank loan', 'a bank account']][i],
      })),
    }] },
  }];
  // Seed only the first visit. A reload must exercise actual persisted progress.
  await page.addInitScript(({ key, data }) => {
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, JSON.stringify(data));
      localStorage.setItem('lexicon.demo.initialized', 'yes');
      localStorage.setItem('lexicon.demo.active', 'yes');
    }
  }, { key, data });
  await page.goto('/#/' + route);
  return data;
}

async function state(page: Page): Promise<Snapshot> {
  return page.evaluate(k => JSON.parse(localStorage.getItem(k)!), key);
}

test('quiz follows the entry ID, resumes after reload and keeps corrected mistakes for review', async ({ page }) => {
  const initial = await openQuizDemo(page, 'library');
  const detail = page.locator('.entry-detail');
  const quiz = page.locator('.quiz-dialog');
  const stem = quiz.locator('.quiz-stem');
  const openRiver = () => page.locator('.entry-main').filter({ hasText: 'beside a river' }).click();
  const closeQuiz = () => quiz.getByRole('button', { name: '返回词条' }).click();
  const grade = async () => {
    await quiz.getByRole('button', { name: /核对与交卷/ }).last().click();
    await quiz.getByRole('button', { name: '提交答案', exact: true }).click();
    await quiz.getByRole('button', { name: '确认交卷', exact: true }).click();
  };
  await page.locator('.entry-main').filter({ hasText: 'holds money' }).click();
  await expect(detail).toContainText('holds money');
  await expect(detail.getByRole('button', { name: '开始答题' })).toHaveCount(0);
  await page.getByRole('button', { name: '关闭弹窗' }).click();
  await openRiver();
  await detail.getByRole('button', { name: '开始答题', exact: true }).click();
  await expect(stem).toContainText('the bank of the river');
  await expect(quiz.locator('.quiz-option')).toHaveCount(4);
  await page.keyboard.press('a');
  await page.keyboard.press('ArrowRight');
  await expect(stem).toContainText(stems[1]);
  await quiz.locator('.quiz-option').nth(1).click();
  await expect(quiz).not.toContainText(explanations[1]);
  await closeQuiz();
  await expect.poll(async () => (await state(page)).quizzes?.[0].progress.run?.answers).toEqual([0, 1, null]);
  await page.reload();
  await expect(detail).toContainText('beside a river');
  await detail.getByRole('button', { name: '继续答题' }).click();
  await expect(stem).toContainText(stems[1]);
  await quiz.getByRole('button', { name: /下一题/ }).click();
  await expect(stem).toContainText(stems[2]);
  await page.keyboard.press('a');
  await grade();
  await expect(quiz.locator('.quiz-score')).toHaveText(/2\s*\/\s*3/);
  await expect.poll(async () => (await state(page)).quizzes?.[0].progress.pending).toEqual([2]);

  await page.setViewportSize({ width: 360, height: 780 });
  await quiz.getByRole('button', { name: /重做错题/ }).click();
  await expect(stem).toContainText(stems[1]);
  await expect(quiz).not.toContainText(explanations[1]);
  expect(await quiz.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await quiz.locator('.quiz-option').first().click();
  await grade();
  await expect(quiz.locator('.quiz-score')).toHaveText(/1\s*\/\s*1/);
  await closeQuiz();
  await expect.poll(async () => (await state(page)).quizzes?.[0].progress.pending ?? []).toEqual([]);
  await detail.getByRole('button', { name: /历史错题/ }).click();
  await expect(quiz).toContainText(explanations[1]);
  const after = await state(page);
  expect(after.quizzes?.[0].progress.result?.answers).toEqual([0, 1, 0]);
  expect(after.quizzes?.[0].progress.mistakes).toEqual([null, 1, null]);
  expect(after.entries).toEqual(initial.entries);
  expect(after.cards).toEqual(initial.cards);
  expect(after.batches).toEqual(initial.batches);
  expect(after.reviews).toEqual(initial.reviews);
});

test('quiz is hidden until reveal and shortcuts do not rate the underlying card', async ({ page }) => {
  await openQuizDemo(page, 'today');
  await page.getByRole('button', { name: '开始学习新词', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'bank', exact: true })).toBeVisible();
  const launch = page.getByRole('button', { name: '开始答题', exact: true });
  await expect(launch).toHaveCount(0);
  await page.getByRole('button', { name: /显示答案/ }).click();
  const before = await state(page);
  await launch.click();
  const quiz = page.locator('.quiz-dialog');
  await expect(quiz).toBeVisible();
  await quiz.evaluate(el => (el as HTMLDialogElement).focus());
  await page.keyboard.press('4');
  await page.keyboard.press('a');
  await page.keyboard.press('ArrowRight');
  await expect(quiz.locator('.quiz-stem')).toContainText(stems[1]);
  await page.keyboard.press('Escape');
  await expect(quiz).not.toBeVisible();
  await expect(page.locator('.rating-grid')).toBeVisible();
  const after = await state(page);
  expect(after.reviews).toEqual(before.reviews);
  expect(after.cards).toEqual(before.cards);
  expect(after.batches).toEqual(before.batches);
  await page.getByRole('button', { name: /4 很轻松/ }).click();
  await expect.poll(async () => (await state(page)).reviews.length).toBe(1);
  await page.getByRole('button', { name: '自主翻阅', exact: true }).click();
  await expect(page.locator('.quiz-panel')).toHaveCount(0);
  await page.getByRole('button', { name: /显示答案/ }).click();
  await page.getByRole('button', { name: '继续答题' }).click();
  await expect(quiz.locator('.quiz-stem')).toContainText(stems[1]);
  await page.keyboard.press('ArrowLeft');
  await expect(quiz.locator('.quiz-stem')).toContainText('the bank of the river');
  await page.keyboard.press('Escape');
  await expect(page.locator('#manual-review-answer')).toBeVisible();
  expect((await state(page)).reviews).toHaveLength(1);
});

test('a lost quiz save response can be retried without dropping later answers', async ({ page }) => {
  await openQuizDemo(page, 'library?quiz=bank');
  await page.getByRole('button', { name: '开始答题', exact: true }).click();
  await page.evaluate(k => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      set.call(this, name, value);
      if (name === k && JSON.parse(value).quizzes[0].revision === 2) {
        Storage.prototype.setItem = set;
        throw new Error('模拟进度已保存但响应丢失');
      }
    };
  }, key);
  await page.keyboard.press('b');
  await expect(page.getByRole('alert')).toContainText('暂未同步');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('c');
  await page.getByRole('button', { name: '重新保存' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect.poll(async () => (await state(page)).quizzes?.[0].revision).toBe(3);
  expect((await state(page)).quizzes?.[0].progress.run?.answers).toEqual([1, 2, null]);
});
