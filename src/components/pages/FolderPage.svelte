<script lang="ts">
	import NoteDialog from '../views/NoteDialog.svelte';
	import { folderPresence, type FolderPresence } from '#lib/views/project.svelte.js';
	import GonePage from './GonePage.svelte';
	import type { GoneAction } from './GoneActions.svelte';
	import catBox from '#assets/art/cat-box.txt?raw';
	import { reportError, toasts } from '#lib/overlays.svelte.js';
	import { onDestroy, onMount } from 'svelte';
	import { revealItemInDir } from '@tauri-apps/plugin-opener';
	import View, { listSavedViewJSON, coverArt, onViewFileChange } from '#lib/models/View.svelte.js';
	import type { CoverArt, FilterNode, ViewField, ViewFieldType } from '#lib/models/View.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import {
		foldersHidden as foldersHiddenSetting,
		type SettingsState
	} from '#lib/models/Settings.svelte.js';
	import SourceRemoval from '../dialogs/SourceRemoval.svelte';
	import { sourceRemovalItems } from '#lib/views/project.svelte.js';
	import Folder, {
		folderIdPath,
		folderIdSource,
		isSourceRoot,
		folderId
	} from '#lib/models/Folder.js';
	import { getSource, onSourceReconciled, sourceName, type Source } from '#lib/models/Source.js';
	import Doc from '#lib/models/Doc.js';
	import { mark } from '#lib/overlays.svelte.js';
	import { addSourceRequest } from '#lib/overlays.svelte.js';
	import { folderNameProblem } from '#lib/util/paths.js';
	import ListFace from '../views/faces/ListFace.svelte';
	import MasonryFace from '../views/faces/MasonryFace.svelte';
	import Menu from '../ui/Menu.svelte';
	import ViewHeader from '../views/ViewHeader.svelte';
	import { backPlace, forwardPlace } from '../editor/tabPlaces.js';
	import { contextMenu } from '#lib/overlays.svelte.js';
	import InputPopover from '../ui/InputPopover.svelte';
	import NewFolderDialog from '../dialogs/NewFolderDialog.svelte';
	import frog from '#assets/art/frog.txt?raw';
	import { openProjectSetup, projectStarting } from '#lib/views/project.svelte.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import SourceDialog from '../dialogs/SourceDialog.svelte';
	import ScrollThumb from '../ui/ScrollThumb.svelte';
	import FolderChips from '../views/FolderChips.svelte';
	import { fabContextMenu } from '../views/NewFab.svelte';
	import { undoKey } from '#lib/views/FaceRows.svelte.js';
	import { createInView } from '#lib/views/FaceRows.svelte.js';
	import { useForToday } from '#lib/views/daily.js';
	import {
		ChevronDown,
		ChevronUp,
		Folder as FolderIcon,
		FolderPlus,
		FilePlus,
		Pencil,
		Settings,
		Trash2,
		ExternalLink,
		List,
		LayoutDashboard,
		FolderTree,
		Bookmark,
		FolderInput,
		ArrowDownUp,
		SquareCheck,
		Sun
	} from '@lucide/svelte';
	import { askDeleteFolder } from '#lib/views/confirm.svelte.js';

	// A folder or a source opened as a place, not as a filtered view: what's directly inside it,
	// folders first, files after. The view underneath is the unit's own, so anything saved on it
	// (fields, faces, arrangement) carries; only the chrome is different
	let {
		view,
		tab,
		editor,
		settings
	}: { view: View; tab?: TabState; editor: EditorState; settings: SettingsState } = $props();

	const unitId = $derived(view.unit!);
	const sourceId = $derived(folderIdSource(unitId));
	const path = $derived(folderIdPath(unitId));
	const isRoot = $derived(isSourceRoot(unitId));
	const canChange = $derived(cloudStatus.canChangeFolder(sourceId, path));
	const canNote = $derived(cloudStatus.canEdit(sourceId, `${path}/`));
	const hideFolders = $derived(foldersHiddenSetting());

	let source: Source | null = $state(null);
	let folders: Folder[] = $state([]);
	let root: Folder | null = $state(null);
	const here = $derived(isRoot ? root : (folders.find((f) => f.id === unitId) ?? null));
	const subject = $derived(mark(isRoot ? 'source' : 'folder', view.slug));

	function siblingProblem(name: string, parentId: string | undefined, selfId: string | null) {
		const lower = name.trim().toLowerCase();
		return folderNameProblem(
			name,
			folders.some(
				(f) => f.id !== selfId && f.parentId === parentId && f.slug.toLowerCase() === lower
			)
		);
	}
	// folders that are projects: they have a saved view of their own, and its emoji
	let projects: Map<string, { emoji: string; cover?: CoverArt }> = $state(new Map());
	const query = $derived(((view.state.search as string | undefined) ?? '').trim());
	// direct children, or while searching every folder below here whose name matches
	const children = $derived.by(() => {
		const q = query.toLowerCase();
		const prefix = path ? `${path}/` : '';
		const under = (f: Folder) =>
			folderIdSource(f.id) === sourceId && folderIdPath(f.id).startsWith(prefix);
		const hits = q
			? folders.filter((f) => under(f) && f.slug.toLowerCase().includes(q))
			: folders.filter((f) => f.parentId === unitId);
		return hits.sort((a, b) => a.slug.localeCompare(b.slug));
	});
	const projectChildren = $derived(children.filter((f) => projects.has(f.id)));
	const plainChildren = $derived(children.filter((f) => !projects.has(f.id)));
	// where a search hit sits, relative to here
	const relDir = (f: Folder) => {
		const p = folderIdPath(f.id);
		const rel = path ? p.slice(path.length + 1) : p;
		return rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
	};
	const crumbs = $derived.by(() => {
		const segs = path ? path.split('/') : [];
		return segs.map((seg, i) => ({ slug: seg, path: segs.slice(0, i + 1).join('/') }));
	});

	async function loadFolders() {
		try {
			const [list, saved, r] = await Promise.all([
				Folder.list(),
				listSavedViewJSON(),
				Folder.fromID(`folder:${sourceId}:`).catch(() => null)
			]);
			folders = list;
			root = r;
			const marks = new Map<string, { emoji: string; cover?: CoverArt }>(
				saved
					.filter((v) => v.unit?.startsWith('folder:'))
					.map((v) => [v.unit as string, { emoji: v.emoji ?? '' }])
			);
			projects = marks;
			await Promise.all(
				saved
					.filter((v) => v.unit?.startsWith('folder:') && v.cover)
					.map(async (v) => {
						const art = await coverArt(v.unit, v.cover!);
						if (art) marks.get(v.unit!)!.cover = art;
					})
			);
			projects = new Map(marks);
		} catch (e) {
			console.error('load folders failed', e);
		}
	}

	onMount(() => {
		loadFolders();
		getSource(sourceId)
			.then((s) => (source = s))
			.catch(() => {});
		view.touchAccessed().catch(() => {});
	});

	$effect(() => onSourceReconciled(() => loadFolders()));

	async function becomeProject() {
		const unit = unitId;
		const saved = (await listSavedViewJSON()).find((v) => v.unit === unit);
		if (!saved || !tab || saved.id === view.id || unitId !== unit || projectStarting()) return;
		if (tab.content.type !== 'view' || tab.content.view !== view) return;
		const project = new View({ ...saved, slug: view.slug });
		if (tab.place === null) editor.replaceViewInTab(tab, project);
		else editor.replaceTab(tab.id, TabState.forView(project));
	}

	$effect(() => {
		void unitId;
		void becomeProject();
	});
	$effect(() => onViewFileChange(() => void becomeProject()));
	$effect(() => onSourceReconciled(() => void becomeProject()));

	let presence = $state<FolderPresence>({ state: 'ok' });

	async function checkPresence() {
		const unit = unitId;
		const next = await folderPresence(unit);
		if (unitId === unit) presence = next;
	}

	$effect(() => {
		void unitId;
		void checkPresence();
	});
	$effect(() => onSourceReconciled(() => void checkPresence()));

	function goneFor(
		p: FolderPresence,
		kind: 'project' | 'folder'
	): { headline: string; detail: string; actions: GoneAction[] } | null {
		const close = { label: 'Close', run: () => editor.closeTab(tab?.id ?? view.id, false) };
		switch (p.state) {
			case 'removed':
				return {
					headline: 'this source was removed from limestone',
					detail:
						"The folder on disk wasn't touched. Add it again from settings to bring this back.",
					actions: [close]
				};
			case 'source_missing':
				return {
					headline: `the ${p.source} source isn't available`,
					detail:
						"Check that the drive or folder is connected. This opens by itself when it's back.",
					actions: [close]
				};
			case 'gone':
				return {
					headline: `couldn't find the ${kind} ${p.path.split('/').pop()}`,
					detail: `It was at \`${p.source}/${p.path}\`. It may have been moved, renamed or deleted outside Limestone.`,
					actions: [close]
				};
			default:
				return null;
		}
	}

	const gone = $derived.by(() => {
		const g = goneFor(presence, 'folder');
		if (g && presence.state === 'gone' && source) {
			g.actions = [{ label: `Go to ${sourceName(source)}`, run: openRoot }, ...g.actions];
		}
		return g;
	});

	// ── The face: this unit's own list, the whole subtree unless narrowed to direct children ──
	const face = $derived(view.faces.find((f) => f.type === 'list') ?? view.faces[0]);
	const layout = $derived(face?.config.layout === 'list' ? 'list' : 'masonry');
	const deep = $derived(hideFolders || view.state.deep !== false);
	const folderField = $derived(view.fields.find((f: ViewField) => f.type === 'folder'));

	// sort: one key on a built-in field; an unset face sorts newest-modified first already
	const SORTS = [
		{ value: 'updated_at:desc', label: 'Newest modified' },
		{ value: 'updated_at:asc', label: 'Oldest modified' },
		{ value: 'created_at:desc', label: 'Newest created' },
		{ value: 'created_at:asc', label: 'Oldest created' },
		{ value: 'title:asc', label: 'Title A to Z' },
		{ value: 'title:desc', label: 'Title Z to A' }
	];
	const sortValue = $derived.by(() => {
		const key = face?.sort[0];
		const type = key && view.fields.find((f: ViewField) => f.id === key.field_id)?.type;
		return type ? `${type}:${key.direction}` : 'updated_at:desc';
	});
	function setSort(value: string) {
		const [type, direction] = value.split(':') as [ViewFieldType, 'asc' | 'desc'];
		const field = view.fields.find((f: ViewField) => f.type === type);
		if (face && field) face.sort = [{ field_id: field.id, direction }];
	}

	const scope: FilterNode | null = $derived.by(() => {
		if (!folderField || query) return null;
		return { field_id: folderField.id, op: deep ? 'in' : 'is', value: unitId };
	});

	function setLayout(l: 'list' | 'masonry') {
		if (face) face.config.layout = l;
	}

	// the view saves itself once it stops being the plain default, like any other view
	let lastSig = '';
	let saveTimer: ReturnType<typeof setTimeout> | null = null;
	$effect(() => {
		const sig = JSON.stringify(view.toJSON(), (k, v) =>
			k === 'active_cell' || k === 'search' || k === 'temporary' || k === 'accessed_at'
				? undefined
				: v
		);
		if (lastSig === '') {
			lastSig = sig;
			return;
		}
		if (sig === lastSig || view.temporary) return;
		lastSig = sig;
		if (saveTimer) clearTimeout(saveTimer);
		saveTimer = setTimeout(() => {
			saveTimer = null;
			view.save().catch((e) => reportError(e, "This view's changes couldn't be saved."));
		}, 250);
	});
	onDestroy(() => {
		if (saveTimer && !view.temporary)
			view.save().catch((e) => reportError(e, "This view's changes couldn't be saved."));
	});

	// ── Navigation: a place moves within its own tab, like a folder window ──────
	async function show(id: string, name: string) {
		const next = await View.forUnit(id, name);
		if (tab) editor.showViewInTab(tab, next);
		else editor.openView(next);
	}

	const openFolder = (f: Folder) => show(f.id, f.slug);
	const openInNewTab = async (f: Folder) => editor.openView(await View.forUnit(f.id, f.slug));

	function openCrumb(p: string) {
		const id = `folder:${sourceId}:${p}`;
		const f = folders.find((x) => x.id === id);
		show(id, f?.slug ?? p.split('/').pop() ?? p);
	}

	function openRoot() {
		if (source) show(`folder:${sourceId}:`, sourceName(source));
	}

	let noteDialog: NoteDialog | null = $state(null);

	function onOpenRow(rowId: string, newTab: boolean | 'side' = false) {
		Doc.load(rowId)
			.then((d) => {
				const content = TabState.docContent(d);
				if (newTab === 'side') editor.beside().openDetail(content, view.slug);
				else if (newTab || !tab) editor.openDoc(d);
				else if (editor.peer) editor.peer.openDetail(content, view.slug);
				else if (content.type === 'markdown' && !d.deletedAt && noteDialog) noteDialog.open(d);
				else editor.openDoc(d);
			})
			.catch(console.error);
	}

	// ── Sections fold; the folded set lives on the tab so it survives navigation ──
	type SectionId = 'projects' | 'folders' | 'files';
	const folded = $derived((tab?.state.folded as Record<string, boolean> | undefined) ?? {});

	function toggleFold(id: SectionId) {
		if (!tab) return;
		tab.state.folded = { ...folded, [id]: !folded[id] };
	}

	let selectedFolder: string | null = $state(null);
	let foldersShowAll = $state(false);
	let foldersHidden = $state(0);

	// ── Actions: the page's menu is the folder's menu ──────────────────────────
	let menuOpen = $state(false);
	let menuEl: HTMLElement | null = $state(null);
	let nameOpen = $state(false);
	let sourceDialogOpen = $state(false);
	let newFolderOpen = $state(false);

	const fabItems = $derived([
		{ value: 'new-note', label: 'New note', icon: FilePlus },
		{ value: 'new-todo', label: 'New todo', icon: SquareCheck },
		...(hideFolders ? [] : [{ value: 'new-folder', label: 'New folder', icon: FolderPlus }])
	]);

	async function newDoc(todo: boolean) {
		try {
			const id = await createInView(view, todo);
			if (id) onOpenRow(id);
			else addSourceRequest.open();
		} catch (e) {
			reportError(e, `A note couldn't be created in ${subject}.`, () => newDoc(todo));
		}
	}

	function onFabSelect(value: string) {
		if (value === 'new-folder') newFolderOpen = true;
		else void newDoc(value === 'new-todo');
	}

	const menuItems = $derived([
		...(hideFolders || !canNote
			? []
			: [
					{ value: 'new-folder', label: 'New folder', icon: FolderPlus },
					{ kind: 'divider' as const }
				]),
		...(isRoot
			? [{ value: 'configure', label: 'Configure source', icon: Settings }]
			: canChange
				? [{ value: 'rename', label: 'Rename', icon: Pencil }]
				: []),
		{ value: 'reveal', label: 'Reveal in file manager', icon: ExternalLink },
		...(isRoot ||
		cloudStatus.guest(sourceId) ||
		settings.get('today.folder') === folderId(sourceId, path)
			? []
			: [{ value: 'today', label: 'Use for Today', icon: Sun }]),
		...(canChange ? [{ kind: 'divider' as const }] : []),
		...(isRoot
			? sourceRemovalItems(sourceId)
			: canChange
				? [{ value: 'delete', label: 'Delete folder', icon: Trash2, danger: true }]
				: [])
	]);

	let removal: ReturnType<typeof SourceRemoval> | undefined = $state();

	// the folder goes to the trash and the page steps up to its parent
	async function deleteFolder() {
		const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
		try {
			await Folder.delete(sourceId, path);
			if (parent) openCrumb(parent);
			else openRoot();
		} catch (e) {
			Folder.reportOpError(e, `${subject} couldn't be deleted.`, deleteFolder);
		}
	}

	async function onMenuSelect(value: string) {
		menuOpen = false;
		switch (value) {
			case 'new-folder':
				newFolderOpen = true;
				break;
			case 'rename':
				nameOpen = true;
				break;
			case 'today':
				void useForToday(folderId(sourceId, path));
				break;
			case 'reveal':
				if (source) revealItemInDir(`${source.path}/${path}`).catch(console.error);
				break;
			case 'configure':
				if (source) sourceDialogOpen = true;
				break;
			case 'delete':
				await askDeleteFolder(unitId, path.split('/').pop() ?? path, deleteFolder);
				break;
			case 'remove-source':
				removal?.remove(await getSource(sourceId));
				break;
			case 'delete-source':
				await removal?.erase(await getSource(sourceId));
				break;
		}
	}

	async function createFolder(name: string) {
		try {
			const created = await Folder.create(name, sourceId, path ? { id: unitId, path } : undefined);
			await loadFolders();
			show(created.id, created.slug);
		} catch (e) {
			Folder.reportOpError(e, `${mark('folder', name)} couldn't be created.`, () =>
				createFolder(name)
			);
		}
	}

	async function commitName(raw: string) {
		const name = raw.trim();
		nameOpen = false;
		if (!name) return;
		try {
			const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
			const newId = await Folder.move(sourceId, path, `${parent}${name}`);
			const f = await Folder.fromID(newId);
			show(newId, f.slug);
		} catch (e) {
			Folder.reportOpError(e, `${subject} couldn't be renamed.`, () => commitName(raw));
		}
	}

	let bodyEl: HTMLDivElement | null = $state(null);
	let faceView: { reload(): unknown } | null = $state(null);
	let scrolled = $state(false);
	let lifted = $state(false);

	const noteScope = $derived<FilterNode | null>(
		folderField ? { field_id: folderField.id, op: 'is', value: unitId } : null
	);

	const nav = $derived.by(() => {
		if (!tab) return {};
		return { back: backPlace(editor, tab), forward: forwardPlace(editor, tab) };
	});

	const place = $derived.by(() => {
		const rootCrumb = {
			id: `folder:${sourceId}:`,
			slug: source ? sourceName(source) : '',
			repo: root?.repo
		};
		const all = [
			rootCrumb,
			...crumbs.map((c) => {
				const id = `folder:${sourceId}:${c.path}`;
				return { id, slug: c.slug, repo: folders.find((f) => f.id === id)?.repo };
			})
		];
		return {
			icon: isRoot ? FolderInput : FolderIcon,
			trail: hideFolders ? all.slice(-1) : all,
			action: canNote
				? {
						label: 'Create project',
						icon: Bookmark,
						run: () =>
							void openProjectSetup(
								editor,
								{ id: unitId, name: crumbs.at(-1)?.slug ?? view.slug },
								tab
							)
					}
				: undefined,
			toggle: hideFolders
				? undefined
				: {
						label: deep ? 'Including subfolders' : 'This folder only',
						icon: FolderTree,
						on: deep,
						run: () => (view.state.deep = !deep)
					},
			tools: [
				{
					label: layout === 'list' ? 'Show as cards' : 'Show as a list',
					icon: layout === 'list' ? LayoutDashboard : List,
					run: () => setLayout(layout === 'list' ? 'masonry' : 'list')
				},
				{
					label: 'Sort',
					icon: ArrowDownUp,
					run: (anchor: HTMLElement) =>
						contextMenu.showAt(anchor, () =>
							SORTS.map((s) => ({
								label: s.label,
								checked: s.value === sortValue,
								action: () => setSort(s.value)
							}))
						)
				}
			],
			onMoved: loadFolders
		};
	});

	// nothing here at all: no search, no folders, and the list came back empty
	let fileTotal: number | null = $state(null);
	const bare = $derived(!query && children.length === 0 && fileTotal === 0);
