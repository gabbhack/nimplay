<script module lang="ts">
  import { SvelteMap } from 'svelte/reactivity';
  import * as Effect from 'effect/Effect';
  import { runtime } from '../application/runtime.ts';
  import { changePackage, initialPackages, loadRegistry } from '../application/packages.ts';
  import {
    canonicalSelection,
    projectGraph,
    matchesRef,
    mismatch,
    type PackageEntry,
    type InstalledGraph,
    type Registry,
    type Pins,
    type Roots,
  } from '../domain/packages.ts';
  import { packageLimit, validateLocks } from '../domain/selection.ts';

  const limitMessage = `More than ${packageLimit} packages including unresolved pins. Omit a package to use this selection.`;
  const label = (name: string, ref?: string) => (ref ? `${name}@${ref}` : name);

  let stored = $state.raw<InstalledGraph>(new Map());
  let temporary = $state.raw<InstalledGraph>(new Map());
  const installed = $derived(new Map([...temporary, ...stored]));
  let index = $state.raw<Registry>();
  let roots = $state.raw<Roots>(new Map());
  let locks = $state.raw<Pins>(new Map());
  let labels = $state.raw(new Map<string, string>());
  let conflict = $state('');
  let ready = $state(false);
  let changed: () => void;
  let resetDialog: () => void;
  const graph = $derived(projectGraph(installed, roots, locks, !!index));
  const badge = $derived.by(() => {
    const absent = [...roots.keys()].filter(
      (name) =>
        !installed.has(name) || (!locks.has(name) && !matchesRef(installed.get(name), roots.get(name))),
    );
    const conflicts = [...installed.values()]
      .filter((pkg) => locks.has(pkg.name) && pkg.sha !== locks.get(pkg.name))
      .map((pkg) => pkg.name);
    if (
      !conflict &&
      !graph.overLimit &&
      !absent.length &&
      !conflicts.length &&
      graph.active.length > graph.mounted.length
    ) {
      return { text: 'Unresolved', title: 'Open Packages to resolve package revisions.', unresolved: 1 };
    }
    const text = conflict
      ? 'Conflict'
      : graph.overLimit
        ? 'Over limit'
        : conflicts.length
          ? `${conflicts.length} mismatch${conflicts.length > 1 ? 'es' : ''}`
          : absent.length
            ? `${absent.length} missing`
            : graph.active.length || '';
    const title =
      conflict ||
      (graph.overLimit
        ? limitMessage
        : [
            conflicts.length && `Revision mismatch: ${conflicts.join(', ')}`,
            absent.length &&
              `Not downloaded: ${absent.map((name) => label(name, roots.get(name))).join(', ')}`,
          ]
            .filter(Boolean)
            .join('\n') || 'Manage Nim packages');
    return { text, title, unresolved: conflict ? 1 : absent.length + conflicts.length };
  });

  export const packageButton = {
    get disabled() {
      return !ready;
    },
    get hidden() {
      return roots.size === 0;
    },
    get text() {
      return String(badge.text);
    },
    get title() {
      return badge.title;
    },
  };

  export async function initPackages(onChange: () => void) {
    changed = onChange;
    stored = await runtime.runPromise(initialPackages);
    ready = true;
  }

  function resolveSelection() {
    conflict = '';
    if (index) {
      try {
        ({ roots, locks, labels } = canonicalSelection(index, roots, locks));
      } catch (e) {
        conflict = (e as Error).message;
      }
    }
    if (!conflict) locks = graph.pins;
    return badge.unresolved;
  }

  // Opening a link must never fetch, replace or delete package sources.
  export function selectPackages(specs?: string[] | null, revisions = {}) {
    locks = new SvelteMap(Object.entries(validateLocks(revisions)));
    resetDialog();
    labels = new SvelteMap();
    roots = specs
      ? new Map(
          specs.map((spec) => {
            const [name, ref] = spec.split('@');
            return [name!, ref];
          }),
        )
      : new Map([...installed.values()].filter((pkg) => pkg.direct).map((pkg) => [pkg.name, pkg.ref]));
    return resolveSelection();
  }

  export function packageNames() {
    return [...roots].map(([name, ref]) => label(name, ref));
  }
  export function packageLocks() {
    return Object.fromEntries(locks);
  }
  export function packageSnapshot() {
    return conflict ? [] : graph.mounted;
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';

  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;
  let list: HTMLDivElement;
  const registryRequest = new AbortController();
  let request = $state.raw<AbortController>();
  let loading = $state(false);
  let error = $state('');
  let transfer = $state('');
  let search = $state('');
  let retryRemoval = $state<string>();
  let retry = $state<() => void>();

  onMount(() => {
    resetDialog = () => {
      request?.abort();
      dialog.close();
      error = search = '';
      retry = retryRemoval = undefined;
    };
    return () => {
      request?.abort();
      registryRequest.abort();
    };
  });

  export function open() {
    dialog.showModal();
    input.select();
    void load();
  }

  async function load() {
    if (index || loading) return;
    loading = true;
    error = '';
    try {
      const signal = AbortSignal.any([registryRequest.signal, AbortSignal.timeout(30000)]);
      index = await runtime.runPromise(loadRegistry, { signal });
      const original = locks;
      resolveSelection();
      if (
        conflict ||
        labels.size ||
        original.size !== locks.size ||
        [...original].some(([name, pin]) => locks.get(name) !== pin)
      )
        changed();
    } catch (e) {
      error = `Package registry unavailable: ${(e as Error).message}`;
    } finally {
      loading = false;
    }
  }

  async function change(item: PackageEntry, replace: boolean) {
    if (request || conflict) return;
    const { name } = item;
    request = new AbortController();
    const { signal } = request;
    error = '';
    retry = undefined;
    try {
      const registryLoaded = !!index;
      const operation = changePackage({
        item,
        replace,
        index,
        installed,
        temporary,
        stored,
        roots,
        locks,
        progress: (text) => {
          if (!signal.aborted) transfer = text;
        },
        approve: (parent, repos) =>
          confirm(
            `${parent} requires GitHub repositories outside nim-lang/packages. Download these and their dependencies?\n\n${repos.join('\n')}`,
          ),
      });
      const result = await runtime.runPromise(Effect.either(operation), { signal });
      if (signal.aborted) return;
      if (result._tag === 'Left') {
        const problem = result.left;
        if (problem.latest) {
          stored = problem.latest;
          changed();
        }
        error = problem.message;
        if (problem.action === 'RetryRemoval') retryRemoval = name;
        if (problem.action === 'Retry' && !problem.latest) retry = () => change(item, replace);
        return;
      }
      ({ stored, temporary, roots, locks } = result.right);
      if (!roots.has(name)) labels.delete(name);
      if (!registryLoaded && index) resolveSelection();
      retryRemoval = undefined;
      changed();
    } catch (e) {
      if (!signal.aborted) error = (e as Error).message;
    } finally {
      request = undefined;
      transfer = '';
    }
  }

  function omit(name: string) {
    const next = new SvelteMap(roots);
    next.delete(name);
    roots = next;
    labels.delete(name);
    error = '';
    retry = undefined;
    if (conflict) {
      locks.delete(name);
      if (!roots.size) locks.clear();
      resolveSelection();
    } else locks = graph.pins;
    changed();
  }

  function revisionLabel(sha?: string) {
    if (!sha) return 'jsDelivr';
    if (sha.startsWith('tag-')) return `jsDelivr ${sha.slice(4, sha.indexOf(':') + 8)}`;
    return sha.startsWith('cdn-') ? 'jsDelivr ' + sha.slice(4, 11) : sha.slice(0, 7);
  }

  const entries = $derived(new Map([...(index?.values() || [])].map((item) => [item.name, item])));

  function row(item: PackageEntry) {
    const { name } = item;
    const pkg = installed.get(name);
    const used = !!pkg && graph.active.includes(pkg);
    const replace = !!pkg && mismatch(pkg, roots, locks);
    const source = replace && !pkg?.external ? entries.get(name) : item;
    const required = used && !roots.has(name);
    let info, action;
    if (pkg) {
      const parents = graph.active.filter((p) => p.dependencies.includes(name)).map((p) => p.name);
      const via = parents.length ? ` · Required by ${parents.join(', ')}` : '';
      info = `${stored.has(name) ? 'Installed' : 'This tab only'} · ${Math.ceil(pkg.size / 1024)} KiB · ${revisionLabel(pkg.sha)}${via}`;
      if (pkg.skipped?.length) info += ' · ' + pkg.skipped.join(' · ');
      if (replace) info = 'Revision mismatch · ' + (pkg.ref ? pkg.ref + ' · ' : '') + info;
      action = replace
        ? 'Replace'
        : required
          ? 'Required'
          : !used
            ? 'Use'
            : retryRemoval === name
              ? 'Retry removal'
              : 'Remove';
    } else {
      info = (roots.has(name) ? 'From shared link · ' : '') + (item.description || '');
      action = source?.repo ? 'Download' : 'Unsupported';
    }
    const unresolved = !pkg || replace || graph.overLimit || !!conflict;
    const pin = unresolved && locks.get(name);
    if (pin) info += ` · Pinned ${revisionLabel(pin)}`;
    return {
      name,
      label: label(labels.get(name) || name, roots.get(name) || pkg?.ref),
      info,
      repo: source?.repo,
      action,
      title: pin ? `${action} ${name} at ${pin}` : undefined,
      // Unregistered dependencies may be restored only through their parent.
      hidden: (graph.overLimit && roots.has(name)) || (pkg?.external && !used && !replace),
      disabled: !!conflict || graph.overLimit || !source?.repo || (required && !replace),
      omit: unresolved && roots.has(name),
      activate: () => source && change(source, replace),
    };
  }

  const results = $derived.by(() => {
    const query = search.trim().toLowerCase();
    const matches = (item: PackageEntry) =>
      !query || (entries.get(item.name)?.search || item.name.toLowerCase()).includes(query);
    const requested = [...roots.keys()]
      .filter((name) => !installed.has(name))
      .map((name) => entries.get(name) || { name, description: loading ? 'Loading…' : 'Not found' });
    const available = [...entries.values()].filter(
      (item) => !installed.has(item.name) && !roots.has(item.name) && matches(item),
    );
    if (query) {
      const rank = ({ name }: PackageEntry) =>
        name.toLowerCase() === query ? 0 : name.toLowerCase().startsWith(query) ? 1 : 2;
      available.sort((a, b) => rank(a) - rank(b));
    }
    const pinned = [...requested, ...installed.values()].filter(matches);
    return { rows: [...pinned, ...available.slice(0, 20)].map(row), count: available.length };
  });

  const problem = $derived(conflict || (graph.overLimit ? limitMessage : error));
  const status = $derived(
    problem ||
      (loading
        ? 'Loading nim-lang/packages…'
        : !results.rows.length
          ? 'No matching packages.'
          : `${installed.size} installed · ${results.count > 20 ? 'Showing first 20 of ' : ''}${results.count} available`),
  );
</script>

<dialog bind:this={dialog} id="package-manager" aria-labelledby="package-title">
  <div class="toolbar">
    <h2 id="package-title">Packages</h2>
    <div class="spacer"></div>
    <button id="close-packages" aria-label="Close" onclick={() => dialog.close()}>
      <svg><use href="#close" /></svg>
    </button>
  </div>
  <div class="package-info">
    <input
      bind:this={input}
      bind:value={search}
      id="package-search"
      type="search"
      aria-label="Search nim-lang/packages"
      placeholder="Search nim-lang/packages"
      autocomplete="off"
      spellcheck="false"
      oninput={() => {
        if (index) {
          error = '';
          retry = undefined;
        }
        list.scrollTop = 0;
      }}
    />
    <div id="package-status" role="status" class={problem ? 'failed' : ''}>
      {status}
      {#if (!index && !loading) || retry}<button onclick={retry || load}>Retry</button>{/if}
    </div>
    <div id="package-transfer" hidden={!transfer}>
      <span role="status">{transfer}</span><button onclick={() => request?.abort()}>Cancel</button>
    </div>
  </div>
  <div id="package-list" bind:this={list}>
    {#each results.rows as item (item.name)}
      <div class="entry">
        <div>
          <strong>{item.label}</strong><span>{item.info}</span>
          {#if item.repo}<a
              href={'https://github.com/' + item.repo}
              target="_blank"
              rel="noopener noreferrer"
            >
              {item.repo} ↗
            </a>{/if}
        </div>
        <button
          hidden={item.hidden}
          disabled={item.disabled || !!request}
          title={item.title}
          onclick={item.activate}
        >
          {item.action}
        </button>
        {#if item.omit}<button disabled={!!request} onclick={() => omit(item.name)}>Omit</button>{/if}
      </div>
    {/each}
  </div>
  <div class="package-note">
    <strong>Nim only.</strong> Downloads include named dependencies. Unregistered GitHub dependencies require confirmation.
    Without a version or pin, new downloads use the default branch. Review revisions and only install code you trust.
  </div>
</dialog>
