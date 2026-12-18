import { memo, useRef, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { embeddedImage } from '../lib/noteImages';
import './lesson.css';

// These fences store plain text, so a backup is also readable outside the app.
function SentenceOptions({ rows }: { rows: string[][] }) {
  const [active, setActive] = useState(0);
  const [, form, sentence, translation, illustration] = rows[active] ?? rows[0];
  const image = illustration && inlineImage.exec(illustration);
  return <div className="sentence-options">
    {image && <img className="note-image" src={image[2]} alt={image[1]} />}
    <div role="group" aria-label="切换例句">
      {rows.map(([title], i) => <button type="button" key={i} aria-pressed={active === i}
        onClick={() => setActive(i)}>{title}</button>)}
    </div>
    <div aria-live="polite" aria-atomic="true">
      <small>{form}</small><strong lang="en">{sentence}</strong>{translation}
    </div>
  </div>;
}

const components: Components = {
  table: ({ children }) => <div className="lesson-table"><table>{children}</table></div>,
  a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>,
  img: ({ src, alt }) => src ? <img className="note-image" alt={alt} src={src} /> : <>{alt}</>,
  pre: ({ children, node }) => {
    const code = node?.children[0];
    if (code?.type === 'element' && String(code.properties.className) === 'language-sentence-options') {
      const body = code.children[0];
      if (body?.type === 'text') {
        const rows = body.value.trim().split('\n').map(line => line.split('|').map(s => s.trim()));
        if (rows.every(row => row.every(Boolean) &&
          (row.length === 4 || (row.length === 5 && inlineImage.test(row[4]))))) {
          return <SentenceOptions rows={rows} />;
        }
      }
    }
    return <pre>{children}</pre>;
  },
};

const inlineImage = new RegExp('^(?:' + embeddedImage.source + ')$');
function safeUrl(value: string, key: string) {
  if (key === 'src') return inlineImage.test('![](' + value + ')') ? value : '';
  return /^https?:\/\//i.test(value) ? value : '';
}

export default memo(function Lesson({ notes }: { notes: string }) {
  const article = useRef<HTMLElement>(null);
  const headings = Array.from(notes.matchAll(/^# (.+)$/gm), match => match[1]);
  return <article className="lesson" ref={article}>
    {headings.length > 2 && <nav>
      <select aria-label="跳至章节" defaultValue="" onChange={event => {
        const el = article.current?.querySelectorAll('h1')[Number(event.target.value)];
        el?.scrollIntoView({ block: 'start' });
        event.target.value = '';
      }}>
        <option value="" disabled>章节目录 · 跳至…</option>
        {headings.map((title, i) => <option key={i} value={i}>{title}</option>)}
      </select>
      <button type="button" onClick={() => article.current?.closest('.notes-scroll, .modal')?.scrollTo(0, 0)}>回到顶部</button>
    </nav>}
    <Markdown skipHtml urlTransform={safeUrl} components={components} remarkPlugins={[remarkGfm]}>{notes}</Markdown>
  </article>;
});
