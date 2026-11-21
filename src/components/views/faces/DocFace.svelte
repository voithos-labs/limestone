<script lang="ts">
	import { reportError } from '#lib/overlays.svelte.js';
	import type View from '#lib/models/View.svelte.js';
	import type { ViewFace, FilterNode, MemberRow } from '#lib/models/View.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import Doc, { type AnyDoc } from '#lib/models/Doc.js';
	import { getDefaultSourceId, listSources, pickCreationSource } from '#lib/models/Source.js';
	import { createMetaDate, deriveCreateContext, folderPath } from '#lib/views/FaceRows.svelte.js';
	import { seedProperties } from '#lib/views/fieldValue.js';
	import Folder from '#lib/models/Folder.js';
	import type { DocPicker } from '#lib/views/project.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import { searchDocuments } from '#lib/services/search.js';
	import type { SearchResult } from '#lib/services/search.js';
	import DocumentEditor from '../../editor/DocumentEditor.svelte';
	import PdfViewer from '../../pdf/PdfViewer.svelte';
	import { untrack } from 'svelte';
	import { onSourceReconciled } from '#lib/models/Source.js';

	let {
		view,
		face,
		flow = false,
		scope = null,
		queryScope,
		labels = {},
		picker,
		tab,
		editor,
		settings,
		findBarAnchor,
		dockTarget,
		onCreated,
		onPicked
	}: {
		view: View;
		face: ViewFace;
		flow?: boolean;
		scope?: FilterNode | null;
		queryScope?: FilterNode | null;
		labels?: { newTitle?: string; empty?: string; create?: string; art?: string };
		picker?: DocPicker;
		tab?: TabState;
		editor?: EditorState;
		settings: SettingsState;
		/** The page's own box for the find bar, which the document editor draws into. */
		findBarAnchor?: HTMLElement | null;
		dockTarget?: HTMLElement | null;
		onCreated?: (rowId: string) => void;
		onPicked?: (rowId: string) => void | Promise<void>;
	} = $props();

	let docEditor: DocumentEditor | undefined = $state();

	const query = $derived((view.state.search as string | undefined) ?? '');

	let rows = $state<SearchResult[]>([]);
	let rowsLoaded = $state(false);
	let headId = $state<string | null>(null);
	let searchRows = $state<SearchResult[]>([]);
	let loadGen = 0;

	function asResult(row: MemberRow): SearchResult {
		return {
			id: row.id,
			title: row.title ?? 'untitled',
			rel_path: row.rel_path,
			source_id: row.source_id,
			score: 0,
			match_indices: [],
			kind: 'document',
			group_type: null
		};
	}

	// Idle lists the scope in the face's own sort order.
	async function load() {
		const gen = ++loadGen;
		if (!rowsLoaded) {
			view
				.getMembers({ face, scope, limit: 1 })
				.then((first) => {
					if (gen === loadGen && !rowsLoaded) headId = first[0]?.id ?? null;
				})
				.catch(() => {});
		}
		try {
			const next = (await view.getMembers({ face, scope, limit: 100 })).map(asResult);
			if (gen !== loadGen) return;
			rows = next;
			rowsLoaded = true;
		} catch (e) {
			console.error('doc face load failed', e);
		}
	}

	$effect(() => onSourceReconciled(() => load()));

	function dropRow(id: string | undefined) {
		if (!id) return;
		loadGen++;
		rows = rows.filter((r) => r.id !== id);
		if (headId === id) headId = null;
		if (picker?.activeId === id) picker.activeId = rows[0]?.id ?? null;
	}

	async function bringBack(id: string) {
		await load();
		if (!picker) return;
		pickPinned = !rows.some((r) => r.id === id);
		picker.activeId = id;
	}

	// Compiling the scope up front is also how this subscribes: it reads the view filter,
	// the face filter and the scope, and face.sort orders the list.
	$effect(() => {
		void view.searchScope({ face, scope });
		void face.sort;
		untrack(() => load());
	});

	let searchTimer: ReturnType<typeof setTimeout> | null = null;

	// a query hands off to FTS, which searches the whole scope rather than whatever the
	// idle list happened to load
	$effect(() => {
		const q = query.trim();
		if (searchTimer) clearTimeout(searchTimer);
		if (!q) {
			searchRows = [];
			return;
		}
		const searchScope = view.searchScope({
			face,
			scope: queryScope === undefined ? scope : queryScope
		});
		searchTimer = setTimeout(async () => {
			try {
				const next = await searchDocuments(q, searchScope);
				if (query.trim() === q) searchRows = next;
			} catch (e) {
				console.error('doc face search failed', e);
			}
		}, 120);
		return () => {
			if (searchTimer) clearTimeout(searchTimer);
		};
	});

	const pickedId = $derived(picker?.activeId ?? null);
	const activeDocId = $derived(pickedId ?? (rowsLoaded ? (rows[0]?.id ?? null) : headId));
	let pickPinned = $state(false);

	$effect(() => {
		if (!picker) return;
		picker.results = (query.trim() ? searchRows : rows).slice(0, 25);
	});

	// Nothing is picked until you pick something, but a document is on screen the whole
	// time. Resolving the fallback back into the picker is what marks it as current. A
	// pick that falls out of scope (the journal moving day) drops back to the first row.
	$effect(() => {
		if (!picker || !rowsLoaded || query.trim()) return;
		const id = picker.activeId;
		if (id && rows.some((r) => r.id === id)) {
			pickPinned = false;
			return;
		}
		if (id && pickPinned) {
			const gen = loadGen;
			view
				.getMembers({ face, scope, ids_in: [id] })
				.then((members) => {
					if (gen !== loadGen || picker.activeId !== id) return;
					if (members.length === 0) {
						pickPinned = false;
						picker.activeId = rows[0]?.id ?? null;
					}
				})
				.catch(() => {});
			return;
		}
		const first = rows[0]?.id ?? null;
		if (picker.activeId !== first) picker.activeId = first;
	});

	$effect(() => {
		if (!picker) return;
		picker.onPick = (id: string) => {
			if (!rows.some((r) => r.id === id)) pickPinned = true;
			Promise.resolve(onPicked?.(id)).finally(() => {
				if (view.state.search) view.state.search = '';
			});
		};
		return () => {
			picker.onPick = null;
		};
	});

	$effect(() => {
		if (!picker) return;
		picker.create = (title?: string) => createDoc(title);
		return () => {
			picker.create = null;
		};
	});

	let docTab: TabState | null = $state(null);

	function docStateFor(id: string): Record<string, any> {
		if (!tab) return {};
		const docs = (tab.state.docs ??= {});
		const bag = (docs[id] ??= {});
		if (bag.zoom === undefined && typeof tab.state.doc_zoom === 'number')
			bag.zoom = tab.state.doc_zoom;
		return bag;
	}

	let guess: { id: string; handle: Promise<AnyDoc> } | null = null;
	const lastId = untrack(() => tab?.state.doc_active);
	if (typeof lastId === 'string') {
		const handle = Doc.load(lastId);
		handle.catch(() => {});
		guess = { id: lastId, handle };
	}

	$effect(() => {
		const id = activeDocId;
		if (!id) {
			docTab = null;
			return;
		}
		if (untrack(() => docTab)?.id === id) return;
		const opening = guess?.id === id ? guess.handle : Doc.load(id);
		guess = null;
		let cancelled = false;
		opening
			.then((h) => {
				if (cancelled) return;
				docTab = new TabState(TabState.docContent(h), docStateFor(h.id));
				if (tab) tab.state.doc_active = h.id;
			})
			.catch((e) => console.error('open doc failed', e));
		return () => {
			cancelled = true;
		};
	});

	$effect(() => {
		const z = docTab?.state.zoom;
		if (tab && typeof z === 'number' && tab.state.doc_zoom !== z) tab.state.doc_zoom = z;
	});

	let folders = $state<Folder[]>([]);
	Folder.list()
		.then((fs) => (folders = fs))
		.catch(() => {});

	let creating = $state(false);
	let createdId = $state<string | null>(null);
	async function createDoc(title?: string) {
		if (creating) return;
		creating = true;
		try {
			const ctx = deriveCreateContext(view, face, folders, scope);
			const folderId = ctx.folderGroupId;
			const sources = await listSources();
			let source = ctx.sourceId ? sources.find((s) => s.id === ctx.sourceId) : undefined;
			if (!source && folderId) {
				const g = folders.find((f) => f.id === folderId);
				source = g?.sourceId ? sources.find((s) => s.id === g.sourceId) : undefined;
			}
			source = source ?? pickCreationSource(sources, await getDefaultSourceId());
			if (!source) return;

			const dir = folderId ? folderPath(folderId) : '';
			const groupIds = [...ctx.tagGroupIds];
			const properties = seedProperties(view.fields, ctx.fieldValues);

			const doc = await MarkdownHandle.createFromTitle(source, {
				title: title?.trim() || labels.newTitle || 'Untitled',
				dir,
				groupIds,
				properties
			});
			// keep the doc inside the scope it was created from (e.g. a journal's day)
			const createdAt = createMetaDate(ctx, 'created_at');
			const updatedAt = createMetaDate(ctx, 'updated_at');
			if (createdAt || updatedAt) {
				await doc.saveMeta({
					createdAt: createdAt ?? undefined,
					updatedAt: updatedAt ?? undefined
				});
			}
			if (folderId)
				folders
					.find((f) => f.id === folderId)
					?.touch()
					.catch(() => {});
			if (view.state.search) view.state.search = '';
			await load();
			createdId = doc.id;
			picker?.pick(doc.id);
			onCreated?.(doc.id);
		} catch (e) {
			reportError(e, "The new note couldn't be created.");
		} finally {
			creating = false;
		}
	}
