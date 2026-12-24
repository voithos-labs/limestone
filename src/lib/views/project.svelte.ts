import type { RowOpen } from '#lib/views/FaceRows.svelte.js';
import { SvelteMap } from 'svelte/reactivity';
import { mark, palette } from '#lib/overlays.svelte.js';
import View, { ViewFace, type ViewFieldType } from '#lib/models/View.svelte.js';
import EditorState, { TabState } from '#lib/models/EditorState.svelte.js';
import { exists } from '@tauri-apps/plugin-fs';
import { listSources, sourceName } from '#lib/models/Source.js';
import Folder, { folderIdPath, folderIdSource, isSourceRoot } from '#lib/models/Folder.js';
import type { MenuEntry } from '#lib/overlays.svelte.js';
import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
import {
	Bookmark,
	CircleMinus,
	Copy,
	ExternalLink,
	Eye,
	EyeOff,
	ImageUp,
	LayoutGrid,
	LayoutPanelTop,
	List,
	MonitorX,
	NotebookText,
	Pencil,
	Settings,
	SquareCheck,
	Trash2,
	Users,
	Sun
} from '@lucide/svelte';
import type { SearchResult } from '#lib/services/search.js';
import { appSettings } from '#lib/models/Settings.svelte.js';

// The project face's sections: which are shown and in what order. Kept on the
// face so a project remembers how it was left
export type DashSectionId = 'projects' | 'folders' | 'todo' | 'about';
export interface DashSection {
	id: DashSectionId;
	hidden?: boolean;
}

export const DASH_SECTION_LABEL: Record<DashSectionId, string> = {
	projects: 'Projects',
	folders: 'Folders',
	todo: 'Upcoming',
	about: 'About'
};

export type DashNotes = 'feed' | 'masonry' | 'list';

export function dashboardNotes(face: ViewFace): DashNotes {
	const v = face.config.notes;
	return v === 'masonry' || v === 'list' ? v : 'feed';
}

const DEFAULT: DashSection[] = [
	{ id: 'about' },
	{ id: 'projects' },
	{ id: 'folders' },
	{ id: 'todo' }
];

export function dashboardSections(face: ViewFace): DashSection[] {
	const saved = face.config.sections as DashSection[] | undefined;
	if (!Array.isArray(saved)) return DEFAULT;
	// every known section exactly once, unknown ids dropped, new ones appended
	const seen = new Set<string>();
	const out: DashSection[] = [];
	for (const s of saved) {
		if (!DEFAULT.some((d) => d.id === s.id) || seen.has(s.id)) continue;
		seen.add(s.id);
		out.push(s);
	}
	// a section added since the face was saved slots in at its default position
	DEFAULT.forEach((d, i) => {
		if (seen.has(d.id)) return;
		const next = DEFAULT.slice(i + 1).find((n) => out.some((s) => s.id === n.id));
		out.splice(next ? out.findIndex((s) => s.id === next.id) : out.length, 0, d);
	});
	return out;
}

const TODO = 'tag:todo';

export const PROJECT_TEMPLATES = [
	{ id: 'project', label: 'Project', hint: 'Notes, todos and folders', icon: LayoutPanelTop },
	{ id: 'todo', label: 'Todo list', hint: 'Tasks with due dates', icon: SquareCheck },
	{ id: 'journal', label: 'Journal', hint: 'A day at a time', icon: NotebookText },
	{ id: 'notes', label: 'Notes', hint: 'Everything as a list', icon: List },
	{ id: 'grid', label: 'Grid', hint: 'Everything as cards', icon: LayoutGrid }
];

export const settingUp = new SvelteMap<string, string>();

