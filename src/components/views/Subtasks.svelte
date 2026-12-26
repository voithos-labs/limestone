<script lang="ts">
	import { untrack } from 'svelte';
	import { invoke } from '@tauri-apps/api/core';
	import { Check } from '@lucide/svelte';
	import type { MemberRow } from '#lib/models/View.svelte.js';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { mark, reportError } from '#lib/overlays.svelte.js';
	import { stripMd, type FaceRows } from '#lib/views/FaceRows.svelte.js';
	import { readBoxes, setBox, type Box } from '#lib/views/repeat.js';
	import { changeBody } from '#lib/views/repeating.js';

	let { row, rows }: { row: MemberRow; rows: FaceRows } = $props();

	let boxes: Box[] = $state.raw([]);
	const canEdit = $derived(cloudStatus.canEdit(row.source_id, row.rel_path, row.id));

	const version = $derived(`${row.id} ${row.updated_at}`);

	$effect(() => {
		void version;
		untrack(read);
	});

	async function read() {
		try {
			const raw = await invoke<string>('read_document', {
				sourceId: row.source_id,
				relPath: row.rel_path
			});
			boxes = readBoxes(MarkdownHandle.stripFence(raw));
		} catch (e) {
			console.error('subtasks read failed', e);
		}
	}

	async function toggle(box: Box) {
		const on = !box.on;
		boxes = boxes.map((b) => (b === box ? { ...b, on } : b));
		rows.setSubtasks(row.id, boxes);
		try {
			await changeBody(row, (body) => setBox(body, box, on));
		} catch (e) {
			reportError(e, `${mark('note', row.title)} couldn't be saved.`, () => toggle(box));
		}
		await read();
		rows.setSubtasks(row.id, boxes);
	}
</script>

<div class="steps">
	{#each boxes as box (box.line)}
		<button
			class="step"
			class:done={box.on}
			type="button"
			role="checkbox"
			aria-checked={box.on}
			disabled={!canEdit}
			onclick={() => toggle(box)}
		>
			<span class="box"><Check size={10} strokeWidth={3} /></span>
			<span class="text">{stripMd(box.text)}</span>
		</button>
	{/each}
</div>

<style>
	.steps {
		margin: 0 -10px 4px;
		zoom: var(--view-zoom, 1);
	}

	.step {
		display: flex;
		align-items: center;
		gap: 10px;
		box-sizing: border-box;
		width: 100%;
		height: 30px;
		padding: 0 10px 0 var(--subtask-indent, 38px);
		border: none;
		border-radius: 8px;
		background: transparent;
		font: inherit;
		font-size: 13px;
		text-align: left;
		color: var(--color-text-primary);
		cursor: pointer;
	}

	.step:disabled {
		cursor: default;
	}

	.step:hover:enabled,
	.step:focus-visible {
		background: var(--chip-bg);
	}

	.box {
		display: grid;
		place-items: center;
		flex-shrink: 0;
		box-sizing: border-box;
		width: 16px;
		height: 16px;
		border: 1.5px solid var(--color-ui-muted);
		border-radius: 5px;
		color: transparent;
	}

	.done .box {
		border-color: var(--color-accent);
		background: var(--color-accent);
		color: var(--color-accent-contrast);
	}

	.text {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.done .text {
		color: var(--color-ui-muted);
		text-decoration: line-through;
	}
</style>
