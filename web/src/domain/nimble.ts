import { packageKey } from './packages.ts';

// Keep quoted text as one token: a multiline description may itself contain
// examples of srcDir or requires. Nim block comments can nest, including docs.
interface Token {
  word: string;
  top: boolean;
  literal: string | undefined;
}
function manifestTokens(text: string) {
  const tokens: Token[] = [];
  // Sticky matching keeps the cursor at the first unread character. Consume
  // each quoted literal, character and backtick identifier before punctuation.
  const lex =
    /\s+|##?\[|#[^\n]*|r?"""|r"(?:""|[^"\n])*"|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])'|`[^`\n]*`|\w+|./iy;
  let depth = 0,
    match,
    head = '';
  while ((match = lex.exec(text))) {
    const word = match[0];
    if (word === '#[' || word === '##[') {
      const marker = word === '#[' ? /#\[|\]#/g : /##\[|\]##/g;
      marker.lastIndex = lex.lastIndex;
      let nesting = 1;
      while (nesting) {
        const next = marker.exec(text);
        if (!next) throw Error('Unclosed Nimble comment.');
        nesting += next[0][0] === '#' ? 1 : -1;
      }
      lex.lastIndex = marker.lastIndex;
      continue;
    }
    if (word[0] === '#' || /^\s/.test(word)) continue;
    // A semicolon continues at the enclosing statement's indentation. A
    // block (including an inline task or conditional) owns its own semicolons.
    const columnZero = match.index === 0 || text[match.index - 1] === '\n';
    const previous = tokens.at(-1)?.word;
    const inStatement = depth === 0 && head !== '';
    const top = (depth === 0 && columnZero) || (inStatement && previous === ';');
    // Track the initializer's head too: in `let f = proc() = ...` the
    // second '=' opens a body. In `let f: proc() = other` it does not.
    if (top || (inStatement && previous === '=')) head = word;
    if (depth === 0 && word === ':' && !/^(let|var|const)$/.test(head)) head = '';
    if (depth === 0 && word === '=' && /^(proc|func|method|iterator|converter|macro|template)$/.test(head)) {
      head = '';
    }
    let literal;
    if (/^r?"""$/i.test(word)) {
      const end = /"""(?!")/g;
      end.lastIndex = lex.lastIndex;
      const close = end.exec(text);
      if (!close) throw Error('Unclosed Nimble string.');
      literal = text.slice(lex.lastIndex, close.index).replace(/^[ \t]*\n/, '');
      lex.lastIndex = end.lastIndex;
    } else if (word.startsWith('"')) literal = word.slice(1, -1);
    else if (/^r"/i.test(word)) literal = word.slice(2, -1).replaceAll('""', '"');
    tokens.push({ word, literal, top });
    if ('([{'.includes(word)) depth++;
    if (')]}'.includes(word)) depth--;
  }
  return tokens;
}

// A literal prefix is not a value: e.g. "bump" & suffix may name a
// different repository. Require a complete assignment or argument list.
function literalValues(tokens: Token[], i: number, field: string) {
  const list = field !== 'srcDir';
  const array = field === 'installExt';
  if (array && tokens[i]?.word === '@') i++;
  if (field === 'requires' && tokens[i]?.word === ':') i++;
  const close = array ? ']' : list && tokens[i]?.word === '(' ? ')' : null;
  const values = [];
  const unsupported = () => Error(`Unsupported Nimble ${field} expression. Use string literals only.`);
  if (array && tokens[i]?.word !== '[') throw unsupported();
  if (close) i++;
  while (!(array && tokens[i]?.word === ']')) {
    const value = tokens[i++]?.literal;
    if (value === undefined) throw unsupported();
    values.push(value);
    if (!list || tokens[i]?.word !== ',') break;
    i++;
    if (close && tokens[i]?.word === close) break; // trailing comma
  }
  if (close && tokens[i++]?.word !== close) throw unsupported();
  const next = tokens[i];
  if (next && !next.top && next.word !== ';') throw unsupported();
  return values;
}

// Read only literal, top-level declarations. A .nimble file is executable
// NimScript: never run it, its tasks, or custom commands.
export function manifest(text: string) {
  const tokens = manifestTokens(text.replace(/\r\n?/g, '\n'));
  const requires = new Set<string>();
  let dir: string | undefined, extensions: string[] | undefined;
  for (const [i, token] of tokens.entries()) {
    const { word, top } = token;
    if (!top) continue;
    if (/^src_?dir$/i.test(word) && tokens[i + 1]?.word === '=') {
      [dir] = literalValues(tokens, i + 2, 'srcDir');
    }
    if (/^install_?ext$/i.test(word) && tokens[i + 1]?.word === '=') {
      extensions = literalValues(tokens, i + 2, 'installExt').map((ext) =>
        ext.replace(/^\./, '').toLowerCase(),
      );
      if (extensions.some((ext) => !/^[\w+-]+$/.test(ext))) throw Error('Invalid Nimble installExt.');
    }
    if (!/^requires$/i.test(word)) continue;
    for (const value of literalValues(tokens, i + 1, 'requires')) {
      // An escaped comma can hide another requirement in a compiler version.
      if (value.includes('\\')) throw Error('Unsupported Nimble requirement: use unescaped strings.');
      for (const spec of value.split(',')) {
        const name = spec
          .trim()
          .match(/^((?:https:\/\/github\.com\/[\w-]+\/)?\w[\w.-]*)(?=\s|[<>=#@~^!]|$)/)?.[1];
        if (name && packageKey(name) === 'nim') continue;
        // The resolver only tracks names here. Never turn a requested ref into HEAD.
        if (!name || /[#@]/.test(spec)) throw Error(`Unsupported Nimble requirement: ${spec.trim()}`);
        requires.add(name);
      }
    }
  }
  return { dir, requires, extensions };
}
