<script lang="ts">
	import { convertFileSrc } from '@tauri-apps/api/core';
	import type View from '#lib/models/View.svelte.js';
	import { parseCover } from '#lib/models/View.svelte.js';
	import { folderIdSource } from '#lib/models/Folder.js';
	import { getSource } from '#lib/models/Source.js';

	let { view }: { view: View } = $props();

	const cover = $derived(view.cover && !view.coverHidden ? parseCover(view.cover) : null);
	const ref = $derived(cover?.ref);
	let url = $state('');

	$effect(() => {
		const r = ref;
		const unit = view.unit;
		url = '';
		if (!r) return;
		let cancelled = false;
		(async () => {
			const next = unit?.startsWith('folder:')
				? convertFileSrc(`${(await getSource(folderIdSource(unit))).path}/${r}`)
				: convertFileSrc(r, 'appasset');
			const img = new Image();
			img.src = next;
			try {
				await img.decode();
			} catch {}
			if (!cancelled) url = next;
		})().catch(() => {});
		return () => {
			cancelled = true;
		};
	});
</script>

{#if cover && url}
	<div
		class="bar-cover"
		style:background-image="url('{url}')"
		style:background-position="{cover.x}% {cover.y}%"
		style:background-size="{cover.z * 100}%"
	></div>
{/if}

<style>
	.bar-cover {
		position: absolute;
		inset: 0 0 0 auto;
		width: min(55%, 640px);
		background-repeat: no-repeat;
		opacity: 0.5;
		pointer-events: none;
		-webkit-mask-image: linear-gradient(to right, transparent, #000 85%);
		mask-image: linear-gradient(to right, transparent, #000 85%);
	}

	:global(:root[data-theme-type='light']) .bar-cover {
		opacity: 0.85;
		mix-blend-mode: multiply;
		filter: saturate(0.8);
	}
</style>
