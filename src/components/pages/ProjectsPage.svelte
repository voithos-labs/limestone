<script lang="ts">
	import cat from '#assets/art/cat.txt?raw';
	import { tick, untrack } from 'svelte';
	import {
		ChevronDown,
		CornerDownLeft,
		FolderInput,
		ImageUp,
		LayoutGrid,
		LayoutPanelTop,
		List,
		NotebookText,
		Pin,
		PinOff,
		Plus,
		Search,
		SquareCheck,
		X
	} from '@lucide/svelte';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import type { TabState } from '#lib/models/EditorState.svelte.js';
	import View, {
		coverArt,
		onAppViewChange,
		onViewFileChange,
		sanitizeName,
		type CoverArt
	} from '#lib/models/View.svelte.js';
	import Folder, { folderId, folderIdSource } from '#lib/models/Folder.js';
	import { getDefaultSourceId, listSources, sourceName, type Source } from '#lib/models/Source.js';
	import {
		addSourceRequest,
		ctxMenu,
		mark,
		reportError,
		type CtxEntry
	} from '#lib/overlays.svelte.js';
	import { nameGuard } from '#lib/util/paths.js';
	import { formatDateCompact } from '#lib/views/dateFormat.js';
	import { hashColor } from '#lib/views/fieldValue.js';
	import { getViewIcon } from '#lib/views/filterDisplay.js';
	import { applyProjectTemplate, groupProjects, nextPin } from '#lib/views/project.svelte.js';
	import CoverSourceDialog from '../dialogs/CoverSourceDialog.svelte';
	import Menu from '../ui/Menu.svelte';

	let { tab, editor }: { tab: TabState; editor: EditorState } = $props();

	const TEMPLATES = [
		{ id: 'project', label: 'Project', hint: 'Notes, todos and folders', icon: LayoutPanelTop },
		{ id: 'todo', label: 'Todo list', hint: 'Tasks with due dates', icon: SquareCheck },
		{ id: 'journal', label: 'Journal', hint: 'A day at a time', icon: NotebookText },
		{ id: 'notes', label: 'Notes', hint: 'Everything as a list', icon: List },
		{ id: 'grid', label: 'Grid', hint: 'Everything as cards', icon: LayoutGrid }
	];

	let projects: View[] = $state([]);
	let covers: Record<string, CoverArt> = $state({});
	let folders: Folder[] = $state([]);
	let sources: Source[] = $state([]);
	let sourceId = $state('');
	let loaded = $state(false);

	let query = $state('');
	let template = $state(0);
	let cursor = $state(0);
	let busy = $state(false);
	let inputEl: HTMLInputElement | null = $state(null);
	let pageEl: HTMLElement | null = $state(null);
	let sourceOpen = $state(false);
	let sourceEl: HTMLElement | null = $state(null);
	let coverFor: View | null = $state(null);
	let coverOpen = $state(false);

	async function load() {
		try {
			const saved = (await View.listSaved()).filter((v) => !v.builtin);
			const art = await Promise.all(
				saved
					.filter((v) => v.cover && !v.coverHidden)
					.map(async (v) => [v.id, await coverArt(v.unit, v.cover)] as const)
			);
			covers = Object.fromEntries(art.filter(([, a]) => a)) as Record<string, CoverArt>;
			projects = saved;
			loaded = true;
		} catch (e) {
			reportError(e, "Your projects couldn't be loaded.");
		}
	}

	$effect(() => {
		untrack(async () => {
			void load();
			void tick().then(() => inputEl?.focus());
			const [all, def, dirs] = await Promise.all([
				listSources(),
				getDefaultSourceId(),
				Folder.list().catch(() => [])
			]);
			sources = all;
			folders = dirs;
			sourceId = def ?? all[0]?.id ?? '';
		});
		const stops = [onAppViewChange(load), onViewFileChange(load)];
		return () => stops.forEach((stop) => stop());
	});

	const text = $derived(query.trim().toLowerCase());
	const matches = $derived(
		projects
			.filter((v) => v.slug.toLowerCase().includes(text))
			.sort(
				(a, b) =>
					Number(b.slug.toLowerCase().startsWith(text)) -
						Number(a.slug.toLowerCase().startsWith(text)) || a.slug.localeCompare(b.slug)
			)
	);
	const groups = $derived.by(() => {
		if (text) return [{ label: '', items: matches }];
		const { pinned, recent, earlier } = groupProjects(projects);
		return [
			{ label: 'Pinned', items: pinned },
			{ label: 'Recent', items: recent },
			{ label: 'Earlier', items: earlier }
		].filter((g) => g.items.length);
	});

	const slug = $derived(sanitizeName(query));
	const target = $derived(slug && sourceId ? folderId(sourceId, slug).toLowerCase() : '');
	const exists = $derived(!!target && projects.some((v) => v.unit?.toLowerCase() === target));
	const folder = $derived(folders.find((f) => f.id.toLowerCase() === target));
	const creatable = $derived(!!text && !!slug && !exists);
	const source = $derived(sources.find((s) => s.id === sourceId));

	const lead = $derived(creatable ? 1 : 0);
	const count = $derived(text ? matches.length + lead : 0);
	const onCreate = $derived(creatable && cursor === 0);
	const picked = $derived(text ? matches[cursor - lead] : undefined);

	function onInput() {
		cursor = creatable && matches.length ? 1 : 0;
	}

	function open(v: View) {
		editor.showViewInTab(tab, v);
	}

	async function create() {
		if (busy || !creatable) return;
		busy = true;
		const name = slug;
		try {
			const made = folder ?? (await Folder.create(name, sourceId));
			const view = await View.forUnit(made.id, made.slug);
			applyProjectTemplate(view, TEMPLATES[template].id);
			await view.save();
			open(view);
		} catch (e) {
			Folder.reportOpError(e, `${mark('project', name)} couldn't be created.`, () => void create());
		} finally {
			busy = false;
		}
	}

	async function reveal() {
		await tick();
		pageEl?.querySelector('.card.picked')?.scrollIntoView({ block: 'nearest' });
	}

	function onKey(e: KeyboardEvent) {
		if (e.isComposing) return;
		if (e.key === 'Escape' && query) {
			e.preventDefault();
			e.stopPropagation();
			query = '';
			cursor = 0;
		} else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && count) {
			e.preventDefault();
			cursor = (cursor + (e.key === 'ArrowDown' ? 1 : -1) + count) % count;
			void reveal();
		} else if (e.key === 'Tab' && creatable) {
			e.preventDefault();
			cursor = 0;
			template = (template + (e.shiftKey ? -1 : 1) + TEMPLATES.length) % TEMPLATES.length;
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (onCreate) void create();
			else if (picked) open(picked);
			else if (text && !sourceId) addSourceRequest.open();
		}
	}

	async function patch(v: View, change: Parameters<typeof View.patch>[1]) {
		try {
			await View.patch(v.id, change);
			await load();
		} catch (e) {
			reportError(e, `${mark('project', v.slug)} couldn't be changed.`);
		}
	}

	function menuFor(v: View): CtxEntry[] {
		return [
			{
				label: v.pinned ? 'Unpin' : 'Pin',
				icon: v.pinned ? PinOff : Pin,
				action: () => void patch(v, { pinned: v.pinned ? 0 : nextPin(projects) })
			},
			{ divider: true },
			{
				label: v.cover ? 'Replace cover' : 'Add cover',
				icon: ImageUp,
				action: () => {
					coverFor = v;
					coverOpen = true;
				}
			},
			...(v.cover
				? [{ label: 'Remove cover', icon: X, action: () => void patch(v, { cover: '' }) }]
				: [])
		];
	}
