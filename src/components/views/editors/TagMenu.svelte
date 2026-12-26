<script lang="ts">
	import { returnFocus } from '#lib/focus.js';
	import { reportError } from '#lib/overlays.svelte.js';
	import { mark } from '#lib/overlays.svelte.js';
	import { untrack } from 'svelte';
	import {
		Hash,
		Plus,
		Pencil,
		Trash2,
		ArrowLeft,
		Check,
		EllipsisVertical,
		Pilcrow
	} from '@lucide/svelte';
	import { contextMenu, ctxMenu, type CtxEntry } from '#lib/overlays.svelte.js';
	import Tag, { tagId } from '#lib/models/Tag.js';
	import { isAssignedUnit, isBuiltinUnit } from '#lib/models/View.svelte.js';
	import { tagIcon } from '#lib/views/filterDisplay.js';
	import { nameGuard } from '#lib/util/paths.js';

	let {
		open = $bindable(false),
		anchor,
		selectedIds = [],
		inText,
		onToggle,
		onCreate,
		onMutated,
		width = 240,
		builtinAddOnly = false
	}: {
		open: boolean;
		anchor: HTMLElement | null;
		selectedIds?: string[];
		inText?: Map<string, number>;
		onToggle: (tag: Tag) => void | Promise<void>;
		onCreate?: (slug: string) => void | Promise<void>;
		onMutated?: () => void;
		width?: number;
		builtinAddOnly?: boolean;
	} = $props();

	let query = $state('');

	let menuEl: HTMLDivElement | null = $state(null);
	let searchEl: HTMLInputElement | null = $state(null);
	let pos: { top: number; left: number } = $state({ top: 0, left: 0 });

	let tags: Tag[] = $state([]);
	let memberCounts: Map<string, number> = $state(new Map());
	let activeIndex = $state(-1);
	let busy = $state(false);

	let renamingId: string | null = $state(null);
	let renameDraft = $state('');
	let confirmId: string | null = $state(null);

	let browseOrder: string[] = $state([]);

	function snapshotOrder() {
		browseOrder = [...tags]
			.sort(
				(a, b) =>
					Number(isBuiltinUnit(b.id)) - Number(isBuiltinUnit(a.id)) ||
					Number(selectedIds.includes(b.id)) - Number(selectedIds.includes(a.id)) ||
					a.slug.localeCompare(b.slug)
			)
			.map((t) => t.id);
	}

	const browseTags = $derived.by(() => {
		const rank = new Map(browseOrder.map((id, i) => [id, i]));
		return tags
			.filter((t) => !(builtinAddOnly && isBuiltinUnit(t.id) && selectedIds.includes(t.id)))
			.filter((t) => !isAssignedUnit(t.id) || selectedIds.includes(t.id))
			.sort(
				(a, b) => (rank.get(a.id) ?? browseOrder.length) - (rank.get(b.id) ?? browseOrder.length)
			);
	});

	const filtered = $derived.by(() => {
		const q = query.trim().toLowerCase();
		if (!q) return browseTags;
		return browseTags.filter((t) => t.slug.toLowerCase().includes(q));
	});

	const showCreate = $derived(
		!!onCreate &&
			query.trim() !== '' &&
			!tags.some((t) => t.slug.toLowerCase() === query.trim().toLowerCase())
	);
	const navCount = $derived(filtered.length + (showCreate ? 1 : 0));

	function matchParts(slug: string): [string, string, string] {
		const q = query.trim().toLowerCase();
		const i = q ? slug.toLowerCase().indexOf(q) : -1;
		if (i < 0) return [slug, '', ''];
		return [slug.slice(0, i), slug.slice(i, i + q.length), slug.slice(i + q.length)];
	}

	function textTitle(n: number): string {
		return n === 1
			? 'Written in the text. Unchecking removes its #'
			: `Written in the text. Unchecking removes the # in ${n} places`;
	}

	async function reload() {
		try {
			[tags, memberCounts] = await Promise.all([Tag.list(), Tag.memberCounts()]);
			snapshotOrder();
		} catch (e) {
			console.error('load tags failed', e);
		}
	}

	// the row's menu: rename, and untag (which is delete once nothing carries it)
	function rowMenu(t: Tag): CtxEntry[] {
		if (isBuiltinUnit(t.id)) return [];
		return [
			{ label: 'Rename', icon: Pencil, action: () => startRename(t) },
			{ label: untagLabel(t), icon: Trash2, danger: true, action: () => (confirmId = t.id) }
		];
	}

	function openRowMenu(e: MouseEvent, t: Tag) {
		e.stopPropagation();
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		contextMenu.show(r.right, r.bottom + 4, () => rowMenu(t));
	}

	function untagLabel(t: Tag): string {
		const n = memberCounts.get(t.id) ?? 0;
		if (n === 0) return 'Delete tag';
		return n === 1 ? 'Untag 1 note' : `Untag ${n} notes`;
	}

	async function create() {
		const slug = query.trim();
		if (!slug || !onCreate || busy) return;
		query = '';
		try {
			await onCreate(slug);
		} catch (e) {
			reportError(e, `${mark('tag', slug)} couldn't be created.`, () => onCreate(slug));
		}
		await reload();
	}

	function startRename(t: Tag) {
		confirmId = null;
		renamingId = t.id;
		renameDraft = t.slug;
	}

	function renameFocus(node: HTMLInputElement) {
		node.focus();
		node.select();
	}

	function renameInvalid(t: Tag): boolean {
		const s = renameDraft.trim();
		if (s === '' || s === t.slug) return false;
		return tags.some((o) => o.id !== t.id && o.id === tagId(s));
	}

	async function commitRename(t: Tag) {
		if (renamingId !== t.id) return;
		const s = renameDraft.trim();
		const invalid = renameInvalid(t);
		renamingId = null;
		if (busy || !s || s === t.slug || invalid) return;
		busy = true;
		try {
			await Tag.rename(t, s);
			await reload();
			onMutated?.();
		} catch (e) {
			reportError(e, `${mark('tag', t.slug)} couldn't be renamed.`, () => Tag.rename(t, s));
		} finally {
			busy = false;
		}
	}

	function onRenameKey(e: KeyboardEvent, t: Tag) {
		e.stopPropagation();
		if (e.key === 'Enter') commitRename(t);
		else if (e.key === 'Escape') renamingId = null;
	}

	async function confirmDelete(t: Tag) {
		if (busy) return;
		busy = true;
		try {
			await Tag.delete(t);
			confirmId = null;
			await reload();
			onMutated?.();
		} catch (e) {
			reportError(e, `${mark('tag', t.slug)} couldn't be deleted.`, () => confirmDelete(t));
		} finally {
			busy = false;
		}
	}

	function position() {
		if (!anchor || !menuEl) return;
		const a = anchor.getBoundingClientRect();
		const m = menuEl.getBoundingClientRect();
		const margin = 4;
		let top = a.bottom + margin;
		let left = a.left;
		if (top + m.height > window.innerHeight - 8) {
			top = Math.max(8, a.top - m.height - margin);
		}
		if (left + m.width > window.innerWidth - 8) {
			left = Math.max(8, a.right - m.width);
		}
		pos = { top, left };
	}

	function onDocPointerDown(e: PointerEvent) {
		if (!open) return;
		const t = e.target as HTMLElement;
		if (menuEl?.contains(t)) return;
		if (anchor?.contains(t)) return;
		if (t.closest?.('.ctx-menu')) return;
		open = false;
	}

	function onKey(e: KeyboardEvent) {
		if (!open) return;
		if (renamingId) return;
		if (e.key === 'Escape') {
			if (confirmId) confirmId = null;
			else open = false;
			e.preventDefault();
			return;
		}
		if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) {
			activeIndex = navCount === 0 ? -1 : activeIndex < 0 ? 0 : (activeIndex + 1) % navCount;
			e.preventDefault();
		} else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) {
			activeIndex =
				navCount === 0
					? -1
					: activeIndex < 0
						? navCount - 1
						: (activeIndex - 1 + navCount) % navCount;
			e.preventDefault();
		} else if (e.key === 'Enter') {
			if (activeIndex >= 0 && filtered[activeIndex]) onToggle(filtered[activeIndex]);
			else if (showCreate && activeIndex === filtered.length) create();
			e.preventDefault();
		}
	}

	let wasOpen = false;

	$effect(() => {
		const isOpen = open;
		if (isOpen && !wasOpen) {
			wasOpen = true;
			untrack(() => {
				query = '';
				activeIndex = -1;
				renamingId = null;
				confirmId = null;
				snapshotOrder();
			});
			reload().then(() => queueMicrotask(position));
			queueMicrotask(() => {
				position();
				searchEl?.focus();
			});
			window.addEventListener('resize', position);
			window.addEventListener('scroll', position, true);
			document.addEventListener('pointerdown', onDocPointerDown);
			document.addEventListener('keydown', onKey);
			return () => {
				window.removeEventListener('resize', position);
				window.removeEventListener('scroll', position, true);
				document.removeEventListener('pointerdown', onDocPointerDown);
				document.removeEventListener('keydown', onKey);
			};
		}
		if (!isOpen && wasOpen) {
			wasOpen = false;
		}
	});

	let hadQuery = false;

	$effect(() => {
		const searching = query.trim() !== '';
		if (hadQuery && !searching) untrack(snapshotOrder);
		if (searching || hadQuery) activeIndex = searching ? 0 : -1;
		hadQuery = searching;
		if (open) queueMicrotask(position);
	});
