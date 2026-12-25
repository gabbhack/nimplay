import { maxLines, split, matches } from '../domain/diff.ts';
import type { RunResult } from './runtime.ts';

interface Block {
  pane: DiffPane;
  start: number;
  end: number;
  row: number;
  missing: boolean;
}

interface PaneDiff {
  anchors: number[];
  blocks: Block[];
  removed: Uint8Array | null;
  ranges?: StaticRange[];
  scrollTop?: number | null;
  scrollLeft?: number | null;
}

export interface DiffPane {
  el?: HTMLElement | null;
  stdout?: HTMLElement | null;
  reference?: string | null | undefined;
  result?: Pick<RunResult, 'output' | 'format'> | null;
  highlight?: { disconnect(): void } | null | undefined;
  diff?: PaneDiff | null;
}

export interface DiffControls {
  readonly comments: boolean;
  readonly hide: boolean;
  readonly spaces: boolean;
  readonly sync: boolean;
  changes(total: number, current?: number): void;
}

export function createDiff(panes: DiffPane[], update: () => void, ui: DiffControls) {
  let changes: Block[] = [],
    current = -1;

  const highlights =
    typeof CSS.highlights === 'object' &&
    typeof StaticRange === 'function' &&
    typeof Highlight === 'function' &&
    typeof Highlight.prototype.add === 'function';
  if (highlights) {
    CSS.highlights.set('diff', new Highlight());
    CSS.highlights.set('diff-removed', new Highlight());
  }

  function refreshBase() {
    // The first pane renders before its peers. Redraw it once with the
    // union of their deletions, including when a peer is closed or rerun.
    changes[current]?.pane.stdout?.style.removeProperty('--change');
    current = -1;
    changes = [];
    ui.changes(0);
    if (panes[0]) panes[0].reference = undefined;
    update();
  }

  function clearHighlights(pane: DiffPane) {
    pane.highlight?.disconnect();
    pane.highlight = null;
    if (!pane.diff) return;
    const { removed, ranges } = pane.diff;
    if (ranges)
      for (const range of ranges) CSS.highlights.get(removed ? 'diff' : 'diff-removed')?.delete(range);
    pane.stdout?.classList.remove('diff-lines', 'diff-no-newline');
    pane.stdout?.style.removeProperty('--change');
    pane.diff = null;
    if (removed) refreshBase();
  }

  // Preserve laid-out text and scroll position when toggling dense highlights.
  function plainText(output: HTMLElement, text: string) {
    if (output.childNodes.length !== 1 || output.firstChild?.nodeValue !== text) output.textContent = text;
    return output.firstChild;
  }

  function paint(output: HTMLElement, format: string, display: string, diff: PaneDiff) {
    const { blocks } = diff;
    const base = !diff.removed;
    output.classList.add('diff-lines');
    if (!blocks.length) {
      plainText(output, display);
      return;
    }
    // highlight.ts replaces code tokens as they scroll. Static ranges must only
    // point at stable stdout nodes. Group neighbouring edits on both paths.
    if (highlights && blocks.length > 64 && format === 'run') {
      const node = plainText(output, display);
      const marks = CSS.highlights.get(base ? 'diff-removed' : 'diff');
      if (!node || !marks) return;
      diff.ranges = blocks.map(({ start, end }) => {
        const range = new StaticRange({
          startContainer: node,
          startOffset: start,
          endContainer: node,
          endOffset: end,
        });
        marks.add(range);
        return range;
      });
      return;
    }
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const { start, end, missing } of blocks) {
      if (offset < start) fragment.append(display.slice(offset, start));
      const mark = document.createElement(base && output.tagName !== 'CODE' ? 'del' : 'mark');
      mark.className = base ? 'diff-removed' : missing ? 'diff-missing' : 'diff-added';
      mark.textContent = display.slice(start, end);
      fragment.append(mark);
      offset = end;
    }
    if (offset < display.length) fragment.append(display.slice(offset));
    output.replaceChildren(fragment);
  }

  function renderDiff(pane: DiffPane, reference: string | null) {
    if (!pane.result || !pane.stdout) return;
    const { output, format } = pane.result;
    const first = reference === null;
    const peers =
      first && pane === panes[0]
        ? panes.slice(1).flatMap((p) => (p.diff && p.reference === output ? [p.diff] : []))
        : [];
    if (first && !peers.length) {
      plainText(pane.stdout, output);
      return;
    }
    const lines = split(output, format, ui.comments),
      base = first ? lines : split(reference, format, ui.comments);
    if (Math.max(base.length, lines.length) > maxLines) {
      const note = document.createElement('div');
      note.className = 'diff-note';
      note.textContent = `Diff unavailable: more than ${maxLines} lines.`;
      pane.stdout.replaceChildren(note, output);
      return;
    }
    const anchors: number[] = [],
      blocks: Block[] = [],
      removed = first ? null : new Uint8Array(base.length);
    pane.diff = { anchors, blocks, removed };
    let display = '',
      block: Block | undefined,
      separator = false;
    function row(line: string | undefined, anchor: number, changed: boolean) {
      if (!changed) {
        block = undefined;
        if (ui.hide) return;
      }
      if (separator) display += '\n';
      if (changed && !block) {
        block = {
          pane,
          start: display.length,
          end: display.length,
          row: anchors.length,
          missing: line === undefined,
        };
        blocks.push(block);
      }
      anchors.push(anchor);
      const value =
        line === undefined ? 'Missing line' : changed && /^\r?\n$/.test(line) ? 'Empty line\n' : line;
      display += value;
      separator = !value.endsWith('\n');
      if (block) block.end = display.length - (separator ? 0 : 1);
    }

    if (!removed) {
      changes = peers.flatMap((peer) => peer.blocks);
      ui.changes(changes.length);
      lines.forEach((line, i) =>
        row(
          line,
          i,
          peers.some((p) => p.removed?.[i]),
        ),
      );
    } else {
      let i = 0,
        j = 0;
      for (const [end, stop] of matches(base, lines, ui.spaces)) {
        removed.fill(1, i, end);
        while (i < end || j < stop) {
          // Insertions lie just before the next shared line in the reference.
          row(j < stop ? lines[j++] : undefined, i < end ? i++ : end - 0.5, true);
        }
        if (j < lines.length) row(lines[j++], i++, false);
      }
      refreshBase();
    }
    if (block && output && !output.endsWith('\n')) pane.stdout.classList.add('diff-no-newline');
    paint(pane.stdout, format, display, pane.diff);
  }

  // Diff uses unwrapped rows. Measure the actual line height and offset since
  // diagnostics and toolbars above stdout may differ between panes.
  function viewport(pane: DiffPane) {
    const root = pane.el?.querySelector('.output');
    if (!root || !pane.stdout || !pane.diff?.anchors.length) return;
    const box = pane.stdout.getBoundingClientRect();
    const top = root.scrollTop + box.top - root.getBoundingClientRect().top;
    return { root, top, height: box.height / pane.diff.anchors.length };
  }

  function align(source: DiffPane, jump?: number) {
    const view = viewport(source);
    if (!view?.height || !source.diff) return;
    const { root, top, height } = view;
    const position = jump ?? (root.scrollTop - top) / height;
    const row = Math.min(source.diff.anchors.length - 1, Math.max(0, Math.floor(position)));
    const anchor = source.diff.anchors[row];
    if (anchor === undefined) return;
    for (const pane of panes) {
      if (!pane.diff?.anchors.length) continue;
      if (pane === source ? jump === undefined : !ui.sync) continue;
      const target = viewport(pane);
      if (!target) continue;
      const { anchors } = pane.diff;
      const index = pane === source ? row : anchors.findIndex((value) => value >= anchor);
      const line = index < 0 ? anchors.length : index;
      const offset = jump === undefined ? position - row : -1;
      target.root.scrollTop = target.top + (line + offset) * target.height;
      target.root.scrollLeft = jump === undefined ? root.scrollLeft : 0;
      pane.diff.scrollTop = target.root.scrollTop;
      pane.diff.scrollLeft = target.root.scrollLeft;
    }
  }

  function advance() {
    if (!changes.length) return;
    changes[current]?.pane.stdout?.style.removeProperty('--change');
    current = (current + 1) % changes.length;
    const change = changes[current];
    if (!change) return;
    const { pane, row } = change;
    pane.stdout?.style.setProperty('--change', `${row}lh`);
    pane.el?.scrollIntoView({ block: 'nearest' });
    align(pane, row);
    ui.changes(changes.length, current + 1);
  }

  function redraw() {
    for (const pane of panes) if (pane.reference != null) pane.reference = undefined;
    update();
  }

  function scroll({ target }: Event) {
    if (!ui.sync || !(target instanceof Element) || !target.matches('.output')) return;
    const pane = panes.find((p) => p.el?.contains(target));
    if (!pane?.diff?.anchors.length) return;
    // Consume a programmatic scroll once, even if the user later returns here.
    const { scrollTop, scrollLeft } = pane.diff;
    pane.diff.scrollTop = pane.diff.scrollLeft = null;
    if (target.scrollTop !== scrollTop || target.scrollLeft !== scrollLeft) align(pane);
  }
  return { clearHighlights, renderDiff, advance, scroll, redraw };
}
