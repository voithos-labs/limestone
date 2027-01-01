<script lang="ts">
	import { returnFocus } from '#lib/focus.js';
	import { besideMenu } from '#lib/util/flyout.js';
	import { untrack } from 'svelte';
	import { Check, Plus, X } from '@lucide/svelte';
	import { seenOptionValues, type ViewField } from '#lib/models/View.svelte.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { displayName } from '#lib/services/cloud.js';
	import { ME, myself, peopleFor, readPerson, type PersonRef } from '#lib/views/people.js';
	import Avatar from '../../ui/Avatar.svelte';

	let {
		open = $bindable(false),
		anchor,
		field,
		value,
		sourceId,
		relPath,
		docId,
		filter = false,
		onChange
	}: {
		open: boolean;
		anchor: HTMLElement | null;
		field: ViewField;
		value: unknown;
		sourceId?: string;
		relPath?: string;
		docId?: string;
		filter?: boolean;
		onChange: (value: unknown) => void;
	} = $props();

	let popEl: HTMLDivElement | null = $state(null);
	let searchEl: HTMLInputElement | null = $state(null);
	let pos = $state({ top: 0, left: 0 });
	let query = $state('');
	let active = $state(0);
	let seen: string[] = $state([]);

	const me = $derived(myself());
	const selected = $derived(readPerson(value));
	const people = $derived.by(() => {
		const out = new Map(
			(filter ? peopleFor() : peopleFor(sourceId, relPath, docId)).map((p) => [p.key, p])
		);
		const more = filter ? seen.map(readPerson) : [selected];
		for (const p of more) if (p && !out.has(p.key)) out.set(p.key, p);
		return [...out.values()];
	});
	const q = $derived(query.replace(/[<>]/g, '').trim());
	const shown = $derived(people.filter((p) => p.name.toLowerCase().includes(q.toLowerCase())));
	const creates = $derived(
		!filter && !!q && !people.some((p) => p.name.toLowerCase() === q.toLowerCase())
	);
	const count = $derived(shown.length + (creates ? 1 : 0));

	const isMe = (p: PersonRef) => !!me && p.key === me.id;

	function pick(i: number) {
		const p = shown[i];
		if (p) onChange(filter && isMe(p) ? ME : p.stored);
		else if (creates) onChange(q);
		else return;
		open = false;
	}

	function clear() {
		onChange(null);
		open = false;
	}

	function position() {
		if (!anchor || !popEl) return;
		const a = anchor.getBoundingClientRect();
		const m = popEl.getBoundingClientRect();
		const fly = besideMenu(anchor, m);
		if (fly) {
			pos = fly;
			return;
		}
		let top = a.bottom + 4;
		let left = a.left;
		if (top + m.height > window.innerHeight - 8) top = Math.max(8, a.top - m.height - 4);
		if (left + m.width > window.innerWidth - 8) left = Math.max(8, a.right - m.width);
		pos = { top: Math.round(top), left: Math.round(left) };
	}

	function onDown(e: PointerEvent) {
		const t = e.target as Node;
		if (!popEl?.contains(t) && !anchor?.contains(t)) open = false;
	}

	function onKey(e: KeyboardEvent) {
		const step =
			e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)
				? 1
				: e.key === 'ArrowUp' || e.key === 'Tab'
					? -1
					: 0;
		if (step) active = count ? (active + step + count) % count : 0;
		else if (e.key === 'Escape') open = false;
		else if (e.key === 'Enter') pick(active);
		else return;
		e.preventDefault();
		e.stopPropagation();
	}

	$effect(() => {
		if (!open) return;
		untrack(() => {
			query = '';
			active = 0;
			if (filter)
				seenOptionValues(field)
					.then((v) => (seen = v))
					.catch(console.error);
			if (me && !me.name)
				displayName()
					.then((n) => (cloudStatus.name = n))
					.catch(() => {});
		});
		queueMicrotask(() => {
			position();
			searchEl?.focus();
		});
		window.addEventListener('resize', position);
		window.addEventListener('scroll', position, true);
		document.addEventListener('pointerdown', onDown, true);
		document.addEventListener('keydown', onKey, true);
		return () => {
			window.removeEventListener('resize', position);
			window.removeEventListener('scroll', position, true);
			document.removeEventListener('pointerdown', onDown, true);
			document.removeEventListener('keydown', onKey, true);
		};
	});

	$effect(() => {
		void count;
		if (open) queueMicrotask(position);
	});
