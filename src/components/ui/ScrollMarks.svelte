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

	export interface ScrollSection {
		at: number;
		level: number;
		label: string;
		go: () => void;
	}
</script>

<script lang="ts">
	import { TRACK_START, trackLength } from './ScrollThumb.svelte';

	let {
		scroller,
		marks,
		sections = [],
		top = TRACK_START
	}: {
		scroller: HTMLElement | null | undefined;
		marks: ScrollMark[];
		sections?: ScrollSection[];
		top?: number;
	} = $props();

	const LEAST_HEIGHT = 4;
	const THIN_HEIGHT = 2;
	const GAP = 1;
	const JOIN = 32;
	const SECTION_GAP = 6;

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

	const lines = $derived.by(() => {
		const out: { section: ScrollSection; y: number }[] = [];
		for (const section of [...sections].sort((a, b) => a.level - b.level)) {
			const y = Math.round(top + section.at * track.length);
			if (out.every((line) => Math.abs(line.y - y) >= SECTION_GAP)) out.push({ section, y });
		}
		return out.sort((a, b) => a.y - b.y);
	});
</script>

{#if track.length > 0}
	{#each lines as { section, y } (y)}
		<button
			class="section"
			type="button"
			tabindex="-1"
			aria-label={section.label}
			style:top="{y - 3}px"
			onclick={section.go}
		>
			<span class="section-name" data-level={section.level}>{section.label}</span>
		</button>
	{/each}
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
	.section {
		position: absolute;
		right: 8px;
		z-index: 7;
		width: 18px;
		height: 9px;
		padding: 0;
		border: 0;
		background: none;
		cursor: pointer;
	}

	.section::before {
		content: '';
		position: absolute;
		top: 3px;
		right: -4px;
		width: 8px;
		height: 3px;
		border-radius: 1.5px;
		background: var(--color-ui-dulled);
	}

	.section:hover {
		z-index: 8;
	}

	.section:hover::before {
		background: var(--color-text-primary);
	}

	.section-name {
		position: absolute;
		top: 50%;
		right: 10px;
		display: none;
		max-width: 260px;
		padding: 4px 8px;
		box-sizing: border-box;
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: 6px;
		background: var(--color-bg);
		box-shadow: var(--menu-shadow);
		font-family: var(--font-ui);
		font-size: 12.5px;
		line-height: 1.4;
		color: var(--color-text-primary);
		text-overflow: ellipsis;
		white-space: nowrap;
		transform: translateY(-50%);
		pointer-events: none;
	}

	.section:hover .section-name {
		display: block;
	}

	.section-name[data-level='1'] {
		font-size: 16px;
		font-weight: 650;
	}

	.section-name[data-level='2'] {
		font-size: 14px;
		font-weight: 600;
	}

	.section-name[data-level='3'] {
		font-size: 13px;
		font-weight: 500;
	}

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
