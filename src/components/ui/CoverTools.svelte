<script lang="ts">
	import type { Component } from 'svelte';

	let {
		shown,
		tools,
		split = false
	}: {
		shown: boolean;
		tools: { label: string; icon: Component<any>; run: () => void }[];
		split?: boolean;
	} = $props();
</script>

<div class="cover-tools" class:shown>
	{#each tools as { label, icon: Icon, run } (label)}
		<button
			type="button"
			title={label}
			aria-label={label}
			onmousedown={(e) => e.preventDefault()}
			onclick={run}
		>
			<Icon size={16} strokeWidth={1.75} />
		</button>
	{/each}
	{#if split}<span class="split"></span>{/if}
</div>

<style>
	.cover-tools {
		display: flex;
	}

	button {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		padding: 0;
		border: none;
		border-radius: 8px;
		background: transparent;
		color: var(--tool-ink, var(--color-text-primary));
		opacity: 0;
		pointer-events: none;
		cursor: pointer;
		transition: opacity 120ms ease;
	}

	.split {
		align-self: center;
		width: 1px;
		height: 16px;
		margin: 0 5px;
		background: var(--tool-ink, var(--color-text-primary));
		opacity: 0;
		transition: opacity 120ms ease;
	}

	.shown .split,
	.cover-tools:focus-within .split {
		opacity: 0.35;
	}

	.shown button,
	.cover-tools:focus-within button {
		opacity: 0.75;
		pointer-events: auto;
	}

	.cover-tools button:hover,
	.cover-tools button:focus-visible {
		opacity: 1;
	}
</style>
