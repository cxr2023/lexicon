import { expect, it } from 'vitest';
import { createEntry } from './domain';
import { buildEnrichmentPrompt, exportMarkdown, parseMarkdown } from './markdown';
import { editableNote, expandNote } from './noteImages';

const diagram = 'data:image/svg+xml;base64,PHN2Zy8+';

it('keeps a long lesson with subheadings and sentence options intact', () => {
  const notes = '# Title\n\n## 1\n\n' + '内容'.repeat(12000) + '\n\n```sentence-options\n示例|A|A.|例句\n```';
  const entry = createEntry({ term: 'edge', notes });
  expect(parseMarkdown(exportMarkdown([entry])).entries[0].notes).toBe(notes);
});

it('preserves embedded diagrams and ordinary references when text is edited or reordered', () => {
  const intro = '![网页](https://example.org/file.png)\n![文字][图1]';
  const notes = `${intro}\n![示意图](${diagram})\n![另一张](data:image/png;base64,YQ==)`;
  const { text, images } = editableNote(notes);
  expect(text).toBe(`${intro}\n![示意图][图2]\n![另一张][图3]`);
  expect(expandNote(text, images)).toBe(notes);
  expect(expandNote(`![新图名][图2]\n${intro}`, images)).toBe(`![新图名](${diagram})\n${intro}`);
});

it('round-trips an illustrated note through Markdown and keeps its payload out of enrichment', () => {
  const entry = createEntry({ term: 'edge', notes: `边缘\n\n![边界](${diagram})\n\n两边相接` });
  const imported = parseMarkdown(exportMarkdown([entry]));
  expect(imported.issues).toEqual([]);
  expect(imported.entries[0].notes).toBe(entry.notes);
  const prompt = buildEnrichmentPrompt([entry, createEntry({ term: 'side', notes: '保留这段文字' })]);
  expect(prompt).not.toContain('base64');
  expect(prompt).toContain(entry.id);
  expect(prompt).toContain('保留这段文字');
});
