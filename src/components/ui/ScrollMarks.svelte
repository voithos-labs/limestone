<script module lang="ts">
	export interface ScrollMark {
		key: string;
		top: number;
		height: number;
		color: string;
		label: string;
		thin?: boolean;
		go: () => void;
	}
</script>

<script lang="ts">
	import { TRACK_START, trackLength } from './ScrollThumb.svelte';

	let {
		scroller,
		marks,
		top = TRACK_START
	}: { scroller: HTMLElement | null | undefined; marks: ScrollMark[]; top?: number } = $props();

	const LEAST_HEIGHT = 4;
	const THIN_HEIGHT = 2;
	const GAP = 1;
	const JOIN = 32;

	let track = $state.raw({ length: 0, content: 1 });

	$effect(() => {
		const el = scroller;
		if (!el) return;
		const measure = () => {
			track = {
				length: trackLength(el.clientHeight, el.scrollHeight, top),
				content: el.scrollHeight
			};
		};
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		for (const child of el.children) ro.observe(child);
		measure();
		return () => ro.disconnect();
	});

	const drawn = $derived.by(() => {
		const scale = track.length / track.content;
		const out: { mark: ScrollMark; y: number; height: number }[] = [];
		for (const mark of [...marks].sort((a, b) => a.top - b.top)) {
			const y = top + mark.top * scale;
			const height = mark.thin ? THIN_HEIGHT : Math.max(LEAST_HEIGHT, mark.height * scale);
			const last = out.at(-1);
			const end = last ? last.y + last.height + GAP : 0;
			const near = y <= Math.max(end, end - GAP + JOIN * scale);
			if (last && near && last.mark.color === mark.color && !!last.mark.thin === !!mark.thin)
				last.height = Math.max(last.height, y + height - last.y);
			else out.push({ mark, y: Math.max(y, end), height });
		}
		return out;
	});
</script>

{#if track.length > 0}
	{#each drawn as { mark, y, height } (mark.key)}
		<button
			class="scroll-mark"
			type="button"
			tabindex="-1"
			title={mark.label}
			aria-label={mark.label}
			style:top="{y - 3}px"
			style:height="{height + 6}px"
			style:--mark={mark.color}
			onclick={mark.go}
		></button>
	{/each}
{/if}

<style>
	.scroll-mark {
		position: absolute;
		right: 9px;
		z-index: 7;
		width: 11px;
		padding: 0;
		border: 0;
		background: none;
		cursor: pointer;
	}

	.scroll-mark::before {
		content: '';
		position: absolute;
		inset: 3px 3px 3px 2px;
		border-radius: 2px;
		background: var(--mark);
	}

	.scroll-mark:hover::before {
		left: 0;
	}
</style>
