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
	 * In flow (a view page showing the note, like the document face) the page scrolls, not the editor, and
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
	import type { EditorInstance, PastedImage, PresentationMode } from '@voithos-labs/aragonite';
	import '@voithos-labs/aragonite/styles/editor-theme.css';
	// yes you must load editor-tokens.css after aragonite's editor-theme.css
	import './editor-tokens.css';
	import { EDITOR_PLUGINS, EDITOR_SYNTAX, logPluginError } from './editor-plugins';
	import { noteEditor } from './note-editor-plugin';
	import { avatarHue } from '#lib/util/avatarHue.js';
	import ScrollMarks, { type ScrollMark, type ScrollSection } from '../ui/ScrollMarks.svelte';
	import { changesIn, historyNames, placeChanges } from './history-marks';
	import { ARRIVED, liveCarets } from './live-carets';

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
	import { onDocChanged, onSelfWrite, onSourceReconciled, sourceName } from '#lib/models/Source.js';
	import {
		deleteSourceAsset,
		importSourceAssetBytes,
		MIME_EXTS,
		encodeDestination
	} from '#lib/services/assets.js';
	import {
		afterHistory,
		historyGen,
		historyText,
		isBehind,
		lastHistoryText,
		registerLiveBody
	} from '#lib/services/history.js';
	import { sitDown, type Seated } from '#lib/services/together.js';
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
	import { findHeading, noteHeadings, type NoteHeading } from './note-links';
	import { bodyTags, createTagStepper, type BodyTag } from './body-tags';
	import { isImageTarget } from './image-embeds';
	import { createPasteImportLedger } from './paste-imports';
	import { backPlace, forwardPlace, openFolder } from './tabPlaces.js';

	// components
	import GonePage from '../pages/GonePage.svelte';
	import AnnotationPdfLink from '../pdf/AnnotationPdfLink.svelte';
	import AnnotationPassage from '../pdf/AnnotationPassage.svelte';
	import { annotationRgb } from '../pdf/colors.js';
	import { type GoneAction } from '../pages/GoneActions.svelte';
	import { edgeColumn } from '#lib/focus.js';
	import DocumentHero from './DocumentHero.svelte';
	import { pageStyles } from '#lib/services/pageStyle.svelte.js';
	import DocNotices from './DocNotices.svelte';
	import ScrollThumb from '../ui/ScrollThumb.svelte';
	import HistoryPanel from './HistoryPanel.svelte';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { describeShareError, leaveShare } from '#lib/services/cloud.js';
	import { askLeaveNote } from '#lib/views/confirm.svelte.js';

	/* -------------------------------------------------------------------------- */
	/*                         Props, types and constants                         */
	/* -------------------------------------------------------------------------- */

	// props
	let {
		tab,
		settings,
		editor,
		flow = false,
		showSync = false,
		readOnly = false,
		findBarAnchor,
		dockTarget,
		showOpenFolder = true,
		autofocus = false,
		barHeader = false,
		metaHost,
		todayHost,
		titleMarks,
		findBar = true,
		formatBar = true,
		bare = false,
		placeholder,
		onHistory,
		onDeleted,
		onRestored
	}: {
		tab: TabState;
		settings: SettingsState;
		editor?: EditorStateModel;
		flow?: boolean;
		showSync?: boolean;
		/** Renders the document without a caret, for a history entry or anything else not to edit. */
		readOnly?: boolean;
		/** Where the editor should draw its find bar, for a page that scrolls the document itself. */
		findBarAnchor?: HTMLElement | null;
		/** Where a flow host wants mode bars docked: an element in its pane's positioning context. */
		dockTarget?: HTMLElement | null;
		showOpenFolder?: boolean;
		autofocus?: boolean | 'title';
		barHeader?: boolean;
		metaHost?: HTMLElement | null;
		todayHost?: { el: HTMLElement; onChange: () => void } | null;
		titleMarks?: number[];
		findBar?: boolean;
		formatBar?: boolean;
		bare?: boolean;
		placeholder?: string;
		onHistory?: () => void;
		onDeleted?: () => void;
		onRestored?: (doc: MarkdownHandle) => void;
	} = $props();

	// types
	type Unavailable = {
		kind: ReadErrorKind;
		held: string | null;
		fromHistory: boolean;
		settled: boolean;
	};
	type Problem = { title: string; detail: string | null; retry: (() => unknown) | null };
	/** A selection as it's kept on the tab: positions in the note's text. */
	type SavedSelection = { anchor: number; head: number };

	// constants
	const SAVE_DEBOUNCE_MS = 250;
	const SAVE_RETRY_MS = 500;
	const SAVE_RETRIES = 3;
	// how long typing pauses before the tags are reread, since each read walks the whole note
	const TAG_READ_DELAY_MS = 300;
	// the scroll thumb's track starts level with the note's title, not at the scroller's top
	const THUMB_TOP_PX = 34;
	const DOCUMENT_START = 0;
	const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

	// the editor and its elements
	let instance = $state<EditorInstance>();
	let wrapperEl = $state<HTMLDivElement | null>(null);
	// aragonite's own root element, which scrolls the note outside flow. it's read from the editor
	// once it mounts, and it's $state so ScrollThumb can take it as a prop
	let scrollEl = $state<HTMLElement | null>(null);

	/* -------------------------------------------------------------------------- */
	/*                              Loading the note                              */
	/* -------------------------------------------------------------------------- */

	let handle = $derived(tab?.handle);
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
	 * hands the editor a text, and says whether it differs from what's shown, in which case the
	 * editor loads it and says so with a `load` event
	 */
	function setEditorText(next: string): boolean {
		const swaps = next !== (instance?.doc.text ?? editorText.text);
		editorText = { text: next };
		return swaps;
	}

	let engaged = untrack(() => !readOnly);
	$effect(() => {
		const h = handle;
		if (readOnly || engaged || !loaded || !h) return;
		engaged = true;
		void h.engage(untrack(() => instance?.doc.text ?? editorText.text)).catch(() => {});
	});

	async function readBody(h: MarkdownHandle): Promise<string> {
		let gen = historyGen(h.id);
		let body = await h.loadContent(!engaged);
		while (gen !== historyGen(h.id)) {
			gen = historyGen(h.id);
			body = await historyText(h).catch(() => body);
		}
		return (await isBehind(h, body)) ? historyText(h) : body;
	}

	async function open(h: MarkdownHandle) {
		let c = '';
		const styled = pageStyles.load(h).catch((e) => console.error('page style failed', e));
		try {
			c = await readBody(h).catch(async (e) => {
				const moved =
					readErrorKind(e) === 'not_found' && (await h.refreshPath().catch(() => false));
				if (!moved) throw e;
				return readBody(h);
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
		await styled;
		if (h !== handle) return;
		had.push(c);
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

	const mayRestore = $derived(
		!handle ||
			(unavailable?.kind === 'not_found'
				? cloudStatus.canDelete(handle.source.id, handle.relPath)
				: cloudStatus.canEdit(handle.source.id, handle.relPath, handle.id))
	);
	const canRestore = $derived(
		!!unavailable &&
			canRestoreKind(unavailable.kind) &&
			mayRestore &&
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
			c = await readBody(h);
		} catch (e) {
			if (h !== handle || !unavailable) return;
			const settling = settle && !unavailable.settled && unavailable.held !== null;
			unavailable = {
				...unavailable,
				kind: readErrorKind(e),
				held: settling ? (instance?.doc.text ?? unavailable.held) : unavailable.held,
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
		const live = instance.doc.text;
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
				if (text !== instance.doc.text) swapContent(text, null);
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
		if (handle?.deletedAt && !cloudStatus.guest(handle.source.id))
			out.push({ label: 'Delete forever', run: purgeDoc, danger: true });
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
				if (!mayRestore)
					return {
						headline: 'this note was deleted',
						detail: 'Someone who can edit its folder can bring it back.'
					};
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
				: (opts.body ?? liveBody ?? shownBody(instance ?? pendingEditor));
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
		had.push(body);
		const swaps = remoteSwaps;
		const write: Promise<void> = handle
			.saveContent(body, opts)
			.then(() => {
				savedBody = body;
				if (swaps !== remoteSwaps) scheduleSave();
				saveAttempts = 0;
				if (saveProblem && problem === saveProblem) problem = null;
				saveProblem = null;
				if (historyOpen && history?.atPresent) void history.load();
			})
			.catch((e) => {
				if (saveAttempts < SAVE_RETRIES && (isRetryable(e) || errorKind(e) === 'permission')) {
					saveAttempts++;
					// read again, since something may have been typed or come in by then
					const again = () => flushSave({ ...opts, body: liveBody ?? shownBody(instance) ?? body });
					saveTimer = setTimeout(again, SAVE_RETRY_MS);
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
		const reload = (outside = false) => void (unavailable ? retry(h) : reloadFromDisk(h, outside));
		const offDisk = onDocChanged(h, () => reload(true));
		const offSelf = onSelfWrite((sourceId, relPath) => {
			if (sourceId === h.source.id && relPath === h.relPath) reload();
		});
		return () => {
			offDisk();
			offSelf();
		};
	});

	let landing: string | null = null;

	function bringIn(text: string) {
		const from = landing ?? instance?.doc.text;
		if (instance && from !== undefined && !swappingTo && !remoteSwap) {
			if (from === text || (text === '' && from === '\n')) return;
			landing = text;
			try {
				instance.applyChanges([{ from: 0, to: from.length, insert: text }], { origin: ARRIVED });
				return;
			} catch (e) {
				console.error('taking in a change failed', e);
				landing = null;
			}
		}
		const shown = instance?.doc.text;
		remoteSwap = shown === undefined || shown === text ? null : { from: shown, to: text };
		swapContent(text, null);
	}

	const had: string[] = [];
	let remoteSwaps = 0;
	let remoteSwap: { from: string; to: string } | null = null;

	function shownBody(editor: EditorInstance | null | undefined): string | null {
		if (landing !== null) return landing;
		const shown = editor?.doc.text ?? null;
		if (remoteSwap && shown === remoteSwap.from) return remoteSwap.to;
		remoteSwap = null;
		return shown;
	}

	$effect(() => {
		const h = handle;
		if (!h) return;
		return registerLiveBody(h.id, {
			had,
			read: () => (deleted || unavailable || !loaded ? null : (liveBody ?? shownBody(instance))),
			write: (text) => {
				savedBody = text;
				had.push(text);
				remoteSwaps++;
				if (liveBody !== null) {
					liveBody = text;
					return;
				}
				bringIn(text);
			}
		});
	});

	let seated: Seated | null = null;
	const carets = liveCarets();

	$effect(() => {
		const h = handle;
		const inst = instance;
		if (readOnly || !h || !inst || !loaded || deleted || unavailable) return;
		if (!cloudStatus.synced.has(h.source.id)) return;
		const seat = sitDown({
			ref: h,
			read: () => ({
				text: inst.doc.text,
				at: inst.selection && [inst.selection.anchor, inst.selection.head]
			}),
			show: (text, peers) => {
				if (liveBody === null && peers.length && text && text !== inst.doc.text) return false;
				if (liveBody === null && peers.length) carets.show(inst, peers);
				else carets.clear(inst);
				return true;
			}
		});
		seated = seat;
		const offLoad = inst.on('load', () => seat.refresh());
		return () => {
			offLoad();
			if (seated === seat) seated = null;
			seat.leave();
			carets.clear(inst);
		};
	});

	/** Whether an edit here is still on its way to disk, so nothing from disk may replace it. */
	function hasUnsavedEdits(): boolean {
		if (saveTimer !== null || saving !== null) return true;
		const live = liveBody ?? instance?.doc.text;
		return live !== undefined && savedBody !== null && live !== savedBody;
	}

	async function reloadFromDisk(h: MarkdownHandle, outside = false) {
		if (deleted || liveBody !== null || hasUnsavedEdits()) return;
		const swaps = remoteSwaps;
		let fromDisk: string;
		try {
			fromDisk = await h.loadContent(true);
		} catch (e) {
			if (deleted || h !== handle || !instance) return;
			const held = instance.doc.text;
			unavailable = { kind: readErrorKind(e), held, fromHistory: false, settled: false };
			return;
		}
		if (deleted || h !== handle || !instance || liveBody !== null || hasUnsavedEdits()) return;
		if (swaps !== remoteSwaps) return;
		frontmatterError = h.frontmatterError;
		if (fromDisk === instance.doc.text) return;
		// Marked saved before the re-seed, so the swap cannot schedule a write of what just came in.
		savedBody = fromDisk;
		had.push(fromDisk);
		bringIn(fromDisk);
		if (outside && engaged) void h.engage(fromDisk, historyGen(h.id)).catch(() => {});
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
		const live = instance.doc.text;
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
		if (historyOpen && onHistory) {
			historyOpen = false;
			onHistory();
		} else tab.state.history_open = historyOpen;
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
	let liveSelection: SavedSelection | null = null;
	let previewing = $derived(history?.version != null);
	// The version whose text the editor has actually loaded, so the history marks never land a
	// delta on the wrong document during the swap. Plain, since the paint reads it when asked.
	let shownVersion: HistoryVersion | null = null;
	// the version on its way in, shown once the editor's `load` says its text is in place
	let swappingTo: HistoryVersion | null = null;

	$effect(() => {
		const version = history?.version ?? null;
		const ready = loaded && !!instance;
		untrack(() => {
			if (!ready) return;
			if (version) {
				if (liveBody === null) {
					liveBody = instance?.doc.text ?? editorText.text;
					liveSelection = savedSelection();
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
				if (selection) await instance?.select(selection);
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
			// the text the editor already shows, so it has nothing to load and no `load` comes
			if (!swaps) {
				showMarks(shown);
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

	// the marks themselves are painted by the note editor's plugin (history-marks.ts), from the
	// version the editor has actually loaded, so a delta never lands on the wrong text mid-swap
	$effect(() => {
		const inst = instance;
		if (!inst) return;
		const off = inst.on('load', () => {
			showMarks(swappingTo);
		});
		return () => {
			off();
			clearNames?.();
			clearNames = null;
		};
	});

	function showMarks(version: HistoryVersion | null) {
		if (!version && !shownVersion) return;
		shownVersion = version;
		instance?.repaint();
		nameWriters();
	}

	let clearNames: (() => void) | null = null;
	let changeMarks = $state.raw<ScrollMark[]>([]);

	function nameWriters() {
		clearNames?.();
		clearNames = null;
		changeMarks = [];
		const inst = instance;
		if (!inst || !shownVersion) return;
		const changes = changesIn(shownVersion);
		const offNames = historyNames(inst, changes);
		const scrolled = scrollEl;
		const offMarks =
			flow || !scrolled || !changes.length
				? null
				: inst.view.track(() => {
						const places = placeChanges(inst, scrolled, changes);
						return () => {
							changeMarks = places.map((place, i) => {
								const { from, by, removed } = changes[i];
								return {
									...place,
									key: `${i}`,
									color: by
										? `hsl(${avatarHue(by.seed, by.name)} 60% 50%)`
										: removed
											? 'var(--color-ui-muted)'
											: 'var(--color-accent)',
									label: [by?.name, removed ? 'Removed text' : 'Added text']
										.filter(Boolean)
										.join(': '),
									thin: removed,
									go: () => void inst.view.reveal(from, { align: 'center' })
								};
							});
						};
					});
		clearNames = () => {
			offNames();
			offMarks?.();
			changeMarks = [];
		};
	}

	/* -------------------------------------------------------------------------- */
	/*                          Tags written in the text                          */
	/* -------------------------------------------------------------------------- */

	// shown read-only in the header's tag row
	let textTags = $state<BodyTag[]>([]);
	// clicking the same text tag again goes on to the next place it's written
	const nextTagPlace = createTagStepper();
	let headings = $state.raw<NoteHeading[]>([]);
	let sections = $state.raw<ScrollSection[]>([]);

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
			untrack(() => {
				textTags = bodyTags(inst.doc);
				if (!flow) headings = noteHeadings(inst.doc);
			});
		};
		read();
		const offEdit = inst.on('edit', () => {
			cancel();
			timer = setTimeout(read, TAG_READ_DELAY_MS);
		});
		// a swap rereads them at once, so a different text never shows the old one's tags
		const offSwap = inst.on('load', read);
		return () => {
			cancel();
			offEdit();
			offSwap();
		};
	});

	$effect(() => {
		const inst = instance;
		const el = scrollEl;
		const found = headings;
		if (!inst || !el || !found.length) {
			sections = [];
			return;
		}
		const frame = requestAnimationFrame(() => {
			const places = placeChanges(
				inst,
				el,
				found.map(({ from }) => ({ from, to: from }))
			);
			sections = places.map(({ top }, i) => ({
				at: top / el.scrollHeight,
				level: found[i].level,
				label: found[i].text,
				go: () => void inst.view.reveal(found[i].from, { align: 'start' })
			}));
		});
		return () => cancelAnimationFrame(frame);
	});

	async function findTextTag(slug: string): Promise<void> {
		const place = nextTagPlace(textTags, slug);
		if (!place || !instance) return;
		// revealed first, so a tag inside a closed <details> opens it
		await instance.view.reveal(place.to);
		await instance.select(place.to);
	}

	// the tag goes out as one edit, so undo brings it back and the caret stays where it was. it's
	// saved before the tag picker rewrites the note's tags, so the tag index reads it gone
	async function removeTextTag(slug: string): Promise<void> {
		const inst = instance;
		if (!inst) return;
		const before = inst.doc.text;
		const body = await invoke<string | null>('strip_body_tag', { body: before, slug });
		if (body === null || instance !== inst) return;
		// typing while the tag was looked up wins, and the tag picker says the tag stayed
		if (inst.doc.text !== before) throw new Error('the note changed while the tag was removed');
		const { from, to, text } = changedStretch(before, body);
		// refused in a note that can't be edited, like a history version being previewed
		const result = await inst.edit().replace({ from, to }, text).commit();
		if (!result.ok) throw new Error(result.message);
		await flushSave();
	}

	/**
	 * the one stretch where two texts differ: the range of `before` it covers and the text that
	 * replaces it, never ending inside an emoji (a pair of UTF-16 units the editor won't split)
	 */
	function changedStretch(before: string, after: string) {
		const most = Math.min(before.length, after.length);
		let start = 0;
		while (start < most && before[start] === after[start]) start++;
		let end = 0;
		while (end < most - start && before[before.length - 1 - end] === after[after.length - 1 - end])
			end++;
		if (start > 0 && isHighSurrogate(before.charCodeAt(start - 1))) start--;
		if (end > 0 && isLowSurrogate(before.charCodeAt(before.length - end))) end--;
		return {
			from: start,
			to: before.length - end,
			text: after.slice(start, after.length - end)
		};
	}

	const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
	const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

	/* -------------------------------------------------------------------------- */
	/*                            Zoom, mode and font                             */
	/* -------------------------------------------------------------------------- */

	const defaultZoom = () => settings.get<number>('editor.font_size') ?? 16;
	let zoom = $state(untrack(() => tab.state.zoom ?? defaultZoom()));

	// The mode and font are global, not the tab's: every open document follows the setting as it
	// changes.
	const locked = $derived(
		!!handle && !cloudStatus.canEdit(handle.source.id, handle.relPath, handle.id)
	);
	let mode = $derived<PresentationMode>(
		readOnly || locked || previewing || unavailable?.settled
			? 'reading'
			: settings.get('editor.mode') === 'source'
				? 'source'
				: 'live'
	);
	let font = $derived(
		(handle && pageStyles.font(handle.id)) ?? settings.get<string>('editor.font') ?? 'sans-serif'
	);
	const pageWidth = $derived(flow || !handle ? null : pageStyles.width(handle.id));

	function setZoom(next: number) {
		const el = scroller();
		const list = wrapperEl?.querySelector('.block-list');
		const top =
			el && list && list.getBoundingClientRect().top > el.getBoundingClientRect().top
				? el.scrollTop
				: null;
		zoom = Math.max(10, Math.min(40, next));
		tab.state.zoom = zoom;
		if (!el || !list || top === null) return;
		const hold = new ResizeObserver(() => (el.scrollTop = top));
		hold.observe(list);
		requestAnimationFrame(() => requestAnimationFrame(() => hold.disconnect()));
	}

	function onKeydown(e: KeyboardEvent) {
		// The same match the window handler stands down on, so the two cannot disagree.
		const shortcut = appEditorShortcut(e);
		if (!shortcut) return e.key === 'ArrowDown' ? onArrow(e) : undefined;
		// The hero's title input sits inside the editor's header, so without this, typing a rename
		// would flip the mode. Blocks are contenteditable, not form fields, so they are unaffected.
		if ((e.target as HTMLElement | null)?.closest('input, textarea, select')) return;
		e.preventDefault();
		if (shortcut === 'zoom-reset') setZoom(defaultZoom());
		else setZoom(shortcut === 'zoom-in' ? zoom + 1 : zoom - 1);
	}

	let hero: DocumentHero | undefined = $state();

	function onArrow(e: KeyboardEvent) {
		const column = edgeColumn(e, wrapperEl);
		if (!hero || column === null) return;
		const up = e.key === 'ArrowUp';
		if (up && !(!metaHost && hero.focusProps()) && !hero.focusTitle(column)) return;
		e.preventDefault();
		if (up) return;
		e.stopPropagation();
		if (metaHost) hero.focusProps();
	}

	/* -------------------------------------------------------------------------- */
	/*                            Wiring up the editor                            */
	/* -------------------------------------------------------------------------- */

	/* ---------------------------- Keys and plugins ---------------------------- */

	// the shared plugins plus the note's own: the [[ and # menus, and history marks. built once,
	// since the editor reads its plugins when it mounts; the getters follow the tab's note
	const notePlugins = [
		...EDITOR_PLUGINS,
		carets.plugin,
		noteEditor({
			vault: () => (handle ? { id: handle.source.id, path: handle.source.path } : null),
			currentId: () => handle?.id ?? null,
			historyDelta: () => {
				const v = history?.version;
				return v && v === shownVersion ? v.delta : null;
			}
		})
	];

	// lets the app's window handler ask this editor which keys it takes
	$effect(() => {
		if (instance) return registerDocumentEditor(instance);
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
		savedBody = untrack(() => instance?.doc.text ?? null);
		// any edit commits the paste ledger, not just the paste's own. so an unrelated edit landing
		// between an image's import and its insertion clears it, which errs toward leaving a stray
		// file behind rather than deleting one the note still points at
		const offEdit = instance.on('edit', ({ origin }) => {
			if (origin === ARRIVED) {
				landing = null;
				seated?.refresh();
				return;
			}
			pasteImports.commit();
			scheduleSave();
			seated?.edited();
		});
		const offSelection = instance.on('selection', () => {
			const selection = savedSelection();
			if (restored && selection) tab.state.selection = selection;
			seated?.moved();
		});
		const offError = instance.on('error', (err) => {
			console.error('[editor]', err.origin, err.error, err.context);
			// A clipboard failure that isn't our own import error means the pasted markdown never
			// made it in, so any file imported for it is now sitting in the source unreferenced.
			if (err.origin === 'clipboard' && !pasteImports.isOwnFailure(err.error)) {
				void pasteImports.release();
			}
		});

		const el = instance.element;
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

	/** The editor's selection as it's kept on the tab, or null with nothing selected. */
	function savedSelection(): SavedSelection | null {
		const selection = instance?.selection;
		return selection ? { anchor: selection.anchor, head: selection.head } : null;
	}

	/**
	 * The selection stored on the tab, or null if it has nothing this editor could place. A tab
	 * saved by an older limestone kept its selection in another shape, and opens at the start once.
	 */
	function rememberedSelection(): SavedSelection | null {
		const stored = $state.snapshot(tab.state.selection) as Partial<SavedSelection> | undefined;
		return typeof stored?.anchor === 'number' && typeof stored.head === 'number'
			? { anchor: stored.anchor, head: stored.head }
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
		// Restoring can fail (a file edited outside the app may be shorter than the selection), and
		// select reports that by returning false rather than throwing.
		const placed = selection ? await instance?.select(selection) : false;
		// It also returns false when the caret landed but couldn't be scrolled into view, so ask the
		// editor before giving up. An open document has to be typable, and focusing the root leaves
		// no caret, hence last.
		const hasCaret = placed || (!!selection && instance?.selection != null);
		if (!hasCaret && !(await instance?.select(DOCUMENT_START))) scrollEl?.focus();
	}

	function focusStart() {
		void instance?.select(DOCUMENT_START);
	}

	async function restore() {
		// the old editor's `cursorPos`/`scrollTop` tab keys are ignored: they measure a flat
		// character offset and a scroller with the header outside it, and neither exists here.
		// placing a caret focuses the note, so a reader typing elsewhere (quick search, a title
		// field) keeps their field, and the remembered caret stays on the tab for the next open

		// A fresh note wants its name first: the title takes focus, not the body
		if ((handle?.isNew && !flow) || autofocus === 'title') {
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
		// A flow host (the document face) owns the scroll, and placing a caret scrolls it into view: the
		// reader switching day would be yanked to wherever that document's caret last was. The
		// remembered caret stays on the tab for when it's opened on its own.
		const inactivePane = !!editor?.session && editor.session.active !== editor;
		if (!typingElsewhere() && (!flow || autofocus) && !inactivePane) await focusCaret();
		if (typeof tab.state.scrollTopBlocks === 'number' && scrollEl) {
			blocksTop = measureBlocksTop(scrollEl);
			scrollEl.scrollTop = tab.state.scrollTopBlocks + blocksTop;
		}
		// Last: persisting mid-restore would save values the restore is about to overwrite.
		restored = true;
	}

	export const selected = () => savedSelection();

	export async function select(at: SavedSelection): Promise<void> {
		await instance?.select(at);
	}

	/** puts the caret at the end of the note. DocFace uses it for clicks below the last line */
	export function focusEnd(): void {
		if (instance) void instance.select(instance.doc.text.length);
	}

	function onClickBelow(e: MouseEvent) {
		if (mode === 'reading' || !scrollEl || e.target !== scrollEl || instance?.selection) return;
		const tail = scrollEl.querySelector(':scope > .editor-tail');
		if (tail && e.clientY > tail.getBoundingClientRect().bottom) focusEnd();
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
		newTab ||= !editor.tabs.includes(tab);
		const from = { editor, tab, id: handle.id, title: handle.title, source: handle.source };
		const where = await followWikiLink(from, target, { heading, side, newTab });
		// this note is already open here and won't reopen, so its heading is jumped to in place
		if (where === 'here' && heading) void jumpToHeading(heading);
	}

	async function openTagView(slug: string, side = false, newTab = false): Promise<void> {
		if (!editor) return;
		newTab ||= !editor.tabs.includes(tab);
		await followTag({ editor, tab, title: handle?.title ?? slug }, slug, { side, newTab });
	}

	// Puts the caret on the heading the link names; false if the note has no such heading
	async function jumpToHeading(heading: string): Promise<boolean> {
		const inst = instance;
		const found = inst ? findHeading(inst.doc, heading) : null;
		if (!found || !inst) return false;
		// revealed first, so a heading inside a closed <details> opens it
		await inst.view.reveal(found.from);
		await inst.select(found.from);
		return true;
	}

	function opensNewTab(modified: boolean): boolean {
		return mode !== 'source' && modified;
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

	// limestone's own image files load with CORS, so the editor can copy one as a picture ("Copy
	// image", Ctrl+C on a selected image). Other servers might not allow it, so they load as before
	function imageCrossOrigin(url: string): 'anonymous' | null {
		return url.startsWith('http://asset.localhost/') || url.startsWith('asset://localhost/')
			? 'anonymous'
			: null;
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
		const reopen = onRestored;
		const body = instance?.doc.text ?? editorText.text;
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
			closeGone(ed, go);
			if (kept) undoHint.show('Deleted', () => undoDelete(h, ed, body, reopen));
		} catch (e) {
			deleted = false;
			reportProblem(e, "This note couldn't be deleted.", deleteDoc);
		}
	}

	function closeGone(ed: EditorStateModel | undefined, go: typeof back) {
		if (onDeleted) onDeleted();
		else if (go) {
			go.go();
			tab.forward.length = 0;
		} else ed?.closeTab(tab.id, false);
	}

	function askLeave() {
		if (handle) askLeaveNote(handle.source.id, handle.title, leaveNote);
	}

	async function leaveNote() {
		const h = handle;
		const root = h && cloudStatus.noteRoot(h.source.id, h.relPath, h.id);
		if (!h || !root) return;
		const ed = editor;
		const go = back;
		try {
			await (flushSave() ?? saving);
			deleted = true;
			await leaveShare(h.source.id, root);
			closeGone(ed, go);
		} catch (e) {
			deleted = false;
			reportProblem(e, `This note couldn't be removed. ${describeShareError(e)}`, leaveNote);
		}
	}

	async function undoDelete(
		h: MarkdownHandle,
		ed: EditorStateModel | undefined,
		body: string,
		reopen?: (doc: MarkdownHandle) => void
	) {
		try {
			await h.restore(body, false);
			if (reopen) reopen(h);
			else ed?.openDoc(h);
		} catch (e) {
			reportError(e, "This note couldn't be restored.", () => undoDelete(h, ed, body, reopen));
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

	async function finishSaving(h: MarkdownHandle, body: string, write: Promise<void> | null) {
		let text = body;
		const release = registerLiveBody(h.id, { had, read: () => text, write: (t) => (text = t) });
		try {
			await write;
			await afterHistory(h, async () => {
				if (text !== body) await h.saveContent(text);
			});
		} catch (e) {
			console.error('saving a closed note failed', e);
		} finally {
			release();
		}
	}

	onDestroy(() => {
		unregisterFlush();
		const h = handle;
		const body =
			engaged && loaded && !deleted && !unavailable
				? (liveBody ?? shownBody(instance ?? pendingEditor))
				: null;
		const write = flushSave() ?? saving;
		if (h && body !== null) void finishSaving(h, body, write);
		const selection = restored ? savedSelection() : null;
		if (selection) tab.state.selection = selection;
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
			bind:this={hero}
			{handle}
			onDelete={deleteDoc}
			onLeave={askLeave}
			onDuplicated={(d) => editor?.openDoc(d)}
			{loaded}
			{frontmatterError}
			onFrontmatterFix={fixFrontmatter}
			bind:propsOpen
			bind:historyOpen
			bar={barHeader}
			{metaHost}
			{todayHost}
			{titleMarks}
			{back}
			{forward}
			{onOpenFolder}
			{showOpenFolder}
			{showSync}
			styled
			{textTags}
			onTextTag={findTextTag}
			onRemoveTextTag={removeTextTag}
			onUntag={dropAnnotation}
			onEnter={focusStart}
			onEnd={focusEnd}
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
	class:synced={!!handle && cloudStatus.synced.has(handle.source.id)}
	class:blocked={!!handle && cloudStatus.blocked(handle.source.id, handle.id).length > 0}
	class="doc-editor"
	class:flow
	class:history-open={historyOpen}
	data-source-id={handle?.source.id}
	bind:this={wrapperEl}
	{@attach followLinks(() => editor, onActivate)}
	style="--editor-font-size: {zoom}px; --font-editor: {font}; --font-code: var(--font-mono)"
	style:--page-max-width={pageWidth}
	onkeydowncapture={onKeydown}
	onkeydown={(e) => e.key === 'ArrowUp' && onArrow(e)}
	onclick={onClickBelow}
	role="presentation"
>
	{#if flow && handle && !bare}
		<DocumentHero
			bind:this={hero}
			{handle}
			onDelete={deleteDoc}
			onLeave={askLeave}
			onDuplicated={(d) => editor?.openDoc(d)}
			{loaded}
			{frontmatterError}
			onFrontmatterFix={fixFrontmatter}
			bind:propsOpen
			bind:historyOpen
			bar={barHeader}
			{metaHost}
			{todayHost}
			{titleMarks}
			{back}
			{forward}
			{onOpenFolder}
			{showOpenFolder}
			{showSync}
			{textTags}
			onTextTag={findTextTag}
			onRemoveTextTag={removeTextTag}
			onUntag={dropAnnotation}
			onEnter={focusStart}
			onEnd={focusEnd}
			onError={reportProblem}
		/>
	{/if}
	{#if flow && handle}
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
			{placeholder}
			scrollMode={flow ? 'host' : 'self'}
			header={flow ? undefined : documentHeader}
			theme={currentThemeType()}
			presentationMode={mode}
			linkClick="plain"
			selectionToolbar={formatBar && mode === 'live'}
			searchBar={findBar}
			blockDragHandles={true}
			searchBarAnchor={flow ? findBarAnchor : undefined}
			plugins={notePlugins}
			syntax={EDITOR_SYNTAX}
			{resolveImageUrl}
			{imageCrossOrigin}
			{onLinkActivate}
			{onPasteImage}
			onError={logPluginError}
		/>
	{/if}
	{#if !flow}
		<ScrollThumb scroller={scrollEl} top={THUMB_TOP_PX} />
		<ScrollMarks
			scroller={scrollEl}
			marks={changeMarks}
			sections={historyOpen ? [] : sections}
			top={THUMB_TOP_PX}
		/>
	{/if}
	{#if historyOpen && history}
		<div class="history-dock" use:portal={flow ? dockTarget : null}>
			<HistoryPanel {history} onRestore={restoreVersion} onClose={() => (historyOpen = false)} />
		</div>
	{/if}
</div>

<style>
	:global(.editor .md-image-broken) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		box-sizing: border-box;
		width: 240px;
		max-width: 100%;
		height: 150px;
		padding: 0;
		border: 1px solid var(--color-border);
		border-radius: var(--md-image-radius, 4px);
		background: transparent;
		color: var(--color-ui-muted);
		font-family: var(--font-ui);
		font-size: 12px;
		font-style: normal;
		line-height: 16px;
	}

	:global(.editor .md-image-broken::before) {
		content: 'Image not found';
		padding-top: 30px;
		background: linear-gradient(currentColor, currentColor) top center / 22px 22px no-repeat;
		mask:
			url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m2 2 20 20M10.41 10.41a2 2 0 1 1-2.83-2.83M13.5 13.5 6 21M18 12l3 3M3.59 3.59A1.99 1.99 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59M21 15V5a2 2 0 0 0-2-2H9'/%3E%3C/svg%3E")
				top center / 22px 22px no-repeat,
			linear-gradient(#000, #000) bottom / 100% 16px no-repeat;
	}

	.synced :global(.md-image-broken) {
		animation: image-waiting 1.5s ease-in-out 10;
	}

	.synced :global(.md-image-broken::before) {
		animation: image-quiet 15s;
	}

	.blocked :global(.md-image-broken),
	.blocked :global(.md-image-broken::before) {
		animation: none;
	}

	.blocked :global(.md-image-broken::before) {
		content: 'Image blocked or not found';
	}

	@keyframes image-waiting {
		from,
		to {
			border-color: transparent;
			background: rgb(var(--color-text-primary-rgb) / 0.05);
		}
		50% {
			border-color: transparent;
			background: rgb(var(--color-text-primary-rgb) / 0.11);
		}
	}

	@keyframes image-quiet {
		from,
		to {
			visibility: hidden;
		}
	}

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

	/* In flow the host spaces entries itself, so the hero drops its top room and sits a step
	   tighter below. Dropped, not pulled up: the hero is positioned, so an overhang would sit
	   on the host's header and take its clicks. */
	.doc-editor.flow :global(.hero-inner) {
		margin-top: -6px;
		padding-top: 0;
		padding-bottom: 16px;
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

	.doc-editor :global(.hist-ins[style*='--hue']) {
		background: hsl(var(--hue) 65% 50% / 0.22);
	}

	.doc-editor :global(.hist-block[style*='--hue']) {
		box-shadow: inset 3px 0 0 hsl(var(--hue) 65% 50%);
	}

	.doc-editor :global(.hist-del) {
		color: var(--color-ui-muted);
		text-decoration: line-through;
		text-decoration-color: var(--color-ui-muted);
	}

	.doc-editor :global(.hist-del.lines) {
		display: block;
	}

	.doc-editor :global(.hist-del[style*='--hue']) {
		text-decoration-color: hsl(var(--hue) 60% 50%);
	}

	.doc-editor :global(.hist-name) {
		left: var(--x) !important;
		white-space: nowrap;
	}

	.doc-editor :global(.hist-name > span) {
		position: absolute;
		bottom: 100%;
		left: 0;
		padding: 0 5px;
		border-radius: 2px;
		background: linear-gradient(hsl(var(--hue) 65% 50% / 0.22) 0 0), var(--color-bg);
		color: var(--color-text);
		font-family: var(--font-ui);
		font-size: 10px;
		line-height: 14px;
	}

	.doc-editor :global(.hist-name.beside > span) {
		top: 0;
		bottom: auto;
		font-size: 12px;
		line-height: min(var(--editor-pin-height), 22px);
	}
</style>
