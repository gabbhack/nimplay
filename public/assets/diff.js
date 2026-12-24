import { maxLines, split, matches } from '../../web/src/domain/diff.ts';
const diff = document.querySelector('#diff');
let panes, update, next, sync, hide, spaces, comments;
let changes = [], current = -1;

const highlights = CSS.highlights && window.StaticRange && window.Highlight?.prototype.add;
if (highlights) {
  CSS.highlights.set('diff', new Highlight());
  CSS.highlights.set('diff-removed', new Highlight());
}

function refreshBase() {
  // app.js renders the first pane before its peers. Redraw it once with the
  // union of their deletions, including when a peer is closed or rerun.
  changes[current]?.pane.stdout.style.removeProperty('--change');
  current = -1;
  changes = [];
  next.disabled = true;
  next.textContent = 'Next change';
  panes[0].reference = undefined;
  update();
}

export function clearHighlights(pane) {
  pane.highlight?.disconnect();
  pane.highlight = null;
  if (!pane.diff) return;
  const { removed, ranges } = pane.diff;
  if (ranges) for (const range of ranges) CSS.highlights.get(removed ? 'diff' : 'diff-removed').delete(range);
  pane.stdout.classList.remove('diff-lines', 'diff-no-newline');
  pane.stdout.style.removeProperty('--change');
  pane.diff = null;
  if (removed) refreshBase();
}

// Preserve laid-out text and scroll position when toggling dense highlights.
function plainText(output, text) {
  if (output.childNodes.length !== 1 || output.firstChild.data !== text) output.textContent = text;
  return output.firstChild;
}

function paint(pane, display, blocks) {
  const output = pane.stdout, base = !pane.diff.removed;
  output.classList.add('diff-lines');
  if (!blocks.length) return plainText(output, display);
  // highlight.js replaces code tokens as they scroll. Static ranges must only
  // point at stable stdout nodes. Group neighbouring edits on both paths.
  if (highlights && blocks.length > 64 && pane.result.format === 'run') {
    const node = plainText(output, display);
    const marks = CSS.highlights.get(base ? 'diff-removed' : 'diff');
    pane.diff.ranges = blocks.map(({ start, end }) => {
      const range = new StaticRange({ startContainer: node, startOffset: start, endContainer: node, endOffset: end });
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

export function renderDiff(pane, reference) {
  const { output, format } = pane.result;
  const first = reference === null;
  const peers = first && pane === panes[0] ? panes.slice(1).filter(p => p.diff && p.reference === output) : [];
  if (first && !peers.length) return plainText(pane.stdout, output);
  const lines = split(output, format, comments.checked), base = first ? lines : split(reference, format, comments.checked);
  if (Math.max(base.length, lines.length) > maxLines) {
    const note = document.createElement('div');
    note.className = 'diff-note';
    note.textContent = `Diff unavailable: more than ${maxLines} lines.`;
    pane.stdout.replaceChildren(note, output);
    return;
  }
  const anchors = [], blocks = [], removed = first ? null : new Uint8Array(base.length);
  pane.diff = { anchors, blocks, removed };
  let display = '', block, separator = false;
  function row(line, anchor, changed) {
    if (!changed) {
      block = null;
      if (hide.checked) return;
    }
    if (separator) display += '\n';
    if (changed && !block) {
      block = { pane, start: display.length, row: anchors.length, missing: line === undefined };
      blocks.push(block);
    }
    anchors.push(anchor);
    const value = line === undefined ? 'Missing line' : changed && /^\r?\n$/.test(line) ? 'Empty line\n' : line;
    display += value;
    separator = !value.endsWith('\n');
    if (changed) block.end = display.length - (separator ? 0 : 1);
  }

  if (first) {
    changes = peers.flatMap(peer => peer.diff.blocks);
    next.disabled = !changes.length;
    lines.forEach((line, i) => row(line, i, peers.some(p => p.diff.removed[i])));
  } else {
    let i = 0, j = 0;
    for (const [end, stop] of matches(base, lines, spaces.checked)) {
      removed.fill(1, i, end);
      while (i < end || j < stop) {
        // Insertions lie just before the next shared line in the reference.
        row(j < stop ? lines[j++] : undefined, i < end ? i++ : end - .5, true);
      }
      if (j < lines.length) row(lines[j++], i++, false);
    }
    refreshBase();
  }
  if (block && output && !output.endsWith('\n')) pane.stdout.classList.add('diff-no-newline');
  paint(pane, display, blocks);
}

// Diff uses unwrapped rows. Measure the actual line height and offset since
// diagnostics and toolbars above stdout may differ between panes.
function viewport(pane) {
  const root = pane.el.querySelector('.output');
  const box = pane.stdout.getBoundingClientRect();
  const top = root.scrollTop + box.top - root.getBoundingClientRect().top;
  return { root, top, height: box.height / pane.diff.anchors.length };
}

function align(source, jump) {
  const { root, top, height } = viewport(source);
  if (!height) return;
  const position = jump ?? (root.scrollTop - top) / height;
  const row = Math.min(source.diff.anchors.length - 1, Math.max(0, Math.floor(position)));
  const anchor = source.diff.anchors[row];
  for (const pane of panes) {
    if (!pane.diff?.anchors.length) continue;
    if (pane === source ? jump === undefined : !sync.checked) continue;
    const target = viewport(pane);
    const { anchors } = pane.diff;
    const index = pane === source ? row : anchors.findIndex(value => value >= anchor);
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
  changes[current]?.pane.stdout.style.removeProperty('--change');
  current = (current + 1) % changes.length;
  const { pane, row } = changes[current];
  pane.stdout.style.setProperty('--change', row + 'lh');
  pane.el.scrollIntoView({ block: 'nearest' });
  align(pane, row);
  next.textContent = `Next change · ${current + 1}/${changes.length}`;
}

export function initDiff(list, redraw) {
  panes = list;
  update = redraw;
  const tools = document.createElement('div');
  tools.id = 'diff-tools';
  tools.innerHTML = `
    <button id="diff-next" disabled>Next change</button>
    <label><input id="diff-sync" type="checkbox" checked>Sync scroll</label>
    <label><input id="diff-hide" type="checkbox">Hide common</label>
    <label><input id="diff-spaces" type="checkbox">Ignore whitespace</label>
    <label><input id="diff-comments" type="checkbox">Ignore compiler comments</label>`;
  diff.closest('.toolbar').after(tools);
  [next, sync, hide, spaces, comments] = tools.querySelectorAll('button, input');
  next.onclick = advance;
  tools.onchange = event => {
    if (event.target === sync) return;
    for (const pane of panes) if (pane.reference != null) pane.reference = undefined;
    update();
  };
  document.querySelector('#panes').addEventListener('scroll', ({ target }) => {
    if (!sync.checked || !target.matches('.output')) return;
    const pane = panes.find(p => p.el.contains(target));
    if (!pane?.diff?.anchors.length) return;
    // Consume a programmatic scroll once, even if the user later returns here.
    const { scrollTop, scrollLeft } = pane.diff;
    pane.diff.scrollTop = pane.diff.scrollLeft = null;
    if (target.scrollTop !== scrollTop || target.scrollLeft !== scrollLeft) align(pane);
  }, true);
}
