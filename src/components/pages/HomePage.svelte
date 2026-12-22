<script lang="ts">
	import catAsleep from '#assets/art/cat-asleep.txt?raw';
	import { reportError } from '#lib/overlays.svelte.js';
	import {
		Calendar,
		Clock,
		Crop,
		EllipsisVertical,
		FolderInput,
		Image as ImageIcon,
		ImageUp,
		Maximize2,
		Minimize2,
		Minus,
		Plus,
		X
	} from '@lucide/svelte';
	import { onMount } from 'svelte';

	import { convertFileSrc } from '@tauri-apps/api/core';
	import { appDataDir } from '@tauri-apps/api/path';

	import type EditorState from '#lib/models/EditorState.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import Doc from '#lib/models/Doc.js';
	import View, {
		ANNOTATION,
		TODO,
		buildCover,
		coverArt,
		parseCover,
		type CoverArt,
		type FilterNode
	} from '#lib/models/View.svelte.js';

	import { getViewIcon } from '#lib/views/filterDisplay.js';
	import { openProjectSetup } from '#lib/views/project.svelte.js';
	import { readInk } from '#lib/util/coverInk.js';
	import NoteBar from '../views/NoteBar.svelte';
	import MasonryFace from '../views/faces/MasonryFace.svelte';
	import Menu from '../ui/Menu.svelte';
	import Cover from '../ui/Cover.svelte';
	import ClockHero from '../ui/ClockHero.svelte';
	import CoverSourceDialog from '../dialogs/CoverSourceDialog.svelte';

	let {
		editor,
		settings,
		onAddSource
	}: { editor: EditorState; settings: SettingsState; onAddSource?: () => void } = $props();

	const COVER_HEIGHT = 198;

	const railed = $derived(settings.get<boolean>('appearance.sidebar') ?? false);

	const header = $derived(settings.get<string>('home.header') ?? 'date');
	const coverRef = $derived(settings.get<string>('home.cover') ?? '');
	const cover = $derived(parseCover(coverRef));
	let coverBroken = $state('');
	const coverUrl = $derived(
		cover.ref && cover.ref !== coverBroken ? convertFileSrc(cover.ref, 'appasset') : ''
	);
	const coverFull = $derived(!!coverUrl && (settings.get<boolean>('home.cover_full') ?? false));
	let adjusting = $state(false);
	let homeEl: HTMLElement | null = $state(null);
	let homeWidth = $state(0);
	let homeHeight = $state(0);
	let probe: HTMLImageElement | null = $state.raw(null);
	let ink = $state('');
	let dim = $state(0);
	let toolInk = $state('');
	let nearTop = $state(false);

	$effect(() => {
		const ref = coverUrl && cover.ref;
		probe = null;
		ink = '';
		dim = 0;
		toolInk = '';
		if (!ref) return;
		let stale = false;
		void appDataDir()
			.then(async (dir) => {
				const img = new Image();
				img.crossOrigin = 'anonymous';
				img.src = convertFileSrc(`${dir}/assets/${ref}`);
				await img.decode();
				if (!stale) probe = img;
			})
			.catch((e) => console.error('cover brightness unread', e));
		return () => (stale = true);
	});

	$effect(() => {
		void [homeWidth, homeHeight, coverFull, header];
		const { x, y, z } = cover;
		const box = homeEl?.querySelector('.banner')?.getBoundingClientRect();
		const parts = [...(homeEl?.querySelectorAll('.masthead .hero, .masthead .cat') ?? [])]
			.map((el) => el.getBoundingClientRect())
			.filter((b) => b.width);
		const tools = homeEl?.querySelector('.tools')?.getBoundingClientRect();
		if (!probe || !box || !tools) return;
		const surface = getComputedStyle(homeEl!).getPropertyValue('--color-surface');
		const corner = readInk(probe, box, tools, x, y, z, 3, surface).best;
		if (!parts.length) {
			({ ink, dim } = { ink: '', dim: 0 });
			toolInk = corner;
			return;
		}
		const left = Math.min(...parts.map((b) => b.left));
		const top = Math.min(...parts.map((b) => b.top));
		const text = new DOMRect(
			left,
			top,
			Math.max(...parts.map((b) => b.right)) - left,
			Math.max(...parts.map((b) => b.bottom)) - top
		);
		const read = readInk(probe, box, text, x, y, z, header === 'clock' ? 3.5 : 4.5, surface);
		ink = read.ink;
		dim = read.dim;
		toolInk = read.dim ? read.ink : corner;
	});

	let configOpen = $state(false);
	let configEl: HTMLElement | null = $state(null);
	let coverOpen = $state(false);

	const configItems = $derived([
		{ value: 'date', label: 'Date', icon: Calendar },
		{ value: 'clock', label: 'Clock', icon: Clock },
		{ value: 'none', label: 'No header', icon: Minus },
		...(coverUrl
			? []
			: [{ kind: 'divider' as const }, { value: 'cover', label: 'Add cover', icon: ImageIcon }])
	]);

	function setHome(key: string, value: string | boolean) {
		settings.set(`home.${key}`, value).catch((e) => reportError(e, "That couldn't be saved."));
	}

	function onPointerMove(e: PointerEvent) {
		const scroll = homeEl?.querySelector('.scroll');
		if (!homeEl || !scroll || !coverUrl) return;
		nearTop = e.clientY - homeEl.getBoundingClientRect().top + scroll.scrollTop < COVER_HEIGHT;
	}

	function onConfig(value: string) {
		configOpen = false;
		if (value === 'cover') coverOpen = true;
		else setHome('header', value);
	}

	const view = View.create('Home');
	const face = view.faces[0];
	const tagsField = view.fields.find((f) => f.type === 'tags');
	let searching = $state(false);
	const query = $derived((view.state.search as string | undefined) ?? '');
	const scope: FilterNode | null = $derived(
		tagsField
			? {
					field_id: tagsField.id,
					op: 'has_none',
					value: query.trim() ? [ANNOTATION] : [ANNOTATION, TODO]
				}
			: null
	);

	let grid: MasonryFace | null = $state(null);
	let projects: View[] = $state([]);
	let covers: Record<string, CoverArt> = $state({});

	onMount(() => {
		View.listSaved()
			.then(async (all) => {
				projects = all
					.filter((v) => !v.builtin)
					.sort((a, b) => b.accessedAt.getTime() - a.accessedAt.getTime());
				const art = await Promise.all(
					projects.filter((v) => v.cover).map(async (v) => [v.id, await coverArt(v.unit, v.cover)])
				);
				covers = Object.fromEntries(art.filter(([, a]) => a));
			})
			.catch((e) => console.error('home projects failed', e));
	});

	function openRow(id: string, how: boolean | 'side' = false) {
		Doc.load(id)
			.then((d) => {
				if (how === 'side') editor.beside().openDetail(TabState.docContent(d), 'Home');
				else editor.openDoc(d);
			})
			.catch((e) => reportError(e, "That note couldn't be opened."));
	}
