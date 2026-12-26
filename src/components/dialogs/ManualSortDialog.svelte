<script lang="ts">
	import { modal } from '#lib/focus.js';
	import { clickAway, manualSortPrompt } from '#lib/overlays.svelte.js';

	const asked = $derived(manualSortPrompt.current);

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape') manualSortPrompt.answer(false);
	}

	function focus(node: HTMLButtonElement) {
		node.focus();
	}
</script>

{#if asked}
	<div
		class="overlay dialog-layer"
		onclick={clickAway(() => manualSortPrompt.answer(false))}
		onkeydown={onKey}
		role="presentation"
	>
		<div
			class="dialog"
			onclick={(e) => e.stopPropagation()}
			onkeydown={onKey}
			use:modal
			role="dialog"
			tabindex="-1"
		>
			<h3 class="title">Switch to manual order?</h3>
			<p class="what">
				{#if asked.sortedBy}
					This view is sorted by <code class="field">{asked.sortedBy}</code>, so a dragged row goes
					back to its sorted place.
				{:else}
					This view uses the default order, so a dragged row goes back to its place.
				{/if}
			</p>
			<p class="hint">
				Manual order keeps rows where you drop them, starting from the order you see now. You can
				pick another sort again from the filter menu.
			</p>

			<div class="actions">
				<button class="btn" type="button" onclick={() => manualSortPrompt.answer(false)}>
					Keep sort
				</button>
				<button
					class="btn primary"
					type="button"
					use:focus
					onclick={() => manualSortPrompt.answer(true)}
				>
					Switch to manual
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
		line-height: 1.45;
		color: var(--color-text-primary);
	}

	.field {
		padding: 1px 5px;
		border-radius: 4px;
		background: var(--chip-bg);
		font-family: var(--font-mono);
		font-size: 12px;
	}

	.hint {
		margin: 0 0 16px;
		font-size: 12px;
		line-height: 1.45;
		color: var(--color-ui-muted);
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
</style>
