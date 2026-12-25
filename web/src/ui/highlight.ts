// Lex the output of the bundled backends, not the Nim source in the editor.
// First match wins: comments and literals must hide keywords inside them.
function syntax(rules: Record<string, RegExp>) {
  const names = Object.keys(rules);
  const pattern = new RegExp(
    Object.values(rules)
      .map((re) => `(${re.source})`)
      .join('|'),
    'g',
  );
  return { names, pattern };
}

const string = /"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?/;
const number = /\b(?:0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)[uUlLfFn]*\b/;
const comment = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/;
const def = /\b[a-zA-Z_][\w$]*(?=[ \t]*\)?\()/;
const c = syntax({
  comment,
  string,
  keyword:
    /#\s*\w+|\b(?:auto|break|case|catch|class|const|constexpr|continue|default|do|else|enum|extern|for|goto|if|inline|namespace|new|register|return|sizeof|static|struct|switch|template|thread_local|throw|try|typedef|union|using|volatile|while)\b/,
  type: /\b(?:bool|char|double|float|int|long|short|signed|size_t|unsigned|void|u?int\d+_t|N[UIBF]\d*|NIM_CHAR|NCSTRING|Nim\w+|TFrame)\b/,
  atom: /\b(?:true|false|nullptr|NULL|NIM_TRUE|NIM_FALSE)\b/,
  meta: /\b[A-Z_][A-Z_0-9]+\b|<[\w./]+\.h>/,
  def,
  number,
});
const js = syntax({
  comment,
  string: /"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\.|[^`\\])*`?/,
  keyword:
    /\b(?:async|await|break|case|catch|class|const|continue|default|delete|do|else|export|finally|for|function|if|import|in|instanceof|let|new|of|return|switch|this|throw|try|typeof|var|void|while|yield)\b/,
  atom: /\b(?:true|false|null|undefined|NaN|Infinity)\b/,
  def,
  number,
});
const llvm = syntax({
  comment: /;.*/,
  string,
  meta: /[!#][\w.]+/,
  def: /@[\w$.-]+|(?<=^|\n)[\w$.-]+:/,
  variable: /%[\w$.-]+/,
  type: /\b(?:i\d+|ptr|void|float|double|half|label|metadata)\b/,
  atom: /\b(?:true|false|null|undef|poison|zeroinitializer)\b/,
  keyword: /\b[a-z][a-z0-9_]*\b/,
  number,
});
const nif = syntax({
  string,
  keyword: /(?<=\()[^\s()@~]+/,
  meta: /[@~][^\s()"']+/,
  def: /:[^\s()@~]+/,
  variable: /(?<![\w`])[\w`]+\.\d+[\w.]*/,
  number,
});
const wat = syntax({
  comment: /;;[^\n]*|\(;[\s\S]*?;\)/,
  string,
  variable: /\$[^\s()]+/,
  type: /\b(?:[if](?:32|64)|v128|funcref|externref)\b(?!\.)/,
  keyword: /\b[a-z][\w.]*/,
  number,
});
const expansion = syntax({
  comment: /#[^\n]*|--(?:expandArc:| end of expandArc)[^\n]*/,
  string,
  keyword:
    /\b(?:block|break|case|const|defer|discard|do|elif|else|except|finally|for|func|if|import|in|let|of|proc|raise|return|try|type|var|when|while|yield)\b/,
  def: /`[^`\n]+`|\b\w+(?=\()/,
  builtin: /\b(?:add|dec|echo|inc|len|move|reset)\b/,
  number,
});
const tree = syntax({ string, type: /(?<= : )[^\n]+/, keyword: /\b[A-Z]\w*/, number });
const formats: Record<string, ReturnType<typeof syntax>> = {
  c,
  cpp: c,
  js,
  llvm,
  nif,
  wat,
  macro: expansion,
  arc: expansion,
  ast: tree,
  typed: tree,
};

function paint(block: Element, { pattern, names }: ReturnType<typeof syntax>) {
  const text = block.textContent;
  const content = document.createDocumentFragment();
  let offset = 0;
  for (const token of text.matchAll(pattern)) {
    if (offset < token.index) content.append(text.slice(offset, token.index));
    const span = document.createElement('span');
    span.className = 'cm-' + (names.find((_, i) => token[i + 1] !== undefined) ?? '');
    span.textContent = token[0];
    content.append(span);
    offset = token.index + token[0].length;
  }
  if (offset < text.length) content.append(text.slice(offset));
  block.replaceChildren(content);
}

// A JS file can contain the entire runtime. Keep plain, selectable text off
// screen and only create token spans for the visible blocks and their neighbours.
export function highlight(code: HTMLElement, format: string, root: Element | null) {
  const rules = formats[format];
  if (!rules) return;
  // Replacing either endpoint's text node moves the browser selection to the
  // start of its block. Defer just those blocks until the endpoints move.
  const pending = new Map<Element, boolean>();
  const flush = () => {
    const selection = document.getSelection();
    for (const [block, visible] of pending) {
      if (selection && (block.contains(selection.anchorNode) || block.contains(selection.focusNode)))
        continue;
      if (visible) paint(block, rules);
      else block.replaceChildren(block.textContent);
      pending.delete(block);
    }
    if (pending.size) document.addEventListener('selectionchange', flush);
    else document.removeEventListener('selectionchange', flush);
  };
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting === !!target.childElementCount) pending.delete(target);
        else pending.set(target, isIntersecting);
      }
      flush();
    },
    { root, rootMargin: '320px' },
  );

  // Diff owns the marks and the line-limit note. Only decorate the code within.
  for (const node of [...code.childNodes]) {
    const text = node.nodeName === 'MARK' ? node.firstChild : node;
    if (!(text instanceof Text) || text.data === '\n') continue;
    const blocks = document.createDocumentFragment();
    const data = text.data;
    for (let start = 0; start < data.length;) {
      const newline = data.indexOf('\n', start + 2048);
      let end = newline < 0 ? data.length : newline + 1;
      // A single line (e.g. embedded data) can be as large as the entire file.
      // Leave it plain rather than building hundreds of thousands of spans.
      if (end - start > 8192) {
        const last = data.lastIndexOf('\n', start + 2048);
        if (last < start) {
          blocks.append(data.slice(start, end));
          start = end;
          continue;
        }
        end = last + 1;
      }
      const block = document.createElement('span');
      block.textContent = data.slice(start, end);
      blocks.append(block);
      observer.observe(block);
      start = end;
    }
    text.replaceWith(blocks);
  }
  return {
    disconnect() {
      observer.disconnect();
      document.removeEventListener('selectionchange', flush);
      pending.clear();
    },
  };
}
