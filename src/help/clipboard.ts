export interface ClipboardLike {
  writeText?: (text: string) => Promise<void>;
}

export interface FallbackTextareaLike {
  value: string;
  style: Record<string, string>;
  setAttribute?: (name: string, value: string) => void;
  focus: () => void;
  select: () => void;
  setSelectionRange?: (start: number, end: number) => void;
  remove?: () => void;
}

export interface DocumentCopyLike {
  body: {
    appendChild: (node: FallbackTextareaLike) => unknown;
    removeChild: (node: FallbackTextareaLike) => unknown;
  } | null;
  createElement: (tag: string) => FallbackTextareaLike;
  execCommand?: (commandId: string) => boolean;
}

export interface CopyTextDeps {
  clipboard?: ClipboardLike | null;
  doc?: DocumentCopyLike | null;
}

function getDefaultClipboard(): ClipboardLike | null {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      return navigator.clipboard;
    }
  } catch {
    // Clipboard access blocked
  }
  return null;
}

function getDefaultDocument(): DocumentCopyLike | null {
  try {
    if (typeof document !== 'undefined') {
      return document as unknown as DocumentCopyLike;
    }
  } catch {
    // Non-DOM environment
  }
  return null;
}

function copyViaExecCommand(text: string, doc: DocumentCopyLike | null): boolean {
  if (!doc || !doc.body || typeof doc.execCommand !== 'function') {
    return false;
  }

  let textarea: FallbackTextareaLike | null = null;
  try {
    textarea = doc.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute?.('readonly', '');
    textarea.setAttribute?.('aria-hidden', 'true');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';

    doc.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange?.(0, text.length);

    return Boolean(doc.execCommand('copy'));
  } catch {
    return false;
  } finally {
    if (textarea) {
      try {
        doc.body.removeChild(textarea);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

/**
 * Copies plain text to the clipboard using `navigator.clipboard.writeText` when available,
 * with an automatic off-screen `<textarea>` + `document.execCommand('copy')` fallback.
 * Never throws; returns `true` on success and `false` if both mechanisms fail.
 */
export async function copyTextToClipboard(
  text: string,
  deps: CopyTextDeps = {}
): Promise<boolean> {
  const clipboard = deps.clipboard !== undefined ? deps.clipboard : getDefaultClipboard();

  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  const doc = deps.doc !== undefined ? deps.doc : getDefaultDocument();
  return copyViaExecCommand(text, doc);
}
