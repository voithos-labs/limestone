<script lang="ts">
	import {
		reportError,
		addSourceRequest,
		contextMenu,
		mark,
		toasts
	} from '#lib/overlays.svelte.js';
	import { Check, CircleCheckBig, Folder as FolderIcon, Hash, Search, X } from '@lucide/svelte';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { slide } from 'svelte/transition';
	import { convertFileSrc } from '@tauri-apps/api/core';
	import { readFile } from '@tauri-apps/plugin-fs';
	import { openUrl } from '@tauri-apps/plugin-opener';
	import { Editor } from '@voithos-labs/aragonite/svelte';
	import type { EditorInstance, PastedImage } from '@voithos-labs/aragonite';
	import '@voithos-labs/aragonite/styles/editor-theme.css';
	import '../editor/editor-tokens.css';
	import { EDITOR_PLUGINS, EDITOR_SYNTAX, logPluginError } from '../editor/editor-plugins';
	import { noteEditor } from '../editor/note-editor-plugin';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import type View from '#lib/models/View.svelte.js';
	import {
		TODO,
		ViewFace,
		isStatusField,
		type FilterNode,
		type MemberRow,
		type ViewField
	} from '#lib/models/View.svelte.js';
	import { tagId } from '#lib/models/Tag.js';
	import { creationSource, getSource, type Source } from '#lib/models/Source.js';
	import {
		deleteSourceAsset,
		encodeDestination,
		importSourceAssetBytes,
		MIME_EXTS
	} from '#lib/services/assets.js';
	import { barKey, byKeyboard, edgeColumn, enterBar } from '#lib/focus.js';
	import { currentThemeType } from '#lib/services/theme.svelte.js';
	import { registerDocumentEditor } from '#lib/shortcuts.js';
	import { folderIdPath, folderIdSource } from '#lib/models/Folder.js';
	import { getFieldIcon, getViewIcon } from '#lib/views/filterDisplay.js';
	import {
		createFromContext,
		deriveCreateContext,
		noteTarget,
		stripMd
	} from '#lib/views/FaceRows.svelte.js';
	import { fieldLabel, seedProperties, statusIsDone } from '#lib/views/fieldValue.js';
	import { stampTitle } from '#lib/views/dateFormat.js';
	import { nameGuard } from '#lib/util/paths.js';
	import { repeatPrompt } from '#lib/views/repeatMenu.svelte.js';
	import TodoCard from '../editor/TodoCard.svelte';
	import CellEditor from './editors/CellEditor.svelte';
	import CellValue from './CellValue.svelte';
	import Menu from '../ui/Menu.svelte';
	import ScrollThumb from '../ui/ScrollThumb.svelte';

	let {
		draftKey,
		projects = [],
		into,
		covered = false,
		float = false,
		typing = false,
		searchLabel = 'Search your notes',
		searching = $bindable(false),
		query = $bindable(''),
		onFiled,
		onOpenNote
	}: {
		draftKey: string;
		projects?: View[];
		into?: { view: View; face?: ViewFace; scope?: FilterNode | null; fields: ViewField[] };
		covered?: boolean;
		float?: boolean;
		typing?: boolean;
		searchLabel?: string;
		searching?: boolean;
		query?: string;
		onFiled?: () => unknown;
		onOpenNote?: (id: string) => void;
	} = $props();

	const QUICK_TAG = 'quicknotes';
	const TITLE_MAX = 100;
	const OPEN_MS = 130;
	const BLANK_FACE = ViewFace.create('list');

	let rootEl: HTMLElement | null = $state(null);
	let searchEl: HTMLInputElement | null = $state(null);

	type Draft = {
		title: string;
		body: string;
		projectId: string | null;
		sourceId: string | null;
		images: string[];
		todo?: string | null;
		values: Record<string, unknown>;
	};

	function readDraft(): Draft {
		const none: Draft = {
			title: '',
			body: '',
			projectId: null,
			sourceId: null,
			images: [],
			values: {}
		};
		try {
			return { ...none, ...JSON.parse(localStorage.getItem(draftKey) ?? '{}') };
		} catch {
			return none;
		}
	}

	const kept = untrack(readDraft);
	let title = $state(kept.title);
	let body = kept.body;
	let projectId: string | null = $state(kept.projectId);
	let imageSource: Source | null = null;
	let images: string[] = kept.images;
	let picked: string | null | undefined = $state(kept.todo);
	let values: Record<string, unknown> = $state(kept.values);

	const seed = $derived(
		into ? deriveCreateContext(into.view, into.face ?? BLANK_FACE, [], into.scope) : null
	);
	const allTodos = $derived(!!seed?.tagGroupIds.includes(TODO));
	const seedTodo = $derived.by(() => {
		if (!into || !seed) return null;
		const fields = into.view.fields.filter((f) => f.unit === TODO && f.name in seed.fieldValues);
		if (!allTodos && !fields.length) return null;
		return JSON.stringify(seedProperties(fields, seed.fieldValues));
	});
	const todo = $derived(picked === undefined ? seedTodo : picked);

	const extras = $derived([
		...(into?.fields ?? []),
		...(into?.view.fields.filter((f) => f.id in values && !into.fields.includes(f)) ?? [])
	]);
	const valueOf = (f: ViewField) => (f.id in values ? values[f.id] : seed?.fieldValues[f.name]);
	const isSet = (f: ViewField) => {
		const v = valueOf(f);
		return Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== '';
	};
	const sample = $derived.by(() => {
		const unit = into?.view.unit ?? '';
		const inFolder = unit.startsWith('folder:');
		const set = Object.fromEntries(extras.filter(isSet).map((f) => [f.name, valueOf(f)]));
		return {
			id: '',
			source_id: inFolder ? folderIdSource(unit) : '',
			rel_path: inFolder ? `${folderIdPath(unit)}/new.md`.replace(/^\//, '') : '',
			properties: JSON.stringify(seedProperties(extras, set))
		} as MemberRow;
	});
	let editing: ViewField | null = $state(null);
	let editEl: HTMLElement | null = $state(null);
	let editOpen = $state(false);

	function setValue(f: ViewField, value: unknown) {
		values = { ...values, [f.id]: value };
		stash();
	}

	function onField(e: MouseEvent, f: ViewField) {
		if (f.type === 'boolean') return setValue(f, valueOf(f) !== true);
		editing = f;
		editEl = e.currentTarget as HTMLElement;
		editOpen = true;
	}
	let datesOpen = $state(false);
	let titleEl: HTMLInputElement | null = $state(null);
	let open = $state(!!(kept.title || kept.body));
	let menuOpen = $state(false);
	let editorMenu = false;
	let filing = false;
	let alive = true;
	let preset: [ViewField, unknown] | null = null;
	const importing = new Set<Promise<unknown>>();
	let textEl: HTMLElement | null = $state(null);
	let composerEl: HTMLElement | null = $state(null);
	let instance: EditorInstance | undefined = $state();
	let projectEl: HTMLElement | null = $state(null);
	let footEl: HTMLElement | null = $state(null);

	const project = $derived(projects.find((v) => v.id === projectId) ?? null);
	const targets = $derived(
		projects.filter((v) => v.unit?.startsWith('folder:') || v.unit?.startsWith('tag:'))
	);
	const targetItems = $derived([
		todo === null
			? { value: '', label: QUICK_TAG, icon: Hash }
			: { value: '', label: 'No project', icon: FolderIcon },
		...(targets.length ? [{ kind: 'divider' as const }] : []),
		...targets.map((v) => ({
			value: v.id,
			label: v.emoji ? `${v.emoji} ${v.slug}` : v.slug,
			icon: v.emoji ? undefined : getViewIcon(v)
		}))
	]);

	const plugins = [
		...EDITOR_PLUGINS,
		noteEditor({ vault: () => imageSource, currentId: () => null, historyDelta: () => null })
	];

	const home = async () =>
		into
			? (await noteTarget(into.view, into.face ?? BLANK_FACE, into.scope)).source
			: creationSource();

	onMount(() => {
		(kept.sourceId ? getSource(kept.sourceId) : home())
			.then((source) => {
				imageSource = source ?? null;
				if (images.length) instance?.load(body);
			})
			.catch((e) => console.error('note source failed', e));
	});

	$effect(() => {
		const inst = instance;
		if (!inst) return;
		const offs = [
			inst.on('edit', ({ doc }) => {
				body = doc.text;
				stash();
			}),
			inst.on('menu', (shown) => (editorMenu = shown)),
			registerDocumentEditor(inst)
		];
		return () => offs.forEach((off) => off());
	});

	function stash() {
		if (!title.trim() && !body.trim()) {
			localStorage.removeItem(draftKey);
			return;
		}
		const draft: Draft = {
			title,
			body,
			projectId,
			sourceId: images.length ? (imageSource?.id ?? null) : null,
			images,
			todo: picked,
			values
		};
		localStorage.setItem(draftKey, JSON.stringify(draft));
	}

	function setBody(text: string) {
		body = text;
		instance?.load(text);
	}

	async function focusBody(at = body.length) {
		await tick();
		await instance?.select(at);
	}

	function resolveImageUrl(target: string): string {
		if (!imageSource || /^[a-z][a-z0-9+.-]*:/i.test(target)) return target;
		let rel = target;
		try {
			rel = decodeURIComponent(target);
		} catch {
			rel = target;
		}
		return convertFileSrc(`${imageSource.path}/${rel.replace(/\\/g, '/').replace(/^\.?\//, '')}`);
	}

	async function importImage(image: PastedImage): Promise<string | null> {
		imageSource ??= (await home()) ?? null;
		if (!imageSource) {
			addSourceRequest.open();
			return null;
		}
		try {
			const rel = await importSourceAssetBytes(
				imageSource.id,
				await image.blob.arrayBuffer(),
				MIME_EXTS[image.mimeType] ?? 'png'
			);
			images = [...images, rel];
			return `![](${encodeDestination(rel)})`;
		} catch (e) {
			reportError(e, "The image couldn't be added.");
			return null;
		}
	}

	function onPasteImage(image: PastedImage): Promise<string | null> {
		const run = importImage(image);
		importing.add(run);
		void run.finally(() => setTimeout(() => importing.delete(run), 50));
		return run;
	}

	async function moveImages(text: string, used: string[], from: Source, to: Source) {
		for (const rel of used) {
			const name = rel.split('/').pop()!;
			const dot = name.lastIndexOf('.');
			const bytes = await readFile(`${from.path}/${rel}`);
			const moved = await importSourceAssetBytes(
				to.id,
				bytes,
				name.slice(dot + 1),
				name.slice(0, dot)
			);
			text = text.replaceAll(encodeDestination(rel), encodeDestination(moved));
		}
		return text;
	}

	function titled(was: Draft): { title: string; text: string } {
		const title = was.title.trim();
		const text = was.body.trim();
		if (title || (was.todo ?? null) === null) return { title, text };
		const [first, ...rest] = text.split('\n');
		const plain = stripMd(first).trim();
		if (!plain) return { title, text };
		if (plain.length > TITLE_MAX || first.includes('![')) {
			return { title: plain.slice(0, TITLE_MAX).trim(), text };
		}
		return { title: plain, text: rest.join('\n').trim() };
	}

	async function writeInto(was: Draft, from: Source | null): Promise<boolean> {
		const { view, face, scope } = into!;
		const { ctx, source } = await noteTarget(view, face ?? BLANK_FACE, scope);
		if (!source) return false;
		const used = was.images.filter((rel) => was.body.includes(encodeDestination(rel)));
		const moving = !!from && from.id !== source.id;
		const { title: name, text } = titled(was);
		for (const f of view.fields) if (f.id in was.values) ctx.fieldValues[f.name] = was.values[f.id];
		if (was.todo) ctx.tagGroupIds = [...new Set([...ctx.tagGroupIds, TODO])];
		await createFromContext(
			view,
			ctx,
			source,
			name || stampTitle(),
			moving ? await moveImages(text, used, from, source) : text,
			JSON.parse(was.todo || '{}')
		);
		if (from) dropImages(from, moving ? was.images : was.images.filter((r) => !used.includes(r)));
		return true;
	}

	async function write(was: Draft, from: Source | null): Promise<boolean> {
		if (into) return writeInto(was, from);
		const project = projects.find((v) => v.id === was.projectId) ?? null;
		const unit = project?.unit ?? null;
		const inFolder = unit?.startsWith('folder:') ? unit : null;
		const source = inFolder ? await getSource(folderIdSource(inFolder)) : await creationSource();
		if (!source) return false;
		const used = was.images.filter((rel) => was.body.includes(encodeDestination(rel)));
		const moving = !!from && from.id !== source.id;
		const { title: name, text } = titled(was);
		const isTodo = (was.todo ?? null) !== null;
		const tags = inFolder ? [] : unit ? [unit] : isTodo ? [] : [tagId(QUICK_TAG)];
		const doc = await MarkdownHandle.createFromTitle(source, {
			title: name || stampTitle(),
			body: moving ? await moveImages(text, used, from, source) : text,
			dir: inFolder ? folderIdPath(inFolder) : '',
			groupIds: isTodo ? [...new Set([...tags, TODO])] : tags,
			properties: JSON.parse(was.todo || '{}')
		});
		if (isTodo) {
			toasts.push(project ? `Todo added to ${mark('project', project.slug)}.` : 'Todo added.', {
				variant: 'info',
				timeout: 5000,
				action: { label: 'Open', run: () => onOpenNote?.(doc.id) }
			});
		}
		if (from) dropImages(from, moving ? was.images : was.images.filter((r) => !used.includes(r)));
		return true;
	}

	function dropImages(source: Source, rels: string[]) {
		for (const rel of rels) {
			deleteSourceAsset(source.id, rel).catch((e) => console.error('unused image kept', rel, e));
		}
	}

	async function file() {
		if (filing) return;
		filing = true;
		try {
			while (alive && importing.size) await new Promise((r) => setTimeout(r, 30));
			await fileDraft();
		} finally {
			filing = false;
		}
	}

	async function fileDraft() {
		const was: Draft = {
			title,
			body,
			projectId,
			sourceId: imageSource?.id ?? null,
			images,
			todo,
			values: $state.snapshot(values)
		};
		const pickedWas = picked;
		const from = images.length ? imageSource : null;
		title = '';
		images = [];
		picked = undefined;
		values = {};
		preset = null;
		projectId = null;
		open = false;
		if (alive && was.body) setBody('');
		body = '';
		if (!was.title.trim() && !was.body.trim()) {
			stash();
			if (from) dropImages(from, was.images);
			return;
		}
		const restore = () => {
			if (!alive || title || body) return;
			({ title, projectId, images, values } = was);
			picked = pickedWas;
			open = true;
			setBody(was.body);
			stash();
		};
		try {
			if (await write(was, from)) {
				stash();
				if (alive) await onFiled?.();
			} else {
				restore();
				addSourceRequest.open();
			}
		} catch (e) {
			restore();
			reportError(e, "Your note couldn't be saved. It's still in the box.");
		}
	}

	onDestroy(() => {
		alive = false;
		if (!filing && (title.trim() || body.trim())) void file();
	});

	function onLeave(e: Event) {
		if (!open || busy || editorMenu || repeatPrompt.current) return;
		if (composerEl?.contains(e.target as Node)) return;
		void file();
	}

	function onKey(e: KeyboardEvent) {
		if (e.key === 'ArrowUp') onArrow(e);
		if (e.isComposing || e.defaultPrevented) return;
		const inTitle = e.target instanceof HTMLInputElement && e.target.classList.contains('title');
		if (e.key === 'Escape') {
			e.preventDefault();
			(document.activeElement as HTMLElement | null)?.blur();
			void file();
		} else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
			e.preventDefault();
			const again = preset;
			void file().then(() => (again ? start(...again) : focusBody()));
		} else if (inTitle && (e.key === 'Enter' || e.key === 'ArrowDown')) {
			e.preventDefault();
			void focusBody(0);
		}
	}

	function onArrow(e: KeyboardEvent) {
		const column = edgeColumn(e, composerEl);
		if (column === null) return;
		e.preventDefault();
		if (e.key === 'ArrowUp') {
			titleEl?.focus();
			titleEl?.setSelectionRange(column, column);
			return;
		}
		e.stopPropagation();
		enterBar(footEl);
	}

	function onPress(e: MouseEvent) {
		if (open || e.button !== 0 || (e.target as Element).closest('button')) return;
		e.stopPropagation();
		if (e.type !== 'mousedown') return;
		e.preventDefault();
		open = true;
		void focusBody();
	}

	export async function start(field?: ViewField, value?: unknown) {
		while (importing.size) await new Promise((r) => setTimeout(r, 30));
		if (searching) closeSearch();
		preset = field ? [field, value] : null;
		if (field?.unit === TODO) {
			const set: Record<string, unknown> = { [field.name]: value };
			if (isStatusField(field)) set.done = statusIsDone(field, String(value));
			const was = JSON.parse(todo || '{}');
			picked = JSON.stringify({ views: { ...was.views, todo: { ...was.views?.todo, ...set } } });
			stash();
		} else if (field && value === null) {
			const { [field.id]: _, ...rest } = values;
			values = rest;
			stash();
		} else if (field) {
			setValue(field, value);
		}
		open = true;
		await tick();
		if (todo !== null && !title && !body.trim()) titleEl?.focus();
		else await focusBody();
	}

	async function openSearch() {
		searching = true;
		await tick();
		searchEl?.focus();
	}

	function closeSearch() {
		searching = false;
		query = '';
	}

	function onSearchKey(e: KeyboardEvent) {
		if (e.key !== 'Escape' || e.isComposing) return;
		e.preventDefault();
		if (query) query = '';
		else closeSearch();
	}

	async function toggleTodo() {
		if (!allTodos) {
			picked = todo === null ? (seedTodo ?? '{}') : null;
			stash();
		}
		open = true;
		await tick();
		if (todo !== null && !title && !body.trim()) titleEl?.focus();
		else if (!composerEl?.contains(document.activeElement)) void focusBody();
	}

	function setTodo(properties: string) {
		picked = properties;
		stash();
	}

	let typed = '';
	function typeAnywhere(e: KeyboardEvent) {
		if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented) return;
		if (!typing || !rootEl?.closest('.content-area.active')) return;
		if (e.key.length !== 1 || (e.key === ' ' && !typed)) return;
		if (document.activeElement && document.activeElement !== document.body) return;
		if (searching) {
			searchEl?.focus();
			return;
		}
		e.preventDefault();
		typed += e.key;
		if (typed.length > 1) return;
		open = true;
		void focusBody().then(async () => {
			const text = typed;
			typed = '';
			await instance?.insertMarkdown(text);
		});
	}

	function onBodyClick(e: MouseEvent) {
		if (!(e.target as Element).closest('.block-host')) void focusBody();
	}

	function onLinkActivate(url: string, e: MouseEvent) {
		e.preventDefault();
		if (/^https?:/i.test(url)) void openUrl(url);
	}

	function pickProject(id: string) {
		projectId = id || null;
		menuOpen = false;
		stash();
	}

	const busy = $derived(menuOpen || datesOpen || editOpen || contextMenu.open);
	let busyWas = false;
	$effect(() => {
		if (busyWas && !busy && !byKeyboard() && untrack(() => open)) {
			if (untrack(() => todo !== null && !body.trim())) titleEl?.focus();
			else void focusBody();
		}
		busyWas = busy;
	});
