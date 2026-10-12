import { test as base, expect, type Page } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Backup, Snapshot } from '../src/types';

// This is the documented demo key in repository.ts. Tests only read it to assert
// persistence; all changes happen through real UI in fresh isolated contexts.
const DEMO_STORAGE_KEY = 'lexicon-garden-demo-v1';
const test = base.extend<{ browserErrors: string[] }>({
  browserErrors: [async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
    page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
    await use(errors);
    expect(errors, 'The app must not log browser errors during a normal workflow').toEqual([]);
  }, { auto: true }],
});

async function state(page: Page): Promise<Snapshot> {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), DEMO_STORAGE_KEY);
}

async function openDemo(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: '体验示例词库', exact: true })).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), DEMO_STORAGE_KEY)).toBeNull();
  await page.getByRole('button', { name: '体验示例词库', exact: true }).click();
  await expect(page.getByRole('button', { name: '开始学习新词', exact: true })).toBeVisible();
  await expect.poll(async () => (await state(page)).entries.length).toBe(12);
}

async function navigate(page: Page, name: string) {
  const link = page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name, exact: true });
  await link.click();
  await expect(link).toHaveAttribute('aria-current', 'page');
  const heading: Record<string, string | RegExp> = {
    今日学习: /让每次遇见/, 我的词库: /让每一个词/, 导入与补全: /把偶然遇见/, 设置: '按你的节奏来',
  };
  if (heading[name]) await expect(page.getByRole('heading', { name: heading[name], level: 1 })).toBeVisible();
}

async function rateEasy(page: Page, expectedCount: number, captureAnswer = false) {
  await page.getByRole('button', { name: /显示答案/ }).click();
  await expect(page.getByText('MEANING IN ENGLISH', { exact: true })).toBeVisible();
  if (captureAnswer) await screenshot(page, 'study-answer-desktop.png');
  await page.getByRole('button', { name: /4 很轻松/ }).click();
  await expect.poll(async () => (await state(page)).reviews.filter(review => !review.undone).length).toBe(expectedCount);
  await expect(page.getByText('正在确认保存…', { exact: true })).toHaveCount(0);
}

async function screenshot(page: Page, name: string) {
  await mkdir('test-results', { recursive: true });
  if (await page.locator('.page-enter').count()) await expect(page.locator('.page-enter').first()).toHaveCSS('opacity', '1');
  await page.screenshot({ path: path.resolve('test-results', name), fullPage: true, animations: 'disabled' });
}

async function deleteFromLibrary(page: Page, term: string) {
  await navigate(page, '我的词库');
  await page.getByRole('button', { name: `永久删除 ${term}`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '永久删除词条' });
  await expect(dialog.getByText(term, { exact: true })).toBeVisible();
  await expect(dialog).toContainText('无法撤销');
  await dialog.getByRole('button', { name: '永久删除', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: `永久删除 ${term}`, exact: true })).toHaveCount(0);
}

