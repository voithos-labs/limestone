<script lang="ts">
	import type View from '#lib/models/View.svelte.js';
	import type { FilterNode, MemberRow, ViewFace } from '#lib/models/View.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import { onSourceReconciled } from '#lib/models/Source.js';
	import { FaceRows } from '#lib/views/FaceRows.svelte.js';
	import FeedCard from '../FeedCard.svelte';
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

	const FIRST = 20;
	const STEP = 10;
	let shown = $state(FIRST);
	const rows = new FaceRows(
		() => view,
		() => face,
		() => scope,
		() => shown
	);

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
	$effect(() => {
		const fresh = rows.rows;
		const byId = new Map(fresh.map((r) => [r.id, r]));
		const next = order.filter((id) => byId.has(id));
		const placed = new Set(next);
		let after = -1;
		for (const r of fresh) {
			if (placed.has(r.id)) {
				after = next.indexOf(r.id);
				continue;
			}
			next.splice(after + 1, 0, r.id);
			placed.add(r.id);
			after++;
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

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape' && activeId) activeId = null;
	}
</script>

{#if rows.error}
	<p class="error">{rows.error}</p>
{/if}

<div class="feed-face" onkeydown={onKey} role="presentation">
	{#each cards as row, i (row.id)}
		<FeedCard
			{row}
			warm={warmFor(row.id, i)}
			{editor}
			{settings}
			active={activeId === row.id}
			onActivate={() => (activeId = row.id)}
			onOpen={onOpenRow}
		/>
	{/each}

	{#if rows.loading}
		<div class="foot"></div>
	{:else if rows.rows.length === 0}
		<div class="foot">{rows.query ? 'No matches' : 'No documents'}</div>
	{:else if rows.total > rows.rows.length}
		<button class="foot more" type="button" onclick={showMore}>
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