</script>

<svelte:window onkeydown={typeAnywhere} onpointerdowncapture={onLeave} onfocusin={onLeave} />

<div class="note-bar" class:searching class:covered class:float bind:this={rootEl}>
	<div
		class="composer"
		class:open
		role="group"
		aria-label="Take a note"
		bind:this={composerEl}
		onpointerdowncapture={onPress}
		onmousedowncapture={onPress}
		onfocusin={() => (open = true)}
		onkeydowncapture={(e) => e.key === 'ArrowDown' && onArrow(e)}
		onkeydown={onKey}
	>
		{#if open}
			<input
				class="title"
				type="text"
				placeholder="Title"
				spellcheck="false"
				bind:value={title}
				bind:this={titleEl}
				oninput={stash}
				use:nameGuard
				transition:slide={{ duration: OPEN_MS }}
			/>
		{/if}
		<div class="body">
			<div class="text" role="presentation" bind:this={textEl} onclick={onBodyClick}>
				<Editor
					bind:this={instance}
					source={kept.body}
					presentationMode="live"
					scrollMode="host"
					theme={currentThemeType()}
					blockDragHandles={false}
					searchBar={false}
					placeholder={todo === null ? 'Take a note…' : open ? 'Add details…' : 'Add a todo…'}
					{plugins}
					syntax={EDITOR_SYNTAX}
					{resolveImageUrl}
					{onPasteImage}
					{onLinkActivate}
					onError={logPluginError}
				/>
			</div>
			{#if open}<ScrollThumb scroller={textEl} top={8} />{/if}
		</div>
		{#if open}
			<div
				class="foot"
				role="toolbar"
				tabindex="-1"
				aria-label="Properties"
				data-arrows=".where, .date, .check"
				bind:this={footEl}
				onkeydown={(e) => barKey(e, (up) => up && focusBody())}
				transition:slide={{ duration: OPEN_MS }}
			>
				{#if !into}
					<button
						class="where"
						type="button"
						title="Choose a project"
						bind:this={projectEl}
						onmousedown={(e) => e.preventDefault()}
						onclick={() => (menuOpen = !menuOpen)}
					>
						{#if project}
							{#if project.emoji}<span class="chip-emoji">{project.emoji}</span>
							{:else}<FolderIcon size={14} strokeWidth={1.75} />{/if}
							{project.slug}
						{:else}
							{#if todo === null}<Hash size={14} strokeWidth={1.75} />{QUICK_TAG}
							{:else}<FolderIcon size={14} strokeWidth={1.75} />No project{/if}
						{/if}
					</button>
				{/if}
				{#each extras as f (f.id)}
					{@const set = isSet(f)}
					{@const pill = set && ['select', 'multiselect'].includes(f.type)}
					{@const Icon = getFieldIcon(f.type)}
					<button
						class="where"
						class:unset={!set}
						type="button"
						title={fieldLabel(f)}
						onmousedown={(e) => e.preventDefault()}
						onclick={(e) => onField(e, f)}
					>
						{#if f.type === 'boolean'}
							<span class="box" class:on={valueOf(f) === true}>
								<Check size={10} strokeWidth={3} />
							</span>
						{:else if !pill}
							<Icon size={14} strokeWidth={1.75} />
						{/if}
						{#if !pill}<span class="field-label">{fieldLabel(f)}</span>{/if}
						{#if set && f.type !== 'boolean'}<CellValue field={f} row={sample} />{/if}
					</button>
				{/each}
				{#if todo !== null}
					<TodoCard
						draft={todo}
						soft
						bind:editOpen={datesOpen}
						onDraft={setTodo}
						onRemove={() => !allTodos && toggleTodo()}
					/>
				{/if}
				<span class="hint">Esc to save</span>
			</div>
		{/if}
		<button
			class="todo-btn"
			class:on={todo !== null}
			type="button"
			title={allTodos
				? 'New notes here are todos'
				: todo === null
					? 'Make it a todo'
					: 'Make it a plain note'}
			aria-label="Todo"
			aria-pressed={todo !== null}
			onmousedown={(e) => e.preventDefault()}
			onclick={toggleTodo}
		>
			<CircleCheckBig size={16} strokeWidth={1.75} />
		</button>
	</div>
	{#if searching}
		<input
			class="finder search-input"
			type="text"
			placeholder="{searchLabel}…"
			aria-label={searchLabel}
			spellcheck="false"
			value={query}
			bind:this={searchEl}
			oninput={(e) => (query = e.currentTarget.value)}
			onkeydown={onSearchKey}
		/>
	{/if}
	<button
		class="find-btn"
		class:search-open={!searching}
		type="button"
		title={searching ? 'Close search' : searchLabel}
		aria-label={searching ? 'Close search' : searchLabel}
		onmousedown={(e) => e.preventDefault()}
		onclick={searching ? closeSearch : openSearch}
	>
		{#if searching}<X size={16} strokeWidth={1.55} />
		{:else}<Search size={16} strokeWidth={1.55} />{/if}
	</button>
</div>

{#if !into}
	<Menu
		bind:open={menuOpen}
		anchor={projectEl}
		items={targetItems}
		selected={projectId ?? ''}
		onSelect={pickProject}
		minWidth={180}
	/>
{/if}

{#if editing}
	<CellEditor
		bind:open={editOpen}
		anchor={editEl}
		field={editing}
		value={valueOf(editing) ?? null}
		sourceId={sample.source_id || undefined}
		title={fieldLabel(editing)}
		onChange={(v) => editing && setValue(editing, v)}
	/>
{/if}

<style>
	.note-bar {
		--box-bg: var(--chip-bg);
		position: relative;
		flex-shrink: 0;
		width: 100%;
		max-width: var(--bar);
		margin: 0 auto 20px;
		transition: opacity 140ms ease;
	}

	:global(:root[data-theme-type='light']) .note-bar {
		--box-bg: var(--chip-bg-hover);
	}

	.searching .composer {
		visibility: hidden;
		transition: none;
	}

	.finder {
		position: absolute;
		top: 0;
		left: 0;
		width: 100%;
		height: var(--box);
		padding: 0 var(--find) 2px 20px;
		border: none;
		border-radius: calc(var(--box) / 2);
		outline: none;
		background: linear-gradient(var(--chip-bg-hover), var(--chip-bg-hover)) transparent;
		font-family: var(--font-ui);
		font-size: 15px;
		color: var(--color-text-primary);
		transition:
			background-color 160ms ease,
			box-shadow 160ms ease;
	}

	.finder::placeholder {
		color: var(--color-ui-muted);
	}

	.find-btn {
		position: absolute;
		top: 0;
		right: 0;
		display: grid;
		place-items: center;
		width: var(--box);
		height: var(--box);
		padding: 0;
		border: none;
		border-radius: 999px;
		--tint: var(--box-bg);
		background: linear-gradient(var(--tint), var(--tint)) transparent;
		color: var(--color-ui-dulled);
		cursor: pointer;
		transition:
			background-color 160ms ease,
			box-shadow 160ms ease;
	}

	.find-btn:hover {
		--tint: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.covered .finder,
	.covered .find-btn {
		background-color: var(--color-surface);
		box-shadow: var(--menu-shadow);
	}

	.note-bar.searching .find-btn {
		background: transparent;
		box-shadow: none;
	}

	.composer {
		position: relative;
		width: calc(100% - var(--find));
		border-radius: calc(var(--box) / 2);
		--tint: var(--box-bg);
		background: linear-gradient(var(--tint), var(--tint)) transparent;
		cursor: text;
		transition:
			--tint 140ms ease,
			background-color 160ms ease,
			box-shadow 160ms ease,
			border-radius 130ms cubic-bezier(0.33, 1, 0.68, 1);
	}

	.composer:hover,
	.composer.open {
		--tint: var(--chip-bg-hover);
	}

	.composer.open {
		border-radius: 20px;
	}

	.covered .composer {
		background-color: var(--color-surface);
		box-shadow: var(--menu-shadow);
	}

	.title {
		display: block;
		width: 100%;
		border: none;
		outline: none;
		background: transparent;
		font-family: var(--font-ui);
		color: var(--color-text-primary);
	}

	.title {
		padding: 15px 50px 0 20px;
		font-size: 18px;
		line-height: 1.4;
	}

	.title::placeholder {
		font-style: italic;
		color: var(--color-ui-muted);
	}

	.text {
		--font-editor: var(--font-ui);
		--editor-font-size: 15px;
		min-height: var(--box);
		padding: var(--note-pad, 12px) 20px;
		overflow-wrap: anywhere;
		transition:
			min-height 130ms cubic-bezier(0.33, 1, 0.68, 1),
			padding-top 130ms cubic-bezier(0.33, 1, 0.68, 1);
	}

	.body {
		position: relative;
	}

	.composer.open .text {
		min-height: 96px;
		padding-top: 8px;
	}

	.text :global(.editor-tail) {
		display: none;
	}

	.todo-btn {
		position: absolute;
		top: calc(50% - 16px);
		right: calc((var(--box) - 32px) / 2);
		z-index: 1;
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		padding: 0;
		border: none;
		border-radius: 999px;
		background: transparent;
		color: var(--color-ui-dulled);
		cursor: pointer;
	}

	.composer.open .todo-btn {
		top: calc((var(--box) - 32px) / 2);
	}

	.todo-btn:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.todo-btn.on {
		background: var(--accent-a14);
		color: var(--color-accent);
	}

	.foot {
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
		align-items: center;
		padding: 0 12px 12px;
	}

	.where {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 24px;
		padding: 0 8px;
		border: none;
		border-radius: 6px;
		background: transparent;
		font: inherit;
		font-family: var(--font-ui);
		font-size: 13px;
		color: var(--color-text-secondary);
		white-space: nowrap;
		cursor: pointer;
	}

	.where:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.where > :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-dulled);
	}

	.field-label {
		color: var(--color-ui-muted);
	}

	.field-label::first-letter {
		text-transform: uppercase;
	}

	.where.unset .field-label {
		color: var(--color-ui-dulled);
	}

	.where :global(:is(.pill, .status-pill)) {
		height: 22px;
		font-size: 12px;
		line-height: 22px;
	}

	.where :global(.pill) {
		padding: 0 8px;
		border-radius: 6px;
	}

	.box {
		box-sizing: border-box;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 14px;
		height: 14px;
		border: 1.5px solid var(--color-ui-muted);
		border-radius: 4px;
		color: transparent;
	}

	.box.on {
		background: var(--color-accent);
		border-color: var(--color-accent);
		color: #fff;
	}

	.hint {
		margin-left: auto;
		padding-right: 8px;
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.float {
		height: var(--box);
		margin: 0;
	}

	.float .composer {
		position: absolute;
		inset: 0 auto auto 0;
	}

	.float .composer.open {
		z-index: 1;
		background-color: var(--color-surface);
		box-shadow: var(--menu-shadow);
	}

	.float .composer.open .text {
		max-height: 50vh;
		overflow-y: auto;
		scrollbar-width: none;
	}
</style>
