<script lang="ts">
	import { tick, untrack, type Snippet } from 'svelte';
	import { flip } from 'svelte/animate';
	import {
		ChevronDown,
		SlidersHorizontal,
		Columns3,
		List,
		Rows3,
		Pencil,
		Copy,
		Trash2,
		Plus,
		ArrowLeft,
		NotebookText,
		FileText,
		LayoutDashboard,
		GalleryVertical,
		GalleryHorizontalEnd,
		LayoutGrid,
		Layers,
		LayoutPanelTop,
		CalendarClock,
		ScanLine,
		ScanBarcode,
		ChevronRight,
		Funnel,
		EyeOff
	} from '@lucide/svelte';
	import type View from '#lib/models/View.svelte.js';
	import type { ViewFace, ViewFaceType, ViewField, FilterNode } from '#lib/models/View.svelte.js';
	import { isStatusField } from '#lib/models/View.svelte.js';
	import { ctxMenu, isMenuItem, type CtxEntry, type MenuEntry } from '#lib/overlays.svelte.js';
	import { getFaceIcon, getFieldIcon, fieldMenuEntries } from '#lib/views/filterDisplay.js';
	import { fieldLabel } from '#lib/views/fieldValue.js';
	import { history } from '#lib/views/FaceRows.svelte.js';
	import Menu from '../ui/Menu.svelte';
	import {
		dashboardNotes,
		dashboardSections,
		DASH_SECTION_LABEL
	} from '#lib/views/project.svelte.js';

	let {
		view,
		face,
		room = 0,
		title = '',
		middle,
		options,
		optionsEl = null
	}: {
		view: View;
		face: ViewFace;
		room?: number;
		title?: string;
		middle?: Snippet;
		options?: Snippet<[() => void]>;
		optionsEl?: HTMLButtonElement | null;
	} = $props();

	const faceIcon = getFaceIcon;
	const SwitchIcon = $derived(faceIcon(face));

	// A journal is a day navigator around a body face, so the options that belong to
	// what's actually drawn (fields, sort, grouping) act on the body.
	const target = $derived(face.type === 'journal' ? (face.body ?? face) : face);

	let anchorEl: HTMLButtonElement | null = $state(null);
	let popEl: HTMLDivElement | null = $state(null);
	let open = $state(false);
	let part: 'faces' | 'options' = $state('faces');
	let switchEl: HTMLButtonElement | null = $state(null);

	export function toggleOptions() {
		show('options', optionsEl);
	}

	function show(next: 'faces' | 'options', anchor: HTMLButtonElement | null) {
		const same = open && part === next;
		part = next;
		anchorEl = anchor;
		open = !same;
	}
	let pos: { top: number; left: number } = $state({ top: 0, left: 0 });

	let confirmFor: string | null = $state(null);
	let renamingId: string | null = $state(null);
	let renameDraft = $state('');
	let renameInput: HTMLInputElement | null = $state(null);

	// ── Journal (compound face) ──────────────────────────────────────────────
	let bodyEl: HTMLButtonElement | null = $state(null);
	let bodyOpen = $state(false);

	const bodyValue = $derived(face.body?.type ?? 'doc');
	const BODY_ITEMS = [
		{ value: 'doc', label: 'Document', icon: FileText },
		{ value: 'list', label: 'List', icon: List },
		{ value: 'masonry', label: 'Masonry', icon: LayoutDashboard }
	];
	const bodyLabel = $derived(BODY_ITEMS.find((i) => i.value === bodyValue)?.label ?? 'Document');
	const BodyIcon = $derived(BODY_ITEMS.find((i) => i.value === bodyValue)?.icon ?? FileText);

	function setBody(v: string) {
		if (v !== bodyValue) view.setFaceBody(face, v as ViewFaceType);
		bodyOpen = false;
	}

	let dateFieldEl: HTMLButtonElement | null = $state(null);
	let dateFieldOpen = $state(false);

	const dateFieldKey = $derived((face.config.date_field as string) ?? 'created_at');
	const dateFieldItems = $derived.by((): MenuEntry[] => [
		{ value: 'created_at', label: 'Created', icon: getFieldIcon('created_at') },
		{ value: 'updated_at', label: 'Updated', icon: getFieldIcon('updated_at') },
		...fieldMenuEntries(view.fields.filter((f: ViewField) => f.type === 'date'))
	]);
	const dateFieldLabel = $derived(
		dateFieldItems.filter(isMenuItem).find((i) => i.value === dateFieldKey)?.label ?? 'Created'
	);

	function setDateField(v: string) {
		face.config.date_field = v;
		dateFieldOpen = false;
	}

	const showActivity = $derived(face.config.show_activity === true);

	// a project face's sections: which ones show
	let sectionsEl: HTMLButtonElement | null = $state(null);
	let sectionsOpen = $state(false);
	const sectionItems = $derived(
		dashboardSections(target).map((s) => ({
			value: s.id,
			label: DASH_SECTION_LABEL[s.id],
			keepOpen: true
		}))
	);
	const shownSections = $derived(
		dashboardSections(target)
			.filter((s) => !s.hidden)
			.map((s) => s.id)
	);
	function toggleSection(id: string) {
		const all = dashboardSections(target);
		const next = all.map((s) => (s.id === id ? { ...s, hidden: !s.hidden } : s));
		target.config.sections = next;
	}

	let notesEl: HTMLButtonElement | null = $state(null);
	let notesOpen = $state(false);
	const NOTES_ITEMS = [
		{ value: 'feed', label: 'Feed', icon: GalleryVertical },
		{ value: 'masonry', label: 'Masonry', icon: LayoutDashboard },
		{ value: 'list', label: 'List', icon: List }
	];
	const notesItem = $derived(NOTES_ITEMS.find((i) => i.value === dashboardNotes(target))!);

	function setNotes(v: string) {
		target.config.notes = v;
		notesOpen = false;
	}

	function toggleActivity() {
		face.config.show_activity = !showActivity;
	}

	let closeOnSwapLeave = false;

	function selectFace(id: string) {
		if (justDragged) return;
		view.state.active_face_id = id;
		closeOnSwapLeave = true;
	}

	function onPopLeave() {
		if (dragId) return;
		if (!closeOnSwapLeave) return;
		if (quickOpen || addFaceOpen || renamingId || confirmFor) return;
		if (bodyOpen || dateFieldOpen) return;
		open = false;
	}

	let addFaceOpen = $state(false);
	let addFaceEl: HTMLElement | null = $state(null);
	let plusOpen = $state(false);
	let plusEl: HTMLElement | null = $state(null);
	const ADD_FACE_ITEMS = $derived([
		{ value: 'dashboard', label: 'Dashboard', icon: LayoutPanelTop },
		...(view.unit?.startsWith('folder:')
			? [{ value: 'projects', label: 'Projects', icon: Layers }]
			: []),
		{ value: 'list', label: 'List', icon: List },
		{ value: 'grid', label: 'Grid', icon: LayoutGrid },
		{ value: 'masonry', label: 'Masonry', icon: LayoutDashboard },
		{ value: 'feed', label: 'Feed', icon: GalleryVertical },
		{ value: 'kanban', label: 'Board', icon: Columns3 },
		{ value: 'doc', label: 'Document', icon: FileText },
		{ value: 'journal', label: 'Journal', icon: NotebookText }
	]);

	// a grid is a list face that starts in cards; a board starts on the first select field,
	// else the done checkbox
	function addFaceOfType(type: string) {
		addFaceOpen = false;
		plusOpen = false;
		const f = view.addFace((type === 'grid' ? 'list' : type) as ViewFaceType);
		if (type === 'grid') f.config.layout = 'grid';
		if (type === 'kanban') {
			const col =
				view.ownFields.find((ff: ViewField) => ff.type === 'select') ??
				view.fields.find((ff: ViewField) => isStatusField(ff)) ??
				view.fields.find((ff: ViewField) => ff.type === 'boolean');
			f.config.group_by = col?.id ?? null;
		}
		view.state.active_face_id = f.id;
		startRename(f);
	}

	function duplicateFace(id: string) {
		const f = view.duplicateFace(id);
		if (f) view.state.active_face_id = f.id;
		open = false;
	}

	function deleteFace(id: string) {
		confirmFor = null;
		const at = view.faces.findIndex((f) => f.id === id);
		const gone = view.faces[at];
		const fallback = view.faces.find((f) => f.id !== id);
		if (!gone || !fallback) return;
		const wasActive = view.state.active_face_id === id;
		const remove = () => {
			view.removeFace(id);
			if (view.state.active_face_id === id) view.state.active_face_id = fallback.id;
		};
		remove();
		history.push(view.id, {
			label: `Deleted ${gone.label}`,
			back: async () => {
				view.faces = view.faces.toSpliced(at, 0, gone);
				if (wasActive) view.state.active_face_id = id;
			},
			forward: async () => remove()
		});
	}

	const DRAG_PX = 4;
	let dragArm: { id: string; x: number; y: number; tabs: boolean } | null = null;
	let pillsEl: HTMLElement | null = $state(null);
	let pillsW = $state(0);
	let needed = $state(0);
	const pills = $derived(needed <= room);
	const tabKey = $derived([title, ...view.faces.map((f) => f.label)].join('\n'));

	$effect(() => {
		void tabKey;
		untrack(() => (needed = 0));
	});

	$effect(() => {
		void [tabKey, pillsW];
		if (!pillsEl || !room || renamingId) return;
		const over = pillsEl.scrollWidth - pillsEl.clientWidth;
		if (over > 1) needed = room + over;
	});
	let dragId: string | null = $state(null);
	let dragOrder: string[] | null = $state(null);
	let justDragged = false;

	const displayFaces = $derived.by(() => {
		if (!dragOrder) return view.faces;
		return dragOrder
			.map((id) => view.faces.find((f) => f.id === id))
			.filter((f): f is ViewFace => !!f);
	});

	function armDrag(e: PointerEvent, id: string, tabs = false) {
		if (e.button !== 0) return;
		if (renamingId || confirmFor) return;
		if ((e.target as HTMLElement).closest('.icon-btn, .confirm-btn, input')) return;
		dragArm = { id, x: e.clientX, y: e.clientY, tabs };
		window.addEventListener('pointermove', onDragMove);
		window.addEventListener('pointerup', onDragUp);
		window.addEventListener('pointercancel', dragCleanup);
		window.addEventListener('keydown', onDragKey, true);
	}

	function onDragMove(e: PointerEvent) {
		if (!dragArm) return;
		if (!dragId) {
			if (Math.hypot(e.clientX - dragArm.x, e.clientY - dragArm.y) < DRAG_PX) return;
			dragId = dragArm.id;
			dragOrder = view.faces.map((f) => f.id);
		}
		if (!dragOrder) return;
		const { tabs } = dragArm;
		const rows = tabs
			? Array.from(pillsEl?.children ?? [])
			: Array.from(popEl?.querySelectorAll('.list > .row') ?? []);
		const at = tabs ? e.clientX : e.clientY;
		const cur = dragOrder.indexOf(dragId);
		if (cur < 0 || rows.length !== dragOrder.length) return;
		let next = cur;
		for (let i = 0; i < rows.length; i++) {
			const r = rows[i].getBoundingClientRect();
			const mid = tabs ? r.left + r.width / 2 : r.top + r.height / 2;
			if (i < cur && at < mid) {
				next = i;
				break;
			}
			if (i > cur && at > mid) next = i;
		}
		if (next !== cur) {
			const order = [...dragOrder];
			order.splice(cur, 1);
			order.splice(next, 0, dragId);
			dragOrder = order;
		}
	}

	function onDragUp() {
		if (dragId && dragOrder) {
			const order = dragOrder;
			if (order.some((id, i) => view.faces[i]?.id !== id))
				view.faces = order
					.map((id) => view.faces.find((f) => f.id === id))
					.filter((f): f is ViewFace => !!f);
			justDragged = true;
			setTimeout(() => (justDragged = false), 0);
		}
		dragCleanup();
	}

	function onDragKey(e: KeyboardEvent) {
		if (e.key === 'Escape' && dragId) {
			e.stopPropagation();
			e.preventDefault();
			dragCleanup();
		}
	}

	function dragCleanup() {
		dragArm = null;
		dragId = null;
		dragOrder = null;
		window.removeEventListener('pointermove', onDragMove);
		window.removeEventListener('pointerup', onDragUp);
		window.removeEventListener('pointercancel', dragCleanup);
		window.removeEventListener('keydown', onDragKey, true);
	}

	async function startRename(f: ViewFace) {
		if (!pills && !open) {
			show('faces', switchEl);
			await tick();
		}
		renamingId = f.id;
		renameDraft = f.label;
		queueMicrotask(() => {
			renameInput?.focus();
			renameInput?.select();
		});
	}

	function commitRename(f: ViewFace) {
		if (renamingId !== f.id) return;
		const next = renameDraft.trim();
		renamingId = null;
		f.name = next;
	}

	let quickEl: HTMLButtonElement | null = $state(null);
	let quickOpen = $state(false);
	const quickable = $derived(
		view.fields.filter(
			(f: ViewField) => f.type === 'tags' || f.type === 'select' || f.type === 'boolean'
		)
	);
	const quickId = $derived((target.config.quick_filter ?? null) as string | null);
	const quickLabel = $derived.by(() => {
		const f = quickId ? view.fields.find((ff) => ff.id === quickId) : null;
		return f ? fieldLabel(f) : 'Hidden';
	});
	const quickItems = $derived.by((): MenuEntry[] => [
		{ value: '', label: 'Hidden', icon: EyeOff },
		...fieldMenuEntries(quickable)
	]);
	function setQuick(id: string) {
		target.config.quick_filter = id || undefined;
		view.state.quick_value = null;
		quickOpen = false;
	}

	const faceMenu = (f: ViewFace) => (): CtxEntry[] => [
		{ label: 'Rename', icon: Pencil, action: () => void startRename(f) },
		{ label: 'Duplicate', icon: Copy, action: () => duplicateFace(f.id) },
		{
			label: 'Options',
			icon: SlidersHorizontal,
			action: () => {
				view.state.active_face_id = f.id;
				show('options', optionsEl);
			}
		},
		{ divider: true },
		{
			label: 'Add face',
			icon: Plus,
			children: ADD_FACE_ITEMS.map((i) => ({
				label: i.label,
				icon: i.icon,
				action: () => addFaceOfType(i.value)
			}))
		},
		...(view.faces.length > 1
			? [
					{
						label: 'Delete',
						icon: Trash2,
						danger: true,
						action: () => deleteFace(f.id)
					}
				]
			: [])
	];

	const quickMenu = (): CtxEntry[] | null =>
		target.type === 'journal' ||
		target.type === 'doc' ||
		target.type === 'projects' ||
		face.type === 'journal'
			? null
			: [
					{ divider: true, label: 'Quick filter' },
					...quickable.map((f) => ({
						label: fieldLabel(f),
						icon: getFieldIcon(f.type),
						checked: f.id === quickId,
						action: () => setQuick(f.id)
					})),
					{ divider: true },
					{ label: 'Hide', icon: EyeOff, action: () => setQuick('') }
				];

	function onRenameKey(e: KeyboardEvent, f: ViewFace) {
		e.stopPropagation();
		if (e.key === 'Enter') {
			e.preventDefault();
			commitRename(f);
		} else if (e.key === 'Escape') {
			e.preventDefault();
			renamingId = null;
		}
	}

	function position() {
		if (!anchorEl || !popEl) return;
		const a = anchorEl.getBoundingClientRect();
		const m = popEl.getBoundingClientRect();
		const margin = 4;
		let top = a.bottom + margin;
		let left = a.left;
		if (top + m.height > window.innerHeight - 8) top = Math.max(8, a.top - m.height - margin);
		if (left + m.width > window.innerWidth - 8) left = Math.max(8, a.right - m.width);
		pos = { top, left };
	}

	function onDocPointerDown(e: PointerEvent) {
		if (!open) return;
		if (popEl?.contains(e.target as Node)) return;
		if (anchorEl?.contains(e.target as Node)) return;
		if ((e.target as HTMLElement).closest?.('.menu, .pop')) return;
		open = false;
	}

	function anyFlyoutOpen(): boolean {
		return (
			addFaceOpen ||
			sectionsOpen ||
			quickOpen ||
			bodyOpen ||
			dateFieldOpen ||
			!!renamingId ||
			!!confirmFor
		);
	}

	function navEls(): HTMLElement[] {
		return popEl
			? Array.from(popEl.querySelectorAll<HTMLElement>('[data-nav]:not([disabled])'))
			: [];
	}

	function focusRel(delta: number) {
		const els = navEls();
		if (els.length === 0) return;
		const cur = els.indexOf(document.activeElement as HTMLElement);
		const base = cur === -1 ? (delta > 0 ? -1 : 0) : cur;
		els[(base + delta + els.length) % els.length].focus();
	}

	function focusFirstNav() {
		const els = navEls();
		(els.find((el) => el.closest('.row.active')) ?? els[0])?.focus();
	}

	function onKey(e: KeyboardEvent) {
		if (!open || anyFlyoutOpen()) return;
		if (e.key === 'Escape') {
			open = false;
			e.preventDefault();
		} else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) {
			focusRel(1);
			e.preventDefault();
		} else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) {
			focusRel(-1);
			e.preventDefault();
		} else if (e.key === 'ArrowRight') {
			const el = document.activeElement as HTMLElement | null;
			if (el?.hasAttribute('data-flyout')) {
				el.click();
				e.preventDefault();
			}
		}
	}

	let wasOpen = false;
	$effect(() => {
		if (open && !wasOpen) {
			wasOpen = true;
			untrack(() => {
				confirmFor = null;
				renamingId = null;
				quickOpen = false;
				addFaceOpen = false;
				sectionsOpen = false;
				closeOnSwapLeave = false;
			});
			queueMicrotask(() => {
				position();
				focusFirstNav();
			});
			window.addEventListener('resize', position);
			window.addEventListener('scroll', position, true);
			document.addEventListener('pointerdown', onDocPointerDown);
			document.addEventListener('keydown', onKey);
			return () => {
				window.removeEventListener('resize', position);
				window.removeEventListener('scroll', position, true);
				document.removeEventListener('pointerdown', onDocPointerDown);
				document.removeEventListener('keydown', onKey);
			};
		}
		if (!open) {
			wasOpen = false;
			dragCleanup();
		}
	});
