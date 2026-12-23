import type { RowOpen } from '#lib/views/FaceRows.svelte.js';
import { palette } from '#lib/overlays.svelte.js';
import View, { ViewFace, type ViewFieldType } from '#lib/models/View.svelte.js';
import EditorState, { TabState } from '#lib/models/EditorState.svelte.js';
import { exists } from '@tauri-apps/plugin-fs';
import { listSources, sourceName } from '#lib/models/Source.js';
import { folderIdPath, folderIdSource, isSourceRoot } from '#lib/models/Folder.js';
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
	MonitorX,
	Pencil,
	Settings,
	Trash2,
	Users
} from '@lucide/svelte';
import type { SearchResult } from '#lib/services/search.js';

// The project face's sections: which are shown and in what order. Kept on the
// face so a project remembers how it was left
export type DashSectionId = 'folders' | 'todo' | 'about';
export interface DashSection {
	id: DashSectionId;
	hidden?: boolean;
}

export const DASH_SECTION_LABEL: Record<DashSectionId, string> = {
	folders: 'Folders',
	todo: 'Upcoming',
	about: 'About'
};

export type DashNotes = 'feed' | 'masonry' | 'list';

export function dashboardNotes(face: ViewFace): DashNotes {
	const v = face.config.notes;
	return v === 'masonry' || v === 'list' ? v : 'feed';
}

const DEFAULT: DashSection[] = [{ id: 'about' }, { id: 'folders' }, { id: 'todo' }];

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
		if (!seen.has(d.id)) out.splice(Math.min(i, out.length), 0, d);
	});
	return out;
}

const TODO = 'tag:todo';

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
			keep([`${TODO}/done`, title, tags, `${TODO}/due`]),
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
				keep([title, tags, `${TODO}/due`, updated]),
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

// The preamble is a tab: "new project" opens a fresh one, "turn into project" navigates the
// unit's own tab there, so setting a place up happens where that place was and cancelling
// is a step back
export function openProjectSetup(editor: EditorState, unit?: SetupUnit, inTab?: TabState) {
	if (!unit) return palette.showProjects();
	const state = { unit: unit.id, unit_name: unit.name };
	if (inTab) {
		editor.showSetupInTab(inTab, state);
		return;
	}
	const tab = TabState.forNew();
	tab.state = state;
	editor.openTab(tab);
	editor.focusTab({ kind: 'tab', id: tab.id });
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
