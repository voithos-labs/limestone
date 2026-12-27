<script lang="ts">
	import { modal } from '#lib/focus.js';
	import { clickAway } from '#lib/overlays.svelte.js';

	let {
		open = $bindable(false),
		title,
		body,
		action,
		danger = false,
		other,
		onOther,
		onConfirm
	}: {
		open: boolean;
		title: string;
		body: string;
		action: string;
		danger?: boolean;
		other?: string;
		onOther?: () => unknown;
		onConfirm: () => unknown;
	} = $props();

	let busy = $state(false);

	function focus(node: HTMLElement) {
		node.focus();
	}

	async function confirm(run: () => unknown) {
		if (busy) return;
		busy = true;
		try {
			if ((await run()) !== false) open = false;
		} finally {
			busy = false;
		}
	}

	function onKey(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		e.stopPropagation();
		if (!busy) open = false;
	}
</script>

{#if open}
	<div
		class="overlay dialog-layer"
		onclick={clickAway(() => !busy && (open = false))}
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
			<h3 class="title">{title}</h3>
			<p class="body">{body}</p>
			<div class="actions">
				<button class="btn" type="button" disabled={busy} onclick={() => (open = false)} use:focus>
					Cancel
				</button>
				{#if other && onOther}
					<button class="btn" type="button" disabled={busy} onclick={() => confirm(onOther)}>
						{other}
					</button>
				{/if}
				<button
					class="btn primary"
					class:danger
					type="button"
					disabled={busy}
					onclick={() => confirm(onConfirm)}
				>
					{action}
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
		margin: 0 0 8px;
		font-size: 15px;
		font-weight: 600;
		letter-spacing: -0.01em;
		color: var(--color-text-primary);
		overflow-wrap: anywhere;
	}

	.body {
		margin: 0 0 18px;
		font-size: 13px;
		line-height: 1.5;
		color: var(--color-text-secondary);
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

	.btn.primary.danger,
	.btn.primary.danger:hover:not(:disabled) {
		background: var(--error-bg);
		color: var(--error-fg);
	}

	.btn:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
