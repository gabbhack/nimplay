<script lang="ts">
  import { onMount } from 'svelte';
  import { changePackage } from '../application/packages.ts';
  import { registry, sources } from '../infrastructure/package-files.ts';
  import { legacyCache, mismatch, PackageFailure, type PackageEntry } from '../domain/packages.ts';
  import { selection, label, limitMessage } from './package-selection.svelte.ts';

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
    selection.resetDialog = () => {
      request?.abort();
      dialog.close();
      error = search = '';
      retry = retryRemoval = undefined;
    };
    return () => {
      selection.resetDialog = undefined;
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
    if (selection.index || loading) return;
    loading = true;
    error = '';
    let signal = registryRequest.signal;
    try {
      signal = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
      const index = await registry(signal);
      signal.throwIfAborted();
      selection.index = index;
      const original = selection.locks;
      selection.resolve();
      const { conflict, labels, locks } = selection;
      if (
        conflict ||
        labels.size ||
        original.size !== locks.size ||
        [...original].some(([name, pin]) => locks.get(name) !== pin)
      )
        selection.changed?.();
    } catch (e) {
      if (registryRequest.signal.aborted) return;
      const cause: unknown = signal.reason ?? e;
      error = `Package registry unavailable: ${cause instanceof Error ? cause.message : String(cause)}`;
    } finally {
      loading = false;
    }
  }

  async function change(item: PackageEntry, replace: boolean) {
    const { commit } = selection;
    if (!commit || request || selection.conflict) return;
    const { name } = item;
    request = new AbortController();
    const { signal } = request;
    error = '';
    retry = undefined;
    try {
      const { index, installed, temporary, stored, roots, locks } = selection;
      const result = await changePackage({
        signal,
        commit,
        sources,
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
      if (signal.aborted) return;
      if (result instanceof PackageFailure) {
        if (result.latest) {
          selection.stored = result.latest;
          selection.resolve();
          selection.changed?.();
        }
        error = result.message;
        switch (result.action) {
          case 'RetryRemoval':
            retryRemoval = name;
            break;
          case 'Retry':
            if (!result.latest) retry = () => void change(item, replace);
            break;
          case 'Replace':
          case 'Omit':
          case 'Notice':
            // Existing rows already offer replacement and omission where applicable.
            break;
          default:
            throw Error(result.action satisfies never);
        }
        return;
      }
      Object.assign(selection, result);
      if (!selection.roots.has(name)) selection.labels.delete(name);
      if (!index && selection.index) selection.resolve();
      retryRemoval = undefined;
      selection.changed?.();
    } catch (e) {
      if (!signal.aborted) error = e instanceof Error ? e.message : String(e);
    } finally {
      request = undefined;
      transfer = '';
    }
  }

  function omit(name: string) {
    error = '';
    retry = undefined;
    selection.omit(name);
  }

  function revisionLabel(sha?: string) {
    if (!sha) return 'jsDelivr';
    if (sha.startsWith('tag-')) return `jsDelivr ${sha.slice(4, sha.indexOf(':') + 8)}`;
    return sha.startsWith('cdn-') ? 'jsDelivr ' + sha.slice(4, 11) : sha.slice(0, 7);
  }

  const entries = $derived(new Map([...(selection.index?.values() || [])].map((item) => [item.name, item])));

  function row(item: PackageEntry) {
    const { installed, graph, roots, locks, stored, labels, conflict } = selection;
    const { name } = item;
    const pkg = installed.get(name);
    const used = !!pkg && graph.active.includes(pkg);
    const replace = !!pkg && mismatch(pkg, roots, locks);
    const source = replace && !pkg.external ? entries.get(name) : item;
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
      activate: () => {
        if (source) void change(source, replace);
      },
    };
  }

  const results = $derived.by(() => {
    const { roots, installed } = selection;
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
    // Keyed rows outlive removed packages. Keep blobs out of their click handlers.
    const cached = Array.from(installed.values(), ({ name, repo, external }) => ({ name, repo, external }));
    const pinned = [...requested, ...cached].filter(matches);
    return { rows: [...pinned, ...available.slice(0, 20)].map(row), count: available.length };
  });

  const storageWarning = $derived(
    selection.storageWarning ||
      ([...selection.stored.keys()].some((name) => !selection.installed.has(name)) ? legacyCache : ''),
  );
  const problem = $derived(selection.conflict || (selection.graph.overLimit ? limitMessage : error));
  const status = $derived(
    problem ||
      (loading
        ? 'Loading nim-lang/packages…'
        : !results.rows.length
          ? 'No matching packages.'
          : `${selection.installed.size} installed · ${results.count > 20 ? 'Showing first 20 of ' : ''}${results.count} available`),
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
        if (selection.index) {
          error = '';
          retry = undefined;
        }
        list.scrollTop = 0;
      }}
    />
    <div id="package-status" role="status" class={problem ? 'failed' : ''}>
      {status}
      {#if (!selection.index && !loading) || retry}<button onclick={retry ?? (() => void load())}>
          Retry
        </button>{/if}
    </div>
    {#if storageWarning && storageWarning !== problem}
      <div role="status">{storageWarning}</div>
    {/if}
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
