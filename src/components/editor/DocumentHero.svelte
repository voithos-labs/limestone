<script lang="ts">
	import { barKey, enterBar } from '#lib/focus.js';
	import { highlightTitle, portal } from '#lib/util/dom.js';
	import { invoke } from '@tauri-apps/api/core';
	import { reportError, type ReportError } from '#lib/overlays.svelte.js';
	import { moveNote } from '#lib/views/move.svelte.js';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import type { AnyDoc } from '#lib/models/Doc.js';
	import { getSource, sourceName, type Source } from '#lib/models/Source.js';
	import { folderId, folderIdPath, folderIdSource } from '#lib/models/Folder.js';
	import { isAssignedUnit, listSavedViewJSON } from '#lib/models/View.svelte.js';
	import { foldersHidden } from '#lib/models/Settings.svelte.js';
	import type Tag from '#lib/models/Tag.js';
	import { tagId } from '#lib/models/Tag.js';
	import { formatDateFriendly } from '#lib/views/dateFormat.js';
	import { folderDir, fileName } from '#lib/views/fieldValue.js';
	import { openHow } from '#lib/views/FaceRows.svelte.js';
	import { isValidSegment, nameGuard, segmentProblem } from '#lib/util/paths.js';
	import type { MenuEntry } from '#lib/overlays.svelte.js';
	import Menu from '../ui/Menu.svelte';
	import SyncMark from '../ui/SyncMark.svelte';
	import ShareMark from '../ui/ShareMark.svelte';
	import ShareDialog from '../dialogs/ShareDialog.svelte';
	import {
		copyToNotes,
		describeShareError,
		restoreShared,
		savePageStyle
	} from '#lib/services/cloud.js';
	import { fontItems, loadFonts } from '#lib/services/fonts.svelte.js';
	import { PAGE_WIDTHS, pageStyles, type PageStyle } from '#lib/services/pageStyle.svelte.js';
	import { settingDef } from '#lib/models/Settings.svelte.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import TagMenu from '../views/editors/TagMenu.svelte';
	import MoveDialog from '../dialogs/MoveDialog.svelte';
	import DocProperties from './DocProperties.svelte';
	import TodoCard from './TodoCard.svelte';
	import {
		EllipsisVertical,
		Trash2,
		FolderInput,
		FolderOpen,
		Plus,
		Copy,
		SlidersHorizontal,
		ExternalLink,
		TriangleAlert,
		FileText,
		RefreshCw,
		RotateCcw,
		History,
		ArrowLeft,
		ArrowRight,
		X,
		Bookmark,
		Users,
		Type,
		MoveHorizontal
	} from '@lucide/svelte';
	import { tagIcon } from '#lib/views/filterDisplay.js';
	import { onMount, untrack, type Component, type Snippet } from 'svelte';
	import { revealItemInDir } from '@tauri-apps/plugin-opener';
	import { flushAll } from '#lib/services/platform.js';

	type Place = { label: string; icon: Component; emoji?: string; go: () => void };

	let {
		handle,
		onDelete,
		onLeave,
		onDuplicated,
		loaded = true,
		frontmatterError = null,
		onFrontmatterFix,
		propsOpen = $bindable(false),
		historyOpen = $bindable(false),
		back,
		forward,
		onOpenFolder,
		showOpenFolder = true,
		textTags = [],
		onTextTag,
		onRemoveTextTag,
		onUntag,
		onEnter,
		onEnd,
		onError = reportError,
		extra,
		bar = false,
		metaHost,
		todayHost,
		titleMarks = [],
		showSync = false,
		styled = false
	}: {
		handle: AnyDoc;
		onDelete?: () => void;
		onLeave?: () => void;
		onDuplicated?: (copy: MarkdownHandle) => void;
		loaded?: boolean;
		frontmatterError?: string | null;
		onFrontmatterFix?: (mode: 'keep' | 'rebuild') => void;
		propsOpen?: boolean;
		historyOpen?: boolean;
		// where this tab was before, if it navigated here
		back?: Place;
		forward?: Place;
		onOpenFolder?: (unitId: string, name: string, newTab?: boolean) => void;
		showOpenFolder?: boolean;
		// tags written in the note's text; shown read-only, and a click finds them in the text
		textTags?: { slug: string; places: unknown[] }[];
		onTextTag?: (slug: string) => void;
		onRemoveTextTag?: (slug: string) => Promise<void>;
		onUntag?: (tag: Tag) => unknown;
		onEnter?: () => void;
		onEnd?: () => void;
		onError?: ReportError;
		/** extra items for the end of the meta row, like a pdf's edition chip */
		extra?: Snippet;
		bar?: boolean;
		metaHost?: HTMLElement | null;
		todayHost?: { el: HTMLElement; onChange: () => void } | null;
		titleMarks?: number[];
		showSync?: boolean;
		styled?: boolean;
	} = $props();

	const isNote = $derived(handle instanceof MarkdownHandle);
	const soft = $derived(!bar);

	let fmMenuOpen = $state(false);
	let fmAnchor: HTMLElement | null = $state(null);

	const fmItems: MenuEntry[] = [
		{ value: 'keep', label: 'Keep as text', icon: FileText },
		{ value: 'rebuild', label: 'Discard and rebuild', icon: RefreshCw, danger: true },
		{ kind: 'divider' },
		{ value: 'reveal', label: 'Reveal in file manager', icon: ExternalLink }
	];

	function onFmSelect(value: string) {
		fmMenuOpen = false;
		if (value === 'reveal') revealDoc();
		else onFrontmatterFix?.(value as 'keep' | 'rebuild');
	}

	let deniedMenuOpen = $state(false);
	let deniedAnchor: HTMLElement | null = $state(null);
	const deniedItems: MenuEntry[] = [
		{ value: 'restore', label: 'Restore shared version', icon: RotateCcw, danger: true }
	];

	async function onDeniedSelect() {
		deniedMenuOpen = false;
		try {
			await flushAll();
			await restoreShared(source.id, handle.id);
		} catch (e) {
			reportError(e, "The shared version couldn't be restored.");
		}
	}

	let title = $state(untrack(() => handle.title));
	let syncedTitle = untrack(() => handle.title);
	$effect(() => {
		const current = handle.title;
		untrack(() => {
			if (title === syncedTitle) title = current;
			syncedTitle = current;
		});
	});
	const wasNew = untrack(() => handle.isNew);
	const draftTitle = untrack(() => handle.title);
	const relPath = $derived(handle.relPath);
	let source = $state<Source>(untrack(() => handle.source));
	let tagList: Tag[] = $state(untrack(() => (loaded ? handle.tags : [])));

	$effect(() => {
		if (loaded) tagList = handle.tags;
	});

	let tagMenuOpen = $state(false);
	let tagsSaved = $state(0);
	let tagAnchor: HTMLElement | null = $state(null);

	async function createTag(q: string) {
		const slug = q.trim();
		if (!slug || tagList.some((t) => t.slug === slug)) return;
		try {
			await handle.setTags([...tagList.map((t) => t.slug), slug]);
			tagList = handle.tags;
			tagsSaved++;
		} catch (e) {
			onError(e, "The tag couldn't be added.", () => createTag(q));
		}
	}

	let confirmingId: string | null = $state(null);

	function askToggle(tag: Tag) {
		if (isAssignedUnit(tag.id) && tagList.some((t) => t.id === tag.id)) confirmingId = tag.id;
		else void toggleTag(tag);
	}

	async function toggleTag(tag: Tag) {
		confirmingId = null;
		const inText = textTagPlaces.has(tag.id);
		const has = tagList.some((t) => t.id === tag.id);
		if (inText) {
			try {
				await onRemoveTextTag?.(tag.slug);
			} catch (e) {
				onError(e, "The tag couldn't be removed from the text.");
			}
			if (!has) return;
		}
		const next = has ? tagList.filter((t) => t.id !== tag.id) : [...tagList, tag];
		tagList = next;
		try {
			await handle.setTags(next.map((t) => t.slug));
			tagList = handle.tags;
			tagsSaved++;
			if (has) await onUntag?.(tag);
		} catch (e) {
			tagList = handle.tags;
			onError(e, "Tags couldn't be saved.", () => toggleTag(tag));
		}
	}

	// the tag chip edits in place: open, and the chips grow an ×; the menu under it searches

	// the todo card carries #todo: it's not among the chips, and its × is the way off
	const TODO_ID = 'tag:todo';
	const isTodo = $derived(tagList.some((t) => t.id === TODO_ID));
	const chipTags = $derived(tagList.filter((t) => t.id !== TODO_ID));
	// a tag in both the frontmatter and the text is the frontmatter's chip, so it shows once
	const textTagPlaces = $derived(new Map(textTags.map((t) => [tagId(t.slug), t.places.length])));
	const textOnlyTags = $derived(
		textTags.filter((t) => !tagList.some((x) => x.id === tagId(t.slug)))
	);
	function removeTodo() {
		const t = tagList.find((x) => x.id === TODO_ID);
		if (t) void toggleTag(t);
	}

	async function tagsMutated() {
		try {
			await handle.fetchTags();
			tagList = handle.tags;
		} catch (e) {
			console.error('refresh tags failed', e);
		}
	}

	const ext = $derived(relPath.match(/\.[^.]+$/)?.[0] ?? '.md');
	const srcName = $derived(sourceName(source));
	const dirParts = $derived(folderDir(relPath).split('/').filter(Boolean));

	let projects: { unit: string; slug: string; emoji?: string }[] = $state([]);
	onMount(() => {
		listSavedViewJSON()
			.then((vs) => {
				projects = vs.flatMap((v) =>
					v.unit?.startsWith('folder:') ? [{ unit: v.unit, slug: v.slug, emoji: v.emoji }] : []
				);
			})
			.catch((e) => console.error('load projects failed', e));
	});
	const project = $derived.by(() => {
		for (let depth = dirParts.length; depth >= 0; depth--) {
			const id = folderId(source.id, dirParts.slice(0, depth).join('/'));
			const hit = projects.find((p) => p.unit === id);
			if (hit) return { ...hit, depth };
		}
		return null;
	});
	const hideFolders = $derived(foldersHidden());
	const locParts = $derived(hideFolders ? [] : project ? dirParts.slice(project.depth) : dirParts);
	const fullPath = $derived([srcName, ...dirParts].join(' / '));

	const currentFolderId = $derived.by(() => {
		const dir = folderDir(relPath);

		// EXAMPLE: this is shit code I wrote that was making it walk the damn entire folder tree, noticable
		// first open delay. DNR.
		// if (!dir) return null;
		// return (
		// 		folders.find((f) => f.sourceId === source.id && folderPath(f.id) === dir)?.id ?? null
		// );

		return folderId(source.id, dir);
	});
	const opensPlace = $derived(soft && !!onOpenFolder && showOpenFolder);
	const locPlace = $derived.by(() => {
		if (!hideFolders)
			return { id: currentFolderId, name: dirParts.at(-1) ?? srcName, kind: 'folder' };
		if (project) return { id: project.unit, name: project.slug, kind: 'project' };
		return { id: folderId(source.id, ''), name: srcName, kind: 'source' };
	});

	// ── Title rename ───────────────────────────────────────────────────────────
	let titleInput: HTMLInputElement | null = $state(null);
	let titleTaken = $state(false);
	// catch & display os-level errors, etc.
	let titleCheckToken = 0;
	const titleIllegal = $derived(title.trim() !== '' && !isValidSegment(`${title.trim()}${ext}`));

	function titleCandidate(next: string): string {
		const dir = folderDir(relPath);
		return dir ? `${dir}/${next}${ext}` : `${next}${ext}`;
	}

	$effect(() => {
		const next = title.trim();
		const token = ++titleCheckToken;
		if (!next || next === handle.title) {
			titleTaken = !next;
			return;
		}
		if (titleCandidate(next).toLowerCase() === relPath.toLowerCase()) {
			titleTaken = false;
			return;
		}
		MarkdownHandle.pathTaken(source, titleCandidate(next))
			.then((taken) => {
				if (token === titleCheckToken) titleTaken = taken;
			})
			.catch(() => {});
	});

	async function commitTitle() {
		const next = title.trim();
		if (!next || next === handle.title || !isValidSegment(`${next}${ext}`)) {
			title = handle.title;
			return;
		}
		try {
			const caseOnly = titleCandidate(next).toLowerCase() === relPath.toLowerCase();
			if (!caseOnly && (await MarkdownHandle.pathTaken(source, titleCandidate(next)))) {
				title = handle.title;
				return;
			}
			await handle.rename(next);
		} catch (e) {
			title = handle.title;
			onError(e, "This note couldn't be renamed.");
		}
	}

	export function focusProps(): boolean {
		return enterBar(metaRow);
	}

	export function focusTitle(at = title.length): boolean {
		if (!titleInput?.getClientRects().length) return false;
		titleInput.focus();
		titleInput.setSelectionRange(at, at);
		return true;
	}

	function leaveProps(up: boolean) {
		if (metaHost) {
			if (up) onEnd?.();
		} else if (up) focusTitle();
		else onEnter?.();
	}

	function onTitleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' || (e.key === 'ArrowDown' && !e.shiftKey)) {
			e.preventDefault();
			if (e.key === 'ArrowDown' && !metaHost && focusProps()) return;
			(e.currentTarget as HTMLInputElement).blur();
			onEnter?.();
		} else if (e.key === 'Escape') {
			title = handle.title;
			(e.currentTarget as HTMLInputElement).blur();
		}
	}

	// ── Move flow ──────────────────────────────────────────────────────────────
	// One location chip unscoped folder picker (sources are selectable roots).
	// Nothing moves until a folder or source is picked.
	let folderOpen = $state(false);
	let pickAnchor: HTMLElement | null = $state(null);

	async function onPickFolder(groupId: string, path?: string) {
		const targetSourceId = folderIdSource(groupId);
		const target = await getSource(targetSourceId);
		const dir = path ?? folderIdPath(groupId);
		const file = fileName(relPath);
		const newRel = dir ? `${dir}/${file}` : file;
		if (target.id === source.id && newRel === relPath) return;
		try {
			if (!(await moveNote(handle, target, newRel)) || handle.deletedAt) return;
			source = target;
		} catch (e) {
			onError(e, "This note couldn't be moved.", () => onPickFolder(groupId, path));
		}
	}

	// ── Kebab menu ─────────────────────────────────────────────────────────────
	let menuOpen = $state(false);
	let menuAnchor: HTMLElement | null = $state(null);

	let innerEl: HTMLElement | null = $state(null);
	let navEl: HTMLElement | null = $state(null);
	let navAt = $state({ x: 0, y: 0 });
	let navTight = $state(false);
	let navOver = $state(false);
	const NAV_INSET = { x: 12, y: 14 };
	$effect(() => {
		const nav = navEl;
		const inner = innerEl;
		const head = headEl;
		if (!nav || !inner || !head) return;
		let scroller: HTMLElement | null = inner.parentElement;
		while (scroller) {
			const oy = getComputedStyle(scroller).overflowY;
			if (oy === 'auto' || oy === 'scroll') break;
			scroller = scroller.parentElement;
		}
		if (!scroller) return;
		const host = scroller;
		const page = host.closest('.content-area')?.firstElementChild;
		let live = true;
		const update = () => {
			if (!live) return;
			const slide = page && getComputedStyle(page).transform !== 'none' ? page : null;
			const origin = slide?.getBoundingClientRect() ?? { left: 0, top: 0 };
			const slides = slide?.getAnimations() ?? [];
			if (slides.length) void Promise.allSettled(slides.map((a) => a.finished)).then(update);
			const pane = host.getBoundingClientRect();
			const row = head.getBoundingClientRect();
			const gap = parseFloat(getComputedStyle(host).getPropertyValue('--rail-gap')) || 0;
			const x = pane.left + gap + NAV_INSET.x;
			const y = pane.top + NAV_INSET.y;
			const tight = row.left < x + nav.offsetWidth;
			navAt = { x: x - origin.left, y: y - origin.top };
			navTight = tight;
			navOver = tight && row.top < y + nav.offsetHeight;
		};
		update();
		const sizes = new ResizeObserver(update);
		sizes.observe(host);
		sizes.observe(inner);
		host.addEventListener('scroll', update, { passive: true });
		window.addEventListener('resize', update);
		return () => {
			live = false;
			sizes.disconnect();
			host.removeEventListener('scroll', update);
			window.removeEventListener('resize', update);
		};
	});
	let confirmingDelete = $state(false);

	// Properties panel: the toggle lives in the meta bar, the panel renders below.
	// Open state is owned by the caller so it can be persisted on the tab.
	let propCount = $state(0);

	$effect(() => {
		if (!menuOpen) confirmingDelete = false;
	});

	$effect(() => {
		if (folderOpen || tagMenuOpen) return;
		if (!wasNew || handle.title !== draftTitle) return;
		const active = document.activeElement;
		if (active && active !== document.body && active !== pickAnchor && active !== tagAnchor) return;
		titleInput?.focus();
		titleInput?.select();
	});

	let metaRow: HTMLElement | null = $state(null);
	let headEl: HTMLElement | null = $state(null);
	let stacked = $state(false);
	let fitWidth = 0;
	$effect(() => {
		const meta = metaRow;
		const host = metaHost;
		if (!meta || !host) return;
		host.append(meta);
		return () => meta.remove();
	});

	$effect(() => {
		const meta = metaRow;
		const head = headEl;
		if (!bar || metaHost || !meta || !head) return;
		const check = () => {
			if (stacked) {
				if (head.clientWidth >= fitWidth) stacked = false;
				return;
			}
			const over = meta.scrollWidth - meta.clientWidth;
			if (over > 1) {
				fitWidth = head.clientWidth + over;
				stacked = true;
			}
		};
		const resize = new ResizeObserver(check);
		resize.observe(head);
		resize.observe(meta);
		const changes = new MutationObserver(check);
		changes.observe(meta, { childList: true, subtree: true, characterData: true });
		check();
		return () => {
			resize.disconnect();
			changes.disconnect();
		};
	});
	let lineWidth = $state(0);
	let titleWidth = $state(0);
	let actionsMeasured = $state(0);
	let actionsWidth = $state(0);
	$effect(() => {
		if (actionsMeasured > 0) actionsWidth = actionsMeasured;
	});
	const showProps = $derived(propCount > 0 && !frontmatterError);
	let rowWidth = $state(0);
	const hasSync = $derived(cloudStatus.summary(source.id, handle.id).kind !== 'none');
	const actionsInMenu = $derived(
		bar
			? rowWidth > 0 && rowWidth < 760
			: lineWidth > 0 && titleWidth + 12 + actionsWidth > lineWidth - 30
	);

	let shareOpen = $state(false);
	const guest = $derived(!!cloudStatus.guest(source.id));
	const canMove = $derived(cloudStatus.canDelete(source.id, relPath));
	const locked = $derived(!cloudStatus.canEdit(source.id, relPath, handle.id));
	const denied = $derived(cloudStatus.denied(source.id, relPath, handle.id));

	const syncInMenu = $derived(hasSync && (!showSync || actionsInMenu));

	const pageStyle = $derived(pageStyles.of(handle.id));

	async function setPageStyle(change: PageStyle) {
		const next = Object.fromEntries(
			Object.entries({ ...pageStyle, ...change }).filter(([, value]) => value)
		);
		try {
			await savePageStyle(handle as MarkdownHandle, next);
		} catch (e) {
			onError(e, "This note's look couldn't be saved.", () => setPageStyle(change));
		}
	}

	$effect(() => {
		if (menuOpen && styled) loadFonts();
	});

	const styleItems: MenuEntry[] = $derived([
		{
			value: 'font',
			label: 'Font',
			icon: Type,
			menu: {
				items: [
					{ value: '', label: 'Default' },
					...fontItems(settingDef('editor.font')?.options ?? [], pageStyle.font ?? null)
				],
				selected: pageStyle.font ?? '',
				searchable: true,
				placeholder: 'Search fonts',
				maxWidth: 280,
				onSelect: (font) => setPageStyle({ font })
			}
		},
		{
			value: 'width',
			label: 'Page width',
			icon: MoveHorizontal,
			menu: {
				items: [
					{ value: '', label: 'Default' },
					...Object.entries(PAGE_WIDTHS).map(([value, { label }]) => ({ value, label }))
				],
				selected: pageStyle.width ?? '',
				onSelect: (width) => setPageStyle({ width })
			}
		}
	]);

	const menuItems: MenuEntry[] = $derived.by(() => {
		const share: MenuEntry[] = [];
		const look: MenuEntry[] = [];
		const place: MenuEntry[] = [];
		const remove: MenuEntry[] = [];
		if (isNote) share.push({ value: 'share', label: 'Share…', icon: Users });
		if (isNote && (bar || actionsInMenu)) {
			const label = historyOpen ? 'Hide history' : 'Show history';
			look.push({ value: 'history', label, icon: History });
		}
		if (showProps) {
			const label = propsOpen ? 'Hide properties' : 'Show properties';
			look.push({ value: 'props', label, icon: SlidersHorizontal });
		}
		if (styled && isNote && !locked) look.push(...styleItems);
		if (onOpenFolder) {
			place.push({ value: 'parent', label: `Go to ${locPlace.kind}`, icon: FolderOpen });
		}
		place.push({ value: 'reveal', label: 'Reveal in file manager', icon: ExternalLink });
		if (canMove) place.push({ value: 'move', label: 'Move to…', icon: FolderInput });
		if (isNote && cloudStatus.canPlace(source.id, folderDir(relPath))) {
			place.push({ value: 'duplicate', label: 'Duplicate document', icon: Copy });
		}
		if (isNote && guest) {
			place.push({ value: 'copy-out', label: 'Copy to your notes…', icon: FolderInput });
		}
		if (canMove) {
			remove.push(
				confirmingDelete
					? { value: 'confirm-delete', label: 'Confirm delete', icon: Trash2, danger: true }
					: { value: 'delete', label: 'Delete document', icon: Trash2, keepOpen: true }
			);
		} else if (onLeave && cloudStatus.noteRoot(source.id, relPath, handle.id)) {
			remove.push({ value: 'leave', label: 'Remove from shared', icon: X });
		}
		return [share, look, place, remove]
			.filter((section) => section.length)
			.flatMap((section, i): MenuEntry[] => (i ? [{ kind: 'divider' }, ...section] : section));
	});

	async function duplicateDoc() {
		try {
			await flushAll();
			const raw = await invoke<string>('read_document', { sourceId: source.id, relPath });
			const { body } = MarkdownHandle.deserialize(raw);
			const dir = folderDir(relPath);
			const newRel = await MarkdownHandle.uniqueRelPath(source, dir, `${handle.title} copy`);
			const newTitle = newRel.split('/').pop()!.replace(/\.md$/i, '');
			const copy = await MarkdownHandle.create(
				source,
				newTitle,
				newRel,
				handle.tags.map((t) => t.id),
				JSON.parse(JSON.stringify(handle.properties))
			);
			await copy.saveContent(body);
			await pageStyles.copy(handle, copy, newRel);
			onDuplicated?.(copy);
		} catch (e) {
			onError(e, "This note couldn't be duplicated.", duplicateDoc);
		}
	}

	let copyOpen = $state(false);

	async function copyOut(folder: string) {
		try {
			onDuplicated?.(await copyToNotes(handle as MarkdownHandle, folder));
		} catch (e) {
			onError(e, describeShareError(e), () => copyOut(folder));
		}
	}

	async function revealDoc() {
		try {
			await flushAll();
			await revealItemInDir(`${source.path}/${relPath}`);
		} catch (e) {
			console.error('reveal failed', e);
		}
	}

	function onMenuSelect(value: string) {
		if (value === 'delete') {
			confirmingDelete = true;
			return;
		}
		menuOpen = false;
		if (value === 'history') historyOpen = !historyOpen;
		if (value === 'props') propsOpen = !propsOpen;
		if (value === 'parent') onOpenFolder?.(locPlace.id, locPlace.name);
		if (value === 'share') shareOpen = true;
		if (value === 'move') folderOpen = true;
		if (value === 'duplicate') duplicateDoc();
		if (value === 'copy-out') copyOpen = true;
		if (value === 'reveal') revealDoc();
		if (value === 'confirm-delete') onDelete?.();
		if (value === 'leave') onLeave?.();
	}

	onMount(() => {
		if (wasNew) {
			titleInput?.focus();
			titleInput?.select();
		}
		// the handle this hero mounted with: by teardown the prop may have moved on, and it is
		// this document's opening that wants recording
		const opened = handle;
		return () => opened?.markOpened();
	});
