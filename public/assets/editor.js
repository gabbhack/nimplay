import { createProject, readProject } from './project.js';
import { examples } from './examples.js?v=7';
import { validateInputs } from './runtime.js';
import { normalizeFlags } from './flags.js';

const $ = selector => document.querySelector(selector);

let noticeTimer;
export function notice(text) {
  const box = $('#notice');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { box.hidden = true; }, 3000);
}

export async function copy(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    notice(message);
  } catch {
    window.prompt('Copy to clipboard:', text);
  }
}

// Keep main.nim in the legacy URL-safe #b= field; only add a second
// payload for extra modules. No user text or dependency code goes in a query.
const linkLimit = 1900000; // Stay below Chromium's 2 MiB URL limit.
function decode(value) {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(binary, c => c.charCodeAt(0)));
}

function encode(value) {
  let binary = '';
  for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_');
}

const packageRef = /^(?:[vV]?\d+(?:\.\d+)*(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?|[a-f0-9]{40})$/;
function readPackages(params) {
  if (!params.has('p')) return params.has('b') ? new Map() : null;
  const specs = params.get('p').split(',', 33);
  if (specs.length > 32 || params.getAll('p').length !== 1) throw Error();
  const packages = new Map();
  for (const spec of specs) {
    const [name, ref, extra] = spec.split('@', 3);
    if (!/^\w[\w.-]{0,127}$/.test(name) || extra !== undefined) throw Error();
    if (ref !== undefined && (ref.length > 128 || !packageRef.test(ref))) throw Error();
    if (packages.has(name) && packages.get(name) !== ref) throw Error();
    packages.set(name, ref);
  }
  return packages;
}

export function readLink() {
  try {
    if (location.hash.length > linkLimit) throw Error();
    const params = new URLSearchParams(location.hash.slice(1));
    const source = params.has('b') ? decode(params.get('b')) : examples.squares;
    const modules = params.has('files') ? JSON.parse(decode(params.get('files'))) : [];
    const files = readProject(source, modules);
    const formats = (params.get('f') || '').split(',');
    const options = params.has('o') ? JSON.parse(decode(params.get('o'))) : [];
    if (!Array.isArray(options) || options.length > 6) throw Error();
    const selected = (params.get('v') || '').split(',').slice(0, 6).map((id, i) => {
      const { flags = '', inherit = true, target = '' } = options[i] ?? {};
      if (typeof flags !== 'string' || typeof inherit !== 'boolean') throw Error();
      if (typeof target !== 'string' || target.length > 128) throw Error();
      return { id, format: formats[i] || 'run', flags: normalizeFlags(flags), inherit, target };
    });
    const packages = readPackages(params);
    let flags;
    try { flags = normalizeFlags(params.get('flags') || ''); } catch (error) {
      notice(error.message);
      return null;
    }
    for (const pane of selected) if (pane.inherit && flags && pane.flags) normalizeFlags(flags + ' ' + pane.flags);
    const inputs = validateInputs(params.has('i') ? JSON.parse(decode(params.get('i'))) : []);
    return { files, selected, packages, flags, inputs };
  } catch {
    notice('Invalid share link');
    return null;
  }
}

export function share(selected, flags, packages, inputs) {
  const ids = selected.map(p => p.id), formats = selected.map(p => p.format);
  const { source, modules } = project.snapshot();
  const url = new URL(location.href);
  url.hash = 'b=' + encode(source) + '&v=' + ids.join(',');
  if (formats.some(f => f !== 'run')) url.hash += '&f=' + formats.join(',');
  if (selected.some(p => p.flags || !p.inherit || p.target)) {
    url.hash += '&o=' + encode(JSON.stringify(selected.map(({ flags, inherit, target }) => ({ flags, inherit, target }))));
  }
  if (inputs.length) url.hash += '&i=' + encode(JSON.stringify(inputs));
  if (flags) url.hash += '&flags=' + encodeURIComponent(flags);
  if (modules.length) url.hash += '&files=' + encode(JSON.stringify(modules));
  if (packages.length) url.hash += '&p=' + packages.join(',');
  if (url.href.length > linkLimit) return notice('Project is too large for a share link.');
  copy(url.href, 'Link copied');
}

const hints = $('#hints');
let choices = [], index = 0;
function move(step) {
  if (hints.hidden) return CodeMirror.Pass;
  index = (index + step + choices.length) % choices.length;
  [...hints.children].forEach((el, i) => el.classList.toggle('active', i === index));
}
function accept() {
  if (hints.hidden) return CodeMirror.Pass;
  const cursor = editor.getCursor();
  editor.replaceRange(choices[index], { line: cursor.line, ch: editor.getTokenAt(cursor).start }, cursor);
  editor.focus();
}
// Build the document index once per pause, not once per keystroke. A sorted
// dictionary lets each lookup skip straight to the first possible match.
let dictionary = [], indexTimer;
function indexWords() {
  clearTimeout(indexTimer);
  indexTimer = null;
  const words = editor.getValue().match(/[a-zA-Z_]\w*/g) || [];
  dictionary = [...new Set([...words, 'echo', ...editor.getMode().completions])].sort();
}

function complete(force = false) {
  const pos = editor.getCursor();
  const token = editor.getTokenAt(pos);
  if (token.type === 'comment' || token.type === 'string') return;
  const prefix = token.string.slice(0, pos.ch - token.start);
  if ((!force && prefix.length < 2) || token.end !== pos.ch || !/^[a-zA-Z_]\w*$/.test(prefix)) return;
  if (force && indexTimer) indexWords();
  let lo = 0, hi = dictionary.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (dictionary[mid] <= prefix) lo = mid + 1;
    else hi = mid;
  }
  choices = [];
  for (let i = lo; i < dictionary.length && choices.length < 6; i++) {
    if (!dictionary[i].startsWith(prefix)) break;
    choices.push(dictionary[i]);
  }
  if (!choices.length) return;
  hints.replaceChildren();
  choices.forEach((value, i) => {
    const button = document.createElement('button');
    button.textContent = value;
    button.onpointerdown = e => e.preventDefault();
    button.onclick = () => { index = i; accept(); };
    hints.append(button);
  });
  hints.hidden = false;
  index = 0;
  move(0);
  const { left, top, bottom } = editor.cursorCoords({ line: pos.line, ch: token.start }, 'window');
  hints.style.left = Math.max(0, Math.min(left, innerWidth - hints.offsetWidth)) + 'px';
  hints.style.top = (bottom + hints.offsetHeight < innerHeight ? bottom : Math.max(0, top - hints.offsetHeight)) + 'px';
}