test('explicit demo, recall before reveal, resumable ten-card batch and remaining two', async ({ page }) => {
  await openDemo(page);
  await screenshot(page, 'home-desktop.png');
  await page.getByRole('button', { name: '开始学习新词', exact: true }).click();
  await expect(page.getByText('本批初学 0 / 10', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'serendipity', exact: true })).toBeVisible();
  await expect(page.getByRole('article').getByText('/ˌserənˈdɪpəti/', { exact: false })).toBeVisible();
  await expect(page.getByText('MEANING IN ENGLISH', { exact: true })).toHaveCount(0);
  await expect(page.getByText('The chance discovery of something pleasant or valuable when you are not looking for it.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await screenshot(page, 'study-desktop.png');
  await rateEasy(page, 1, true);
  await expect(page.getByText('本批初学 1 / 10', { exact: true })).toBeVisible();
  const batchId = (await state(page)).batches[0].id;
  await page.reload();
  await expect(page.getByText('本批初学 1 / 10', { exact: true })).toBeVisible();
  expect((await state(page)).batches[0].id).toBe(batchId);
  await expect(page.getByRole('heading', { name: 'take your time', exact: true })).toBeVisible();
  for (let count = 2; count <= 10; count += 1) await rateEasy(page, count);
  await expect(page.getByRole('heading', { name: '这一小步，完成了。', exact: true })).toBeVisible();
  await expect(page.getByText('本批 10 个词条已完成初学，后续复习会按时安排。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '继续学习剩余 2 个', exact: true }).click();
  await expect(page.getByText('本批初学 0 / 2', { exact: true })).toBeVisible();
  await rateEasy(page, 11); await rateEasy(page, 12);
  await expect(page.getByText('本批 2 个词条已完成初学，后续复习会按时安排。', { exact: true })).toBeVisible();
  const saved = await state(page);
  expect(saved.batches).toHaveLength(2);
  expect(saved.batches.every(batch => batch.completed_at && batch.completed_ids.length === batch.entry_ids.length)).toBe(true);
  expect(saved.cards.every(card => card.state.reps === 1)).toBe(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: '新词已全部学完', exact: true })).toBeVisible();
  expect((await state(page)).reviews).toHaveLength(12);
});

test('draft and Markdown enrichment keep stable IDs, existing meanings and review progress', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('button', { name: '开始学习新词', exact: true }).click();
  await rateEasy(page, 1);
  const before = await state(page);
  const studied = before.entries.find(entry => entry.term === 'serendipity')!;
  const studiedCard = before.cards.find(card => card.entry_id === studied.id)!;
  await navigate(page, '导入与补全');
  await page.getByRole('textbox', { name: /支持标准 Markdown/ }).fill('mellifluous\nmellifluous');
  await page.getByRole('button', { name: '生成预览', exact: true }).click();
  await expect(page.getByText('还有 1 条同名词条需要选择处理方式。', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: '发现同名词条，选择处理方式', exact: true }).selectOption('merge');
  await page.getByRole('button', { name: '确认导入 1 个词条', exact: true }).click();
  await expect(page.getByRole('heading', { name: '确认后，再收入词库' })).toHaveCount(0);
  const draft = (await state(page)).entries.find(entry => entry.term === 'mellifluous')!;
  expect((await state(page)).cards.some(card => card.entry_id === draft.id)).toBe(false);
  await page.getByRole('button', { name: '生成并复制补全提示词', exact: true }).click();
  const prompt = page.getByRole('dialog', { name: '复制到 ChatGPT' });
  await expect(prompt.getByRole('textbox', { name: '完整补全提示词' })).toContainText(draft.id);
  await prompt.getByRole('button', { name: '关闭弹窗' }).click();

  const markdown = `## mellifluous\n- ID: ${draft.id}\n- 美式音标: /məˈlɪfluəs/\n- 英文释义: Pleasant and smooth to listen to.\n- 中文释义: 悦耳的\n\n## serendipity\n- ID: ${studied.id}\n- 英文释义: This must not replace the existing meaning by default.\n- 用法: Often used for a fortunate discovery.\n`;
  await page.getByLabel('选择 Markdown 或文本文件').setInputFiles({ name: 'enrichment.md', mimeType: 'text/markdown', buffer: Buffer.from(markdown) });
  await expect(page.getByText('识别到 2 条 · 预计新增 0 条 · 更新 2 条', { exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /允许导入的非空内容替换已有字段/ }).first()).not.toBeChecked();
  await page.getByRole('button', { name: '确认导入 2 个词条', exact: true }).click();
  await expect(page.getByRole('heading', { name: '确认后，再收入词库' })).toHaveCount(0);
  const after = await state(page);
  expect(after.entries).toHaveLength(13);
  expect(after.entries.find(entry => entry.id === draft.id)?.definition_en).toBe('Pleasant and smooth to listen to.');
  expect(after.entries.find(entry => entry.id === studied.id)?.definition_en).toBe(studied.definition_en);
  expect(after.entries.find(entry => entry.id === studied.id)?.usage).toBe('Often used for a fortunate discovery.');
  expect(after.cards.find(card => card.id === studiedCard.id)).toEqual(studiedCard);
  expect(after.reviews).toEqual(before.reviews);
  expect(after.cards.filter(card => card.entry_id === draft.id)).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole('heading', { name: '放入你的英语素材', exact: true })).toBeVisible();
  expect((await state(page)).entries.find(entry => entry.term === 'mellifluous')?.id).toBe(draft.id);

  await page.getByRole('textbox', { name: /支持标准 Markdown/ }).fill('## invalid identifier\n- ID: not-a-uuid');
  await page.getByRole('button', { name: '生成预览', exact: true }).click();
  await expect(page.getByText(/第 1 行：.*ID 不是有效 UUID/)).toBeVisible();
  await expect(page.getByRole('button', { name: '确认导入 0 个词条', exact: true })).toBeDisabled();
  expect((await state(page)).entries).toHaveLength(13);
});

