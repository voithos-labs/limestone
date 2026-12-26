<script lang="ts">
	import { modal } from '#lib/focus.js';
	import { clickAway } from '#lib/overlays.svelte.js';

	let {
		open = $bindable(false),
		minLength,
		onSave,
		describe
	}: {
		open: boolean;
		minLength: number;
		onSave: (current: string, next: string) => Promise<void>;
		describe: (e: unknown) => string;
	} = $props();

	let current = $state('');
	let next = $state('');
	let busy = $state(false);
	let error = $state('');
	const ready = $derived(current.length > 0 && next.length >= minLength);

	function focus(node: HTMLInputElement) {
		node.focus();
	}

	async function submit() {
		if (!ready || busy) return;
		busy = true;
		error = '';
		try {
			await onSave(current, next);
			open = false;
		} catch (e) {
			error = describe(e);
		} finally {
			busy = false;
		}
	}

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape') open = false;
		else if (e.key === 'Enter') {
			e.preventDefault();
			submit();
		}
	}

	$effect(() => {
		if (open) {
			current = '';
			next = '';
			error = '';
			busy = false;
		}
	});
</script>

{#if open}
	<div
		class="overlay dialog-layer"
		onclick={clickAway(() => (open = false))}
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
			<h3 class="title">Change password</h3>

			<label class="field">
				<span class="label">Current password</span>
				<input type="password" autocomplete="current-password" bind:value={current} use:focus />
			</label>

			<label class="field">
				<span class="label">New password</span>
				<input type="password" autocomplete="new-password" bind:value={next} />
			</label>

			<p class="note" class:error={!!error}>
				{#if error}
					{error}
				{:else}
					At least {minLength} characters.<br />
					Your other devices will be signed out.
				{/if}
			</p>

			<div class="actions">
				<button class="btn" type="button" onclick={() => (open = false)}>Cancel</button>
				<button class="btn primary" type="button" disabled={busy || !ready} onclick={submit}>
					Save
				</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.dialog {
		--w: min(380px, 100vw - 32px);
		padding: 20px;
	}

	.title {
		margin: 0 0 16px;
		font-size: 15px;
		font-weight: 600;
		letter-spacing: -0.01em;
		color: var(--color-text-primary);
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: 5px;
		margin-bottom: 14px;
	}

	.label {
		font-size: 12px;
		font-weight: 500;
		color: var(--color-ui-muted);
	}

	.field input {
		width: 100%;
		height: 32px;
		box-sizing: border-box;
		padding: 0 10px;
		border: 0;
		border-radius: 8px;
		outline: none;
		background: var(--chip-bg);
		color: var(--color-text-primary);
		font-family: var(--font-ui);
		font-size: 13px;
		transition: background-color 120ms ease;
	}

	.field input:hover,
	.field input:focus {
		background: var(--chip-bg-hover);
	}

	.note {
		margin: 0 0 14px;
		font-size: 12px;
		line-height: 1.4;
		color: var(--color-ui-muted);
	}

	.note.error {
		color: var(--error-fg);
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 4px;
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
</style>
