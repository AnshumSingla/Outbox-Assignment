import { useEffect, type ReactNode } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import TextAlign from '@tiptap/extension-text-align';
import Placeholder from '@tiptap/extension-placeholder';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  IndentDecrease,
  IndentIncrease,
  Italic,
  List,
  ListOrdered,
  MoveVertical,
  Quote,
  Redo2,
  Strikethrough,
  Underline as UnderlineIcon,
  Undo2,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { BlockStyle, MAX_INDENT } from './blockStyle';

interface Props {
  /** Initial HTML. The editor owns the content afterwards; `onChange` reports every edit. */
  initialHtml?: string;
  onChange: (html: string) => void;
  error?: string;
}

const ALIGNMENTS = [
  { value: 'left', icon: AlignLeft, label: 'Align left' },
  { value: 'center', icon: AlignCenter, label: 'Align center' },
  { value: 'right', icon: AlignRight, label: 'Align right' },
  { value: 'justify', icon: AlignJustify, label: 'Justify' },
] as const;

const LINE_HEIGHTS = [null, '1.5', '2'] as const;

function ToolButton({ label, active, disabled, onClick, children }: { label: string; active?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      // keep the selection inside the editor while clicking toolbar buttons
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn('inline-flex size-7 items-center justify-center rounded text-neutral-600 hover:bg-neutral-100 disabled:opacity-30', active && 'bg-brand-50 text-brand-700')}
    >
      {children}
    </button>
  );
}

const Divider = () => <span aria-hidden className="mx-1 h-4 w-px bg-neutral-200" />;

function blockType(editor: Editor): string {
  for (const level of [1, 2, 3] as const) if (editor.isActive('heading', { level })) return `h${level}`;
  return 'p';
}

function changeIndent(editor: Editor, delta: 1 | -1) {
  if (editor.isActive('listItem')) {
    const chain = editor.chain().focus();
    (delta > 0 ? chain.sinkListItem('listItem') : chain.liftListItem('listItem')).run();
    return;
  }
  const node = editor.isActive('heading') ? 'heading' : 'paragraph';
  const current = Number(editor.getAttributes(node).indent ?? 0);
  const next = Math.max(0, Math.min(MAX_INDENT, current + delta));
  editor.chain().focus().updateAttributes(node, { indent: next }).run();
}

function cycleLineHeight(editor: Editor) {
  const node = editor.isActive('heading') ? 'heading' : 'paragraph';
  const current = (editor.getAttributes(node).lineHeight ?? null) as string | null;
  const next = LINE_HEIGHTS[(LINE_HEIGHTS.indexOf(current as never) + 1) % LINE_HEIGHTS.length] ?? null;
  editor.chain().focus().updateAttributes(node, { lineHeight: next }).run();
}

function Toolbar({ editor }: { editor: Editor }) {
  const align = ALIGNMENTS.find((a) => editor.isActive({ textAlign: a.value })) ?? ALIGNMENTS[0];
  const nextAlign = ALIGNMENTS[(ALIGNMENTS.indexOf(align) + 1) % ALIGNMENTS.length]!;
  const AlignIcon = align.icon;

  const setBlock = (value: string) => {
    const chain = editor.chain().focus();
    if (value === 'p') chain.setParagraph().run();
    else chain.toggleHeading({ level: Number(value.slice(1)) as 1 | 2 | 3 }).run();
  };

  return (
    <div role="toolbar" aria-label="Text formatting" className="mx-3 mt-3 flex flex-wrap items-center gap-0.5 rounded-full bg-white px-3 py-1.5 shadow-sm">
      <ToolButton label="Undo" disabled={!editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}>
        <Undo2 className="size-4" />
      </ToolButton>
      <ToolButton label="Redo" disabled={!editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}>
        <Redo2 className="size-4" />
      </ToolButton>
      <Divider />
      <select
        aria-label="Text size"
        value={blockType(editor)}
        onChange={(e) => setBlock(e.target.value)}
        className="h-7 rounded bg-transparent px-1 text-xs text-neutral-700 hover:bg-neutral-100"
      >
        <option value="p">Normal</option>
        <option value="h3">Large</option>
        <option value="h2">Larger</option>
        <option value="h1">Huge</option>
      </select>
      <Divider />
      <ToolButton label="Bold" active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()}>
        <Bold className="size-4" />
      </ToolButton>
      <ToolButton label="Italic" active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}>
        <Italic className="size-4" />
      </ToolButton>
      <ToolButton label="Underline" active={editor.isActive('underline')} onClick={() => editor.chain().focus().toggleUnderline().run()}>
        <UnderlineIcon className="size-4" />
      </ToolButton>
      <Divider />
      <ToolButton label={`${align.label} (click for ${nextAlign.label.toLowerCase()})`} onClick={() => editor.chain().focus().setTextAlign(nextAlign.value).run()}>
        <AlignIcon className="size-4" />
      </ToolButton>
      <ToolButton label="Line spacing" onClick={() => cycleLineHeight(editor)}>
        <MoveVertical className="size-4" />
      </ToolButton>
      <Divider />
      <ToolButton label="Numbered list" active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
        <ListOrdered className="size-4" />
      </ToolButton>
      <ToolButton label="Bulleted list" active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()}>
        <List className="size-4" />
      </ToolButton>
      <ToolButton label="Increase indent" onClick={() => changeIndent(editor, 1)}>
        <IndentIncrease className="size-4" />
      </ToolButton>
      <ToolButton label="Decrease indent" onClick={() => changeIndent(editor, -1)}>
        <IndentDecrease className="size-4" />
      </ToolButton>
      <Divider />
      <ToolButton label="Quote" active={editor.isActive('blockquote')} onClick={() => editor.chain().focus().toggleBlockquote().run()}>
        <Quote className="size-4" />
      </ToolButton>
      <ToolButton label="Strikethrough" active={editor.isActive('strike')} onClick={() => editor.chain().focus().toggleStrike().run()}>
        <Strikethrough className="size-4" />
      </ToolButton>
    </div>
  );
}

export function RichTextEditor({ initialHtml = '', onChange, error }: Props) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
      Underline,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Placeholder.configure({ placeholder: 'Type your message…' }),
      BlockStyle,
    ],
    content: initialHtml,
    editorProps: { attributes: { class: 'rich px-5 py-4 text-[14px] leading-relaxed', 'aria-label': 'Message body', role: 'textbox', 'aria-multiline': 'true' } },
    onUpdate: ({ editor: e }) => onChange(e.isEmpty ? '' : e.getHTML()),
  });

  useEffect(() => () => editor?.destroy(), [editor]);
  if (!editor) return null;

  return (
    <div>
      <div className={cn('rounded-xl bg-surface pb-2', error && 'ring-1 ring-red-400')}>
        <Toolbar editor={editor} />
        <EditorContent editor={editor} />
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}
