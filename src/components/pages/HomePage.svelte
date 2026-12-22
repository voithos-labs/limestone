<script lang="ts">
	import catAsleep from '#assets/art/cat-asleep.txt?raw';
	import {
		reportError,
		addSourceRequest,
		contextMenu,
		mark,
		toasts
	} from '#lib/overlays.svelte.js';
	import {
		Calendar,
		CircleCheckBig,
		Clock,
		Crop,
		EllipsisVertical,
		Folder as FolderIcon,
		FolderInput,
		Hash,
		Image as ImageIcon,
		ImageUp,
		Maximize2,
		Minimize2,
		Minus,
		Plus,
		Search,
		X
	} from '@lucide/svelte';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { slide } from 'svelte/transition';
	import { convertFileSrc } from '@tauri-apps/api/core';
	import { appDataDir } from '@tauri-apps/api/path';
	import { readFile } from '@tauri-apps/plugin-fs';
	import { openUrl } from '@tauri-apps/plugin-opener';
	import { Editor } from '@voithos-labs/aragonite/svelte';
	import type { EditorInstance, PastedImage } from '@voithos-labs/aragonite';
	import '@voithos-labs/aragonite/styles/editor-theme.css';
	import '../editor/editor-tokens.css';
	import { EDITOR_PLUGINS, logPluginError } from '../editor/editor-plugins';
	import { noteEditor } from '../editor/note-editor-plugin';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import Doc from '#lib/models/Doc.js';
	import View, {
		ANNOTATION,
		TODO,
		buildCover,
		coverArt,
		parseCover,
		type CoverArt,
		type FilterNode
	} from '#lib/models/View.svelte.js';
	import { tagId } from '#lib/models/Tag.js';
	import { creationSource, getSource, type Source } from '#lib/models/Source.js';
	import {
		deleteSourceAsset,
		encodeDestination,
		importSourceAssetBytes,
		MIME_EXTS
	} from '#lib/services/assets.js';
	import { currentThemeType } from '#lib/services/theme.svelte.js';
	import { registerDocumentEditor } from '#lib/shortcuts.js';
	import { folderIdPath, folderIdSource } from '#lib/models/Folder.js';
	import { getViewIcon } from '#lib/views/filterDisplay.js';
	import { stripMd } from '#lib/views/FaceRows.svelte.js';
	import { stampTitle } from '#lib/views/dateFormat.js';
	import { openProjectSetup } from '#lib/views/project.svelte.js';
	import { nameGuard } from '#lib/util/paths.js';
	import MasonryFace from '../views/faces/MasonryFace.svelte';
	import TodoCard from '../editor/TodoCard.svelte';
	import Menu from '../ui/Menu.svelte';
	import Cover from '../ui/Cover.svelte';
	import ClockHero from '../ui/ClockHero.svelte';
	import CoverSourceDialog from '../dialogs/CoverSourceDialog.svelte';

	let {
		editor,
		settings,
		onAddSource
	}: { editor: EditorState; settings: SettingsState; onAddSource?: () => void } = $props();

	const QUICK_TAG = 'quicknotes';
	const DRAFT_KEY = 'home-draft';
	const TITLE_MAX = 100;
	const OPEN_MS = 130;
	const COVER_HEIGHT = 198;

	const railed = $derived(settings.get<boolean>('appearance.sidebar') ?? false);

	const header = $derived(settings.get<string>('home.header') ?? 'date');
	const coverRef = $derived(settings.get<string>('home.cover') ?? '');
	const cover = $derived(parseCover(coverRef));
	let coverBroken = $state('');
	const coverUrl = $derived(
		cover.ref && cover.ref !== coverBroken ? convertFileSrc(cover.ref, 'appasset') : ''
	);
	const coverFull = $derived(!!coverUrl && (settings.get<boolean>('home.cover_full') ?? false));
	let adjusting = $state(false);
	let homeEl: HTMLElement | null = $state(null);
	let homeWidth = $state(0);
	let homeHeight = $state(0);
	let probe: HTMLImageElement | null = $state.raw(null);
	let ink = $state('');
	let dim = $state(0);
	let toolInk = $state('');
	let nearTop = $state(false);

	$effect(() => {
		const ref = coverUrl && cover.ref;
		probe = null;
		ink = '';
		dim = 0;
		toolInk = '';
		if (!ref) return;
		let stale = false;
		void appDataDir()
			.then(async (dir) => {
				const img = new Image();
				img.crossOrigin = 'anonymous';
				img.src = convertFileSrc(`${dir}/assets/${ref}`);
				await img.decode();
				if (!stale) probe = img;
			})
			.catch((e) => console.error('cover brightness unread', e));
		return () => (stale = true);
	});

	$effect(() => {
		void [homeWidth, homeHeight, coverFull, header];
		const { x, y, z } = cover;
		const box = homeEl?.querySelector('.banner')?.getBoundingClientRect();
		const parts = [...(homeEl?.querySelectorAll('.masthead .hero, .masthead .cat') ?? [])]
			.map((el) => el.getBoundingClientRect())
			.filter((b) => b.width);
		const tools = homeEl?.querySelector('.tools')?.getBoundingClientRect();
		if (!probe || !box || !tools) return;
		const corner = readInk(probe, box, tools, x, y, z, 3).best;
		if (!parts.length) {
			({ ink, dim } = { ink: '', dim: 0 });
			toolInk = corner;
			return;
		}
		const left = Math.min(...parts.map((b) => b.left));
		const top = Math.min(...parts.map((b) => b.top));
		const text = new DOMRect(
			left,
			top,
			Math.max(...parts.map((b) => b.right)) - left,
			Math.max(...parts.map((b) => b.bottom)) - top
		);
		const read = readInk(probe, box, text, x, y, z, header === 'clock' ? 3.5 : 4.5);
		ink = read.ink;
		dim = read.dim;
		toolInk = read.dim ? read.ink : corner;
	});

	const luminance = (rgb: number[]) => {
		const [r, g, b] = rgb.map((v) =>
			v <= 10 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4
		);
		return 0.2126 * r + 0.7152 * g + 0.0722 * b;
	};

	function readInk(
		img: HTMLImageElement,
		box: DOMRect,
		text: DOMRect,
		x: number,
		y: number,
		z: number,
		contrast: number
	): { ink: string; best: string; dim: number } {
		const W = 48;
		const H = 12;
		const scale = Math.max(box.width / img.naturalWidth, box.height / img.naturalHeight) * z;
		const w = img.naturalWidth * scale;
		const h = img.naturalHeight * scale;
		const left = box.left + ((box.width - w) * x) / 100 - text.left;
		const top = box.top + ((box.height - h) * y) / 100 - text.top;
		const kx = W / text.width;
		const ky = H / text.height;
		const canvas = document.createElement('canvas');
		canvas.width = W;
		canvas.height = H;
		const ctx = canvas.getContext('2d')!;
		ctx.imageSmoothingQuality = 'high';
		ctx.fillStyle = getComputedStyle(homeEl!).getPropertyValue('--color-surface');
		ctx.fillRect(0, 0, W, H);
		ctx.drawImage(img, left * kx, top * ky, w * kx, h * ky);
		const { data } = ctx.getImageData(0, 0, W, H);
		const mean = [0, 0, 0];
		const lums: number[] = [];
		for (let i = 0; i < data.length; i += 4) {
			const rgb = [data[i], data[i + 1], data[i + 2]];
			rgb.forEach((v, c) => (mean[c] += v / (W * H)));
			lums.push(luminance(rgb));
		}
		lums.sort((a, b) => a - b);
		const worst = (tone: number[]) => {
			const own = luminance(tone);
			const at = lums[Math.floor(lums.length * (own > 0.5 ? 0.9 : 0.1))];
			return (Math.max(own, at) + 0.05) / (Math.min(own, at) + 0.05);
		};
		const pale = mean.map((v) => Math.round(v * 0.12 + 255 * 0.88));
		const deep = mean.map((v) => Math.round(v * 0.2));
		const best = worst(pale) >= worst(deep) ? pale : deep;
		const css = `rgb(${best.join(' ')})`;
		if (worst(best) >= 3) return { ink: css, best: css, dim: 0 };
		const target = (luminance(pale) + 0.05) / contrast - 0.05;
		const bright = lums[Math.floor(lums.length * 0.9)];
		return {
			ink: `rgb(${pale.join(' ')})`,
			best: css,
			dim: Math.min(0.5, Math.max(0.1, 1 - (target / bright) ** (1 / 2.2)))
		};
	}
	let configOpen = $state(false);
	let configEl: HTMLElement | null = $state(null);
	let coverOpen = $state(false);

	const configItems = $derived([
		{ value: 'date', label: 'Date', icon: Calendar },
		{ value: 'clock', label: 'Clock', icon: Clock },
		{ value: 'none', label: 'No header', icon: Minus },
		...(coverUrl
			? []
			: [{ kind: 'divider' as const }, { value: 'cover', label: 'Add cover', icon: ImageIcon }])
	]);

	function setHome(key: string, value: string | boolean) {
		settings.set(`home.${key}`, value).catch((e) => reportError(e, "That couldn't be saved."));
	}

	function onPointerMove(e: PointerEvent) {
		const scroll = homeEl?.querySelector('.scroll');
		if (!homeEl || !scroll || !coverUrl) return;
		nearTop = e.clientY - homeEl.getBoundingClientRect().top + scroll.scrollTop < COVER_HEIGHT;
	}

	function onConfig(value: string) {
		configOpen = false;
		if (value === 'cover') coverOpen = true;
		else setHome('header', value);
	}

	const view = View.create('Home');
	const face = view.faces[0];
	const tagsField = view.fields.find((f) => f.type === 'tags');
	let searching = $state(false);
	let searchEl: HTMLInputElement | null = $state(null);
	const query = $derived((view.state.search as string | undefined) ?? '');
	const scope: FilterNode | null = $derived(
		tagsField
			? {
					field_id: tagsField.id,
					op: 'has_none',
					value: query.trim() ? [ANNOTATION] : [ANNOTATION, TODO]
				}
			: null
	);

	let grid: MasonryFace | null = $state(null);
	let projects: View[] = $state([]);
	let covers: Record<string, CoverArt> = $state({});

	onMount(() => {
		View.listSaved()
			.then(async (all) => {
				projects = all
					.filter((v) => !v.builtin)
					.sort((a, b) => b.accessedAt.getTime() - a.accessedAt.getTime());
				const art = await Promise.all(
					projects.filter((v) => v.cover).map(async (v) => [v.id, await coverArt(v.unit, v.cover)])
				);
				covers = Object.fromEntries(art.filter(([, a]) => a));
			})
			.catch((e) => console.error('home projects failed', e));
	});

	type Draft = {
		title: string;
		body: string;
		projectId: string | null;
		sourceId: string | null;
		images: string[];
		todo: string | null;
	};

	function readDraft(): Draft {
		const none: Draft = {
			title: '',
			body: '',
			projectId: null,
			sourceId: null,
			images: [],
			todo: null
		};
		try {
			return { ...none, ...JSON.parse(localStorage.getItem(DRAFT_KEY) ?? '{}') };
		} catch {
			return none;
		}
	}

	const kept = readDraft();
	let title = $state(kept.title);
	let body = kept.body;
	let projectId: string | null = $state(kept.projectId);
	let imageSource: Source | null = null;
	let images: string[] = kept.images;
	let todo: string | null = $state(kept.todo);
	let datesOpen = $state(false);
	let titleEl: HTMLInputElement | null = $state(null);
	let open = $state(!!(kept.title || kept.body));
	let menuOpen = $state(false);
	let editorMenu = false;
	let filing = false;
	let alive = true;
	const importing = new Set<Promise<unknown>>();
	let composerEl: HTMLElement | null = $state(null);
	let instance: EditorInstance | undefined = $state();
	let projectEl: HTMLElement | null = $state(null);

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

	onMount(() => {
		(kept.sourceId ? getSource(kept.sourceId) : creationSource())
			.then((source) => {
				imageSource = source ?? null;
				if (images.length) instance?.load(body);
			})
			.catch((e) => console.error('home source failed', e));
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
			localStorage.removeItem(DRAFT_KEY);
			return;
		}
		const draft: Draft = {
			title,
			body,
			projectId,
			sourceId: images.length ? (imageSource?.id ?? null) : null,
			images,
			todo
		};
		localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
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
		imageSource ??= (await creationSource()) ?? null;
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
		if (title || was.todo === null) return { title, text };
		const [first, ...rest] = text.split('\n');
		const plain = stripMd(first).trim();
		if (!plain) return { title, text };
		if (plain.length > TITLE_MAX || first.includes('![')) {
			return { title: plain.slice(0, TITLE_MAX).trim(), text };
		}
		return { title: plain, text: rest.join('\n').trim() };
	}

	async function write(was: Draft, from: Source | null): Promise<boolean> {
		const into = projects.find((v) => v.id === was.projectId) ?? null;
		const unit = into?.unit ?? null;
		const inFolder = unit?.startsWith('folder:') ? unit : null;
		const source = inFolder ? await getSource(folderIdSource(inFolder)) : await creationSource();
		if (!source) return false;
		const used = was.images.filter((rel) => was.body.includes(encodeDestination(rel)));
		const moving = !!from && from.id !== source.id;
		const { title: name, text } = titled(was);
		const isTodo = was.todo !== null;
		const tags = inFolder ? [] : unit ? [unit] : isTodo ? [] : [tagId(QUICK_TAG)];
		const doc = await MarkdownHandle.createFromTitle(source, {
			title: name || stampTitle(),
			body: moving ? await moveImages(text, used, from, source) : text,
			dir: inFolder ? folderIdPath(inFolder) : '',
			groupIds: isTodo ? [...new Set([...tags, TODO])] : tags,
			properties: JSON.parse(was.todo || '{}')
		});
		if (isTodo) {
			toasts.push(into ? `Todo added to ${mark('project', into.slug)}.` : 'Todo added.', {
				variant: 'info',
				timeout: 5000,
				action: { label: 'Open', run: () => openRow(doc.id) }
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
		const was: Draft = { title, body, projectId, sourceId: imageSource?.id ?? null, images, todo };
		const from = images.length ? imageSource : null;
		title = '';
		images = [];
		todo = null;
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
			({ title, projectId, images, todo } = was);
			open = true;
			setBody(was.body);
			stash();
		};
		try {
			if (await write(was, from)) {
				stash();
				if (alive) await grid?.reload();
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
		if (!open || busy || editorMenu) return;
		if (composerEl?.contains(e.target as Node)) return;
		void file();
	}

	function onKey(e: KeyboardEvent) {
		if (e.isComposing || e.defaultPrevented) return;
		const inTitle = e.target instanceof HTMLInputElement && e.target.classList.contains('title');
		if (e.key === 'Escape') {
			e.preventDefault();
			(document.activeElement as HTMLElement | null)?.blur();
			void file();
		} else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
			e.preventDefault();
			void file().then(() => focusBody());
		} else if (inTitle && (e.key === 'Enter' || e.key === 'ArrowDown')) {
			e.preventDefault();
			void focusBody(0);
		}
	}

	function onPress(e: MouseEvent) {
		if (open || e.button !== 0 || (e.target as Element).closest('button')) return;
		e.stopPropagation();
		if (e.type !== 'mousedown') return;
		e.preventDefault();
		open = true;
		void focusBody();
	}

	async function openSearch() {
		searching = true;
		await tick();
		searchEl?.focus();
	}

	function closeSearch() {
		searching = false;
		view.state.search = '';
	}

	function onSearchKey(e: KeyboardEvent) {
		if (e.key !== 'Escape' || e.isComposing) return;
		e.preventDefault();
		if (query) view.state.search = '';
		else closeSearch();
	}

	async function toggleTodo() {
		todo = todo === null ? '{}' : null;
		stash();
		open = true;
		await tick();
		if (todo !== null && !title && !body.trim()) titleEl?.focus();
		else if (!composerEl?.contains(document.activeElement)) void focusBody();
	}

	function setTodo(properties: string) {
		todo = properties;
		stash();
	}

	let typed = '';
	function typeAnywhere(e: KeyboardEvent) {
		if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented) return;
		if (coverOpen || configOpen || adjusting) return;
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

	const busy = $derived(menuOpen || datesOpen || contextMenu.open);
	let busyWas = false;
	$effect(() => {
		if (busyWas && !busy && untrack(() => open)) {
			if (untrack(() => todo !== null && !body.trim())) titleEl?.focus();
			else void focusBody();
		}
		busyWas = busy;
	});

	function openRow(id: string, how: boolean | 'side' = false) {
		Doc.load(id)
			.then((d) => {
				if (how === 'side') editor.beside().openDetail(TabState.docContent(d), 'Home');
				else editor.openDoc(d);
			})
			.catch((e) => reportError(e, "That note couldn't be opened."));
	}
</script>

<svelte:window onkeydown={typeAnywhere} onpointerdowncapture={onLeave} onfocusin={onLeave} />

{#snippet banner()}
	<div class="banner" style:--dim={dim}>
		<Cover
			url={coverUrl}
			x={cover.x}
			y={cover.y}
			z={cover.z}
			bind:adjusting
			onSave={(x, y, z) => setHome('cover', buildCover(cover.ref, x, y, z))}
			onError={() => (coverBroken = cover.ref)}
		/>
	</div>
{/snippet}

<div
	class="home"
	class:full={coverFull}
	class:adjusting
	bind:this={homeEl}
	bind:clientWidth={homeWidth}
	bind:clientHeight={homeHeight}
	role="presentation"
	onpointermove={onPointerMove}
	onpointerleave={() => (nearTop = false)}
>
	{#if coverFull}{@render banner()}{/if}
	<div class="scroll">
		{#if coverUrl && !coverFull}{@render banner()}{/if}
		<div
			class="tools"
			class:covered={!!coverUrl}
			class:shown={nearTop}
			class:away={adjusting}
			style:--tool-ink={toolInk || null}
		>
			{#if coverUrl}
				{#snippet tool(label: string, Icon: typeof Crop, run: () => void)}
					<button
						class="tool"
						type="button"
						title={label}
						aria-label={label}
						onmousedown={(e) => e.preventDefault()}
						onclick={run}
					>
						<Icon size={16} strokeWidth={1.75} />
					</button>
				{/snippet}
				{@render tool('Adjust cover', Crop, () => (adjusting = true))}
				{@render tool('Replace cover', ImageUp, () => (coverOpen = true))}
				{@render tool(
					coverFull ? 'Cover the top only' : 'Cover the full page',
					coverFull ? Minimize2 : Maximize2,
					() => setHome('cover_full', !coverFull)
				)}
				{@render tool('Remove cover', X, () => setHome('cover', ''))}
				<span class="split"></span>
			{/if}
			<button
				class="config"
				type="button"
				title="Customize home"
				aria-label="Customize home"
				bind:this={configEl}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => (configOpen = !configOpen)}
			>
				<EllipsisVertical size={16} />
			</button>
		</div>
		<div class="inner" class:covered={!!coverUrl}>
			{#if header !== 'none' || coverUrl}
				<div class="masthead" class:centered={header === 'clock'} style:--ink={ink || null}>
					{#if header !== 'none'}<ClockHero clock={header === 'clock'} />{/if}
					{#if header === 'date'}<pre class="cat" aria-hidden="true">{catAsleep}</pre>{/if}
				</div>
			{/if}
			<div class="bar" class:searching>
				<div
					class="composer"
					class:open
					role="group"
					aria-label="Take a note"
					bind:this={composerEl}
					onpointerdowncapture={onPress}
					onmousedowncapture={onPress}
					onfocusin={() => (open = true)}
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
					<div class="text" role="presentation" onclick={onBodyClick}>
						<Editor
							bind:this={instance}
							source={kept.body}
							presentationMode="live"
							scrollMode="host"
							theme={currentThemeType()}
							blockDragHandles={false}
							searchBar={false}
							placeholder={todo === null ? 'Take a note…' : 'Add details…'}
							{plugins}
							{resolveImageUrl}
							{onPasteImage}
							{onLinkActivate}
							onError={logPluginError}
						/>
					</div>
					{#if open}
						<div class="foot" transition:slide={{ duration: OPEN_MS }}>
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
									{:else}<FolderIcon size={13} strokeWidth={1.75} />{/if}
									{project.slug}
								{:else}
									{#if todo === null}<Hash size={13} strokeWidth={1.75} />{QUICK_TAG}
									{:else}<FolderIcon size={13} strokeWidth={1.75} />No project{/if}
								{/if}
							</button>
							{#if todo !== null}
								<TodoCard
									draft={todo}
									bind:editOpen={datesOpen}
									onDraft={setTodo}
									onRemove={toggleTodo}
								/>
							{/if}
							<span class="hint">Esc to save</span>
						</div>
					{/if}
					<button
						class="todo-btn"
						class:on={todo !== null}
						type="button"
						title={todo === null ? 'Make it a todo' : 'Make it a plain note'}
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
						placeholder="Search your notes…"
						aria-label="Search your notes"
						spellcheck="false"
						value={query}
						bind:this={searchEl}
						oninput={(e) => (view.state.search = e.currentTarget.value)}
						onkeydown={onSearchKey}
					/>
				{/if}
				<button
					class="find-btn"
					class:search-open={!searching}
					type="button"
					title={searching ? 'Close search' : 'Search your notes'}
					aria-label={searching ? 'Close search' : 'Search your notes'}
					onmousedown={(e) => e.preventDefault()}
					onclick={searching ? closeSearch : openSearch}
				>
					{#if searching}<X size={16} strokeWidth={1.55} />
					{:else}<Search size={16} strokeWidth={1.55} />{/if}
				</button>
			</div>

			{#if !railed}
				<div class="chips">
					{#each projects.slice(0, 6) as v (v.id)}
						{@const Icon = getViewIcon(v)}
						{@const cover = covers[v.id]}
						<button class="chip" type="button" onclick={() => editor.openView(v)}>
							{#if cover}
								<span
									class="cover"
									style:background-image="url('{cover.url}')"
									style:background-position="{cover.x}% {cover.y}%"
									style:background-size="{cover.z * 100}%"
								></span>
							{/if}
							{#if v.emoji}
								<span class="chip-emoji">{v.emoji}</span>
							{:else}
								<Icon size={15} strokeWidth={1.75} />
							{/if}
							<span class="chip-name">{v.slug}</span>
						</button>
					{/each}
					<button class="chip" type="button" onclick={() => openProjectSetup(editor)}>
						<Plus size={15} strokeWidth={1.75} /><span class="chip-name">New project</span>
					</button>
					<button class="chip" type="button" onclick={() => onAddSource?.()}>
						<FolderInput size={15} strokeWidth={1.75} /><span class="chip-name">Add source</span>
					</button>
				</div>
			{/if}

			<div class="notes">
				<MasonryFace
					bind:this={grid}
					{view}
					{face}
					{scope}
					quiet
					moveable
					editable={false}
					limit={30}
					onOpenRow={openRow}
				/>
			</div>
		</div>
	</div>
</div>

<Menu
	bind:open={menuOpen}
	anchor={projectEl}
	items={targetItems}
	selected={projectId ?? ''}
	onSelect={pickProject}
	minWidth={180}
/>

<Menu
	bind:open={configOpen}
	anchor={configEl}
	items={configItems}
	selected={header}
	onSelect={onConfig}
	minWidth={180}
/>

<CoverSourceDialog
	bind:open={coverOpen}
	maxEdge={3840}
	onPicked={(ref) => {
		coverBroken = '';
		setHome('cover', ref);
	}}
/>

<style>
	.home {
		--box: 52px;
		--box-top: 172px;
		--find: calc(var(--box) + 10px);
		--bar: min(662px, 100%);
		position: relative;
		height: calc(100% - 4px);
		margin: 2px;
		border-radius: 6px;
		overflow: hidden;
		font-family: var(--font-ui);
		color: var(--color-text-primary);
	}

	.scroll {
		position: relative;
		height: 100%;
		overflow-y: auto;
		scrollbar-width: none;
	}

	.scroll::-webkit-scrollbar {
		display: none;
	}

	.banner {
		position: absolute;
		inset: 0 0 auto;
		height: calc(var(--box-top) + var(--box) / 2);
		border-radius: 6px;
		overflow: hidden;
	}

	.banner::after {
		content: '';
		position: absolute;
		inset: 0;
		background: rgba(0, 0, 0, var(--dim, 0));
		transition: background-color 200ms ease;
		pointer-events: none;
	}

	.full .banner {
		height: 100%;
	}

	.full {
		--quiet-card-bg: var(--color-surface);
		--quiet-card-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
	}

	.full .chip {
		background: var(--color-surface);
	}

	.tools {
		position: absolute;
		top: 11px;
		right: 14px;
		z-index: 1;
		display: flex;
	}

	.tools.away {
		visibility: hidden;
	}

	.config,
	.tool {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		padding: 0;
		border: none;
		border-radius: 8px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.config:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.covered .config,
	.tool {
		background: transparent;
		color: var(--tool-ink, var(--color-text-primary));
		opacity: 0.75;
		transition: opacity 120ms ease;
	}

	.tool {
		opacity: 0;
		pointer-events: none;
	}

	.split {
		align-self: center;
		width: 1px;
		height: 16px;
		margin: 0 5px;
		background: var(--tool-ink, var(--color-text-primary));
		opacity: 0;
		transition: opacity 120ms ease;
	}

	.shown .split,
	.tools:focus-within .split {
		opacity: 0.35;
	}

	.shown .tool,
	.tools:focus-within .tool {
		opacity: 0.75;
		pointer-events: auto;
	}

	.tools.covered button:hover,
	.tools.covered button:focus-visible {
		opacity: 1;
	}

	.masthead {
		transition: opacity 140ms ease;
	}

	.adjusting .masthead,
	.adjusting .bar,
	.full.adjusting .chips,
	.full.adjusting .notes {
		opacity: 0.35;
	}

	.masthead {
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		width: 100%;
		max-width: var(--bar);
		min-height: 58px;
		margin: 0 auto -12px;
		padding: 0 20px;
	}

	.masthead.centered {
		justify-content: center;
	}

	.masthead :global(.hero) {
		padding-bottom: 14px;
	}

	.masthead.centered :global(.hero) {
		padding-bottom: 28px;
	}

	.inner.covered .masthead :global(.hero *) {
		color: var(--ink, var(--color-text-primary));
	}

	.inner.covered .masthead {
		flex-shrink: 0;
		height: calc(var(--box-top) - 64px);
	}

	.cat {
		margin: 0 var(--find) -2px auto;
		font-family: var(--font-mono);
		font-size: 11px;
		line-height: 1.15;
		color: var(--color-ui-muted);
		user-select: none;
	}

	.inner.covered .cat {
		margin-bottom: 1px;
		color: var(--ink, var(--color-text-primary));
	}

	@media (max-width: 640px) {
		.cat {
			display: none;
		}
	}

	.inner {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 12px;
		max-width: var(--view-max-width, 1000px);
		margin: 0 auto;
		padding: 64px 24px 48px;
	}

	.notes {
		margin: 0 -24px;
	}

	.bar {
		position: relative;
		flex-shrink: 0;
		width: 100%;
		max-width: var(--bar);
		margin: 0 auto 20px;
		transition: opacity 140ms ease;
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
		background: var(--chip-bg-hover);
		font-family: var(--font-ui);
		font-size: 15px;
		color: var(--color-text-primary);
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
		background: var(--chip-bg);
		color: var(--color-ui-dulled);
		cursor: pointer;
	}

	.find-btn:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.inner.covered .finder,
	.inner.covered .find-btn {
		background: var(--color-surface);
		box-shadow: var(--menu-shadow);
	}

	.inner .searching .find-btn {
		background: transparent;
		box-shadow: none;
	}

	.full .notes :global(.lf-empty) {
		width: fit-content;
		margin: 0 auto;
		padding: 7px 16px;
		border-radius: 999px;
		background: var(--color-surface);
	}

	.composer {
		position: relative;
		width: calc(100% - var(--find));
		border-radius: calc(var(--box) / 2);
		background: var(--chip-bg);
		cursor: text;
		transition:
			background-color 140ms ease,
			border-radius 130ms cubic-bezier(0.33, 1, 0.68, 1);
	}

	.composer:hover,
	.composer.open {
		background: var(--chip-bg-hover);
	}

	.composer.open {
		border-radius: 20px;
	}

	.inner.covered .composer {
		background: var(--color-surface);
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
		padding: 12px 20px;
		overflow-wrap: anywhere;
		transition:
			min-height 130ms cubic-bezier(0.33, 1, 0.68, 1),
			padding-top 130ms cubic-bezier(0.33, 1, 0.68, 1);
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
		right: 12px;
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
		top: 10px;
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
		gap: 6px;
		align-items: center;
		padding: 0 14px 12px;
	}

	.where {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: 24px;
		padding: 0 10px 0 8px;
		border: none;
		border-radius: 999px;
		background: var(--chip-bg);
		font: inherit;
		font-size: 12px;
		color: var(--color-text-secondary);
		cursor: pointer;
	}

	.where:hover {
		background: var(--chip-bg-hover);
	}

	.hint {
		margin-left: auto;
		padding-right: 4px;
		font-size: 12px;
		color: var(--color-ui-muted);
	}

	.chips {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
		gap: 10px;
	}

	.chip {
		position: relative;
		isolation: isolate;
		overflow: hidden;
		display: flex;
		align-items: center;
		gap: 9px;
		height: 48px;
		padding: 0 12px;
		border: none;
		border-radius: 8px;
		background: var(--chip-bg);
		font: inherit;
		font-size: 13px;
		color: inherit;
		text-align: left;
		cursor: pointer;
		transition: background-color 80ms ease;
	}

	.chip:hover {
		background: var(--chip-bg-hover);
	}

	.chip :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.chip-emoji {
		width: 16px;
		text-align: center;
		font-size: 14px;
		line-height: 1;
	}

	.chip-name {
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.cover {
		position: absolute;
		inset: 0;
		z-index: -1;
		background-repeat: no-repeat;
		-webkit-mask-image: linear-gradient(
			to right,
			transparent 0%,
			rgba(0, 0, 0, 0.15) 40%,
			rgba(0, 0, 0, 0.65) 70%,
			#000 100%
		);
		mask-image: linear-gradient(
			to right,
			transparent 0%,
			rgba(0, 0, 0, 0.15) 40%,
			rgba(0, 0, 0, 0.65) 70%,
			#000 100%
		);
	}
</style>
