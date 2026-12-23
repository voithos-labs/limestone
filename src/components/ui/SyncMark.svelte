<script lang="ts">
	import { CloudAlert, CloudCheck, CloudOff, HardDrive, TriangleAlert } from '@lucide/svelte';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';

	let {
		sourceId,
		docId,
		size = 14,
		text = false,
		cloud = false
	}: {
		sourceId: string;
		docId?: string;
		size?: number;
		text?: boolean;
		cloud?: boolean;
	} = $props();

	const sync = $derived(cloudStatus.summary(sourceId, docId));
</script>

{#if sync.kind !== 'none'}
	<span class="sync-mark" title={text || cloud ? undefined : sync.label}>
		{#if sync.kind === 'synced'}
			<CloudCheck {size} strokeWidth={1.75} />
		{:else if sync.kind === 'syncing'}
			<svg
				xmlns="http://www.w3.org/2000/svg"
				width={size}
				height={size}
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="1.75"
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				<path d="M5.516 16.07A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 3.501 7.327" />
				<path class="spin" d="M13 15v6" />
			</svg>
		{:else if sync.kind === 'attention' && cloud}
			<CloudAlert {size} strokeWidth={1.75} />
		{:else if sync.kind === 'attention'}
			<TriangleAlert {size} strokeWidth={1.75} />
		{:else if sync.kind === 'local'}
			<HardDrive {size} strokeWidth={1.75} />
		{:else}
			<CloudOff {size} strokeWidth={1.75} />
		{/if}
		{#if text}<span>{sync.label}</span>{/if}
	</span>
{/if}

<style>
	.sync-mark {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-family: var(--font-ui);
		font-size: 12px;
		line-height: 1.35;
		color: var(--color-ui-muted);
	}

	.sync-mark :global(svg) {
		flex-shrink: 0;
	}

	.spin {
		transform-origin: 13px 18px;
		animation: sync-spin 0.9s linear infinite;
	}

	@keyframes sync-spin {
		to {
			transform: rotate(360deg);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.spin {
			animation: none;
		}
	}
</style>
