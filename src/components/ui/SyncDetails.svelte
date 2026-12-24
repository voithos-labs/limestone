<script lang="ts" module>
	export interface SyncWarning {
		title: string;
		detail: string;
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { CloudAlert, TriangleAlert } from '@lucide/svelte';
	import { cloudStatus, type FileSync, type SyncKind } from '#lib/services/cloudStatus.svelte.js';
	import HoverCard from './HoverCard.svelte';
	import SyncMark from './SyncMark.svelte';

	let {
		sourceId,
		noteCount,
		warnings = [],
		children
	}: {
		sourceId: string;
		noteCount?: number;
		warnings?: SyncWarning[];
		children?: Snippet;
	} = $props();

	const HEADLINE: Record<SyncKind, string> = {
		none: '',
		local: 'Only on this device',
		paused: 'Sync paused',
		syncing: 'Syncing…',
		synced: 'Synced',
		attention: 'Needs attention'
	};

	const FILES: Record<FileSync, string> = {
		ok: 'All synced',
		full: 'Storage full',
		large: 'One over 100 MB',
		paused: 'Paused',
		failed: 'Retrying'
	};

	const sync = $derived(cloudStatus.summary(sourceId));
	const entry = $derived(
		cloudStatus.synced.has(sourceId) ? cloudStatus.sources.get(sourceId) : undefined
	);
	const share = $derived(cloudStatus.shares.get(sourceId));

	const reason = $derived.by(() => {
		if (sync.kind === 'local') return 'Sync is off for this source.';
		if (sync.kind === 'paused' || sync.kind === 'attention') return sync.label;
		return '';
	});

	function when(at: number): string {
		const date = new Date(at);
		const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
		if (date.toDateString() === new Date().toDateString()) return time;
		return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
	}

	const sharing = $derived.by(() => {
		if (!share) return '';
		if (!share.mine) return `From ${share.owner.name || share.owner.email}`;
		const people = new Set(share.grants.map((g) => g.email)).size;
		if (!people) return '';
		return people === 1 ? '1 person' : `${people} people`;
	});

	const notes = $derived.by(() => {
		const count = noteCount?.toLocaleString();
		if (!entry?.at) return count;
		const stuck = entry.stuck.length;
		if (stuck) return count ? `${stuck} of ${count} not synced` : `${stuck} not synced`;
		return count ? `${count}, all synced` : 'All synced';
	});

	const rows = $derived.by(() => {
		const out: { label: string; value: string; warn?: boolean }[] = [];
		if (entry) out.push({ label: 'Last synced', value: entry.at ? when(entry.at) : 'Not yet' });
		if (notes)
			out.push({ label: 'Notes', value: notes, warn: !!entry?.at && entry.stuck.length > 0 });
		if (entry?.at) {
			const blocked = entry.blocked.length;
			out.push({
				label: 'Files',
				value: blocked ? `${blocked} blocked` : FILES[entry.files],
				warn: blocked > 0 || entry.files === 'full' || entry.files === 'large'
			});
		}
		if (sharing) out.push({ label: 'Shared', value: sharing });
		return out;
	});
</script>

{#snippet details()}
	<div class="sync-card">
		<div class="head">
			<span
				class="badge"
				class:good={sync.kind === 'synced'}
				class:warn={sync.kind === 'attention'}
			>
				<SyncMark {sourceId} size={15} cloud />
			</span>
			<div class="head-text">
				<span class="headline">{HEADLINE[sync.kind]}</span>
				{#if reason}<span class="reason">{reason}</span>{/if}
			</div>
		</div>
		{#if rows.length}
			<dl class="rows">
				{#each rows as row (row.label)}
					<div class="line">
						<dt>{row.label}</dt>
						<dd class:warn={row.warn}>{row.value}</dd>
					</div>
				{/each}
			</dl>
		{/if}
		{#each warnings as warning (warning.title)}
			<div class="warning">
				<span class="warning-title">
					{warning.title}
					<TriangleAlert size={13} strokeWidth={1.75} />
				</span>
				<span class="reason">{warning.detail}</span>
			</div>
		{/each}
	</div>
{/snippet}

{#if sync.kind !== 'none'}
	<HoverCard label={reason || HEADLINE[sync.kind]} card={details}>
		<span class="trigger">
			{@render children?.()}
			{#if warnings.length && sync.kind === 'synced'}
				<span class="flagged"><CloudAlert size={14} strokeWidth={1.75} /></span>
			{:else}
				<SyncMark {sourceId} cloud />
			{/if}
		</span>
	</HoverCard>
{:else}
	{@render children?.()}
{/if}

<style>
	.sync-card {
		width: 232px;
		font-family: var(--font-ui);
	}

	.head {
		display: flex;
		align-items: flex-start;
		gap: 9px;
		padding: 7px 8px 8px;
	}

	.badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 28px;
		height: 28px;
		border-radius: 7px;
		background: var(--chip-bg);
	}

	.badge.good {
		background: rgb(var(--color-accent-rgb) / 0.14);
	}

	.badge.good :global(.sync-mark) {
		color: var(--color-accent);
	}

	.badge.warn {
		background: var(--error-bg);
	}

	.badge.warn :global(.sync-mark) {
		color: var(--error-fg);
	}

	.head-text {
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 2px;
		min-width: 0;
		min-height: 28px;
	}

	.headline {
		font-size: 13px;
		font-weight: 550;
		line-height: 1.3;
		color: var(--color-text-primary);
	}

	.reason {
		font-size: 12px;
		line-height: 1.4;
		color: var(--color-ui-muted);
	}

	.trigger {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		cursor: default;
	}

	.flagged {
		display: inline-flex;
		color: var(--color-ui-muted);
	}

	.warning {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 8px 8px 7px;
		border-top: 1px solid var(--menu-search-divider);
	}

	.warning-title {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-size: 12px;
		font-weight: 550;
		line-height: 1.4;
		color: var(--color-text-primary);
	}

	.warning-title :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.rows {
		display: flex;
		flex-direction: column;
		gap: 5px;
		margin: 0;
		padding: 8px 8px 6px;
		border-top: 1px solid var(--menu-search-divider);
	}

	.line {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 12px;
		font-size: 12px;
		line-height: 1.4;
	}

	dt {
		color: var(--color-ui-muted);
	}

	dd {
		margin: 0;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
		color: var(--color-text-primary);
	}

	dd.warn {
		color: var(--error-fg);
	}
</style>