</script>

{#snippet navArrows()}
	<div
		class="nav"
		data-still
		class:over={navOver}
		bind:this={navEl}
		style:left="{navAt.x}px"
		style:top="{navAt.y}px"
	>
		<button
			class="nav-arrow"
			type="button"
			aria-label="Back"
			title={back ? `Back to ${back.label}` : undefined}
			disabled={!back}
			onclick={() => back?.go()}
		>
			<ArrowLeft size={14} strokeWidth={1.75} />
		</button>
		<button
			class="nav-arrow"
			type="button"
			aria-label="Forward"
			title={forward ? `Forward to ${forward.label}` : undefined}
			disabled={!forward}
			onclick={() => forward?.go()}
		>
			<ArrowRight size={14} strokeWidth={1.75} />
		</button>
	</div>
{/snippet}

{#snippet syncHeader()}
	<span class="sync-head">
		<SyncMark sourceId={source.id} docId={handle.id} size={13} text />
	</span>
{/snippet}

<div class="doc-hero">
	<div class="hero-inner" class:tight={navEl && navTight} bind:this={innerEl}>
		{#if back || forward}{@render navArrows()}{/if}
		<div
			class="head-row"
			class:bar
			class:soft
			class:stacked
			class:hosted={!!metaHost}
			bind:this={headEl}
			bind:clientWidth={rowWidth}
		>
			<div class="title-line" bind:clientWidth={lineWidth}>
				<span class="title-left">
					<span class="title-field">
						<span
							class="title-ghost"
							class:marked={titleMarks.length}
							bind:offsetWidth={titleWidth}
						>
							{#if titleMarks.length}{@html highlightTitle(title, titleMarks)}{:else}{title ||
									' '}{/if}
						</span>
						<input
							class="title-input"
							class:invalid={titleTaken || titleIllegal}
							title={titleIllegal
								? (segmentProblem(`${title.trim()}${ext}`) ?? undefined)
								: titleTaken
									? 'A note with this name is already in this folder.'
									: undefined}
							bind:this={titleInput}
							bind:value={title}
							readonly={locked || (guest && !isNote)}
							use:nameGuard
							onblur={commitTitle}
							onkeydown={onTitleKeydown}
							spellcheck="false"
						/>
					</span>
				</span>
				<div class="top-actions">
					{#if !actionsInMenu}
						<span class="collapsible" bind:offsetWidth={actionsMeasured}>
							{#if isNote}
								<ShareMark
									sourceId={source.id}
									{relPath}
									docId={handle.id}
									onOpen={() => (shareOpen = true)}
								/>
							{/if}
							{#if showSync && hasSync && !denied}
								<span class="props-chip meta-off">
									<SyncMark sourceId={source.id} docId={handle.id} size={13} />
								</span>
							{/if}
							{#if isNote && !bar}
								<button
									class="props-chip history-chip"
									class:open={historyOpen}
									title="Last updated. {historyOpen ? 'Hide' : 'Show'} history"
									onclick={() => (historyOpen = !historyOpen)}
								>
									{formatDateFriendly(handle.updatedAt)}
								</button>
							{:else}
								<span class="props-chip history-chip meta-off">
									{#if bar}<History size={12} strokeWidth={1.75} />{/if}
									<span>{formatDateFriendly(handle.updatedAt)}</span>
								</span>
							{/if}
						</span>
					{/if}
					{#if denied}
						<button
							class="props-chip fm-error"
							class:open={deniedMenuOpen}
							bind:this={deniedAnchor}
							title="Your edits are only on this device"
							onclick={() => (deniedMenuOpen = !deniedMenuOpen)}
						>
							<TriangleAlert size={12} strokeWidth={1.75} />
						</button>
					{/if}
					{#if frontmatterError}
						<button
							class="props-chip fm-error"
							class:open={fmMenuOpen}
							bind:this={fmAnchor}
							title="Frontmatter couldn't be parsed"
							onclick={() => (fmMenuOpen = !fmMenuOpen)}
						>
							<TriangleAlert size={12} strokeWidth={1.75} />
						</button>
					{/if}
				</div>
				<button
					class="kebab"
					bind:this={menuAnchor}
					title="More"
					onclick={() => (menuOpen = !menuOpen)}
				>
					<EllipsisVertical size={15} strokeWidth={1.75} />
				</button>
			</div>

			<div
				class="meta-row"
				role="toolbar"
				tabindex="-1"
				aria-label="Properties"
				data-arrows=".loc-chip:enabled, .tags-chip, .tag.from-text, .date, .check, .prop"
				onkeydown={(e) => barKey(e, leaveProps)}
				bind:this={metaRow}
			>
				<button
					class="loc-chip"
					bind:this={pickAnchor}
					title={opensPlace
						? `Open ${fullPath}`
						: canMove
							? `Move document from ${fullPath}`
							: fullPath}
					disabled={!canMove && !opensPlace}
					onclick={(e) => {
						if (opensPlace) onOpenFolder?.(locPlace.id, locPlace.name, !!openHow(e));
						else folderOpen = !folderOpen;
					}}
				>
					{#if project?.emoji}
						<span class="loc-emoji">{project.emoji}</span>
					{:else if project}
						<Bookmark size={14} strokeWidth={1.75} />
					{:else}
						<FolderInput size={14} strokeWidth={1.75} />
					{/if}
					<span class="loc-part src">{project?.slug ?? srcName}</span>
					{#each locParts as part}
						<span class="crumb-sep">/</span>
						<span class="loc-part">{part}</span>
					{/each}
				</button>
				<span
					class="tags-chip"
					class:has-tags={chipTags.length > 0}
					hidden={locked && !chipTags.length}
					class:editing={tagMenuOpen}
					bind:this={tagAnchor}
					role="button"
					tabindex="-1"
					title={tagMenuOpen || locked ? '' : 'Edit tags'}
					onclick={() => !locked && (tagMenuOpen = !tagMenuOpen)}
					onkeydown={(e) => {
						if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
						e.preventDefault();
						if (!locked) tagMenuOpen = !tagMenuOpen;
					}}
				>
					{#each chipTags as t (t.id)}
						{@const TagIcon = tagIcon(t.id)}
						{#if confirmingId === t.id}
							<span
								class="tag confirm"
								role="presentation"
								onclick={(e) => e.stopPropagation()}
								onpointerleave={() => (confirmingId = null)}
							>
								<TagIcon size={12} strokeWidth={1.75} />{t.slug}
								<button class="tag-yes" type="button" onclick={() => toggleTag(t)}>Confirm</button>
								<button
									class="tag-x"
									type="button"
									tabindex="-1"
									aria-label="Keep {t.slug}"
									onclick={() => (confirmingId = null)}
								>
									<X size={9} strokeWidth={2.5} />
								</button>
							</span>
						{:else}
							<span class="tag">
								<TagIcon size={12} strokeWidth={1.75} />{t.slug}
								{#if tagMenuOpen}
									<button
										class="tag-x"
										type="button"
										tabindex="-1"
										aria-label="Remove {t.slug}"
										onclick={(e) => {
											e.stopPropagation();
											askToggle(t);
										}}
									>
										<X size={11} strokeWidth={2} />
									</button>
								{/if}
							</span>
						{/if}
					{/each}
					{#if !chipTags.length}
						<span class="add-tags">
							<Plus size={14} strokeWidth={1.75} />Tag
						</span>
					{/if}
				</span>
				{#each textOnlyTags as t (t.slug)}
					{@const TagIcon = tagIcon(t.slug)}
					<button
						class="tag from-text"
						type="button"
						title="Tagged in the text. Click to find it"
						onclick={() => onTextTag?.(t.slug)}
					>
						<TagIcon size={12} strokeWidth={1.75} />{t.slug}
					</button>
				{/each}
				{#if isTodo}
					<TodoCard {handle} version={tagsSaved} onRemove={removeTodo} soft {todayHost} />
				{/if}
				<DocProperties
					{handle}
					open={propsOpen}
					inline
					place={project?.unit}
					onCount={(n) => (propCount = n)}
					{onError}
				/>
				{@render extra?.()}
			</div>
		</div>
	</div>
</div>

<div use:portal={metaHost?.closest<HTMLElement>('.content-area')}>
	<Menu
		bind:open={menuOpen}
		anchor={menuAnchor}
		items={menuItems}
		onSelect={onMenuSelect}
		minWidth={140}
		header={syncInMenu ? syncHeader : undefined}
	/>

	<Menu
		bind:open={fmMenuOpen}
		anchor={fmAnchor}
		items={fmItems}
		onSelect={onFmSelect}
		minWidth={220}
	>
		{#snippet header()}
			<div class="fm-error-head">
				<span class="fm-error-title">Frontmatter couldn't be parsed</span>
				<span class="fm-error-msg">{frontmatterError}</span>
				<span class="fm-error-msg">
					Fix it in place, keep it as text under new frontmatter, or rebuild from what the app has
					(tags and properties in the block are not recovered).
				</span>
			</div>
		{/snippet}
	</Menu>
	<Menu
		bind:open={deniedMenuOpen}
		anchor={deniedAnchor}
		items={deniedItems}
		onSelect={onDeniedSelect}
		minWidth={220}
	>
		{#snippet header()}
			<div class="fm-error-head">
				<span class="fm-error-title">You can view this note but not change it</span>
				<span class="fm-error-msg">
					Your edits are only on this device. Restoring replaces them with the shared version.
				</span>
			</div>
		{/snippet}
	</Menu>
	{#if isNote}
		<ShareDialog
			bind:open={shareOpen}
			name={handle.title}
			sourceId={source.id}
			path={relPath}
			docId={handle.id}
		/>
	{/if}

	<MoveDialog bind:open={copyOpen} value={currentFolderId} name={title} copy onMove={copyOut} />
	<MoveDialog
		bind:open={folderOpen}
		value={currentFolderId}
		name={title}
		onMove={(id) => onPickFolder(id)}
	/>
	<TagMenu
		bind:open={tagMenuOpen}
		anchor={tagAnchor}
		selectedIds={[...tagList.map((t) => t.id), ...textTagPlaces.keys()]}
		inText={textTagPlaces}
		onToggle={askToggle}
		onCreate={createTag}
		onMutated={tagsMutated}
		builtinAddOnly
	/>
</div>

<style>
	.doc-hero {
		flex-shrink: 0;
	}

	.hero-inner {
		position: relative;
		max-width: var(--page-max-width, 1200px);
		margin: 0 auto;
		padding: 34px 24px 32px;
	}

	.hero-inner.tight {
		padding-top: 46px;
	}

	.top-actions,
	.collapsible {
		display: flex;
		align-items: center;
		flex-shrink: 0;
		gap: 4px;
	}

	.title-line {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.head-row.bar {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}

	.head-row.bar .title-line {
		display: contents;
	}

	.head-row.bar .title-left {
		flex: 0 1 auto;
		max-width: 45%;
	}

	.head-row.bar .title-ghost,
	.head-row.bar .title-input {
		font-size: 18px;
		font-weight: 400;
	}

	.head-row.bar .meta-row {
		order: 1;
		flex: 1 1 0;
		flex-wrap: nowrap;
		margin-top: 0;
		overflow: hidden;
	}

	.head-row.bar .meta-row :global(*) {
		flex-shrink: 0;
		flex-wrap: nowrap;
	}

	.head-row.bar.stacked {
		flex-wrap: wrap;
	}

	.head-row.bar.stacked .title-left {
		flex: 1 1 0;
		max-width: none;
	}

	.head-row.bar.hosted .title-left {
		flex: 1 1 0;
		max-width: none;
	}

	.head-row.bar.stacked .top-actions,
	.head-row.bar.stacked .kebab {
		flex-shrink: 0;
	}

	.head-row.bar.stacked .meta-row {
		order: 4;
		flex: 1 1 100%;
		flex-wrap: wrap;
		overflow: visible;
	}

	.head-row.bar.stacked .meta-row::before {
		display: none;
	}

	.head-row.bar .meta-row::before {
		content: '';
		flex-shrink: 0;
		width: 1px;
		height: 16px;
		margin-right: 4px;
		background: var(--color-border);
	}

	.head-row.bar .top-actions {
		order: 2;
	}

	.head-row.bar .kebab {
		order: 3;
	}

	.title-left {
		display: flex;
		align-items: baseline;
		flex: 1 1 auto;
		min-width: 0;
	}

	.title-field {
		position: relative;
		display: inline-flex;
		min-width: 0;
		max-width: calc(100% + 18px);
		padding-right: 18px;
		margin-right: -18px;
		overflow: hidden;
	}

	/* Pinned: the hero is the editor's header, so it would inherit the document's 1.6
	   line-height and the 22px kebab beside the title would no longer centre on it. */
	.title-ghost,
	.title-input {
		font-family: var(--font-ui);
		font-size: 18px;
		font-weight: 600;
		line-height: 22px;
		letter-spacing: -0.01em;
		padding: 0;
	}

	.title-ghost {
		white-space: pre;
		visibility: hidden;
	}

	.title-ghost.marked {
		visibility: visible;
		color: transparent;
	}

	.title-ghost :global(mark) {
		background: var(--search-mark-bg, rgba(255, 200, 0, 0.35));
		color: transparent;
		border-radius: 2px;
	}

	.title-input {
		position: absolute;
		inset: 0;
		width: 100%;
		border: none;
		outline: none;
		background: transparent;
		color: var(--color-text-primary);
		text-overflow: ellipsis;
	}

	.title-input.invalid {
		text-decoration: underline;
		text-decoration-color: var(--error-fg);
		text-underline-offset: 3px;
	}

	.kebab {
		display: flex;
		margin-left: -6px;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		flex-shrink: 0;
		padding: 0;
		border: none;
		border-radius: 5px;
		background: transparent;
		color: var(--color-ui-dulled);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.nav {
		position: fixed;
		z-index: 4;
		display: inline-flex;
		gap: 4px;
		padding: 2px;
		border-radius: 999px;
	}

	.nav.over {
		background: var(--color-surface);
		box-shadow: var(--menu-shadow);
	}

	.nav-arrow {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		flex-shrink: 0;
		padding: 0;
		border: none;
		border-radius: 5px;
		background: transparent;
		color: var(--color-ui-dulled);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.nav.over .nav-arrow {
		border-radius: 999px;
	}

	.nav-arrow:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.nav-arrow:disabled {
		opacity: 0.35;
		pointer-events: none;
	}

	.kebab:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	/* ── Metadata ── */
	.meta-row {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 2px;
		min-width: 0;
		margin: 6px 0 0 -8px;
		font-family: var(--font-ui);
		font-size: 13px;
		line-height: 24px;
		color: var(--color-ui-muted);
	}

	.loc-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-width: 0;
		height: 24px;
		padding: 0 8px;
		border: none;
		border-radius: 6px;
		background: var(--chip-bg);
		color: var(--color-ui-muted);
		font-family: var(--font-ui);
		font-size: 12px;
		white-space: nowrap;
		cursor: pointer;
		transition: color 120ms ease;
	}

	.loc-chip:hover {
		color: var(--color-text-primary);
	}

	.loc-chip :global(svg) {
		color: var(--color-ui-muted);
		flex-shrink: 0;
	}

	.loc-emoji {
		font-size: 11px;
		line-height: 1;
	}

	.loc-part {
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.loc-part.src {
		color: var(--color-text-secondary);
	}

	.crumb-sep {
		opacity: 0.5;
	}

	.props-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
		height: 24px;
		padding: 0 6px;
		border: none;
		border-radius: 5px;
		background: transparent;
		color: var(--color-ui-muted);
		font-family: var(--font-ui);
		font-size: 12px;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.props-chip:hover,
	.props-chip.open {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	.sync-head {
		display: flex;
		max-width: 240px;
		padding: 2px 4px;
	}

	.props-chip.history-chip {
		padding: 0 8px;
		border-radius: 6px;
		background: var(--chip-bg);
	}

	.props-chip.history-chip:hover,
	.props-chip.history-chip.open {
		background: var(--chip-bg-hover);
	}

	.props-chip.history-chip.meta-off:hover {
		background: var(--chip-bg);
	}

	.head-row.bar .props-chip.history-chip {
		padding: 0 6px;
		background: transparent;
	}

	.props-chip.meta-off {
		cursor: default;
	}

	.props-chip.meta-off:hover {
		background: transparent;
		color: var(--color-ui-muted);
	}

	.props-chip.fm-error {
		color: var(--error-fg);
	}

	.props-chip.fm-error:hover,
	.props-chip.fm-error.open {
		background: var(--error-bg);
		color: var(--error-fg);
	}

	.fm-error-head {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 2px 6px;
		max-width: 260px;
	}

	.fm-error-title {
		font-size: 12px;
		font-weight: 500;
		color: var(--color-text-primary);
	}

	.fm-error-msg {
		font-size: 11px;
		line-height: 1.35;
		color: var(--color-ui-muted);
		overflow-wrap: anywhere;
	}

	.head-row.soft .title-ghost,
	.head-row.soft .title-input {
		font-size: 22px;
		line-height: 30px;
		letter-spacing: -0.016em;
	}

	.head-row.soft .props-chip.history-chip:not(:hover):not(.open) {
		background: transparent;
	}

	.meta-row .loc-chip {
		gap: 6px;
		background: transparent;
		font-size: 13px;
	}

	.meta-row .loc-chip:enabled:hover {
		background: var(--chip-bg-hover);
	}

	.meta-row .loc-emoji {
		display: inline-flex;
		justify-content: center;
		width: 14px;
		font-size: 12px;
	}

	.meta-row .tag {
		gap: 4px;
		height: 22px;
		padding: 0 9px;
		font-size: 12px;
		line-height: 22px;
	}

	.meta-row .tag-x {
		width: 16px;
		height: 16px;
		margin: 0 -5px 0 0;
	}

	.meta-row .tags-chip {
		order: 1;
		margin-left: 8px;
	}

	.meta-row .tag.from-text {
		order: 1;
		margin-left: 8px;
	}

	.meta-row .add-tags {
		gap: 6px;
		margin-left: -8px;
		padding: 0 8px;
		border-radius: 6px;
		background: transparent;
		color: var(--color-ui-dulled);
		font-size: 13px;
	}

	.meta-row .tags-chip:hover .add-tags {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	/* ── Tags ── */
	.tags-chip[hidden] {
		display: none;
	}

	.tags-chip {
		position: relative;
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		min-width: 0;
		padding: 0;
		border: none;
		background: transparent;
		cursor: pointer;
	}

	.add-tags {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		height: 24px;
		padding: 0 9px 0 6px;
		border-radius: 999px;
		background: var(--chip-bg);
		color: var(--color-ui-muted);
		font-family: var(--font-ui);
		font-size: 11px;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.tags-chip:hover .add-tags {
		background: var(--chip-bg-hover);
		color: var(--color-text-secondary);
	}

	.tag {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		height: 24px;
		padding: 0 9px 0 6px;
		border-radius: 999px;
		background: var(--chip-bg);
		color: var(--color-ui-dulled);
		font-family: var(--font-ui);
		font-size: 11px;
	}

	.tag :global(svg) {
		opacity: 0.7;
	}

	.tags-chip:hover .tag {
		background: var(--chip-bg-hover);
	}

	/* a tag from the note's text: outlined, since the bar can't edit it */
	.tag.from-text {
		border: 1px solid var(--color-border);
		background: transparent;
		cursor: pointer;
	}

	.tag.from-text:hover {
		color: var(--color-text-secondary);
		border-color: var(--color-ui-muted);
	}

	/* editing: the chip row is the field; chips get an × and a query input joins the end */
	.tag-x {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 14px;
		height: 14px;
		margin: 0 -4px 0 1px;
		padding: 0;
		border: none;
		border-radius: 50%;
		background: transparent;
		color: inherit;
		opacity: 0.55;
		cursor: pointer;
	}

	.tag.confirm {
		gap: 5px;
		color: var(--color-text-primary);
	}

	.tag-yes {
		height: 18px;
		padding: 0 7px;
		border: none;
		border-radius: 999px;
		background: transparent;
		color: var(--error-fg);
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}

	.tag-yes:hover {
		background: rgba(127, 127, 127, 0.2);
	}

	.tag-x:hover {
		opacity: 1;
		background: rgba(127, 127, 127, 0.25);
	}

	.tags-chip:focus-visible {
		box-shadow: none;
	}

	.tags-chip:focus-visible :is(.tag, .add-tags) {
		box-shadow: inset 0 0 0 1.5px var(--focus-ring);
	}
</style>
