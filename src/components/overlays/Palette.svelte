<script lang="ts">
	import { modal } from '#lib/focus.js';
	import { reportError } from '#lib/overlays.svelte.js';
	import { mark } from '#lib/overlays.svelte.js';
	import { tick, untrack } from 'svelte';
	import {
		Search,
		FileText,
		ArrowUpRight,
		Columns2,
		Funnel,
		Folder as FolderIcon,
		FolderInput,
		TextAlignStart,
		CornerDownLeft,
		SlashSquare,
		LayoutPanelTop,
		ChevronRight,
		Bookmark,
		FolderPlus,
		Pin,
		Plus
	} from '@lucide/svelte';
	import type { Component } from 'svelte';
	import PdfIcon from '../ui/PdfIcon.svelte';
	import type Session from '#lib/models/Session.svelte.js';
	import type { SearchResult } from '#lib/services/search.js';
	import { searchDocuments } from '#lib/services/search.js';
	import { select } from '#lib/services/db.js';
	import {
		listSources,
		sourceName,
		getDefaultSourceId,
		getSource,
		touchSource,
		type Source
	} from '#lib/models/Source.js';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import Doc from '#lib/models/Doc.js';
	import { OPEN_AT_PAGE } from '#lib/pdf/citation.js';
	import Tag from '#lib/models/Tag.js';
	import Folder, { folderId, folderIdPath, folderIdSource } from '#lib/models/Folder.js';
	import { foldersHidden } from '#lib/models/Settings.svelte.js';
	import View, { listSavedViewJSON, sanitizeName } from '#lib/models/View.svelte.js';
	import { actions, isMac, keysFor, keyTokens, type Action } from '#lib/shortcuts.js';
	import { highlightTitle, highlightSnippet } from '#lib/util/dom.js';
	import {
		contextMenu,
		ctxMenu,
		palette,
		type CtxEntry,
		type ShareTarget
	} from '#lib/overlays.svelte.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import {
		applyProjectTemplate,
		groupProjects,
		nextPin,
		openProjectSetup,
		PROJECT_TEMPLATES
	} from '#lib/views/project.svelte.js';
	import { openHow } from '#lib/views/FaceRows.svelte.js';
	import { formatDateCompact } from '#lib/views/dateFormat.js';
	import { getViewIcon, tagIcon } from '#lib/views/filterDisplay.js';

	let { session, onAddSource }: { session: Session; onAddSource: () => void } = $props();
	const editor = $derived(session.active);

	// ── Items: one shape for everything the list can hold ─────────────────────
	type Item = {
		id: string;
		label: string;
		hint?: string; // where it is, or what it does
		icon: Component;
		emoji?: string;
		kind: 'doc' | 'view' | 'folder' | 'tag' | 'source' | 'command';
		match?: number[];
		deleted?: boolean;
		snippet?: string;
		place?: string;
		project?: View;
		open?: (how: boolean | 'side') => unknown;
		run: () => unknown;
	};
	type Section = { title: string; items: Item[] };

	let query = $state('');
	let inputEl: HTMLInputElement | null = $state(null);
	let listEl: HTMLDivElement | null = $state(null);
	let active = $state(0);
	let sources: Source[] = $state([]);
	let hits: SearchResult[] = $state([]);
	let recentDocs: {
		id: string;
		title: string;
		rel_path: string;
		source_id: string;
		document_type: string;
	}[] = $state([]);
	let allProjects: View[] = $state([]);
	let folders: Folder[] = $state([]);
	let sourceId = $state('');
	let template = $state(0);
	let tags: { tag: Tag; count: number }[] = $state([]);

	const trimmed = $derived(query.trim());
	const projectMode = $derived(palette.mode === 'projects');
	const shareMode = $derived(palette.mode === 'share');
	const pickMode = $derived(palette.mode === 'pick');
	const plain = $derived(palette.mode === 'all');
	let picks: Section[] = $state.raw([]);
	let pickedFor: string | null = $state(null);
	const projects = $derived(
		allProjects
			.filter((v) => !!v.unit)
			.sort((a, b) => b.accessedAt.getTime() - a.accessedAt.getTime())
			.slice(0, 4)
	);
	const commandMode = $derived(plain && trimmed.startsWith('/'));
	const commandQuery = $derived(commandMode ? trimmed.slice(1).trim().toLowerCase() : '');
	const tagMode = $derived(plain && trimmed.startsWith('#'));
	const tagQuery = $derived(tagMode ? trimmed.slice(1).trim().toLowerCase() : '');
	const hereView = $derived.by(() => {
		const content = editor.focusedTab?.content;
		return content?.type === 'view' ? content.view : null;
	});

	// ── Commands ──────────────────────────────────────────────────────────────
	// the create family is the palette's own; the rest are the app's actions
	async function newDoc() {
		const doc = await MarkdownHandle.createDraft();
		if (doc) editor.openDoc(doc);
	}

	const createCommands: Item[] = [
		{
			id: 'new:project',
			label: 'New project',
			hint: 'A dashboard, a todo list, a place for notes',
			icon: LayoutPanelTop,
			kind: 'command',
			run: () => openProjectSetup(editor)
		},
		{
			id: 'new:doc',
			label: 'New document',
			hint: 'A blank note in your home source',
			icon: FileText,
			kind: 'command',
			run: newDoc
		}
	];

	const SKIP_ACTIONS = new Set([
		'tab.new',
		'tab.next',
		'tab.prev',
		'tab.recent',
		'tab.recent_back',
		'palette.open',
		'doc.new'
	]);
	function shortcutHint(a: Action): string | undefined {
		const spec = keysFor(a, session.settings)[0];
		return spec && keyTokens(spec).join(isMac ? '' : '+');
	}

	function actionItem(a: Action): Item {
		return {
			id: `act:${a.id}`,
			label: a.title,
			hint: shortcutHint(a),
			icon: SlashSquare,
			kind: 'command',
			run: () => a.run(session)
		};
	}
	const sourceCommand: Item = {
		id: 'new:source',
		label: 'New source',
		hint: 'Add a folder of notes',
		icon: FolderPlus,
		kind: 'command',
		run: () => onAddSource()
	};
	const appCommands = $derived([
		sourceCommand,
		...actions
			.filter((a) => !SKIP_ACTIONS.has(a.id) && !a.id.startsWith('sidebar.item_'))
			.map(actionItem)
	]);

	// ── Search results into items ─────────────────────────────────────────────
	function srcOf(id: string | null): string {
		if (!id) return '';
		const s = sources.find((x) => x.id === id);
		return s ? sourceName(s) : '';
	}

	function dirOf(rel: string | null): string {
		if (!rel) return '';
		return rel.split('/').slice(0, -1).join(' / ');
	}

	function resultItem(r: SearchResult): Item {
		const where = [srcOf(r.source_id), dirOf(r.rel_path)].filter(Boolean).join(' / ');
		if (r.kind === 'view') {
			return {
				id: r.id,
				label: r.title,
				hint: where || 'view',
				icon: Bookmark,
				emoji: r.emoji,
				kind: 'view',
				match: r.match_indices,
				run: async () => {
					const saved = (await View.listSaved()).find((v) => v.id === r.id);
					if (saved) editor.openView(saved);
				}
			};
		}
		if (r.kind === 'group') {
			const isFolder = r.group_type === 'folder';
			return {
				id: r.id,
				label: r.title,
				hint: isFolder
					? [srcOf(r.source_id), dirOf(folderIdPath(r.id))].filter(Boolean).join(' / ') || 'folder'
					: 'tag',
				icon: isFolder ? FolderIcon : tagIcon(r.id),
				kind: isFolder ? 'folder' : 'tag',
				match: r.match_indices,
				place: r.id,
				run: async () => {
					const g = isFolder ? await Folder.fromID(r.id) : await Tag.fromID(r.id);
					g.touch();
					editor.openView(await View.forPlace(g.id, g.slug));
				}
			};
		}
		if (r.kind === 'source') {
			return {
				id: r.id,
				label: r.title,
				hint: 'source',
				icon: FolderInput,
				kind: 'source',
				match: r.match_indices,
				run: async () => {
					const s = await getSource(r.id);
					touchSource(s.id);
					editor.openView(await View.forUnit(folderId(s.id, ''), sourceName(s)));
				}
			};
		}
		return {
			id: r.id,
			label: r.title,
			hint: where,
			icon: r.document_type === 'pdf' ? PdfIcon : TextAlignStart,
			kind: 'doc',
			match: r.match_indices,
			deleted: r.deleted,
			snippet: r.snippet?.trim() ? highlightSnippet(r.snippet) : undefined,
			open: async (how) =>
				(how === 'side' ? editor.beside() : editor).openDoc(
					await Doc.load(r.id),
					r.page ? { [OPEN_AT_PAGE]: r.page } : {}
				),
			run: async () => {
				editor.openDoc(await Doc.load(r.id), r.page ? { [OPEN_AT_PAGE]: r.page } : {});
			}
		};
	}

	const slug = $derived(projectMode ? sanitizeName(trimmed) : '');
	const parentPath = $derived(palette.parent ? folderIdPath(palette.parent) : '');
	const target = $derived(
		slug && sourceId
			? folderId(sourceId, parentPath ? `${parentPath}/${slug}` : slug).toLowerCase()
			: ''
	);
	const folder = $derived(folders.find((f) => f.id.toLowerCase() === target));
	const creatable = $derived(
		!!target && !allProjects.some((v) => v.unit?.toLowerCase() === target)
	);

	async function createProject(name: string, existing: Folder | undefined, kind: string) {
		const parent = parentPath ? { id: palette.parent, path: parentPath } : undefined;
		try {
			const made = existing ?? (await Folder.create(name, sourceId, parent));
			const view = await View.forUnit(made.id, made.slug);
			applyProjectTemplate(view, kind);
			await view.save();
			editor.openView(view);
		} catch (e) {
			Folder.reportOpError(
				e,
				`${mark('project', name)} couldn't be created.`,
				() => void createProject(name, existing, kind)
			);
		}
	}

	async function togglePin(v: View) {
		try {
			await View.patch(v.id, { pinned: v.pinned ? 0 : nextPin(allProjects) });
			await loadProjects();
		} catch (e) {
			reportError(e, `${mark('project', v.slug)} couldn't be ${v.pinned ? 'unpinned' : 'pinned'}.`);
		}
	}

	function projectItem(v: View): Item {
		return {
			id: v.id,
			label: v.slug,
			hint: formatDateCompact(v.accessedAt),
			icon: getViewIcon(v),
			emoji: v.emoji,
			kind: 'view',
			project: v,
			run: () => editor.openView(v)
		};
	}

	const projectSections = $derived.by((): Section[] => {
		if (!trimmed) {
			const { pinned, recent, earlier } = groupProjects(allProjects);
			return [
				{ title: 'Pinned', items: pinned.map(projectItem) },
				{ title: 'Recent', items: recent.map(projectItem) },
				{ title: 'Earlier', items: earlier.map(projectItem) }
			];
		}
		const q = trimmed.toLowerCase();
		const starts = (v: View) => Number(v.slug.toLowerCase().startsWith(q));
		const found = allProjects
			.filter((v) => v.slug.toLowerCase().includes(q))
			.sort((a, b) => starts(b) - starts(a) || a.slug.localeCompare(b.slug));
		const existing = folder;
		const kind = PROJECT_TEMPLATES[template].id;
		const make: Item[] = creatable
			? [
					{
						id: 'create',
						label: existing
							? `Turn the folder "${existing.slug}" into a project`
							: `Create "${slug}"`,
						icon: Plus,
						kind: 'command',
						run: () => createProject(slug, existing, kind)
					}
				]
			: sourceId
				? []
				: [sourceCommand];
		return [
			{ title: 'Projects', items: found.map(projectItem) },
			{ title: 'New', items: make }
		];
	});

	function shareItem(item: Item, target: ShareTarget): Item {
		return { ...item, project: undefined, run: () => palette.onShare?.(target) };
	}

	const shareSections = $derived.by((): Section[] => {
		const places: Item[] = [];
		const docs: Item[] = [];
		if (!trimmed) {
			const own = allProjects
				.filter((v) => v.unit?.startsWith('folder:') && !cloudStatus.guest(folderIdSource(v.unit)))
				.sort((a, b) => b.accessedAt.getTime() - a.accessedAt.getTime());
			for (const v of own.slice(0, 6))
				places.push(
					shareItem(projectItem(v), {
						name: v.slug,
						sourceId: folderIdSource(v.unit!),
						path: folderIdPath(v.unit!),
						folderId: v.id
					})
				);
			for (const d of recentDocs) {
				if (d.document_type === 'pdf' || cloudStatus.guest(d.source_id)) continue;
				docs.push({
					id: d.id,
					label: d.title,
					hint: [srcOf(d.source_id), dirOf(d.rel_path)].filter(Boolean).join(' / '),
					icon: TextAlignStart,
					kind: 'doc',
					run: () =>
						palette.onShare?.({
							name: d.title,
							sourceId: d.source_id,
							path: d.rel_path,
							docId: d.id
						})
				});
			}
			return [
				{ title: 'Projects', items: places },
				{ title: 'Recent notes', items: docs }
			];
		}
		for (const r of hits) {
			if (r.kind === 'group' || r.kind === 'source' || r.deleted || r.document_type === 'pdf')
				continue;
			if (!r.source_id || r.rel_path === null || cloudStatus.guest(r.source_id)) continue;
			const target = { name: r.title, sourceId: r.source_id, path: r.rel_path };
			if (r.kind === 'view') places.push(shareItem(resultItem(r), { ...target, folderId: r.id }));
			else docs.push(shareItem(resultItem(r), { ...target, docId: r.id }));
		}
		return [
			{ title: 'Projects', items: places.slice(0, 5) },
			{ title: 'Notes', items: docs.slice(0, 8) }
		];
	});

	const sections = $derived.by((): Section[] => {
		if (projectMode) return projectSections;
		if (shareMode) return shareSections;
		if (pickMode) return picks;
		if (commandMode) {
			const q = commandQuery;
			const inNew = q === 'new' || q.startsWith('new ');
			const rest = inNew ? q.slice(3).trim() : q;
			const pool = inNew ? createCommands : [...createCommands, ...appCommands];
			const found = pool.filter((c) => !rest || c.label.toLowerCase().includes(rest));
			return [{ title: inNew ? 'Create' : 'Commands', items: found }];
		}
		if (tagMode) {
			const found = tags.filter(({ tag }) => tag.slug.toLowerCase().includes(tagQuery));
			return [
				{
					title: 'Tags',
					items: found.slice(0, 12).map(({ tag, count }) => ({
						id: tag.id,
						label: tag.slug,
						hint: count === 1 ? '1 note' : `${count} notes`,
						icon: tagIcon(tag.id),
						kind: 'tag' as const,
						place: tag.id,
						run: async () => {
							tag.touch();
							editor.openView(await View.forPlace(tag.id, tag.slug));
						}
					}))
				}
			];
		}
		if (!trimmed) {
			const out: Section[] = [{ title: 'Create', items: createCommands }];
			if (recentDocs.length) {
				out.push({
					title: 'Recent',
					items: recentDocs.map((d) => ({
						id: d.id,
						label: d.title,
						hint: [srcOf(d.source_id), dirOf(d.rel_path)].filter(Boolean).join(' / '),
						icon: d.document_type === 'pdf' ? PdfIcon : TextAlignStart,
						kind: 'doc' as const,
						open: async (how: boolean | 'side') =>
							(how === 'side' ? editor.beside() : editor).openDoc(await Doc.load(d.id)),
						run: async () => editor.openDoc(await Doc.load(d.id))
					}))
				});
			}
			if (projects.length) {
				out.push({
					title: 'Projects',
					items: projects.map((v) => ({
						id: v.id,
						label: v.slug,
						hint: v.unit?.startsWith('folder:')
							? [srcOf(folderIdSource(v.unit)), dirOf(folderIdPath(v.unit))]
									.filter(Boolean)
									.join(' / ')
							: 'view',
						icon: getViewIcon(v),
						emoji: v.emoji,
						kind: 'view' as const,
						run: () => editor.openView(v)
					}))
				});
			}
			return out;
		}
		const q = trimmed.toLowerCase();
		const out: Section[] = [];
		const items = hits.map(resultItem);
		// a handful of each: the palette is for the thing you have in mind, not a listing
		const places = items.filter((i) => i.kind !== 'doc').slice(0, 5);
		const cmds = [...createCommands, ...appCommands].filter((c) =>
			c.label.toLowerCase().includes(q)
		);
		const named = cmds.filter(
			(c) =>
				q.length > 2 &&
				c.label
					.toLowerCase()
					.replace(/^open /, '')
					.startsWith(q)
		);
		const docs = items.filter((i) => i.kind === 'doc').slice(0, cmds.length ? 5 : 8);
		if (named.length) out.push({ title: 'Commands', items: named.slice(0, 3) });
		if (places.length) out.push({ title: 'Places', items: places });
		if (docs.length) out.push({ title: 'Documents', items: docs });
		if (cmds.length && !named.length) out.push({ title: 'Commands', items: cmds.slice(0, 4) });
		return out;
	});

	const flat = $derived(sections.flatMap((s) => s.items));

	// ── Loading ───────────────────────────────────────────────────────────────
	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	let token = 0;

	async function loadPicks(q: string, t: number) {
		try {
			const found = (await palette.picker?.load(q)) ?? [];
			if (t !== token) return;
			picks = found.map((s) => ({
				title: s.title,
				items: s.items.map((i) => ({
					...i,
					kind: 'command' as const,
					snippet: i.snippet?.trim() ? highlightSnippet(i.snippet) : undefined
				}))
			}));
		} catch (e) {
			if (t !== token) return;
			console.error('palette picks failed', e);
			picks = [];
		}
		pickedFor = q;
	}

	async function search(q: string) {
		const t = ++token;
		if (pickMode) {
			if (palette.open) await loadPicks(q, t);
			return;
		}
		if (!q || projectMode || q.startsWith('/') || q.startsWith('#')) {
			hits = [];
			return;
		}
		const ql = q.toLowerCase();
		const [docs, saved] = await Promise.all([
			searchDocuments(q),
			listSavedViewJSON().catch(() => [])
		]);
		if (t !== token) return;
		const views: SearchResult[] = saved
			.filter((v) => v.slug.toLowerCase().includes(ql))
			.map((v) => ({
				id: v.id,
				title: v.slug,
				rel_path: v.unit?.startsWith('folder:') ? folderIdPath(v.unit) : null,
				source_id: v.unit?.startsWith('folder:') ? folderIdSource(v.unit) : null,
				score: 0,
				match_indices: [],
				kind: 'view' as const,
				group_type: null,
				emoji: v.emoji
			}));
		const units = new Set(saved.map((v) => v.unit).filter((u): u is string => !!u));
		const hide = foldersHidden();
		hits = [
			...views,
			...docs.filter(
				(r) => !(r.kind === 'group' && (units.has(r.id) || (hide && r.group_type === 'folder')))
			)
		].slice(0, 30);
	}

	$effect(() => {
		const q = trimmed;
		if (searchTimer) clearTimeout(searchTimer);
		searchTimer = setTimeout(() => search(q), 20);
		active = 0;
	});

	async function loadProjects() {
		try {
			allProjects = (await View.listSaved()).filter((v) => !v.builtin);
		} catch (e) {
			console.error('palette projects failed', e);
		}
	}

	// each part on its own, so one failing doesn't blank the others
	async function loadIdle() {
		listSources()
			.then((s) => (sources = s))
			.catch((e) => console.error('palette sources failed', e));
		void loadProjects();
		if (pickMode) return;
		if (projectMode) {
			if (palette.parent) sourceId = folderIdSource(palette.parent);
			else
				getDefaultSourceId()
					.then(async (id) => (sourceId = id ?? (await listSources())[0]?.id ?? ''))
					.catch((e) => console.error('palette default source failed', e));
			Folder.list()
				.then((list) => (folders = list))
				.catch((e) => console.error('palette folders failed', e));
			return;
		}
		Promise.all([Tag.list(), Tag.memberCounts()])
			.then(([list, counts]) => {
				tags = list
					.map((tag) => ({ tag, count: counts.get(tag.id) ?? 0 }))
					.sort((a, b) => b.count - a.count);
			})
			.catch((e) => console.error('palette tags failed', e));
		// recent means recently opened, which the documents table tracks itself
		select<{
			id: string;
			title: string;
			rel_path: string;
			source_id: string;
			document_type: string;
		}>(
			`SELECT id, title, rel_path, source_id, document_type FROM documents
			 WHERE deleted_at IS NULL AND json_extract(properties, '$.views.annotation') IS NULL
			 ORDER BY accessed_at DESC LIMIT 5`
		)
			.then((rows) => (recentDocs = rows))
			.catch((e) => console.error('palette recents failed', e));
	}

	// ── Open / close ──────────────────────────────────────────────────────────
	$effect(() => {
		if (!palette.open) return;
		untrack(() => {
			query = palette.initial;
			active = 0;
			template = 0;
			picks = [];
			pickedFor = null;
			void loadIdle();
			if (pickMode) void search(query.trim());
		});
		tick().then(() => {
			inputEl?.focus();
			inputEl?.setSelectionRange(query.length, query.length);
		});
	});

	async function pick(item: Item, how: boolean | 'side' = false) {
		palette.close();
		try {
			await (how && item.open ? item.open(how) : item.run());
		} catch (e) {
			const kind = item.kind === 'doc' ? 'note' : item.kind === 'view' ? 'project' : item.kind;
			reportError(
				e,
				kind === 'command'
					? `The command "${item.label}" couldn't be run.`
					: `${mark(kind, item.label)} couldn't be opened.`
			);
		}
	}

	async function enter(e: KeyboardEvent) {
		if (pickMode && pickedFor !== trimmed) {
			const q = trimmed;
			if (searchTimer) clearTimeout(searchTimer);
			await search(q);
			if (!palette.open || trimmed !== q || pickedFor !== q) return;
		}
		const item = flat[active];
		if (item) choose(item, e);
	}

	function choose(item: Item, e: KeyboardEvent | MouseEvent) {
		const how = item.open && e instanceof MouseEvent && openHow(e);
		if (how) return void pick(item, how);
		if (e.shiftKey && item.place && hereView) {
			palette.close();
			hereView.addPlaceFilter(item.place);
			return;
		}
		pick(item);
	}

	function rowMenu(item: Item): CtxEntry[] | null {
		if (item.kind === 'command' || shareMode || pickMode) return null;
		const place = item.place;
		const here = hereView;
		const v = item.project;
		return [
			{ label: 'Open', icon: ArrowUpRight, action: () => void pick(item) },
			...(item.open
				? [{ label: 'Open to the side', icon: Columns2, action: () => void pick(item, 'side') }]
				: []),
			...(place && here
				? [
						{
							label: 'Add as filter',
							icon: Funnel,
							action: () => {
								palette.close();
								here.addPlaceFilter(place);
							}
						}
					]
				: []),
			...(v
				? [{ label: v.pinned ? 'Unpin' : 'Pin', icon: Pin, action: () => void togglePin(v) }]
				: [])
		];
	}

	$effect(() => {
		if (palette.open && !contextMenu.open) inputEl?.focus();
	});

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			palette.close();
		} else if (e.key === 'ArrowDown') {
			e.preventDefault();
			if (flat.length) active = (active + 1) % flat.length;
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			if (flat.length) active = (active - 1 + flat.length) % flat.length;
		} else if (e.key === 'Enter') {
			e.preventDefault();
			void enter(e);
		} else if (e.key === 'Tab' && projectMode) {
			e.preventDefault();
			if (creatable) setTemplate(template + (e.shiftKey ? -1 : 1));
		}
	}

	function setTemplate(i: number) {
		template = (i + PROJECT_TEMPLATES.length) % PROJECT_TEMPLATES.length;
		active = flat.findIndex((item) => item.id === 'create');
	}

	function nextSource() {
		const i = sources.findIndex((s) => s.id === sourceId);
		sourceId = sources[(i + 1) % sources.length].id;
	}

	$effect(() => {
		void active;
		const el = listEl?.querySelector<HTMLElement>('[data-active]');
		el?.scrollIntoView({ block: 'nearest' });
	});
