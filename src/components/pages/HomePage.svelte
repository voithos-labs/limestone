<script lang="ts">
	import {
		reportError,
		addSourceRequest,
		contextMenu,
		mark,
		toasts
	} from '#lib/overlays.svelte.js';
	import { CircleCheckBig, Folder as FolderIcon, FolderInput, Hash, Plus } from '@lucide/svelte';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { convertFileSrc } from '@tauri-apps/api/core';
	import { readFile } from '@tauri-apps/plugin-fs';
	import { openUrl } from '@tauri-apps/plugin-opener';
	import { Editor } from '@voithos-labs/aragonite/svelte';
	import type { EditorInstance, PastedImage } from '@voithos-labs/aragonite';
	import '@voithos-labs/aragonite/styles/editor-theme.css';
	import '../editor/editor-tokens.css';
	import { EDITOR_PLUGINS, logPluginError } from '../editor/editor-plugins';
	import { noteEditor } from '../editor/note-editor-plugin';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import Doc from '#lib/models/Doc.js';
	import View, {
		ANNOTATION,
		TODO,
		coverArt,
		type CoverArt,
		type FilterNode
	} from '#lib/models/View.svelte.js';
	import { tagId } from '#lib/models/Tag.js';
	import { creationSource, getSource, type Source } from '#lib/models/Source.js';
	import {
		deleteSourceAsset,
		encodeDestination,
		importSourceAssetBytes,
		MIME_EXTS
	} from '#lib/services/assets.js';
	import { currentThemeType } from '#lib/services/theme.svelte.js';
	import { registerDocumentEditor } from '#lib/shortcuts.js';
	import { folderIdPath, folderIdSource } from '#lib/models/Folder.js';
	import { getViewIcon } from '#lib/views/filterDisplay.js';
	import { stripMd } from '#lib/views/FaceRows.svelte.js';
	import { stampTitle } from '#lib/views/dateFormat.js';
	import { openProjectSetup } from '#lib/views/project.svelte.js';
	import { nameGuard } from '#lib/util/paths.js';
	import MasonryFace from '../views/faces/MasonryFace.svelte';
	import TodoCard from '../editor/TodoCard.svelte';
	import Menu from '../ui/Menu.svelte';

	let {
		editor,
		settings,
		onAddSource
	}: { editor: EditorState; settings: SettingsState; onAddSource?: () => void } = $props();

	const QUICK_TAG = 'quicknotes';
	const DRAFT_KEY = 'home-draft';
	const TITLE_MAX = 100;

	const railed = $derived(settings.get<boolean>('appearance.sidebar') ?? false);

	const view = View.create('Home');
	const face = view.faces[0];
	const tagsField = view.fields.find((f) => f.type === 'tags');
	const scope: FilterNode | null = tagsField
		? { field_id: tagsField.id, op: 'has_none', value: [ANNOTATION, TODO] }
		: null;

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

	type Draft = {
		title: string;
		body: string;
		projectId: string | null;
		sourceId: string | null;
		images: string[];
		todo: string | null;
	};

	function readDraft(): Draft {
		const none: Draft = {
			title: '',
			body: '',
			projectId: null,
			sourceId: null,
			images: [],
			todo: null
		};
		try {
			return { ...none, ...JSON.parse(localStorage.getItem(DRAFT_KEY) ?? '{}') };
		} catch {
			return none;
		}
	}

	const kept = readDraft();
	let title = $state(kept.title);
	let body = kept.body;
	let projectId: string | null = $state(kept.projectId);
	let imageSource: Source | null = null;
	let images: string[] = kept.images;
	let todo: string | null = $state(kept.todo);
	let datesOpen = $state(false);
	let titleEl: HTMLInputElement | null = $state(null);
	let open = $state(!!(kept.title || kept.body));
	let menuOpen = $state(false);
	let editorMenu = false;
	let filing = false;
	let alive = true;
	const importing = new Set<Promise<unknown>>();
	let composerEl: HTMLElement | null = $state(null);
	let instance: EditorInstance | undefined = $state();
	let projectEl: HTMLElement | null = $state(null);

	const project = $derived(projects.find((v) => v.id === projectId) ?? null);
	const targets = $derived(
		projects.filter((v) => v.unit?.startsWith('folder:') || v.unit?.startsWith('tag:'))
	);
	const targetItems = $derived([
		todo === null
			? { value: '', label: QUICK_TAG, icon: Hash }
			: { value: '', label: 'No project', icon: FolderIcon },
		...(targets.length ? [{ kind: 'divider' as const }] : []),
		...targets.map((v) => ({
			value: v.id,
			label: v.emoji ? `${v.emoji} ${v.slug}` : v.slug,
			icon: v.emoji ? undefined : getViewIcon(v)
		}))
	]);

	const plugins = [
		...EDITOR_PLUGINS,
		noteEditor({ vault: () => imageSource, currentId: () => null, historyDelta: () => null })
	];

	onMount(() => {
		(kept.sourceId ? getSource(kept.sourceId) : creationSource())
			.then((source) => {
				imageSource = source ?? null;
				if (images.length) instance?.load(body);
			})
			.catch((e) => console.error('home source failed', e));
	});

	$effect(() => {
		const inst = instance;
		if (!inst) return;
		const offs = [
			inst.on('edit', ({ doc }) => {
				body = doc.text;
				stash();
			}),
			inst.on('menu', (shown) => (editorMenu = shown)),
			registerDocumentEditor(inst)
		];
		return () => offs.forEach((off) => off());
	});

	function stash() {
		if (!title.trim() && !body.trim()) {
			localStorage.removeItem(DRAFT_KEY);
			return;
		}
		const draft: Draft = {
			title,
			body,
			projectId,
			sourceId: images.length ? (imageSource?.id ?? null) : null,
			images,
			todo
		};
		localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
	}

	function setBody(text: string) {
		body = text;
		instance?.load(text);
	}

	async function focusBody(at = body.length) {
		await tick();
		await instance?.select(at);
	}

	function resolveImageUrl(target: string): string {
		if (!imageSource || /^[a-z][a-z0-9+.-]*:/i.test(target)) return target;
		let rel = target;
		try {
			rel = decodeURIComponent(target);
		} catch {
			rel = target;
		}
		return convertFileSrc(`${imageSource.path}/${rel.replace(/\\/g, '/').replace(/^\.?\//, '')}`);
	}

	async function importImage(image: PastedImage): Promise<string | null> {
		imageSource ??= (await creationSource()) ?? null;
		if (!imageSource) {
			addSourceRequest.open();
			return null;
		}
		try {
			const rel = await importSourceAssetBytes(
				imageSource.id,
				await image.blob.arrayBuffer(),
				MIME_EXTS[image.mimeType] ?? 'png'
			);
			images = [...images, rel];
			return `![](${encodeDestination(rel)})`;
		} catch (e) {
			reportError(e, "The image couldn't be added.");
			return null;
		}
	}

	function onPasteImage(image: PastedImage): Promise<string | null> {
		const run = importImage(image);
		importing.add(run);
		void run.finally(() => setTimeout(() => importing.delete(run), 50));
		return run;
	}

	async function moveImages(text: string, used: string[], from: Source, to: Source) {
		for (const rel of used) {
			const name = rel.split('/').pop()!;
			const dot = name.lastIndexOf('.');
			const bytes = await readFile(`${from.path}/${rel}`);
			const moved = await importSourceAssetBytes(
				to.id,
				bytes,
				name.slice(dot + 1),
				name.slice(0, dot)
			);
			text = text.replaceAll(encodeDestination(rel), encodeDestination(moved));
		}
		return text;
	}

	function titled(was: Draft): { title: string; text: string } {
		const title = was.title.trim();
		const text = was.body.trim();
		if (title || was.todo === null) return { title, text };
		const [first, ...rest] = text.split('\n');
		const plain = stripMd(first).trim();
		if (!plain) return { title, text };
		if (plain.length > TITLE_MAX || first.includes('![')) {
			return { title: plain.slice(0, TITLE_MAX).trim(), text };
		}
		return { title: plain, text: rest.join('\n').trim() };
	}

	async function write(was: Draft, from: Source | null): Promise<boolean> {
		const into = projects.find((v) => v.id === was.projectId) ?? null;
		const unit = into?.unit ?? null;
		const inFolder = unit?.startsWith('folder:') ? unit : null;
		const source = inFolder ? await getSource(folderIdSource(inFolder)) : await creationSource();
		if (!source) return false;
		const used = was.images.filter((rel) => was.body.includes(encodeDestination(rel)));
		const moving = !!from && from.id !== source.id;
		const { title: name, text } = titled(was);
		const isTodo = was.todo !== null;
		const tags = inFolder ? [] : unit ? [unit] : isTodo ? [] : [tagId(QUICK_TAG)];
		const doc = await MarkdownHandle.createFromTitle(source, {
			title: name || stampTitle(),
			body: moving ? await moveImages(text, used, from, source) : text,
			dir: inFolder ? folderIdPath(inFolder) : '',
			groupIds: isTodo ? [...new Set([...tags, TODO])] : tags,
			properties: JSON.parse(was.todo || '{}')
		});
		if (isTodo) {
			toasts.push(into ? `Todo added to ${mark('project', into.slug)}.` : 'Todo added.', {
				variant: 'info',
				timeout: 5000,
				action: { label: 'Open', run: () => openRow(doc.id) }
			});
		}
		if (from) dropImages(from, moving ? was.images : was.images.filter((r) => !used.includes(r)));
		return true;
	}

	function dropImages(source: Source, rels: string[]) {
		for (const rel of rels) {
			deleteSourceAsset(source.id, rel).catch((e) => console.error('unused image kept', rel, e));
		}
	}

	async function file() {
		if (filing) return;
		filing = true;
		try {
			while (alive && importing.size) await new Promise((r) => setTimeout(r, 30));
			await fileDraft();
		} finally {
			filing = false;
		}
	}

	async function fileDraft() {
		const was: Draft = { title, body, projectId, sourceId: imageSource?.id ?? null, images, todo };
		const from = images.length ? imageSource : null;
		title = '';
		images = [];
		todo = null;
		projectId = null;
		open = false;
		if (alive && was.body) setBody('');
		body = '';
		if (!was.title.trim() && !was.body.trim()) {
			stash();
			if (from) dropImages(from, was.images);
			return;
		}
		const restore = () => {
			if (!alive || title || body) return;
			({ title, projectId, images, todo } = was);
			open = true;
			setBody(was.body);
			stash();
		};
		try {
			if (await write(was, from)) {
				stash();
				if (alive) await grid?.reload();
			} else {
				restore();
				addSourceRequest.open();
			}
		} catch (e) {
			restore();
			reportError(e, "Your note couldn't be saved. It's still in the box.");
		}
	}

	onDestroy(() => {
		alive = false;
		if (!filing && (title.trim() || body.trim())) void file();
	});

	function onLeave(e: Event) {
		if (!open || busy || editorMenu) return;
		if (composerEl?.contains(e.target as Node)) return;
		void file();
	}

	function onKey(e: KeyboardEvent) {
		if (e.isComposing || e.defaultPrevented) return;
		const inTitle = e.target instanceof HTMLInputElement && e.target.classList.contains('title');
		if (e.key === 'Escape') {
			e.preventDefault();
			(document.activeElement as HTMLElement | null)?.blur();
			void file();
		} else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
			e.preventDefault();
			void file().then(() => focusBody());
		} else if (inTitle && (e.key === 'Enter' || e.key === 'ArrowDown')) {
			e.preventDefault();
			void focusBody(0);
		}
	}

	async function toggleTodo() {
		todo = todo === null ? '{}' : null;
		stash();
		open = true;
		await tick();
		if (todo !== null && !title && !body.trim()) titleEl?.focus();
		else if (!composerEl?.contains(document.activeElement)) void focusBody();
	}

	function setTodo(properties: string) {
		todo = properties;
		stash();
	}

	let typed = '';
	function typeAnywhere(e: KeyboardEvent) {
		if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented) return;
		if (e.key.length !== 1 || (e.key === ' ' && !typed)) return;
		if (document.activeElement && document.activeElement !== document.body) return;
		e.preventDefault();
		typed += e.key;
		if (typed.length > 1) return;
		open = true;
		void focusBody().then(async () => {
			const text = typed;
			typed = '';
			await instance?.insertMarkdown(text);
		});
	}

	function onBodyClick(e: MouseEvent) {
		if (!(e.target as Element).closest('.block-host')) void focusBody();
	}

	function onLinkActivate(url: string, e: MouseEvent) {
		e.preventDefault();
		if (/^https?:/i.test(url)) void openUrl(url);
	}

	function pickProject(id: string) {
		projectId = id || null;
		menuOpen = false;
		stash();
	}

	const busy = $derived(menuOpen || datesOpen || contextMenu.open);
	let busyWas = false;
	$effect(() => {
		if (busyWas && !busy && untrack(() => open)) {
			if (untrack(() => todo !== null && !body.trim())) titleEl?.focus();
			else void focusBody();
		}
		busyWas = busy;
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

<svelte:window onkeydown={typeAnywhere} onpointerdowncapture={onLeave} onfocusin={onLeave} />

<div class="home">
	<div class="inner">
		<div
			class="composer"
			class:open
			role="group"
			aria-label="Take a note"
			bind:this={composerEl}
			onfocusin={() => (open = true)}
			onkeydown={onKey}
		>
			{#if open}
				<input
					class="title"
					type="text"
					placeholder="Title"
					spellcheck="false"
					bind:value={title}
					bind:this={titleEl}
					oninput={stash}
					use:nameGuard
				/>
			{/if}
			<div class="text" role="presentation" onclick={onBodyClick}>
				<Editor
					bind:this={instance}
					source={kept.body}
					presentationMode="live"
					scrollMode="host"
					theme={currentThemeType()}
					blockDragHandles={false}
					searchBar={false}
					placeholder={todo === null ? 'Take a note…' : 'Add details…'}
					{plugins}
					{resolveImageUrl}
					{onPasteImage}
					{onLinkActivate}
					onError={logPluginError}
				/>
			</div>
			{#if open}
				<div class="foot">
					<button
						class="where"
						type="button"
						title="Choose a project"
						bind:this={projectEl}
						onmousedown={(e) => e.preventDefault()}
						onclick={() => (menuOpen = !menuOpen)}
					>
						{#if project}
							{#if project.emoji}<span class="chip-emoji">{project.emoji}</span>
							{:else}<FolderIcon size={13} strokeWidth={1.75} />{/if}
							{project.slug}
						{:else}
							{#if todo === null}<Hash size={13} strokeWidth={1.75} />{QUICK_TAG}
							{:else}<FolderIcon size={13} strokeWidth={1.75} />No project{/if}
						{/if}
					</button>
					{#if todo !== null}
						<TodoCard
							draft={todo}
							bind:editOpen={datesOpen}
							onDraft={setTodo}
							onRemove={toggleTodo}
						/>
					{/if}
					<span class="hint">Esc to save</span>
				</div>
			{/if}
			<button
				class="todo-btn"
				class:on={todo !== null}
				type="button"
				title={todo === null ? 'Make it a todo' : 'Make it a plain note'}
				aria-label="Todo"
				aria-pressed={todo !== null}
				onmousedown={(e) => e.preventDefault()}
				onclick={toggleTodo}
			>
				<CircleCheckBig size={16} strokeWidth={1.75} />
			</button>
		</div>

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

<Menu
	bind:open={menuOpen}
	anchor={projectEl}
	items={targetItems}
	selected={projectId ?? ''}
	onSelect={pickProject}
	minWidth={180}
/>

<style>
	.home {
		height: 100%;
		overflow-y: auto;
		scrollbar-width: none;
		font-family: var(--font-ui);
		color: var(--color-text-primary);
	}

	.home::-webkit-scrollbar {
		display: none;
	}

	.inner {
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

	.composer {
		position: relative;
		flex-shrink: 0;
		width: 100%;
		max-width: 600px;
		margin: 0 auto 20px;
		border-radius: 8px;
		box-shadow: inset 0 0 0 1px var(--color-border);
		cursor: text;
		transition: box-shadow 140ms ease;
	}

	.composer.open {
		box-shadow:
			inset 0 0 0 1px var(--color-border),
			var(--menu-shadow);
	}

	.title {
		display: block;
		width: 100%;
		border: none;
		outline: none;
		background: transparent;
		font-family: var(--font-ui);
		color: var(--color-text-primary);
	}

	.title {
		padding: 15px 50px 0 18px;
		font-size: 18px;
		line-height: 1.4;
	}

	.title::placeholder {
		font-style: italic;
		color: var(--color-ui-muted);
	}

	.text {
		--font-editor: var(--font-ui);
		--editor-font-size: 15px;
		min-height: 50px;
		padding: 13px 18px;
		overflow-wrap: anywhere;
	}

	.composer.open .text {
		min-height: 96px;
		padding-top: 8px;
	}

	.text :global(.editor-tail) {
		display: none;
	}

	.todo-btn {
		position: absolute;
		top: calc(50% - 16px);
		right: 10px;
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		padding: 0;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--color-ui-dulled);
		cursor: pointer;
	}

	.composer.open .todo-btn {
		top: 10px;
	}

	.todo-btn:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.todo-btn.on {
		background: var(--accent-a14);
		color: var(--color-accent);
	}

	.foot {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
		padding: 0 14px 12px;
	}

	.where {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: 24px;
		padding: 0 10px 0 8px;
		border: none;
		border-radius: 999px;
		background: var(--chip-bg);
		font: inherit;
		font-size: 12px;
		color: var(--color-text-secondary);
		cursor: pointer;
	}

	.where:hover {
		background: var(--chip-bg-hover);
	}

	.hint {
		margin-left: auto;
		padding-right: 4px;
		font-size: 12px;
		color: var(--color-ui-muted);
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
