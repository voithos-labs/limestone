<script lang="ts">
	import { onMount } from 'svelte';
	import View, { ViewFace, VIEW_FIELD_SORTABLE, type SortKey } from '#lib/models/View.svelte.js';
	import { listSavedViewJSON } from '#lib/models/View.svelte.js';
	import type {
		FilterCompound,
		FilterLeaf,
		FilterNode,
		ViewField
	} from '#lib/models/View.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import { TODO_STATUS } from '#lib/models/View.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import { foldersHidden as foldersHiddenSetting } from '#lib/models/Settings.svelte.js';
	import { fieldLabel, fieldSections } from '#lib/views/fieldValue.js';
	import { getFieldIcon } from '#lib/views/filterDisplay.js';
	import { openHow, stripMd } from '#lib/views/FaceRows.svelte.js';
	import { getSource, onSourceReconciled } from '#lib/models/Source.js';
	import Folder, { folderIdPath, folderIdSource } from '#lib/models/Folder.js';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import { select } from '#lib/services/db.js';
	import { readTextFile } from '@tauri-apps/plugin-fs';
	import { contextMenu, ctxMenu, type CtxEntry } from '#lib/overlays.svelte.js';
	import {
		dashboardNotes,
		dashboardSections,
		DASH_SECTION_LABEL,
		type DashSection
	} from '#lib/views/project.svelte.js';
	import FeedFace from './FeedFace.svelte';
	import ListFace from './ListFace.svelte';
	import MasonryFace from './MasonryFace.svelte';
	import FolderChips from '../FolderChips.svelte';
	import ArrangeFields from '../ArrangeFields.svelte';
	import {
		ArrowDown,
		ArrowDownAZ,
		ArrowDownUp,
		ArrowUp,
		ArrowUpAZ,
		ChevronRight,
		CircleDashed,
		Columns2,
		EyeOff,
		FolderPlus,
		Funnel,
		LayoutArrowDown,
		Pencil,
		Plus,
		SlidersHorizontal,
		SquareArrowOutUpRight,
		SquareCheck,
		Tag,
		X
	} from '@lucide/svelte';

	let {
		view,
		face,
		editor,
		settings,
		scope = null,
		zoom = 1,
		onOpenRow,
		onActive,
		onOpenUnit,
		onNew,
		onNewFolder,
		onMakeProject,
		onFilter
	}: {
		view: View;
		face: ViewFace;
		editor: EditorState;
		settings: SettingsState;
		scope?: FilterNode | null;
		zoom?: number;
		onOpenRow?: (rowId: string, newTab?: boolean | 'side') => void;
		onActive?: (id: string | null) => void;
		onOpenUnit?: (id: string, name: string, newTab?: boolean) => void;
		onNew?: (field?: ViewField, value?: unknown) => void;
		onNewFolder?: () => void;
		onMakeProject?: (id: string, name: string) => void;
		onFilter?: () => void;
	} = $props();

	const TODO = 'tag:todo';
	const LIMIT = 7;
	const byType = (t: string) => view.fields.find((f: ViewField) => f.type === t);
	const titleId = $derived(byType('title')?.id ?? '');
	const tagsId = $derived(byType('tags')?.id ?? '');
	const updatedId = $derived(byType('updated_at')?.id ?? '');
	const createdId = $derived(byType('created_at')?.id ?? '');
	const folderId = $derived(byType('folder')?.id ?? '');
	const doneId = `${TODO}/done`;
	const dueId = `${TODO}/due`;

	const notes = $derived(dashboardNotes(face));
	const todoFace = ViewFace.create('list');
	const notesFace = ViewFace.create('list');

	type Sort = { field_id: string; direction: 'asc' | 'desc' };
	const todoSort = $derived.by((): Sort | null => {
		const saved = face.config.todo_sort as Sort | undefined;
		return saved?.field_id && view.fields.some((f) => f.id === saved.field_id) ? saved : null;
	});
	const todoDefault = $derived(
		(
			[
				{ field_id: dueId, direction: 'asc', nulls: 'last' },
				{ field_id: createdId, direction: 'desc' }
			] as SortKey[]
		).filter((k) => k.field_id)
	);

	const todoFilter = $derived(face.config.todo_filter as FilterCompound | undefined);
	const todoFiltered = $derived(!!todoFilter?.children.length);

	type Layout = { display: string[]; right: string[] };
	const todoLayout = $derived.by((): Layout => {
		const saved = face.config.upcoming_layout as Layout | undefined;
		if (saved?.display?.length) return saved;
		return { display: [doneId, titleId, dueId].filter(Boolean), right: [dueId] };
	});

	$effect.pre(() => {
		todoFace.display_field_ids = [...todoLayout.display];
		todoFace.config.right = [...todoLayout.right];
		todoFace.config.hide_tag = TODO;
		todoFace.additive_filter = {
			op: 'and',
			children: [
				{ field_id: tagsId, op: 'has_any', value: [TODO] },
				{ field_id: doneId, op: 'eq', value: false },
				...(todoFilter ? [todoFilter] : [])
			]
		};
		todoFace.sort = todoSort ? [{ ...todoSort, nulls: 'last' }] : [...todoDefault];
	});

	$effect(() => {
		const next = {
			display: [...todoFace.display_field_ids],
			right: [...(todoFace.config.right ?? [])]
		};
		if (JSON.stringify(next) !== JSON.stringify(todoLayout)) face.config.upcoming_layout = next;
	});

	$effect.pre(() => {
		notesFace.display_field_ids = [titleId, folderId, tagsId, updatedId].filter(Boolean);
		notesFace.config.right = [folderId, tagsId, updatedId];
		notesFace.config.color_by = face.config.color_by ?? null;
		notesFace.additive_filter = {
			op: 'and',
			children: [
				face.additive_filter,
				face.config.todos_in_notes !== false
					? {
							op: 'or',
							children: [
								{ field_id: tagsId, op: 'has_none', value: [TODO] },
								{ field_id: doneId, op: 'eq', value: false }
							]
						}
					: { field_id: tagsId, op: 'has_none', value: [TODO] }
			]
		};
		notesFace.sort = face.sort.length
			? [...face.sort]
			: [{ field_id: updatedId, direction: 'desc' as const }];
	});

	function sortEntries(): CtxEntry[] {
		const cur = todoSort;
		const def = todoDefault[0];
		const set = (next: Sort | null) => (face.config.todo_sort = next ?? undefined);
		const dir = cur?.direction ?? def?.direction ?? 'desc';
		const fid = cur?.field_id ?? def?.field_id ?? '';
		return [
			{
				label: 'Default',
				icon: ArrowDownUp,
				checked: !cur,
				keepOpen: true,
				action: () => set(null)
			},
			{ divider: true },
			...fieldSections(
				view.fields.filter((f) => VIEW_FIELD_SORTABLE.has(f.type)).filter((f) => f.id !== doneId)
			).flatMap((s): CtxEntry[] => [
				...(s.label ? [{ divider: true as const, label: s.label }] : []),
				...s.fields.map((f) => ({
					label: fieldLabel(f),
					icon: getFieldIcon(f.type),
					checked: cur?.field_id === f.id,
					keepOpen: true,
					action: () => set({ field_id: f.id, direction: dir })
				}))
			]),
			{ divider: true },
			{
				label: 'Ascending',
				icon: ArrowUpAZ,
				checked: dir === 'asc',
				disabled: !fid,
				keepOpen: true,
				action: () => set({ field_id: fid, direction: 'asc' })
			},
			{
				label: 'Descending',
				icon: ArrowDownAZ,
				checked: dir === 'desc',
				disabled: !fid,
				keepOpen: true,
				action: () => set({ field_id: fid, direction: 'desc' })
			}
		];
	}
	const TYPE_RANK: Record<string, number> = { list: 0, kanban: 1, masonry: 2 };
	function hasLeaf(n: FilterNode, ok: (l: FilterLeaf) => boolean): boolean {
		return 'children' in n ? n.children.some((c) => hasLeaf(c, ok)) : ok(n);
	}
	const isTodoLeaf = (l: FilterLeaf) =>
		l.field_id === tagsId && l.op === 'has_any' && Array.isArray(l.value) && l.value.includes(TODO);
	const allTodos = $derived(
		view.faces
			.filter((f) => f.type in TYPE_RANK && hasLeaf(f.additive_filter, isTodoLeaf))
			.sort(
				(a, b) =>
					a.additive_filter.children.length - b.additive_filter.children.length ||
					TYPE_RANK[a.type] - TYPE_RANK[b.type]
			)[0] ?? null
	);

	const leadId = $derived(todoLayout.display[0]);

	function setLead(id: string) {
		const mine = (x: string) => x !== doneId && x !== TODO_STATUS;
		face.config.upcoming_layout = {
			display: [id, ...todoLayout.display.filter(mine)],
			right: todoLayout.right.filter(mine)
		};
	}

	function leadEntries(): CtxEntry[] {
		return [
			{
				label: 'Checkbox',
				icon: SquareCheck,
				checked: leadId === doneId,
				keepOpen: true,
				action: () => setLead(doneId)
			},
			{
				label: 'Status',
				icon: CircleDashed,
				checked: leadId === TODO_STATUS,
				keepOpen: true,
				action: () => setLead(TODO_STATUS)
			}
		];
	}

	const chipFields = $derived(
		view.fields.filter((f) => f.type === 'select' && f.unit !== 'tag:annotation' && f.id !== leadId)
	);
	const chipId = $derived(todoLayout.display.find((id) => chipFields.some((f) => f.id === id)));

	function setChip(id: string | null) {
		const others = (x: string) => !chipFields.some((f) => f.id === x);
		const display = todoLayout.display.filter(others);
		const right = todoLayout.right.filter(others);
		if (id) {
			const due = display.indexOf(dueId);
			display.splice(due < 0 ? display.length : due, 0, id);
			right.unshift(id);
		}
		face.config.upcoming_layout = { display, right };
	}

	function chipEntries(): CtxEntry[] {
		return [
			{
				label: 'None',
				icon: X,
				checked: !chipId,
				keepOpen: true,
				action: () => setChip(null)
			},
			{ divider: true },
			...fieldSections(chipFields).flatMap((s): CtxEntry[] => [
				...(s.label ? [{ divider: true as const, label: s.label }] : []),
				...s.fields.map((f) => ({
					label: fieldLabel(f),
					icon: getFieldIcon(f.type),
					checked: chipId === f.id,
					keepOpen: true,
					action: () => setChip(f.id)
				}))
			])
		];
	}

	let arrangeOpen = $state(false);
	let notesView: { reload(): unknown } | null = $state(null);
	let todoView: { reload(): unknown } | null = $state(null);
	let todoTotal = $state(-1);

	// ── Folders: the project's subfolders, projects among them first ────────────
	let allFolders: Folder[] = $state([]);
	let projects: Map<string, { emoji: string }> = $state(new Map());

	let foldersIn = $state(false);
	let aboutIn = $state(false);
	let settled = $state(false);

	async function loadFolders() {
		const unit = view.unit;
		if (!unit || unit.startsWith('tag:')) {
			foldersIn = true;
			return;
		}
		try {
			const [all, saved] = await Promise.all([Folder.list(), listSavedViewJSON()]);
			allFolders = all;
			projects = new Map(
				saved
					.filter((v) => v.unit?.startsWith('folder:'))
					.map((v) => [v.unit as string, { emoji: v.emoji ?? '' }])
			);
		} catch (e) {
			console.error('load project folders failed', e);
		} finally {
			foldersIn = true;
		}
	}
	onMount(loadFolders);
	$effect(() => onSourceReconciled(loadFolders));

	const query = $derived(((view.state.search as string | undefined) ?? '').trim().toLowerCase());
	const folderBase = $derived(view.subfolder ?? view.unit);
	$effect.pre(() => {
		void view.state.search;
		void folderBase;
		todoTotal = -1;
	});
	const underBase = (f: Folder) => {
		if (!folderBase?.startsWith('folder:')) return false;
		const base = folderIdPath(folderBase);
		return (
			folderIdSource(f.id) === folderIdSource(folderBase) &&
			folderIdPath(f.id).startsWith(base ? `${base}/` : '')
		);
	};
	const subfolders = $derived.by(() => {
		const hide = foldersHiddenSetting();
		const pool = hide ? allFolders.filter((f) => projects.has(f.id)) : allFolders;
		if (query)
			return pool
				.filter((f) => underBase(f) && f.slug.toLowerCase().includes(query))
				.sort((a, b) => a.slug.localeCompare(b.slug));
		if (hide) return pool.filter(underBase).sort((a, b) => a.slug.localeCompare(b.slug));
		return pool.filter((f) => f.parentId === folderBase);
	});
	const subprojects = $derived(subfolders.filter((f) => projects.has(f.id)));
	const plainFolders = $derived(subfolders.filter((f) => !projects.has(f.id)));
	const relDir = (f: Folder) => {
		const base = folderBase ? folderIdPath(folderBase) : '';
		const p = folderIdPath(f.id);
		const rel = base ? p.slice(base.length + 1) : p;
		return rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
	};

	let about: { id: string; text: string } | null = $state(null);
	let aboutToken = 0;

	async function loadAbout() {
		const token = ++aboutToken;
		const base = folderBase;
		let next: typeof about = null;
		if (base?.startsWith('folder:')) {
			try {
				const path = folderIdPath(base);
				const [row] = await select<{ id: string; rel_path: string }>(
					`SELECT id, rel_path FROM documents
					 WHERE source_id = ?1 AND LOWER(rel_path) = LOWER(?2) AND deleted_at IS NULL`,
					[folderIdSource(base), path ? `${path}/index.md` : 'index.md']
				);
				if (row) {
					const source = await getSource(folderIdSource(base));
					const raw = await readTextFile(`${source.path}/${row.rel_path}`);
					const body = MarkdownHandle.deserialize(raw).body.replace(/^#{1,6}\s.*$/gm, '');
					const text = body
						.split(/\n\s*\n/)
						.map(stripMd)
						.find(Boolean);
					if (text) next = { id: row.id, text };
				}
			} catch (e) {
				console.error('load project description failed', e);
			}
		}
		if (token !== aboutToken) return;
		about = next;
		aboutIn = true;
	}
	$effect(() => {
		void folderBase;
		void loadAbout();
	});
	$effect(() => onSourceReconciled(() => void loadAbout()));

	const sections = $derived(dashboardSections(face));
	const visible = $derived(
		sections.filter((s) => {
			if (s.hidden) return false;
			if (s.id === 'projects') return subprojects.length > 0;
			if (s.id === 'folders')
				return !foldersHiddenSetting() && (plainFolders.length > 0 || (!!onNewFolder && !query));
			if (s.id === 'about') return !!about && !query;
			return true;
		})
	);
	const sideShown = $derived(
		visible.some((s) => s.id !== 'todo') ||
			(visible.length > 0 && (todoTotal !== 0 || todoFiltered))
	);
	$effect(() => {
		const todosIn = todoTotal >= 0 || !visible.some((s) => s.id === 'todo');
		if (foldersIn && aboutIn && todosIn) settled = true;
	});
	onMount(() => {
		const timer = setTimeout(() => (settled = true), 400);
		return () => clearTimeout(timer);
	});
	const moveable = $derived(
		!!view.subfolder ||
			visible.some((s) => s.id === 'projects' || (s.id === 'folders' && plainFolders.length > 0))
	);

	function move(id: string, dir: -1 | 1) {
		const order = [...sections];
		const i = order.findIndex((s) => s.id === id);
		const j = i + dir;
		if (i < 0 || j < 0 || j >= order.length) return;
		[order[i], order[j]] = [order[j], order[i]];
		face.config.sections = order;
	}

	function hide(id: string) {
		face.config.sections = sections.map((s) => (s.id === id ? { ...s, hidden: true } : s));
	}

	function sectionMenu(s: DashSection): CtxEntry[] {
		const own: CtxEntry[] = [];
		if (s.id === 'folders' && onNewFolder)
			own.push({ label: 'New folder', icon: FolderPlus, action: onNewFolder });
		if (s.id === 'todo')
			own.push(
				...(view.locked
					? []
					: [
							{
								label: 'Mark with',
								icon: leadId === TODO_STATUS ? CircleDashed : SquareCheck,
								children: leadEntries()
							},
							{ label: 'Show', icon: Tag, children: chipEntries() }
						]),
				...(onFilter ? [{ label: 'Filter', icon: Funnel, action: onFilter }] : []),
				{ label: 'Sort by', icon: ArrowDownUp, children: sortEntries() },
				...(view.locked
					? []
					: [
							{
								label: 'Arrange fields',
								icon: LayoutArrowDown,
								action: () => (arrangeOpen = true)
							}
						])
			);
		if (s.id === 'about')
			own.push(
				{
					label: view.locked ? 'Open' : 'Edit',
					icon: view.locked ? ChevronRight : Pencil,
					action: () => about && onOpenRow?.(about.id)
				},
				{
					label: 'Open in new tab',
					icon: SquareArrowOutUpRight,
					action: () => about && onOpenRow?.(about.id, true)
				},
				{
					label: 'Open to the side',
					icon: Columns2,
					action: () => about && onOpenRow?.(about.id, 'side')
				}
			);
		if (view.locked) return own;
		return [
			...own,
			...(own.length ? [{ divider: true } as CtxEntry] : []),
			{
				label: 'Move up',
				icon: ArrowUp,
				action: () => move(s.id, -1),
				disabled: sections[0]?.id === s.id
			},
			{
				label: 'Move down',
				icon: ArrowDown,
				action: () => move(s.id, 1),
				disabled: sections.at(-1)?.id === s.id
			},
			{ label: 'Hide section', icon: EyeOff, action: () => hide(s.id) }
		];
	}

	export function reload() {
		void notesView?.reload();
		void todoView?.reload();
	}
</script>

<div class="dash" class:feed={notes === 'feed'} class:alone={!sideShown}>
	<div class="notes">
		<header><span>{notes === 'feed' ? 'Feed' : 'Notes'}</span></header>
		{#if notes === 'feed'}
			<FeedFace
				bind:this={notesView}
				composer={false}
				{zoom}
				{moveable}
				{view}
				face={notesFace}
				{scope}
				{onOpenRow}
				{onActive}
				{editor}
				{settings}
			/>
		{:else if notes === 'masonry'}
			<MasonryFace
				bind:this={notesView}
				{moveable}
				{view}
				face={notesFace}
				{scope}
				{zoom}
				{onOpenRow}
			/>
		{:else}
			<ListFace
				bind:this={notesView}
				{moveable}
				{view}
				face={notesFace}
				{scope}
				{onOpenRow}
				autoFocus={false}
				reorderable={false}
			/>
		{/if}
	</div>
	<aside class="side" class:settled>
		{#each visible as sec (sec.id)}
			<section
				class={sec.id}
				class:empty={sec.id === 'todo' && todoTotal === 0 && !todoFiltered}
				class:ringed={sec.id === 'todo' && leadId === TODO_STATUS}
				use:ctxMenu={() => sectionMenu(sec)}
			>
				<header>
					<span>
						{DASH_SECTION_LABEL[sec.id]}
					</span>
					{#if sec.id === 'folders' && onNewFolder && !query}
						<button
							class="icon"
							type="button"
							title="New folder"
							aria-label="New folder"
							onclick={onNewFolder}
						>
							<Plus size={14} strokeWidth={2} />
						</button>
					{:else if sec.id === 'todo'}
						<button
							class="icon quiet"
							type="button"
							title="Upcoming options"
							aria-label="Upcoming options"
							onclick={(e) => contextMenu.showAt(e.currentTarget, () => sectionMenu(sec))}
						>
							<SlidersHorizontal size={13} strokeWidth={1.75} />
						</button>
						{#if allTodos}
							<button type="button" onclick={() => (view.state.active_face_id = allTodos.id)}>
								See all
								<ChevronRight size={12} strokeWidth={2} />
							</button>
						{/if}
					{:else if sec.id === 'about' && about && !view.locked}
						<button
							class="icon quiet"
							type="button"
							title="Edit index.md"
							aria-label="Edit index.md"
							onclick={(e) => about && onOpenRow?.(about.id, openHow(e))}
						>
							<Pencil size={13} strokeWidth={1.75} />
						</button>
					{/if}
				</header>
				{#if sec.id === 'projects' || sec.id === 'folders'}
					{@const shown = sec.id === 'projects' ? subprojects : plainFolders}
					{#if shown.length > 0}
						<FolderChips
							list
							folders={shown}
							{projects}
							rows={99}
							whereOf={(f) => (query ? relDir(f) : '')}
							onOpen={(f) =>
								projects.has(f.id) ? onOpenUnit?.(f.id, f.slug, true) : (view.state.folder = f.id)}
							onOpenNewTab={(f) => onOpenUnit?.(f.id, f.slug, true)}
							onMakeProject={onMakeProject && ((f) => onMakeProject(f.id, f.slug))}
							onChanged={loadFolders}
							owner={view.id}
							within={view.subfolder ?? view.unit}
						/>
					{/if}
				{:else if sec.id === 'todo'}
					<ListFace
						bind:this={todoView}
						{view}
						face={todoFace}
						{onOpenRow}
						{scope}
						autoFocus={false}
						reorderable={false}
						{moveable}
						limit={LIMIT}
						onNew={onNew &&
							(() =>
								onNew(
									view.fields.find((f) => f.id === doneId),
									false
								))}
						onTotal={(n) => (todoTotal = n)}
					/>
				{:else if about}
					<p>{about.text}</p>
				{/if}
			</section>
		{/each}
	</aside>
</div>

<ArrangeFields bind:open={arrangeOpen} {view} face={todoFace} />

<style>
	.dash {
		display: grid;
		grid-template-columns: minmax(0, 1fr) var(--side-width);
		gap: var(--side-gap);
		align-items: start;
		font-family: var(--font-ui);
	}

	.dash.feed {
		grid-template-columns: minmax(0, var(--feed-width)) var(--side-width);
		justify-content: space-between;
	}

	.dash.alone {
		grid-template-columns: minmax(0, 1fr);
	}

	.dash.feed.alone {
		grid-template-columns: minmax(0, var(--row-width));
		justify-content: center;
	}

	.dash.alone .side {
		display: none;
	}

	.notes :global(.feed-face) {
		padding-top: 0;
	}

	.notes :global(:is(.list-face, .masonry-face)) {
		margin-inline: 0;
	}

	.notes :global(.list-face .row) {
		margin: 0;
	}

	.notes :global(.values) {
		max-width: 70%;
	}

	.notes header {
		margin-bottom: 6px;
		padding-left: 0;
	}

	.side {
		position: sticky;
		top: 145px;
		margin-bottom: -72px;
		display: flex;
		flex-direction: column;
		gap: 24px;
		box-sizing: border-box;
		max-height: calc(100vh - 210px);
		overflow-y: auto;
		scrollbar-width: none;
		transition: opacity 120ms ease;
	}

	.side:not(.settled) {
		opacity: 0;
		pointer-events: none;
	}

	:global(.view-body:has(.one-cover)) .side {
		top: calc(254px - var(--cover-gap));
		max-height: calc(100vh - 319px);
	}

	section.empty {
		display: none;
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		height: 24px;
		margin-bottom: 2px;
		padding: 0 4px 0 10px;
		font-size: 12px;
		color: var(--color-ui-muted);
		zoom: var(--view-zoom, 1);
	}

	header button {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		height: 22px;
		padding: 0 6px;
		border: none;
		border-radius: 5px;
		background: transparent;
		font: inherit;
		color: inherit;
		cursor: pointer;
	}

	header button:hover {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	header .icon {
		justify-content: center;
		width: 22px;
		padding: 0;
	}

	header .quiet {
		margin-left: auto;
		opacity: 0;
		transition: opacity 80ms ease;
	}

	section:is(:hover, :focus-within) .quiet {
		opacity: 1;
	}

	.todo :global(.list-face) {
		margin: 0;
	}

	.todo :global(.row) {
		gap: calc(10px * var(--view-zoom, 1));
		height: calc(32px * var(--view-zoom, 1));
		margin: 0;
		padding: 0 calc(10px * var(--view-zoom, 1));
		border-radius: 6px;
	}

	.todo :global(:is(.row::before, .row-btn, .value.empty, .prefix.label)) {
		display: none;
	}

	.todo :global(:is(.name, .new-ghost, .new-input)) {
		font-size: 13px;
	}

	.todo :global(:is(.check, .new-mark, .check .box, .dashed)) {
		width: 16px;
	}

	.todo :global(:is(.check .box, .dashed)) {
		height: 16px;
		border-radius: 4px;
	}

	.todo.ringed :global(.new-mark .dashed) {
		border-radius: 50%;
	}

	.todo :global(.values) {
		gap: 8px;
	}

	.side .todo :global(.values .value .pill) {
		height: 16px;
		padding: 0 6px;
		font-size: 10px;
		line-height: 16px;
	}

	.todo :global(.spacer) {
		min-width: 0;
	}

	.todo :global(.value.date) {
		min-width: 0;
		padding: 0;
		background: transparent;
		font-size: 12px;
	}

	p {
		display: -webkit-box;
		margin: 2px 0 0;
		padding: 0 10px;
		overflow: hidden;
		font-size: 13px;
		line-height: 1.55;
		color: var(--color-text-secondary);
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 8;
		line-clamp: 8;
		zoom: var(--view-zoom, 1);
	}

	:global(:where([data-narrow~='860'])) .dash,
	:global(:where([data-narrow~='860'])) .dash.feed {
		grid-template-columns: minmax(0, var(--row-width));
		justify-content: center;
		gap: 20px;
	}

	:global(:where([data-narrow~='860'])) .side {
		position: static;
		margin-bottom: 0;
		order: -1;
		gap: 16px;
		max-height: none;
		padding-top: 0;
	}

	:global(:where([data-narrow~='860'])) .side .todo :global(.row:not(.new):nth-child(n + 4)) {
		display: none;
	}

	:global(:where([data-narrow~='860'])) .side .about {
		display: none;
	}
</style>
