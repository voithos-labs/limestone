<script lang="ts">
	import { getVersion } from '@tauri-apps/api/app';
	import { onMount, untrack } from 'svelte';

	let { animateIn = true, clock = true }: { animateIn?: boolean; clock?: boolean } = $props();

	let now = $state(new Date());
	let version = $state('');

	const timeStr = $derived.by(() => {
		const h = now.getHours() % 12 || 12;
		const m = now.getMinutes().toString().padStart(2, '0');
		return `${h}:${m}`;
	});
	const dateStr = $derived(
		now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
	);
	const weekday = $derived(now.toLocaleDateString([], { weekday: 'long' }));
	const day = $derived(now.toLocaleDateString([], { month: 'long', day: 'numeric' }));
	const ampm = $derived(now.getHours() < 12 ? 'am' : 'pm');

	let ready = $state(untrack(() => !animateIn));

	onMount(() => {
		getVersion().then((v) => (version = v));
		if (!ready) requestAnimationFrame(() => (ready = true));
		const id = setInterval(() => {
			now = new Date();
		}, 1000);
		return () => clearInterval(id);
	});
</script>

<div class="hero" class:ready>
	{#if clock}
		<div class="time">{timeStr}</div>
		<div class="meta">
			<div class="date">{dateStr}</div>
			<div class="brand">{ampm}<span class="brand-sep">·</span>Limestone v{version || '0.1.0'}</div>
		</div>
	{:else}
		<div class="plain">{weekday} <span>{day}</span></div>
	{/if}
</div>

<style>
	.hero {
		display: flex;
		align-items: stretch;
		justify-content: center;
		gap: 16px;
	}

	.time,
	.plain,
	.meta {
		opacity: 0;
		transform: translateY(5px);
		transition:
			opacity 420ms ease,
			transform 420ms cubic-bezier(0.2, 0.7, 0.3, 1);
	}

	.hero.ready .time,
	.hero.ready .plain,
	.hero.ready .meta {
		opacity: 1;
		transform: none;
	}

	.hero.ready .meta {
		transition-delay: 90ms;
	}

	.plain {
		font-size: 22px;
		font-weight: 500;
		line-height: 1.2;
		letter-spacing: -0.01em;
		white-space: nowrap;
		color: var(--color-ui-muted);
	}

	.plain span {
		font-weight: 400;
	}

	.time,
	.meta {
		font-family: -apple-system, BlinkMacSystemFont, var(--font-ui);
	}

	.time {
		font-size: 72px;
		font-weight: 600;
		line-height: 1;
		letter-spacing: -0.03em;
		color: var(--color-text-primary);
		font-feature-settings: 'tnum', 'case';
	}

	.meta {
		display: flex;
		flex-direction: column;
		justify-content: center;
		align-items: flex-start;
		gap: 9px;
	}

	.date {
		font-size: 28px;
		font-weight: 600;
		line-height: 1;
		letter-spacing: -0.02em;
		color: var(--color-text-primary);
		white-space: nowrap;
	}

	.brand {
		font-size: 15px;
		font-weight: 500;
		line-height: 1;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: var(--color-ui-dulled);
		white-space: nowrap;
	}

	@media (max-width: 640px) {
		.time {
			font-size: 52px;
		}

		.date {
			font-size: 20px;
		}

		.brand {
			font-size: 12px;
		}
	}

	.brand-sep {
		margin: 0 0.35em;
	}
</style>