</script>

{#snippet fold(id: SectionId, label: string)}
	<button class="fold" class:folded={folded[id]} type="button" onclick={() => toggleFold(id)}>
		<span>{label}</span>
		<span class="fold-caret"><ChevronDown size={12} strokeWidth={2} /></span>
	</button>
{/snippet}

<svelte:window onkeydown={(e) => undoKey(e, view.id, bodyEl)} />

<div class="folder-page">
	{#if gone}
		<GonePage art={catBox} headline={gone.headline} detail={gone.detail} actions={gone.actions} />
	{:else}
		<div
			class="body"
			class:bare
			bind:this={bodyEl}
			onscroll={() => {
				scrolled = (bodyEl?.scrollTop ?? 0) > 52;
				lifted = (bodyEl?.scrollTop ?? 0) > 4;
			}}
			oncontextmenu={(e) => canNote && fabContextMenu(e, fabItems, onFabSelect, '.one, .one-note')}
			role="presentation"
		>
			<div class="inner" class:bare>
				<ViewHeader
					{view}
					{nav}
					{place}
					{canNote}
					{lifted}
					docked={scrolled}
					{noteScope}
					onOpenUnit={show}
					onOpenNewTab={async (id, name) => editor.openView(await View.forUnit(id, name))}
					onFiled={() => faceView?.reload()}
					onMore={(anchor) => {
						menuEl = anchor;
						menuOpen = !menuOpen;
					}}
				/>

				<div class="column">
					{#if projectChildren.length > 0}
						<div class="section-label">
							{@render fold('projects', 'Projects')}
						</div>
						{#if !folded.projects}
							<div class="strip">
								<FolderChips
									folders={projectChildren}
									{projects}
									cards
									whereOf={(f) => (query ? relDir(f) : '')}
									onOpen={openInNewTab}
									onChanged={loadFolders}
									bind:selected={selectedFolder}
									owner={view.id}
									within={unitId}
								/>
							</div>
						{/if}
					{/if}

					{#if plainChildren.length > 0 && !hideFolders}
						<div class="section-label">
							{@render fold('folders', 'Folders')}
							{#if !folded.folders && (foldersHidden > 0 || foldersShowAll)}
								<button
									class="more-btn"
									type="button"
									onclick={() => (foldersShowAll = !foldersShowAll)}
								>
									{#if foldersShowAll}
										<ChevronUp size={13} strokeWidth={1.75} />
									{:else}
										<ChevronDown size={13} strokeWidth={1.75} />
									{/if}
									<span>{foldersShowAll ? 'fewer' : `${foldersHidden} more`}</span>
								</button>
							{/if}
						</div>
						{#if !folded.folders}
							<div class="strip">
								<FolderChips
									folders={plainChildren}
									rows={query ? 99 : 3}
									whereOf={(f) => (query ? relDir(f) : '')}
									onOpen={openFolder}
									onOpenNewTab={openInNewTab}
									onMakeProject={(f) => openProjectSetup(editor, { id: f.id, name: f.slug }, tab)}
									onChanged={loadFolders}
									bind:selected={selectedFolder}
									bind:showAll={foldersShowAll}
									onHidden={(n) => (foldersHidden = n)}
									owner={view.id}
									within={unitId}
								/>
							</div>
						{/if}
					{/if}

					<div class="section-label files">
						{@render fold('files', 'Files')}
					</div>
					{#if face && !folded.files}
						{#if layout === 'masonry'}
							<MasonryFace
								bind:this={faceView}
								{view}
								{face}
								{onOpenRow}
								{scope}
								moveable
								quiet
								editable={false}
								onTotal={(n) => (fileTotal = n)}
							/>
						{:else}
							<ListFace
								bind:this={faceView}
								{view}
								{face}
								{onOpenRow}
								{scope}
								moveable
								editable={false}
								onTotal={(n) => (fileTotal = n)}
							/>
						{/if}
					{/if}
					{#if bare}
						<div class="nothing">
							<pre class="frog">{frog}</pre>
							<p class="bare-text">pretty empty...</p>
						</div>
					{/if}
				</div>
			</div>
		</div>

		<ScrollThumb scroller={bodyEl} top={63} />
	{/if}
	<NoteDialog
		bind:this={noteDialog}
		{tab}
		{editor}
		{settings}
		moveable
		onOpen={onOpenRow}
		onChanged={() => faceView?.reload()}
	/>
</div>

<Menu
	bind:open={menuOpen}
	anchor={menuEl}
	items={menuItems}
	onSelect={onMenuSelect}
	minWidth={200}
/>
<SourceDialog
	bind:open={sourceDialogOpen}
	mode="edit"
	{source}
	onSaved={() => getSource(sourceId).then((s) => (source = s))}
/>
<InputPopover
	bind:open={nameOpen}
	anchor={nameOpen ? (bodyEl?.querySelector<HTMLElement>('.title-inline') ?? menuEl) : null}
	value={crumbs.at(-1)?.slug ?? ''}
	placeholder="Folder name"
	icon={FolderIcon}
	guard="file"
	problem={(v) => (v.trim() === here?.slug ? null : siblingProblem(v, here?.parentId, unitId))}
	onChange={(v) => commitName(String(v ?? ''))}
/>
<NewFolderDialog
	bind:open={newFolderOpen}
	onCreate={createFolder}
	problem={(v) => siblingProblem(v, unitId, null)}
/>

<SourceRemoval
	bind:this={removal}
	onDone={() => editor.closeTab(tab?.id ?? view.id, false)}
	onError={(message) => toasts.push(message)}
/>

<style>
	.folder-page {
		position: relative;
		display: flex;
		flex-direction: column;
		height: 100%;
		width: 100%;
		overflow: hidden;
		font-family: var(--font-ui);
	}

	.body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		scrollbar-width: none;
		padding-bottom: 40px;
	}

	.body::-webkit-scrollbar {
		display: none;
	}

	/* an empty folder fills the page so the frog can sit in the middle of what's left */
	.body.bare {
		padding-bottom: 0;
	}

	.inner.bare {
		display: flex;
		flex-direction: column;
		box-sizing: border-box;
		min-height: 100%;
	}

	.column {
		width: 100%;
		max-width: var(--view-max-width, 1000px);
		margin-inline: auto;
	}

	.inner.bare .column {
		display: flex;
		flex: 1;
		flex-direction: column;
	}

	:global(:where([data-narrow~='1040'])) .column > :global(.list-face) {
		margin-right: 38px;
	}

	:global(:where([data-narrow~='1040']))
		.column
		> :global(.list-face .row:is(.row, :hover, :focus)) {
		margin-right: -24px;
		padding-right: 24px;
		border-radius: 8px;
	}

	:global(:where([data-narrow~='1040'])) .column > :global(.list-face .row::before) {
		display: none;
	}

	:global(:where([data-narrow~='1040'])) .column > :global(.list-face .row-btn) {
		left: calc(100% - 24px);
		width: 24px;
	}

	.strip {
		margin: 0 24px 6px;
	}

	.nothing {
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 16px;
		margin: 0 24px;
		padding-bottom: 48px;
		color: var(--color-ui-dulled);
	}

	.frog {
		margin: 0;
		font-family: var(--font-mono);
		font-size: 11px;
		line-height: 1.2;
		white-space: pre;
		user-select: none;
	}

	.bare-text {
		margin: 0;
		font-family: var(--font-mono);
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.section-label {
		display: flex;
		align-items: center;
		height: 22px;
		margin: 28px 24px 8px;
		font-size: 12px;
		font-weight: 500;
		color: var(--color-ui-muted);
	}

	.section-label:first-of-type {
		margin-top: 14px;
	}

	/* the label is the fold toggle; its caret shows on hover, and stays while folded */
	.fold {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 0;
		border: none;
		background: transparent;
		font: inherit;
		color: inherit;
		cursor: pointer;
	}

	.fold:hover {
		color: var(--color-text-primary);
	}

	.fold-caret {
		display: inline-flex;
		align-items: center;
		opacity: 0;
		transition:
			opacity 80ms ease,
			transform 120ms ease;
	}

	.fold:hover .fold-caret,
	.fold.folded .fold-caret {
		opacity: 1;
	}

	.fold.folded .fold-caret {
		transform: rotate(-90deg);
	}

	.more-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		margin-left: auto;
		height: 22px;
		padding: 0 6px 0 4px;
		border: none;
		border-radius: 5px;
		background: transparent;
		font: inherit;
		font-weight: 400;
		color: var(--color-ui-dulled);
		cursor: pointer;
	}

	.more-btn:hover {
		color: var(--color-text-secondary);
		background: var(--chip-bg);
	}

	/* folders: compact chips in a grid, like a place's shelves */
</style>
