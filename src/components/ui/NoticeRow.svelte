<script lang="ts">
	import type { Component, Snippet } from 'svelte';
	import Avatar from './Avatar.svelte';

	let {
		icon: Icon,
		person,
		title,
		detail,
		error = false,
		quiet = false,
		wrap = false,
		action
	}: {
		icon?: Component;
		person?: { id: string; name: string | null } | null;
		title: string;
		detail?: string | Snippet | null;
		error?: boolean;
		quiet?: boolean;
		wrap?: boolean;
		action?: Snippet;
	} = $props();
</script>

<span class="notice" class:error class:quiet class:wrap>
	{#if Icon}
		<span class="tile"><Icon size={14} strokeWidth={1.75} /></span>
	{:else}
		<Avatar seed={person?.id ?? ''} name={person?.name ?? ''} size={26} />
	{/if}
	<span class="words">
		<span class="title">{title}</span>
		{#if typeof detail === 'string'}
			<span class="detail">{detail}</span>
		{:else if detail}
			<span class="detail">{@render detail()}</span>
		{/if}
	</span>
	{@render action?.()}
</span>

<style>
	.notice {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		min-width: 0;
		font-family: var(--font-ui);
		font-size: 13px;
		line-height: 1.4;
		text-align: left;
	}

	.tile {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 26px;
		height: 26px;
		border-radius: 6px;
		background: var(--chip-bg);
		color: var(--color-ui-dulled);
	}

	.error .tile {
		background: color-mix(in srgb, var(--error-fg) 14%, transparent);
		color: var(--error-fg);
	}

	.words {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
	}

	.title {
		color: var(--color-text-primary);
		font-weight: 500;
	}

	.quiet .title {
		color: var(--color-ui-dulled);
		font-weight: 400;
	}

	.detail {
		color: var(--color-ui-dulled);
		font-size: 12px;
	}

	.notice:not(.wrap) .title,
	.notice:not(.wrap) .detail {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.wrap .words {
		overflow-wrap: anywhere;
	}

	.notice :global(.notice-action) {
		flex-shrink: 0;
		margin-right: -4px;
		padding: 4px 8px;
		border: none;
		border-radius: 5px;
		background: var(--chip-bg);
		color: var(--color-text-primary);
		font-family: var(--font-ui);
		font-size: 12px;
		font-weight: 500;
		line-height: 17px;
		cursor: pointer;
	}

	.notice :global(.notice-action:hover) {
		background: var(--chip-bg-hover);
	}
</style>
