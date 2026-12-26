<script lang="ts" module>
	const homes = new WeakMap<EditorState, View>();

	function homeView(editor: EditorState): View {
		let view = homes.get(editor);
		if (!view) homes.set(editor, (view = View.create('Home')));
		view.state.search = undefined;
		return view;
	}
</script>

<script lang="ts">
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import NoteDialog from '../views/NoteDialog.svelte';
	import catAsleep from '#assets/art/cat-asleep.txt?raw';
	import { reportError } from '#lib/overlays.svelte.js';
	import {
		Calendar,
		Clock,
		EllipsisVertical,
		FolderInput,
		Image as ImageIcon,
		Minus,
		Plus
	} from '@lucide/svelte';
	import { onMount, untrack } from 'svelte';

	import type EditorState from '#lib/models/EditorState.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import Doc from '#lib/models/Doc.js';
	import View, {
		ANNOTATION,
		TODO,
		coverArt,
		type CoverArt,
		type FilterNode
	} from '#lib/models/View.svelte.js';

	import { getViewIcon } from '#lib/views/filterDisplay.js';
	import { openProjectSetup } from '#lib/views/project.svelte.js';
	import { PageCover } from '#lib/views/pageCover.svelte.js';
	import NoteBar from '../views/NoteBar.svelte';
	import MasonryFace from '../views/faces/MasonryFace.svelte';
	import Menu from '../ui/Menu.svelte';
	import PageBanner from '../ui/PageBanner.svelte';
	import CoverTools from '../ui/CoverTools.svelte';
	import ClockHero from '../ui/ClockHero.svelte';
	import CoverSourceDialog from '../dialogs/CoverSourceDialog.svelte';

	let {
		editor,
		settings,
		onAddSource
	}: { editor: EditorState; settings: SettingsState; onAddSource?: () => void } = $props();

	const railed = $derived(settings.get<boolean>('appearance.sidebar') ?? true);

	const header = $derived(settings.get<string>('home.header') ?? 'date');
	let homeEl: HTMLElement | null = $state(null);
	const cover = new PageCover(
		untrack(() => settings),
		'home',
		{
			root: () => homeEl,
			contrast: () => (header === 'none' ? null : header === 'clock' ? 3.5 : 4.5)
		}
	);

	let configOpen = $state(false);
	let configEl: HTMLElement | null = $state(null);

	const configItems = $derived([
		{ value: 'date', label: 'Date', icon: Calendar },
		{ value: 'clock', label: 'Clock', icon: Clock },
		{ value: 'none', label: 'No header', icon: Minus },
		...(cover.url
			? []
			: [{ kind: 'divider' as const }, { value: 'cover', label: 'Add cover', icon: ImageIcon }])
	]);

	function setHeader(value: string) {
		settings.set('home.header', value).catch((e) => reportError(e, "That couldn't be saved."));
	}

	function onConfig(value: string) {
		configOpen = false;
		if (value === 'cover') cover.picking = true;
		else setHeader(value);
	}

	const view = untrack(() => homeView(editor));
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

	let noteDialog: NoteDialog | null = $state(null);
	const homeTab = untrack(() => editor.focusedTab);

	function openRow(id: string, how: boolean | 'side' = false) {
		Doc.load(id)
			.then((d) => {
				if (how === 'side' || (!how && editor.peer))
					editor.beside().openDetail(TabState.docContent(d), 'Home');
				else if (!how && d instanceof MarkdownHandle && !d.deletedAt && noteDialog)
					noteDialog.open(d);
				else editor.openDoc(d);
			})
			.catch((e) => reportError(e, "That note couldn't be opened."));
	}
</script>

<div
	class="home"
	class:full={cover.full}
	class:adjusting={cover.adjusting}
	bind:this={homeEl}
	role="presentation"
	onpointermove={(e) => cover.track(e)}
	onpointerleave={() => (cover.nearTop = false)}
>
	{#if cover.full}<PageBanner {cover} />{/if}
	<div class="scroll">
		{#if cover.url && !cover.full}<PageBanner {cover} />{/if}
		<div
			class="tools"
			class:covered={!!cover.url}
			class:away={cover.adjusting}
			style:--tool-ink={cover.toolInk || null}
		>
			{#if cover.url}
				<CoverTools shown={cover.nearTop} split tools={cover.tools} />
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
		<div class="inner" class:covered={!!cover.url}>
			{#if header !== 'none' || cover.url}
				<div class="masthead" class:centered={header === 'clock'} style:--ink={cover.ink || null}>
					{#if header !== 'none'}<ClockHero clock={header === 'clock'} />{/if}
					{#if header === 'date'}<pre class="cat" aria-hidden="true">{catAsleep}</pre>{/if}
				</div>
			{/if}
			<NoteBar
				draftKey="home-draft"
				{projects}
				covered={!!cover.url}
				typing={!cover.picking && !configOpen && !cover.adjusting}
				bind:searching
				bind:query={() => query, (v) => (view.state.search = v)}
				onFiled={() => grid?.reload()}
				onOpenNote={openRow}
			/>

			{#if !railed}
				<div class="chips">
					{#each projects.slice(0, 6) as v (v.id)}
						{@const Icon = getViewIcon(v)}
						{@const art = covers[v.id]}
						<button class="chip" type="button" onclick={() => editor.openView(v)}>
							{#if art}
								<span
									class="cover"
									style:background-image="url('{art.url}')"
									style:background-position="{art.x}% {art.y}%"
									style:background-size="{art.z * 100}%"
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
					first={30}
					onOpenRow={openRow}
				/>
			</div>
		</div>
	</div>
	<NoteDialog
		bind:this={noteDialog}
		tab={homeTab}
		{editor}
		{settings}
		onOpen={openRow}
		onChanged={() => grid?.reload()}
	/>
</div>

<Menu
	bind:open={configOpen}
	anchor={configEl}
	items={configItems}
	selected={header}
	onSelect={onConfig}
	minWidth={180}
/>

<CoverSourceDialog bind:open={cover.picking} maxEdge={3840} onPicked={(ref) => cover.pick(ref)} />

<style>
	.home {
		--box: 52px;
		--cover-gap: 4px;
		--box-top: calc(174px - var(--cover-gap));
		--find: calc(var(--box) + 10px);
		--bar: min(662px, 100%);
		position: relative;
		height: calc(100% - 2 * var(--cover-gap));
		margin: var(--cover-gap);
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

	.full {
		--quiet-card-bg: var(--color-surface);
		--quiet-card-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
	}

	.full .chip {
		background: var(--color-surface);
	}

	.tools {
		position: absolute;
		top: calc(13px - var(--cover-gap));
		right: calc(16px - var(--cover-gap));
		z-index: 1;
		display: flex;
	}

	.tools.away {
		visibility: hidden;
	}

	.config {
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

	.covered .config {
		background: transparent;
		color: var(--tool-ink, var(--color-text-primary));
		opacity: 0.75;
		transition: opacity 120ms ease;
	}

	.covered .config:hover,
	.covered .config:focus-visible {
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
		height: 108px;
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
		padding: calc(66px - var(--cover-gap)) 24px 48px;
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
