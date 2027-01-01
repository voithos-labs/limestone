<script lang="ts" module>
	import type { FaceRows as Rows } from '#lib/views/FaceRows.svelte.js';

	type Left = Pick<Rows, 'rows' | 'rowTags' | 'total'> & {
		shown: number;
		estimate: number;
	};
	const left = new Map<string, Left>();
	const LEFT_MAX = 20;
</script>

<script lang="ts">
	import { nameGuard } from '#lib/util/paths.js';
	import { stampTitle } from '#lib/views/dateFormat.js';
	import type View from '#lib/models/View.svelte.js';
	import type { FilterNode, MemberRow, ViewFace } from '#lib/models/View.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import { onSourceReconciled } from '#lib/models/Source.js';
	import { FaceRows, RowPlaces, cardDate } from '#lib/views/FaceRows.svelte.js';
	import FeedCard, { heightOf, scrollerOf, SLIM_HEIGHT, typicalHeight } from '../FeedCard.svelte';
	import { isStatusField, TODO_DONE, TODO_DUE } from '#lib/models/View.svelte.js';
	import {
		checkDone,
		statefulValue,
		statusOf,
		statusColor,
		tagClass
	} from '#lib/views/fieldValue.js';
	import RowChips from '../RowChips.svelte';
	import RowEditors from '../editors/RowEditors.svelte';
	import Doc, { type AnyDoc } from '#lib/models/Doc.js';
	import { onMount, untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';

	let {
		view,
		face,
		editor,
		settings,
		onOpenRow,
		onActive,
		scope = null,
		composer = true,
		moveable = false,
		zoom = 1
	}: {
		view: View;
		face: ViewFace;
		editor: EditorState;
		settings: SettingsState;
		onOpenRow?: (rowId: string, newTab?: boolean | 'side') => void;
		onActive?: (id: string | null) => void;
		scope?: FilterNode | null;
		composer?: boolean;
		moveable?: boolean;
		zoom?: number;
	} = $props();

	const colorField = $derived.by(() => {
		const id = (face.config.color_by ?? null) as string | null;
		const f = id ? (view.fields.find((f) => f.id === id) ?? null) : null;
		return f?.type === 'select' ? f : null;
	});

	function tintOf(row: MemberRow): string {
		const f = colorField;
		if (!f) return '';
		const value = isStatusField(f) ? statusOf(row, f) : statefulValue(row, f);
		if (!value) return '';
		const tint = isStatusField(f) ? `tag-c${statusColor(f, value)}` : tagClass(f, value);
		return tint === 'tag-c0' ? '' : tint;
	}

	const FIRST = 20;
	const STEP = 10;
	let shown = $state(FIRST);
	const rows: FaceRows = new FaceRows(
		() => view,
		() => face,
		() => scope,
		() => shown
	);
	const places = new RowPlaces(() => view, rows);
	let editors: RowEditors = $state()!;

	const GAP = 12;
	const returning = untrack(() => left.get(rows.signature()));
	const estimate = returning?.estimate ?? typicalHeight();
	if (returning) {
		shown = returning.shown;
		rows.total = returning.total;
		rows.rows = returning.rows;
		rows.rowTags = returning.rowTags;
		rows.loading = false;
	}
	$effect(() => {
		if (rows.loading) return;
		const now = { shown, estimate, total: rows.total, rowTags: rows.rowTags, rows: rows.rows };
		untrack(() => {
			if (rows.query) return;
			left.set(rows.signature(), now);
			if (left.size > LEFT_MAX) left.delete(left.keys().next().value!);
		});
	});
	const doneField = $derived(view.fields.find((f) => f.id === TODO_DONE) ?? null);

	function slimmed(row: MemberRow): boolean {
		return (
			!!row.bodyless && !face.config.todo_cards && !!doneField && rows.memberOf(row, doneField)
		);
	}

	const lineFields = $derived(
		view.fields
			.filter(
				(f) =>
					f.id !== TODO_DONE && !['title', 'subtasks', 'created_at', 'updated_at'].includes(f.type)
			)
			.sort((a, b) => Number(a.id === TODO_DUE) - Number(b.id === TODO_DUE))
	);

	function autoMore(node: HTMLElement) {
		const io = new IntersectionObserver(
			([entry]) => {
				if (entry.isIntersecting) showMore();
			},
			{ root: scrollerOf(node), rootMargin: '1600px 0px' }
		);
		io.observe(node);
		return { destroy: () => io.disconnect() };
	}

	function showMore() {
		if (rows.loadingMore) return;
		const foot = faceEl?.querySelector('.more')?.getBoundingClientRect();
		const box = faceEl && scrollerOf(faceEl)?.getBoundingClientRect();
		const missing = foot && box ? Math.ceil((box.bottom - foot.top) / (estimate * zoom + GAP)) : 0;
		const count = Math.max(STEP, Math.min(missing, shown));
		shown = rows.rows.length + count;
		void rows.loadMore(count);
	}

	let activeId: string | null = $state(null);
	function setActive(id: string | null) {
		activeId = id;
		onActive?.(id);
	}

	const WARM = 6;
	const warm = new Map<string, Promise<AnyDoc>>();
	function warmFor(id: string, index: number): Promise<AnyDoc> | undefined {
		if (returning || index >= WARM) return warm.get(id);
		let p = warm.get(id);
		if (!p) {
			p = Doc.load(id);
			p.catch(() => {});
			warm.set(id, p);
		}
		return p;
	}

	const open = new SvelteSet<string>();
	let watcher: IntersectionObserver | null = null;
	function windowed(node: HTMLElement) {
		watcher ??= new IntersectionObserver(
			(entries) => {
				for (const { target, isIntersecting } of entries) {
					const id = (target as HTMLElement).dataset.cell!;
					if (isIntersecting) open.add(id);
					else if (id !== activeId) {
						open.delete(id);
						warm.delete(id);
					}
				}
			},
			{ root: scrollerOf(node), rootMargin: '2000px 0px' }
		);
		watcher.observe(node);
		return { destroy: () => watcher?.unobserve(node) };
	}

	const REVEAL_MS = 400;
	let ready = $state(false);
	const settled = new Set<string>();
	function onScreen(): HTMLElement[] {
		const box = faceEl && scrollerOf(faceEl)?.getBoundingClientRect();
		if (!faceEl || !box) return [];
		return [...faceEl.querySelectorAll<HTMLElement>(':scope > .cell')].filter((cell) => {
			const at = cell.getBoundingClientRect();
			return at.bottom > box.top && at.top < box.bottom;
		});
	}
	function settle(id: string) {
		if (ready) return;
		settled.add(id);
		if (onScreen().every((cell) => settled.has(cell.dataset.cell!))) ready = true;
	}
	$effect(() => {
		if (ready || !cards.length) return;
		const timer = setTimeout(() => (ready = true), REVEAL_MS);
		return () => clearTimeout(timer);
	});

	let faceEl: HTMLElement | null = $state(null);
	$effect(() => {
		if (!ready || returning) return;
		onScreen().forEach((cell, i) =>
			cell.animate([{ opacity: 0 }, { opacity: 1 }], {
				duration: 130,
				delay: Math.min(i, WARM) * 15,
				easing: 'ease',
				fill: 'backwards'
			})
		);
	});

	let order: string[] = [];
	let cards: MemberRow[] = $state([]);
	let pinTop: string | null = $state(null);
	let pinned: string | null = null;
	$effect(() => {
		const loaded = rows.rows;
		const pin = pinTop;
		const byId = new Map(loaded.map((r) => [r.id, r]));
		const openId = activeId;
		const editing = untrack(() => cards.find((r) => r.id === openId));
		if (editing && !byId.has(editing.id)) byId.set(editing.id, editing);
		let next = order.filter((id) => byId.has(id));
		const placed = new Set(next);
		let after = -1;
		for (const r of loaded) {
			if (placed.has(r.id)) {
				after = next.indexOf(r.id);
				continue;
			}
			next.splice(after + 1, 0, r.id);
			placed.add(r.id);
			after++;
		}
		if (pin && pin !== pinned && byId.has(pin)) {
			next = [pin, ...next.filter((id) => id !== pin)];
			pinned = pin;
		}
		order = next;
		cards = next.map((id) => byId.get(id)!);
	});

	let reloadTimer: ReturnType<typeof setTimeout> | null = null;
	let lastSig: string | null = null;
	$effect(() => {
		const sig = rows.signature();
		if (lastSig === null) {
			lastSig = sig;
			return;
		}
		if (sig === lastSig) return;
		lastSig = sig;
		order = [];
		if (reloadTimer) clearTimeout(reloadTimer);
		reloadTimer = setTimeout(() => rows.load(true), 100);
	});

	$effect(() => onSourceReconciled(() => rows.load(true)));

	onMount(() => {
		rows.load(!!returning);
		rows.init();
		return () => {
			watcher?.disconnect();
			if (reloadTimer) clearTimeout(reloadTimer);
		};
	});

	const makesTodo = $derived(rows.createCtx.tagGroupIds.includes('tag:todo'));
	let saving = $state(false);
	let draft = $state('');
	let draftTitle = $state('');
	const drafting = $derived(!!draft.trim() || !!draftTitle.trim());
	let draftEl: HTMLTextAreaElement | null = $state(null);

	function fitDraft() {
		if (!draftEl) return;
		draftEl.style.height = 'auto';
		if (draft) draftEl.style.height = `${draftEl.scrollHeight}px`;
	}

	function discardDraft() {
		draft = '';
		draftTitle = '';
		(document.activeElement as HTMLElement | null)?.blur();
		requestAnimationFrame(fitDraft);
	}

	async function saveDraft() {
		const text = draft.trim();
		if (saving || !drafting) return;
		saving = true;
		try {
			const id = await rows.create(draftTitle.trim() || stampTitle(), {}, [], text);
			if (!id) return;
			draft = '';
			draftTitle = '';
			requestAnimationFrame(fitDraft);
			if (!rows.rows.some((r) => r.id === id)) return;
			pinTop = id;
		} finally {
			saving = false;
		}
	}

	function onDraftKey(e: KeyboardEvent) {
		if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
			e.preventDefault();
			void saveDraft();
		} else if (e.key === 'Escape') draftEl?.blur();
	}

	function onTitleKey(e: KeyboardEvent) {
		if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
			e.preventDefault();
			void saveDraft();
		} else if (e.key === 'Enter' || e.key === 'ArrowDown') {
			e.preventDefault();
			draftEl?.focus();
		} else if (e.key === 'Escape') (e.currentTarget as HTMLElement).blur();
	}

	export function reload() {
		void rows.load(true);
	}