</script>

{#snippet banner()}
	<div class="banner" style:--dim={dim}>
		<Cover
			url={coverUrl}
			x={cover.x}
			y={cover.y}
			z={cover.z}
			bind:adjusting
			onSave={(x, y, z) => setHome('cover', buildCover(cover.ref, x, y, z))}
			onError={() => (coverBroken = cover.ref)}
		/>
	</div>
{/snippet}

<div
	class="home"
	class:full={coverFull}
	class:adjusting
	bind:this={homeEl}
	bind:clientWidth={homeWidth}
	bind:clientHeight={homeHeight}
	role="presentation"
	onpointermove={onPointerMove}
	onpointerleave={() => (nearTop = false)}
>
	{#if coverFull}{@render banner()}{/if}
	<div class="scroll">
		{#if coverUrl && !coverFull}{@render banner()}{/if}
		<div
			class="tools"
			class:covered={!!coverUrl}
			class:shown={nearTop}
			class:away={adjusting}
			style:--tool-ink={toolInk || null}
		>
			{#if coverUrl}
				{#snippet tool(label: string, Icon: typeof Crop, run: () => void)}
					<button
						class="tool"
						type="button"
						title={label}
						aria-label={label}
						onmousedown={(e) => e.preventDefault()}
						onclick={run}
					>
						<Icon size={16} strokeWidth={1.75} />
					</button>
				{/snippet}
				{@render tool('Adjust cover', Crop, () => (adjusting = true))}
				{@render tool('Replace cover', ImageUp, () => (coverOpen = true))}
				{@render tool(
					coverFull ? 'Cover the top only' : 'Cover the full page',
					coverFull ? Minimize2 : Maximize2,
					() => setHome('cover_full', !coverFull)
				)}
				{@render tool('Remove cover', X, () => setHome('cover', ''))}
				<span class="split"></span>
			{/if}
			<button
				class="config"
				type="button"
				title="Customize home"
				aria-label="Customize home"
				bind:this={configEl}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => (configOpen = !configOpen)}
			>
				<EllipsisVertical size={16} />
			</button>
		</div>
		<div class="inner" class:covered={!!coverUrl}>
			{#if header !== 'none' || coverUrl}
				<div class="masthead" class:centered={header === 'clock'} style:--ink={ink || null}>
					{#if header !== 'none'}<ClockHero clock={header === 'clock'} />{/if}
					{#if header === 'date'}<pre class="cat" aria-hidden="true">{catAsleep}</pre>{/if}
				</div>
			{/if}
			<NoteBar
				draftKey="home-draft"
				{projects}
				covered={!!coverUrl}
				typing={!coverOpen && !configOpen && !adjusting}
				bind:searching
				bind:query={() => query, (v) => (view.state.search = v)}
				onFiled={() => grid?.reload()}
				onOpenNote={openRow}
			/>

			{#if !railed}
				<div class="chips">
					{#each projects.slice(0, 6) as v (v.id)}
						{@const Icon = getViewIcon(v)}
						{@const cover = covers[v.id]}
						<button class="chip" type="button" onclick={() => editor.openView(v)}>
							{#if cover}
								<span
									class="cover"
									style:background-image="url('{cover.url}')"
									style:background-position="{cover.x}% {cover.y}%"
									style:background-size="{cover.z * 100}%"
								></span>
							{/if}
							{#if v.emoji}
								<span class="chip-emoji">{v.emoji}</span>
							{:else}
								<Icon size={15} strokeWidth={1.75} />
							{/if}
							<span class="chip-name">{v.slug}</span>
						</button>
					{/each}
					<button class="chip" type="button" onclick={() => openProjectSetup(editor)}>
						<Plus size={15} strokeWidth={1.75} /><span class="chip-name">New project</span>
					</button>
					<button class="chip" type="button" onclick={() => onAddSource?.()}>
						<FolderInput size={15} strokeWidth={1.75} /><span class="chip-name">Add source</span>
					</button>
				</div>
			{/if}

			<div class="notes">
				<MasonryFace
					bind:this={grid}
					{view}
					{face}
					{scope}
					quiet
					moveable
					editable={false}
					limit={30}
					onOpenRow={openRow}
				/>
			</div>
		</div>
	</div>
</div>

<Menu
	bind:open={configOpen}
	anchor={configEl}
	items={configItems}
	selected={header}
	onSelect={onConfig}
	minWidth={180}
/>

<CoverSourceDialog
	bind:open={coverOpen}
	maxEdge={3840}
	onPicked={(ref) => {
		coverBroken = '';
		setHome('cover', ref);
	}}
/>

<style>
	.home {
		--box: 52px;
		--box-top: 172px;
		--find: calc(var(--box) + 10px);
		--bar: min(662px, 100%);
		position: relative;
		height: calc(100% - 4px);
		margin: 2px;
		border-radius: 6px;
		overflow: hidden;
		font-family: var(--font-ui);
		color: var(--color-text-primary);
	}

	.scroll {
		position: relative;
		height: 100%;
		overflow-y: auto;
		scrollbar-width: none;
	}

	.scroll::-webkit-scrollbar {
		display: none;
	}

	.banner {
		position: absolute;
		inset: 0 0 auto;
		height: calc(var(--box-top) + var(--box) / 2);
		border-radius: 6px;
		overflow: hidden;
	}

	.banner::after {
		content: '';
		position: absolute;
		inset: 0;
		background: rgba(0, 0, 0, var(--dim, 0));
		transition: background-color 200ms ease;
		pointer-events: none;
	}

	.full .banner {
		height: 100%;
	}

	.full {
		--quiet-card-bg: var(--color-surface);
		--quiet-card-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
	}

	.full .chip {
		background: var(--color-surface);
	}

	.tools {
		position: absolute;
		top: 11px;
		right: 14px;
		z-index: 1;
		display: flex;
	}

	.tools.away {
		visibility: hidden;
	}

	.config,
	.tool {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		padding: 0;
		border: none;
		border-radius: 8px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.config:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.covered .config,
	.tool {
		background: transparent;
		color: var(--tool-ink, var(--color-text-primary));
		opacity: 0.75;
		transition: opacity 120ms ease;
	}

	.tool {
		opacity: 0;
		pointer-events: none;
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
	.tools:focus-within .split {
		opacity: 0.35;
	}

	.shown .tool,
	.tools:focus-within .tool {
		opacity: 0.75;
		pointer-events: auto;
	}

	.tools.covered button:hover,
	.tools.covered button:focus-visible {
		opacity: 1;
	}

	.masthead {
		transition: opacity 140ms ease;
	}

	.adjusting .masthead,
	.adjusting :global(.note-bar),
	.full.adjusting .chips,
	.full.adjusting .notes {
		opacity: 0.35;
	}

	.masthead {
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		width: 100%;
		max-width: var(--bar);
		min-height: 58px;
		margin: 0 auto -12px;
		padding: 0 20px;
	}

	.masthead.centered {
		justify-content: center;
	}

	.masthead :global(.hero) {
		padding-bottom: 14px;
	}

	.masthead.centered :global(.hero) {
		padding-bottom: 28px;
	}

	.inner.covered .masthead :global(.hero *) {
		color: var(--ink, var(--color-text-primary));
	}

	.inner.covered .masthead {
		flex-shrink: 0;
		height: calc(var(--box-top) - 64px);
	}

	.cat {
		margin: 0 var(--find) -2px auto;
		font-family: var(--font-mono);
		font-size: 11px;
		line-height: 1.15;
		color: var(--color-ui-muted);
		user-select: none;
	}

	.inner.covered .cat {
		margin-bottom: 1px;
		color: var(--ink, var(--color-text-primary));
	}

	@media (max-width: 640px) {
		.cat {
			display: none;
		}
	}

	.inner {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 12px;
		max-width: var(--view-max-width, 1000px);
		margin: 0 auto;
		padding: 64px 24px 48px;
	}

	.notes {
		margin: 0 -24px;
	}

	.full .notes :global(.lf-empty) {
		width: fit-content;
		margin: 0 auto;
		padding: 7px 16px;
		border-radius: 999px;
		background: var(--color-surface);
	}

	.chips {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
		gap: 10px;
	}

	.chip {
		position: relative;
		isolation: isolate;
		overflow: hidden;
		display: flex;
		align-items: center;
		gap: 9px;
		height: 48px;
		padding: 0 12px;
		border: none;
		border-radius: 8px;
		background: var(--chip-bg);
		font: inherit;
		font-size: 13px;
		color: inherit;
		text-align: left;
		cursor: pointer;
		transition: background-color 80ms ease;
	}

	.chip:hover {
		background: var(--chip-bg-hover);
	}

	.chip :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.chip-emoji {
		width: 16px;
		text-align: center;
		font-size: 14px;
		line-height: 1;
	}

	.chip-name {
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.cover {
		position: absolute;
		inset: 0;
		z-index: -1;
		background-repeat: no-repeat;
		-webkit-mask-image: linear-gradient(
			to right,
			transparent 0%,
			rgba(0, 0, 0, 0.15) 40%,
			rgba(0, 0, 0, 0.65) 70%,
			#000 100%
		);
		mask-image: linear-gradient(
			to right,
			transparent 0%,
			rgba(0, 0, 0, 0.15) 40%,
			rgba(0, 0, 0, 0.65) 70%,
			#000 100%
		);
	}
</style>