export const editor = CodeMirror($('#editor'), {
  value: examples.squares, mode: 'nim', theme: 'nimplay', lineNumbers: true,
  ariaLabel: 'Source code', tabSize: 2, indentUnit: 2,
  extraKeys: {
    Tab(cm) { if (!hints.hidden) accept(); else if (cm.somethingSelected()) cm.indentSelection('add'); else cm.replaceSelection('  '); },
    'Shift-Tab': 'indentLess', 'Ctrl-Space': () => complete(true),
    Up: () => move(-1), Down: () => move(1), Esc: () => { hints.hidden = true; },
  },
});
export const project = createProject(editor);
indexWords();
editor.on('change', (_, change) => {
  if (change.origin === 'setValue') return indexWords();
  clearTimeout(indexTimer);
  indexTimer = setTimeout(indexWords, 200);
});
editor.on('inputRead', (_, change) => {
  if (change.origin === '+input') queueMicrotask(() => complete());
});
for (const event of ['blur', 'cursorActivity', 'scroll']) editor.on(event, () => { hints.hidden = true; });
new ResizeObserver(() => editor.refresh()).observe($('#editor'));
function resize(step) {
  const size = parseFloat(getComputedStyle($('#editor')).fontSize);
  $('#editor').style.fontSize = Math.min(32, Math.max(11, size + step)) + 'px';
  editor.refresh();
}
$('#smaller').onclick = () => resize(-1);
$('#larger').onclick = () => resize(1);

const diagnostic = $('#diagnostic');
let mark;
export function clearProblem() {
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
function position(file, line, column) {
  const doc = project.docs.get(file);
  if (!doc || !Number.isInteger(line) || line < 1 || line > doc.lineCount() ||
      !Number.isInteger(column) || column < 1) return;
  const bytes = new TextEncoder().encode(doc.getLine(line - 1));
  const offset = column - 1;
  if (offset > bytes.length || (bytes[offset] & 0xc0) === 0x80) return;
  const ch = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, offset)).length;
  return { file, line, column, ch };
}

export function sourceLocation(issue, stderr) {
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
    const match = frames[i].match(/^\s*(?:\/tmp\/)?([\w/]+\.nim)\((\d+),\s*(\d+)\)(?:\s|$)/);
    if (!match) continue;
    const frame = position(match[1], +match[2], +match[3]);
    if (frame) return frame;
  }
}

// The C runtime prints line-only frames, followed by the exception. An
// assertion includes its more precise source location in that final line.
export function runtimeLocation(stderr) {
  const exception = stderr.lastIndexOf('Error: unhandled exception: ');
  if (exception < 0) return;
  const message = stderr.slice(exception).trim();
  const assertion = /^Error: unhandled exception: (\/tmp\/([\w/]+\.nim)\((\d+), (\d+)\)).*\[AssertionDefect\]/.exec(message);
  if (assertion) {
    const location = position(assertion[2], +assertion[3], +assertion[4]);
    if (location) return { location, message, text: assertion[1], index: stderr.indexOf(assertion[1], exception) };
  }
  let frame;
  // An unterminated stderr write may itself contain slashes. Start at a
  // compiler mount and consume the whole frame, including /tmp/ inside a package.
  const frames = /\/(tmp|packages|nim\/lib)\/([\w.+/-]+\.nim)\((\d+)\)(?= +\S)/g;
  for (const match of stderr.slice(0, exception).matchAll(frames)) {
    if (match[1] !== 'tmp') continue;
    const location = position(match[2], +match[3], 1);
    if (location) frame = { location, message, text: match[0], index: match.index };
  }
  return frame;
}

export function showProblem(name, issue, focus = false) {
  clearProblem();
  const { location, message: detail } = issue;
  project.show(location.file);
  const line = location.line - 1, ch = location.ch;
  const text = editor.getLine(line);
  const from = { line, ch };
  const word = text.slice(ch).match(/^\w+/)?.[0];
  const to = { line, ch: ch + (word?.length || 1) };
  mark = editor.markText(from, to, { className: 'problem', title: detail });
  diagnostic.hidden = false;
  const [message, ...rest] = detail.split('\n');
  diagnostic.querySelector('span').textContent = `${name} · ${location.file}:${location.line}:${location.column} ${message}`;
  const fix = diagnostic.querySelector('button');
  fix.hidden = true;
  // Only offer the compiler's closest valid identifier. Never edit on run.
  const suggestion = rest.join('\n').match(/^\s*\(\d+, \d+\): '(\w+)'/m)?.[1];
  if (suggestion && word && message === `undeclared identifier: '${word}'`) {
    fix.textContent = `Replace with ${suggestion}`;
    fix.hidden = false;
    fix.onclick = () => { editor.replaceRange(suggestion, from, to); editor.focus(); };
  }
  if (focus) { editor.focus(); editor.setCursor(from); }
  editor.scrollIntoView(from, 40);
}