export function applyProjectTemplate(view: View, id: string) {
	const of = (t: ViewFieldType) => view.fields.find((f) => f.type === t)?.id ?? '';
	const title = of('title');
	const tags = of('tags');
	const updated = of('updated_at');
	const keep = (ids: string[]) => ids.filter(Boolean);
	const onlyTodo = {
		op: 'and' as const,
		children: [{ field_id: tags, op: 'has_any', value: [TODO] }]
	};
	const todoList = () =>
		ViewFace.create(
			'list',
			keep([`${TODO}/done`, title, `${TODO}/subtasks`, tags, `${TODO}/due`]),
			onlyTodo,
			[{ field_id: `${TODO}/due`, direction: 'asc', nulls: 'last' }],
			{ right: [`${TODO}/due`], hide_tag: TODO, group_by: `${TODO}/done` }
		);
	switch (id) {
		case 'project': {
			const dash = ViewFace.create('dashboard');
			const tasks = todoList();
			tasks.name = 'Todo List';
			const board = ViewFace.create(
				'kanban',
				keep([title, `${TODO}/subtasks`, tags, `${TODO}/due`, updated]),
				onlyTodo,
				[],
				{ group_by: `${TODO}/status`, right: [`${TODO}/due`, updated], hide_tag: TODO }
			);
			board.name = 'Todo Board';
			const docs = ViewFace.create(
				'list',
				keep([title, tags, updated]),
				{ op: 'and', children: [{ field_id: tags, op: 'has_none', value: [TODO] }] },
				[],
				{ layout: 'grid' }
			);
			docs.name = 'Documents';
			view.faces = [dash, tasks, board, docs];
			break;
		}
		case 'overview':
			view.faces = [ViewFace.create('projects', keep([title, of('folder'), tags, updated]))];
			break;
		case 'todo':
			view.faces = [todoList()];
			break;
		case 'journal':
			view.faces = [ViewFace.create('journal', keep([title, tags, updated]))];
			break;
		case 'grid':
			view.faces = [
				ViewFace.create('list', keep([title, tags, updated]), undefined, [], { layout: 'grid' })
			];
			break;
		default:
			view.faces = [ViewFace.create('list', keep([title, tags, updated]))];
	}
	view.state.active_face_id = view.faces[0].id;
}

const RECENT_PROJECTS = 5;

export function groupProjects(projects: View[], shown?: string | null) {
	const byName = (a: View, b: View) => a.slug.localeCompare(b.slug);
	const used = (v: View) => (v.id === shown ? Infinity : v.accessedAt.getTime());
	const rest = projects
		.filter((v) => !v.pinned)
		.sort((a, b) => (used(a) === used(b) ? byName(a, b) : used(b) - used(a)));
	return {
		pinned: projects.filter((v) => v.pinned).sort((a, b) => a.pinned - b.pinned || byName(a, b)),
		recent: rest.slice(0, RECENT_PROJECTS).sort(byName),
		earlier: rest.slice(RECENT_PROJECTS)
	};
}

export function nextPin(projects: View[]): number {
	return Math.max(0, ...projects.map((v) => v.pinned)) + 1;
}

export type SetupUnit = { id: string; name: string };

let starting = false;

export function projectStarting(): boolean {
	return starting;
}

export async function openProjectSetup(editor: EditorState, unit?: SetupUnit, inTab?: TabState) {
	if (!unit) return palette.showProjects();
	if (starting) return;
	starting = true;
	try {
		const view = await View.forUnit(unit.id, unit.name);
		if (view.temporary) {
			applyProjectTemplate(view, 'overview');
			await view.save();
			// settingUp.set(view.id, PROJECT_TEMPLATES[0].id);
		}
		const shown = inTab?.content.type === 'view' ? inTab.content.view.unit : null;
		if (!inTab) editor.openView(view);
		else if (shown !== unit.id) editor.showViewInTab(inTab, view);
		else if (inTab.place === null) editor.replaceViewInTab(inTab, view);
		else editor.replaceTab(inTab.id, TabState.forView(view));
	} catch (e) {
		Folder.reportOpError(
			e,
			`${mark('project', unit.name)} couldn't be created.`,
			() => void openProjectSetup(editor, unit, inTab)
		);
	} finally {
		starting = false;
	}
}

export type FolderPresence =
	| { state: 'ok' }
	| { state: 'removed' }
	| { state: 'source_missing'; source: string }
	| { state: 'gone'; source: string; path: string };

export async function folderPresence(unitId: string): Promise<FolderPresence> {
	const source = (await listSources()).find((s) => s.id === folderIdSource(unitId));
	if (!source) return { state: 'removed' };
	const name = sourceName(source);
	if (!(await exists(source.path).catch(() => false)))
		return { state: 'source_missing', source: name };
	const path = folderIdPath(unitId);
	if (!path || (await exists(`${source.path}/${path}`).catch(() => true))) return { state: 'ok' };
	return { state: 'gone', source: name, path };
}