</script>

{#if open}
	<div
		class="menu"
		use:returnFocus
		class:busy
		bind:this={menuEl}
		style:top="{pos.top}px"
		style:left="{pos.left}px"
		style:width="{width}px"
		role="menu"
		tabindex="-1"
	>
		<div class="field" role="presentation" onclick={() => searchEl?.focus()}>
			<input
				class="search-input"
				type="text"
				bind:value={query}
				bind:this={searchEl}
				use:nameGuard={onCreate ? 'tag' : null}
				placeholder={onCreate ? 'Search or create a tag' : 'Search tags'}
			/>
		</div>
		<div class="list" onmouseleave={() => (activeIndex = -1)} role="presentation">
			{#each filtered as t, i (t.id)}
				{@const on = selectedIds.includes(t.id)}
				{@const TagIcon = tagIcon(t.id)}
				<div
					class="row"
					class:builtin={isBuiltinUnit(t.id)}
					class:active={i === activeIndex}
					class:selected={on}
					class:confirming={confirmId === t.id}
					onmouseenter={() => (activeIndex = i)}
					use:ctxMenu={() => rowMenu(t)}
					role="presentation"
				>
					{#if confirmId === t.id}
						<span class="name">
							<TagIcon size={13} strokeWidth={1.75} />
							<span class="name-text">{t.slug}</span>
						</span>
						<button
							class="icon-btn"
							type="button"
							aria-label="Cancel"
							onclick={() => (confirmId = null)}
						>
							<ArrowLeft size={14} strokeWidth={2} />
						</button>
						<button class="confirm-btn" type="button" onclick={() => confirmDelete(t)}>
							{untagLabel(t)}
						</button>
					{:else if renamingId === t.id}
						<span class="name">
							<TagIcon size={13} strokeWidth={1.75} />
							<input
								class="name-input"
								class:invalid={renameInvalid(t)}
								title={renameInvalid(t) ? 'A tag with this name already exists.' : undefined}
								bind:value={renameDraft}
								use:renameFocus
								use:nameGuard={'tag'}
								onblur={() => commitRename(t)}
								onkeydown={(e) => onRenameKey(e, t)}
								spellcheck="false"
							/>
						</span>
					{:else}
						{@const [pre, hit, post] = matchParts(t.slug)}
						{@const places = inText?.get(t.id)}
						<button class="name" type="button" tabindex="-1" onclick={() => onToggle(t)}>
							{#if on || i === activeIndex}
								<span class="box" class:on><Check size={11} strokeWidth={3} /></span>
							{:else}
								<span class="lead"><TagIcon size={13} strokeWidth={1.75} /></span>
							{/if}
							<span class="name-text">{pre}<b>{hit}</b>{post}</span>
						</button>
						{#if !isBuiltinUnit(t.id)}
							<button
								class="icon-btn more"
								type="button"
								tabindex="-1"
								aria-label="More"
								onclick={(e) => openRowMenu(e, t)}
							>
								<EllipsisVertical size={13} strokeWidth={1.75} />
							</button>
						{/if}
						{#if places}
							<span class="in-text" title={textTitle(places)}>
								<Pilcrow size={12} strokeWidth={1.75} />
							</span>
						{/if}
						{#if isBuiltinUnit(t.id)}
							<span class="builtin-tag">Built-in</span>
						{/if}
					{/if}
				</div>
			{:else}
				{#if !showCreate}
					<div class="empty">No tags yet</div>
				{/if}
			{/each}
			{#if showCreate}
				<div
					class="row create"
					class:active={activeIndex === filtered.length}
					onmouseenter={() => (activeIndex = filtered.length)}
					role="presentation"
				>
					<button class="name" type="button" tabindex="-1" onclick={create}>
						<span class="lead"><Plus size={13} strokeWidth={2} /></span>
						<span class="name-text">Create</span>
						<span class="token"><Hash size={10} strokeWidth={2} />{query.trim()}</span>
					</button>
				</div>
			{/if}
		</div>
	</div>
{/if}

<style>
	.menu {
		position: fixed;
		z-index: 1000;
		background: var(--color-bg);
		border: 1px solid var(--color-border);
		border-radius: 8px;
		box-shadow: var(--menu-shadow);
		padding: 4px;
		font-family: var(--font-ui);
		font-size: 13px;
		line-height: 1.4;
		color: var(--color-text-primary);
		max-height: 300px;
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}

	.menu.busy {
		cursor: progress;
	}

	/* the query field is the whole top edge */
	.field {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		margin: -4px -4px 4px;
		padding: 8px 10px;
		border-bottom: 1px solid var(--menu-search-divider);
		cursor: text;
	}

	.search-input {
		flex: 1 1 24px;
		min-width: 24px;
		height: 20px;
		border: 0;
		background: transparent;
		font: inherit;
		font-size: 13px;
		color: var(--color-text-primary);
		outline: none;
		padding: 0;
	}

	.search-input::placeholder {
		color: var(--color-ui-dulled);
	}

	.list {
		overflow-y: auto;
		flex: 1;
		scrollbar-width: thin;
		scrollbar-color: var(--menu-scrollbar-thumb) transparent;
	}

	.list::-webkit-scrollbar {
		width: 5px;
	}

	.list::-webkit-scrollbar-track {
		background: transparent;
	}

	.list::-webkit-scrollbar-thumb {
		background: var(--menu-scrollbar-thumb);
		border-radius: 3px;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 2px;
		padding-right: 4px;
		border-radius: 5px;
	}

	.row.active {
		background: var(--menu-item-hover);
	}

	.name {
		display: flex;
		align-items: center;
		gap: 8px;
		flex: 1;
		min-width: 0;
		padding: 6px 8px 6px 10px;
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		border-radius: 5px;
		white-space: nowrap;
	}

	button.name {
		cursor: pointer;
	}

	.name :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.name-text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.name-text b {
		font-weight: 600;
	}

	.row.create .name-text {
		flex: none;
		color: var(--color-ui-muted);
	}

	.row.create.active .name-text {
		color: var(--color-text-primary);
	}

	.token {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		min-width: 0;
		height: 20px;
		padding: 0 8px 0 6px;
		border-radius: 999px;
		background: var(--chip-bg);
		color: var(--color-text-secondary);
		font-size: 12px;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.name .token :global(svg) {
		color: inherit;
		opacity: 0.7;
	}

	.lead {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 15px;
		height: 15px;
	}

	.lead :global(svg) {
		opacity: 0.7;
	}

	.in-text {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 22px;
		height: 22px;
		color: var(--color-ui-dulled);
		cursor: default;
	}

	.name-input {
		flex: 1;
		min-width: 0;
		border: 0;
		background: transparent;
		outline: none;
		font: inherit;
		color: var(--color-text-primary);
		padding: 0;
	}

	.name-input.invalid {
		text-decoration: underline;
		text-decoration-color: var(--error-fg);
		text-underline-offset: 3px;
	}

	.icon-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 22px;
		height: 22px;
		border: 0;
		background: transparent;
		border-radius: 5px;
		color: var(--color-ui-muted);
		cursor: pointer;
		opacity: 0;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.row:hover .icon-btn,
	.row.confirming .icon-btn {
		opacity: 1;
	}

	.icon-btn:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	/* checked, or under the pointer: the box replaces the # */
	.box {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 15px;
		height: 15px;
		border: 1.5px solid var(--color-ui-dulled);
		border-radius: 4px;
		color: transparent;
		transition:
			background-color 80ms ease,
			border-color 80ms ease;
	}

	.box.on {
		background: var(--color-accent);
		border-color: var(--color-accent);
		color: #fff;
	}

	/* the row's icon rule would mute the tick; it stays white on the accent */
	.box :global(svg) {
		color: inherit;
	}

	.row .more {
		opacity: 0;
	}

	.row.active .more,
	.row:hover .more {
		opacity: 1;
	}

	.confirm-btn {
		flex-shrink: 0;
		align-self: center;
		white-space: nowrap;
		height: 24px;
		padding: 0 10px;
		border: 0;
		border-radius: 5px;
		background: var(--error-bg);
		color: var(--error-fg);
		font: inherit;
		font-size: 12px;
		font-weight: 500;
		cursor: pointer;
		transition: background-color 120ms ease;
	}

	.confirm-btn:hover {
		background: var(--error-a18);
	}

	.row.builtin {
		margin-bottom: 4px;
		padding-right: 9px;
		background: var(--chip-bg);
		border-radius: 6px;
	}

	.row.builtin.active {
		background: var(--chip-bg-hover);
	}

	.builtin-tag {
		flex-shrink: 0;
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--color-ui-dulled);
	}

	.empty {
		padding: 8px 10px;
		color: var(--color-ui-muted);
		font-size: 12px;
	}
</style>
