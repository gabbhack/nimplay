import { element as $ } from './dom.ts';
import type { initNavigation } from './navigation.ts';

interface Commands {
  navigation: ReturnType<typeof initNavigation>;
  format: () => Promise<void>;
  share: () => Promise<string>;
  copy: (text: string, message: string) => Promise<void>;
  notice: (message: string) => void;
  view: (name: 'editor') => void;
  signal: AbortSignal;
}
type Action = [string, string | (() => void | Promise<void>), string?];

const params = new URLSearchParams(location.search);
const root = document.documentElement;
export const embedded = params.get('embed') === '1';

function setTheme(theme: string | null) {
  const light = theme === 'light';
  root.dataset.theme = light ? 'light' : 'dark';
  $('meta[name=theme-color]', HTMLMetaElement).content = light ? '#f5f7fa' : '#1a1c20';
}

let theme = params.get('theme');
if (!theme && !embedded) {
  try {
    theme = localStorage.getItem('nimplay:theme');
  } catch {
    /* Storage is optional. */
  }
}
setTheme(theme);
if (embedded) {
  root.dataset.embed = '';
  const brand = $('.brand', HTMLAnchorElement);
  brand.target = '_blank';
  brand.rel = 'noopener';
  brand.title = 'Open this example in NimPlay';
}

export function initEmbed({ share, notice, signal }: Pick<Commands, 'share' | 'notice' | 'signal'>) {
  async function openExample(event: Event) {
    event.preventDefault();
    const tab = window.open();
    if (!tab) {
      notice('Allow popups or use Share to copy a link.');
      return;
    }
    tab.opener = null;
    try {
      tab.location.replace(await share());
    } catch (error) {
      tab.close();
      notice(error instanceof Error ? error.message : String(error));
    }
  }
  $('.brand').addEventListener('click', (event) => void openExample(event), { signal });
}

export function initCommands({ navigation, format, share, copy, notice, view, signal }: Commands) {
  const dialog = $('#command-palette', HTMLDialogElement),
    search = $('#command-search', HTMLInputElement),
    list = $('#command-list');
  const trigger = $('#commands', HTMLButtonElement);
  let active: HTMLElement | null = null;
  function toggleTheme() {
    const next = root.dataset.theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    if (!embedded) {
      try {
        localStorage.setItem('nimplay:theme', next);
      } catch {
        /* For this page only. */
      }
    }
  }
  async function embed() {
    try {
      const url = new URL(await share());
      url.search = new URLSearchParams({ embed: '1', theme: root.dataset.theme ?? 'dark' }).toString();
      const src = url.href.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
      await copy(
        `<iframe title="Nim Playground" src="${src}" width="100%" height="600" loading="lazy"></iframe>`,
        'Embed code copied',
      );
    } catch (error) {
      notice(error instanceof Error ? error.message : String(error));
    }
  }

  function select(index: number) {
    const count = list.children.length;
    if (!count) return;
    if (active) active.ariaSelected = 'false';
    const option = list.children[(index + count) % count];
    if (!(option instanceof HTMLElement)) return;
    active = option;
    active.ariaSelected = 'true';
    search.setAttribute('aria-activedescendant', active.id);
    active.scrollIntoView({ block: 'nearest' });
  }

  function filter() {
    const query = search.value.toLowerCase().trim();
    list.replaceChildren();
    active = null;
    search.removeAttribute('aria-activedescendant');
    const actions: Action[] = [
      ['Go to definition', navigation.definition, 'F12'],
      ['Module dependency graph', navigation.graph],
      ['Browse standard library', navigation.stdlib],
      ['Format current file', format, 'Shift Alt F'],
      ['Find regression', '#regression'],
      ['Duplicate first pane', '.duplicate'],
      ['Compare compilers', '#compare'],
      ['Compiler flags', '#flags'],
      [
        'Program input and test cases',
        () => {
          view('editor');
          $('#input').click();
        },
      ],
      ['New file', '#add-file'],
      ['Local projects and imports', '#projects'],
      ['Manage packages', '#packages'],
      ['Compilers and offline mode', '#manage'],
      ['Share link', '#share'],
      ['Copy embed code', embed],
      [root.dataset.theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme', toggleTheme],
      [$('#run span').textContent, '#run', 'Ctrl Enter'],
    ];
    for (const [label, action, shortcut] of actions) {
      if (!label.toLowerCase().includes(query)) continue;
      const button = typeof action === 'string' && $(action, HTMLButtonElement);
      if (button && (button.disabled || (embedded && action === '#projects'))) continue;
      const option = document.createElement('div');
      option.id = `command-${list.children.length}`;
      option.setAttribute('role', 'option');
      option.textContent = label;
      if (shortcut) {
        const key = document.createElement('kbd');
        key.textContent = shortcut;
        option.append(key);
      }
      option.onclick = () => {
        dialog.close();
        if (button) button.click();
        else if (typeof action === 'function') void action();
      };
      list.append(option);
    }
    $('#no-command').hidden = !!list.children.length;
    select(0);
  }

  search.oninput = filter;
  search.onkeydown = (event) => {
    if (!active) return;
    if (event.key === 'Enter') active.click();
    else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      select([...list.children].indexOf(active) + (event.key === 'ArrowDown' ? 1 : -1));
    } else return;
    event.preventDefault();
  };
  $('button', HTMLElement, dialog).onclick = () => dialog.close();
  trigger.disabled = false;
  trigger.onclick = () => {
    search.value = '';
    dialog.showModal();
    search.focus();
    filter();
  };
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.repeat || event.altKey || document.querySelector('dialog[open]')) return;
      if ((event.ctrlKey || event.metaKey) && event.code === 'KeyK') trigger.click();
      else if (event.key === 'F12') navigation.definition();
      else return;
      event.preventDefault();
      event.stopPropagation();
    },
    { capture: true, signal },
  );
}
