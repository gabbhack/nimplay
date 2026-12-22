const $ = selector => document.querySelector(selector);
const prelude = 'when not declared(echo):\n  import std/syncio\n\n';
const examples = {
  squares: prelude + `proc sumSquares(n: int): int =
  result = 0
  for i in 1..n:
    result += i * i

for n in [3, 5, 10]:
  echo n, " -> ", sumSquares(n)
`,
  version: prelude + `when declared(NimVersion):
  echo NimVersion
else:
  echo "Nimony"
`,
  typo: prelude + `let total = 42
echo totl
`,
  blank: '',
};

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

// Keep legacy URL-safe #b= links. Only read the URL on navigation, never on render.
export function readLink() {
  const params = new URLSearchParams(location.hash.slice(1));
  let source = examples.squares;
  if (params.has('b')) {
    try {
      const binary = atob(params.get('b').replace(/-/g, '+').replace(/_/g, '/'));
      source = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, c => c.charCodeAt(0)));
    } catch {
      notice('Invalid share link');
      return null;
    }
  }
  return { source, selected: (params.get('v') || '').split(',') };
}

export function share(ids) {
  let binary = '';
  for (const byte of new TextEncoder().encode(editor.getValue())) binary += String.fromCharCode(byte);
  const url = new URL(location.href);
  url.hash = 'b=' + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_') + '&v=' + ids.join(',');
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
$('#examples').onchange = e => {
  editor.setValue(examples[e.target.value]);
  e.target.value = '';
  editor.focus();
};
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

// Nim counts bytes in UTF-8. CodeMirror columns are JS string indices.
export function showProblem(name, issue, focus = false) {
  clearProblem();
  const line = issue.line - 1;
  const text = editor.getLine(line);
  if (text == null || !/(^|\/)main\.nim$/.test(issue.file)) return;
  const bytes = new TextEncoder().encode(text);
  const ch = new TextDecoder().decode(bytes.slice(0, Math.max(0, issue.column - 1))).length;
  const from = { line, ch };
  const word = text.slice(ch).match(/^\w+/)?.[0];
  const to = { line, ch: ch + (word?.length || 1) };
  mark = editor.markText(from, to, { className: 'problem', title: issue.message });
  diagnostic.hidden = false;
  const [message, ...rest] = issue.message.split('\n');
  diagnostic.querySelector('span').textContent = `${name} · ${issue.line}:${issue.column} ${message}`;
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
