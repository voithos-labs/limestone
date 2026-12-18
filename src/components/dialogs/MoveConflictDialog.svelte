<script lang="ts">
	import { moveConflict, shareMove, type ConflictChoice } from '#lib/views/move.svelte.js';
	import { mark } from '#lib/overlays.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import ConfirmDialog from './ConfirmDialog.svelte';
	import MarkText from '../ui/MarkText.svelte';
	import type Session from '#lib/models/Session.svelte.js';

	let { session }: { session: Session } = $props();

	$effect(() => {
		moveConflict.onReplaced = (docId) => {
			for (const editor of session.editors) {
				for (const t of [...editor.tabs, editor.preview]) {
					if (t?.content.type === 'markdown' && t.content.handle.id === docId)
						editor.closeTab(t.id, false);
				}
			}
		};
		shareMove.onMoved = (docId, copy) => {
			for (const editor of session.editors) {
				for (const t of [...editor.tabs]) {
					if (t.content.type === 'markdown' && t.content.handle.id === docId)
						editor.replaceTab(t.id, TabState.forDoc(copy));
				}
				const p = editor.preview;
				if (p?.content.type === 'markdown' && p.content.handle.id === docId)
					editor.closeTab(p.id, false);
			}
		};
		return () => (moveConflict.onReplaced = shareMove.onMoved = null);
	});

	const conflict = $derived(moveConflict.current);
	let all = $state(false);

	$effect(() => {
		if (conflict) all = false;
	});

	function answer(choice: ConflictChoice) {
		moveConflict.answer(choice, all);
	}

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape') answer('cancel');
	}

	function focus(node: HTMLButtonElement) {
		node.focus();
	}
</script>

<ConfirmDialog
	bind:open={() => !!shareMove.current, (open) => !open && shareMove.close()}
	title={shareMove.title}
	body={shareMove.error || shareMove.body}
	action={shareMove.busy ? 'Moving…' : shareMove.error ? 'Try again' : 'Move'}
	onConfirm={() => shareMove.run()}
/>

{#if conflict}
	<div class="overlay dialog-layer" onkeydown={onKey} role="presentation">
		<div class="dialog" onkeydown={onKey} role="dialog" tabindex="-1">
			<h3 class="title">Name already in use</h3>
			<p class="what">
				<MarkText
					text={`${conflict.into} already has a ${conflict.kind} named ${mark(conflict.kind, conflict.name)}.`}
				/>
			</p>
			<p class="hint">
				{#if conflict.kind === 'note'}
					Keep both adds a number to the moved note. Replace sends the existing one to the trash.
				{:else}
					Keep both adds a number to the moved folder.
				{/if}
			</p>

			{#if conflict.remaining > 0}
				<label class="all">
					<input type="checkbox" bind:checked={all} />
					Do this for the other {conflict.remaining}
					{conflict.remaining === 1 ? 'item' : 'items'} being moved
				</label>
			{/if}

			<div class="actions">
				<button class="btn" type="button" onclick={() => answer('cancel')}>
					{conflict.remaining > 0 ? 'Skip' : 'Cancel'}
				</button>
				{#if conflict.kind === 'note'}
					<button class="btn danger" type="button" onclick={() => answer('replace')}>
						Replace
					</button>
				{/if}
				<button class="btn primary" type="button" use:focus onclick={() => answer('keep')}>
					Keep both
				</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.dialog {
		--w: min(400px, 100vw - 32px);
		padding: 20px;
	}

	.title {
		margin: 0 0 12px;
		font-size: 15px;
		font-weight: 600;
		letter-spacing: -0.01em;
		color: var(--color-text-primary);
	}

	.what {
		margin: 0 0 6px;
		font-size: 13px;
		line-height: 26px;
		color: var(--color-text-primary);
	}

	.hint {
		margin: 0 0 16px;
		font-size: 12px;
		line-height: 1.45;
		color: var(--color-ui-muted);
	}

	.all {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0 0 16px;
		font-size: 12.5px;
		color: var(--color-text-secondary);
		cursor: pointer;
	}

	.all input {
		margin: 0;
		accent-color: var(--color-accent);
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}

	.btn {
		height: 32px;
		padding: 0 14px;
		border: none;
		border-radius: 8px;
		background: transparent;
		color: var(--color-text-secondary);
		font-family: var(--font-ui);
		font-size: 13px;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.btn:hover:not(:disabled) {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	.btn.primary {
		background: var(--color-accent);
		color: var(--color-accent-contrast);
		font-weight: 600;
	}

	.btn.primary:hover:not(:disabled) {
		background: var(--color-accent);
		color: var(--color-accent-contrast);
		filter: brightness(1.08);
	}

	.btn:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.btn.danger {
		color: var(--error-fg);
	}

	.btn.danger:hover:not(:disabled) {
		background: var(--error-bg);
		color: var(--error-fg);
	}
</style>
