<script lang="ts">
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
	import QuickFilterBar from '../views/QuickFilterBar.svelte';
	import JournalFace from '../views/faces/JournalFace.svelte';
	import ListFace from '../views/faces/ListFace.svelte';
	import MasonryFace from '../views/faces/MasonryFace.svelte';
	import KanbanFace from '../views/faces/KanbanFace.svelte';
	import { history, undoKey } from '#lib/views/FaceRows.svelte.js';
	import DashboardFace from '../views/faces/DashboardFace.svelte';
	import DocFace from '../views/faces/DocFace.svelte';
	import { DocPicker } from '#lib/views/project.svelte.js';
	import { convertFileSrc } from '@tauri-apps/api/core';
	import { parseCover } from '#lib/models/View.svelte.js';
	import { getSource } from '#lib/models/Source.js';
	import Menu from '../ui/Menu.svelte';
	import CoverSourceDialog from '../dialogs/CoverSourceDialog.svelte';
	import ScrollThumb from '../ui/ScrollThumb.svelte';
	import { projectMenuItems } from '#lib/views/project.svelte.js';
	import DocumentEditor from '../editor/DocumentEditor.svelte';
	import FeedFace from '../views/faces/FeedFace.svelte';
	import { X, Check, FilePlus, FolderPlus, Settings, SquareCheck } from '@lucide/svelte';
	import NewFab, { fabContextMenu } from '../views/NewFab.svelte';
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

	type Step = { face: string; day: string | null; doc?: string | null; title?: string };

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
			doc: openDocId
		};
	});

	function sameStep(a: Step, b: Step): boolean {
		return a.face === b.face && a.day === b.day && (a.doc ?? null) === (b.doc ?? null);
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
		if (!step.doc && place.doc) return view.slug;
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

	function buildCover(ref: string, x: number, y: number, z: number) {
		const parts: string[] = [];
		if (Math.round(x) !== 50) parts.push(`x=${Math.round(x)}`);
		if (Math.round(y) !== 50) parts.push(`y=${Math.round(y)}`);
		if (z !== 1) parts.push(`z=${z.toFixed(2)}`);
		return parts.length ? `${ref}?${parts.join('&')}` : ref;
	}

	let cropping = $state(false);
	let cropX = $state(50);
	let cropY = $state(50);
	let cropZoom = $state(1);
	let dragging = false;
	let lastX = 0;
	let lastY = 0;

	const geo = $derived.by(() => {
		if (cropping) return { x: cropX, y: cropY, z: cropZoom };
		if (view.cover) {
			const g = parseCover(view.cover);
			return { x: g.x, y: g.y, z: g.z };
		}
		return { x: 50, y: 50, z: 1 };
	});

	let coverUrl = $state('');
	let coverReady = $state(false);
	$effect(() => {
		const cover = view.cover;
		if (!cover) {
			coverUrl = '';
			coverReady = false;
			return;
		}
		const { ref } = parseCover(cover);
		let cancelled = false;
		(async () => {
			const url = await coverUrlFor(ref).catch(() => '');
			if (!url) return;
			const img = new Image();
			img.src = url;
			try {
				await img.decode();
			} catch {}
			if (cancelled) return;
			coverUrl = url;
			coverReady = true;
		})();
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
		if (!coverSourceId) return convertFileSrc(ref, 'appasset');
		const source = await getSource(coverSourceId);
		return convertFileSrc(`${source.path}/${ref}`);
	}

	let coverDialogOpen = $state(false);

	function pickCover() {
		coverDialogOpen = true;
	}

	function removeCover() {
		view.cover = '';
		view.coverHidden = false;
		cropping = false;
	}

	function startCrop() {
		const g = parseCover(view.cover);
		cropX = g.x;
		cropY = g.y;
		cropZoom = g.z;
		cropping = true;
	}

	function confirmCrop() {
		const { ref } = parseCover(view.cover);
		view.cover = buildCover(ref, cropX, cropY, cropZoom);
		cropping = false;
	}

	function cropPointerDown(e: PointerEvent) {
		if (!cropping) return;
		if ((e.target as HTMLElement).closest('.cover-actions')) return;
		dragging = true;
		lastX = e.clientX;
		lastY = e.clientY;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}

	function cropPointerMove(e: PointerEvent) {
		if (!cropping || !dragging) return;
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		cropX = Math.min(100, Math.max(0, cropX - ((e.clientX - lastX) / rect.width) * 100));
		cropY = Math.min(100, Math.max(0, cropY - ((e.clientY - lastY) / rect.height) * 100));
		lastX = e.clientX;
		lastY = e.clientY;
	}

	function cropPointerUp() {
		dragging = false;
	}

	function cropWheel(e: WheelEvent) {
		if (!cropping) return;
		e.preventDefault();
		cropZoom = Math.min(4, Math.max(1, cropZoom - e.deltaY * 0.002));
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
	let fabEl: HTMLButtonElement | null = $state(null);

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
		if (value === 'crop-cover') startCrop();
		if (value === 'hide-cover') view.coverHidden = true;
		if (value === 'remove-cover') removeCover();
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

<svelte:window onkeydown={(e) => undoKey(e, view.id, bodyEl)} />

<div class="view-page">
	{#if gone}
		<GonePage art={catBox} headline={gone.headline} detail={gone.detail} actions={gone.actions} />
	{:else}
		<div
			class="view-body"
			class:flow={bodyFlow}
			class:restoring={restoringScroll}
			bind:this={bodyEl}
			onscroll={bodyScroll}
			role="presentation"
			oncontextmenu={(e) =>
				fabShown && fabContextMenu(e, fabItems, onFabSelect, '.view-chrome, .view-doc')}
		>
			<div class="view-chrome">
				{#if view.cover && !view.coverHidden && coverReady}
					<div
						class="bar-cover"
						class:cropping
						role="presentation"
						title={cropping ? 'Drag to move, scroll to zoom' : undefined}
						onpointerdown={cropPointerDown}
						onpointermove={cropPointerMove}
						onpointerup={cropPointerUp}
						onpointerleave={cropPointerUp}
						onwheel={cropWheel}
						style:background-image="url('{coverUrl}')"
						style:background-position="{geo.x}% {geo.y}%"
						style:background-size="{geo.z * 100}%"
					>
						{#if cropping}
							<div class="cover-actions">
								<button
									class="cover-btn"
									type="button"
									title="Cancel"
									onclick={() => (cropping = false)}
								>
									<X size={14} />
								</button>
								<button class="cover-btn" type="button" title="Confirm" onclick={confirmCrop}>
									<Check size={14} />
								</button>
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
					overCover={!!view.cover && !view.coverHidden && coverReady}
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
				{#if quickField && activeFace && activeFace.type !== 'journal' && activeFace.type !== 'doc'}
					<div class="quick" class:board={activeFace.type === 'kanban'} class:column={columned}>
						<QuickFilterBar {view} face={activeFace} field={quickField} />
					</div>
				{/if}

				<div class="view-inner" class:board={activeFace?.type === 'kanban'} class:column={columned}>
					{#if activeFace?.type === 'journal'}
						<JournalFace
							{view}
							face={activeFace}
							flow={true}
							{onOpenRow}
							{createSignal}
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
						<ListFace {view} face={activeFace} scope={quickScope} {onOpenRow} />
					{:else if activeFace?.type === 'masonry'}
						<MasonryFace {view} face={activeFace} scope={quickScope} {onOpenRow} />
					{:else if activeFace?.type === 'feed'}
						<FeedFace {view} face={activeFace} scope={quickScope} {onOpenRow} {editor} {settings} />
					{:else if activeFace?.type === 'kanban'}
						<KanbanFace {view} face={activeFace} scope={quickScope} {onOpenRow} />
					{:else if activeFace?.type === 'dashboard'}
						<DashboardFace
							{view}
							face={activeFace}
							scope={quickScope}
							{onOpenRow}
							{onOpenUnit}
							onMakeProject={(id, name) => openProjectSetup(editor, { id, name }, tab)}
						/>
					{:else if activeFace}
						<ListFace {view} face={activeFace} scope={quickScope} {onOpenRow} />
					{/if}
				</div>
			{/if}
		</div>

		<!-- Where a document on this page draws its find bar. Outside the scroller, so it stays at
             the page's top right while the document scrolls under it. -->
		<div class="find-bar-anchor" bind:this={findBarAnchor}></div>
		<!-- Where a document on this page docks its mode bars (history), in the page's own frame. -->
		<div bind:this={dockTarget}></div>

		<ScrollThumb scroller={bodyEl} top={63} />

		{#if fabShown}
			<NewFab items={fabItems} onSelect={onFabSelect} bind:el={fabEl} />
		{/if}
	{/if}
</div>

<Menu
	bind:open={moreOpen}
	anchor={moreAnchor}
	items={moreItems}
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
	stem={`${view.slug} cover`}
	onPicked={(ref) => {
		view.cover = ref;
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
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		margin: 0 0 2px;
		border-radius: 0 0 6px 6px;
	}

	.view-body:not(.flow) {
		overflow: hidden;
	}

	/* a face that wants more than the column (the board) measures the pane through this */
	.view-body {
		container-type: inline-size;
	}

	@supports (width: 1cqw) {
		.view-inner.board {
			--view-max-width: 100cqw;
		}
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

	.view-inner.column,
	.quick.column {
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

	.find-bar-anchor :global(.search-bar:not(.invalid):focus-within) {
		border-color: var(--color-border);
		box-shadow: var(--menu-shadow);
	}

	.view-chrome {
		position: sticky;
		top: 0;
		z-index: 10;
		flex-shrink: 0;
		padding: 11px 24px;
		background: var(--color-surface);
		border-bottom: 1px solid var(--color-bg);
	}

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

	:global(:root[data-theme-type='light']) .bar-cover:not(.cropping) {
		opacity: 0.85;
		mix-blend-mode: multiply;
		filter: saturate(0.8);
	}

	.bar-cover.cropping {
		z-index: 2;
		opacity: 1;
		pointer-events: auto;
		cursor: grab;
	}

	.bar-cover.cropping:active {
		cursor: grabbing;
	}

	.view-chrome :global(.filter-bar) {
		position: relative;
		margin-right: -10px;
		margin-bottom: 0;
		gap: 10px;
	}

	.quick {
		padding: 30px 24px 0 48px;
	}

	.quick.board {
		padding-left: 24px;
	}

	.quick + .view-inner {
		padding-top: 0;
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

	.cover-actions {
		position: absolute;
		top: 50%;
		right: 24px;
		display: flex;
		gap: 6px;
		transform: translateY(-50%);
	}

	.cover-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		padding: 0;
		border: none;
		border-radius: 6px;
		background: var(--color-bg);
		color: var(--color-text-secondary);
		cursor: pointer;
		box-shadow: var(--menu-shadow);
	}

	.cover-btn:hover {
		color: var(--color-text-primary);
	}
</style>