</script>

{#if palette.open}
	<div class="overlay" role="presentation" onmousedown={() => palette.close()}>
		<div
			class="palette"
			class:projects={projectMode}
			class:picks={pickMode}
			role="dialog"
			aria-label={projectMode
				? 'Find or create a project'
				: shareMode
					? 'Share a note or project'
					: pickMode
						? palette.picker?.label
						: 'Search and commands'}
			tabindex="-1"
			use:modal
			onmousedown={(e) => e.stopPropagation()}
			onkeydown={onKey}
		>
			<div class="field">
				{#if commandMode}
					<span class="mode"><ChevronRight size={18} strokeWidth={2.25} /></span>
				{:else}
					<Search size={17} strokeWidth={1.75} />
				{/if}
				<input
					class="input"
					role="combobox"
					aria-expanded="true"
					aria-controls="palette-list"
					aria-activedescendant={flat[active] ? `palette-${active}` : undefined}
					aria-label="Search"
					bind:this={inputEl}
					bind:value={query}
					placeholder={projectMode
						? 'Find or create a project'
						: shareMode
							? 'Share a note or project'
							: pickMode
								? palette.picker?.label
								: 'Search, # for tags, / for commands'}
					spellcheck="false"
					autocomplete="off"
				/>
				<kbd class="esc">esc</kbd>
			</div>

			<div class="list" id="palette-list" role="listbox" bind:this={listEl}>
				{#if flat.length === 0 && (!pickMode || pickedFor !== null)}
					<div class="empty">
						{pickMode
							? palette.picker?.empty
							: projectMode
								? trimmed
									? 'Nothing found'
									: 'Type a name to make your first project'
								: commandMode
									? 'No such command'
									: tagMode
										? 'No such tag'
										: 'Nothing found'}
					</div>
				{/if}
				{#each sections as sec (sec.title)}
					{#if sec.items.length}
						<div class="sec">{sec.title}</div>
						{#each sec.items as item (item.id)}
							{@const i = flat.indexOf(item)}
							{@const Icon = item.icon}
							<button
								class="row"
								id="palette-{i}"
								role="option"
								aria-selected={i === active}
								tabindex="-1"
								class:active={i === active}
								class:deleted={item.deleted}
								data-active={i === active ? '' : undefined}
								type="button"
								onmouseenter={() => (active = i)}
								use:ctxMenu={() => rowMenu(item)}
								class:tall={item.snippet}
								onclick={(e) => choose(item, e)}
							>
								<span class="icon" class:cmd={item.kind === 'command'}>
									{#if item.emoji}<span class="emoji">{item.emoji}</span>{:else}<Icon
											size={15}
											strokeWidth={1.75}
										/>{/if}
								</span>
								<span class="text">
									<span class="line">
										<span class="label">
											{#if item.match?.length}{@html highlightTitle(
													item.label,
													item.match
												)}{:else}{item.label}{/if}
										</span>
										{#if item.hint}<span class="hint">{item.hint}</span>{/if}
									</span>
									{#if item.snippet}<span class="snippet">{@html item.snippet}</span>{/if}
								</span>
								{#if !item.project}
									<span class="enter"><CornerDownLeft size={12} strokeWidth={2} /></span>
								{/if}
							</button>
							{#if item.project}
								{@const v = item.project}
								<button
									class="pin"
									class:on={v.pinned}
									class:shown={i === active}
									type="button"
									tabindex="-1"
									title={v.pinned ? 'Unpin' : 'Pin'}
									onmouseenter={() => (active = i)}
									onmousedown={(e) => e.preventDefault()}
									onclick={() => void togglePin(v)}
								>
									<Pin size={13} />
								</button>
							{/if}
						{/each}
					{/if}
				{/each}
			</div>

			{#if creatable}
				<div class="kinds">
					{#each PROJECT_TEMPLATES as t, i (t.id)}
						{@const Icon = t.icon}
						<button
							class="kind"
							class:on={i === template}
							type="button"
							tabindex="-1"
							title={t.hint}
							onmousedown={(e) => e.preventDefault()}
							onclick={() => setTemplate(i)}
						>
							<Icon size={13} strokeWidth={1.75} />{t.label}
						</button>
					{/each}
					{#if parentPath || sources.length > 1}
						<button
							class="kind where"
							type="button"
							tabindex="-1"
							title="Where it's created"
							onmousedown={(e) => e.preventDefault()}
							disabled={!!palette.parent}
							onclick={nextSource}
						>
							<FolderInput size={13} strokeWidth={1.75} /><span>
								{parentPath.split('/').pop() || srcOf(sourceId)}
							</span>
						</button>
					{/if}
				</div>
			{/if}

			<div class="foot">
				<span><kbd>↑↓</kbd> move</span>
				<span>
					<kbd><CornerDownLeft size={11} strokeWidth={2} /></kbd>
					{pickMode ? palette.picker?.verb : shareMode ? 'share' : 'open'}
				</span>
				{#if flat[active]?.open}
					<span><kbd>{isMac ? '⌘' : 'Ctrl'} click</kbd> open</span>
				{/if}
				{#if hereView && flat[active]?.place}
					<span><kbd>Shift<CornerDownLeft size={11} strokeWidth={2} /></kbd> filter this view</span>
				{/if}
				<span class="grow"></span>
				{#if creatable}
					<span><kbd>tab</kbd> change type</span>
				{:else if plain}
					<span><kbd>/</kbd> commands</span>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	.overlay {
		position: fixed;
		inset: 0;
		z-index: 1400;
		display: flex;
		align-items: flex-start;
		justify-content: center;
		padding-top: 15vh;
	}

	.overlay::before {
		content: '';
		position: absolute;
		inset: 0;
		z-index: -1;
		background: var(--scrim);
		-webkit-backdrop-filter: var(--scrim-blur);
		backdrop-filter: var(--scrim-blur);
		animation: scrim-in 60ms ease-out;
	}

	.palette {
		display: flex;
		flex-direction: column;
		width: 600px;
		max-width: calc(100vw - 32px);
		/* a fixed height: the content changes with every keystroke, the frame never does */
		height: min(520px, 70vh);
		border-radius: 12px;
		background: var(--color-bg);
		border: 1px solid var(--color-border);
		box-shadow: var(--dialog-shadow);
		font-family: var(--font-ui);
		font-size: 13px;
		color: var(--color-text-primary);
		overflow: hidden;
		outline: none;
	}

	.field {
		display: flex;
		align-items: center;
		gap: 12px;
		height: 52px;
		padding: 0 16px 0 18px;
		border-bottom: 1px solid var(--menu-search-divider);
		color: var(--color-ui-muted);
	}

	.mode {
		display: inline-flex;
		color: var(--color-accent);
	}

	.input {
		flex: 1;
		min-width: 0;
		border: none;
		background: transparent;
		font: inherit;
		font-size: 15px;
		color: var(--color-text-primary);
		outline: none;
	}

	.input::placeholder {
		color: var(--color-ui-dulled);
	}

	kbd {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		height: 18px;
		padding: 0 5px;
		border-radius: 4px;
		background: var(--chip-bg);
		font-family: var(--font-ui);
		font-size: 10.5px;
		color: var(--color-ui-muted);
	}

	.list {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 6px 8px;
		scrollbar-width: none;
	}

	.list::-webkit-scrollbar {
		display: none;
	}

	.sec {
		padding: 10px 10px 4px;
		font-size: 10.5px;
		font-weight: 600;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: var(--color-ui-muted);
	}

	.sec:first-child {
		padding-top: 4px;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		height: 36px;
		padding: 0 10px;
		border: none;
		border-radius: 7px;
		background: transparent;
		font: inherit;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}

	.row.active {
		background: var(--menu-item-hover);
	}

	.projects {
		height: auto;
		max-height: min(520px, 70vh);
	}

	.projects .list {
		padding-bottom: 8px;
	}

	.projects .row {
		height: 42px;
	}

	.projects .row:has(+ .pin) {
		padding-right: 44px;
	}

	.projects .icon {
		width: 28px;
		height: 28px;
	}

	.projects .emoji {
		font-size: 17px;
	}

	.picks .label {
		flex: 1;
	}

	.picks .hint {
		flex: none;
	}

	.projects .label {
		flex: 1;
		font-size: 14px;
	}

	.projects .hint {
		flex: none;
	}

	.pin {
		position: relative;
		z-index: 1;
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		margin: -35px 8px 7px auto;
		padding: 0;
		border: none;
		border-radius: 999px;
		background: transparent;
		color: var(--color-ui-dulled);
		opacity: 0;
		cursor: pointer;
	}

	.pin.shown,
	.pin.on,
	.pin:hover {
		opacity: 1;
	}

	.pin:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.kinds {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		padding: 8px 12px;
		border-top: 1px solid var(--menu-search-divider);
	}

	.kind {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 26px;
		padding: 0 10px;
		border: none;
		border-radius: 999px;
		background: transparent;
		font: inherit;
		font-size: 12.5px;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.kind:hover {
		color: var(--color-text-primary);
	}

	.kind.on {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.where {
		max-width: 150px;
		margin-left: auto;
	}

	.where:disabled {
		cursor: default;
	}

	.where span {
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.where :global(svg) {
		flex-shrink: 0;
	}

	.icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		flex-shrink: 0;
		border-radius: 6px;
		background: var(--chip-bg);
		color: var(--color-ui-muted);
	}

	.icon.cmd {
		background: transparent;
	}

	.row.active .icon {
		color: var(--color-text-primary);
	}

	.emoji {
		font-size: 13px;
		line-height: 1;
	}

	.label {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-size: 13.5px;
	}

	.row.deleted .label {
		color: var(--color-text-secondary);
		text-decoration: line-through;
	}

	.label :global(mark),
	.snippet :global(mark) {
		background: transparent;
		color: var(--color-accent);
		font-weight: 600;
	}

	.row.tall {
		height: auto;
		padding-top: 7px;
		padding-bottom: 8px;
	}

	.text {
		flex: 1 1 auto;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.line {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}

	.snippet {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		font-size: 12px;
		line-height: 1.45;
		color: var(--color-ui-muted);
		word-break: break-word;
	}

	.hint {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.enter {
		display: inline-flex;
		margin-left: auto;
		color: var(--color-ui-dulled);
		opacity: 0;
	}

	.row.active .enter {
		opacity: 1;
	}

	.empty {
		padding: 22px 10px;
		text-align: center;
		color: var(--color-ui-muted);
	}

	.foot {
		display: flex;
		align-items: center;
		gap: 14px;
		height: 34px;
		padding: 0 14px;
		border-top: 1px solid var(--menu-search-divider);
		font-size: 11.5px;
		color: var(--color-ui-muted);
	}

	.foot span {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.grow {
		flex: 1;
	}
</style>
