<script lang="ts">
	import { Sun } from '@lucide/svelte';

	let { size = 14 }: { size?: number } = $props();
</script>

<span class="today-mark" title="On today" role="img" aria-label="On today">
	<Sun {size} strokeWidth={1.75} />
</span>

<style>
	.today-mark {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		color: var(--color-ui-muted);
		pointer-events: auto;
	}

	.today-mark :global(circle) {
		fill: currentColor;
	}
</style>
