const $ = (selector) => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const root = document.documentElement;
export const embedded = params.get('embed') === '1';

function setTheme(theme) {
  const light = theme === 'light';
  root.dataset.theme = light ? 'light' : 'dark';
  $('meta[name=theme-color]').content = light ? '#f5f7fa' : '#1a1c20';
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
  const brand = $('.brand');
  brand.target = '_blank';
  brand.rel = 'noopener';
  brand.title = 'Open this example in NimPlay';
}

export function initCommands({ navigation, format, share, copy, notice, view, signal }) {
  const dialog = $('#command-palette'),
    search = $('#command-search'),
    list = $('#command-list');
  const trigger = $('#commands');
  let active;
  if (embedded) {
    $('.brand').onclick = async (event) => {
      event.preventDefault();
      const tab = window.open();
      if (!tab) return notice('Allow popups or use Share to copy a link.');
      tab.opener = null;
      try {
        tab.location.replace(await share());
      } catch (error) {
        tab.close();
        notice(error.message);
      }
    };
  }
  function toggleTheme() {
    setTheme(root.dataset.theme === 'light' ? 'dark' : 'light');
    if (!embedded) {
      try {
        localStorage.setItem('nimplay:theme', root.dataset.theme);
      } catch {
        /* For this page only. */
      }
    }
  }
  async function embed() {
    try {
      const url = new URL(await share());
      url.search = new URLSearchParams({ embed: '1', theme: root.dataset.theme });
      const src = url.href.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
      await copy(
        `<iframe title="Nim Playground" src="${src}" width="100%" height="600" loading="lazy"></iframe>`,
        'Embed code copied',
      );
    } catch (error) {
      notice(error.message);
    }
  }

  function select(index) {
    const count = list.children.length;
    if (!count) return;
    if (active) active.ariaSelected = 'false';
    active = list.children[(index + count) % count];
    active.ariaSelected = 'true';
    search.setAttribute('aria-activedescendant', active.id);
    active.scrollIntoView({ block: 'nearest' });
  }

  function filter() {
    const query = search.value.toLowerCase().trim();
    list.replaceChildren();
    active = null;
    search.removeAttribute('aria-activedescendant');
    const actions = [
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
      const button = typeof action === 'string' && $(action);
      if (button && (button.disabled || (embedded && action === '#projects'))) continue;
      const option = document.createElement('div');
      option.id = 'command-' + list.children.length;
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
        else action();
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
      select(Array.prototype.indexOf.call(list.children, active) + (event.key === 'ArrowDown' ? 1 : -1));
    } else return;
    event.preventDefault();
  };
  dialog.querySelector('button').onclick = () => dialog.close();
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
      if (event.repeat || event.altKey || $('dialog[open]')) return;
      if ((event.ctrlKey || event.metaKey) && event.code === 'KeyK') trigger.click();
      else if (event.key === 'F12') navigation.definition();
      else return;
      event.preventDefault();
      event.stopPropagation();
    },
    { capture: true, signal },
  );
}
