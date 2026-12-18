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
const riverNote = '记住河水旁的那片土地。';

async function openQuizDemo(page: Page, route: string) {
  const data = emptySnapshot();
  data.entries = ['The land beside a river.', 'A place that holds money.'].map((definition_en, index) =>
    createEntry({ term: 'bank', ipa_us: '/bæŋk/', definition_en, revision: 1, notes: index ? '' : riverNote,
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

test('a lesson without a quiz opens from a link and switches embedded examples', async ({ page }) => {
  const data = await openQuizDemo(page, 'library');
  const src = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>').toString('base64');
  data.entries[1].term = 'riverside';
  data.entries[1].notes = [
    '# Riverside', '# River', '```sentence-options',
    `河流 | river | Look at the river. | 看河流。 | ![河流](${src})`,
    `河岸 | bank | Look at the bank. | 看河岸。 | ![河岸](${src})`,
    '```', '# Notes', '![远程图片](https://example.org/image.jpg)',
  ].join('\n');
  await page.evaluate(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key, data });
  await page.goto('/#/library?entry=riverside');
  await page.reload();
  await expect(page.locator('.lesson img')).toHaveAttribute('alt', '河流');
  await page.getByRole('button', { name: '河岸', exact: true }).click();
  await expect(page.locator('.lesson img')).toHaveAttribute('alt', '河岸');
  await expect(page.locator('.sentence-options')).toContainText('Look at the bank.');
  await expect(page.locator('.quiz-intro')).toHaveCount(0);
  await page.getByRole('button', { name: '关闭弹窗' }).click();
  await expect(page).toHaveURL(/#\/library$/);
});

test('one quiz resumes across entries and survives deleting a shortcut', async ({ page }) => {
  const data = await openQuizDemo(page, 'library');
  const [owner, shortcut] = data.entries;
  shortcut.term = 'riverbank';
  for (const entry of data.entries) entry.tags = ['共用试卷·river'];
  await page.evaluate(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key, data });
  await page.goto('/#/library?quiz=riverbank');
  await page.reload();
  await expect(page.locator('.quiz-intro')).toContainText('river · 共用试卷');
  await page.getByRole('button', { name: '开始答题' }).click();
  await page.keyboard.press('b');
  await page.keyboard.press('ArrowRight');
  await page.getByRole('button', { name: '返回词条' }).click();
  await expect.poll(async () => (await state(page)).quizzes?.[0].progress.run?.at).toBe(2);
  await page.getByRole('button', { name: '关闭弹窗' }).click();
  await page.getByRole('button', { name: /有试卷/ }).click();
  await expect(page.locator('.entry-main')).toHaveCount(2);
  await page.getByRole('button', { name: '永久删除 riverbank', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('答题记录将保留');
  await page.getByRole('dialog').getByRole('button', { name: '永久删除', exact: true }).click();
  await expect(page.locator('.entry-main')).toHaveCount(1);
  await page.locator('.entry-main').click();
  await page.getByRole('button', { name: '继续答题' }).click();
  await expect(page.locator('.quiz-stem')).toContainText(stems[1]);
  const saved = await state(page);
  expect(saved.quizzes).toHaveLength(1);
  expect(saved.quizzes?.[0].entry_id).toBe(owner.id);
  expect(saved.quizzes?.[0].progress.run?.answers).toEqual([1, null, null]);
});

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

test('new cards and manual browsing link to the same notes and quiz without leaking answers or shortcuts', async ({ page }) => {
  const initial = await openQuizDemo(page, 'today');
  await page.getByRole('button', { name: '开始学习新词', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'bank', exact: true })).toBeVisible();
  const resources = page.locator('.flashcard-question .study-resources');
  const notes = resources.getByRole('button', { name: '查看笔记' });
  const launch = resources.getByRole('button', { name: /^互动试卷/ });
  await expect(notes).toBeVisible();
  await expect(launch).toBeVisible();
  await expect(page.getByText(riverNote)).not.toBeVisible();
  await expect(page.locator('.flashcard-answer')).toHaveCount(0);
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
  // The next card has the same spelling but no resources.
  await expect(page.getByRole('button', { name: /显示答案/ })).toBeVisible();
  await expect(resources).toHaveCount(0);
  await page.getByRole('button', { name: /显示答案/ }).click();
  await expect(page.locator('.flashcard-answer')).toContainText('holds money');
  await page.getByRole('button', { name: /4 很轻松/ }).click();
  await expect.poll(async () => (await state(page)).reviews.length).toBe(2);
  await page.getByRole('button', { name: '自主翻阅', exact: true }).click();
  const jump = page.getByRole('combobox', { name: '跳转词条' });
  await jump.selectOption(initial.entries[0].id);
  await resources.getByRole('button', { name: /^继续答题/ }).click();
  await expect(quiz.locator('.quiz-stem')).toContainText(stems[1]);
  await page.keyboard.press('ArrowLeft');
  await expect(quiz.locator('.quiz-stem')).toContainText('the bank of the river');
  await page.keyboard.press('Escape');
  await expect(jump).toHaveValue(initial.entries[0].id);
  await expect(page.locator('#manual-review-answer')).toHaveCount(0);
  await page.getByRole('button', { name: /显示答案/ }).click();
  await notes.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(riverNote);
  await page.keyboard.press('ArrowLeft');
  await dialog.getByRole('button', { name: '关闭笔记' }).click();
  await expect(jump).toHaveValue(initial.entries[0].id);
  await expect(page.locator('#manual-review-answer')).toBeVisible();
  expect((await state(page)).reviews).toHaveLength(2);
});

test('due review opens notes and quiz in place, preserving recall, draft and scheduling', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await openQuizDemo(page, 'study-new');
  await page.getByRole('button', { name: /显示答案/ }).click();
  await page.getByRole('button', { name: /4 很轻松/ }).click();
  await expect.poll(async () => (await state(page)).reviews.length).toBe(1);
  const before = await state(page);
  await page.clock.setFixedTime(new Date(Date.parse(before.reviews[0].after.state.due) + 1000));
  await page.goto('/#/study-review');
  await expect(page.getByText('再次相遇', { exact: true })).toBeVisible();
  const resources = page.locator('.flashcard-question .study-resources');
  const notes = resources.getByRole('button', { name: '查看笔记' });
  await page.getByRole('button', { name: /打开输入框/ }).click();
  const draft = page.locator('.answer-input textarea');
  await draft.fill('河岸');
  await notes.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(riverNote);
  await dialog.press('Space');
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await resources.getByRole('button', { name: /^互动试卷/ }).click();
  await expect(page.locator('.quiz-stem')).toContainText('the bank of the river');
  await page.keyboard.press('Escape');
  await expect(draft).toHaveValue('河岸');
  await expect(page.locator('.flashcard-answer')).toHaveCount(0);
  await page.getByRole('button', { name: /显示答案/ }).click();
  await notes.click();
  await dialog.press('4');
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('.rating-grid')).toBeVisible();
  await expect(page.locator('.flashcard-answer')).toContainText('beside a river');
  await expect(page).toHaveURL(/#\/study-review$/);
  expect(await state(page)).toEqual(before);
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