test('permanent deletion removes entries, cards and history from library and study', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('button', { name: '开始学习新词', exact: true }).click();
  await rateEasy(page, 1);
  const firstId = (await state(page)).entries.find(entry => entry.term === 'serendipity')!.id;
  await navigate(page, '我的词库');
  await page.getByRole('button', { name: '永久删除 serendipity', exact: true }).click();
  await page.getByRole('dialog', { name: '永久删除词条' }).getByRole('button', { name: '取消', exact: true }).click();
  expect((await state(page)).entries.some(entry => entry.id === firstId)).toBe(true);
  await deleteFromLibrary(page, 'serendipity');
  let saved = await state(page);
  expect(saved.entries.some(entry => entry.id === firstId)).toBe(false);
  expect(saved.cards.some(card => card.entry_id === firstId)).toBe(false);
  expect(saved.reviews.some(review => review.entry_id === firstId)).toBe(false);
  await navigate(page, '今日学习');
  await page.getByRole('button', { name: '继续本批学习', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'take your time', exact: true })).toBeVisible();
  const secondId = saved.entries.find(entry => entry.term === 'take your time')!.id;
  page.once('dialog', async dialog => {
    expect(dialog.message()).toContain('take your time');
    expect(dialog.message()).toContain('无法撤销');
    await dialog.accept();
  });
  await page.getByRole('button', { name: '永久删除', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'resilient', exact: true })).toBeVisible();
  saved = await state(page);
  expect(saved.entries).toHaveLength(10);
  expect(saved.cards.some(card => card.entry_id === secondId)).toBe(false);
  expect(saved.batches.flatMap(batch => batch.entry_ids)).not.toContain(secondId);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'resilient', exact: true })).toBeVisible();
  expect((await state(page)).entries.some(entry => [firstId, secondId].includes(entry.id))).toBe(false);
});

