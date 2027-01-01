<script lang="ts">
	import { returnFocus } from '#lib/focus.js';
	import { reportError } from '#lib/overlays.svelte.js';
	import { mark } from '#lib/overlays.svelte.js';
	import type View from '#lib/models/View.svelte.js';
	import type { ViewField, ViewFieldType } from '#lib/models/View.svelte.js';
	import { sanitizeName, enclosingProject, listSavedViewJSON } from '#lib/models/View.svelte.js';
	import { onSourceReconciled } from '#lib/models/Source.js';
	import { foldersHidden } from '#lib/models/Settings.svelte.js';
	import ShareMark from '../ui/ShareMark.svelte';
	import Folder, {
		folderId,
		folderIdSource,
		folderIdPath,
		isSourceRoot
	} from '#lib/models/Folder.js';
	import Tag, { tagSlug } from '#lib/models/Tag.js';
	import {
		dashboardNotes,
		dashboardSections,
		DASH_SECTION_LABEL
	} from '#lib/views/project.svelte.js';
	import FaceSwitcher from './FaceSwitcher.svelte';
	import ArrangeFields, { arrangesFields, type FaceSetting } from './ArrangeFields.svelte';
	import FilterEditor from './FilterEditor.svelte';
	import EmojiPicker from './editors/EmojiPicker.svelte';
	import DocPickerPanel from './DocPicker.svelte';
	import type { DocPicker } from '#lib/views/project.svelte.js';
	import {
		getFaceIcon,
		fieldMenuEntries,
		getFieldIcon,
		getUnitIcon
	} from '#lib/views/filterDisplay.js';
	import { fieldLabel } from '#lib/views/fieldValue.js';
	import { VIEW_FIELD_SORTABLE, MANUAL_SORT } from '#lib/models/View.svelte.js';
	import { isMenuItem, type MenuEntry } from '#lib/overlays.svelte.js';
	import Menu from '../ui/Menu.svelte';
	import {
		Funnel,
		SlidersHorizontal,
		ArrowLeft,
		ArrowRight,
		ChevronDown,
		Plus,
		Search,
		EllipsisVertical,
		X,
		ArrowDownUp,
		ArrowUpAZ,
		ArrowDownAZ,
		GripVertical,
		GitBranch,
		Globe,
		ChevronRight,
		SquareArrowOutUpRight,
		GalleryVertical,
		LayoutDashboard,
		List,
		CircleCheckBig
	} from '@lucide/svelte';
	import { tick, untrack } from 'svelte';
	import { ctxMenu } from '#lib/overlays.svelte.js';
	import { canMoveInto, isMove, moveInto, movingNow, readMove } from '#lib/views/move.svelte.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { nameGuard, type NameKind } from '#lib/util/paths.js';
	import NoteBar from './NoteBar.svelte';
	import type { FilterNode } from '#lib/models/View.svelte.js';
	import { isDerived } from '#lib/models/View.svelte.js';

	let {
		view,
		docPicker,
		onMore,
		onShare,
		onOpenNewTab,
		onOpenUnit,
		titleProblem = () => null,
		nav,
		covered = false,
		docked = false,
		lifted = false,
		canNote = false,
		noteScope = null,
		place,
		onFiled
	}: {
		view: View;
		docPicker?: DocPicker;
		onMore?: (anchor: HTMLElement) => void;
		onShare?: () => void;
		onOpenNewTab?: (id: string, name: string) => void;
		onOpenUnit?: (id: string, name: string) => void;
		titleProblem?: (name: string) => string | null;
		nav?: { back?: NavStep; forward?: NavStep };
		covered?: boolean;
		docked?: boolean;
		lifted?: boolean;
		canNote?: boolean;
		noteScope?: FilterNode | null;
		place?: HeaderPlace;
		onFiled?: () => unknown;
	} = $props();

	type HeaderPlace = {
		icon: typeof Funnel;
		trail: { id: string; slug: string; repo?: boolean }[];
		action?: { label: string; icon: typeof Funnel; run: () => void };
		toggle?: { label: string; icon: typeof Funnel; on: boolean; run: () => void };
		tools: { label: string; icon: typeof Funnel; run: (anchor: HTMLElement) => void }[];
		onMoved?: () => unknown;
	};

	type NavStep = { label: string; go: () => void };
	const navBack = $derived(nav?.back);
	const navForward = $derived(nav?.forward);

	const activeFace = $derived(
		view.faces.find((f) => f.id === view.state.active_face_id) ?? view.faces[0]
	);
	let rowW = $state(0);

	let searching = $state(untrack(() => !!view.state.search));
	function onTitlePress(e: MouseEvent) {
		if (e.button === 2 && e.target !== document.activeElement) e.preventDefault();
	}

	function onTitleMenu(e: MouseEvent) {
		const target = e.target as HTMLElement;
		if (!onMore || view.builtin || (view.temporary && !view.unit)) return;
		if (target === document.activeElement && target.tagName === 'INPUT') return;
		e.preventDefault();
		e.stopPropagation();
		onMore(e.currentTarget as HTMLElement);
	}
	const upcomingShown = $derived(
		activeFace?.type === 'dashboard' &&
			dashboardSections(activeFace).some((s) => s.id === 'todo' && !s.hidden)
	);
	const filterCount = $derived(
		view.filter.children.length +
			(activeFace?.additive_filter.children.length ?? 0) +
			(upcomingShown ? (activeFace?.config.todo_filter?.children.length ?? 0) : 0)
	);

	const noteable = $derived(view.ownFields.filter((f) => !isDerived(f.type) && f.type !== 'tags'));
	const noteFields = $derived.by(() => {
		const first = [...noteable]
			.sort((a, b) => Number(b.id === groupById) - Number(a.id === groupById))
			.slice(0, 3);
		return noteable.filter((f) => first.includes(f));
	});
	const noteTo = $derived({ view, face: activeFace, scope: noteScope, fields: noteFields });

	// ── Fields (columns shown in the active face) ───
	let arrangeOpen = $state(false);

	function addField(type: ViewFieldType): ViewField {
		const field = view.addFieldOfType(type);
		if (activeFace) activeFace.display_field_ids = [...activeFace.display_field_ids, field.id];
		return field;
	}

	function renameField(fieldId: string, raw: string) {
		const f = view.fields.find((ff) => ff.id === fieldId);
		if (!f) return;
		const newName = sanitizeName(raw);
		if (!newName || newName === f.name) return;
		view
			.renameField(f, newName)
			.catch((e) => reportError(e, `The field "${f.name}" couldn't be renamed.`));
	}

	// A doc face draws one document, so its search picks which one, a dropdown under this bar
	// instead of filtering rows in place.
	const picking = $derived(activeFace?.type === 'doc' ? docPicker : undefined);

	let searchChipEl: HTMLElement | null = $state(null);
	let noteRow: HTMLElement | null = $state(null);
	let placed: { id: string; face?: string } | null = null;
	let slides: Animation[] = [];
	const inputIn = (row: HTMLElement) => row.querySelector<HTMLElement>('.composer, .search-chip');
	$effect.pre(() => {
		const next = { id: view.id, face: activeFace?.id };
		untrack(() => {
			const was = placed;
			placed = next;
			const row = noteRow;
			if (!row || was?.id !== next.id || was.face === next.face) return;
			if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
			const parts = [...row.children] as HTMLElement[];
			const from = parts.map((el) => el.getBoundingClientRect().left);
			const oldInput = inputIn(row);
			const oldWidth = oldInput?.getBoundingClientRect().width ?? 0;
			void tick().then(() => {
				for (const s of slides) s.cancel();
				slides = [];
				const run = (el: Element, frames: Keyframe[]) =>
					slides.push(
						el.animate(frames, { duration: 160, easing: 'cubic-bezier(0.33, 1, 0.68, 1)' })
					);
				parts.forEach((el, i) => {
					const dx = from[i] - el.getBoundingClientRect().left;
					if (dx) run(el, [{ transform: `translateX(${dx}px)` }, { transform: 'none' }]);
				});
				const input = inputIn(row);
				if (!input?.matches('.composer')) return;
				const bar = input.parentElement!;
				const full = bar.clientWidth;
				const start = full + oldWidth - input.offsetWidth;
				if (oldWidth && start !== full)
					run(bar, [
						{ width: `${start}px`, maxWidth: 'none' },
						{ width: `${full}px`, maxWidth: 'none' }
					]);
				if (oldInput !== input)
					for (const el of input.children) run(el, [{ opacity: 0 }, { opacity: 1 }]);
			});
		});
	});

	$effect(() => {
		if (picking) picking.anchor = searchChipEl;
	});

	$effect(() => {
		if (!picking && docPicker?.open) docPicker.open = false;
	});

	function onSearchKey(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			if (view.state.search) view.state.search = '';
			else if (picking?.open) picking.open = false;
			else (e.currentTarget as HTMLInputElement).blur();
			return;
		}
		if (!picking) return;
		if (e.key === 'Enter') {
			e.preventDefault();
			const first = picking.results[0];
			if (first) picking.pick(first.id);
		} else if (e.key === 'ArrowDown') {
			e.preventDefault();
			picking.open = true;
		}
	}

	// ── Group: a list groups by anything groupable or nothing; a board's columns need a select or boolean ──
	const groupTarget = $derived(
		activeFace && (activeFace.type === 'list' || activeFace.type === 'kanban') ? activeFace : null
	);
	const groupById = $derived((groupTarget?.config.group_by ?? null) as string | null);
	const groupLabel = $derived.by(() => {
		const f = groupById ? view.fields.find((ff) => ff.id === groupById) : null;
		return f ? fieldLabel(f) : 'None';
	});
	const groupItems = $derived.by((): MenuEntry[] => {
		const kinds: ViewFieldType[] =
			groupTarget?.type === 'kanban'
				? ['select', 'boolean']
				: [
						'select',
						'multiselect',
						'person',
						'boolean',
						'folder',
						'date',
						'created_at',
						'updated_at'
					];
		const fields = fieldMenuEntries(view.fields.filter((f: ViewField) => kinds.includes(f.type)));
		return groupTarget?.type === 'kanban'
			? fields
			: [{ value: '', label: "Don't group", icon: X }, { kind: 'divider' }, ...fields];
	});

	function setGroup(id: string) {
		if (groupTarget) groupTarget.config.group_by = id || null;
	}

	const colorTarget = $derived(
		activeFace?.type === 'feed' ||
			(activeFace?.type === 'dashboard' && dashboardNotes(activeFace) === 'feed')
			? activeFace
			: null
	);
	const colorById = $derived.by(() => {
		const id = (colorTarget?.config.color_by ?? null) as string | null;
		return id && view.fields.some((f) => f.id === id && f.type === 'select') ? id : null;
	});
	const colorLabel = $derived.by(() => {
		const f = colorById ? view.fields.find((ff) => ff.id === colorById) : null;
		return f ? fieldLabel(f) : 'None';
	});
	const colorItems = $derived.by((): MenuEntry[] => [
		{ value: '', label: 'None', icon: X },
		{ kind: 'divider' },
		...fieldMenuEntries(view.fields.filter((f: ViewField) => f.type === 'select'))
	]);

	function setColor(id: string) {
		if (colorTarget) colorTarget.config.color_by = id || null;
	}

	const NOTES_ITEMS = [
		{ value: 'feed', label: 'Feed', icon: GalleryVertical },
		{ value: 'masonry', label: 'Masonry', icon: LayoutDashboard },
		{ value: 'list', label: 'List', icon: List }
	];

	function pickOne(
		label: string,
		items: MenuEntry[],
		current: string,
		pick: (v: string) => void,
		value = items.filter(isMenuItem).find((i) => i.value === current)?.label ?? 'None'
	): FaceSetting {
		return { label, value, items, selected: [current], pick };
	}

	const settings = $derived.by((): FaceSetting[] => {
		const target = activeFace;
		if (!target) return [];
		const list: FaceSetting[] = [];
		if (groupTarget)
			list.push(
				pickOne(
					groupTarget.type === 'kanban' ? 'Columns' : 'Group by',
					groupItems,
					groupById ?? '',
					setGroup,
					groupLabel
				)
			);
		if (target.type === 'dashboard') {
			const sections = dashboardSections(target);
			const shown = sections.filter((s) => !s.hidden).map((s) => s.id);
			list.push(
				pickOne(
					'Notes show as',
					NOTES_ITEMS,
					dashboardNotes(target),
					(v) => (target.config.notes = v)
				),
				{
					label: 'Todos in notes',
					on: target.config.todos_in_notes !== false,
					set: (on) => (target.config.todos_in_notes = on ? undefined : false)
				},
				{
					label: 'Side column',
					value: `${shown.length} of ${sections.length}`,
					items: sections.map((s) => ({
						value: s.id,
						label: DASH_SECTION_LABEL[s.id],
						keepOpen: true
					})),
					selected: shown,
					multiple: true,
					pick: (id) =>
						(target.config.sections = sections.map((s) =>
							s.id === id ? { ...s, hidden: !s.hidden } : s
						))
				}
			);
		}
		if (target.type === 'feed')
			list.push({
				label: 'Empty todos as rows',
				on: !target.config.todo_cards,
				set: (on) => (target.config.todo_cards = on ? undefined : true)
			});
		if (colorTarget)
			list.push(pickOne('Color by', colorItems, colorById ?? '', setColor, colorLabel));
		return list;
	});

	const canManage = $derived(!view.temporary && !!view.unit);
	const hasOptions = $derived(
		!!activeFace && !view.locked && (settings.length > 0 || canManage || arrangesFields(activeFace))
	);

	// ── Filters popover: view filters and the active face's subfilters ─────────
	let filtersEl: HTMLButtonElement | null = $state(null);
	let filtersPopEl: HTMLDivElement | null = $state(null);
	let filtersOpen = $state(false);

	export function openFilters() {
		if (upcomingShown && activeFace) activeFace.config.todo_filter ??= { op: 'and', children: [] };
		filtersOpen = true;
	}

	function toggleFilters() {
		if (filtersOpen) filtersOpen = false;
		else openFilters();
	}

	// ── Sort: lives with the filters, it's the same question (what rows, in what order) ──
	const sortKeys = $derived(activeFace?.sort ?? []);
	let sortEl: HTMLButtonElement | null = $state(null);
	let sortOpen = $state(false);
	let sortAt = $state(0);
	const sortItems = $derived.by((): MenuEntry[] => {
		const used = new Set(sortKeys.map((k, i) => (i === sortAt ? '' : k.field_id)));
		const fields = fieldMenuEntries(
			view.fields.filter((f) => VIEW_FIELD_SORTABLE.has(f.type) && !used.has(f.id))
		);
		if (sortAt > 0) return fields;
		return [
			{ value: '', label: 'Default', icon: ArrowDownUp },
			...(activeFace?.type === 'dashboard'
				? []
				: [{ value: MANUAL_SORT, label: 'Manual', icon: GripVertical }]),
			...fields
		];
	});
	const sortable = $derived(view.fields.filter((f) => VIEW_FIELD_SORTABLE.has(f.type)).length);

	// under the manual sort, rows go where they were dragged; any other sort snaps them back
	const manualOrder = $derived(sortKeys[0]?.field_id === MANUAL_SORT);

	function openSort(e: MouseEvent, at: number) {
		sortEl = e.currentTarget as HTMLButtonElement;
		sortAt = at;
		sortOpen = true;
	}

	function sortName(fid: string): string {
		if (fid === MANUAL_SORT) return 'Manual';
		const f = view.fields.find((x) => x.id === fid);
		return f ? fieldLabel(f) : fid;
	}

	function sortIcon(fid: string) {
		if (fid === MANUAL_SORT) return GripVertical;
		const f = view.fields.find((x) => x.id === fid);
		return f ? getFieldIcon(f.type) : ArrowDownUp;
	}

	function setSortField(v: string) {
		sortOpen = false;
		if (!activeFace) return;
		if (!v) activeFace.sort = [];
		else if (v === MANUAL_SORT) activeFace.sort = [{ field_id: v, direction: 'asc' }];
		else {
			const next = [...sortKeys].filter((k) => k.field_id !== MANUAL_SORT);
			const dir = next[sortAt]?.direction ?? 'desc';
			next[Math.min(sortAt, next.length)] = { field_id: v, direction: dir };
			activeFace.sort = next;
		}
	}

	function flipSort(i: number) {
		if (!activeFace) return;
		activeFace.sort = sortKeys.map((k, j) =>
			j === i ? { ...k, direction: k.direction === 'asc' ? 'desc' : 'asc' } : k
		);
	}

	function removeSort(i: number) {
		if (activeFace) activeFace.sort = sortKeys.filter((_, j) => j !== i);
	}

	let filtersPos: { top: number; left: number } = $state({ top: 0, left: 0 });

	function positionFilters() {
		if (!filtersEl || !filtersPopEl) return;
		const a = filtersEl.getBoundingClientRect();
		const m = filtersPopEl.getBoundingClientRect();
		let left = a.left;
		if (left + m.width > window.innerWidth - 8) left = Math.max(8, a.right - m.width);
		filtersPos = { top: a.bottom + 4, left };
	}

	function onFiltersPointerDown(e: PointerEvent) {
		if (!filtersOpen) return;
		const t = e.target as HTMLElement;
		if (filtersPopEl?.contains(t) || filtersEl?.contains(t)) return;
		if (t.closest?.('.menu, .pop')) return;
		filtersOpen = false;
	}

	$effect(() => {
		if (!filtersOpen) return;
		queueMicrotask(positionFilters);
		window.addEventListener('resize', positionFilters);
		document.addEventListener('pointerdown', onFiltersPointerDown);
		return () => {
			window.removeEventListener('resize', positionFilters);
			document.removeEventListener('pointerdown', onFiltersPointerDown);
		};
	});

	// ── Inline view-title editing, type-in-place. A unit view is named by its unit ────
	let slugDraft = $state(untrack(() => view.slug));
	let titleEl: HTMLInputElement | null = $state(null);

	let noteBar: NoteBar | undefined = $state();
	export const startNote = (field?: ViewField, value?: unknown) => noteBar?.start(field, value);

	export async function focusTitle() {
		if (view.subfolder) {
			view.state.folder = undefined;
			await tick();
		}
		titleEl?.focus();
		titleEl?.select();
	}

	const crumbs = $derived.by(() => {
		const sub = view.subfolder;
		const unit = view.unit;
		if (!sub || !unit) return [];
		const base = folderIdPath(unit);
		const parts = folderIdPath(sub)
			.slice(base ? base.length + 1 : 0)
			.split('/');
		return parts.map((slug, i) => ({
			slug,
			id: folderId(folderIdSource(unit), [base, ...parts.slice(0, i + 1)].filter(Boolean).join('/'))
		}));
	});

	const crumbMenu = (id: string, name: string) => () =>
		onOpenNewTab
			? [
					{
						label: 'Open in new tab',
						icon: SquareArrowOutUpRight,
						action: () => onOpenNewTab(id, name)
					}
				]
			: [];

	// ── A nested project leads with the project and folders above it ──
	let above: { id: string; slug: string }[] = $state([]);

	async function loadAbove() {
		const unit = view.unit;
		const temporary = view.temporary;
		const parent =
			unit && !temporary ? enclosingProject(unit, await listSavedViewJSON()) : undefined;
		if (!unit || !parent?.unit || isSourceRoot(parent.unit)) return void (above = []);
		const base = folderIdPath(parent.unit);
		const mids = foldersHidden()
			? []
			: folderIdPath(unit)
					.slice(base ? base.length + 1 : 0)
					.split('/')
					.slice(0, -1);
		const at = (i: number) => [base, ...mids.slice(0, i + 1)].filter(Boolean).join('/');
		above = [
			{ id: parent.unit, slug: parent.slug },
			...mids.map((slug, i) => ({ slug, id: folderId(folderIdSource(unit), at(i)) }))
		];
	}

	$effect(() => void loadAbove());
	$effect(() => onSourceReconciled(() => void loadAbove()));

	// ── Crumbs take dropped notes and folders ──
	let overCrumb: string | null = $state(null);

	function onCrumbDragOver(e: DragEvent, id: string) {
		if (!isMove(e) || !canMoveInto(id, movingNow())) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		overCrumb = id;
	}

	function onCrumbDrop(e: DragEvent, id: string) {
		overCrumb = null;
		const p = isMove(e) ? readMove(e) : null;
		if (!p || !canMoveInto(id, p)) return;
		e.preventDefault();
		const onChanged = () => place?.onMoved?.();
		void moveInto(id, p, undefined, { owner: view.id, onChanged }).then(
			(moved) => moved && onChanged()
		);
	}

	const titleFixed = $derived(
		!!view.unit?.startsWith('folder:') &&
			!cloudStatus.canChangeFolder(folderIdSource(view.unit), folderIdPath(view.unit))
	);
	const slugEmpty = $derived(!sanitizeName(slugDraft));
	const slugTrouble = $derived(
		slugDraft.trim() === view.slug ? null : titleProblem(sanitizeName(slugDraft))
	);
	const titleKind = $derived<NameKind>(
		view.unit?.startsWith('folder:') ? 'project' : view.unit?.startsWith('tag:') ? 'tag' : 'ident'
	);

	$effect(() => {
		if (view.temporary && !view.unit) {
			const next = sanitizeName(slugDraft);
			if (next) view.slug = next;
		}
	});

	$effect(() => {
		const slug = view.slug;
		if (document.activeElement !== untrack(() => titleEl)) slugDraft = slug;
	});

	function commitSlug() {
		const next = sanitizeName(slugDraft);
		if (next && !slugTrouble) {
			if (view.unit) void renameUnit(view.unit, next);
			else view.renameSlug(next);
		}
		slugDraft = view.slug;
	}

	// a unit view is named by its unit, so renaming the title renames the folder or tag
	async function renameUnit(unit: string, name: string) {
		if (name === view.slug) return;
		try {
			if (unit.startsWith('folder:')) {
				const sourceId = folderIdSource(unit);
				const path = folderIdPath(unit);
				if (!path) return;
				const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
				const newId = await Folder.move(sourceId, path, `${parent}${name}`);
				view.retarget(unit, newId, true);
				view.slug = (await Folder.fromID(newId)).slug;
			} else if (unit.startsWith('tag:')) {
				const tag = await Tag.fromID(unit);
				const newId = await Tag.rename(tag, name);
				view.retarget(unit, newId);
				view.slug = tagSlug(name);
			}
		} catch (e) {
			const report = unit.startsWith('tag:') ? reportError : Folder.reportOpError;
			const kind = unit.startsWith('tag:') ? 'tag' : 'folder';
			report(e, `${mark(kind, view.slug)} couldn't be renamed.`, () => renameUnit(unit, name));
		}
		slugDraft = view.slug;
	}

	function slugKey(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			(e.currentTarget as HTMLInputElement).blur();
		} else if (e.key === 'Escape') {
			slugDraft = view.slug;
			(e.currentTarget as HTMLInputElement).blur();
		}
	}

	// ── Emoji ─────────────────────────────────────────────────────────────────
	let emojiOpen = $state(false);
	let emojiAnchor: HTMLElement | null = $state(null);

	function setEmoji(emoji: string) {
		view.emoji = emoji;
	}

	const syncSource = $derived(view.unit?.startsWith('folder:') ? folderIdSource(view.unit) : null);
