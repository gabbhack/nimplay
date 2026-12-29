import { maxLength } from '../domain/project.ts';
import { registerElement } from './element.ts';
import { normalizeSource } from './source.ts';

export interface Block {
  pre: HTMLPreElement;
  source: string;
  version: string;
  editable: boolean;
  theme: 'auto' | 'light' | 'dark';
  stdin: string;
  example?: string;
  expected?: string;
  error?: string;
}

interface Controls {
  host: HTMLElement;
  destroy(): void;
}

// A clone inherits attributes but not its controller. Scope the marker to this page.
const editMarker = 'data-nimplay-edit-' + Math.random().toString(36).slice(2);

export function hideForEdit(pre: HTMLPreElement) {
  if (pre.hidden) return;
  pre.setAttribute(editMarker, '');
  pre.setAttribute('hidden', 'hidden');
}

export function restoreAfterEdit(pre: HTMLPreElement) {
  if (!pre.hasAttribute(editMarker)) return;
  pre.removeAttribute(editMarker);
  if (pre.getAttribute('hidden') === 'hidden') pre.hidden = false;
}

const excluded =
  '[data-nimplay-ignore], [inert], [contenteditable]:not([contenteditable=false i]), nim-play-controls';
const unsupported = [
  'mode',
  'flags',
  'packages',
  'wasm',
  'src',
  'exercise',
  'data-exercise',
  'data-artifacts',
];
const numbered = '.ln, .lnt, .lineno, .linenos, .line-number, .line-numbers, [class*="codeLineNumber"]';

function nimLanguage(pre: HTMLPreElement, code: Element) {
  const markers = [pre, code];
  const wrapper = pre.parentElement;
  if (wrapper?.matches('div, figure')) {
    markers.push(wrapper);
    if (wrapper.matches('div.highlight') && wrapper.parentElement?.matches('div'))
      markers.push(wrapper.parentElement);
  }
  let nim = false;
  for (const element of markers) {
    const languages = [...element.classList]
      .filter((c) => /^lang(uage)?-/i.test(c))
      .map((c) => c.slice(c.indexOf('-') + 1));
    const data = element.getAttribute('data-lang');
    if (data !== null) languages.push(data);
    if (languages.length === 0) continue;
    if (languages.some((lang) => lang.toLowerCase() !== 'nim')) return false;
    if (element !== code && element !== pre && element.querySelectorAll('pre').length !== 1) return false;
    nim = true;
  }
  return nim;
}

// Only one code island may supply the source. Whitespace outside it is layout.
function extractSource(pre: HTMLPreElement, explicit: boolean) {
  const codes = pre.querySelectorAll('code');
  const code = codes[0];
  if (codes.length > 1 || (!explicit && (!code || code.parentElement !== pre || !nimLanguage(pre, code))))
    return;
  const source = code ?? pre;
  const parts: string[] = [];
  const nodes = document.createTreeWalker(pre, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    if (node instanceof Element) {
      if (node.matches(excluded + ', [hidden], ' + numbered)) return;
      if (node === code || node instanceof HTMLSpanElement) {
        if (node.matches('[aria-hidden=true], .line-numbers-rows') && node.textContent) return;
      } else if (node instanceof HTMLBRElement && source.contains(node)) parts.push('\n');
      else return;
    } else if (source.contains(node)) parts.push(node.textContent ?? '');
    else if (node.textContent?.trim()) return;
  }
  return normalizeSource(parts.join(''));
}

