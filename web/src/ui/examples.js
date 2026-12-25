import { jspi, smp } from '../application/run-job.ts';
import { groups } from '../examples/index.js';

const items = groups.flatMap((group) => group.items);
export const examples = Object.fromEntries(items.map((item) => [item.id, item.source]));

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

// Lesson Markdown supports paragraphs, **bold** and `code`. HTML stays text.
function markdown(text) {
  return text.split(/\n\n+/).map((paragraph) => {
    const p = document.createElement('p');
    paragraph.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).forEach((token, i) => {
      if (i % 2 === 0) p.append(token);
      else if (token[0] === '`') p.append(element('code', token.slice(1, -1)));
      else p.append(element('strong', token.slice(2, -2)));
    });
    return p;
  });
}

let button, notes;
export function clearLesson() {
  if (notes) button.hidden = notes.hidden = true;
}

export function initExamples(load, compilers) {
  const select = document.querySelector('#examples');
  for (const { label, engine, items } of groups) {
    const group = label ? document.createElement('optgroup') : select;
    if (label) {
      group.label = label;
      if (engine) group.dataset.engine = engine;
      select.append(group);
    }
    for (const item of items) {
      const option = new Option(item.title, item.id);
      if (item.runtime) option.dataset.runtime = item.runtime;
      if (item.formats) option.dataset.formats = item.formats;
      if (compilers && item.selected) {
        option.disabled = item.selected.some(
          ({ id, format, linux }) =>
            !compilers.some(
              (c) =>
                c.id === id &&
                (!linux || (jspi && c.supportsLinux)) &&
                (format === 'run' || c.formats.includes(format)),
            ),
        );
      }
      group.append(option);
    }
  }

  button = element('button', 'Lesson');
  button.id = 'lesson-toggle';
  button.setAttribute('aria-controls', 'lesson');
  select.closest('.picker').after(button);
  notes = document.createElement('aside');
  notes.id = 'lesson';
  notes.tabIndex = 0;
  notes.setAttribute('aria-labelledby', 'lesson-title');
  select.closest('.toolbar').after(notes);
  clearLesson();

  function expand(open) {
    notes.hidden = !open;
    button.setAttribute('aria-expanded', open);
  }
  button.onclick = () => expand(notes.hidden);

  select.addEventListener(
    'change',
    async (event) => {
      const item = items.find((item) => item.id === select.value);
      if (!item?.description) return clearLesson();
      const { source, modules = [], packages = [], flags = '', selected } = item;
      if (selected) {
        // Only quick examples should reach the main.nim change handler.
        event.stopImmediatePropagation();
        select.value = '';
        // Threaded lessons also run on hosts without cross-origin isolation.
        // Adapt only the example, never a saved project or an explicit link.
        const panes = selected.map((pane) =>
          !smp && pane.linux?.mode === 'smp' ? { ...pane, linux: { ...pane.linux, mode: 'threads' } } : pane,
        );
        if ((await load({ source, modules, packages, flags, selected: panes })) === false) return;
      }
      const heading = element('h2', item.title);
      heading.id = 'lesson-title';
      notes.replaceChildren(heading);
      if (selected) {
        const settings = selected.map(({ id, linux }) => {
          const name = compilers?.find((c) => c.id === id)?.name || id;
          return linux ? `${name} (Linux ARM64)` : name;
        });
        if (flags) settings.push(flags);
        if (packages.length) settings.push('Packages: ' + packages.join(', '));
        notes.append(element('small', settings.join(' · ')));
      }
      notes.append(
        ...markdown(item.description),
        element('h3', 'Expected output'),
        element('pre', item.expected),
        ...markdown('**Try it** ' + item.task),
      );
      notes.scrollTop = 0;
      button.hidden = false;
      expand(!!selected);
    },
    true,
  );
}
