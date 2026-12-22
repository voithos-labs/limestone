<script lang="ts">
	import {
		SlidersHorizontal,
		ExternalLink,
		Star,
		TriangleAlert,
		Cloud,
		CloudOff,
		RefreshCw
	} from '@lucide/svelte';
	import Menu from '../ui/Menu.svelte';
	import type { MenuEntry } from '#lib/overlays.svelte.js';
	import type { Source } from '#lib/models/Source.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { sourceRemovalItems } from '#lib/views/project.svelte.js';

	let {
		open = $bindable(false),
		anchor,
		source,
		defaultSourceId,
		missing = false,
		minWidth = 190,
		placement,
		syncBlocked,
		onToggleSync,
		onRetry,
		onConfigure,
		onReveal,
		onToggleDefault,
		onRemove,
		onDelete
	}: {
		open?: boolean;
		anchor: HTMLElement | null;
		source: Source | null;
		defaultSourceId: string | null;
		missing?: boolean;
		minWidth?: number;
		placement?: 'bottom' | 'right';
		syncBlocked?: string | null;
		onToggleSync?: (s: Source) => void;
		onRetry?: (s: Source) => void;
		onConfigure: (s: Source) => void;
		onReveal: (s: Source) => void;
		onToggleDefault: (s: Source) => void;
		onRemove: (s: Source) => void;
		onDelete: (s: Source) => void;
	} = $props();

	const syncing = $derived(!!source && cloudStatus.synced.has(source.id));

	const failed = $derived.by(() => {
		const entry = source && syncing ? cloudStatus.sources.get(source.id) : undefined;
		if (!entry) return false;
		return (
			entry.stuck.length > 0 ||
			entry.phase === 'error' ||
			entry.phase === 'offline' ||
			entry.files === 'failed'
		);
	});

	const items: MenuEntry[] = $derived([
		...(onRetry && failed && !missing
			? [{ value: 'retry', label: 'Retry sync', icon: RefreshCw }, { kind: 'divider' } as const]
			: []),
		{ value: 'edit', label: 'Configure', icon: SlidersHorizontal },
		{ value: 'reveal', label: 'Reveal in file manager', icon: ExternalLink },
		{
			value: 'default',
			label: source?.id === defaultSourceId ? 'Remove default' : 'Set as default',
			icon: Star
		},
		...(onToggleSync && !missing
			? [
					{
						value: 'sync',
						label: syncBlocked ?? (syncing ? 'Turn off sync' : 'Turn on sync'),
						icon: syncing && !syncBlocked ? CloudOff : Cloud
					}
				]
			: []),
		{ kind: 'divider' },
		...(source ? sourceRemovalItems(source.id) : [])
	]);

	function onSelect(value: string) {
		open = false;
		const s = source;
		if (!s) return;
		if (value === 'retry') onRetry?.(s);
		else if (value === 'edit') onConfigure(s);
		else if (value === 'reveal') onReveal(s);
		else if (value === 'default') onToggleDefault(s);
		else if (value === 'sync') onToggleSync?.(s);
		else if (value === 'remove-source') onRemove(s);
		else if (value === 'delete-source') onDelete(s);
	}
</script>

{#snippet unavailableHeader()}
	<span
		class="unavailable-note"
		title="Folder could not be found at {source?.path}. Was the drive it's on removed?"
	>
		<TriangleAlert size={13} strokeWidth={1.75} />
		Source folder unavailable
	</span>
{/snippet}

<Menu
	bind:open
	{anchor}
	{items}
	{onSelect}
	{minWidth}
	{placement}
	header={missing ? unavailableHeader : undefined}
/>

<style>
	.unavailable-note {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 2px 4px;
		font-size: 12px;
		color: var(--color-ui-muted);
		cursor: help;
	}

	.unavailable-note :global(svg) {
		flex-shrink: 0;
	}
</style>
