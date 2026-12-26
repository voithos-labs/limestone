<script lang="ts">
	import { modal } from '#lib/focus.js';
	import { clickAway } from '#lib/overlays.svelte.js';

	let {
		open = $bindable(false),
		email,
		onRequest,
		onDelete,
		describe
	}: {
		open: boolean;
		email: string;
		onRequest: () => Promise<void>;
		onDelete: (code: string) => Promise<void>;
		describe: (e: unknown) => string;
	} = $props();

	let sent = $state(false);
	let code = $state('');
	let busy = $state(false);
	let error = $state('');
	let notice = $state('');

	function focus(node: HTMLElement) {
		node.focus();
	}

	async function request(again: boolean) {
		if (busy) return;
		busy = true;
		error = '';
		notice = '';
		try {
			await onRequest();
			sent = true;
			code = '';
			if (again) notice = `A new code was sent to ${email}.`;
		} catch (e) {
			error = describe(e);
		} finally {
			busy = false;
		}
	}

	async function submit() {
		if (busy || code.length !== 6) return;
		busy = true;
		error = '';
		notice = '';
		try {
			await onDelete(code);
			open = false;
		} catch (e) {
			error = describe(e);
		} finally {
			busy = false;
		}
	}

	function onCode(e: Event) {
		const input = e.target as HTMLInputElement;
		code = input.value.replace(/\D/g, '').slice(0, 6);
		input.value = code;
	}

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape') open = false;
		else if (e.key === 'Enter' && sent) {
			e.preventDefault();
			submit();
		}
	}

	$effect(() => {
		if (open) {
			sent = false;
			code = '';
			error = '';
			notice = '';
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
			<h3 class="title">Delete account</h3>

			{#if sent}
				<label class="field">
					<span class="label">Code</span>
					<input
						class="code"
						type="text"
						inputmode="numeric"
						autocomplete="one-time-code"
						placeholder="000000"
						value={code}
						oninput={onCode}
						use:focus
					/>
				</label>

				<p class="note" class:error={!!error}>
					{error || notice || `Enter the code sent to ${email} to delete your account.`}
				</p>

				<div class="actions">
					<button class="btn resend" type="button" disabled={busy} onclick={() => request(true)}>
						Send a new code
					</button>
					<button class="btn" type="button" onclick={() => (open = false)}>Cancel</button>
					<button
						class="btn primary danger"
						type="button"
						disabled={busy || code.length !== 6}
						onclick={submit}
					>
						Delete account
					</button>
				</div>
			{:else}
				{#if error}
					<p class="note error">{error}</p>
				{:else}
					<p class="note first">
						This deletes your account and everything it stores in the cloud. Notes on this device
						stay.
					</p>
					<p class="note">To confirm, a code will be sent to {email}.</p>
				{/if}

				<div class="actions">
					<button class="btn" type="button" onclick={() => (open = false)} use:focus>Cancel</button>
					<button
						class="btn primary danger"
						type="button"
						disabled={busy}
						onclick={() => request(false)}
					>
						Send code
					</button>
				</div>
			{/if}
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

	.field input.code {
		font-family: var(--font-mono);
		letter-spacing: 0.14em;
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

	.note.first {
		margin-bottom: 8px;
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

	.btn.primary.danger,
	.btn.primary.danger:hover:not(:disabled) {
		background: var(--error-bg);
		color: var(--error-fg);
	}

	.btn.resend {
		margin-right: auto;
		padding: 0 8px;
	}

	.btn:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