test('optional card settings preserve independent state and JSON backup restores through file upload', async ({ page }, testInfo) => {
  await openDemo(page);
  await page.getByRole('button', { name: '开始学习新词', exact: true }).click();
  await rateEasy(page, 1);
  const initial = await state(page);
  const learned = initial.cards.find(card => card.state.reps === 1)!;
  await navigate(page, '设置');
  await page.getByRole('checkbox', { name: /默认折叠中文释义/ }).check();
  await page.getByRole('checkbox', { name: /开启中 → 英表达卡/ }).check();
  await page.getByRole('checkbox', { name: /开启语境填空卡/ }).check();
  await page.getByRole('button', { name: '保存学习偏好', exact: true }).click();
  await expect.poll(async () => (await state(page)).cards.length).toBe(36);
  const enabled = await state(page);
  expect(enabled.cards.find(card => card.id === learned.id)?.state).toEqual(learned.state);
  const siblings = enabled.cards.filter(card => card.entry_id === learned.entry_id && card.kind !== 'recognition');
  expect(siblings).toHaveLength(2);
  expect(siblings.every(card => card.state.reps === 0 && !!card.bury_until)).toBe(true);
  await page.getByRole('checkbox', { name: /开启中 → 英表达卡/ }).uncheck();
  await page.getByRole('button', { name: '保存学习偏好', exact: true }).click();
  await expect.poll(async () => (await state(page)).settings.production_enabled).toBe(false);
  expect((await state(page)).cards.filter(card => siblings.some(sibling => sibling.id === card.id))).toEqual(siblings);
  await page.getByRole('checkbox', { name: /开启中 → 英表达卡/ }).check();
  await page.getByRole('button', { name: '保存学习偏好', exact: true }).click();
  await expect.poll(async () => (await state(page)).settings.production_enabled).toBe(true);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载 JSON 备份', exact: true }).click();
  const download = await downloadPromise;
  const backupPath = testInfo.outputPath('exported-backup.json');
  await download.saveAs(backupPath);
  const backup: Backup = JSON.parse(await readFile(backupPath, 'utf8'));
  expect(backup.data.reviews).toHaveLength(1);
  expect(backup.data.cards).toHaveLength(36);
  await deleteFromLibrary(page, 'serendipity');
  expect((await state(page)).reviews).toHaveLength(0);
  await navigate(page, '设置');
  await page.getByLabel('选择 JSON 备份', { exact: true }).setInputFiles(backupPath);
  const restore = page.getByRole('dialog', { name: '确认恢复备份' });
  await expect(restore).toContainText('11 → 12');
  await expect(restore.getByRole('button', { name: '备份现有数据并恢复', exact: true })).toBeDisabled();
  await restore.getByRole('checkbox', { name: '我已检查内容，同意替换当前数据。', exact: true }).check();
  const safetyDownload = page.waitForEvent('download');
  await restore.getByRole('button', { name: '备份现有数据并恢复', exact: true }).click();
  const safetyPath = testInfo.outputPath('before-restore-backup.json');
  await (await safetyDownload).saveAs(safetyPath);
  await expect(restore).toHaveCount(0);
  const restored = await state(page);
  expect(restored.entries.map(entry => entry.id)).toEqual(backup.data.entries.map(entry => entry.id));
  expect(restored.settings).toEqual(backup.data.settings);
  expect(restored.cards.find(card => card.id === learned.id)?.state).toEqual(learned.state);
  expect(restored.reviews).toEqual(backup.data.reviews);
  expect(JSON.parse(await readFile(safetyPath, 'utf8')).data.entries).toHaveLength(11);
  await page.reload();
  await expect(page.getByRole('heading', { name: '学习偏好', exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /开启中 → 英表达卡/ })).toBeChecked();
  expect((await state(page)).entries).toHaveLength(12);
});