</script>

{#if rows.error}
	<p class="error">{rows.error}</p>
{/if}

<div
	class="feed-face"
	class:returning={!!returning}
	class:waiting={!ready && cards.length > 0}
	data-arrows=".feed-card"
	bind:this={faceEl}
>
	{#if composer && (!rows.query || drafting)}
		<div class="composer">
			<input
				class="draft-title"
				type="text"
				placeholder="Title"
				spellcheck="false"
				bind:value={draftTitle}
				readonly={saving}
				use:nameGuard
				onkeydown={onTitleKey}
			/>
			<textarea
				bind:this={draftEl}
				bind:value={draft}
				placeholder={makesTodo ? 'Write a todo…' : 'Write something…'}
				readonly={saving}
				oninput={fitDraft}
				onkeydown={onDraftKey}></textarea>
			<div class="draft-foot" class:on={drafting} inert={!drafting}>
				<span class="hint">Ctrl+Enter to save</span>
				<button class="quiet" type="button" onclick={discardDraft}>Discard</button>
				<button class="save primary" type="button" disabled={saving} onclick={saveDraft}>
					Save
				</button>
			</div>
		</div>
	{/if}

	{#each cards as row, i (row.id)}
		{@const slim = slimmed(row)}
		{@const near = open.has(row.id) || activeId === row.id || (!returning && !ready && i < WARM)}
		<div
			class="cell"
			data-cell={row.id}
			style:height={near
				? null
				: `${(slim ? SLIM_HEIGHT : (heightOf(row.id) ?? estimate)) * zoom}px`}
			use:windowed
		>
			{#if near}
				<FeedCard
					{row}
					hit={rows.searchHits[row.id]}
					tint={tintOf(row)}
					place={places.of(row)}
					sharing={rows.sharing(row)}
					onToday={rows.onToday(row)}
					tags={rows.tagSlugsFor(row.id).filter((s) => !rows.hiddenTags.has(s))}
					date={cardDate(view, face, row)}
					done={doneField && rows.memberOf(row, doneField) ? checkDone(row, doneField) : null}
					{slim}
					onBody={(blank) => row.bodyless !== blank && rows.setBodyless(row.id, blank)}
					onToggle={rows.canEdit(row) ? () => doneField && rows.toggle(row, doneField) : undefined}
					warm={warmFor(row.id, i)}
					{estimate}
					{zoom}
					moveable={moveable && rows.canMove(row)}
					{editor}
					{settings}
					active={activeId === row.id}
					onActivate={() => setActive(row.id)}
					onClose={() => setActive(null)}
					onChanged={() => rows.load(true)}
					onSettled={() => settle(row.id)}
					onOpen={onOpenRow}
					onMenu={(e) => editors.menu(e, row.id)}
				>
					{#snippet values()}
						<RowChips {row} {rows} fields={lineFields} skipTag="todo" />
					{/snippet}
				</FeedCard>
			{/if}
		</div>
	{/each}

	{#if rows.loading}
		<div class="foot"></div>
	{:else if rows.rows.length === 0}
		<div class="foot">{rows.query ? 'No matches' : 'No documents'}</div>
	{:else if rows.total > rows.rows.length}
		{@const rest = rows.total - rows.rows.length}
		{#key rows.rows.length}
			<button
				class="foot more"
				type="button"
				style:height="{rest * (estimate * zoom + GAP) - GAP}px"
				use:autoMore
				onclick={showMore}
			>
				{rest} more
			</button>
		{/key}
	{/if}
</div>

<RowEditors bind:this={editors} {view} {rows} onOpen={onOpenRow} />

<style>
	.feed-face {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding-top: 20px;
	}

	.cell {
		flex-shrink: 0;
	}

	.waiting > .cell {
		opacity: 0;
	}

	.returning:not(.waiting) {
		transition: opacity 100ms ease-out;
	}

	.returning.waiting {
		opacity: 0;
	}

	.composer {
		position: relative;
		flex-shrink: 0;
		box-sizing: border-box;
		width: 100%;
		max-width: var(--row-width);
		margin: 0 auto;
		border-radius: 8px;
		background: transparent;
		box-shadow: inset 0 0 0 1px var(--color-border);
		transition: background 110ms ease;
	}

	.composer:hover,
	.composer:focus-within {
		background: var(--chip-bg);
	}

	.composer textarea {
		display: block;
		box-sizing: border-box;
		width: 100%;
		min-height: 96px;
		padding: 6px 16px 48px;
		border: none;
		border-radius: 8px;
		outline: none;
		background: transparent;
		resize: none;
		overflow: hidden;
		font-family: var(--font-ui);
		font-size: 13px;
		line-height: 1.55;
		color: var(--color-text-secondary);
	}

	.composer textarea::placeholder {
		color: var(--color-ui-muted);
	}

	.draft-title::placeholder {
		font-style: italic;
		color: var(--color-ui-muted);
	}

	.draft-title {
		display: block;
		box-sizing: border-box;
		width: 100%;
		position: relative;
		padding: 15px 16px 0;
		border: none;
		outline: none;
		background: transparent;
		font-family: var(--font-ui);
		font-size: 15px;
		font-weight: 400;
		line-height: 20px;
		color: var(--color-text-secondary);
	}

	.draft-foot {
		position: absolute;
		right: 12px;
		bottom: 12px;
		left: 16px;
		display: flex;
		align-items: center;
		gap: 8px;
		font-family: var(--font-ui);
		opacity: 0;
		transform: translateY(4px);
		pointer-events: none;
		transition:
			opacity 110ms ease,
			transform 110ms ease;
	}

	.draft-foot.on {
		opacity: 1;
		transform: none;
	}

	.draft-foot.on button {
		pointer-events: auto;
	}

	.hint {
		margin-right: auto;
		font-size: 12px;
		color: var(--color-ui-dulled);
	}

	.quiet,
	.save {
		height: 28px;
		padding: 0 14px;
		border: none;
		border-radius: 8px;
		font-family: var(--font-ui);
		font-size: 13px;
		cursor: pointer;
	}

	.quiet {
		background: transparent;
		color: var(--color-text-secondary);
	}

	.quiet:hover {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	.save {
		background: var(--color-accent);
		color: var(--color-accent-contrast);
		font-weight: 600;
	}

	.save:hover {
		filter: brightness(1.08);
	}

	.error {
		margin: 0 0 12px;
		font-family: var(--font-ui);
		font-size: 13px;
		color: var(--error-fg);
	}

	.foot {
		padding: 16px 0;
		border: none;
		background: transparent;
		font-family: var(--font-ui);
		font-size: 12px;
		text-align: center;
		color: var(--color-ui-muted);
	}

	.more {
		display: flex;
		flex-shrink: 0;
		justify-content: center;
		align-items: flex-start;
		cursor: pointer;
	}

	.more:hover:not(:disabled) {
		color: var(--color-text-secondary);
	}

	.more:disabled {
		cursor: default;
	}
</style>
