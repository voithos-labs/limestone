<script lang="ts">
	import { Eye, Users, UserX } from '@lucide/svelte';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';

	let {
		sourceId,
		relPath,
		docId,
		text = false,
		onOpen
	}: {
		sourceId: string;
		relPath: string;
		docId?: string;
		text?: boolean;
		onOpen?: () => void;
	} = $props();

	const guest = $derived(cloudStatus.guest(sourceId));
	const access = $derived(cloudStatus.access(sourceId, relPath, docId));
	const people = $derived(cloudStatus.people(sourceId, relPath, docId));
	const owner = $derived(guest?.owner.name || guest?.owner.email || '');
	const names = $derived(people.map((g) => g.name || g.email));
	const label = $derived(
		access === 'ended' ? 'No longer shared' : access === 'viewer' ? 'View only' : 'Shared'
	);
	const hint = $derived(
		access === 'ended'
			? `${owner} stopped sharing this. This copy no longer updates`
			: guest
				? `Shared by ${owner}`
				: `Shared with ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`
	);
	const Icon = $derived(access === 'ended' ? UserX : access === 'viewer' ? Eye : Users);
</script>

{#if guest || people.length}
	<button class="share-mark" type="button" title={hint} onclick={onOpen}>
		<Icon size={13} strokeWidth={1.75} />
		{#if text || (guest && access !== 'editor')}<span>{label}</span>{/if}
	</button>
{/if}

<style>
	.share-mark {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		gap: 5px;
		height: 24px;
		padding: 0 6px;
		border: none;
		border-radius: 5px;
		background: transparent;
		color: var(--color-ui-muted);
		font-family: var(--font-ui);
		font-size: 12px;
		white-space: nowrap;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.share-mark:hover {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}
</style>
