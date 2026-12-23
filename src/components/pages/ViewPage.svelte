<script lang="ts" module>
	const tints = new Map<string, { ink: string; toolInk: string; dim: number }>();
</script>

<script lang="ts">
	import type { ViewField } from '#lib/models/View.svelte.js';
	import SyncMark from '../ui/SyncMark.svelte';
	import { reportError, toasts } from '#lib/overlays.svelte.js';
	import SourceRemoval from '../dialogs/SourceRemoval.svelte';
	import ShareDialog from '../dialogs/ShareDialog.svelte';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import Folder, {
		folderId,
		folderIdSource,
		folderIdPath,
		isSourceRoot
	} from '#lib/models/Folder.js';
	import Tag, { tagId } from '#lib/models/Tag.js';
	import { DELETED, isAssignedUnit, isBuiltinUnit } from '#lib/models/View.svelte.js';
	import NewFolderDialog from '../dialogs/NewFolderDialog.svelte';
	import { openProjectSetup } from '#lib/views/project.svelte.js';
	import { revealItemInDir } from '@tauri-apps/plugin-opener';
	import { mark } from '#lib/overlays.svelte.js';
	import { addSourceRequest } from '#lib/overlays.svelte.js';
	import { folderNameProblem } from '#lib/util/paths.js';
	import { onMount, onDestroy, tick, untrack } from 'svelte';
	import ProjectsFace from '../views/faces/ProjectsFace.svelte';
	import { backPlace, forwardPlace } from '../editor/tabPlaces.js';
	import { isoDay, parseDay, startOfDay } from '#lib/views/journalDays.svelte.js';
	import { v4 as uuidv4 } from 'uuid';
	import View from '#lib/models/View.svelte.js';
	import type { ViewFace, FilterLeaf, FilterNode } from '#lib/models/View.svelte.js';
	import { listSavedViewJSON, unitDisplayName } from '#lib/models/View.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import { foldersHidden, type SettingsState } from '#lib/models/Settings.svelte.js';
	import { listSources, onSourceReconciled, type Source } from '#lib/models/Source.js';
	import { folderPresence, type FolderPresence } from '#lib/views/project.svelte.js';
	import GonePage from './GonePage.svelte';
	import type { GoneAction } from './GoneActions.svelte';
	import catBox from '#assets/art/cat-box.txt?raw';
	import SourceDialog from '../dialogs/SourceDialog.svelte';
	import Doc from '#lib/models/Doc.js';
	import ViewHeader from '../views/ViewHeader.svelte';
	import JournalFace from '../views/faces/JournalFace.svelte';
	import ListFace from '../views/faces/ListFace.svelte';
	import MasonryFace from '../views/faces/MasonryFace.svelte';
	import KanbanFace from '../views/faces/KanbanFace.svelte';
	import { history, undoKey } from '#lib/views/FaceRows.svelte.js';
	import DashboardFace from '../views/faces/DashboardFace.svelte';
	import DocFace from '../views/faces/DocFace.svelte';
	import { DocPicker } from '#lib/views/project.svelte.js';
	import { convertFileSrc } from '@tauri-apps/api/core';
	import { buildCover, parseCover } from '#lib/models/View.svelte.js';
	import { getSource } from '#lib/models/Source.js';
	import Cover from '../ui/Cover.svelte';
	import CoverTools from '../ui/CoverTools.svelte';
	import Menu from '../ui/Menu.svelte';
	import CoverSourceDialog from '../dialogs/CoverSourceDialog.svelte';
	import ScrollThumb from '../ui/ScrollThumb.svelte';
	import { projectMenuItems } from '#lib/views/project.svelte.js';
	import DocumentEditor from '../editor/DocumentEditor.svelte';
	import FeedFace from '../views/faces/FeedFace.svelte';
	import { Crop, FilePlus, FolderPlus, ImageUp, Settings, SquareCheck, X } from '@lucide/svelte';
	import { globalCoverUrl } from '#lib/services/assets.js';
	import { readInk } from '#lib/util/coverInk.js';
	import { fabContextMenu } from '../views/NewFab.svelte';
	import { createInView } from '#lib/views/FaceRows.svelte.js';

	let {
		view,
		tab,
		editor,
		settings
	}: { view: View; tab?: TabState; editor: EditorState; settings: SettingsState } = $props();

	const activeFace: ViewFace = $derived(
		view.faces.find((f) => f.id === view.state.active_face_id) ?? view.faces[0]
	);

	type Step = {
		face: string;
		day: string | null;
		folder?: string | null;
		doc?: string | null;
		title?: string;
	};

	let openDocId: string | null = $state(
		untrack(() => (tab?.state.open_doc as string | undefined) ?? null)
	);
	$effect(() => {
		if (tab) tab.state.open_doc = openDocId;
	});

	let docTab: TabState | null = $state(null);
	const docTitles = new Map<string, string>();
	$effect(() => {
		const id = openDocId;
		if (!id) {
			docTab = null;
			return;
		}
		if (untrack(() => docTab)?.id === id) return;
		let cancelled = false;
		Doc.load(id)
			.then((h) => {
				if (cancelled) return;
				const docs = tab ? (tab.state.docs ??= {}) : {};
				docTab = new TabState(TabState.docContent(h), (docs[id] ??= {}));
			})
			.catch(() => {
				if (!cancelled) openDocId = null;
			});
		return () => {
			cancelled = true;
		};
	});
	const docTitle = $derived.by(() => {
		const t = docTab as TabState | null;
		return t ? TabState.titleOf(t.content) : '';
	});
	$effect(() => {
		if (openDocId && docTitle) docTitles.set(openDocId, docTitle);
	});
	let shownDoc: string | null | undefined = undefined;
	$effect(() => {
		const id = openDocId;
		untrack(() => {
			if (shownDoc !== undefined && shownDoc !== id) bodyEl?.scrollTo({ top: 0 });
			shownDoc = id;
		});
	});

	function closeDeletedDoc() {
		const id = openDocId;
		stepping = true;
		openDocId = null;
		steps = {
			back: steps.back.filter((st) => st.doc !== id),
			forward: steps.forward.filter((st) => st.doc !== id)
		};
	}

	function titled(step: Step): Step {
		return step.doc ? { ...step, title: docTitles.get(step.doc) ?? step.title } : step;
	}
	const MAX_STEPS = 50;

	function todayIso(): string {
		return isoDay(startOfDay(new Date()));
	}

	const place = $derived.by((): Step => {
		const day =
			activeFace?.type === 'journal' ? (activeFace.config.selected_day as string | undefined) : '';
		return {
			face: activeFace?.id ?? '',
			day: day && day !== todayIso() ? day : null,
			folder: view.subfolder,
			doc: openDocId
		};
	});

	function sameStep(a: Step, b: Step): boolean {
		return (
			a.face === b.face &&
			a.day === b.day &&
			(a.folder ?? null) === (b.folder ?? null) &&
			(a.doc ?? null) === (b.doc ?? null)
		);
	}

	const savedSteps = untrack(() => tab?.state.steps) as
		{ back?: Step[]; forward?: Step[] } | undefined;
	let steps: { back: Step[]; forward: Step[] } = $state({
		back: Array.isArray(savedSteps?.back) ? [...savedSteps.back] : [],
		forward: Array.isArray(savedSteps?.forward) ? [...savedSteps.forward] : []
	});
	$effect(() => {
		if (tab) tab.state.steps = $state.snapshot(steps);
	});

	let lastPlace: Step | null = null;
	let stepping = false;
	$effect(() => {
		const now = place;
		untrack(() => {
			if (lastPlace && !sameStep(lastPlace, now) && !stepping) {
				steps.back = [...steps.back, titled(lastPlace)].slice(-MAX_STEPS);
				steps.forward = [];
			}
			stepping = false;
			lastPlace = now;
		});
	});

	function takeStep(dir: 'back' | 'forward') {
		const other = dir === 'back' ? 'forward' : 'back';
		const stack = [...steps[dir]];
		let step = stack.pop();
		while (step && !view.faces.some((f) => f.id === step!.face)) step = stack.pop();
		steps[dir] = stack;
		const face = step && view.faces.find((f) => f.id === step.face);
		if (!step || !face) return;
		steps[other] = [...steps[other], titled(place)].slice(-MAX_STEPS);
		stepping = !sameStep(step, place);
		view.state.active_face_id = face.id;
		if (face.type === 'journal') face.config.selected_day = step.day ?? todayIso();
		view.state.folder = step.folder ?? undefined;
		openDocId = step.doc ?? null;
	}

	function adoptForwardDoc(): boolean {
		const next = tab?.next?.content;
		if (!tab || next?.type !== 'markdown') return false;
		tab.forward.pop();
		openDocId = next.handle.id;
		return true;
	}

	$effect(() => {
		if (!tab) return;
		const t = tab;
		const walk = (dir: 'back' | 'forward') => {
			if (steps[dir].length === 0) return dir === 'forward' && adoptForwardDoc();
			takeStep(dir);
			return true;
		};
		t.pageNav = { back: () => walk('back'), forward: () => walk('forward') };
		return () => {
			t.pageNav = undefined;
		};
	});

	function stepLabel(step: Step): string {
		const face = view.faces.find((f) => f.id === step.face);
		if (!face) return 'the previous face';
		if (step.doc && step.doc !== place.doc) return step.title || 'the note';
		if ((!step.doc && place.doc) || (step.folder ?? null) !== (place.folder ?? null))
			return step.folder ? folderIdPath(step.folder).split('/').pop()! : view.slug;
		if (face.type !== 'journal' || step.face !== place.face) return face.label;
		const day = step.day ? parseDay(step.day) : null;
		return day
			? day.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
			: 'Today';
	}

	const nav = $derived.by(() => {
		const side = (dir: 'back' | 'forward') => {
			const step = steps[dir].at(-1);
			if (step) return { label: stepLabel(step), go: () => takeStep(dir) };
			if (!tab) return undefined;
			const next = tab.next?.content;
			if (dir === 'forward' && next?.type === 'markdown')
				return { label: next.handle.title, go: () => void adoptForwardDoc() };
			const there = dir === 'back' ? backPlace(editor, tab) : forwardPlace(editor, tab);
			return there ? { label: there.label, go: there.go } : undefined;
		};
		return { back: side('back'), forward: side('forward') };
	});

	const quickField = $derived(view.quickFilterField(activeFace));
	const columned = $derived(
		!!activeFace && !['journal', 'doc', 'feed', 'kanban'].includes(activeFace.type)
	);
	const quickScope = $derived.by((): FilterNode | null => {
		const v = view.state.quick_value as string | undefined;
		const f = quickField;
		if (!f || !v) return null;
		if (f.type === 'tags') return { field_id: f.id, op: 'has_any', value: [v] };
		if (f.type === 'boolean') return { field_id: f.id, op: 'eq', value: v === '1' };
		return { field_id: f.id, op: 'eq', value: v };
	});

	const bodyFlow = true;
	let bodyEl: HTMLDivElement | null = $state(null);
	let findBarAnchor: HTMLDivElement | null = $state(null);
	let dockTarget: HTMLDivElement | null = $state(null);
	let dayBox: HTMLElement | null = $state(null);

	// the doc face draws the document, the header's search bar picks which one
	// fyi fab=floating action button
	const docPicker = new DocPicker();
	docPicker.activeId = (tab?.state.picked_doc as string | undefined) ?? null;
	$effect(() => {
		const id = docPicker.activeId;
		if (tab && id) tab.state.picked_doc = id;
	});

	// a doc face makes its own entry
	// a journal adds through the day itself (its entry, or the body's inline add row), so the
	// fab would only ask a question it can't answer: new note in which day?
	const showNewFab = $derived(
		!openDocId &&
			activeFace?.type !== 'doc' &&
			activeFace?.type !== 'journal' &&
			view.unit !== DELETED
	);

	// a mode bar docked here (the history scrubber) owns the bottom of the page; the fab steps
	// aside for it rather than sitting on top
	let docked = $state(false);
	$effect(() => {
		const el = dockTarget;
		if (!el) return;
		const update = () => (docked = el.childElementCount > 0);
		update();
		const ro = new MutationObserver(update);
		ro.observe(el, { childList: true });
		return () => ro.disconnect();
	});

	let faceInit = false;
	$effect(() => {
		const id = activeFace?.id;
		if (!id || !bodyEl) return;
		if (!faceInit) {
			faceInit = true;
			return;
		}
		endScrollRestore();
		bodyEl.scrollTop = 0;
		if (tab) tab.state.scrollTop = 0;
	});

	let scrollSaveTimer: ReturnType<typeof setTimeout> | null = null;
	let scrollState: Record<string, any> | null = null;
	let scrollSeen = 0;

	function saveScroll() {
		scrollSaveTimer = null;
		if (scrollState) scrollState.scrollTop = scrollSeen;
	}

	function bodyScroll() {
		scrolled = (bodyEl?.scrollTop ?? 0) > 52;
		lifted = (bodyEl?.scrollTop ?? 0) > 4;
		if (restoreTarget !== null || !tab || !bodyEl) return;
		scrollSeen = bodyEl.scrollTop;
		if (scrollSaveTimer) return;
		scrollState = tab.state;
		scrollSaveTimer = setTimeout(saveScroll, 250);
	}

	let didRestoreScroll = false;
	let restoreTarget: number | null = null;
	let restoringScroll = $state(false);
	let restoreRO: ResizeObserver | null = null;
	let restoreTimer: ReturnType<typeof setTimeout> | null = null;

	function endScrollRestore() {
		restoreTarget = null;
		restoringScroll = false;
		restoreRO?.disconnect();
		restoreRO = null;
		if (restoreTimer) clearTimeout(restoreTimer);
		restoreTimer = null;
		bodyEl?.removeEventListener('wheel', endScrollRestore);
		bodyEl?.removeEventListener('pointerdown', endScrollRestore);
	}

	$effect(() => {
		if (!bodyEl || didRestoreScroll) return;
		didRestoreScroll = true;
		const el = bodyEl;
		const st = tab?.state.scrollTop;
		if (typeof st !== 'number' || st <= 0) return;
		restoreTarget = st;
		restoringScroll = true;
		const attempt = () => {
			if (restoreTarget === null) return;
			el.scrollTop = restoreTarget;
			if (Math.abs(el.scrollTop - restoreTarget) < 1) endScrollRestore();
		};
		requestAnimationFrame(attempt);
		restoreRO = new ResizeObserver(attempt);
		for (const child of el.children) restoreRO.observe(child);
		el.addEventListener('wheel', endScrollRestore, { passive: true });
		el.addEventListener('pointerdown', endScrollRestore);
		restoreTimer = setTimeout(endScrollRestore, 600);
	});

	// a journal's card body makes the note itself, so it lands on the day being read
	let createSignal = $state(0);

	let adjusting = $state(false);
	const coverGeo = $derived(parseCover(view.cover));

	let coverUrl = $state('');
	$effect(() => {
		const cover = view.cover;
		if (!cover) {
			coverUrl = '';
			return;
		}
		const { ref } = parseCover(cover);
		let cancelled = false;
		void coverUrlFor(ref)
			.catch(() => '')
			.then((url) => {
				if (!cancelled) coverUrl = url;
			});
		return () => {
			cancelled = true;
		};
	});

	let lastSig = '';
	let saveTimer: ReturnType<typeof setTimeout> | null = null;

	$effect(() => {
		const sig = JSON.stringify(view.toJSON(), (k, v) =>
			k === 'active_cell' ||
			k === 'search' ||
			k === 'folder' ||
			k === 'temporary' ||
			k === 'accessed_at'
				? undefined
				: v
		);
		if (lastSig === '') {
			lastSig = sig;
			return;
		}
		if (sig === lastSig || (view.temporary && !(view.unit && isBuiltinUnit(view.unit)))) return;
		lastSig = sig;
		if (saveTimer) clearTimeout(saveTimer);
		saveTimer = setTimeout(() => {
			saveTimer = null;
			view.save().catch((e) => reportError(e, "This view's changes couldn't be saved."));
		}, 250);
	});

	onDestroy(() => {
		if (scrollSaveTimer) {
			clearTimeout(scrollSaveTimer);
			saveScroll();
		}
		endScrollRestore();
		if (saveTimer && !view.temporary)
			view.save().catch((e) => reportError(e, "This view's changes couldn't be saved."));
	});

	let sourceRemoved = $state(false);
	let presence = $state<FolderPresence>({ state: 'ok' });
	let confirmRemove = $state(false);

	async function checkPresence() {
		const unit = view.unit;
		if (!unit?.startsWith('folder:')) {
			presence = { state: 'ok' };
			return;
		}
		const next = await folderPresence(unit);
		if (next.state === 'gone') {
			const saved = (await listSavedViewJSON()).find((v) => v.id === view.id);
			if (saved?.unit && saved.unit !== unit && view.unit === unit) {
				view.retarget(unit, saved.unit, true);
				view.slug = await unitDisplayName(saved.unit);
				return;
			}
		}
		if (view.unit === unit) presence = next;
	}

	$effect(() => {
		void view.unit;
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

	let restoringProject = $state(false);

	async function restoreProject() {
		const unit = view.unit;
		if (!unit || restoringProject) return;
		restoringProject = true;
		try {
			await Folder.create(folderIdPath(unit), folderIdSource(unit));
			await checkPresence();
		} catch (e) {
			Folder.reportOpError(e, `${subject} couldn't be restored.`, restoreProject);
		} finally {
			restoringProject = false;
		}
	}

	async function removeProject() {
		if (!confirmRemove) {
			confirmRemove = true;
			return;
		}
		try {
			await view.unsave();
			editor.closeTab(tab?.id ?? view.id, false);
		} catch (e) {
			reportError(e, `${subject} couldn't be removed.`);
		}
	}

	const gone = $derived.by(() => {
		const g = goneFor(sourceRemoved ? { state: 'removed' } : presence, 'project');
		if (g && presence.state === 'gone' && !view.temporary) {
			g.actions = [
				{
					label: restoringProject ? 'Restoring…' : 'Restore empty',
					run: restoreProject,
					strong: true,
					disabled: restoringProject
				},
				{
					label: confirmRemove ? 'Are you sure?' : 'Remove project',
					run: removeProject,
					danger: confirmRemove
				},
				...g.actions
			];
		}
		return g;
	});

	// The tab holds this view in memory, so field edits made elsewhere (a document's
	// properties panel adding a select option) aren't reflected here. The tab remounts
	// on every switch, so re-read the stored fields then.
	onMount(async () => {
		if (view.temporary) return;
		try {
			const stored = (await listSavedViewJSON()).find((v) => v.id === view.id);
			if (stored && JSON.stringify(stored.fields) !== JSON.stringify(view.ownFields)) {
				view.setOwnFields(stored.fields);
			}
		} catch (e) {
			console.error('refresh view fields failed', e);
		}
		view.touchAccessed().catch((e) => console.error('touch view failed', e));
	});

	onMount(async () => {
		const locationField = view.fields.find((f) => f.type === 'folder');
		if (!locationField) return;
		const leaf = view.filter.children.find(
			(n): n is FilterLeaf => 'field_id' in n && n.field_id === locationField.id && n.op === 'in'
		);
		const sid =
			leaf && typeof leaf.value === 'string' && isSourceRoot(leaf.value)
				? folderIdSource(leaf.value)
				: undefined;
		if (!sid) return;
		const sources = await listSources();
		sourceRemoved = !sources.some((s) => s.id === sid);
	});

	// a project's cover is an asset of its source
	const coverSourceId = $derived(
		view.unit?.startsWith('folder:') ? folderIdSource(view.unit) : undefined
	);

	async function coverUrlFor(ref: string): Promise<string> {
		if (!coverSourceId) return globalCoverUrl(ref);
		const source = await getSource(coverSourceId);
		return convertFileSrc(`${source.path}/${ref}`);
	}

	let coverDialogOpen = $state(false);

	function pickCover() {
		coverDialogOpen = true;
	}

	function removeCover() {
		const gone = view.cover;
		view.cover = '';
		view.coverHidden = false;
		adjusting = false;
		history.push(view.id, {
			label: 'Removed the cover',
			back: async () => {
				view.cover = gone;
			},
			forward: async () => {
				view.cover = '';
			}
		});
	}

	const COVER_BOTTOM = 200;

	function onPointerMove(e: PointerEvent) {
		if (!covered || !bodyEl) return;
		nearTop = e.clientY - bodyEl.getBoundingClientRect().top < COVER_BOTTOM;
	}

	let moreOpen = $state(false);
	let moreAnchor: HTMLElement | null = $state(null);
	let confirmingDelete = $state(false);

	$effect(() => {
		if (!moreOpen) confirmingDelete = false;
	});

	// a project's menu is its folder's (or tag's) menu, the same one the folder page shows;
	// only a free view gets the view-shaped one
	const unitKind = $derived(
		view.unit?.startsWith('folder:') ? 'folder' : view.unit?.startsWith('tag:') ? 'tag' : null
	);
	const unitIsRoot = $derived(unitKind === 'folder' && isSourceRoot(view.unit!));
	const subject = $derived(mark(unitKind === 'tag' ? 'tag' : 'project', view.slug));

	// new folders go into the folder being shown
	const folderHere = $derived(view.subfolder ?? view.unit);

	let unitSiblings = $state<Set<string>>(new Set());
	let hereChildren = $state<Set<string>>(new Set());

	async function loadNeighbours() {
		const unit = view.unit;
		if (!unit) return;
		if (unitKind === 'tag') {
			unitSiblings = new Set((await Tag.list()).filter((t) => t.id !== unit).map((t) => t.id));
			return;
		}
		const path = folderIdPath(unit);
		const parent = folderId(
			folderIdSource(unit),
			path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
		);
		const all = await Folder.list();
		const slugs = (f: Folder) => f.slug.toLowerCase();
		unitSiblings = new Set(all.filter((f) => f.parentId === parent && f.id !== unit).map(slugs));
		hereChildren = new Set(all.filter((f) => f.parentId === folderHere).map(slugs));
	}

	$effect(() => {
		void folderHere;
		void loadNeighbours();
	});
	$effect(() => onSourceReconciled(() => void loadNeighbours()));

	function titleProblem(name: string): string | null {
		if (unitKind === 'tag')
			return unitSiblings.has(tagId(name)) ? 'A tag with this name already exists.' : null;
		if (unitKind === 'folder')
			return folderNameProblem(name, unitSiblings.has(name.trim().toLowerCase()));
		return null;
	}

	let header: ViewHeader | null = $state(null);

	// a different face is a different place: what was done on the last one isn't undone here
	$effect(() => {
		void activeFace?.id;
		history.clear();
	});

	let newFolderOpen = $state(false);

	const fabItems = $derived.by(() => {
		const todo = { value: 'new-todo', label: 'New todo', icon: SquareCheck };
		if (view.unit && isAssignedUnit(view.unit)) return [];
		if (view.unit && isBuiltinUnit(view.unit)) return [todo];
		const items = [{ value: 'new-note', label: 'New note', icon: FilePlus }, todo];
		if (unitKind === 'folder' && !foldersHidden())
			items.push({ value: 'new-folder', label: 'New folder', icon: FolderPlus });
		return items;
	});

	let shareOpen = $state(false);
	const shareSource = $derived(
		unitKind === 'folder' && !view.temporary ? folderIdSource(view.unit!) : null
	);
	const canAdd = $derived(
		unitKind !== 'folder' ||
			cloudStatus.canEdit(folderIdSource(view.unit!), `${folderIdPath(view.unit!)}/`)
	);

	const fabShown = $derived(showNewFab && !docked && canAdd && fabItems.length > 0);

	const canNote = $derived(showNewFab && canAdd && fabItems.length > 0);
	const newIn = (field?: ViewField, value?: unknown) => void header?.startNote(field, value);
	const coverShown = $derived(!!view.cover && !view.coverHidden && !!coverUrl);
	const covered = $derived(coverShown && !openDocId);
	let scrolled = $state(false);
	let lifted = $state(false);
	let faceView: { reload(): unknown } | null = $state(null);
	let probe: HTMLImageElement | null = $state.raw(null);
	let ink = $state('');
	let toolInk = $state('');
	let nearTop = $state(false);
	let dim = $state(0);

	$effect(() => {
		const { x, y, z } = coverGeo;
		const img = probe;
		const surface = bodyEl ? getComputedStyle(bodyEl).getPropertyValue('--color-surface') : '';
		const key = [coverUrl, x, y, z, surface].join(' ');
		const known = tints.get(key);
		if (known) {
			({ ink, toolInk, dim } = known);
			return;
		}
		if (!img || !bodyEl) {
			ink = '';
			toolInk = '';
			dim = 0;
			return;
		}
		const reads = [1000, 600, 1600, 2400].map((w) =>
			readInk(img, new DOMRect(0, 0, w, 198), new DOMRect(0, 0, w, 55), x, y, z, 4.5, surface)
		);
		({ ink, dim } = reads.reduce((a, b) => (b.dim > a.dim ? b : a)));
		const corner = new DOMRect(880, 138, 120, 60);
		toolInk = dim
			? ink
			: readInk(img, new DOMRect(0, 0, 1000, 198), corner, x, y, z, 3, surface).best;
		tints.set(key, { ink, toolInk, dim });
	});

	async function newDoc(todo: boolean) {
		try {
			const id = await createInView(view, todo);
			if (id) onOpenRow(id);
			else addSourceRequest.open();
		} catch (e) {
			reportError(e, `A note couldn't be created in ${subject}.`, () => newDoc(todo));
		}
	}

	function newNote() {
		const body = activeFace?.type === 'journal' ? activeFace.body?.type : null;
		if (body === 'list' || body === 'masonry') createSignal++;
		else void newDoc(false);
	}

	function onFabSelect(value: string) {
		if (value === 'new-note') newNote();
		else if (value === 'new-todo') void newDoc(true);
		else if (value === 'new-folder') newFolderOpen = true;
	}

	const moreItems = $derived(projectMenuItems(view, confirmingDelete));
	const syncSource = $derived(view.unit?.startsWith('folder:') ? folderIdSource(view.unit) : null);
	const syncShown = $derived(!!syncSource && cloudStatus.summary(syncSource).kind !== 'none');

	async function createFolder(name: string) {
		const parent = folderHere;
		if (!parent) return;
		try {
			const path = folderIdPath(parent);
			const created = await Folder.create(
				name,
				folderIdSource(parent),
				path ? { id: parent, path } : undefined
			);
			const next = await View.forPlace(created.id, created.slug);
			if (tab) editor.showViewInTab(tab, next);
			else editor.openView(next);
		} catch (e) {
			Folder.reportOpError(e, `${mark('folder', name)} couldn't be created.`, () =>
				createFolder(name)
			);
		}
	}

	let sourceDialogOpen = $state(false);
	let dialogSource: Source | null = $state(null);

	async function configureSource() {
		if (!view.unit) return;
		dialogSource = (await listSources()).find((s) => s.id === folderIdSource(view.unit!)) ?? null;
		if (dialogSource) sourceDialogOpen = true;
	}

	async function revealUnit() {
		if (!view.unit) return;
		const src = (await listSources()).find((s) => s.id === folderIdSource(view.unit!));
		if (!src) return;
		const path = folderIdPath(view.unit);
		revealItemInDir(path ? `${src.path}/${path}` : src.path).catch(console.error);
	}

	let removal: ReturnType<typeof SourceRemoval> | undefined = $state();

	async function deleteUnit() {
		if (!view.unit) return;
		if (unitKind === 'tag') {
			try {
				await Tag.delete(await Tag.fromID(view.unit));
				editor.closeTab(tab?.id ?? view.id, false);
			} catch (e) {
				reportError(e, `${mark('tag', view.slug)} couldn't be deleted.`);
			}
		} else {
			try {
				await Folder.delete(folderIdSource(view.unit), folderIdPath(view.unit));
				editor.closeTab(tab?.id ?? view.id, false);
			} catch (e) {
				Folder.reportOpError(e, `${mark('folder', view.slug)} couldn't be deleted.`, deleteUnit);
			}
		}
	}

	async function duplicateView() {
		try {
			const json = JSON.parse(JSON.stringify(view.toJSON()));
			json.id = uuidv4();
			json.slug = `${view.slug} copy`;
			json.created_at = new Date();
			json.updated_at = new Date();
			json.temporary = false;
			const copy = new View(json);
			copy.detachUnit();
			await copy.save();
			editor.openView(copy);
		} catch (e) {
			console.error('duplicate view failed', e);
		}
	}

	async function deleteView() {
		try {
			await view.unsave();
			editor.closeTab(tab?.id ?? view.id, false);
		} catch (e) {
			console.error('delete view failed', e);
		}
	}

	function onMoreSelect(value: string) {
		if (value === 'delete') {
			confirmingDelete = true;
			return;
		}
		moreOpen = false;
		if (value === 'share') shareOpen = true;
		if (value === 'add-cover') pickCover();
		if (value === 'show-cover') view.coverHidden = false;
		if (value === 'hide-cover') view.coverHidden = true;
		if (value === 'duplicate') duplicateView();
		if (value === 'confirm-delete') unitKind ? deleteUnit() : deleteView();
		if (value === 'remove-source' && view.unit)
			void getSource(folderIdSource(view.unit)).then((s) => removal?.remove(s));
		if (value === 'delete-source' && view.unit)
			void getSource(folderIdSource(view.unit)).then((s) => removal?.erase(s));
		if (value === 'new-note') newNote();
		if (value === 'rename') {
			openDocId = null;
			tick().then(() => header?.focusTitle());
		}
		if (value === 'configure') configureSource();
		if (value === 'reveal') revealUnit();
		if (value === 'project' && view.unit)
			openProjectSetup(editor, { id: view.unit, name: view.slug }, tab);
		if (value === 'unproject') unproject();
	}

	async function unproject() {
		if (!view.unit) return;
		try {
			await view.unsave();
			const plain = await View.forPlace(view.unit, view.slug);
			if (tab) editor.replaceViewInTab(tab, plain);
			else editor.openView(plain);
		} catch (e) {
			reportError(e, `${subject} couldn't be removed as a project.`);
		}
	}

	async function onOpenUnit(id: string, name: string, newTab = false) {
		const next = await View.forPlace(id, name);
		if (tab && !newTab) editor.showViewInTab(tab, next);
		else editor.openView(next);
	}

	function onOpenRow(rowId: string, newTab: boolean | 'side' = false) {
		Doc.load(rowId)
			.then((d) => {
				const content = TabState.docContent(d);
				if (newTab === 'side') editor.beside().openDetail(content, view.slug);
				else if (newTab || !tab) editor.openDoc(d);
				else if (editor.peer) editor.peer.openDetail(content, view.slug);
				else if (content.type === 'markdown') openDocId = rowId;
				else editor.showDocInTab(tab, d);
			})
			.catch(console.error);
	}
</script>

{#snippet syncHeader()}
	{#if syncSource}
		<span class="sync-head"><SyncMark sourceId={syncSource} size={13} text /></span>
	{/if}
{/snippet}

<svelte:window onkeydown={(e) => undoKey(e, view.id, bodyEl)} />

<div class="view-page">
	{#if gone}
		<GonePage art={catBox} headline={gone.headline} detail={gone.detail} actions={gone.actions} />
	{:else}
		<div
			class="view-body"
			class:flow={bodyFlow}
			style:--bar-ink={ink || 'var(--color-text-primary)'}
			class:covered
			class:adjusting={covered && adjusting}
			class:restoring={restoringScroll}
			bind:this={bodyEl}
			onscroll={bodyScroll}
			role="presentation"
			onpointermove={onPointerMove}
			onpointerleave={() => (nearTop = false)}
			oncontextmenu={(e) =>
				fabShown && fabContextMenu(e, fabItems, onFabSelect, '.view-chrome, .view-doc')}
		>
			<div class="view-chrome">
				{#if covered}
					<div class="one-cover" style:--dim={dim} style:--tool-ink={toolInk || null}>
						<Cover
							url={coverUrl}
							x={coverGeo.x}
							y={coverGeo.y}
							z={coverGeo.z}
							bind:loaded={probe}
							bind:adjusting
							onSave={(x, y, z) => (view.cover = buildCover(coverGeo.ref, x, y, z))}
						/>
						{#if !adjusting && moreItems.some((m) => 'value' in m && m.value === 'hide-cover')}
							<div class="cover-corner">
								<CoverTools
									shown={nearTop}
									tools={[
										{ label: 'Adjust cover', icon: Crop, run: () => (adjusting = true) },
										{ label: 'Replace cover', icon: ImageUp, run: pickCover },
										{ label: 'Remove cover', icon: X, run: removeCover }
									]}
								/>
							</div>
						{/if}
					</div>
				{/if}
				<ViewHeader
					bind:this={header}
					{view}
					{titleProblem}
					{docPicker}
					{nav}
					docTitle={openDocId ? docTitle : undefined}
					onCloseDoc={() => (openDocId = null)}
					{covered}
					docked={scrolled && !covered}
					{lifted}
					{canNote}
					noteScope={quickScope}
					bind:dayBox
					onFiled={() => faceView?.reload()}
					onOpenNewTab={(id, name) => onOpenUnit(id, name, true)}
					onOpenUnit={(id, name) => onOpenUnit(id, name)}
					onShare={() => (shareOpen = true)}
					onMore={(anchor) => {
						moreAnchor = anchor;
						moreOpen = true;
					}}
				/>
			</div>

			{#if openDocId}
				<div class="view-doc">
					{#if docTab}
						{#key docTab.id}
							<DocumentEditor
								tab={docTab}
								{editor}
								{settings}
								flow
								{findBarAnchor}
								{dockTarget}
								onDeleted={closeDeletedDoc}
								onRestored={(d) => (openDocId = d.id)}
							/>
						{/key}
					{/if}
				</div>
			{:else}
				<div class="view-inner" class:board={activeFace?.type === 'kanban'} class:column={columned}>
					{#if activeFace?.type === 'journal'}
						<JournalFace
							{view}
							face={activeFace}
							flow={true}
							{onOpenRow}
							{createSignal}
							{covered}
							{lifted}
							{dayBox}
							{docPicker}
							{tab}
							{editor}
							{settings}
							{findBarAnchor}
							{dockTarget}
						/>
					{:else if activeFace?.type === 'doc'}
						<DocFace
							{view}
							face={activeFace}
							flow={bodyFlow}
							picker={docPicker}
							{editor}
							{tab}
							{settings}
							{findBarAnchor}
							{dockTarget}
						/>
					{:else if activeFace?.type === 'list'}
						<ListFace
							bind:this={faceView}
							{view}
							face={activeFace}
							scope={quickScope}
							{onOpenRow}
							onNew={canNote ? newIn : undefined}
						/>
					{:else if activeFace?.type === 'masonry'}
						<MasonryFace
							bind:this={faceView}
							{view}
							face={activeFace}
							scope={quickScope}
							{onOpenRow}
						/>
					{:else if activeFace?.type === 'feed'}
						<FeedFace
							bind:this={faceView}
							composer={!canNote}
							moveable
							{view}
							face={activeFace}
							scope={quickScope}
							{onOpenRow}
							{editor}
							{settings}
						/>
					{:else if activeFace?.type === 'kanban'}
						<KanbanFace
							bind:this={faceView}
							{view}
							face={activeFace}
							scope={quickScope}
							{onOpenRow}
							onNew={canNote ? newIn : undefined}
						/>
					{:else if activeFace?.type === 'dashboard'}
						<DashboardFace
							bind:this={faceView}
							{view}
							face={activeFace}
							scope={quickScope}
							{onOpenRow}
							{editor}
							{settings}
							{onOpenUnit}
							onNewFolder={canAdd && fabItems.some((i) => i.value === 'new-folder')
								? () => (newFolderOpen = true)
								: undefined}
							onMakeProject={(id, name) => openProjectSetup(editor, { id, name }, tab)}
						/>
					{:else if activeFace?.type === 'projects'}
						<ProjectsFace
							bind:this={faceView}
							{view}
							canAdd={canAdd && unitKind === 'folder'}
							{onOpenRow}
							{onOpenUnit}
						/>
					{:else if activeFace}
						<ListFace
							bind:this={faceView}
							{view}
							face={activeFace}
							scope={quickScope}
							{onOpenRow}
							onNew={canNote ? newIn : undefined}
						/>
					{/if}
				</div>
			{/if}
		</div>

		<!-- Where a document on this page draws its find bar. Outside the scroller, so it stays at
             the page's top right while the document scrolls under it. -->
		<div
			class="find-bar-anchor"
			class:under-days={activeFace?.type === 'journal' && !openDocId}
			class:on-cover={covered}
			bind:this={findBarAnchor}
		></div>
		<!-- Where a document on this page docks its mode bars (history), in the page's own frame. -->
		<div bind:this={dockTarget}></div>

		<ScrollThumb scroller={bodyEl} top={covered ? COVER_BOTTOM + 8 : 63} />
	{/if}
</div>

<Menu
	bind:open={moreOpen}
	anchor={moreAnchor}
	items={moreItems}
	header={syncShown ? syncHeader : undefined}
	onSelect={onMoreSelect}
	minWidth={170}
/>
<NewFolderDialog
	bind:open={newFolderOpen}
	onCreate={createFolder}
	problem={(v) => folderNameProblem(v, hereChildren.has(v.trim().toLowerCase()))}
/>
<SourceDialog bind:open={sourceDialogOpen} mode="edit" source={dialogSource} onSaved={() => {}} />
<CoverSourceDialog
	bind:open={coverDialogOpen}
	sourceId={coverSourceId}
	maxEdge={3840}
	stem={`${view.slug} cover`}
	onPicked={(ref) => {
		view.cover = ref;
		view.coverHidden = false;
	}}
/>

{#if shareSource}
	<ShareDialog
		bind:open={shareOpen}
		name={view.slug}
		sourceId={shareSource}
		path={folderIdPath(view.unit!)}
		folderId={view.id}
	/>
{/if}

<SourceRemoval
	bind:this={removal}
	onDone={() => editor.closeTab(tab?.id ?? view.id, false)}
	onError={(message) => toasts.push(message)}
/>

<style>
	.sync-head {
		display: flex;
		padding: 1px 4px;
	}

	/* The page and its scroller run edge to edge so the wheel works anywhere and the
       thumb rides the page's right edge; .view-inner is what holds the reading column. */
	.view-page {
		position: relative;
		display: flex;
		flex-direction: column;
		height: 100%;
		width: 100%;
		overflow: hidden;
	}

	.view-body {
		position: relative;
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		margin: 0 0 2px;
		border-radius: 0 0 6px 6px;
	}

	.view-body.covered {
		--cover-gap: 4px;
		margin: var(--cover-gap);
		border-radius: 6px;
	}

	.view-body:not(.flow) {
		overflow: hidden;
	}

	/* a face that wants more than the column (the board) measures the pane through this */
	.view-body {
		container-type: inline-size;
	}

	.view-body.restoring > :global(:not(.view-chrome)) {
		opacity: 0;
	}

	.view-body.flow {
		display: block;
		overflow-y: auto;
		scrollbar-width: none;
		/* content swaps (a journal changing day) must not be "kept in place" by the browser */
		overflow-anchor: none;
	}

	.view-body.flow::-webkit-scrollbar {
		display: none;
	}

	.view-inner {
		padding: 16px 24px 72px;
	}

	.view-inner.column {
		max-width: var(--view-max-width, 1000px);
		margin-inline: auto;
	}

	/* No height of its own: the bar hangs off its right end, and an empty box would otherwise sit
       over the page swallowing clicks. Clear of the scroll thumb's 14px rail on the right. */
	.find-bar-anchor {
		position: absolute;
		top: 55px;
		left: 8px;
		right: 8px;
		z-index: 5;
		height: 0;
	}

	.find-bar-anchor.under-days {
		top: 123px;
		z-index: 10;
	}

	.find-bar-anchor.on-cover {
		top: 232px;
	}

	.find-bar-anchor :global(.search-bar:not(.invalid):focus-within) {
		border-color: var(--color-border);
		box-shadow: var(--menu-shadow);
	}

	.view-chrome {
		display: contents;
	}

	.one-cover {
		--corner: 28px;
		--cover-controls-align: flex-end;
		--cover-controls-bottom: var(--corner);
		position: sticky;
		top: 0;
		z-index: 9;
		flex-shrink: 0;
		height: calc(200px - var(--cover-gap));
		margin-bottom: -200px;
		border-radius: 6px;
		overflow: hidden;
	}

	.one-cover::after {
		content: '';
		position: absolute;
		inset: 0;
		background: rgba(0, 0, 0, var(--dim, 0));
		pointer-events: none;
	}

	@supports (width: 1cqw) {
		.view-inner.board {
			--view-max-width: 100cqw;
		}

		.one-cover {
			--corner: clamp(8px, (126px - (100cqw - var(--page-width)) / 2) * 1000, 28px);
		}
	}

	.cover-corner {
		position: absolute;
		right: 12px;
		bottom: var(--corner);
		z-index: 1;
	}

	.view-body :global(:is(.one, .one-note)) {
		transition: opacity 140ms ease;
	}

	.adjusting :global(:is(.one, .one-note)) {
		opacity: 0.35;
		pointer-events: none;
	}

	.view-doc {
		padding: 32px 0 72px;
	}

	.view-inner.board {
		padding-bottom: 0;
	}

	.view-inner > :global(.list-face) {
		padding-top: 6px;
	}

	.view-inner > :global(:is(.list-face, .masonry-face, .grid)) {
		margin-inline: 0;
	}

	@container (max-width: 1040px) {
		.view-inner > :global(.list-face) {
			margin-right: 14px;
		}

		.view-inner > :global(.list-face .row:is(.row, :hover, :focus)) {
			margin-right: -24px;
			padding-right: 24px;
			border-radius: 8px;
		}

		.view-inner > :global(.list-face .row::before) {
			display: none;
		}

		.view-inner > :global(.list-face .row-btn) {
			left: calc(100% - 24px);
			width: 24px;
		}
	}
</style>
