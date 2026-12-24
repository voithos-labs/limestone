<script lang="ts">
	import type { PageCover } from '#lib/views/pageCover.svelte.js';
	import Cover from './Cover.svelte';

	let { cover }: { cover: PageCover } = $props();
</script>

<div class="banner" class:full={cover.full} style:--dim={cover.dim}>
	<Cover
		url={cover.url}
		x={cover.spec.x}
		y={cover.spec.y}
		z={cover.spec.z}
		bind:adjusting={cover.adjusting}
		bind:loaded={cover.probe}
		onSave={(x, y, z) => cover.place(x, y, z)}
		onError={() => cover.failed()}
	/>
</div>

<style>
	.banner {
		position: absolute;
		inset: 0 0 auto;
		height: 196px;
		border-radius: 6px;
		overflow: hidden;
	}

	.banner.full {
		height: 100%;
	}

	.banner::after {
		content: '';
		position: absolute;
		inset: 0;
		background: rgba(0, 0, 0, var(--dim, 0));
		transition: background-color 200ms ease;
		pointer-events: none;
	}
</style>