</script>

{#snippet card(v: View)}
	{@const Icon = getViewIcon(v)}
	{@const art = covers[v.id]}
	<div class="slot">
		<button
			class="card"
			class:picked={picked?.id === v.id}
			type="button"
			title={v.slug}
			use:ctxMenu={() => menuFor(v)}
			onclick={() => open(v)}
		>
			<span class="face tag-c{1 + (hashColor(v.slug) % 15)}">
				{#if art}
					<img
						src={art.url}
						alt=""
						loading="lazy"
						draggable="false"
						style:object-position="{art.x}% {art.y}%"
						style:transform="scale({art.z})"
						style:transform-origin="{art.x}% {art.y}%"
						onerror={() => delete covers[v.id]}
					/>
				{:else if v.emoji}
					<span class="big">{v.emoji}</span>
				{:else}
					<Icon size={24} strokeWidth={1.5} />
				{/if}
			</span>
			<span class="line">
				{#if art && v.emoji}<span class="small">{v.emoji}</span>{/if}
				<span class="name">{v.slug}</span>
				<span class="date">{formatDateCompact(v.accessedAt)}</span>
			</span>
		</button>
		<button
			class="pin"
			class:on={v.pinned}
			type="button"
			title={v.pinned ? 'Unpin' : 'Pin'}
			onclick={() => void patch(v, { pinned: v.pinned ? 0 : nextPin(projects) })}
		>
			<Pin size={13} />
		</button>
	</div>
{/snippet}

<div class="projects" bind:this={pageEl}>
	<div class="inner">
		<div class="finder" class:open={creatable}>
			<label class="field">
				<Search size={17} strokeWidth={1.75} />
				<input
					class="search-input"
					bind:this={inputEl}
					bind:value={query}
					use:nameGuard={'project'}
					oninput={onInput}
					onkeydown={onKey}
					placeholder="Find or create a project…"
					aria-label="Find or create a project"
					spellcheck="false"
					autocomplete="off"
				/>
			</label>
			{#if creatable}
				<div class="make" class:active={onCreate}>
					<button class="make-row" type="button" disabled={busy} onclick={() => void create()}>
						<Plus size={16} strokeWidth={1.75} />
						<span class="make-name">
							{folder ? `Turn the folder "${folder.slug}" into a project` : `Create "${slug}"`}
						</span>
						{#if onCreate}<span class="hint">Enter <CornerDownLeft size={12} /></span>{/if}
					</button>
				</div>
				<div class="kinds">
					{#each TEMPLATES as t, i (t.id)}
						{@const Icon = t.icon}
						<button
							class="kind"
							class:on={i === template}
							type="button"
							title={t.hint}
							onclick={() => {
								template = i;
								cursor = 0;
								inputEl?.focus();
							}}
						>
							<Icon size={13} strokeWidth={1.75} />{t.label}
						</button>
					{/each}
					{#if sources.length > 1}
						<button
							class="kind where"
							type="button"
							title="Where it's created"
							bind:this={sourceEl}
							onclick={() => (sourceOpen = !sourceOpen)}
						>
							<FolderInput size={13} strokeWidth={1.75} />
							<span>{source ? sourceName(source) : ''}</span>
							<ChevronDown size={12} />
						</button>
					{:else}
						<span class="hint">Tab to change</span>
					{/if}
				</div>
			{/if}
		</div>

		{#each groups as g (g.label)}
			{#if g.items.length}
				<section>
					{#if g.label}<h2>{g.label}</h2>{/if}
					<div class="grid">
						{#each g.items as v (v.id)}{@render card(v)}{/each}
					</div>
				</section>
			{/if}
		{/each}

		{#if loaded && (text ? !matches.length : !projects.length)}
			<div class="none">
				<pre aria-hidden="true">{cat}</pre>
				{#if !text}<p>Name your first project above.</p>{/if}
			</div>
		{/if}
	</div>
</div>

<Menu
	bind:open={sourceOpen}
	anchor={sourceEl}
	items={sources.map((s) => ({ value: s.id, label: sourceName(s), icon: FolderInput }))}
	selected={sourceId}
	onSelect={(v) => {
		sourceId = v;
		inputEl?.focus();
	}}
	minWidth={200}
/>
<CoverSourceDialog
	bind:open={coverOpen}
	sourceId={coverFor?.unit?.startsWith('folder:') ? folderIdSource(coverFor.unit) : undefined}
	stem={`${coverFor?.slug ?? ''} cover`}
	onPicked={(ref) => coverFor && void patch(coverFor, { cover: ref, coverHidden: false })}
/>

<style>
	.projects {
		height: 100%;
		overflow-y: auto;
		scrollbar-width: none;
		font-family: var(--font-ui);
		color: var(--color-text-primary);
	}

	.projects::-webkit-scrollbar {
		display: none;
	}

	.inner {
		max-width: var(--view-max-width, 1000px);
		margin: 0 auto;
		padding: 64px 24px 48px;
	}

	.finder {
		--box-bg: var(--chip-bg);
		width: 100%;
		max-width: 600px;
		margin: 0 auto 32px;
		border-radius: 26px;
		background: var(--box-bg);
	}

	:global(:root[data-theme-type='light']) .finder {
		--box-bg: var(--chip-bg-hover);
	}

	.finder.open {
		border-radius: 20px;
	}

	.field {
		display: flex;
		align-items: center;
		gap: 12px;
		height: 52px;
		padding: 0 20px;
		cursor: text;
	}

	.field :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-dulled);
	}

	.field input {
		flex: 1;
		min-width: 0;
		border: none;
		outline: none;
		background: transparent;
		font: inherit;
		font-size: 15px;
		color: inherit;
	}

	.field input::placeholder {
		color: var(--color-ui-muted);
	}

	.make {
		margin: 0 8px;
		border-radius: 12px;
	}

	.make.active,
	.make:hover {
		background: var(--chip-bg-hover);
	}

	.make-row {
		display: flex;
		align-items: center;
		gap: 12px;
		width: 100%;
		height: 38px;
		padding: 0 12px;
		border: none;
		background: transparent;
		font: inherit;
		font-size: 14px;
		text-align: left;
		color: inherit;
		cursor: pointer;
	}

	.make-row :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.make-name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.hint {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		flex-shrink: 0;
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.kinds {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		padding: 8px 20px 12px 40px;
	}

	.kinds .hint {
		margin-left: auto;
	}

	.kind {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 26px;
		padding: 0 10px;
		border: none;
		border-radius: 999px;
		background: transparent;
		font: inherit;
		font-size: 12.5px;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.kind:hover {
		color: var(--color-text-primary);
	}

	.kind.on {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.where {
		min-width: 0;
		max-width: 160px;
		margin-left: auto;
	}

	.where span {
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.where :global(svg) {
		flex-shrink: 0;
	}

	section {
		margin-bottom: 28px;
	}

	h2 {
		margin: 0 0 10px;
		font-size: 13px;
		font-weight: 500;
		color: var(--color-ui-muted);
	}

	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
		gap: 12px;
	}

	.slot {
		position: relative;
		min-width: 0;
	}

	.card {
		display: block;
		width: 100%;
		padding: 0;
		border: none;
		border-radius: 8px;
		outline: none;
		overflow: hidden;
		background: transparent;
		font: inherit;
		text-align: left;
		color: inherit;
		cursor: pointer;
	}

	.card::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: 8px;
		box-shadow: inset 0 0 0 1px var(--color-border);
		pointer-events: none;
	}

	.slot:hover .card,
	.card:focus-visible,
	.card.picked {
		background: var(--chip-bg);
	}

	.card.picked::after,
	.card:focus-visible::after {
		box-shadow: inset 0 0 0 1.5px var(--color-accent);
	}

	.face {
		display: grid;
		place-items: center;
		height: 88px;
		overflow: hidden;
		background: color-mix(
			in srgb,
			hsl(var(--tag-h) var(--tag-s) var(--tag-bg-l)) var(--wash, 40%),
			var(--color-surface)
		);
		color: hsl(var(--tag-h) var(--tag-s) var(--tag-fg-l));
	}

	:global(:root[data-theme-type='light']) .face {
		--wash: 65%;
	}

	.face img {
		width: 100%;
		height: 88px;
		object-fit: cover;
	}

	.big {
		font-size: 26px;
		line-height: 1;
	}

	.line {
		display: flex;
		align-items: center;
		gap: 8px;
		height: 42px;
		padding: 0 14px;
		font-size: 14px;
	}

	.small {
		font-size: 14px;
		line-height: 1;
	}

	.name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.date {
		flex-shrink: 0;
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.pin {
		position: absolute;
		top: 8px;
		right: 8px;
		display: grid;
		place-items: center;
		width: 26px;
		height: 26px;
		padding: 0;
		border: none;
		border-radius: 999px;
		background: var(--color-surface);
		color: var(--color-ui-muted);
		opacity: 0;
		cursor: pointer;
		transition: opacity 100ms ease;
	}

	.slot:hover .pin,
	.pin:focus-visible {
		opacity: 1;
	}

	.pin:hover,
	.pin.on {
		color: var(--color-text-primary);
	}

	.none {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 12px;
		padding-top: 24px;
		font-size: 13px;
		color: var(--color-ui-muted);
	}

	.none pre {
		margin: 0;
		font-family: var(--font-mono);
		font-size: 11px;
		line-height: 1.15;
		user-select: none;
	}

	.none p {
		margin: 0;
	}
</style>