</script>

{#if open}
	<div
		class="pop"
		use:returnFocus
		bind:this={popEl}
		style:top="{pos.top}px"
		style:left="{pos.left}px"
		role="menu"
		tabindex="-1"
	>
		<div class="search-row">
			<input
				class="search-input"
				type="text"
				placeholder={filter ? 'Search people…' : 'Search or type a name…'}
				spellcheck="false"
				bind:value={query}
				bind:this={searchEl}
				oninput={() => (active = 0)}
			/>
		</div>
		<div class="list">
			{#each shown as p, i (p.key)}
				<button
					class="opt"
					class:active={i === active}
					type="button"
					role="menuitem"
					tabindex="-1"
					onmouseenter={() => (active = i)}
					onclick={() => pick(i)}
				>
					<Avatar seed={p.seed} name={p.name} size={20} />
					<span class="name">{p.name}</span>
					{#if isMe(p)}<span class="you">you</span>{/if}
					{#if p.key === selected?.key}
						<span class="on"><Check size={13} strokeWidth={2} /></span>
					{/if}
				</button>
			{/each}
			{#if creates}
				<button
					class="opt"
					class:active={active === shown.length}
					type="button"
					role="menuitem"
					tabindex="-1"
					onmouseenter={() => (active = shown.length)}
					onclick={() => pick(shown.length)}
				>
					<span class="glyph"><Plus size={14} strokeWidth={1.75} /></span>
					<span class="name">{q}</span>
				</button>
			{:else if !shown.length}
				<div class="empty">{q || filter ? 'No one found' : 'Type a name'}</div>
			{/if}
		</div>
		{#if selected && !filter}
			<button class="opt clear" type="button" tabindex="-1" onclick={clear}>
				<span class="glyph"><X size={14} strokeWidth={1.75} /></span>
				<span class="name">Unassign</span>
			</button>
		{/if}
	</div>
{/if}

<style>
	.pop {
		position: fixed;
		z-index: 1000;
		display: flex;
		flex-direction: column;
		box-sizing: border-box;
		width: 230px;
		max-height: 340px;
		padding: 4px;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: var(--color-bg);
		box-shadow: var(--menu-shadow);
		font-family: var(--font-ui);
		font-size: 13px;
		color: var(--color-text-primary);
		overflow: hidden;
	}

	.search-row {
		flex-shrink: 0;
		margin: -4px -4px 4px;
		padding: 8px 12px;
		border-bottom: 1px solid var(--menu-search-divider);
	}

	.search-input {
		width: 100%;
		padding: 0;
		border: 0;
		outline: none;
		background: transparent;
		font: inherit;
		color: inherit;
	}

	.search-input::placeholder {
		color: var(--color-ui-dulled);
	}

	.list {
		flex: 1;
		overflow-y: auto;
		scrollbar-width: thin;
		scrollbar-color: var(--menu-scrollbar-thumb) transparent;
	}

	.opt {
		display: flex;
		align-items: center;
		gap: 8px;
		box-sizing: border-box;
		width: 100%;
		height: 30px;
		padding: 0 8px;
		border: 0;
		border-radius: 5px;
		background: transparent;
		font: inherit;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}

	.opt.active,
	.opt.clear:hover {
		background: var(--menu-item-hover);
	}

	.opt.clear {
		flex-shrink: 0;
		margin-top: 4px;
		color: var(--color-text-secondary);
	}

	.name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.you {
		color: var(--color-ui-dulled);
	}

	.on {
		display: inline-flex;
		margin-left: auto;
		color: var(--color-ui-muted);
	}

	.glyph {
		display: inline-flex;
		justify-content: center;
		flex-shrink: 0;
		width: 20px;
		color: var(--color-ui-muted);
	}

	.empty {
		padding: 6px 8px;
		color: var(--color-ui-dulled);
	}
</style>