export function snapshot(
  pre: HTMLPreElement,
  version: string,
  observer?: MutationObserver,
): Block | undefined {
  const editing = pre.hasAttribute(editMarker) && pre.getAttribute('hidden') === 'hidden';
  if (pre.closest(excluded) || pre.parentElement?.closest('[hidden], pre') || (pre.hidden && !editing))
    return;
  const element = pre.closest('nim-play');
  if (
    element &&
    (pre.parentElement !== element ||
      element.parentElement?.closest('nim-play') ||
      element.querySelectorAll('pre').length !== 1)
  )
    return;
  const theme = element?.getAttribute('theme') ?? 'auto';
  const block: Block = {
    pre,
    version: element?.getAttribute('version') ?? version,
    editable: !element || element.hasAttribute('editable'),
    theme: 'auto',
    source: '',
    stdin: '',
  };
  const example = pre.getAttribute('data-nim-example');
  if (example !== null) block.example = example;
  if (theme === 'light' || theme === 'dark' || theme === 'auto') block.theme = theme;
  else block.error = 'Unsupported theme.';
  if (unsupported.some((key) => element?.hasAttribute(key) || pre.hasAttribute(key)))
    block.error = 'Unsupported NimPlay configuration.';
  for (const key of ['stdin', 'expected'] as const) {
    const templates = element?.querySelectorAll(`:scope > template[data-${key}]`);
    if (!templates?.length) continue;
    const template = templates[0];
    if (
      templates.length !== 1 ||
      !(template instanceof HTMLTemplateElement) ||
      template.matches('[data-stdin][data-expected]')
    )
      return;
    const fragment = template.content;
    observer?.observe(fragment, { characterData: true, childList: true, subtree: true });
    const name = key === 'stdin' ? 'Standard input' : 'Expected output';
    if ([...fragment.childNodes].some((node) => node.nodeType !== Node.TEXT_NODE))
      block.error = name + ' must contain text only.';
    block[key] = fragment.textContent;
    if (block[key].length > maxLength) block.error = name + ' exceeds the length limit.';
  }
  try {
    const source = extractSource(pre, !!element);
    if (source === undefined) return;
    block.source = source;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    block.error = error.message;
  }
  return block;
}

function unchanged(a: Block, b: Block) {
  return (
    a.source === b.source &&
    a.version === b.version &&
    a.editable === b.editable &&
    a.theme === b.theme &&
    a.stdin === b.stdin &&
    a.example === b.example &&
    a.expected === b.expected &&
    a.error === b.error
  );
}

const inherited = ['data-nimplay-ignore', 'contenteditable', 'inert', 'hidden'];

function affectsBlocks(record: MutationRecord) {
  const { target, attributeName } = record;
  // Observed template contents live in separate document fragments.
  if (target.getRootNode() instanceof DocumentFragment) return true;
  const element = target instanceof Element ? target : target.parentElement;
  if (element?.closest('pre, nim-play')) return true;
  if (attributeName && element) {
    if (inherited.includes(attributeName)) return !!element.querySelector('pre');
    // Language markers can also live on a highlighter wrapper.
    return (
      (attributeName === 'class' || attributeName === 'data-lang') &&
      element.matches('div, figure') &&
      !!element.querySelector(':scope > pre, :scope > div.highlight > pre')
    );
  }
  if (record.type !== 'childList') return false;
  // A sibling inserted between a listing and its controls breaks adjacency.
  if (record.previousSibling instanceof HTMLPreElement) return true;
  for (const nodes of [record.addedNodes, record.removedNodes]) {
    for (const node of nodes) {
      if (
        node instanceof Element &&
        (node.matches('pre, nim-play-controls') || node.querySelector('pre, nim-play-controls'))
      )
        return true;
    }
  }
  return false;
}

export function observeBlocks(auto: boolean, attach: (block: Block) => Controls, defaultVersion: string) {
  const registry = new Map<HTMLPreElement, { block: Block; controls: Controls }>();
  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    queueMicrotask(reconcile);
  }

  const explicit = registerElement(schedule);
  const observer = new MutationObserver((records) => {
    if (!pending && records.some(affectsBlocks)) schedule();
  });
  function reconcile() {
    pending = false;
    // Drop old template fragments and ignore our own control insertions.
    observer.disconnect();
    const seen = new Set<HTMLPreElement>();
    function visit(pre: HTMLPreElement) {
      const current = registry.get(pre);
      if (!current) restoreAfterEdit(pre);
      const block = snapshot(pre, defaultVersion, observer);
      if (!block) return;
      seen.add(pre);
      if (current && unchanged(current.block, block)) {
        const { host } = current.controls;
        if (pre.nextSibling !== host) pre.after(host);
        return;
      }
      current?.controls.destroy();
      registry.set(pre, { block, controls: attach(block) });
    }
    if (explicit) {
      for (const pre of document.querySelectorAll<HTMLPreElement>('nim-play > pre')) visit(pre);
    }
    if (auto) {
      for (const pre of document.querySelectorAll('pre')) {
        if (!pre.closest('nim-play')) visit(pre);
      }
    }
    for (const [pre, { controls }] of registry) {
      if (seen.has(pre)) continue;
      controls.destroy();
      registry.delete(pre);
    }
    observer.observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: [
        'class',
        'data-lang',
        ...inherited,
        'aria-hidden',
        'editable',
        'version',
        'theme',
        'data-stdin',
        'data-expected',
        'data-nim-example',
        ...unsupported,
      ],
    });
  }
  reconcile();
  return reconcile;
}