test('390px mobile layouts and entry editing stay within the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  const noOverflow = async () => expect(await page.evaluate(() => ({ width: window.innerWidth, content: document.documentElement.scrollWidth }))).toEqual({ width: 390, content: 390 });
  await noOverflow();
  await screenshot(page, 'home-mobile.png');
  await navigate(page, '我的词库'); await noOverflow();
  await page.getByRole('button', { name: '添加词条', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '收下一个新表达' });
  await expect(editor).toBeVisible();
  await noOverflow();
  await editor.getByRole('textbox', { name: /英语词条/ }).fill('a mobile expression');
  await editor.getByRole('button', { name: '保存词条', exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect((await state(page)).entries.some(entry => entry.term === 'a mobile expression')).toBe(true);
  await navigate(page, '导入与补全'); await noOverflow();
  await navigate(page, '设置'); await noOverflow();
  await navigate(page, '今日学习');
  await page.getByRole('button', { name: '开始学习新词', exact: true }).click();
  await expect(page.getByRole('button', { name: /显示答案/ })).toBeVisible();
  await noOverflow();
  await page.getByRole('button', { name: /显示答案/ }).click();
  await expect(page.getByRole('button', { name: /4 很轻松/ })).toBeVisible();
  await noOverflow();
});

for (const failure of ['before-commit', 'after-commit'] as const) {
  test(`a real pending answer survives ${failure} failure and reload without duplicate scoring`, async ({ page }) => {
    await openDemo(page);
    await page.getByRole('button', { name: '开始学习新词', exact: true }).click();
    await page.getByRole('button', { name: /显示答案/ }).click();
    // Inject a one-shot storage failure, not fabricated data. The app creates and
    // persists its own pending answer through the same click path as a user.
    await page.evaluate(({ key, failureMode }) => {
      const originalSet = Storage.prototype.setItem;
      const originalGet = Storage.prototype.getItem;
      let armed = true;
      let failNextRead = false;
      Storage.prototype.setItem = function(storageKey: string, value: string) {
        if (this === localStorage && storageKey === key && armed && JSON.parse(value).reviews.length === 1) {
          armed = false;
          if (failureMode === 'before-commit') throw new DOMException('模拟一次保存中断', 'QuotaExceededError');
          originalSet.call(this, storageKey, value);
          failNextRead = true;
          return;
        }
        originalSet.call(this, storageKey, value);
      };
      Storage.prototype.getItem = function(storageKey: string) {
        if (this === localStorage && storageKey === key && failNextRead) {
          failNextRead = false;
          throw new Error('模拟一次刷新中断');
        }
        return originalGet.call(this, storageKey);
      };
    }, { key: DEMO_STORAGE_KEY, failureMode: failure });
    await page.getByRole('button', { name: /4 很轻松/ }).click();
    await expect(page.getByText(failure === 'before-commit' ? '答案已暂存，等待确认' : '评分已保存，正在更新进度', { exact: true })).toBeVisible();
    const pending = await page.evaluate(() => JSON.parse(localStorage.getItem('lexicon.pending.demo') || 'null'));
    expect(pending.committed).toBe(failure === 'after-commit');
    expect((await state(page)).reviews).toHaveLength(failure === 'after-commit' ? 1 : 0);
    await expect(page.getByRole('button', { name: /4 很轻松/ })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'take your time', exact: true })).toBeVisible();
    await expect(page.getByText('本批初学 1 / 10', { exact: true })).toBeVisible();
    const saved = await state(page);
    expect(saved.reviews).toHaveLength(1);
    expect(saved.reviews[0].id).toBe(pending.input.operation_id);
    expect(saved.cards.find(card => card.id === pending.input.card_id)?.state.reps).toBe(1);
    expect(await page.evaluate(() => localStorage.getItem('lexicon.pending.demo'))).toBeNull();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'take your time', exact: true })).toBeVisible();
    expect((await state(page)).reviews).toHaveLength(1);
  });
}

