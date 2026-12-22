<script lang="ts">
	import { nameGuard } from '#lib/util/paths.js';
	import type View from '#lib/models/View.svelte.js';
	import type { FilterNode, MemberRow, ViewFace } from '#lib/models/View.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import { onSourceReconciled } from '#lib/models/Source.js';
	import { FaceRows } from '#lib/views/FaceRows.svelte.js';
	import FeedCard, { scrollerOf } from '../FeedCard.svelte';
	import { isStatusField } from '#lib/models/View.svelte.js';
	import { statefulValue, statusOf, statusColor, tagClass } from '#lib/views/fieldValue.js';
	import Doc, { type AnyDoc } from '#lib/models/Doc.js';
	import { onMount } from 'svelte';

	let {
		view,
		face,
		editor,
		settings,
		onOpenRow,
		scope = null
	}: {
		view: View;
		face: ViewFace;
		editor: EditorState;
		settings: SettingsState;
		onOpenRow?: (rowId: string, newTab?: boolean | 'side') => void;
		scope?: FilterNode | null;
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
	const rows = new FaceRows(
		() => view,
		() => face,
		() => scope,
		() => shown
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
		shown += STEP;
		rows.load(true);
	}

	let activeId: string | null = $state(null);

	const WARM = 6;
	const warm = new Map<string, Promise<AnyDoc>>();
	function warmFor(id: string, index: number): Promise<AnyDoc> | undefined {
		if (index >= WARM) return warm.get(id);
		let p = warm.get(id);
		if (!p) {
			p = Doc.load(id);
			p.catch(() => {});
			warm.set(id, p);
		}
		return p;
	}

	let order: string[] = [];
	let cards: MemberRow[] = $state([]);
	let pinTop: string | null = $state(null);
	let pinned: string | null = null;
	$effect(() => {
		const loaded = rows.rows;
		const pin = pinTop;
		const byId = new Map(loaded.map((r) => [r.id, r]));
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
		rows.load();
		rows.init();
		return () => {
			if (reloadTimer) clearTimeout(reloadTimer);
		};
	});

	const makesTodo = $derived(rows.createCtx.tagGroupIds.includes('tag:todo'));
	let saving = $state(false);
	let draft = $state('');
	let draftTitle = $state('');
	const drafting = $derived(!!draft.trim() || !!draftTitle.trim());
	let draftEl: HTMLTextAreaElement | null = $state(null);
	let fresh: string | null = $state(null);

	function stampTitle(): string {
		const d = new Date();
		const two = (n: number) => String(n).padStart(2, '0');
		return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;
	}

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
			fresh = id;
			pinTop = id;
			activeId = id;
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

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape' && activeId) activeId = null;
	}
</script>

{#if rows.error}
	<p class="error">{rows.error}</p>
{/if}

<div class="feed-face" onkeydown={onKey} role="presentation">
	{#if !rows.query || drafting}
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
				<button class="save" type="button" disabled={saving} onclick={saveDraft}>Save</button>
			</div>
		</div>
	{/if}

	{#each cards as row, i (row.id)}
		<FeedCard
			{row}
			hit={rows.searchHits[row.id]}
			tint={tintOf(row)}
			warm={warmFor(row.id, i)}
			{editor}
			{settings}
			active={activeId === row.id}
			autofocus={fresh === row.id && activeId === row.id ? 'title' : false}
			onActivate={() => (activeId = row.id)}
			onOpen={onOpenRow}
		/>
	{/each}

	{#if rows.loading}
		<div class="foot"></div>
	{:else if rows.rows.length === 0}
		<div class="foot">{rows.query ? 'No matches' : 'No documents'}</div>
	{:else if rows.total > rows.rows.length}
		<button class="foot more" type="button" use:autoMore onclick={showMore}>
			{rows.total - rows.rows.length} more
		</button>
	{/if}
</div>

<style>
	.feed-face {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding-top: 20px;
	}

	.composer {
		position: relative;
		flex-shrink: 0;
		box-sizing: border-box;
		width: 100%;
		max-width: var(--page-max-width, 1200px);
		margin: 0 auto;
		border-radius: 8px;
		background: transparent;
		box-shadow: inset 0 0 0 1px var(--color-border);
		transition: background 110ms ease;
	}

	.composer:hover,
	.composer:focus-within {
		background: var(--card-bg);
	}

	:global(:root[data-theme-type='light']) .composer:hover,
	:global(:root[data-theme-type='light']) .composer:focus-within {
		background: rgba(0, 0, 0, 0.025);
	}

	.composer textarea {
		display: block;
		box-sizing: border-box;
		width: 100%;
		min-height: 96px;
		padding: 6px 24px 52px;
		border: none;
		border-radius: 8px;
		outline: none;
		background: transparent;
		resize: none;
		overflow: hidden;
		font-family: var(--font-ui);
		font-size: 15px;
		line-height: 1.5;
		color: var(--color-text-primary);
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
		padding: 19px 24px 0;
		border: none;
		outline: none;
		background: transparent;
		font-family: var(--font-ui);
		font-size: 18px;
		font-weight: 400;
		line-height: 1.4;
		color: var(--color-text-primary);
	}

	.draft-foot {
		position: absolute;
		right: 12px;
		bottom: 12px;
		left: 24px;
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
		cursor: pointer;
	}

	.more:hover:not(:disabled) {
		color: var(--color-text-secondary);
	}

	.more:disabled {
		cursor: default;
	}
</style>
