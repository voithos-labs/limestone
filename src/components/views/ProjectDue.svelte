<script lang="ts" module>
	import { FaceRows } from '#lib/views/FaceRows.svelte.js';

	class DueRows extends FaceRows {
		override get query(): string {
			return '';
		}
	}
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import { Check } from '@lucide/svelte';
	import type View from '#lib/models/View.svelte.js';
	import { ViewFace, TODO_DONE, type FilterNode } from '#lib/models/View.svelte.js';
	import { onSourceReconciled } from '#lib/models/Source.js';
	import { openHow, leave } from '#lib/views/FaceRows.svelte.js';
	import { dueState, rawStatefulValue } from '#lib/views/fieldValue.js';
	import { formatDateCompact } from '#lib/views/dateFormat.js';

	let {
		view,
		unit,
		onOpenRow
	}: {
		view: View;
		unit: string;
		onOpenRow?: (rowId: string, newTab?: boolean | 'side') => void;
	} = $props();

	const TODO = 'tag:todo';
	const LIMIT = 2;
	const fieldOf = (type: string) => view.fields.find((f) => f.type === type)?.id ?? '';
	const doneField = $derived(view.fields.find((f) => f.id === TODO_DONE));
	const dueField = $derived(view.fields.find((f) => f.id === `${TODO}/due`));
	const scope = $derived<FilterNode>({ field_id: fieldOf('folder'), op: 'in', value: unit });

	const todoFace = untrack(() =>
		ViewFace.create(
			'list',
			[],
			{
				op: 'and',
				children: [
					{ field_id: fieldOf('tags'), op: 'has_any', value: [TODO] },
					{ field_id: TODO_DONE, op: 'eq', value: false }
				]
			},
			[{ field_id: `${TODO}/due`, direction: 'asc', nulls: 'last' }]
		)
	);
	const noteFace = untrack(() =>
		ViewFace.create('list', [], {
			op: 'and',
			children: [{ field_id: fieldOf('tags'), op: 'has_none', value: [TODO] }]
		})
	);

	const rows = new DueRows(
		() => view,
		() => todoFace,
		() => scope,
		() => LIMIT
	);
	let latest: { id: string; title: string } | null = $state(null);

	async function load() {
		void rows.load(true);
		const [note] = await view.getMembers({ face: noteFace, scope, limit: 1 }).catch((e) => {
			console.error('load latest note failed', e);
			return [];
		});
		latest = note ? { id: note.id, title: note.title } : null;
	}

	$effect(() => {
		void rows.signature();
		untrack(() => void load());
	});
	$effect(() => onSourceReconciled(() => void load()));

	function open(e: MouseEvent, id: string) {
		e.stopPropagation();
		onOpenRow?.(id, openHow(e));
	}
</script>

<div class="due">
	{#each rows.rows as row (row.id)}
		{@const state = dueField ? dueState(row, dueField) : null}
		{@const date = dueField ? (rawStatefulValue(row, dueField) as string | null) : null}
		<div class="todo" data-id={row.id} out:leave={{ mode: 'row' }}>
			<button
				class="check"
				type="button"
				role="checkbox"
				aria-checked="false"
				aria-label="Mark done"
				onclick={(e) => {
					e.stopPropagation();
					if (doneField) rows.toggle(row, doneField);
				}}
			>
				<span class="box"><Check size={11} strokeWidth={3} /></span>
			</button>
			<button class="title focus-line" type="button" onclick={(e) => open(e, row.id)}>
				{row.title || 'untitled'}
			</button>
			{#if date}<time class:hot={!!state}>{formatDateCompact(date)}</time>{/if}
		</div>
	{/each}
	{#if !rows.loading && rows.rows.length === 0}
		<div class="todo none">Nothing due</div>
	{/if}
	<div class="foot">
		{#if latest}
			{@const note = latest}
			<button
				class="title"
				type="button"
				title="Latest note"
				data-id={note.id}
				onclick={(e) => open(e, note.id)}
			>
				{note.title || 'untitled'}
			</button>
		{/if}
		{#if rows.total > rows.rows.length}
			<span class="rest">{rows.total - rows.rows.length} more</span>
		{/if}
	</div>
</div>

<style>
	.due {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		font-size: 13px;
	}

	.todo {
		display: flex;
		align-items: center;
		gap: 9px;
		height: 25px;
		min-width: 0;
	}

	.none {
		color: var(--color-ui-muted);
	}

	.check {
		display: inline-flex;
		flex-shrink: 0;
		margin: -4px;
		padding: 4px;
		border: none;
		background: transparent;
		cursor: pointer;
	}

	.box {
		display: grid;
		place-items: center;
		box-sizing: border-box;
		width: 15px;
		height: 15px;
		border: 1.5px solid var(--color-ui-muted);
		border-radius: 4px;
		color: transparent;
	}

	.check:hover .box {
		border-color: var(--color-accent);
		color: var(--color-ui-muted);
	}

	.title {
		min-width: 0;
		padding: 0;
		overflow: hidden;
		border: none;
		background: transparent;
		font: inherit;
		text-align: left;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--color-text-secondary);
		cursor: pointer;
	}

	.title:hover {
		color: var(--color-text-primary);
		text-decoration: underline;
		text-underline-offset: 3px;
	}

	time {
		margin-left: auto;
		flex-shrink: 0;
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	time.hot {
		color: var(--error-fg);
	}

	.foot {
		display: flex;
		align-items: center;
		gap: 12px;
		height: 18px;
		margin-top: auto;
		padding-top: 10px;
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.foot .title {
		color: inherit;
	}

	.rest {
		flex-shrink: 0;
		margin-left: auto;
	}
</style>
