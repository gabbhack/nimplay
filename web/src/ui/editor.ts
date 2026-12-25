import type { Editor, Mode, TextMarker } from 'codemirror';
import { asError } from '../application/run-job.ts';
import { CodeMirror } from './codemirror.ts';
import { element as $ } from './dom.ts';
import { createProject } from './project.ts';

export interface SourceLocation {
  file: string;
  line: number;
  column: number;
  ch: number;
}
interface Diagnostic {
  file: string;
  line: number;
  column: number;
  level: string;
}
interface Problem {
  location?: SourceLocation | undefined;
  message: string;
}

export function createEditor(host: HTMLElement, starter: string) {
  let noticeTimer: number | undefined;
  function notice(text: string) {
    const box = $('#notice');
    box.textContent = text;
    box.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => {
      box.hidden = true;
    }, 3000);
  }

  let copying: AbortController | undefined;
  const cancelCopy = () => copying?.abort();
  document.addEventListener('copy', cancelCopy, true);
  document.addEventListener('cut', cancelCopy, true);

  async function copy(
    content: string | ((signal: AbortSignal) => Promise<string | undefined>),
    message: string,
  ) {
    cancelCopy();
    const request = (copying = new AbortController());
    const { signal } = request;
    let text: string | undefined;
    try {
      text = typeof content === 'string' ? content : await content(signal);
      if (text === undefined) return;
      signal.throwIfAborted();
      await navigator.clipboard.writeText(text);
      if (!signal.aborted) notice(message);
    } catch (error) {
      if (signal.aborted) return;
      if (text === undefined) notice(asError(error).message);
      else window.prompt('Copy to clipboard:', text);
    } finally {
      if (copying === request) copying = undefined;
    }
  }

  const hints = $('#hints');
  let choices: string[] = [],
    index = 0;
  function move(step: number) {
    if (hints.hidden) return CodeMirror.Pass;
    index = (index + step + choices.length) % choices.length;
    [...hints.children].forEach((el, i) => el.classList.toggle('active', i === index));
  }
  function accept() {
    const choice = choices[index];
    if (hints.hidden || !choice) return CodeMirror.Pass;
    const cursor = editor.getCursor();
    editor.replaceRange(choice, { line: cursor.line, ch: editor.getTokenAt(cursor).start }, cursor);
    editor.focus();
  }
  // Build the document index once per pause, not once per keystroke. A sorted
  // dictionary lets each lookup skip straight to the first possible match.
  let dictionary: string[] = [],
    indexTimer: number | undefined;
  function indexWords() {
    clearTimeout(indexTimer);
    indexTimer = undefined;
    const words = editor.getValue().match(/[a-zA-Z_]\w*/g) || [];
    const { completions } = editor.getMode() as Mode<unknown> & { completions: string[] };
    dictionary = [...new Set([...words, 'echo', ...completions])].sort();
  }

  function complete(force = false) {
    const pos = editor.getCursor();
    const token = editor.getTokenAt(pos);
    if (token.type === 'comment' || token.type === 'string') return;
    const prefix = token.string.slice(0, pos.ch - token.start);
    if ((!force && prefix.length < 2) || token.end !== pos.ch || !/^[a-zA-Z_]\w*$/.test(prefix)) return;
    if (force && indexTimer) indexWords();
    let lo = 0,
      hi = dictionary.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((dictionary[mid] ?? '') <= prefix) lo = mid + 1;
      else hi = mid;
    }
    choices = [];
    for (let i = lo; i < dictionary.length && choices.length < 6; i++) {
      const word = dictionary[i];
      if (!word?.startsWith(prefix)) break;
      choices.push(word);
    }
    if (!choices.length) return;
    hints.replaceChildren();
    choices.forEach((value, i) => {
      const button = document.createElement('button');
      button.textContent = value;
      button.onpointerdown = (e) => e.preventDefault();
      button.onclick = () => {
        index = i;
        accept();
      };
      hints.append(button);
    });
    hints.hidden = false;
    index = 0;
    move(0);
    const { left, top, bottom } = editor.cursorCoords({ line: pos.line, ch: token.start }, 'window');
    hints.style.left = `${Math.max(0, Math.min(left, innerWidth - hints.offsetWidth))}px`;
    hints.style.top = `${bottom + hints.offsetHeight < innerHeight ? bottom : Math.max(0, top - hints.offsetHeight)}px`;
  }

  const editor: Editor = CodeMirror(host, {
    value: starter,
    mode: 'nim',
    theme: 'nimplay',
    lineNumbers: true,
    ariaLabel: 'Source code',
    tabSize: 2,
    indentUnit: 2,
    extraKeys: {
      Tab(cm) {
        if (!hints.hidden) accept();
        else if (cm.somethingSelected()) cm.indentSelection('add');
        else cm.replaceSelection('  ');
      },
      'Shift-Tab': 'indentLess',
      'Ctrl-Space': () => complete(true),
      Up: () => move(-1),
      Down: () => move(1),
      Esc: () => {
        hints.hidden = true;
      },
    },
  });
  const project = createProject(editor);
  indexWords();
  editor.on('change', (_, change) => {
    if (change.origin === 'setValue') {
      indexWords();
      return;
    }
    clearTimeout(indexTimer);
    indexTimer = window.setTimeout(indexWords, 200);
  });
  editor.on('inputRead', (_, change) => {
    if (change.origin === '+input') queueMicrotask(() => complete());
  });
  for (const event of ['blur', 'cursorActivity', 'scroll'] as const)
    editor.on(event, () => {
      hints.hidden = true;
    });
  const observer = new ResizeObserver(() => editor.refresh());
  observer.observe(host);
  function resize(step: number) {
    const size = parseFloat(getComputedStyle(host).fontSize);
    host.style.fontSize = `${Math.min(32, Math.max(11, size + step))}px`;
    editor.refresh();
  }
  $('#smaller').onclick = () => resize(-1);
  $('#larger').onclick = () => resize(1);

  const diagnostic = $('#diagnostic');
  let mark: TextMarker | undefined;
  function clearProblem() {
    mark?.clear();
    diagnostic.hidden = true;
  }
  editor.on('change', clearProblem);
  editor.on('filesChanged', clearProblem);
  editor.on('swapDoc', () => {
    clearProblem();
    hints.hidden = true;
    indexWords();
  });

  // Nim counts bytes in UTF-8. Reject invalid locations rather than letting
  // CodeMirror clamp them to an unrelated position in the editor.
  function position(file: string, line: number, column: number): SourceLocation | undefined {
    const doc = project.docs.get(file);
    if (
      !doc ||
      !Number.isInteger(line) ||
      line < 1 ||
      line > doc.lineCount() ||
      !Number.isInteger(column) ||
      column < 1
    )
      return;
    const bytes = new TextEncoder().encode(doc.getLine(line - 1));
    const offset = column - 1;
    if (offset > bytes.length || ((bytes[offset] ?? 0) & 0xc0) === 0x80) return;
    const ch = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, offset)).length;
    return { file, line, column, ch };
  }

  function sourceLocation(issue: Diagnostic, stderr: string) {
    // Never link a package or standard module with the same basename.
    const file = issue.file.replace(/^\/(?:tmp|src)\//, '');
    const direct = position(file, issue.line, issue.column);
    if (direct) return direct;
    if (issue.level !== 'Error') return;
    // Compile-time errors can be reported separately from the most-recent-call-last
    // trace. Don't use arbitrary filenames embedded in the exception message.
    const trace = stderr.lastIndexOf('stack trace: (most recent call last)');
    if (trace < 0) return;
    const frames = stderr.slice(trace).split('\n');
    for (let i = frames.length - 1; i > 0; i--) {
      const match = frames[i]?.match(/^\s*(?:\/tmp\/)?([\w/]+\.nim)\((\d+),\s*(\d+)\)(?:\s|$)/);
      if (!match?.[1]) continue;
      const frame = position(match[1], Number(match[2]), Number(match[3]));
      if (frame) return frame;
    }
  }

  // The C runtime prints line-only frames, followed by the exception. An
  // assertion includes its more precise source location in that final line.
  function runtimeLocation(stderr: string) {
    const exception = stderr.lastIndexOf('Error: unhandled exception: ');
    if (exception < 0) return;
    const message = stderr.slice(exception).trim();
    const assertion =
      /^Error: unhandled exception: (\/tmp\/([\w/]+\.nim)\((\d+), (\d+)\)).*\[AssertionDefect\]/.exec(
        message,
      );
    if (assertion?.[1] && assertion[2]) {
      const location = position(assertion[2], Number(assertion[3]), Number(assertion[4]));
      if (location)
        return { location, message, text: assertion[1], index: stderr.indexOf(assertion[1], exception) };
    }
    let frame;
    // An unterminated stderr write may itself contain slashes. Start at a
    // compiler mount and consume the whole frame, including /tmp/ inside a package.
    const frames = /\/(tmp|packages|nim\/lib)\/([\w.+/-]+\.nim)\((\d+)\)(?= +\S)/g;
    for (const match of stderr.slice(0, exception).matchAll(frames)) {
      if (match[1] !== 'tmp' || !match[2]) continue;
      const location = position(match[2], Number(match[3]), 1);
      if (location) frame = { location, message, text: match[0], index: match.index };
    }
    return frame;
  }

  function showProblem(name: string, issue: Problem, focus = false) {
    clearProblem();
    const { location, message: detail } = issue;
    if (!location) return;
    project.show(location.file);
    const line = location.line - 1,
      ch = location.ch;
    const text = editor.getLine(line);
    const from = { line, ch };
    const word = text.slice(ch).match(/^\w+/)?.[0];
    const to = { line, ch: ch + (word?.length || 1) };
    mark = editor.markText(from, to, { className: 'problem', title: detail });
    diagnostic.hidden = false;
    const [message = '', ...rest] = detail.split('\n');
    $('span', HTMLElement, diagnostic).textContent =
      `${name} · ${location.file}:${location.line}:${location.column} ${message}`;
    const fix = $('button', HTMLElement, diagnostic);
    fix.hidden = true;
    // Only offer the compiler's closest valid identifier. Never edit on run.
    const suggestion = rest.join('\n').match(/^\s*\(\d+, \d+\): '(\w+)'/m)?.[1];
    if (suggestion && word && message === `undeclared identifier: '${word}'`) {
      fix.textContent = `Replace with ${suggestion}`;
      fix.hidden = false;
      fix.onclick = () => {
        editor.replaceRange(suggestion, from, to);
        editor.focus();
      };
    }
    if (focus) {
      editor.focus();
      editor.setCursor(from);
    }
    editor.scrollIntoView(from, 40);
  }

  function destroy() {
    cancelCopy();
    document.removeEventListener('copy', cancelCopy, true);
    document.removeEventListener('cut', cancelCopy, true);
    clearTimeout(indexTimer);
    clearTimeout(noticeTimer);
    observer.disconnect();
    project.destroy();
    editor.getWrapperElement().remove();
  }
  return {
    editor,
    project,
    notice,
    sourceLocation,
    runtimeLocation,
    showProblem,
    clearProblem,
    copy,
    destroy,
  };
}
