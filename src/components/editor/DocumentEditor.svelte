<script lang="ts">
	/**
	 * the note editor, which is what a note tab shows.
	 *
	 * It hosts aragonite (the markdown editor, npm `@voithos-labs/aragonite`) and hands it only the
	 * note's body, since the frontmatter stays with MarkdownHandle. The rest of this file wires the
	 * editor into Limestone: saving, reloading on outside edits, links, tags, pasted images, the
	 * history (a version previews in this same editor, read-only), and what a note that can't be
	 * read shows instead.
	 *
	 * In flow (a view page showing the note, like the journal) the page scrolls, not the editor, and
	 * the header sits above the editor rather than inside it.
	 *
	 * (dont reorder the $effect s, you have been warned)
	 */

	/* -------------------------------------------------------------------------- */
	/*                                  Imports                                   */
	/* -------------------------------------------------------------------------- */

	// outside libs
	import { onDestroy, tick, untrack } from 'svelte';
	import { convertFileSrc, invoke } from '@tauri-apps/api/core';
	import { openUrl } from '@tauri-apps/plugin-opener';

	// aragonite, then the tokens and plugins limestone gives it
	import { Editor } from '@voithos-labs/aragonite/svelte';
	import type {
		DecorationSourceHandle,
		EditorInstance,
		EditorSelection,
		PastedImage,
		PresentationMode
	} from '@voithos-labs/aragonite';
	import '@voithos-labs/aragonite/styles/editor-theme.css';
	// yes you must load editor-tokens.css after aragonite's editor-theme.css
	import './editor-tokens.css';
	import { EDITOR_PLUGINS } from './editor-plugins';

	// app-wide models and services
	import {
		describeError,
		errorKind,
		isRetryable,
		reportError,
		splitMessage,
		undoHint
	} from '#lib/overlays.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import type EditorStateModel from '#lib/models/EditorState.svelte.js';
	import MarkdownHandle, { readErrorKind, type ReadErrorKind } from '#lib/models/MarkdownHandle.js';
	import DocHistory, { type HistoryVersion } from '#lib/models/DocHistory.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import { onDocChanged, onSourceReconciled, sourceName } from '#lib/models/Source.js';
	import {
		deleteSourceAsset,
		importSourceAssetBytes,
		MIME_EXTS,
		encodeDestination
	} from '#lib/services/assets.js';
	import { lastHistoryText } from '#lib/services/history.js';
	import { joinRel } from '#lib/services/links.svelte.js';
	import { registerFlush } from '#lib/services/platform.js';
	import { currentThemeType } from '#lib/services/theme.svelte.js';
	import { ANNOTATION_KEY, readAnnotation } from '#lib/pdf/annotation.js';
	import { ANNOTATION } from '#lib/models/View.svelte.js';
	import { appEditorShortcut, registerDocumentEditor } from '#lib/shortcuts.js';
	import { portal } from '#lib/util/dom.js';

	// this folder's editor wiring (links, tags, images, pastes, history marks, back and forward)
	import type { ActivateDetail } from './wikilinks';
	import { followLinks, followTag, followWikiLink, OPEN_AT_HEADING } from './follow-link';
	import { findHeading } from './note-links';
	import { noteLinkMenu } from './note-links';
	import { bodyTags, createTagStepper, type BodyTag } from './body-tags';
	import { tagMenu } from './body-tags';
	import { isImageTarget } from './image-embeds';
	import { createPasteImportLedger } from './paste-imports';
	import { historyDecorations } from './history-decorations';
	import { backPlace, forwardPlace, openFolder } from './tabPlaces.js';
	import { ChevronRight, EllipsisVertical } from '@lucide/svelte';
	import Menu from '../ui/Menu.svelte';
	import { projectMenuItems, pendingProjectAction } from '#lib/views/project.svelte.js';
	import BarCover from '../views/BarCover.svelte';

	// components
	import GonePage from '../pages/GonePage.svelte';
	import AnnotationPdfLink from '../pdf/AnnotationPdfLink.svelte';
	import AnnotationPassage from '../pdf/AnnotationPassage.svelte';
	import { annotationRgb } from '../pdf/colors.js';
	import { type GoneAction } from '../pages/GoneActions.svelte';
	import DocumentHero from './DocumentHero.svelte';
	import DocNotices from './DocNotices.svelte';
	import ScrollThumb from '../ui/ScrollThumb.svelte';
	import HistoryPanel from './HistoryPanel.svelte';

	/* -------------------------------------------------------------------------- */
	/*                         Props, types and constants                         */
	/* -------------------------------------------------------------------------- */

	// props
	let {
		tab,
		settings,
		editor,
		flow = false,
		readOnly = false,
		findBarAnchor,
		dockTarget,
		showOpenFolder = true
	}: {
		tab: TabState;
		settings: SettingsState;
		editor?: EditorStateModel;
		flow?: boolean;
		/** Renders the document without a caret, for a history entry or anything else not to edit. */
		readOnly?: boolean;
		/** Where the editor should draw its find bar, for a page that scrolls the document itself. */
		findBarAnchor?: HTMLElement | null;
		/** Where a flow host wants mode bars docked: an element in its pane's positioning context. */
		dockTarget?: HTMLElement | null;
		showOpenFolder?: boolean;
	} = $props();

	// types
	type Unavailable = {
		kind: ReadErrorKind;
		held: string | null;
		fromHistory: boolean;
		settled: boolean;
	};
	type Problem = { title: string; detail: string | null; retry: (() => unknown) | null };

	// constants
	const SAVE_DEBOUNCE_MS = 250;
	const SAVE_RETRY_MS = 500;
	const SAVE_RETRIES = 3;
	// how long typing pauses before the tags are reread, since each read parses the whole note
	const TAG_READ_DELAY_MS = 300;
	// the scroll thumb's track starts level with the note's title, not at the scroller's top
	const THUMB_TOP_PX = 34;
	const DOCUMENT_START: EditorSelection = {
		anchor: { path: [0], offset: 0 },
		focus: { path: [0], offset: 0 }
	};
	const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

	// the editor and its elements
	let instance = $state<EditorInstance>();
	let wrapperEl = $state<HTMLDivElement | null>(null);
	// aragonite's own `.editor` element, which scrolls the note outside flow. there's nothing to
	// bind it to, so it's found by query once the editor mounts, and it's $state so ScrollThumb can
	// take it as a prop
	let scrollEl = $state<HTMLElement | null>(null);

	/* -------------------------------------------------------------------------- */
	/*                              Loading the note                              */
	/* -------------------------------------------------------------------------- */

	let handle = $derived(tab.handle);
	// the text last handed to the editor, a new object every time: the editor only rereads `source`
	// when it changes, and a new object counts as a change even when the text is the same
	let editorText = $state.raw({ text: '' });
	let loaded = $state(false);
	/** Why the file's frontmatter failed to parse, which the hero shows beside its two repairs. */
	let frontmatterError = $state<string | null>(null);

	$effect(() => {
		const h = handle;
		loaded = false;
		unavailable = null;
		problem = null;
		if (h) void open(h);
	});

	/**
	 * hands the editor a text, and says whether it differs from what's shown, in which case a
	 * sourceSwap follows
	 */
	function setEditorText(next: string): boolean {
		const swaps = next !== (instance?.getSource() ?? editorText.text);
		editorText = { text: next };
		return swaps;
	}

	async function open(h: MarkdownHandle) {
		let c = '';
		try {
			c = await h.loadContent().catch(async (e) => {
				const moved =
					readErrorKind(e) === 'not_found' && (await h.refreshPath().catch(() => false));
				if (!moved) throw e;
				return h.loadContent();
			});
		} catch (e) {
			const kind = readErrorKind(e);
			const fromHistory = canRestoreKind(kind) && (await lastHistoryText(h)) !== null;
			if (h !== handle) return;
			if (kind !== 'not_found' || fromHistory) {
				unavailable = { kind, held: null, fromHistory, settled: true };
				return;
			}
			h.adoptAsDraft();
		}
		if (h !== handle) return;
		setEditorText(c);
		loaded = true;
		frontmatterError = h.frontmatterError;
	}

	/* -------------------------------------------------------------------------- */
	/*                        When the note can't be read                         */
	/* -------------------------------------------------------------------------- */

	let unavailable = $state<Unavailable | null>(null);
	let restoring = $state(false);
	let restoreFailed = $state(false);

	const canRestore = $derived(
		!!unavailable &&
			canRestoreKind(unavailable.kind) &&
			(unavailable.held !== null || unavailable.fromHistory)
	);

	$effect(() => {
		const h = handle;
		if (!h) return;
		return onSourceReconciled((id) => {
			if (id === h.source.id && unavailable) void retry(h, true);
		});
	});

	function canRestoreKind(kind: ReadErrorKind): boolean {
		return kind === 'not_found' || kind === 'invalid_data';
	}

	async function retry(h: MarkdownHandle, settle = false) {
		if (!unavailable || restoring) return;
		await h.refreshPath().catch(() => false);
		let c: string;
		try {
			c = await h.loadContent();
		} catch (e) {
			if (h !== handle || !unavailable) return;
			const settling = settle && !unavailable.settled && unavailable.held !== null;
			unavailable = {
				...unavailable,
				kind: readErrorKind(e),
				held: settling ? (instance?.getSource() ?? unavailable.held) : unavailable.held,
				settled: unavailable.settled || settle
			};
			return;
		}
		if (h !== handle || !unavailable) return;
		const held = unavailable.held;
		unavailable = null;
		frontmatterError = h.frontmatterError;
		if (!instance) {
			setEditorText(c);
			loaded = true;
			return;
		}
		savedBody = c;
		const live = instance.getSource();
		if (held !== null && live !== held) void flushSave({ body: live });
		else if (c !== live) swapContent(c, null);
	}

	async function restoreFile() {
		const h = handle;
		const u = unavailable;
		if (!h || !u || restoring) return;
		restoring = true;
		restoreFailed = false;
		try {
			const text = u.held ?? (await lastHistoryText(h));
			if (text === null) throw new Error('nothing to restore');
			await h.restore(text, u.kind === 'invalid_data');
			if (h !== handle) return;
			unavailable = null;
			frontmatterError = null;
			if (instance) {
				savedBody = text;
				if (text !== instance.getSource()) swapContent(text, null);
			} else {
				setEditorText(text);
				loaded = true;
			}
		} catch (e) {
			console.error('restore failed', e);
			restoreFailed = true;
		} finally {
			restoring = false;
		}
	}

	/* ----------------------------- What it shows ------------------------------ */

	const restoreNote = $derived(
		restoreFailed
			? "Restore didn't work. Check that the source is connected, then try again."
			: null
	);

	const sourceLabel = $derived(handle ? sourceName(handle.source) : '');

	const goneActions = $derived.by(() => {
		const out: GoneAction[] = [];
		if (canRestore)
			out.push({
				label: restoring ? 'Restoring…' : 'Restore',
				run: restoreFile,
				strong: true,
				disabled: restoring
			});
		if (unavailable && unavailable.kind !== 'not_found')
			out.push({ label: 'Try again', run: () => handle && retry(handle) });
		if (editor) out.push({ label: 'Close', run: () => editor.closeTab(tab.id, false) });
		if (handle?.deletedAt) out.push({ label: 'Delete forever', run: purgeDoc, danger: true });
		return out;
	});

	const notice = $derived.by(() => {
		const u = unavailable;
		if (!u) return null;
		switch (u.kind) {
			case 'source_missing':
				return {
					headline: `the ${sourceLabel} source isn't available`,
					detail:
						"Check that the drive or folder is connected. This note opens by itself when it's back."
				};
			case 'source_permission':
				return {
					headline: `limestone can't open the ${sourceLabel} source`,
					detail: 'Check that the folder lets Limestone read it, then try again.'
				};
			case 'not_found':
				if (handle?.deletedAt)
					return {
						headline: 'this note was deleted',
						detail: 'Restore puts it back where it was, as you last saw it.'
					};
				return u.held !== null
					? {
							headline: 'this note was deleted',
							detail:
								'Its file was deleted or moved outside Limestone. Restore puts it back as you see it.'
						}
					: {
							headline: "this note's file is gone",
							detail: 'It was deleted or moved outside Limestone.'
						};
			case 'permission':
				return {
					headline: "this note can't be opened",
					detail:
						"You don't have permission to read its file. Check its permissions, then try again."
				};
			case 'locked':
				return {
					headline: 'this note is in use',
					detail: 'Another app is holding its file. Close it there, then try again.'
				};
			case 'invalid_data':
				return {
					headline: "this note isn't readable",
					detail: canRestore
						? "Its file isn't text anymore and may be damaged. Restore replaces it with the last version Limestone saw."
						: "Its file isn't text anymore and may be damaged."
				};
			default:
				return {
					headline: "this note couldn't be opened",
					detail: 'Something went wrong reading its file. Try again in a moment.'
				};
		}
	});

	/* -------------------------------------------------------------------------- */
	/*                                  Problems                                  */
	/* -------------------------------------------------------------------------- */

	let problem = $state.raw<Problem | null>(null);

	const problemActions = $derived.by(() => {
		const out: GoneAction[] = [];
		const retry = problem?.retry;
		if (retry)
			out.push({
				label: 'Retry',
				strong: true,
				run: () => {
					problem = null;
					return retry();
				}
			});
		out.push({ label: 'Dismiss', run: () => (problem = null) });
		return out;
	});

	function reportProblem(e: unknown, fallback: string, retry?: () => unknown): Problem {
		console.error(fallback, e);
		const [title, detail] = splitMessage(fallback);
		problem = {
			title: title.replace(/\.$/, ''),
			detail: [detail, describeError(e, '')].filter(Boolean).join(' ') || null,
			retry: retry && isRetryable(e) ? retry : null
		};
		return problem;
	}

	/* -------------------------------------------------------------------------- */
	/*                                   Saving                                   */
	/* -------------------------------------------------------------------------- */

	let saveTimer: ReturnType<typeof setTimeout> | null = null;
	let saveAttempts = 0;
	// The editor a pending save reads from, so a flush that runs after `instance` is unbound (tab
	// teardown) still gets the text that was typed.
	let pendingEditor: EditorInstance | null = null;
	// what was last written, or what the editor started with. comparing against it means an
	// untouched note isn't written back just because the editor's output differs from the file
	let savedBody: string | null = null;
	// A deleted document must not be resurrected by the flush its own teardown triggers.
	let deleted = false;

	// The write in flight, so a change to the file on disk is not read back over it.
	let saving: Promise<void> | null = null;
	let saveProblem: Problem | null = null;

	const unregisterFlush = registerFlush(() => flushSave());

	function flushSave(
		opts: { body?: string; rebuildFrontmatter?: boolean; dropUnit?: string } = {}
	) {
		if (saveTimer) {
			clearTimeout(saveTimer);
			saveTimer = null;
		}
		// Read here, when the save runs, not on every key: the whole note is serialized to get it.
		const body =
			deleted || unavailable
				? null
				: (opts.body ?? liveBody ?? (instance ?? pendingEditor)?.getSource() ?? null);
		pendingEditor = null;
		// A frontmatter rebuild writes even an unchanged body: the repair is in the part of the file
		// the editor never holds.
		if (
			!handle ||
			body === null ||
			(body === savedBody && !opts.rebuildFrontmatter && !opts.dropUnit)
		)
			return;
		// savedBody moves only once the write lands: setting it earlier would mark a failed save as
		// saved, and the next attempt would be skipped as a no-op
		const write: Promise<void> = handle
			.saveContent(body, opts)
			.then(() => {
				savedBody = body;
				saveAttempts = 0;
				if (saveProblem && problem === saveProblem) problem = null;
				saveProblem = null;
				if (historyOpen && history?.atPresent) void history.load();
			})
			.catch((e) => {
				if (saveAttempts < SAVE_RETRIES && (isRetryable(e) || errorKind(e) === 'permission')) {
					saveAttempts++;
					saveTimer = setTimeout(() => flushSave({ ...opts, body }), SAVE_RETRY_MS);
					return;
				}
				saveAttempts = 0;
				saveProblem = reportProblem(e, "This note couldn't be saved.", () => flushSave());
			})
			.finally(() => {
				if (saving === write) saving = null;
			});
		saving = write;
		return write;
	}

	function scheduleSave() {
		if (liveBody !== null) return;
		pendingEditor = instance ?? pendingEditor;
		if (saveTimer) clearTimeout(saveTimer);
		saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
	}

	/* -------------------------------------------------------------------------- */
	/*                               Outside edits                                */
	/* -------------------------------------------------------------------------- */

	// reloads the note when its file changes on disk (the watcher reports our own writes too). a
	// body that differs from the editor's is re-seeded, which loses the caret and undo history, so
	// an unsaved edit here wins over the file
	$effect(() => {
		const h = handle;
		if (!h) return;
		return onDocChanged(h, () => void (unavailable ? retry(h) : reloadFromDisk(h)));
	});

	/** Whether an edit here is still on its way to disk, so nothing from disk may replace it. */
	function hasUnsavedEdits(): boolean {
		if (saveTimer !== null || saving !== null) return true;
		const live = liveBody ?? instance?.getSource();
		return live !== undefined && savedBody !== null && live !== savedBody;
	}

	async function reloadFromDisk(h: MarkdownHandle) {
		if (deleted || liveBody !== null || hasUnsavedEdits()) return;
		let fromDisk: string;
		try {
			fromDisk = await h.loadContent();
		} catch (e) {
			if (deleted || h !== handle || !instance) return;
			const held = instance.getSource();
			unavailable = { kind: readErrorKind(e), held, fromHistory: false, settled: false };
			return;
		}
		if (deleted || h !== handle || !instance || liveBody !== null || hasUnsavedEdits()) return;
		frontmatterError = h.frontmatterError;
		if (fromDisk === instance.getSource()) return;
		// Marked saved before the re-seed, so the swap cannot schedule a write of what just came in.
		savedBody = fromDisk;
		swapContent(fromDisk, null);
	}

	/* ----------------------- Repairing the frontmatter ------------------------ */

	/**
	 * the header's two fixes for frontmatter that won't parse: keep it as the note's first lines,
	 * or drop it. either way a fresh frontmatter is written, then the file is read back so the
	 * warning clears on what's really on disk
	 */
	let annotationDropped = $state(false);

	async function dropAnnotation(tag: { id: string }) {
		if (tag.id !== ANNOTATION || !handle || !readAnnotation(handle.properties)) return;
		await flushSave({ dropUnit: ANNOTATION_KEY });
		annotationDropped = true;
	}

	async function fixFrontmatter(mode: 'keep' | 'rebuild') {
		const h = handle;
		if (!h || !instance) return;
		const live = instance.getSource();
		const body = mode === 'rebuild' ? MarkdownHandle.stripFence(live) : live;
		// The save takes the body directly rather than waiting on the re-seed to reach the editor.
		setEditorText(body);
		await flushSave({ body, rebuildFrontmatter: true });
		await tick();
		await reloadFromDisk(h);
	}

	/* -------------------------------------------------------------------------- */
	/*                                 The header                                 */
	/* -------------------------------------------------------------------------- */

	const onOpenFolder = (unitId: string, name: string, newTab = false) =>
		openFolder(editor, tab, unitId, name, newTab);
	const back = $derived(backPlace(editor, tab));
	const forward = $derived(forwardPlace(editor, tab));
	const crumbView = $derived(
		!flow && tab.back?.content.type === 'view' ? tab.back.content.view : undefined
	);
	const crumb = $derived(crumbView ? back : undefined);

	const crumbHasMenu = $derived(
		!!crumbView &&
			!crumbView.builtin &&
			!(crumbView.temporary && (!crumbView.unit || crumbView.unit.startsWith('folder:')))
	);
	let crumbMenuOpen = $state(false);
	let crumbMenuEl: HTMLButtonElement | null = $state(null);
	let crumbConfirm = $state(false);
	$effect(() => {
		if (!crumbMenuOpen) crumbConfirm = false;
	});

	function onCrumbMenu(value: string) {
		if (value === 'delete') {
			crumbConfirm = true;
			return;
		}
		crumbMenuOpen = false;
		if (!crumbView || !crumb) return;
		pendingProjectAction.set(crumbView.id, value);
		crumb.go();
	}

	// Persisted on the tab, so a doc reopens with its properties panel as you left it
	let propsOpen = $state(untrack(() => tab.state.props_open ?? true));
	$effect(() => {
		tab.state.props_open = propsOpen;
	});

	/* -------------------------------------------------------------------------- */
	/*                                  History                                   */
	/* -------------------------------------------------------------------------- */

	// History is the tab's too: it reopens docked at the version you left it on, until closed.
	let history = $derived(handle ? new DocHistory(handle) : null);
	let historyOpen = $state(untrack(() => tab.state.history_open ?? false));
	const storedHistoryAt = untrack(
		() => tab.state.history_at as { heads: string[]; time: number } | null | undefined
	);
	let restoredHistoryAt = false;
	$effect(() => {
		tab.state.history_open = historyOpen;
	});
	$effect(() => {
		const h = history;
		const cp = h?.selected;
		tab.state.history_at = h && cp && !h.atPresent ? { heads: [...cp.heads], time: cp.time } : null;
	});

	$effect(() => {
		const h = history;
		if (!historyOpen || !h) {
			untrack(() => h?.reset());
			return;
		}
		if (!loaded) return;
		untrack(() => {
			void Promise.resolve(flushSave())
				.then(() => h.load())
				.then(() => {
					if (restoredHistoryAt || !storedHistoryAt) return;
					restoredHistoryAt = true;
					return h.selectAt(storedHistoryAt.heads, storedHistoryAt.time);
				});
		});
	});

	/* -------------------------- Previewing a version -------------------------- */

	let liveBody: string | null = null;
	let liveSelection: EditorSelection | null = null;
	let previewing = $derived(history?.version != null);
	// The version whose text the editor has actually rendered, so the decoration source never
	// maps a delta onto the wrong document during the swap.
	let shownVersion: HistoryVersion | null = null;
	// the version on its way in, shown once the editor's sourceSwap says its text is in place
	let swappingTo: HistoryVersion | null = null;

	$effect(() => {
		const version = history?.version ?? null;
		const ready = loaded && !!instance;
		untrack(() => {
			if (!ready) return;
			if (version) {
				if (liveBody === null) {
					liveBody = instance?.getSource() ?? editorText.text;
					liveSelection = instance?.getSelection() ?? null;
				}
				swapContent(version.text, version);
				return;
			}
			if (liveBody === null) return;
			swapContent(liveBody, null);
			liveBody = null;
			const selection = liveSelection;
			liveSelection = null;
			const h = handle;
			void tick().then(async () => {
				if (selection) await instance?.setSelection(selection);
				if (h) await reloadFromDisk(h);
			});
		});
	});

	/** The element that scrolls the document: aragonite's own root, or in flow mode the page's. */
	function scroller(): HTMLElement | null {
		if (!flow) return scrollEl;
		let el = wrapperEl?.parentElement ?? null;
		while (el && el !== document.body) {
			const overflow = getComputedStyle(el).overflowY;
			if (overflow === 'auto' || overflow === 'scroll') return el;
			el = el.parentElement;
		}
		return null;
	}

	// A source swap re-seeds the editor from height estimates, which would land the reader
	// somewhere else on every slider step, so the offset is put back once the swap has rendered.
	function swapContent(next: string, shown: HistoryVersion | null) {
		const el = scroller();
		const top = el?.scrollTop ?? 0;
		swappingTo = shown;
		const swaps = setEditorText(next);
		void tick().then(() => {
			if (el) {
				el.scrollTop = top;
				requestAnimationFrame(() => (el.scrollTop = top));
			}
			// the text the editor already shows, so it has nothing to swap and no sourceSwap comes
			if (!swaps) {
				shownVersion = shown;
				decorations?.invalidate();
			}
		});
	}

	async function restoreVersion() {
		const version = history?.version;
		if (!version || !handle) return;
		liveBody = null;
		liveSelection = null;
		const write = flushSave({ body: version.text });
		historyOpen = false;
		await write;
	}

	/* --------------------- Marking what a version changed --------------------- */

	let decorations: DecorationSourceHandle | null = null;

	$effect(() => {
		const inst = instance;
		const h = history;
		if (!inst || !h) return;
		const source = untrack(() =>
			inst.getDecorations().addSource({
				name: 'history',
				provide: (doc) => {
					const v = h.version;
					return v && v === shownVersion ? historyDecorations(doc, v.delta) : [];
				}
			})
		);
		decorations = source;
		const offSwap = inst.getEvents().on('sourceSwap', () => {
			shownVersion = swappingTo;
			source.invalidate();
		});
		return () => {
			offSwap();
			if (decorations === source) decorations = null;
			untrack(() => source.dispose());
		};
	});

	/* -------------------------------------------------------------------------- */
	/*                          Tags written in the text                          */
	/* -------------------------------------------------------------------------- */

	// shown read-only in the header's tag row
	let textTags = $state<BodyTag[]>([]);
	// clicking the same text tag again goes on to the next place it's written
	const nextTagPlace = createTagStepper();

	$effect(() => {
		const inst = instance;
		if (!inst || !loaded) return;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const cancel = () => {
			if (timer) clearTimeout(timer);
			timer = null;
		};
		const read = () => {
			cancel();
			untrack(() => (textTags = bodyTags(inst.getSource())));
		};
		read();
		const events = inst.getEvents();
		const offEdit = events.on('edit', () => {
			cancel();
			timer = setTimeout(read, TAG_READ_DELAY_MS);
		});
		// a swap rereads them at once, so a different text never shows the old one's tags
		const offSwap = events.on('sourceSwap', read);
		return () => {
			cancel();
			offEdit();
			offSwap();
		};
	});

	function findTextTag(slug: string): void {
		const place = nextTagPlace(textTags, slug);
		if (place) void instance?.getRects().navigateTo(place.path, place.end);
	}

	async function removeTextTag(slug: string): Promise<void> {
		if (!instance) return;
		const body = await invoke<string | null>('strip_body_tag', {
			body: instance.getSource(),
			slug
		});
		if (body === null) return;
		setEditorText(body);
		await flushSave({ body });
	}

	/* -------------------------------------------------------------------------- */
	/*                            Zoom, mode and font                             */
	/* -------------------------------------------------------------------------- */

	let zoom = $state(
		untrack(() => tab.state.zoom ?? settings.get<number>('editor.font_size') ?? 16)
	);

	// The mode and font are global, not the tab's: every open document follows the setting as it
	// changes.
	let mode = $derived<PresentationMode>(
		readOnly || previewing || unavailable?.settled
			? 'reading'
			: settings.get('editor.mode') === 'source'
				? 'source'
				: 'live'
	);
	let font = $derived(settings.get<string>('editor.font') ?? 'sans-serif');

	function setZoom(next: number) {
		zoom = Math.max(10, Math.min(40, next));
		tab.state.zoom = zoom;
	}

	function onKeydown(e: KeyboardEvent) {
		// The same match the window handler stands down on, so the two cannot disagree.
		const shortcut = appEditorShortcut(e);
		if (!shortcut) return;
		// The hero's title input sits inside the editor's header, so without this, typing a rename
		// would flip the mode. Blocks are contenteditable, not form fields, so they are unaffected.
		if ((e.target as HTMLElement | null)?.closest('input, textarea, select')) return;
		e.preventDefault();
		setZoom(shortcut === 'zoom-in' ? zoom + 1 : zoom - 1);
	}

	/* -------------------------------------------------------------------------- */
	/*                            Wiring up the editor                            */
	/* -------------------------------------------------------------------------- */

	/* ----------------------------- Keys and menus ----------------------------- */

	// lets the app's window handler ask this editor which keys it takes
	$effect(() => {
		if (instance) return registerDocumentEditor(instance);
	});

	// the menus that pop up as you type (note links, tags). they read the vault on each keystroke,
	// so a tab that swaps its note keeps the same menus
	$effect(() => {
		const inst = instance;
		if (!inst) return;
		const menus = inst.getInlineMenus();
		const sources = untrack(() => [
			menus.addSource(
				noteLinkMenu({
					vault: () => (handle ? { id: handle.source.id, path: handle.source.path } : null),
					currentId: () => handle?.id ?? null,
					currentText: () => inst.getSource()
				})
			),
			menus.addSource(tagMenu())
		]);
		return () => sources.forEach((s) => s.dispose());
	});

	/* -------------------------- Events and scrolling -------------------------- */

	/**
	 * how tall the header above the blocks is. the scroll position is saved relative to it, not as a
	 * raw `scrollTop`: the header can come back shorter than the reader left it (the properties panel
	 * loads late), and the editor already corrects for it growing, so a raw offset would be corrected
	 * twice and land the reader a header too low
	 */
	let blocksTop = 0;

	let restored = false;

	$effect(() => {
		if (!instance || !loaded) return;
		restored = false;
		// Untracked: serializing reads the document, so tracking it would re-run this whole block
		// (listeners, restore and all) on every keystroke.
		savedBody = untrack(() => instance?.getSource() ?? null);
		const events = instance.getEvents();
		// any edit commits the paste ledger, not just the paste's own. so an unrelated edit landing
		// between an image's import and its insertion clears it, which errs toward leaving a stray
		// file behind rather than deleting one the note still points at
		const offEdit = events.on('edit', () => {
			pasteImports.commit();
			scheduleSave();
		});
		const offSelection = events.on('selectionChange', (selection) => {
			if (restored && selection) tab.state.selection = structuredClone(selection);
		});
		const offError = events.on('error', (err) => {
			console.error('[editor]', err.origin, err.error, err.context);
			// A clipboard failure that isn't our own import error means the pasted markdown never
			// made it in, so any file imported for it is now sitting in the source unreferenced.
			if (err.origin === 'clipboard' && !pasteImports.isOwnFailure(err.error)) {
				void pasteImports.release();
			}
		});

		const el = wrapperEl?.querySelector<HTMLElement>('.editor') ?? null;
		scrollEl = el;
		blocksTop = measureBlocksTop(el);
		const onScroll = () => {
			if (restored && el) tab.state.scrollTopBlocks = el.scrollTop - blocksTop;
		};
		el?.addEventListener('scroll', onScroll, { passive: true });
		// Re-measured on header resize rather than on every scroll event of a long document.
		const headerResize = new ResizeObserver(() => (blocksTop = measureBlocksTop(el)));
		const headerEl = el?.querySelector(':scope > .editor-header');
		if (headerEl) headerResize.observe(headerEl);

		untrack(() => void restore());

		return () => {
			offEdit();
			offSelection();
			offError();
			headerResize.disconnect();
			el?.removeEventListener('scroll', onScroll);
		};
	});

	// takes the scroller rather than reading `scrollEl`, since the effect above sets that state and
	// measures in the same pass, and reading it back there would re-run the effect
	function measureBlocksTop(scroller: HTMLElement | null): number {
		// `:scope >` matters: lists and tables have their own inner `.block-list`, and matching one
		// of those would measure a block instead of the header.
		const list = scroller?.querySelector(':scope > .block-list');
		if (!list || !scroller) return 0;
		return (
			list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
		);
	}

	/* ------------------------ Putting the reader back ------------------------- */

	/** The selection stored on the tab, or null if it has nothing this editor could place. */
	function rememberedSelection(): EditorSelection | null {
		const stored = $state.snapshot(tab.state.selection) as Partial<EditorSelection> | undefined;
		if (!stored?.anchor || !stored.focus) return null;
		return Array.isArray(stored.anchor.path) && Array.isArray(stored.focus.path)
			? (stored as EditorSelection)
			: null;
	}

	/** Whether the reader is mid-word in a field that is not a block of this document. */
	function typingElsewhere(): boolean {
		const active = document.activeElement;
		if (!(active instanceof HTMLElement)) return false;
		if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return true;
		return active.isContentEditable && !scrollEl?.contains(active);
	}

	export async function focusCaret() {
		const selection = rememberedSelection();
		// Restoring can fail (a file edited outside the app may no longer have the block that
		// selection names), and setSelection reports that by returning false rather than throwing.
		const placed = selection ? await instance?.setSelection(selection) : false;
		// It also returns false in cases where the caret did land, so ask the editor before giving
		// up. An open document has to be typable, and focusing the root leaves no caret, hence last.
		const hasCaret = placed || (!!selection && instance?.getSelection() != null);
		if (!hasCaret && !(await instance?.setSelection(DOCUMENT_START))) scrollEl?.focus();
	}

	function focusStart() {
		void instance?.setSelection(DOCUMENT_START);
	}

	async function restore() {
		// the old editor's `cursorPos`/`scrollTop` tab keys are ignored: they measure a flat
		// character offset and a scroller with the header outside it, and neither exists here.
		// placing a caret focuses the note, so a reader typing elsewhere (quick search, a title
		// field) keeps their field, and the remembered caret stays on the tab for the next open

		// A fresh note wants its name first: the title takes focus, not the body
		if (handle?.isNew && !flow) {
			const title = wrapperEl?.querySelector<HTMLInputElement>('.title-input');
			if (title) {
				title.focus();
				title.select();
				restored = true;
				return;
			}
		}
		// Opened from a heading link: land on the heading, not where the note was left. A heading
		// that's gone falls through, so the note just opens as usual.
		const heading = tab.state[OPEN_AT_HEADING];
		if (typeof heading === 'string') {
			delete tab.state[OPEN_AT_HEADING];
			if (await jumpToHeading(heading)) {
				restored = true;
				return;
			}
		}
		// A flow host (the journal) owns the scroll, and placing a caret scrolls it into view: the
		// reader switching day would be yanked to wherever that document's caret last was. The
		// remembered caret stays on the tab for when it's opened on its own.
		const inactivePane = !!editor?.session && editor.session.active !== editor;
		if (!typingElsewhere() && !flow && !inactivePane) await focusCaret();
		if (typeof tab.state.scrollTopBlocks === 'number' && scrollEl) {
			blocksTop = measureBlocksTop(scrollEl);
			scrollEl.scrollTop = tab.state.scrollTopBlocks + blocksTop;
		}
		// Last: persisting mid-restore would save values the restore is about to overwrite.
		restored = true;
	}

	/**
	 * places the caret from a point on screen. DocFace uses it for clicks on blank page space the
	 * editor never sees, and the editor decides where the caret lands
	 */
	export function placeCaretAtPoint(x: number, y: number): boolean {
		return instance?.placeCaretAtPoint(x, y) ?? false;
	}

	/* -------------------------------------------------------------------------- */
	/*                              Links and images                              */
	/* -------------------------------------------------------------------------- */

	function decodeDestination(url: string): string {
		try {
			return decodeURIComponent(url);
		} catch {
			return url;
		}
	}

	/* ---------------------------- Following links ----------------------------- */

	function onLinkActivate(url: string, event: MouseEvent) {
		event.preventDefault();
		if (/^https?:/i.test(url)) {
			void openUrl(url);
			return;
		}
		if (HAS_SCHEME.test(url) || !handle) return;
		const clean = decodeDestination(url).replace(/\\/g, '/');
		if (!/\.md$/i.test(clean)) return;
		const dir = handle.relPath.includes('/') ? handle.relPath.replace(/\/[^/]*$/, '') : '';
		const target = clean.startsWith('.') ? joinRel(dir, clean) : clean.replace(/^\//, '');
		void openWikiLink(target, undefined, false, opensNewTab(event.ctrlKey || event.metaKey));
	}

	async function openWikiLink(
		target: string,
		heading?: string,
		side = false,
		newTab = false
	): Promise<void> {
		if (!handle || !editor) return;
		const from = { editor, tab, id: handle.id, title: handle.title, source: handle.source };
		const where = await followWikiLink(from, target, { heading, side, newTab });
		// this note is already open here and won't reopen, so its heading is jumped to in place
		if (where === 'here' && heading) void jumpToHeading(heading);
	}

	async function openTagView(slug: string, side = false, newTab = false): Promise<void> {
		if (!editor) return;
		await followTag({ editor, tab, title: handle?.title ?? slug }, slug, { side, newTab });
	}

	// Puts the caret on the heading the link names; false if the note has no such heading
	async function jumpToHeading(heading: string): Promise<boolean> {
		const inst = instance;
		const found = inst ? findHeading(inst.getSource(), heading) : null;
		if (!found) return false;
		await inst!.getRects().navigateTo(found.path);
		return true;
	}

	function opensNewTab(modified: boolean): boolean {
		return mode === 'live' && modified;
	}

	// opens what a link or tag clicked in the note points to (followLinks handles citations)
	function onActivate({ kind, target, fragment, side, newTab }: ActivateDetail): void {
		const inNewTab = opensNewTab(!!newTab);
		if (kind === 'wikilink' && target) void openWikiLink(target, fragment, side, inNewTab);
		else if (kind === 'wikilink' && fragment) void jumpToHeading(fragment);
		else if (kind === 'tag') void openTagView(target, side, inNewTab);
	}

	/* ----------------------------- Showing images ----------------------------- */

	function resolveImageUrl(target: string): string {
		// Anything that already has a scheme is the editor's to judge; rewriting it would turn a
		// URL limestone does not own (`appasset:`) into a path.
		if (!handle || HAS_SCHEME.test(target)) return target;
		// The destination arrives as written, escapes included; the file system wants the name.
		const clean = decodeDestination(target)
			.replace(/\\/g, '/')
			.replace(/^\.?\//, '');
		if (!isImageTarget(clean)) return target;
		const loc = handle.source.asset_location.replace(/^\/+|\/+$/g, '');
		const rel = clean.includes('/') || !loc ? clean : `${loc}/${clean}`;
		return convertFileSrc(`${handle.source.path}/${rel}`);
	}

	/* ----------------------------- Pasting images ----------------------------- */

	// the files a paste imported, until an edit commits them. anything still uncommitted when the tab
	// closes is left on disk on purpose: a tab closing mid-paste can't tell an insertion that failed
	// from one whose markdown already landed
	const pasteImports = createPasteImportLedger({
		deleteAsset: async (relPath) => {
			if (handle) await deleteSourceAsset(handle.source.id, relPath);
		}
	});

	async function onPasteImage(image: PastedImage): Promise<string | null> {
		if (!handle) return null;
		let relPath: string;
		try {
			relPath = await importSourceAssetBytes(
				handle.source.id,
				await image.blob.arrayBuffer(),
				MIME_EXTS[image.mimeType] ?? 'png'
			);
		} catch (e) {
			// The editor reports this on the same `clipboard` error channel as a failed insertion,
			// and the paste's other images still land, so the error handler must not delete on it.
			pasteImports.markOwnFailure(e);
			reportProblem(e, "The image couldn't be added.");
			throw e;
		}
		pasteImports.record(relPath);
		return `![](${encodeDestination(relPath)})`;
	}

	/* -------------------------------------------------------------------------- */
	/*                             Deleting the note                              */
	/* -------------------------------------------------------------------------- */

	async function deleteDoc() {
		if (!handle) return;
		const h = handle;
		const ed = editor;
		const go = back;
		const body = instance?.getSource() ?? editorText.text;
		if (saveTimer) {
			clearTimeout(saveTimer);
			saveTimer = null;
		}
		pendingEditor = null;
		// Set before the delete, not after: a save flushing while the delete is in flight reads the
		// editor's live text and would write the file back after the backend removed it.
		deleted = true;
		try {
			const kept = await h.delete(body);
			if (go) {
				go.go();
				tab.forward.length = 0;
			} else ed?.closeTab(tab.id, false);
			if (kept) undoHint.show('Deleted', () => undoDelete(h, ed, body));
		} catch (e) {
			deleted = false;
			reportProblem(e, "This note couldn't be deleted.", deleteDoc);
		}
	}

	async function undoDelete(h: MarkdownHandle, ed: EditorStateModel | undefined, body: string) {
		try {
			await h.restore(body, false);
			ed?.openDoc(h);
		} catch (e) {
			reportError(e, "This note couldn't be restored.", () => undoDelete(h, ed, body));
		}
	}

	async function purgeDoc() {
		const h = handle;
		if (!h) return;
		try {
			await h.purge();
			editor?.closeTab(tab.id, false);
		} catch (e) {
			reportProblem(e, "This note couldn't be deleted.", purgeDoc);
		}
	}

	/* -------------------------------------------------------------------------- */
	/*                            When the tab closes                             */
	/* -------------------------------------------------------------------------- */

	onDestroy(() => {
		unregisterFlush();
		flushSave();
		const selection = restored ? instance?.getSelection() : null;
		if (selection) tab.state.selection = structuredClone(selection);
	});
</script>

<!-- ------------------ Snippets that make up the header ------------------- -->

<!-- an annotation note's body is just its comment, so the passage it marks shows above it -->
{#snippet annotationPassage()}
	{@const annotation = handle && !annotationDropped && readAnnotation(handle.properties)}
	{#if annotation}
		<div class="annotation-passage">
			<div class="card" style:--ann={annotationRgb(annotation)}>
				<span class="bar"></span>
				<div class="marked">
					<AnnotationPdfLink noteId={handle.id} properties={handle.properties} {editor} />
					<AnnotationPassage {annotation} lead />
				</div>
			</div>
		</div>
	{/if}
{/snippet}

{#snippet documentHeader()}
	{#if handle}
		<DocumentHero
			{handle}
			onDelete={deleteDoc}
			onDuplicated={(d) => editor?.openDoc(d)}
			{loaded}
			{frontmatterError}
			onFrontmatterFix={fixFrontmatter}
			bind:propsOpen
			bind:historyOpen
			back={crumb ? undefined : back}
			{forward}
			{onOpenFolder}
			{showOpenFolder}
			{textTags}
			onTextTag={findTextTag}
			onRemoveTextTag={removeTextTag}
			onUntag={dropAnnotation}
			onEnter={focusStart}
			onError={reportProblem}
		/>
		{@render docNotices()}
		{@render annotationPassage()}
	{/if}
{/snippet}

{#snippet docNotices()}
	<DocNotices {notice} {unavailable} {problem} {goneActions} {restoreNote} {problemActions} />
{/snippet}

<!-- ----------------------------- The editor ------------------------------ -->

<!-- The zoom and fonts are aragonite's own type-scale root and faces, so they inherit into the
	 editor from here. Code keeps the app's monospace whatever face the document wears. The px unit
	 is load-bearing: a bare number makes the font-size rule it feeds invalid. -->
<div
	class="doc-editor"
	class:flow
	class:history-open={historyOpen}
	data-source-id={handle?.source.id}
	bind:this={wrapperEl}
	{@attach followLinks(() => editor, onActivate)}
	style="--editor-font-size: {zoom}px; --font-editor: {font}; --font-code: var(--font-mono)"
	onkeydowncapture={onKeydown}
	role="presentation"
>
	{#if crumb && crumbView && handle}
		<div class="crumb-bar">
			<BarCover view={crumbView} />
			<button class="crumb-root" type="button" onclick={crumb.go}>
				<span class="crumb-mark">
					{#if crumb.emoji}{crumb.emoji}{:else}<crumb.icon size={16} strokeWidth={1.75} />{/if}
				</span>
				<span class="crumb-text">{crumb.label}</span>
			</button>
			<span class="crumbs">
				<ChevronRight size={15} strokeWidth={2} />
				<span class="crumb-text current">{handle.title}</span>
			</span>
			{#if crumbHasMenu}
				<button
					class="crumb-more"
					type="button"
					aria-label="More"
					bind:this={crumbMenuEl}
					onclick={() => (crumbMenuOpen = !crumbMenuOpen)}
				>
					<EllipsisVertical size={16} />
				</button>
				<Menu
					bind:open={crumbMenuOpen}
					anchor={crumbMenuEl}
					items={projectMenuItems(crumbView, crumbConfirm)}
					onSelect={onCrumbMenu}
					minWidth={170}
				/>
			{/if}
		</div>
	{/if}
	{#if flow && handle}
		<DocumentHero
			{handle}
			onDelete={deleteDoc}
			onDuplicated={(d) => editor?.openDoc(d)}
			{loaded}
			{frontmatterError}
			onFrontmatterFix={fixFrontmatter}
			bind:propsOpen
			bind:historyOpen
			{back}
			{forward}
			{onOpenFolder}
			{showOpenFolder}
			{textTags}
			onTextTag={findTextTag}
			onRemoveTextTag={removeTextTag}
			onUntag={dropAnnotation}
			onEnter={focusStart}
			onError={reportProblem}
		/>
		{@render docNotices()}
		{@render annotationPassage()}
	{/if}
	{#if unavailable && unavailable.held === null}
		<div class="unavailable" class:flow>
			{#if !flow}{@render documentHeader()}{/if}
			{#if notice}
				<GonePage
					headline={notice.headline}
					detail={notice.detail}
					actions={goneActions}
					note={restoreNote}
				/>
			{/if}
		</div>
	{:else if loaded}
		<Editor
			bind:this={instance}
			source={editorText.text}
			scrollMode={flow ? 'host' : 'self'}
			header={flow ? undefined : documentHeader}
			theme={currentThemeType()}
			presentationMode={mode}
			linkClick="plain"
			selectionToolbar={mode === 'live'}
			blockDragHandles={true}
			searchBarAnchor={flow ? findBarAnchor : undefined}
			plugins={EDITOR_PLUGINS}
			{resolveImageUrl}
			{onLinkActivate}
			{onPasteImage}
		/>
	{/if}
	{#if !flow}
		<ScrollThumb scroller={scrollEl} top={THUMB_TOP_PX} />
	{/if}
	{#if historyOpen && history}
		<div class="history-dock" use:portal={flow ? dockTarget : null}>
			<HistoryPanel {history} onRestore={restoreVersion} onClose={() => (historyOpen = false)} />
		</div>
	{/if}
</div>

<style>
	/* ---------------------- An annotation note's passage ---------------------- */

	/* the passage above an annotation note's comment, styled like a citation card */
	.annotation-passage {
		max-width: var(--page-max-width, 1200px);
		box-sizing: border-box;
		margin: -16px auto 8px;
		padding: 0 24px;
		font-size: var(--editor-font-size);
	}

	.annotation-passage .card {
		display: flex;
		gap: 12px;
		padding: 12px 14px 12px 12px;
		border-radius: 8px;
		background: var(--chip-bg);
	}

	.annotation-passage .bar {
		flex-shrink: 0;
		width: 3px;
		border-radius: 2px;
		background: rgb(var(--ann));
	}

	.annotation-passage .marked {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
	}

	/* ---------------------- When the note can't be read ----------------------- */

	.unavailable {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		overflow-y: auto;
	}

	.unavailable.flow {
		min-height: 320px;
	}

	.unavailable :global(.doc-hero) {
		padding-top: 1rem;
	}

	/* ------------------ The wrapper, and the header in flow ------------------- */

	.doc-editor {
		position: relative;
		display: flex;
		flex-direction: column;
		width: 100%;
		height: 100%;
	}

	.doc-editor.flow {
		display: block;
		height: auto;
	}

	.crumb-bar {
		position: relative;
		display: flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
		box-sizing: content-box;
		height: 32px;
		padding: 11px 24px;
		background: var(--color-surface);
		border-bottom: 1px solid var(--color-bg);
		font-family: var(--font-ui);
		white-space: nowrap;
	}

	.crumb-root,
	.crumbs,
	.crumb-more {
		position: relative;
	}

	.crumb-more {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 32px;
		height: 32px;
		margin-left: auto;
		padding: 0;
		border: none;
		border-radius: 8px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.crumb-more:hover {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	.crumb-root {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-width: 0;
		margin-left: -5px;
		padding: 0;
		border: none;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.crumb-root:hover {
		color: var(--color-text-primary);
	}

	.crumb-mark {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 24px;
		height: 24px;
		font-size: 16px;
		line-height: 1;
		color: var(--color-text-primary);
	}

	.crumb-mark :global(svg) {
		color: var(--color-ui-dulled);
	}

	.crumb-text {
		overflow: hidden;
		text-overflow: ellipsis;
		font-family: var(--font-ui);
		font-size: 16px;
		font-weight: 600;
		line-height: 1.2;
		letter-spacing: -0.01em;
	}

	.crumbs {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		min-width: 0;
		overflow: hidden;
	}

	.crumbs :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-dulled);
	}

	.crumb-text.current {
		padding: 0 3px;
		color: var(--color-text-primary);
	}

	/* In flow the host spaces entries itself, so the hero drops its top room and sits a step
	   tighter below. Dropped, not pulled up: the hero is positioned, so an overhang would sit
	   on the host's header and take its clicks. A back card keeps the room for its row. */
	.doc-editor.flow :global(.hero-inner) {
		margin-top: -6px;
		padding-top: 0;
		padding-bottom: 16px;
	}

	.doc-editor.flow :global(.hero-inner:has(> .back-slot)) {
		padding-top: 34px;
	}

	/* -------------------------- aragonite's scroller -------------------------- */

	/* The app pane already draws the frame, and the native scrollbar would double up with
	   ScrollThumb. The padding stays: it is the document's only margin once the page column
	   stops centring, and it keeps the hero off the top edge. Selected through the wrapper
	   because a bare `.editor` rule loses to the editor component's own scoped one. */
	.doc-editor :global(.editor) {
		border: none;
		border-radius: 0;
		scrollbar-width: none;
	}

	.doc-editor :global(.editor::-webkit-scrollbar) {
		display: none;
	}

	.doc-editor :global(.search-bar:not(.invalid):focus-within) {
		border-color: var(--color-border);
		box-shadow: var(--menu-shadow);
	}

	/* -------------------- History: the dock and its marks --------------------- */

	/* Docked over the document like the app's menus, so the last lines get room to scroll
	   clear of it. A flow host hands over a dock target in its own pane; without one the dock
	   falls back to the window. */
	.history-dock {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 18px;
		z-index: 5;
		display: flex;
		justify-content: center;
		padding: 0 24px;
		pointer-events: none;
	}

	.history-dock > :global(*) {
		pointer-events: auto;
	}

	.doc-editor.flow .history-dock {
		position: fixed;
	}

	.doc-editor.history-open > :global(.editor > .block-list) {
		padding-bottom: 160px;
	}

	.doc-editor :global(.hist-ins) {
		background: var(--accent-a22);
		border-radius: 2px;
	}

	.doc-editor :global(.hist-block) {
		box-shadow: inset 3px 0 0 var(--color-accent);
	}
</style>
