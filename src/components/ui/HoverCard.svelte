<script lang="ts">
	import type { Snippet } from 'svelte';

	let { label, card, children }: { label: string; card: Snippet; children: Snippet } = $props();

	let anchorEl: HTMLSpanElement | null = $state(null);
	let cardEl: HTMLDivElement | null = $state(null);
	let open = $state(false);
	let pos: { top: number; left: number; above: boolean } | null = $state(null);
	let timer: ReturnType<typeof setTimeout> | null = null;

	function show() {
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => (open = true), 120);
	}

	function hide() {
		if (timer) clearTimeout(timer);
		timer = null;
		open = false;
		pos = null;
	}

	function position() {
		if (!anchorEl || !cardEl) return;
		const a = anchorEl.getBoundingClientRect();
		const c = cardEl.getBoundingClientRect();
		const gap = 6;
		const above = a.bottom + gap + c.height > window.innerHeight - 8;
		const top = above ? Math.max(8, a.top - gap - c.height) : a.bottom + gap;
		const centred = a.left + a.width / 2 - c.width / 2;
		const left = Math.min(Math.max(8, centred), window.innerWidth - c.width - 8);
		pos = { top, left, above };
	}

	$effect(() => {
		if (!open || !cardEl) return;
		position();
		window.addEventListener('scroll', hide, true);
		window.addEventListener('resize', hide);
		return () => {
			window.removeEventListener('scroll', hide, true);
			window.removeEventListener('resize', hide);
		};
	});

	$effect(() => () => {
		if (timer) clearTimeout(timer);
	});
</script>

<span
	class="anchor"
	role="group"
	aria-label={label}
	bind:this={anchorEl}
	onpointerenter={show}
	onpointerleave={hide}
	onpointerdown={hide}
>
	{@render children()}
</span>

{#if open}
	<div
		class="card"
		class:shown={pos}
		class:above={pos?.above}
		bind:this={cardEl}
		style:top="{pos?.top ?? 0}px"
		style:left="{pos?.left ?? 0}px"
	>
		{@render card()}
	</div>
{/if}

<style>
	.anchor {
		display: inline-flex;
		align-items: center;
	}

	.card {
		position: fixed;
		z-index: 1000;
		box-sizing: border-box;
		width: max-content;
		max-width: 280px;
		padding: 4px;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: var(--color-bg);
		box-shadow: var(--menu-shadow);
		font-family: var(--font-ui);
		pointer-events: none;
		opacity: 0;
		transform: translateY(-3px);
	}

	.card.above {
		transform: translateY(3px);
	}

	.card.shown {
		opacity: 1;
		transform: none;
		transition:
			opacity 110ms ease,
			transform 110ms ease;
	}

	@media (prefers-reduced-motion: reduce) {
		.card,
		.card.shown {
			transform: none;
			transition: none;
		}
	}
</style>