</script>

<!-- Mouse only, like the editor's own click-below-the-text gesture. Keyboard reaches it by focus. -->
<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div
	class="doc-face"
	class:flow
	onclick={(e) => {
		// Only below the entry, where the editor's own version cannot reach. The strip beside
		// the text is the editor's, and it answers a click there with the line next to it.
		if (!flow || e.target !== e.currentTarget) return;
		const editorEl = (e.currentTarget as HTMLElement).querySelector('.editor');
		if (editorEl && e.clientY <= editorEl.getBoundingClientRect().bottom) return;
		// The point goes over as clicked. The check above leaves it below every block, which is
		// how the editor is asked for the end of the document.
		docEditor?.placeCaretAtPoint(e.clientX, e.clientY);
	}}
>
	{#if docTab}
		{#key docTab.id}
			{#if docTab.content.type === 'pdf'}
				<PdfViewer tab={docTab} {editor} {flow} showOpenFolder={false} />
			{:else}
				<DocumentEditor
					bind:this={docEditor}
					tab={docTab}
					{editor}
					{settings}
					{flow}
					{findBarAnchor}
					{dockTarget}
					showOpenFolder={false}
					autofocus={docTab.id === createdId}
					onDeleted={() => dropRow(docTab?.id)}
					onRestored={(d) => bringBack(d.id)}
				/>
			{/if}
		{/key}
	{:else if rowsLoaded && !activeDocId}
		<div class="doc-empty" class:art={!!labels.art}>
			{#if labels.art}<pre aria-hidden="true">{labels.art}</pre>{/if}
			<p>{labels.empty ?? 'No document here'}</p>
			<button class="create-doc" type="button" disabled={creating} onclick={() => createDoc()}>
				{labels.create ?? 'Create document'}
			</button>
		</div>
	{/if}
</div>

<style>
	.doc-face {
		position: relative;
	}

	.doc-face.flow {
		min-height: calc(100vh - 180px);
	}

	.doc-empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 12px;
		padding-top: 40px;
		color: var(--color-ui-muted);
	}

	.doc-empty.art {
		box-sizing: border-box;
		min-height: inherit;
		justify-content: center;
		padding: 0 0 48px;
	}

	.doc-empty pre {
		margin: 0 0 6px;
		font-family: var(--font-mono);
		font-size: 11px;
		line-height: 1.2;
		white-space: pre;
		color: var(--color-ui-dulled);
		user-select: none;
	}

	.doc-empty p {
		margin: 0;
		font-size: 13px;
	}

	.create-doc {
		padding: 7px 14px;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: transparent;
		color: var(--color-text-secondary);
		font-family: var(--font-ui);
		font-size: 13px;
		cursor: pointer;
	}

	.create-doc:hover {
		color: var(--color-text-primary);
		background: var(--chip-bg);
	}

	.create-doc:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
