<script lang="ts" module>
	const seen = new Set<string>();
</script>

<script lang="ts">
	import { Check, RotateCcw, X } from '@lucide/svelte';
	import { untrack } from 'svelte';

	const MAX_ZOOM = 4;
	const NUDGE = 8;

	let {
		url,
		x,
		y,
		z,
		adjusting = $bindable(false),
		loaded = $bindable(null),
		onSave,
		onError
	}: {
		url: string;
		x: number;
		y: number;
		z: number;
		adjusting?: boolean;
		loaded?: HTMLImageElement | null;
		onSave: (x: number, y: number, z: number) => void;
		onError?: () => void;
	} = $props();

	const fade = $derived(!seen.has(url));
	$effect(() => {
		const shownUrl = url;
		if (loaded) return () => seen.add(shownUrl);
	});

	let frameEl: HTMLElement | null = $state(null);
	let imgEl: HTMLImageElement | null = $state(null);
	let surfaceEl: HTMLElement | null = $state(null);
	let draft = $state({ x: 50, y: 50, z: 1 });
	let grab: { px: number; py: number; x: number; y: number } | null = $state(null);

	const shown = $derived(adjusting ? draft : { x, y, z });
	const isDefault = $derived(draft.x === 50 && draft.y === 50 && draft.z === 1);

	$effect.pre(() => {
		if (!adjusting) return;
		untrack(() => {
			draft = { x, y, z };
			grab = null;
		});
	});

	async function settle(img: HTMLImageElement) {
		const from = url;
		await img.decode().catch(() => {});
		if (from === url && img.isConnected && img.naturalWidth > 0) loaded = img;
	}

	let lastUrl = '';
	$effect(() => {
		if (url === lastUrl) return;
		if (lastUrl) adjusting = false;
		lastUrl = url;
		loaded = null;
		if (imgEl?.complete && imgEl.naturalWidth > 0) void settle(imgEl);
	});

	const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

	function overflow(zoom: number) {
		const box = frameEl!.getBoundingClientRect();
		const w = imgEl!.naturalWidth || box.width;
		const h = imgEl!.naturalHeight || box.height;
		const scale = Math.max(box.width / w, box.height / h) * zoom;
		return { box, x: w * scale - box.width, y: h * scale - box.height };
	}

	function shift(from: number, by: number, room: number) {
		return room < 0.5 ? from : clamp(from - (by / room) * 100, 0, 100);
	}

	function pan(from: { x: number; y: number }, dx: number, dy: number) {
		const room = overflow(draft.z);
		draft.x = shift(from.x, dx, room.x);
		draft.y = shift(from.y, dy, room.y);
	}

	function zoomTo(next: number, clientX?: number, clientY?: number) {
		const zoom = clamp(next, 1, MAX_ZOOM);
		const was = overflow(draft.z);
		const now = overflow(zoom);
		const { box } = was;
		const keep = (pos: number, at: number, size: number, before: number, after: number) => {
			if (after < 0.5) return pos;
			const point = (at + (pos / 100) * before) / (size + before);
			return clamp(((point * (size + after) - at) / after) * 100, 0, 100);
		};
		const atX = (clientX ?? box.left + box.width / 2) - box.left;
		const atY = (clientY ?? box.top + box.height / 2) - box.top;
		draft = {
			x: keep(draft.x, atX, box.width, was.x, now.x),
			y: keep(draft.y, atY, box.height, was.y, now.y),
			z: zoom
		};
	}

	function onDown(e: PointerEvent) {
		if (e.button !== 0 || (e.target as Element).closest('.controls')) return;
		e.preventDefault();
		(document.activeElement as HTMLElement | null)?.blur();
		surfaceEl?.setPointerCapture(e.pointerId);
		grab = { px: e.clientX, py: e.clientY, x: draft.x, y: draft.y };
	}

	function onMove(e: PointerEvent) {
		if (grab) pan(grab, e.clientX - grab.px, e.clientY - grab.py);
	}

	function onWheel(e: WheelEvent) {
		e.preventDefault();
		e.stopPropagation();
		const px = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
		zoomTo(draft.z * Math.exp(-px * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY);
		if (grab) grab = { px: e.clientX, py: e.clientY, x: draft.x, y: draft.y };
	}

	function reset() {
		draft = { x: 50, y: 50, z: 1 };
	}

	function save() {
		const round = (v: number) => Math.round(v * 100) / 100;
		const next = { x: round(draft.x), y: round(draft.y), z: round(draft.z) };
		if (next.x !== x || next.y !== y || next.z !== z) onSave(next.x, next.y, next.z);
		adjusting = false;
	}

	function onKey(e: KeyboardEvent) {
		if (!adjusting || e.ctrlKey || e.metaKey || e.altKey) return;
		const target = e.target as Element;
		const step = e.shiftKey ? NUDGE * 5 : NUDGE;
		if (e.key === 'Escape') adjusting = false;
		else if (e.key === 'Enter') {
			if (target.closest?.('.controls button')) return;
			save();
		} else if (e.key.startsWith('Arrow')) {
			if (target.closest?.('.controls input')) return;
			if (e.key === 'ArrowLeft') pan(draft, step, 0);
			else if (e.key === 'ArrowRight') pan(draft, -step, 0);
			else if (e.key === 'ArrowUp') pan(draft, 0, step);
			else pan(draft, 0, -step);
		} else if (e.key === '+' || e.key === '=') zoomTo(draft.z * 1.1);
		else if (e.key === '-') zoomTo(draft.z / 1.1);
		else if (e.key === '0') reset();
		else return;
		e.preventDefault();
		e.stopImmediatePropagation();
	}

	function onOutside(e: PointerEvent) {
		if (adjusting && !surfaceEl?.contains(e.target as Node)) save();
	}
</script>

<svelte:window onkeydowncapture={onKey} onpointerdowncapture={onOutside} />

<div class="frame" bind:this={frameEl}>
	<img
		class:ready={!!loaded}
		class:fade
		crossorigin="anonymous"
		src={url}
		alt=""
		draggable="false"
		bind:this={imgEl}
		onload={(e) => settle(e.currentTarget as HTMLImageElement)}
		onerror={() => {
			loaded = null;
			adjusting = false;
			onError?.();
		}}
		style:object-position="{shown.x}% {shown.y}%"
		style:transform-origin="{shown.x}% {shown.y}%"
		style:transform="scale({shown.z})"
	/>
</div>

{#if adjusting}
	<div
		class="surface"
		class:grabbing={!!grab}
		role="group"
		aria-label="Adjust cover"
		title="Drag to move, scroll to zoom"
		bind:this={surfaceEl}
		onpointerdown={onDown}
		onpointermove={onMove}
		onpointerup={() => (grab = null)}
		onlostpointercapture={() => (grab = null)}
		onwheel={onWheel}
	>
		<div class="controls" title="">
			<input
				type="range"
				min="0"
				max="1"
				step="0.01"
				title="Zoom"
				aria-label="Zoom"
				value={Math.log(draft.z) / Math.log(MAX_ZOOM)}
				oninput={(e) => zoomTo(MAX_ZOOM ** Number(e.currentTarget.value))}
			/>
			<button type="button" title="Reset" disabled={isDefault} onclick={reset}>
				<RotateCcw size={13} />
			</button>
			<button type="button" title="Cancel" onclick={() => (adjusting = false)}>
				<X size={14} />
			</button>
			<button type="button" title="Save" onclick={save}>
				<Check size={14} />
			</button>
		</div>
	</div>
{/if}

<style>
	.frame {
		position: absolute;
		inset: 0;
		overflow: hidden;
		-webkit-mask-image: var(--cover-mask, none);
		mask-image: var(--cover-mask, none);
	}

	img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
		opacity: 0;
		user-select: none;
	}

	img.fade {
		transition: opacity 160ms ease;
	}

	img.ready {
		opacity: 1;
	}

	.surface {
		position: absolute;
		inset: 0;
		z-index: 3;
		display: flex;
		align-items: var(--cover-controls-align, flex-start);
		justify-content: flex-end;
		padding: 11px 14px var(--cover-controls-bottom, 11px);
		cursor: grab;
		touch-action: none;
		user-select: none;
	}

	.surface.grabbing {
		cursor: grabbing;
	}

	.controls {
		display: flex;
		align-items: center;
		gap: 2px;
		height: 32px;
		padding: 0 4px 0 12px;
		border-radius: 999px;
		background: var(--color-surface);
		box-shadow: var(--menu-shadow);
		cursor: default;
	}

	.controls button {
		display: grid;
		place-items: center;
		width: 26px;
		height: 26px;
		padding: 0;
		border: none;
		border-radius: 999px;
		background: transparent;
		color: var(--color-text-secondary);
		cursor: pointer;
	}

	.controls button:hover:not(:disabled) {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.controls button:disabled {
		opacity: 0.35;
		cursor: default;
	}

	input {
		width: 88px;
		height: 16px;
		margin: 0 6px 0 0;
		-webkit-appearance: none;
		appearance: none;
		background: transparent;
		cursor: pointer;
	}

	input::-webkit-slider-runnable-track {
		height: 3px;
		border-radius: 999px;
		background: var(--color-border);
	}

	input::-webkit-slider-thumb {
		-webkit-appearance: none;
		width: 12px;
		height: 12px;
		margin-top: -4.5px;
		border-radius: 50%;
		background: var(--color-text-secondary);
	}
</style>
