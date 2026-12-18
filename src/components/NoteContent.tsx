import { lazy, Suspense, useRef, useState, type ReactNode } from 'react';
import { ImagePlus } from 'lucide-react';
import { editableNote, embeddedImage, expandNote, nextImageId, maxNoteLength as maxLength } from '../lib/noteImages';

const Lesson = lazy(() => import('./Lesson'));

function NoteImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="notice">图示无法显示 · {alt}</span>;
  return <img className="note-image" src={src} alt={alt || '笔记图示'} onError={() => setFailed(true)} />;
}

export default function NoteContent({ notes }: { notes: string }) {
  if (notes.startsWith('# ')) return <Suspense fallback={<p>正在打开笔记…</p>}><Lesson notes={notes} /></Suspense>;
  const content: ReactNode[] = [];
  let start = 0;
  for (const match of notes.matchAll(embeddedImage)) {
    const [markup, alt, src] = match;
    content.push(notes.slice(start, match.index));
    content.push(<NoteImage key={match.index} src={src} alt={alt} />);
    start = match.index + markup.length;
  }
  return <div className="note-content">{content}{notes.slice(start)}</div>;
}

export function NoteEditor({ id, notes, onChange }: {
  id: string; notes: string; onChange: (notes: string) => void;
}) {
  // Keep the reference table throughout an edit so undo can restore removed images.
  const [draft, setDraft] = useState(() => editableNote(notes));
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);

  function update(text: string, images = draft.images) {
    const expanded = expandNote(text, images);
    if (expanded.length > maxLength) {
      setError(`图文合计最多 ${maxLength.toLocaleString('en-US')} 个字符。请缩小图示或精简文字。`);
      return;
    }
    setError('');
    setDraft({ text, images });
    onChange(expanded);
  }

  function insertImage(file: File) {
    if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type) || file.size === 0) {
      setError('请选择 SVG、PNG、JPEG 或 WebP 图示。');
      return;
    }
    if (Math.ceil(file.size / 3) * 4 + notes.length > maxLength) {
      setError('这张图超过了笔记的剩余容量，请选择更小的图示。');
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => setError('图示读取失败，请重新选择。');
    reader.onload = () => {
      const area = editor.current;
      if (!area || area.matches(':disabled') || typeof reader.result !== 'string') return;
      const position = area.selectionStart;
      const key = nextImageId(area.value, draft.images);
      const name = file.name.replace(/\.[^.]+$/, '').replace(/[\[\]\r\n]/g, '') || '图示';
      const reference = `![${name}][${key}]`;
      const before = area.value.slice(0, position);
      const after = area.value.slice(position);
      const prefix = before && !before.endsWith('\n') ? '\n' : '';
      const suffix = after.startsWith('\n') ? '' : '\n';
      update(before + prefix + reference + suffix + after, new Map(draft.images).set(key, reader.result));
      area.focus();
      const caret = position + prefix.length + reference.length + suffix.length;
      requestAnimationFrame(() => area.setSelectionRange(caret, caret));
    };
    reader.readAsDataURL(file);
  }

  return <div className="field field-wide note-editor">
    <div className="note-tools">
      <label htmlFor={id}>个人笔记</label>
      {!preview && <button type="button" className="text-link" onClick={() => input.current?.click()}>
        <ImagePlus size={15} />插入图示
      </button>}
      {notes && <button type="button" className="text-link" onClick={() => setPreview(!preview)}>
        {preview ? '继续编辑' : '预览笔记'}
      </button>}
    </div>
    <input hidden type="file" ref={input} accept="image/svg+xml,image/png,image/jpeg,image/webp"
      onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) insertImage(file);
      }} />
    {preview ? <div className="note-preview"><NoteContent notes={notes} /></div> :
      <textarea id={id} ref={editor} value={draft.text} onChange={event => update(event.target.value)}
        rows={draft.text.length > 240 ? 9 : 3} />}
    {!preview && draft.images.size > 0 && <small>方括号里的图名可以修改，移动整段图示标记即可调整位置。</small>}
    {error && <small role="alert" className="error-message">{error}</small>}
  </div>;
}
