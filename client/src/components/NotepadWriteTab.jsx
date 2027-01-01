import { useEffect, useMemo } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';

const SAFE_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

function sanitizeUserColor(raw) {
  return typeof raw === 'string' && SAFE_COLOR_RE.test(raw) ? raw : '#4fc1ff';
}

const iconProps = {
  width: 15,
  height: 15,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.9,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
};

function ToolbarIcon({ name }) {
  switch (name) {
    case 'undo':
      return (
        <svg {...iconProps}>
          <path d="M3 7v6h6" />
          <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
        </svg>
      );
    case 'redo':
      return (
        <svg {...iconProps}>
          <path d="M21 7v6h-6" />
          <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7" />
        </svg>
      );
    case 'bold':
      return (
        <svg {...iconProps}>
          <path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8" />
        </svg>
      );
    case 'italic':
      return (
        <svg {...iconProps}>
          <line x1="19" x2="10" y1="4" y2="4" />
          <line x1="14" x2="5" y1="20" y2="20" />
          <line x1="15" x2="9" y1="4" y2="20" />
        </svg>
      );
    case 'underline':
      return (
        <svg {...iconProps}>
          <path d="M6 4v6a6 6 0 0 0 12 0V4" />
          <line x1="4" x2="20" y1="20" y2="20" />
        </svg>
      );
    case 'highlight':
      return (
        <svg {...iconProps}>
          <path d="m9 11-6 6v3h9l3-3" />
          <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
        </svg>
      );
    case 'bullet':
      return (
        <svg {...iconProps}>
          <line x1="8" x2="21" y1="6" y2="6" />
          <line x1="8" x2="21" y1="12" y2="12" />
          <line x1="8" x2="21" y1="18" y2="18" />
          <line x1="3" x2="3.01" y1="6" y2="6" />
          <line x1="3" x2="3.01" y1="12" y2="12" />
          <line x1="3" x2="3.01" y1="18" y2="18" />
        </svg>
      );
    case 'ordered':
      return (
        <svg {...iconProps}>
          <line x1="10" x2="21" y1="6" y2="6" />
          <line x1="10" x2="21" y1="12" y2="12" />
          <line x1="10" x2="21" y1="18" y2="18" />
          <path d="M4 6h1v4" />
          <path d="M4 10h2" />
          <path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" />
        </svg>
      );
    case 'code':
      return (
        <svg {...iconProps}>
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
        </svg>
      );
    case 'align-left':
      return (
        <svg {...iconProps}>
          <line x1="21" x2="3" y1="6" y2="6" />
          <line x1="15" x2="3" y1="12" y2="12" />
          <line x1="17" x2="3" y1="18" y2="18" />
        </svg>
      );
    case 'align-center':
      return (
        <svg {...iconProps}>
          <line x1="21" x2="3" y1="6" y2="6" />
          <line x1="17" x2="7" y1="12" y2="12" />
          <line x1="19" x2="5" y1="18" y2="18" />
        </svg>
      );
    case 'align-right':
      return (
        <svg {...iconProps}>
          <line x1="21" x2="3" y1="6" y2="6" />
          <line x1="21" x2="9" y1="12" y2="12" />
          <line x1="21" x2="7" y1="18" y2="18" />
        </svg>
      );
    default:
      return null;
  }
}

/**
 * Collaborative Rich Text "Write" tab using Tiptap v3 + Yjs + live partner carets.
 * - Links are explicitly disabled in StarterKit (`link: false`) so unsafe URLs cannot be inserted.
 * - Uses isolated `notepadYdoc` (`notepadRich` XmlFragment) so notes never block Monaco code sync.
 */
