<script module lang="ts">
	import { listSources as allSources, type Source as SourceRow } from '#lib/models/Source.js';
	import FolderModel from '#lib/models/Folder.js';

	let pendingLists: Promise<[FolderModel[], SourceRow[]]> | null = null;

	function sharedLists(): Promise<[FolderModel[], SourceRow[]]> {
		if (!pendingLists) {
			pendingLists = Promise.all([FolderModel.list(), allSources()]);
			const clear = () => setTimeout(() => (pendingLists = null), 1000);
			pendingLists.then(clear, clear);
		}
		return pendingLists;
	}
</script>

<script lang="ts">
	import { highlightTitle } from '#lib/util/dom.js';
	import { invoke } from '@tauri-apps/api/core';
	import { reportError, type ReportError } from '#lib/overlays.svelte.js';
	import { moveNote } from '#lib/views/move.svelte.js';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import type { AnyDoc } from '#lib/models/Doc.js';
	import { getSource, sourceName, listSources, type Source } from '#lib/models/Source.js';
	import Folder, { folderId, folderIdPath, folderIdSource } from '#lib/models/Folder.js';
	import { isAssignedUnit, listSavedViewJSON } from '#lib/models/View.svelte.js';
	import { foldersHidden } from '#lib/models/Settings.svelte.js';
	import type Tag from '#lib/models/Tag.js';
	import { tagId } from '#lib/models/Tag.js';
	import { formatDateFriendly } from '#lib/views/dateFormat.js';
	import { folderDir, fileName } from '#lib/views/fieldValue.js';
	import { folderPath } from '#lib/views/FaceRows.svelte.js';
	import { isValidSegment, nameGuard, segmentProblem } from '#lib/util/paths.js';
	import type { MenuEntry } from '#lib/overlays.svelte.js';
	import Menu from '../ui/Menu.svelte';
	import SyncMark from '../ui/SyncMark.svelte';
	import ShareMark from '../ui/ShareMark.svelte';
	import ShareDialog from '../dialogs/ShareDialog.svelte';
	import { copyToNotes, describeShareError, restoreShared } from '#lib/services/cloud.js';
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
		ArrowUpRight,
		Bookmark,
		Users
	} from '@lucide/svelte';
	import { tagIcon } from '#lib/views/filterDisplay.js';
	import { onMount, untrack, type Component, type Snippet } from 'svelte';
	import { revealItemInDir } from '@tauri-apps/plugin-opener';
	import { flushAll } from '#lib/services/platform.js';

	type Place = { label: string; icon: Component; emoji?: string; go: () => void };

	let {
		handle,
		onDelete,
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
		onError = reportError,
		extra,
		bar = false,
		metaHost,
		titleMarks = [],
		showSync = false
	}: {
		handle: AnyDoc;
		onDelete?: () => void;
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
		onError?: ReportError;
		/** extra items for the end of the meta row, like a pdf's edition chip */
		extra?: Snippet;
		bar?: boolean;
		metaHost?: HTMLElement | null;
		titleMarks?: number[];
		showSync?: boolean;
	} = $props();

	const isNote = $derived(handle instanceof MarkdownHandle);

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
	let folderList: Folder[] = $state([]);
	let sources: Source[] = $state([]);
	let tagList: Tag[] = $state(untrack(() => (loaded ? handle.tags : [])));

	$effect(() => {
		if (loaded) tagList = handle.tags;
	});

	const folders = $derived(folderList);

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

	function onTitleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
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
		const target =
			sources.find((s) => s.id === targetSourceId) ?? (await getSource(targetSourceId));
		const dir = path ?? folderIdPath(groupId);
		const file = fileName(relPath);
		const newRel = dir ? `${dir}/${file}` : file;
		if (target.id === source.id && newRel === relPath) return;
		try {
			if (!(await moveNote(handle, target, newRel)) || handle.deletedAt) return;
			source = target;
			folderList = await Folder.list();
		} catch (e) {
			onError(e, "This note couldn't be moved.", () => onPickFolder(groupId, path));
		}
	}

	// ── Kebab menu ─────────────────────────────────────────────────────────────
	let menuOpen = $state(false);
	let menuAnchor: HTMLElement | null = $state(null);

	// The back card sits above the title, and lifts off to float at the top of the scroller once
	// the reader scrolls past it. Its slot keeps the space so the document doesn't jump
	let innerEl: HTMLElement | null = $state(null);
	let innerWidth = $state(0);
	let backSlot: HTMLElement | null = $state(null);
	let backEl: HTMLElement | null = $state(null);
	let floating = $state(false);
	let floatAt = $state({ x: 0, y: 0 });
	const FLOAT_INSET = 14;
	$effect(() => {
		void innerWidth;
		const slot = backSlot;
		const inner = innerEl;
		if (!slot || !inner) return;
		let scroller: HTMLElement | null = slot.parentElement;
		while (scroller) {
			const oy = getComputedStyle(scroller).overflowY;
			if (oy === 'auto' || oy === 'scroll') break;
			scroller = scroller.parentElement;
		}
		if (!scroller) return;
		const update = () => {
			const top = scroller!.getBoundingClientRect().top + FLOAT_INSET;
			const r = slot.getBoundingClientRect();
			floating = r.top < top;
			floatAt = { x: r.left, y: top };
		};
		update();
		scroller.addEventListener('scroll', update, { passive: true });
		window.addEventListener('resize', update);
		return () => {
			scroller!.removeEventListener('scroll', update);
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
	$effect(() => {
		const row = metaRow;
		if (!row) return;
		const mark = () => {
			for (const sep of row.querySelectorAll<HTMLElement>('[data-sep]')) {
				const next = sep.nextElementSibling;
				const wrapped =
					!next || next.getBoundingClientRect().top >= sep.getBoundingClientRect().bottom;
				sep.style.visibility = wrapped ? 'hidden' : '';
			}
		};
		const resize = new ResizeObserver(mark);
		resize.observe(row);
		const mutate = new MutationObserver(mark);
		mutate.observe(row, { childList: true, subtree: true });
		mark();
		return () => {
			resize.disconnect();
			mutate.disconnect();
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
	const locked = $derived(!cloudStatus.canEdit(source.id, relPath, handle.id));
	const denied = $derived(cloudStatus.denied(source.id, relPath, handle.id));

	const syncInMenu = $derived(hasSync && (!showSync || actionsInMenu));

	const menuItems: MenuEntry[] = $derived([
		...((bar ? showProps : actionsInMenu)
			? ([
					...(isNote && !bar
						? [
								{
									value: 'history',
									label: historyOpen ? 'Hide history' : 'Show history',
									icon: History
								}
							]
						: []),
					...(showProps
						? [
								{
									value: 'props',
									label: propsOpen ? 'Hide properties' : 'Show properties',
									icon: SlidersHorizontal
								}
							]
						: []),
					{ kind: 'divider' }
				] as MenuEntry[])
			: []),
		...(onOpenFolder
			? [{ value: 'parent', label: `Go to ${locPlace.kind}`, icon: FolderOpen } as MenuEntry]
			: []),
		...(isNote ? [{ value: 'share', label: 'Share…', icon: Users } as MenuEntry] : []),
		...(guest ? [] : [{ value: 'move', label: 'Move to…', icon: FolderInput } as MenuEntry]),
		...(isNote && cloudStatus.canPlace(source.id, folderDir(relPath))
			? [{ value: 'duplicate', label: 'Duplicate document', icon: Copy } as MenuEntry]
			: []),
		...(isNote && guest
			? [{ value: 'copy-out', label: 'Copy to your notes…', icon: FolderInput } as MenuEntry]
			: []),
		{ value: 'reveal', label: 'Reveal in file manager', icon: ExternalLink },
		...(guest
			? []
			: [
					(confirmingDelete
						? { value: 'confirm-delete', label: 'Confirm delete', icon: Trash2, danger: true }
						: {
								value: 'delete',
								label: 'Delete document',
								icon: Trash2,
								keepOpen: true
							}) as MenuEntry
				])
	]);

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
	}

	onMount(() => {
		if (wasNew) {
			titleInput?.focus();
			titleInput?.select();
		}
		sharedLists()
			.then(([fs, ss]) => {
				folderList = fs;
				sources = ss;
			})
			.catch(() => {});
		// the handle this hero mounted with: by teardown the prop may have moved on, and it is
		// this document's opening that wants recording
		const opened = handle;
		return () => opened?.markOpened();
	});
</script>

{#snippet place(p: Place)}
	<span class="place">
		{#if p.emoji}
			<span class="place-emoji">{p.emoji}</span>
		{:else}
			<p.icon size={12} strokeWidth={1.75} />
		{/if}
		<span class="place-label">{p.label}</span>
	</span>
{/snippet}

{#snippet backCard()}
	{#if back || forward}
		<div class="back-slot" bind:this={backSlot}>
			<div
				class="nav"
				class:floating
				bind:this={backEl}
				style:left={floating ? `${floatAt.x}px` : null}
				style:top={floating ? `${floatAt.y}px` : null}
			>
				{#if back}
					<button class="chip" type="button" title={back.label} onclick={back.go}>
						<span class="arrow"><ArrowLeft size={14} strokeWidth={2} /></span>
						{@render place(back)}
					</button>
				{/if}
				{#if forward}
					<button class="chip" type="button" title={forward.label} onclick={forward.go}>
						{@render place(forward)}
						<span class="arrow"><ArrowRight size={14} strokeWidth={2} /></span>
					</button>
				{/if}
			</div>
		</div>
	{/if}
{/snippet}

{#snippet syncHeader()}
	<span class="sync-head">
		<SyncMark sourceId={source.id} docId={handle.id} size={13} text />
	</span>
{/snippet}

<div class="doc-hero">
	<div class="hero-inner" bind:this={innerEl} bind:clientWidth={innerWidth}>
		{#if back || forward}{@render backCard()}{/if}
		<div class="head-row" class:bar class:stacked class:hosted={!!metaHost} bind:this={headEl} bind:clientWidth={rowWidth}>
			<div class="title-line" bind:clientWidth={lineWidth}>
				<span class="title-left">
					<span class="title-field">
						<span class="title-ghost" class:marked={titleMarks.length} bind:offsetWidth={titleWidth}
							>{#if titleMarks.length}{@html highlightTitle(title, titleMarks)}{:else}{title ||
									' '}{/if}</span
						>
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
							readonly={locked}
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
									text={!bar}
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
									title={historyOpen ? 'Hide history' : 'Show history'}
									onclick={() => (historyOpen = !historyOpen)}
								>
									<History size={12} strokeWidth={1.75} />
									<span>Updated {formatDateFriendly(handle.updatedAt)}</span>
								</button>
							{:else}
								<span class="props-chip history-chip meta-off">
									<History size={12} strokeWidth={1.75} />
									<span>{bar ? '' : 'Updated '}{formatDateFriendly(handle.updatedAt)}</span>
								</span>
							{/if}
							{#if showProps && !bar}
								<button
									class="props-chip"
									class:open={propsOpen}
									title={propsOpen ? 'Hide properties' : 'Show properties'}
									onclick={() => (propsOpen = !propsOpen)}
								>
									<SlidersHorizontal size={12} strokeWidth={1.75} />
									<span class="props-count">{propCount}</span>
								</button>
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

			<div class="meta-row" bind:this={metaRow}>
				<span class="loc-stack" class:stacked={!!onOpenFolder && showOpenFolder}>
					<button
						class="loc-chip"
						class:icon-only={bar}
						bind:this={pickAnchor}
						title={guest ? fullPath : `Move document from ${fullPath}`}
						disabled={guest}
						onclick={() => (folderOpen = !folderOpen)}
					>
						{#if project?.emoji}
							<span class="loc-emoji">{project.emoji}</span>
						{:else if project}
							<Bookmark size={12} />
						{:else}
							<FolderInput size={12} />
						{/if}
						{#if !bar}
							<span class="loc-part src">{project?.slug ?? srcName}</span>
							{#each locParts as part}
								<span class="crumb-sep">/</span>
								<span class="loc-part">{part}</span>
							{/each}
						{/if}
					</button>
					{#if onOpenFolder && showOpenFolder}
						<button
							class="loc-open"
							type="button"
							title="Open {locPlace.kind} in a new tab"
							onclick={() => onOpenFolder(locPlace.id, locPlace.name, true)}
						>
							<ArrowUpRight size={12} />
						</button>
					{/if}
				</span>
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
								<TagIcon size={11} />{t.slug}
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
								<TagIcon size={11} />{t.slug}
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
									<X size={9} strokeWidth={2.5} />
								</button>
							</span>
						{/if}
					{/each}
					{#if !chipTags.length}
						<span class="add-tags"><Plus size={11} />tag</span>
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
						<TagIcon size={11} />{t.slug}
					</button>
				{/each}
				{#if isTodo}
					<span class="meta-sep" data-sep></span>
					<TodoCard {handle} version={tagsSaved} onRemove={removeTodo} />
				{/if}
				<DocProperties
					{handle}
					open={propsOpen}
					inline
					onCount={(n) => (propCount = n)}
					{onError}
				/>
				{@render extra?.()}
			</div>
		</div>
	</div>
</div>

<Menu
	bind:open={menuOpen}
	anchor={menuAnchor}
	items={menuItems}
	onSelect={onMenuSelect}
	minWidth={140}
	header={syncInMenu ? syncHeader : undefined}
/>

<Menu bind:open={fmMenuOpen} anchor={fmAnchor} items={fmItems} onSelect={onFmSelect} minWidth={220}>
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

	.meta-sep {
		flex-shrink: 0;
		width: 1px;
		height: 16px;
		margin: 0 4px;
		background: var(--color-border);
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

	.loc-chip.icon-only {
		justify-content: center;
		width: 24px;
		padding: 0;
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

	/* A small card naming the place the reader came from: arrow, then the place's own icon
	   and name. It floats at the top of the scroller once scrolled past; the slot holds its
	   space so the document doesn't jump when it lifts off. */
	/* The slot is its own row above the title */
	.back-slot {
		position: absolute;
		top: 2px;
		left: 24px;
		right: 24px;
		height: 24px;
	}

	.nav {
		display: inline-flex;
		gap: 4px;
		height: 24px;
		max-width: 100%;
	}

	.nav.floating {
		position: fixed;
		z-index: 4;
	}

	.chip {
		display: inline-flex;
		align-items: stretch;
		min-width: 0;
		max-width: 200px;
		padding: 0;
		border: none;
		border-radius: 6px;
		background: var(--chip-bg);
		overflow: hidden;
		font-family: var(--font-ui);
		font-size: 12px;
		font-weight: 500;
		color: var(--color-text-secondary);
		cursor: pointer;
		transition: background-color 120ms ease;
	}

	.chip:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.nav.floating .chip {
		background: linear-gradient(var(--chip-bg), var(--chip-bg)), var(--color-surface);
		box-shadow: var(--menu-shadow);
	}

	.nav.floating .chip:hover {
		background: linear-gradient(var(--chip-bg-hover), var(--chip-bg-hover)), var(--color-surface);
	}

	.arrow {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		padding: 0 7px;
		background: var(--accent-a14);
		color: var(--color-accent);
	}

	.place {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-width: 0;
		padding: 0 8px 0 7px;
	}

	.place > :global(svg) {
		flex-shrink: 0;
	}

	.place-emoji {
		font-size: 10px;
		line-height: 1;
	}

	.place-label {
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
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
		gap: 6px;
		min-width: 0;
		margin-top: 10px;
		font-family: var(--font-ui);
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.loc-stack {
		display: inline-flex;
		min-width: 0;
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

	.loc-stack.stacked .loc-chip {
		border-radius: 6px 0 0 6px;
	}

	.loc-open {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		height: 24px;
		margin-left: 1px;
		padding: 0 6px;
		border: none;
		border-radius: 0 6px 6px 0;
		background: var(--chip-bg);
		color: var(--color-ui-muted);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.loc-open:hover {
		background: var(--chip-bg-hover);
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

	.props-count {
		color: var(--color-ui-dulled);
	}

	.props-chip:hover .props-count,
	.props-chip.open .props-count {
		color: var(--color-text-secondary);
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
</style>
