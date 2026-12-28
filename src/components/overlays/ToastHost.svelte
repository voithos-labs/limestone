<script lang="ts">
	import { splitMessage, toastParts, toasts, type Toast } from '#lib/overlays.svelte.js';
	import { CircleArrowUp, FileX, Info, TriangleAlert, X } from '@lucide/svelte';
	import MarkText from '../ui/MarkText.svelte';
	import NoticeRow from '../ui/NoticeRow.svelte';

	function act(t: Toast) {
		t.action?.run();
		toasts.dismiss(t.id);
	}

	function plain(text: string): string {
		return toastParts(text)
			.map((part) => part.text)
			.join('')
			.replace(/\.$/, '');
	}

	function tile(t: Toast) {
		if (t.icon) return t.icon;
		if (t.variant === 'update') return CircleArrowUp;
		if (t.variant === 'info') return Info;
		return toastParts(t.message).some((part) => part.kind === 'note') ? FileX : TriangleAlert;
	}
</script>

<div class="toast-host" role="status" aria-live="polite">
	{#each toasts.items as t (t.id)}
		{@const [title, detail] = splitMessage(t.message)}
		{#if t.variant === 'info' && t.passing && !t.person && !t.icon && !detail}
			<div class="toast pill">
				<span class="pill-text">{plain(title)}</span>
				{#if t.action}
					<button class="pill-action" onclick={() => act(t)}>{t.action.label}</button>
				{/if}
			</div>
		{:else}
			<div class="toast row">
				<NoticeRow
					icon={t.person ? undefined : tile(t)}
					person={t.person}
					title={plain(title)}
					detail={detail ? says : null}
					error={t.variant === 'error'}
					wrap
				>
					{#snippet action()}
						{#if t.action}
							<button class="notice-action" onclick={() => act(t)}>{t.action.label}</button>
						{/if}
					{/snippet}
				</NoticeRow>
				<button class="close" aria-label="Dismiss" onclick={() => toasts.dismiss(t.id)}>
					<X size={11} strokeWidth={2.25} />
				</button>
			</div>
			{#snippet says()}<MarkText text={detail ?? ''} />{/snippet}
		{/if}
	{/each}
</div>

<style>
	.toast-host {
		position: fixed;
		bottom: 20px;
		right: 20px;
		z-index: 3000;
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 8px;
		max-width: calc(100vw - 40px);
	}

	.toast {
		box-shadow: var(--menu-shadow);
		animation: toast-pop 0.16s ease-out;
	}

	@keyframes toast-pop {
		from {
			opacity: 0;
			transform: translateY(6px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	.row {
		position: relative;
		box-sizing: border-box;
		width: 340px;
		max-width: 100%;
		padding: 10px 12px;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: var(--color-bg);
	}

	.close {
		position: absolute;
		top: -8px;
		right: -8px;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		height: 20px;
		padding: 0;
		border: 1px solid var(--color-border);
		border-radius: 50%;
		background: var(--color-bg);
		color: var(--color-ui-dulled);
		cursor: pointer;
		opacity: 0;
	}

	.row:hover .close,
	.close:focus-visible {
		opacity: 1;
	}

	.close:hover {
		color: var(--color-text-primary);
	}

	.pill {
		display: flex;
		align-items: center;
		gap: 10px;
		box-sizing: border-box;
		height: 34px;
		max-width: 100%;
		padding: 0 6px 0 14px;
		border-radius: 17px;
		background: linear-gradient(var(--chip-bg), var(--chip-bg)), var(--color-bg);
		color: var(--color-text-secondary);
		font-family: var(--font-ui);
		font-size: 12.5px;
	}

	.pill-text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.pill-text:last-child {
		padding-right: 8px;
	}

	.pill-action {
		flex-shrink: 0;
		height: 24px;
		padding: 0 10px;
		border: none;
		border-radius: 12px;
		background: var(--chip-bg);
		color: var(--color-text-primary);
		font-family: var(--font-ui);
		font-size: 12.5px;
		font-weight: 600;
		cursor: pointer;
	}

	.pill-action:hover {
		background: var(--chip-bg-hover);
	}
</style>