test('word forms remain behind recall, save without changing progress, and fit mobile', async ({ page }) => {
  await openDemo(page);
  const before = await state(page);
  const original = before.entries.find(entry => entry.term === 'serendipity')!;
  await navigate(page, '我的词库');
  await page.getByRole('button', { name: '查看 serendipity', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '编辑词条', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑词条', exact: true });
  await editor.getByRole('textbox', { name: /英语词条/ }).fill('（仅说明）(verb)');
  await editor.getByRole('button', { name: '保存词条', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('清理括号后词条为空');
  expect((await state(page)).entries.find(entry => entry.id === original.id)?.term).toBe('serendipity');
  await page.getByRole('button', { name: '关闭提示', exact: true }).click();
  await editor.getByRole('textbox', { name: /英语词条/ }).fill('take（拿取）(verb)');
  await editor.getByRole('textbox', { name: '词性', exact: true }).fill('verb');
  await editor.getByRole('textbox', { name: /美式音标/ }).fill('/teɪk/');
  await editor.getByRole('textbox', { name: /英文释义/ }).fill('To get or carry something with you.');
  await editor.getByRole('textbox', { name: '中文释义', exact: true }).fill('拿取；带走');
  await editor.getByRole('textbox', { name: '英文例句', exact: true }).fill('Please {{take}} an umbrella with you.');
  await editor.getByRole('textbox', { name: '例句翻译', exact: true }).fill('请随身带一把伞。');
  await editor.getByRole('button', { name: '添加动词变化', exact: true }).click();
  for (const [label, value] of [['原形', 'take'], ['第三人称单数', 'takes'], ['过去式', 'took'], ['过去分词', 'taken'], ['现在分词', 'taking']]) {
    await editor.getByRole('textbox', { name: label, exact: true }).fill(value);
  }
  await editor.getByRole('textbox', { name: '动词变化备注', exact: true }).fill('不规则动词。');
  await editor.getByRole('button', { name: '添加派生词', exact: true }).click();
  const derivative = editor.locator('.derivative-edit');
  await derivative.getByRole('textbox', { name: '派生词', exact: true }).fill('retake');
  await derivative.getByRole('textbox', { name: '词性', exact: true }).fill('verb');
  await derivative.getByRole('textbox', { name: '中文义', exact: true }).fill('重考；重新拍摄');
  await derivative.getByRole('textbox', { name: '前后缀与构词关系', exact: true }).fill('前缀 re-（再次）+ take');
  // An untouched optional block is not persisted as invented lexical data.
  await editor.getByRole('button', { name: '添加比较等级', exact: true }).click();
  await editor.getByRole('button', { name: '保存词条', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = await state(page);
  const changed = saved.entries.find(entry => entry.id === original.id)!;
  expect(changed.term).toBe('take');
  expect(changed.word_forms?.verb?.past_participle).toBe('taken');
  expect(changed.word_forms?.comparison).toBeUndefined();
  expect(changed.word_forms?.derivatives?.[0].affix).toContain('re-');
  expect(saved.cards).toEqual(before.cards);
  expect(saved.reviews).toEqual(before.reviews);
  expect(saved.batches).toEqual(before.batches);
  await page.getByRole('button', { name: '查看 take', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('taken', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog').getByText('前缀 re-（再次）+ take', { exact: false })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '关闭弹窗' }).click();
  await navigate(page, '今日学习');
  await page.getByRole('button', { name: '开始学习新词', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'take', exact: true })).toBeVisible();
  await expect(page.locator('.word-forms')).toHaveCount(0);
  await expect(page.getByText('retake', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /显示答案/ }).click();
  await expect(page.locator('.word-forms').getByText('taken', { exact: true })).toBeVisible();
  await expect(page.locator('.word-forms').getByText('retake', { exact: true })).toBeVisible();
  if (await page.getByRole('button', { name: '关闭提示', exact: true }).count()) await page.getByRole('button', { name: '关闭提示', exact: true }).click();
  await screenshot(page, 'word-forms-study-desktop.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator('.verb-forms')).toHaveCSS('grid-template-columns', /\d+.*px \d+.*px/);
  await screenshot(page, 'word-forms-study-mobile.png');
  await page.locator('.word-forms').screenshot({ path: path.resolve('test-results/word-forms-mobile-detail.png'), animations: 'disabled' });

  await navigate(page, '我的词库');
  await page.getByRole('button', { name: '查看 take', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '编辑词条', exact: true }).click();
  await expect.poll(() => editor.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await editor.getByRole('button', { name: '清空动词变化', exact: true }).click();
  await editor.getByRole('button', { name: '删除派生词 1', exact: true }).click();
  await editor.getByRole('button', { name: '保存词条', exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect((await state(page)).entries.find(entry => entry.id === original.id)?.word_forms).toEqual({});
  await page.getByRole('button', { name: '添加词条', exact: true }).click();
  const newEntry = page.getByRole('dialog', { name: '收下一个新表达' });
  await newEntry.getByRole('textbox', { name: /英语词条/ }).fill('unique (adjective)');
  await newEntry.getByRole('button', { name: '添加比较等级', exact: true }).click();
  await newEntry.getByRole('textbox', { name: '原级', exact: true }).fill('unique');
  await newEntry.getByRole('textbox', { name: '比较等级备注', exact: true }).fill('表示独一无二时，通常不分等级。');
  await newEntry.getByRole('button', { name: '保存词条', exact: true }).click();
  await expect(newEntry).toHaveCount(0);
  await page.getByRole('button', { name: '查看 unique', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'unique', exact: true });
  await expect(details.locator('.comparison-forms dd')).toHaveText(['unique', '—', '—']);
  await expect(details.getByText('表示独一无二时，通常不分等级。', { exact: true })).toBeVisible();
  await expect.poll(() => details.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('manual browsing includes future-due learning, stays read-only and follows live changes', async ({ page }) => {
  const yesterday = new Date('2026-10-11T16:00:00Z');
  const today = new Date('2026-10-12T16:00:00Z');
  await page.clock.setFixedTime(yesterday);
  await openDemo(page);
  await page.getByRole('button', { name: '打开翻阅', exact: true }).click();
  await expect(page.getByRole('heading', { name: '今天还没有学过的内容', exact: true })).toBeVisible();
  await page.locator('.manual-review-empty').getByRole('button', { name: /返回今日学习/ }).click();
  await page.getByRole('button', { name: '开始学习新词', exact: true }).click();
  await rateEasy(page, 1);
  await page.clock.setFixedTime(today);
  await navigate(page, '今日学习');
  await page.getByRole('button', { name: '打开翻阅', exact: true }).click();
  await expect(page.getByRole('button', { name: '翻阅全部已学 · 1 个', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '翻阅全部已学 · 1 个', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'serendipity', exact: true })).toBeVisible();
  await navigate(page, '今日学习');
  await page.getByRole('button', { name: '继续本批学习', exact: true }).click();
  await rateEasy(page, 2);
  await rateEasy(page, 3);

  await navigate(page, '我的词库');
  await page.getByRole('button', { name: '查看 resilient', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '编辑词条', exact: true }).click();
  const edit = page.getByRole('dialog', { name: '编辑词条' });
  await edit.getByRole('button', { name: '添加比较等级', exact: true }).click();
  for (const [name, value] of [['原级', 'resilient'], ['比较级', 'more resilient'], ['最高级', 'most resilient']]) {
    await edit.getByRole('textbox', { name, exact: true }).fill(value);
  }
  await edit.getByRole('button', { name: '保存词条', exact: true }).click();
  await expect(edit).toHaveCount(0);
  const before = await state(page);
  const todayIds = before.entries.filter(entry => ['take your time', 'resilient'].includes(entry.term)).map(entry => entry.id);
  const resilient = before.entries.find(entry => entry.term === 'resilient')!;
  expect(before.cards.filter(card => todayIds.includes(card.entry_id)).every(card => Date.parse(card.state.due) >= today.getTime() + 86_400_000)).toBe(true);
  await navigate(page, '今日学习');
  await expect(page.getByRole('heading', { name: '到期复习', exact: true })).toBeVisible();
  await expect(page.locator('.home-browse-count strong')).toHaveText('2个词条');
  await page.getByRole('button', { name: '打开翻阅', exact: true }).click();
  const jump = page.getByRole('combobox', { name: '跳转词条', exact: true });
  await expect(jump.locator('option')).toHaveCount(2);
  expect(await jump.locator('option').allTextContents()).not.toEqual(expect.arrayContaining([expect.stringContaining('serendipity')]));
  await jump.selectOption(resilient.id);
  await expect(page.locator('.manual-review-card .big-ipa')).toContainText(resilient.ipa_us);
  await expect(page.getByText(resilient.definition_en, { exact: true })).toHaveCount(0);
  await expect(page.locator('.word-forms')).toHaveCount(0);
  await page.getByRole('button', { name: /显示答案/ }).click();
  await expect(page.getByText(resilient.definition_en, { exact: true })).toBeVisible();
  await expect(page.getByText('more resilient', { exact: true })).toBeVisible();
  await expect(page.locator('.rating-grid')).toHaveCount(0);
  await page.getByRole('button', { name: /收起答案/ }).click();
  await expect(page.locator('.word-forms')).toHaveCount(0);

  const optionIds = await jump.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
  await jump.selectOption(optionIds[0]);
  await page.locator('.manual-review-card').press('ArrowRight');
  await expect(jump).toHaveValue(optionIds[1]);
  await page.locator('.manual-review-card').press('Space');
  await expect(page.getByText('MEANING IN ENGLISH', { exact: true })).toBeVisible();
  await page.locator('.manual-review-card').press('ArrowLeft');
  await expect(jump).toHaveValue(optionIds[0]);
  await expect(page.getByText('MEANING IN ENGLISH', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /全部已学/ }).click();
  await expect(jump.locator('option')).toHaveCount(3);
  await page.reload();
  await expect(page.getByRole('heading', { name: '自主翻阅', exact: true })).toBeVisible();
  await expect(jump.locator('option')).toHaveCount(2);
  expect(await state(page)).toEqual(before);
  await jump.selectOption(resilient.id);
  await page.getByRole('button', { name: /显示答案/ }).click();
  await screenshot(page, 'manual-review-desktop.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await screenshot(page, 'manual-review-mobile.png');

  // A second demo tab writes through the real UI; browsing only receives updates.
  const other = await page.context().newPage();
  const otherErrors: string[] = [];
  other.on('pageerror', error => otherErrors.push(error.message));
  other.on('console', message => { if (message.type() === 'error') otherErrors.push(message.text()); });
  try {
    await other.clock.setFixedTime(new Date(today.getTime() + 60_000));
    await other.goto('/#/today');
    await other.getByRole('button', { name: '继续本批学习', exact: true }).click();
    await rateEasy(other, 4);
    await expect(jump.locator('option')).toHaveCount(3);
    await expect(jump).toHaveValue(resilient.id);
    await navigate(other, '我的词库');
    await other.getByRole('button', { name: '查看 resilient', exact: true }).click();
    await other.getByRole('dialog').getByRole('button', { name: '暂停学习', exact: true }).click();
    await expect(page.getByText('已暂停 · 可翻阅', { exact: true })).toBeVisible();
    await expect(jump).toHaveValue(resilient.id);
    const paused = await state(page);
    await page.getByRole('button', { name: /显示答案/ }).click();
    await expect(page.getByText('more resilient', { exact: true })).toBeVisible();
    expect(await state(page)).toEqual(paused);
    await other.getByRole('dialog').getByRole('button', { name: '关闭弹窗', exact: true }).click();
    await deleteFromLibrary(other, 'resilient');
    await expect(jump.locator('option')).toHaveCount(2);
    await expect(page.getByRole('heading', { name: 'resilient', exact: true })).toHaveCount(0);
    await expect(page.getByText('more resilient', { exact: true })).toHaveCount(0);
    const afterDeletion = await state(page);
    await page.getByRole('button', { name: /全部已学/ }).click();
    await expect(jump.locator('option')).toHaveCount(3);
    await page.locator('.manual-review-card').press('Space');
    expect(await state(page)).toEqual(afterDeletion);
    expect(otherErrors).toEqual([]);
  } finally { await other.close(); }
});