</script>

{#snippet placeTrail(p: HeaderPlace)}
	{@const PlaceIcon = p.icon}
	<span class="place-icon"><PlaceIcon size={16} strokeWidth={1.75} /></span>
	{#if p.trail.length > 1}
		<span class="crumbs above">
			{#each p.trail.slice(0, -1) as c (c.id)}
				<button
					class="crumb"
					class:over={overCrumb === c.id}
					type="button"
					onclick={() => onOpenUnit?.(c.id, c.slug)}
					use:ctxMenu={crumbMenu(c.id, c.slug)}
					ondragover={(e) => onCrumbDragOver(e, c.id)}
					ondragleave={() => overCrumb === c.id && (overCrumb = null)}
					ondrop={(e) => onCrumbDrop(e, c.id)}
				>
					{c.slug}
				</button>
				<ChevronRight size={15} strokeWidth={2} class="crumb-sep" />
			{/each}
		</span>
	{/if}
	{#each p.trail.slice(-1) as c (c.id)}
		{#if c.repo}<GitBranch size={14} strokeWidth={1.75} class="crumb-sep" />{/if}
		<span class="crumb current">{c.slug}</span>
	{/each}
{/snippet}

{#snippet titleBlock()}
	{#if place}
		{@render placeTrail(place)}
	{:else if view.builtin}
		{@const UnitIcon = getUnitIcon(view.unit ?? '')}
		<span class="title-chip"><UnitIcon size={15} strokeWidth={2} />{view.slug}</span>
	{:else}
		{#if above.length > 0}
			<span class="crumbs above">
				{#each above as a (a.id)}
					<button
						class="crumb"
						class:over={overCrumb === a.id}
						type="button"
						onclick={() => onOpenUnit?.(a.id, a.slug)}
						use:ctxMenu={crumbMenu(a.id, a.slug)}
						ondragover={(e) => onCrumbDragOver(e, a.id)}
						ondragleave={() => overCrumb === a.id && (overCrumb = null)}
						ondrop={(e) => onCrumbDrop(e, a.id)}
					>
						{a.slug}
					</button>
					<ChevronRight size={15} strokeWidth={2} class="crumb-sep" />
				{/each}
			</span>
		{/if}
		{#if !view.temporary}
			<button
				class="view-emoji"
				bind:this={emojiAnchor}
				title={view.locked ? undefined : 'Set an emoji'}
				disabled={view.locked}
				onclick={() => (emojiOpen = !emojiOpen)}
			>
				{#if view.emoji}{view.emoji}{:else}<Globe size={16} strokeWidth={1.75} />{/if}
			</button>
		{/if}
		{@render titleField()}
	{/if}
{/snippet}

{#snippet titleField()}
	{#if crumbs.length > 0}
		<span class="title-field">
			<span class="title-ghost">{view.slug}</span>
			<button
				class="title-input title-root"
				class:over={overCrumb === view.unit}
				type="button"
				onclick={() => (view.state.folder = undefined)}
				ondragover={(e) => view.unit && onCrumbDragOver(e, view.unit)}
				ondragleave={() => overCrumb === view.unit && (overCrumb = null)}
				ondrop={(e) => view.unit && onCrumbDrop(e, view.unit)}
				use:ctxMenu={crumbMenu(view.unit ?? '', view.slug)}
			>
				{view.slug}
			</button>
		</span>
		<span class="crumbs">
			{#each crumbs as c, i (c.id)}
				<ChevronRight size={15} strokeWidth={2} class="crumb-sep" />
				{#if i === crumbs.length - 1}
					<span class="crumb current" use:ctxMenu={crumbMenu(c.id, c.slug)}>{c.slug}</span>
				{:else}
					<button
						class="crumb"
						class:over={overCrumb === c.id}
						type="button"
						onclick={() => (view.state.folder = c.id)}
						ondragover={(e) => onCrumbDragOver(e, c.id)}
						ondragleave={() => overCrumb === c.id && (overCrumb = null)}
						ondrop={(e) => onCrumbDrop(e, c.id)}
						use:ctxMenu={crumbMenu(c.id, c.slug)}
					>
						{c.slug}
					</button>
				{/if}
			{/each}
		</span>
	{:else}
		<span class="title-field">
			<span class="title-ghost">{slugDraft || ' '}</span>
			<input
				class="title-input"
				class:invalid={slugEmpty || slugTrouble}
				title={slugTrouble ?? undefined}
				bind:this={titleEl}
				bind:value={slugDraft}
				readonly={titleFixed}
				use:nameGuard={titleKind}
				onblur={commitSlug}
				onkeydown={slugKey}
				spellcheck="false"
			/>
		</span>
	{/if}
{/snippet}

{#snippet saveButton()}
	<span class="save-actions">
		<button
			class="save-view focus-line"
			type="button"
			onclick={() =>
				view.save().catch((e) => reportError(e, "This view's changes couldn't be saved."))}
		>
			<span>Save as view</span>
		</button>
		{#if view.isDirty}
			<span class="save-sep" aria-hidden="true">|</span>
			<button
				class="save-view focus-line"
				type="button"
				onclick={() => {
					view.revert();
					slugDraft = view.slug;
				}}
			>
				<span>Revert</span>
			</button>
		{/if}
	</span>
{/snippet}

{#snippet moreButton()}
	{#if syncSource && !view.temporary}
		<span class="more-sync">
			<ShareMark sourceId={syncSource} relPath={`${folderIdPath(view.unit!)}/`} onOpen={onShare} />
		</span>
	{/if}
	<button
		class="more-btn"
		type="button"
		aria-label="More"
		onclick={(e) => onMore?.(e.currentTarget as HTMLElement)}
	>
		<EllipsisVertical size={16} />
	</button>
{/snippet}

{#snippet arrows()}
	{#if nav}
		<button
			class="nav-arrow"
			type="button"
			aria-label="Back"
			title={navBack ? `Back to ${navBack.label}` : undefined}
			disabled={!navBack}
			onclick={() => navBack?.go()}
		>
			<ArrowLeft size={14} strokeWidth={1.75} />
		</button>
		<button
			class="nav-arrow"
			type="button"
			aria-label="Forward"
			title={navForward ? `Forward to ${navForward.label}` : undefined}
			disabled={!navForward}
			onclick={() => navForward?.go()}
		>
			<ArrowRight size={14} strokeWidth={1.75} />
		</button>
	{/if}
{/snippet}

{#snippet filtersPanel()}
	{#if filtersOpen}
		<div
			class="pop filters-pop"
			use:returnFocus
			bind:this={filtersPopEl}
			style:top="{filtersPos.top}px"
			style:left="{filtersPos.left}px"
			role="menu"
			tabindex="-1"
		>
			<FilterEditor {view} filter={view.filter} label="Project Filters" showUnit />
			{#if activeFace}
				<div class="divider"></div>
				<FilterEditor
					{view}
					filter={activeFace.additive_filter}
					label={activeFace.type === 'dashboard'
						? `${NOTES_ITEMS.find((n) => n.value === dashboardNotes(activeFace))?.label} filters`
						: `${activeFace.label} subfilters`}
					icon={getFaceIcon(activeFace)}
				/>
				{#if upcomingShown && activeFace.config.todo_filter}
					<div class="divider"></div>
					<FilterEditor
						{view}
						filter={activeFace.config.todo_filter}
						label="Upcoming filters"
						icon={CircleCheckBig}
					/>
				{/if}
			{/if}
			{#if activeFace}
				<div class="divider"></div>
				<div class="sort-head">
					<span class="sort-label"><ArrowDownUp size={12} strokeWidth={1.75} />Sort</span>
					{#if sortKeys.length > 0 && !manualOrder && sortKeys.length < sortable}
						<button
							class="sort-add"
							type="button"
							aria-label="Then sort by"
							title="Then by"
							onclick={(e) => openSort(e, sortKeys.length)}
						>
							<Plus size={14} strokeWidth={2} />
						</button>
					{/if}
				</div>
				<div class="sort-list">
					{#if sortKeys.length === 0}
						<div class="sort-chip">
							<button class="seg seg-field" type="button" onclick={(e) => openSort(e, 0)}>
								<ArrowDownUp size={12} strokeWidth={2} />
								<span class="seg-label">Default</span>
								<ChevronDown size={11} strokeWidth={2} />
							</button>
						</div>
					{:else}
						{#each sortKeys as k, i (k.field_id)}
							{@const Icon = sortIcon(k.field_id)}
							<div class="sort-chip">
								<button class="seg seg-field" type="button" onclick={(e) => openSort(e, i)}>
									<Icon size={12} strokeWidth={2} />
									<span class="seg-label">{sortName(k.field_id)}</span>
									<ChevronDown size={11} strokeWidth={2} />
								</button>
								{#if k.field_id !== MANUAL_SORT}
									<button
										class="seg seg-dir"
										type="button"
										title={k.direction === 'asc' ? 'Ascending' : 'Descending'}
										onclick={() => flipSort(i)}
									>
										{#if k.direction === 'asc'}
											<ArrowUpAZ size={13} strokeWidth={1.75} />
										{:else}
											<ArrowDownAZ size={13} strokeWidth={1.75} />
										{/if}
									</button>
									<button
										class="seg seg-remove"
										type="button"
										aria-label="Remove sort"
										onclick={() => removeSort(i)}
									>
										<X size={12} strokeWidth={2} />
									</button>
								{/if}
							</div>
						{/each}
					{/if}
				</div>
			{/if}
		</div>
		<Menu
			bind:open={sortOpen}
			anchor={sortEl}
			items={sortItems}
			selectedValues={[sortKeys[sortAt]?.field_id ?? '']}
			onSelect={setSortField}
			minWidth={170}
			placement={sortAt > 0 && sortAt === sortKeys.length ? 'right' : 'bottom'}
		/>
	{/if}
{/snippet}

{#snippet searchChip()}
	<label class="search-chip" bind:this={searchChipEl}>
		<Search size={14} strokeWidth={1.75} />
		<input
			type="text"
			class="search-input"
			placeholder={picking ? 'Find a document' : 'Search'}
			value={view.state.search ?? ''}
			oninput={(e) => {
				view.state.search = (e.currentTarget as HTMLInputElement).value;
				if (picking) picking.open = true;
			}}
			onfocus={() => picking && (picking.open = true)}
			onkeydown={onSearchKey}
		/>
		{#if view.state.search}
			<button
				class="search-clear"
				type="button"
				title="Clear"
				onclick={() => (view.state.search = '')}
			>
				<X size={12} strokeWidth={2} />
			</button>
		{/if}
		{#if picking}
			<button
				class="search-toggle"
				type="button"
				aria-label="Browse documents"
				onclick={(e) => {
					e.preventDefault();
					picking.open = !picking.open;
				}}
			>
				<ChevronDown size={13} strokeWidth={2} />
			</button>
		{/if}
	</label>
{/snippet}

{#snippet funnel()}
	<button
		class="funnel"
		type="button"
		bind:this={filtersEl}
		aria-label="Filter and sort"
		title={filterCount > 0 ? `Filter and sort (${filterCount} on)` : 'Filter and sort'}
		onmousedown={(e) => e.preventDefault()}
		onclick={toggleFilters}
	>
		<Funnel size={15} strokeWidth={1.75} />
	</button>
{/snippet}

<EmojiPicker bind:open={emojiOpen} anchor={emojiAnchor} onPick={setEmoji} />

<div class="one" class:covered class:docked>
	<div class="side" data-still>
		{@render arrows()}
	</div>
	<div class="one-row" bind:clientWidth={rowW}>
		<div
			class="title-inline"
			role="presentation"
			onmousedown={onTitlePress}
			oncontextmenu={onTitleMenu}
		>
			{@render titleBlock()}
		</div>
		<div class="one-faces">
			{#if place}
				{#if place.action}
					{@const a = place.action}
					<button class="place-action focus-line" type="button" title={a.label} onclick={a.run}>
						<a.icon size={15} strokeWidth={1.75} />
						<span>{a.label}</span>
					</button>
				{/if}
				{#if place.toggle}
					{@const t = place.toggle}
					<button
						class="place-tab"
						class:on={t.on}
						type="button"
						title={t.label}
						aria-label="Include subfolders"
						aria-pressed={t.on}
						onclick={t.run}
					>
						<t.icon size={16} strokeWidth={1.75} />
					</button>
				{/if}
			{:else}
				<FaceSwitcher
					{view}
					face={activeFace}
					room={rowW}
					title={view.slug}
					onOptions={() => (arrangeOpen = hasOptions)}
				/>
			{/if}
		</div>
	</div>
	<div class="side end">
		{#if (!view.temporary || view.unit) && !view.builtin}{@render moreButton()}{/if}
	</div>
</div>
<div
	class="one-note"
	bind:this={noteRow}
	class:hangs={activeFace?.type === 'feed'}
	class:sided={activeFace?.type === 'dashboard'}
	class:covered
	class:board={activeFace?.type === 'kanban'}
>
	<div class="one-box" class:finds={canNote}>
		{#if canNote}
			<NoteBar
				bind:this={noteBar}
				draftKey="note-draft-{view.id}"
				into={noteTo}
				float
				covered={covered || lifted}
				searchLabel="Search {view.slug}"
				bind:searching
				bind:query={
					() => (view.state.search as string | undefined) ?? '', (v) => (view.state.search = v)
				}
				{onFiled}
			/>
		{:else}
			<div class="one-search" class:covered={covered || lifted}>
				{@render searchChip()}
			</div>
		{/if}
	</div>
	<div class="layout-pill" class:solid={covered || lifted}>
		{#if place}
			{#each place.tools as t (t.label)}
				<button
					class="funnel"
					type="button"
					title={t.label}
					aria-label={t.label}
					onclick={(e) => t.run(e.currentTarget)}
				>
					<t.icon size={16} strokeWidth={1.75} />
				</button>
			{/each}
		{:else}
			{#if hasOptions}
				<button
					class="funnel"
					type="button"
					title="Layout options"
					aria-label="Layout options"
					onclick={() => (arrangeOpen = true)}
				>
					<SlidersHorizontal size={16} strokeWidth={1.75} />
				</button>
			{/if}
			{@render funnel()}
		{/if}
	</div>
</div>
{@render filtersPanel()}

{#if activeFace}
	<ArrangeFields
		bind:open={arrangeOpen}
		{view}
		face={activeFace}
		title="{activeFace.label} options"
		{settings}
		{canManage}
		onAddField={addField}
		onRename={renameField}
		onDelete={(id) => view.removeField(id)}
	/>
{/if}

{#if view.temporary && !view.unit}
	<div class="save-row">
		{@render saveButton()}
	</div>
{/if}

{#if picking}
	<DocPickerPanel picker={picking} query={view.state.search ?? ''} />
{/if}

<style>
	.one {
		position: sticky;
		top: 0;
		z-index: 10;
		display: grid;
		grid-template-columns: minmax(min-content, 1fr) minmax(0, var(--page-width)) minmax(
				min-content,
				1fr
			);
		align-items: center;
		box-sizing: border-box;
		height: 55px;
		background: var(--color-surface);
		border-bottom: 1px solid var(--color-bg);
	}

	.one.covered:not(.docked) {
		top: calc(-1 * var(--cover-gap));
		background: transparent;
		border-color: transparent;
	}

	.side {
		display: flex;
		align-items: center;
		gap: 10px;
		padding-left: calc(24px + var(--rail-gap, 0px));
	}

	.side.end {
		justify-content: flex-end;
		padding: 0 14px 0 8px;
	}

	.covered > .side {
		padding-left: calc(24px + var(--rail-gap, 0px) - var(--cover-gap));
	}

	.covered > .side.end {
		padding: 0 calc(14px - var(--cover-gap)) 0 8px;
	}

	.one > .side:not(.end) {
		padding-right: 14px;
	}

	.one-row {
		--solid-text: var(--color-text-primary);
		--solid-muted: var(--color-ui-muted);
		--solid-fill: linear-gradient(var(--chip-bg-hover), var(--chip-bg-hover)) var(--color-surface);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		box-sizing: border-box;
		min-width: 0;
		padding-left: 5px;
	}

	.one-row .title-inline {
		flex: 0 1 auto;
		min-width: 0;
		max-width: none;
		margin: 0;
	}

	.one-row .title-field {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
	}

	.one-row .crumbs.above {
		flex: 0 9999 auto;
	}

	.one.covered:not(.docked) .nav-arrow,
	.one.covered:not(.docked) .crumb,
	.one.covered:not(.docked) .title-input,
	.one.covered:not(.docked) .more-btn,
	.one.covered:not(.docked) .title-inline :global(svg),
	.one.covered:not(.docked) .side :global(svg) {
		color: var(--bar-ink, var(--color-text-primary));
	}

	.one-note {
		--box: 44px;
		--find: 52px;
		--bar: 100%;
		--note-pad: 8px;
		position: sticky;
		top: 69px;
		z-index: 9;
		pointer-events: none;
		display: flex;
		justify-content: space-between;
		gap: 8px;
		width: min(var(--page-width), 100% - 48px);
		height: 44px;
		margin: 14px auto 16px;
	}

	.one-box {
		flex: 0 1 var(--main, var(--feed-width));
		min-width: 0;
	}

	.one-box.finds {
		flex-basis: calc(var(--main, var(--feed-width)) + var(--find));
	}

	.one-note.sided {
		--main: min(var(--feed-width), var(--page-width) - var(--side-width) - var(--side-gap));
	}

	.one-note.hangs,
	:global(.view-body:has(.dash.feed.alone)) .one-note.sided {
		--main: var(--row-width);
		--edge: calc((100% - min(var(--row-width), 100% - 48px)) / 2);
		justify-content: flex-start;
		width: auto;
		margin-inline: var(--edge) 24px;
	}

	:global(:where([data-narrow~='860'])) .one-note.sided {
		--main: var(--row-width);
		--edge: calc((100% - min(var(--row-width), 100% - 48px)) / 2);
		justify-content: flex-start;
		width: auto;
		margin-inline: var(--edge) 24px;
	}

	.one-note > * {
		pointer-events: auto;
	}

	.one-note.board {
		margin-bottom: 0;
	}

	.one-note.covered {
		top: calc(178px - var(--cover-gap));
		margin-top: 123px;
	}

	.layout-pill {
		--box-bg: var(--chip-bg);
		display: flex;
		flex-shrink: 0;
		align-items: center;
		box-sizing: border-box;
		height: 44px;
		padding: 0 7px;
		border-radius: 999px;
		background: linear-gradient(var(--box-bg), var(--box-bg)) transparent;
		transition:
			background-color 160ms ease,
			box-shadow 160ms ease;
	}

	:global(:root[data-theme-type='light']) .layout-pill {
		--box-bg: var(--chip-bg-hover);
	}

	.layout-pill.solid {
		background-color: var(--color-surface);
		box-shadow: var(--menu-shadow);
	}

	.layout-pill .funnel {
		width: 32px;
		height: 32px;
		margin: 0;
		border-radius: 999px;
	}

	.layout-pill .funnel:hover {
		background: var(--chip-bg-hover);
	}

	.one-note :global(.search-input) {
		scroll-margin-top: 80px;
	}

	.one-search {
		display: flex;
		align-items: center;
		gap: 8px;
		height: 100%;
	}

	.one-search .search-chip {
		flex: 1;
		height: 44px;
		padding: 0 18px;
		font-size: 15px;
		--tint: var(--chip-bg);
		background: linear-gradient(var(--tint), var(--tint)) transparent;
		transition:
			--tint 120ms ease,
			background-color 160ms ease,
			color 120ms ease,
			box-shadow 160ms ease;
	}

	.one-search .search-chip:hover,
	.one-search .search-chip:focus-within,
	.one-search .search-chip:has(.search-input:not(:placeholder-shown)) {
		--tint: var(--chip-bg-hover);
		background: linear-gradient(var(--tint), var(--tint)) transparent;
	}

	.one-search.covered .search-chip,
	.one-search.covered .search-chip:hover,
	.one-search.covered .search-chip:focus-within,
	.one-search.covered .search-chip:has(.search-input:not(:placeholder-shown)) {
		background-color: var(--color-surface);
		box-shadow: var(--menu-shadow);
	}

	.funnel {
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 28px;
		height: 28px;
		margin-left: -8px;
		padding: 0;
		border: none;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.funnel:hover {
		color: var(--color-text-primary);
	}

	.one-faces {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 10px;
		min-width: 0;
	}
	.place-icon {
		display: inline-flex;
		flex-shrink: 0;
		margin-right: 3px;
		color: var(--color-ui-muted);
	}

	.place-action {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		flex-shrink: 0;
		height: 28px;
		padding: 0 8px;
		border: none;
		background: transparent;
		color: var(--color-ui-muted);
		font-family: var(--font-ui);
		font-size: 13px;
		white-space: nowrap;
		cursor: pointer;
	}

	.place-action:hover {
		color: var(--color-text-primary);
	}

	:global(:where([data-narrow~='560'])) .place-action span {
		display: none;
	}

	.place-tab {
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 40px;
		height: 28px;
		padding: 0;
		border: none;
		border-radius: 999px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.place-tab:hover,
	.place-tab.on {
		color: var(--color-text-primary);
	}

	.place-tab.on {
		background: var(--chip-bg-hover);
	}

	.one-faces:has(> :is(.place-tab, .place-action)) {
		flex-shrink: 0;
	}

	.one-faces:has(> :global(.face-switch)) {
		flex-shrink: 0;
	}

	.one.covered:not(.docked) .title-inline {
		--bar-ink: var(--solid-text);
		box-sizing: border-box;
		height: 28px;
		margin-left: -5px;
		padding: 0 13px 0 10px;
		border-radius: 999px;
		background: var(--solid-fill);
	}

	.one.covered:not(.docked) .one-faces > :global(:not(.pop, .menu)) {
		--color-text-primary: var(--bar-ink);
		--color-text-secondary: var(--bar-ink);
		--color-ui-muted: var(--bar-ink);
		--color-accent: var(--bar-ink);
		--color-border: rgb(var(--bar-ink-rgb) / 0.35);
		--chip-bg: rgb(var(--bar-ink-rgb) / 0.12);
		--chip-bg-hover: rgb(var(--bar-ink-rgb) / 0.2);
		--accent-a14: rgb(var(--bar-ink-rgb) / 0.2);
	}
	.one.covered:not(.docked) .one-faces :global(:is(.face-pill.on:not(.plus), .face-switch)) {
		--color-text-primary: var(--solid-text);
		--color-ui-muted: var(--solid-muted);
		background: var(--solid-fill);
		color: var(--solid-text);
	}

	.nav-arrow {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		flex-shrink: 0;
		margin-left: -10px;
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

	.nav-arrow + .nav-arrow {
		margin-left: -6px;
	}

	.nav-arrow:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.nav-arrow:disabled {
		opacity: 0.35;
		pointer-events: none;
	}

	.title-inline {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
		margin-right: 5px;
		max-width: 40%;
	}

	.title-inline .view-emoji {
		width: 24px;
		height: 24px;
		margin-left: -5px;
		font-size: 16px;
		border-radius: 5px;
	}

	.title-inline .title-ghost,
	.title-inline .title-input {
		font-size: 16px;
	}

	.title-inline .title-field {
		transform: none;
	}

	.view-emoji {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.6em;
		height: 1.6em;
		padding: 0;
		border: none;
		border-radius: 6px;
		background: transparent;
		font-size: 16px;
		line-height: 1;
		color: var(--color-text-primary);
		cursor: pointer;
		flex-shrink: 0;
		align-self: center;
	}

	.view-emoji:disabled {
		cursor: default;
	}

	.view-emoji:enabled:hover {
		background: var(--chip-bg);
	}

	.view-emoji :global(svg) {
		color: var(--color-ui-dulled);
	}

	.view-emoji:enabled:hover :global(svg) {
		color: var(--color-ui-muted);
	}

	.title-chip {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		gap: 5px;
		height: 28px;
		padding: 0 13px 0 10px;
		border-radius: 999px;
		background: var(--color-accent);
		color: #fff;
		font-family: var(--font-ui);
		font-size: 15px;
		font-weight: 600;
		line-height: 1;
		letter-spacing: -0.01em;
		white-space: nowrap;
	}

	.title-chip :global(svg) {
		opacity: 0.85;
	}

	.title-field {
		position: relative;
		display: inline-block;
		max-width: 100%;
		transform: translateY(-1px);
	}

	.title-ghost,
	.title-input {
		font-family: var(--font-ui);
		font-size: 16px;
		font-weight: 600;
		line-height: 1.2;
		letter-spacing: -0.01em;
		padding: 0;
	}

	.title-ghost {
		white-space: pre;
		visibility: hidden;
	}

	.title-input {
		position: absolute;
		inset: 0;
		width: 100%;
		border: none;
		outline: none;
		background: transparent;
		color: var(--color-text-primary);
	}

	.title-input.invalid {
		text-decoration: underline;
		text-decoration-color: var(--error-fg);
		text-underline-offset: 3px;
	}

	.title-root {
		text-align: left;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.title-root:hover {
		color: var(--color-text-primary);
	}

	.crumbs {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		transform: translateY(-1px);
	}

	.title-inline .crumbs {
		transform: none;
	}

	.crumb {
		padding: 0 3px;
		border: none;
		border-radius: 5px;
		background: transparent;
		font-family: var(--font-ui);
		font-size: 16px;
		font-weight: 600;
		line-height: 1.2;
		letter-spacing: -0.01em;
		color: var(--color-ui-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		cursor: pointer;
	}

	button.crumb:hover {
		background: var(--chip-bg);
		color: var(--color-text-primary);
	}

	.title-root.over,
	button.crumb.over {
		background: var(--chip-bg-hover);
		box-shadow: inset 0 0 0 1.5px var(--color-accent);
	}

	.crumb.current {
		color: var(--color-text-primary);
		cursor: default;
	}

	.crumbs :global(.crumb-sep) {
		flex-shrink: 0;
		color: var(--color-ui-dulled);
	}

	.sort-head {
		display: flex;
		align-items: center;
		height: 26px;
		padding: 2px 4px 0 8px;
	}

	.sort-add {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		margin-left: auto;
		width: 22px;
		height: 22px;
		border: 0;
		border-radius: 5px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.sort-add:hover {
		background: var(--menu-item-hover);
		color: var(--color-text-primary);
	}

	.sort-list {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 5px;
		padding: 2px 2px 4px;
	}

	.sort-chip {
		display: flex;
		align-items: stretch;
		height: 28px;
		border-radius: 6px;
		background: var(--chip-bg);
		font-size: 12px;
		line-height: 1.45;
		color: var(--color-ui-muted);
		overflow: hidden;
		transition: background-color 100ms ease;
	}

	.sort-chip:hover {
		background: var(--chip-bg-hover);
	}

	.seg {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 0 9px;
		border: 0;
		background: transparent;
		font: inherit;
		color: inherit;
		cursor: pointer;
		white-space: nowrap;
		transition:
			background-color 100ms ease,
			color 100ms ease;
	}

	.seg:hover {
		background: var(--chip-seg-hover);
		color: var(--color-text-secondary);
	}

	.seg:active {
		background: var(--chip-seg-active);
	}

	.seg-field {
		flex: 1 1 auto;
		min-width: 0;
		font-weight: 500;
		color: var(--color-text-secondary);
	}

	.seg-field .seg-label {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		text-align: left;
	}

	.seg-field :global(svg) {
		color: var(--color-ui-muted);
		flex-shrink: 0;
	}

	.seg-dir {
		padding-left: 8px;
		padding-right: 8px;
	}

	.seg-remove {
		padding: 0 7px;
	}

	.seg-remove:hover {
		color: var(--color-text-primary);
	}

	.sort-label {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--color-ui-muted);
	}

	.pop.filters-pop {
		position: fixed;
		z-index: 1000;
		width: 240px;
		background: var(--color-bg);
		border: 1px solid var(--color-border);
		border-radius: 8px;
		box-shadow: var(--menu-shadow);
		padding: 4px;
		font-family: var(--font-ui);
		font-size: 13px;
		color: var(--color-text-primary);
	}

	.filters-pop .divider {
		height: 1px;
		margin: 10px 6px 4px;
		background: var(--color-border);
	}

	.more-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		margin-left: auto;
		width: 32px;
		height: 32px;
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

	.more-sync {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
		margin-left: auto;
	}

	.more-sync + .more-btn {
		margin-left: 2px;
	}

	.more-btn:hover {
		color: var(--color-text-primary);
		background: var(--chip-bg);
	}

	.save-row {
		display: flex;
		justify-content: center;
		margin-bottom: 14px;
		padding-right: 24px;
	}

	.save-actions {
		display: inline-flex;
		align-items: center;
		gap: 8px;
	}

	.save-sep {
		color: var(--color-border);
		font-size: 12px;
		user-select: none;
	}

	.save-view {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		background: none;
		border: none;
		padding: 0;
		color: var(--color-ui-muted);
		font-family: var(--font-ui);
		font-size: 12px;
		font-weight: 500;
		cursor: pointer;
	}

	.save-view:hover {
		color: var(--color-text-primary);
		text-decoration: underline;
	}

	.search-chip {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		height: 32px;
		padding: 0 13px;
		flex: 0 999 800px;
		min-width: 80px;
		margin: 0 auto;
		background: var(--chip-bg);
		border-radius: 999px;
		color: var(--color-ui-muted);
		font-family: var(--font-ui);
		font-size: 13px;
		line-height: 1.45;
		transition:
			background-color 120ms ease,
			color 120ms ease;
		cursor: text;
	}

	.search-chip:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-secondary);
	}

	.search-chip:focus-within,
	.search-chip:has(.search-input:not(:placeholder-shown)) {
		background: var(--chip-bg-hover);
		color: var(--color-text-secondary);
	}

	.search-input {
		flex: 1;
		min-width: 0;
		background: transparent;
		border: 0;
		outline: none;
		font: inherit;
		color: var(--color-text-primary);
		padding: 0;
	}

	.search-input::placeholder {
		color: var(--color-ui-muted);
	}

	.search-clear {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 16px;
		height: 16px;
		padding: 0;
		border: none;
		border-radius: 50%;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
	}

	.search-toggle {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 18px;
		height: 18px;
		padding: 0;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--color-ui-muted);
		cursor: pointer;
		flex-shrink: 0;
	}

	.search-toggle:hover {
		color: var(--color-text-primary);
		background: var(--chip-bg-hover);
	}

	.search-clear:hover {
		color: var(--color-text-primary);
		background: var(--chip-bg-hover);
	}
</style>