</script>

{#if pills}
	<div class="face-pills" bind:this={pillsEl} bind:clientWidth={pillsW}>
		{#each displayFaces as f (f.id)}
			<span class="tab" animate:flip={{ duration: 160 }}>
				{#if renamingId === f.id && !open}
					<span class="face-pill on renaming">
						<span class="ghost">{renameDraft || ' '}</span>
						<input
							aria-label="Layout name"
							spellcheck="false"
							bind:this={renameInput}
							bind:value={renameDraft}
							onblur={() => commitRename(f)}
							onkeydown={(e) => onRenameKey(e, f)}
						/>
					</span>
				{:else}
					<button
						class="face-pill"
						class:on={f.id === face.id}
						type="button"
						aria-pressed={f.id === face.id}
						class:dragging={dragId === f.id}
						onpointerdown={(e) => armDrag(e, f.id, true)}
						onclick={() => {
							if (!justDragged) view.state.active_face_id = f.id;
						}}
						use:ctxMenu={faceMenu(f)}
					>
						{f.label}
					</button>
				{/if}
			</span>
		{/each}
	</div>
	<button
		class="face-pill tune plus"
		class:on={plusOpen}
		type="button"
		title="New face"
		aria-label="New face"
		bind:this={plusEl}
		onclick={() => (plusOpen = !plusOpen)}
	>
		<Plus size={15} strokeWidth={1.75} />
	</button>
	<Menu
		bind:open={plusOpen}
		anchor={plusEl}
		items={ADD_FACE_ITEMS}
		onSelect={addFaceOfType}
		minWidth={150}
	/>
	<span class="pill-split"></span>
	<span class="middle" use:ctxMenu={quickMenu}>{@render middle?.()}</span>
{:else}
	<button
		class="face-switch"
		type="button"
		bind:this={switchEl}
		onclick={() => show('faces', switchEl)}
		use:ctxMenu={faceMenu(face)}
	>
		<SwitchIcon size={15} strokeWidth={1.75} />
		<span>{face.label}</span>
		<ChevronDown size={13} strokeWidth={2} />
	</button>
	<span class="middle" use:ctxMenu={quickMenu}>{@render middle?.()}</span>
{/if}

{#if open}
	<div
		class="pop"
		bind:this={popEl}
		style:top="{pos.top}px"
		style:left="{pos.left}px"
		onmouseleave={onPopLeave}
		role="menu"
		tabindex="-1"
	>
		{#if part === 'faces'}
			<div class="pop-label">View Faces</div>
			<div class="list" class:dragging={!!dragId}>
				{#each displayFaces as f (f.id)}
					<div
						class="row"
						class:active={f.id === view.state.active_face_id}
						class:confirming={confirmFor === f.id}
						class:drag-src={dragId === f.id}
						animate:flip={{ duration: 160 }}
					>
						{#if renamingId === f.id}
							<span class="name as-input">
								<input
									class="rename-input"
									bind:this={renameInput}
									bind:value={renameDraft}
									onblur={() => commitRename(f)}
									onkeydown={(e) => onRenameKey(e, f)}
								/>
							</span>
						{:else}
							{@const RowIcon = faceIcon(f)}
							<button
								class="name"
								type="button"
								data-nav
								onpointerdown={(e) => armDrag(e, f.id)}
								onclick={() => selectFace(f.id)}
								ondblclick={() => startRename(f)}
							>
								<RowIcon size={14} strokeWidth={1.75} />
								<span class="name-text">{f.label}</span>
							</button>
						{/if}

						{#if confirmFor === f.id}
							<button
								class="icon-btn"
								type="button"
								aria-label="Cancel"
								onclick={() => (confirmFor = null)}
							>
								<ArrowLeft size={14} strokeWidth={2} />
							</button>
							<button class="confirm-btn" type="button" onclick={() => deleteFace(f.id)}>
								Confirm
							</button>
						{:else}
							<button
								class="icon-btn"
								type="button"
								aria-label="Rename"
								onclick={() => startRename(f)}
							>
								<Pencil size={13} strokeWidth={1.75} />
							</button>
							<button
								class="icon-btn"
								type="button"
								aria-label="Duplicate"
								onclick={() => duplicateFace(f.id)}
							>
								<Copy size={13} strokeWidth={1.75} />
							</button>
							{#if view.faces.length > 1}
								<button
									class="icon-btn"
									type="button"
									aria-label="Delete"
									onclick={() => (confirmFor = f.id)}
								>
									<Trash2 size={13} strokeWidth={1.75} />
								</button>
							{/if}
							<span class="check" class:shown={f.id === view.state.active_face_id}>
								<span class="dot"></span>
							</span>
						{/if}
					</div>
				{/each}
				<button
					class="action add-face"
					type="button"
					data-nav
					data-flyout
					bind:this={addFaceEl}
					onclick={() => (addFaceOpen = !addFaceOpen)}
				>
					<Plus size={14} strokeWidth={1.75} />
					<span>Add face</span>
					<ChevronRight size={13} strokeWidth={2} />
				</button>
				<Menu
					bind:open={addFaceOpen}
					anchor={addFaceEl}
					items={ADD_FACE_ITEMS}
					onSelect={addFaceOfType}
					minWidth={150}
					placement="right"
				/>
			</div>
		{:else}
			<div class="face-scope">
				<SwitchIcon size={13} strokeWidth={2} />
				<span class="face-scope-name">{face.label}</span>
				<span class="face-scope-tag">Options</span>
			</div>

			{#if pills}
				<button
					class="action group-toggle"
					type="button"
					data-nav
					onclick={() => show('faces', optionsEl)}
				>
					<GalleryHorizontalEnd size={14} strokeWidth={1.75} />
					<span>View faces</span>
					<span class="trailing">{view.faces.length}</span>
					<ChevronRight size={13} strokeWidth={2} />
				</button>
			{/if}

			{@render options?.(() => (open = false))}

			{#if target.type === 'dashboard'}
				{@const NotesIcon = notesItem.icon}
				<button
					class="action group-toggle"
					type="button"
					data-nav
					data-flyout
					bind:this={notesEl}
					onclick={() => (notesOpen = !notesOpen)}
				>
					<NotesIcon size={14} strokeWidth={1.75} />
					<span>Notes show as</span>
					<span class="trailing">{notesItem.label}</span>
					<ChevronRight size={13} strokeWidth={2} />
				</button>
				<button
					class="action group-toggle"
					type="button"
					data-nav
					data-flyout
					bind:this={sectionsEl}
					onclick={() => (sectionsOpen = !sectionsOpen)}
				>
					<Rows3 size={14} strokeWidth={1.75} />
					<span>Side column</span>
					<span class="trailing">{shownSections.length} of {sectionItems.length}</span>
					<ChevronRight size={13} strokeWidth={2} />
				</button>
			{/if}

			{#if !['journal', 'doc', 'projects'].includes(target.type)}
				<button
					class="action group-toggle"
					type="button"
					data-nav
					data-flyout
					bind:this={quickEl}
					onclick={() => (quickOpen = !quickOpen)}
				>
					<Funnel size={14} strokeWidth={1.75} />
					<span>Quick filter</span>
					<span class="trailing">{quickLabel}</span>
					<ChevronRight size={13} strokeWidth={2} />
				</button>
			{/if}

			{#if face.type === 'journal'}
				<button
					class="action group-toggle"
					type="button"
					data-nav
					data-flyout
					bind:this={bodyEl}
					onclick={() => (bodyOpen = !bodyOpen)}
				>
					<BodyIcon size={14} strokeWidth={1.75} />
					<span>Day shows</span>
					<span class="trailing">{bodyLabel}</span>
					<ChevronRight size={13} strokeWidth={2} />
				</button>

				<button
					class="action group-toggle"
					type="button"
					data-nav
					data-flyout
					bind:this={dateFieldEl}
					onclick={() => (dateFieldOpen = !dateFieldOpen)}
				>
					<CalendarClock size={14} strokeWidth={1.75} />
					<span>Date field</span>
					<span class="trailing">{dateFieldLabel}</span>
					<ChevronRight size={13} strokeWidth={2} />
				</button>

				<button class="action group-toggle" type="button" data-nav onclick={toggleActivity}>
					{#if showActivity}
						<ScanLine size={14} strokeWidth={1.75} />
					{:else}
						<ScanBarcode size={14} strokeWidth={1.75} />
					{/if}
					<span>Activity timeline</span>
					<span class="trailing">{showActivity ? 'On' : 'Off'}</span>
				</button>
			{/if}
		{/if}
	</div>

	{#if target.type === 'dashboard'}
		<Menu
			bind:open={notesOpen}
			anchor={notesEl}
			items={NOTES_ITEMS}
			selected={notesItem.value}
			onSelect={setNotes}
			minWidth={150}
			placement="right"
		/>
		<Menu
			bind:open={sectionsOpen}
			anchor={sectionsEl}
			items={sectionItems}
			multiple
			selectedValues={shownSections}
			onSelect={toggleSection}
			minWidth={170}
			placement="right"
		/>
	{/if}

	{#if !['journal', 'doc', 'projects'].includes(target.type)}
		<Menu
			bind:open={quickOpen}
			anchor={quickEl}
			items={quickItems}
			selected={quickId ?? ''}
			onSelect={setQuick}
			minWidth={170}
			placement="right"
		/>
	{/if}

	{#if face.type === 'journal'}
		<Menu
			bind:open={bodyOpen}
			anchor={bodyEl}
			items={BODY_ITEMS}
			selected={bodyValue}
			onSelect={setBody}
			minWidth={150}
			placement="right"
		/>
		<Menu
			bind:open={dateFieldOpen}
			anchor={dateFieldEl}
			items={dateFieldItems}
			selected={dateFieldKey}
			onSelect={setDateField}
			minWidth={160}
			placement="right"
		/>
	{/if}
{/if}

<style>
	.middle {
		display: contents;
	}

	.face-pill.renaming {
		display: inline-grid;
		align-items: center;
	}

	.renaming .ghost,
	.renaming input {
		grid-area: 1 / 1;
		font: inherit;
		white-space: pre;
	}

	.renaming .ghost {
		visibility: hidden;
	}

	.renaming input {
		width: 0;
		min-width: 100%;
		padding: 0;
		border: none;
		outline: none;
		background: transparent;
		color: inherit;
	}

	.face-switch {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		height: 32px;
		padding: 0 11px 0 10px;
		flex-shrink: 0;
		background: var(--chip-bg);
		border: none;
		border-radius: 8px;
		color: var(--color-text-secondary);
		font-family: var(--font-ui);
		font-size: 13px;
		font-weight: 500;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.face-switch:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.face-switch :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.face-pills {
		display: flex;
		gap: 2px;
		min-width: 0;
		overflow-x: auto;
		scrollbar-width: none;
	}

	.face-pill {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		height: 28px;
		padding: 0 12px;
		border: none;
		border-radius: 999px;
		background: transparent;
		color: var(--color-ui-muted);
		font-family: var(--font-ui);
		font-size: 13px;
		cursor: pointer;
	}

	.face-pill:hover {
		color: var(--color-text-primary);
	}

	.tab {
		display: flex;
		flex-shrink: 0;
	}

	.face-pill.dragging {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
		cursor: grabbing;
	}

	.face-pill.on {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.face-pill.tune {
		justify-content: center;
		width: 28px;
		padding: 0;
	}

	.pill-split {
		flex-shrink: 0;
		margin-left: -4px;
		width: 1px;
		height: 16px;
		background: var(--color-border);
	}

	.pill-split:has(+ .middle:empty) {
		display: none;
	}

	.pop {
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

	.pop-label {
		font-size: 11px;
		font-weight: 500;
		color: var(--color-ui-muted);
		padding: 4px 8px 6px;
	}

	.face-scope {
		display: flex;
		align-items: center;
		gap: 7px;
		margin: 7px 2px;
		padding: 5px 9px;
		background: var(--chip-bg);
		border-radius: 6px;
	}

	.face-scope :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.face-scope-name {
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.02em;
		color: var(--color-ui-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.face-scope-tag {
		margin-left: auto;
		flex-shrink: 0;
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--color-ui-dulled);
	}

	.list {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 2px;
		padding-right: 4px;
		border-radius: 5px;
	}

	.row.active,
	.row:hover {
		background: var(--menu-item-hover);
	}

	.list.dragging,
	.list.dragging * {
		cursor: grabbing;
	}

	.list.dragging .row:hover {
		background: transparent;
	}

	.list.dragging .row:hover .icon-btn {
		opacity: 0;
	}

	.row.drag-src,
	.list.dragging .row.drag-src:hover {
		background: var(--menu-item-hover);
		opacity: 0.65;
	}

	.name {
		display: flex;
		align-items: center;
		gap: 8px;
		flex: 1;
		min-width: 0;
		padding: 6px 8px;
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
		border-radius: 5px;
	}

	.name.as-input {
		padding: 4px 6px;
	}

	.name :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.name-text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.rename-input {
		width: 100%;
		padding: 2px 6px;
		border: 1px solid var(--focus-border);
		border-radius: 4px;
		background: var(--color-bg);
		font: inherit;
		font-size: 13px;
		color: var(--color-text-primary);
		outline: none;
	}

	.icon-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 22px;
		height: 22px;
		border: 0;
		background: transparent;
		border-radius: 5px;
		color: var(--color-ui-muted);
		cursor: pointer;
		opacity: 0;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.row:hover .icon-btn,
	.row.confirming .icon-btn {
		opacity: 1;
	}

	.icon-btn:hover {
		background: var(--chip-bg-hover);
		color: var(--color-text-primary);
	}

	.icon-btn:disabled {
		opacity: 0;
		pointer-events: none;
	}

	.row:hover .icon-btn:disabled {
		opacity: 0.25;
	}

	.check {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		flex-shrink: 0;
		visibility: hidden;
	}

	.check.shown {
		visibility: visible;
	}

	.dot {
		width: 5px;
		height: 5px;
		flex-shrink: 0;
		border-radius: 50%;
		background: var(--color-accent);
	}

	.row:hover .check {
		display: none;
	}

	.confirm-btn {
		flex-shrink: 0;
		align-self: center;
		height: 24px;
		padding: 0 10px;
		border: 0;
		border-radius: 5px;
		background: var(--error-bg);
		color: var(--error-fg);
		font: inherit;
		font-size: 12px;
		font-weight: 500;
		cursor: pointer;
		transition: background-color 120ms ease;
	}

	.confirm-btn:hover {
		background: var(--error-a18);
	}

	/* Edge-to-edge divider between major sections (bleeds past the pop's padding) */
	.action {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 6px 8px;
		border: 0;
		background: transparent;
		border-radius: 5px;
		color: inherit;
		font: inherit;
		font-size: 13px;
		text-align: left;
		cursor: pointer;
	}

	.action:hover {
		background: var(--menu-item-hover);
	}

	.pop [data-nav]:focus-visible {
		outline: none;
		box-shadow: none;
	}

	.pop .action:focus-visible {
		background: var(--menu-item-hover);
	}

	.pop .row:has(.name:focus-visible) {
		background: var(--menu-item-hover);
	}

	.action :global(svg) {
		flex-shrink: 0;
		color: var(--color-ui-muted);
	}

	.group-toggle span:first-of-type,
	.add-face span:first-of-type {
		flex: 1;
	}

	.add-face {
		color: var(--color-ui-muted);
	}

	.add-face:hover {
		color: var(--color-text-primary);
	}

	.trailing {
		font-size: 12px;
		color: var(--color-ui-muted);
	}
</style>
