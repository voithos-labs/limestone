<script lang="ts">
	import { modal } from '#lib/focus.js';
	import Avatar from '../ui/Avatar.svelte';
	import { clickAway } from '#lib/overlays.svelte.js';

	let {
		open = $bindable(false),
		seed,
		name,
		email,
		plan,
		onSave,
		describe
	}: {
		open: boolean;
		seed: string;
		name: string;
		email: string;
		plan: string;
		onSave: (name: string) => Promise<void>;
		describe: (e: unknown) => string;
	} = $props();

	let draft = $state('');
	let busy = $state(false);
	let error = $state('');
	const shown = $derived(draft.trim());

	function focus(node: HTMLInputElement) {
		node.focus();
		node.select();
	}

	async function submit() {
		if (busy) return;
		busy = true;
		error = '';
		try {
			await onSave(shown);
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
			draft = name;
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
			<div class="card">
				<Avatar {seed} name={shown || email} size={64} />
				<span class="name" class:unset={!shown}>{shown || 'No display name'}</span>
				<span class="sub">{email}</span>
				<span class="sub">{plan}</span>
			</div>

			<label class="field">
				<span class="label">Display name</span>
				<input type="text" autocomplete="name" maxlength={80} bind:value={draft} use:focus />
			</label>

			{#if error}
				<p class="note error">{error}</p>
			{/if}

			<div class="actions">
				<button class="btn" type="button" onclick={() => (open = false)}>Cancel</button>
				<button class="btn primary" type="button" disabled={busy} onclick={submit}>Save</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.dialog {
		--w: min(340px, 100vw - 32px);
		padding: 20px;
	}

	.card {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
		margin: 6px 0 20px;
		text-align: center;
	}

	.name {
		margin-top: 10px;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 16px;
		font-weight: 600;
		letter-spacing: -0.01em;
		color: var(--color-text-primary);
	}

	.name.unset {
		color: var(--color-ui-muted);
	}

	.sub {
		font-size: 12px;
		color: var(--color-ui-muted);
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