// The doc face draws one document, but the control that chooses it lives in the view
export class DocPicker {
	open = $state(false);
	anchor: HTMLElement | null = $state(null);
	results: SearchResult[] = $state([]);
	activeId: string | null = $state(null);
	create: ((title?: string) => void) | null = $state(null);
	onPick: ((id: string) => void) | null = $state(null);
	onOpen: ((id: string, how: RowOpen) => void) | null = null;

	pick(id: string, how: RowOpen = false): void {
		this.open = false;
		if (how) return this.onOpen?.(id, how);
		this.activeId = id;
		this.onPick?.(id);
	}
}

export function sourceRemovalItems(sourceId: string): MenuEntry[] {
	if (cloudStatus.guest(sourceId)) return [];
	const synced = cloudStatus.synced.has(sourceId);
	return [
		{
			value: 'remove-source',
			label: synced ? 'Remove from this device' : 'Remove from Limestone',
			icon: synced ? MonitorX : CircleMinus
		},
		{ value: 'delete-source', label: 'Delete', icon: Trash2, danger: true }
	];
}

export function projectMenuItems(view: View, confirmingDelete: boolean): MenuEntry[] {
	const unitKind = view.unit?.startsWith('folder:')
		? 'folder'
		: view.unit?.startsWith('tag:')
			? 'tag'
			: null;
	const unitIsRoot = unitKind === 'folder' && isSourceRoot(view.unit!);
	if (unitKind === 'folder' && !view.temporary && cloudStatus.guest(folderIdSource(view.unit!))) {
		return [
			{ value: 'share', label: 'Share…', icon: Users },
			{ value: 'reveal', label: 'Reveal in file manager', icon: ExternalLink }
		];
	}
	const items: MenuEntry[] = [];
	const cover: MenuEntry[] = !view.cover
		? [{ value: 'add-cover', label: 'Add cover', icon: ImageUp }]
		: view.coverHidden
			? [{ value: 'show-cover', label: 'Show cover', icon: Eye }]
			: [{ value: 'hide-cover', label: 'Hide cover', icon: EyeOff }];
	if (unitKind) {
		// making things is the fab's job; in a project this menu holds the place underneath
		// and the project on top of it, so the place gets named
		items.push({
			kind: 'divider',
			section: unitIsRoot ? 'Source' : unitKind === 'folder' ? 'Folder' : 'Tag'
		});
		if (unitIsRoot) {
			items.push({ value: 'configure', label: 'Configure source', icon: Settings });
		} else {
			items.push({ value: 'rename', label: 'Rename', icon: Pencil });
		}
		if (unitKind === 'folder') {
			items.push({ value: 'reveal', label: 'Reveal in file manager', icon: ExternalLink });
			if (!view.temporary) items.unshift({ value: 'share', label: 'Share…', icon: Users });
			if (!unitIsRoot && appSettings?.get('today.folder') !== view.unit)
				items.push({ value: 'today', label: 'Use for Today', icon: Sun });
		}
		items.push({ kind: 'divider' });
		items.push(...cover);
		items.push(
			view.temporary
				? { value: 'project', label: 'Turn into project', icon: Bookmark }
				: { value: 'unproject', label: 'Remove project', icon: Bookmark }
		);
		if (unitIsRoot && cloudStatus.guest(folderIdSource(view.unit!))) return items;
		items.push({ kind: 'divider' });
		if (unitIsRoot) items.push(...sourceRemovalItems(folderIdSource(view.unit!)));
		else {
			items.push(
				confirmingDelete
					? { value: 'confirm-delete', label: 'Confirm delete', icon: Trash2, danger: true }
					: {
							value: 'delete',
							label: `Delete ${unitKind === 'folder' ? 'folder' : 'tag'}`,
							icon: Trash2,
							keepOpen: true
						}
			);
		}
		return items;
	}
	items.push(...cover);
	items.push({ value: 'duplicate', label: 'Duplicate view', icon: Copy });
	items.push(
		confirmingDelete
			? { value: 'confirm-delete', label: 'Confirm delete', icon: Trash2, danger: true }
			: { value: 'delete', label: 'Delete view', icon: Trash2, keepOpen: true }
	);
	return items;
}