export default function NotepadWriteTab({
  notepadYdoc,
  awareness,
  userName,
  userColor,
  readOnly = false,
}) {
  const safeColor = sanitizeUserColor(userColor);
  const awarenessProvider = useMemo(
    () => (awareness ? { awareness } : null),
    [awareness]
  );

  const extensions = useMemo(() => {
    const list = [
      StarterKit.configure({
        undoRedo: false,
        link: false,
      }),
      Highlight.configure({ multicolor: false }),
      TextAlign.configure({
        types: ['heading', 'paragraph'],
        alignments: ['left', 'center', 'right'],
      }),
    ];

    if (notepadYdoc) {
      list.push(
        Collaboration.configure({
          document: notepadYdoc,
          field: 'notepadRich',
        })
      );
    }

    if (awarenessProvider) {
      list.push(
        CollaborationCaret.configure({
          provider: awarenessProvider,
          user: {
            name: userName || 'Partner',
            color: safeColor,
          },
          render: (caretUser) => {
            const color = sanitizeUserColor(caretUser?.color);
            const cursor = document.createElement('span');
            cursor.className = 'tiptap-collab-caret';
            cursor.style.borderColor = color;

            const label = document.createElement('span');
            label.className = 'tiptap-collab-caret-label';
            label.style.backgroundColor = color;
            label.textContent = String(caretUser?.name || 'Partner').slice(0, 32);
            cursor.appendChild(label);
            return cursor;
          },
        })
      );
    }

    return list;
  }, [notepadYdoc, awarenessProvider, userName, safeColor]);

  const editor = useEditor(
    {
      extensions,
      editable: !readOnly,
      editorProps: {
        attributes: {
          class: 'tiptap-editor-surface',
          spellcheck: 'true',
          'aria-label': 'Shared rich text notepad',
        },
      },
    },
    [extensions]
  );

  useEffect(() => {
    if (editor) {
      editor.setEditable(!readOnly);
    }
  }, [editor, readOnly]);

  if (!editor) {
    return <div className="notepad-loading">Loading editor...</div>;
  }

  return (
    <div className="notepad-write-wrap">
      <div className="notepad-toolbar" role="toolbar" aria-label="Text formatting">
        <div className="notepad-tool-group">
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={() => editor.chain().focus().undo().run()}
            disabled={!editor.can().undo()}
            aria-label="Undo"
            title="Undo (your edits)"
          >
            <ToolbarIcon name="undo" />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={() => editor.chain().focus().redo().run()}
            disabled={!editor.can().redo()}
            aria-label="Redo"
            title="Redo (your edits)"
          >
            <ToolbarIcon name="redo" />
          </button>
        </div>

        <div className="notepad-tool-group">
          <button
            type="button"
            className={`icon-btn icon-btn-sm ${editor.isActive('bold') ? 'icon-btn-active' : ''}`}
            onClick={() => editor.chain().focus().toggleBold().run()}
            aria-pressed={editor.isActive('bold')}
            aria-label="Bold"
            title="Bold (Ctrl+B)"
          >
            <ToolbarIcon name="bold" />
          </button>
          <button
            type="button"
            className={`icon-btn icon-btn-sm ${editor.isActive('italic') ? 'icon-btn-active' : ''}`}
            onClick={() => editor.chain().focus().toggleItalic().run()}
            aria-pressed={editor.isActive('italic')}
            aria-label="Italic"
            title="Italic (Ctrl+I)"
          >
            <ToolbarIcon name="italic" />
          </button>
          <button
            type="button"
            className={`icon-btn icon-btn-sm ${editor.isActive('underline') ? 'icon-btn-active' : ''}`}
            onClick={() => editor.chain().focus().toggleUnderline().run()}
            aria-pressed={editor.isActive('underline')}
            aria-label="Underline"
            title="Underline (Ctrl+U)"
          >
            <ToolbarIcon name="underline" />
          </button>
          <button
            type="button"
            className={`icon-btn icon-btn-sm ${editor.isActive('highlight') ? 'icon-btn-active' : ''}`}
            onClick={() => editor.chain().focus().toggleHighlight().run()}
            aria-pressed={editor.isActive('highlight')}
            aria-label="Highlight"
            title="Highlight"
          >
            <ToolbarIcon name="highlight" />
          </button>
        </div>

        <div className="notepad-tool-group">
          {[1, 2, 3].map((level) => (
            <button
              key={level}
              type="button"
              className={`icon-btn icon-btn-sm notepad-heading-btn ${
                editor.isActive('heading', { level }) ? 'icon-btn-active' : ''
              }`}
              onClick={() => editor.chain().focus().toggleHeading({ level }).run()}
              aria-pressed={editor.isActive('heading', { level })}
              aria-label={`Heading ${level}`}
              title={`Heading ${level}`}
            >
              H{level}
            </button>
          ))}
        </div>

        <div className="notepad-tool-group">
          <button
            type="button"
            className={`icon-btn icon-btn-sm ${editor.isActive('bulletList') ? 'icon-btn-active' : ''}`}
            onClick={() => editor.chain().focus().toggleBulletList().run()}
            aria-pressed={editor.isActive('bulletList')}
            aria-label="Bullet list"
            title="Bullet list"
          >
            <ToolbarIcon name="bullet" />
          </button>
          <button
            type="button"
            className={`icon-btn icon-btn-sm ${editor.isActive('orderedList') ? 'icon-btn-active' : ''}`}
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
            aria-pressed={editor.isActive('orderedList')}
            aria-label="Numbered list"
            title="Numbered list"
          >
            <ToolbarIcon name="ordered" />
          </button>
          <button
            type="button"
            className={`icon-btn icon-btn-sm ${editor.isActive('codeBlock') ? 'icon-btn-active' : ''}`}
            onClick={() => editor.chain().focus().toggleCodeBlock().run()}
            aria-pressed={editor.isActive('codeBlock')}
            aria-label="Code block"
            title="Code block"
          >
            <ToolbarIcon name="code" />
          </button>
        </div>

        <div className="notepad-tool-group">
          <button
            type="button"
            className={`icon-btn icon-btn-sm ${
              editor.isActive({ textAlign: 'left' }) ? 'icon-btn-active' : ''
            }`}
            onClick={() => editor.chain().focus().setTextAlign('left').run()}
            aria-label="Align left"
            title="Align left"
          >
            <ToolbarIcon name="align-left" />
          </button>
          <button
            type="button"
            className={`icon-btn icon-btn-sm ${
              editor.isActive({ textAlign: 'center' }) ? 'icon-btn-active' : ''
            }`}
            onClick={() => editor.chain().focus().setTextAlign('center').run()}
            aria-label="Align center"
            title="Align center"
          >
            <ToolbarIcon name="align-center" />
          </button>
          <button
            type="button"
            className={`icon-btn icon-btn-sm ${
              editor.isActive({ textAlign: 'right' }) ? 'icon-btn-active' : ''
            }`}
            onClick={() => editor.chain().focus().setTextAlign('right').run()}
            aria-label="Align right"
            title="Align right"
          >
            <ToolbarIcon name="align-right" />
          </button>
        </div>
      </div>

      <div className="notepad-write-scroll">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
