<script lang="ts">
	import { TODO_ASSIGNED, TODO_DUE, TODO_REPEAT, TODO_SCHEDULED } from '#lib/models/View.svelte.js';
	import {
		ArrowUpRight,
		CalendarClock,
		Columns2,
		Copy,
		FolderInput,
		Hash,
		RotateCcw,
		SquareArrowOutUpRight,
		SquareCheck,
		SquareMinus,
		TextCursorInput,
		Trash2,
		Sun,
		X
	} from '@lucide/svelte';
	import type View from '#lib/models/View.svelte.js';
	import type { MemberRow, ViewField } from '#lib/models/View.svelte.js';
	import type Tag from '#lib/models/Tag.js';
	import type { FaceRows, RowTag } from '#lib/views/FaceRows.svelte.js';
	import { isDerived, isReadOnlyField, isStatusField } from '#lib/models/View.svelte.js';
	import {
		contextMenu,
		mark,
		reportError,
		toasts,
		type CtxEntry,
		type CtxItem
	} from '#lib/overlays.svelte.js';
	import { copyToNotes, describeShareError, leaveShare } from '#lib/services/cloud.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import {
		SCHEDULED_FIELD,
		fieldLabel,
		folderDir,
		rawStatefulValue,
		repeatDay,
		statusOf,
		statusOptions
	} from '#lib/views/fieldValue.js';
	import { getFieldIcon } from '#lib/views/filterDisplay.js';
	import { folderId } from '#lib/models/Folder.js';
	import { moveInto } from '#lib/views/move.svelte.js';
	import { repeatEntries } from '#lib/views/repeatMenu.svelte.js';
	import { scheduleEntries } from '#lib/views/scheduleMenu.js';
	import CellEditor from './CellEditor.svelte';
	import CellTextEditor from './CellTextEditor.svelte';
	import TagMenu from './TagMenu.svelte';
	import MoveDialog from '../../dialogs/MoveDialog.svelte';
	import { askLeaveNote, confirmPrompt } from '#lib/views/confirm.svelte.js';

	// The popovers a face needs once, whatever it draws its rows as: the value editor, the tag
	// menu, and the row menu at the pointer on right-click
	let {
		view,
		rows,
		onOpen
	}: {
		view: View;
		rows: FaceRows;
		onOpen?: (rowId: string, newTab?: boolean | 'side') => void;
	} = $props();

	// ── Value editor ───────────────────────────────────────────────────────────
	let editing: { rowId: string; fieldId: string } | null = $state(null);
	let editAnchor: HTMLElement | null = $state(null);
	let editOpen = $state(false);
	const editingRow = $derived(rows.rows.find((r) => r.id === editing?.rowId));
	const editingField = $derived(view.fields.find((f) => f.id === editing?.fieldId));
	const editingValue = $derived(
		editingRow && editingField ? rawStatefulValue(editingRow, editingField) : null
	);
	const setEditOpen = (open: boolean) => (editOpen = open);

	export function edit(row: MemberRow, field: ViewField, anchor: HTMLElement) {
		if (rows.locked(row, field)) return;
		if (editOpen && editing?.rowId === row.id && editing?.fieldId === field.id) {
			editOpen = false;
			return;
		}
		editing = { rowId: row.id, fieldId: field.id };
		editAnchor = anchor;
		editOpen = true;
	}

	// ── Tags: edit a snapshot, since a change can drop the row out of the view ──
	let tagMenuOpen = $state(false);
	let tagMenuAnchor: HTMLElement | null = $state(null);
	let tagRowId: string | null = $state(null);
	let tagDraft: RowTag[] = $state([]);
	let textTags: Map<string, number> = $state(new Map());

	async function readTextTags(row: MemberRow) {
		const counts = await rows.textTags(row);
		if (tagRowId === row.id) textTags = counts;
	}

	function loadTags(row: MemberRow) {
		tagRowId = row.id;
		tagDraft = [...(rows.rowTags[row.id] ?? [])];
		textTags = new Map();
		void readTextTags(row);
	}

	export function tags(row: MemberRow, anchor: HTMLElement) {
		if (!rows.canEdit(row)) return;
		loadTags(row);
		tagMenuAnchor = anchor;
		tagMenuOpen = true;
	}

	async function applyTag(slug: string, on: boolean) {
		const rowId = tagRowId;
		if (!rowId) return;
		const row = rows.rows.find((r) => r.id === rowId);
		const next = await rows.setTag(rowId, slug, on);
		if (!next) tagMenuOpen = false;
		else if (tagRowId === rowId) {
			tagDraft = next;
			if (row) void readTextTags(row);
		}
	}

	function toggleTag(tag: Tag) {
		const has = tagDraft.some((t) => t.id === tag.id);
		tagDraft = has
			? tagDraft.filter((t) => t.id !== tag.id)
			: [...tagDraft, { id: tag.id, slug: tag.slug }];
		applyTag(tag.slug, !has);
	}

	function createTag(slug: string) {
		const s = slug.trim();
		if (!s || tagDraft.some((t) => t.slug === s)) return;
		applyTag(s, true);
	}

	// ── Row menu ───────────────────────────────────────────────────────────────
	let menuRowId: string | null = $state(null);
	const menuRow = $derived(rows.rows.find((r) => r.id === menuRowId));
	const closeMenu = (open: boolean) => {
		if (!open) contextMenu.close();
	};
	let confirmDelete = $state(false);
	$effect(() => {
		if (!contextMenu.open) {
			menuRowId = null;
			confirmDelete = false;
		}
	});
	const statusField = $derived(view.fields.find((f) => isStatusField(f)));
	const assigned = $derived(view.fields.find((f) => f.id === TODO_ASSIGNED));
	const due = $derived(view.fields.find((f) => f.id === TODO_DUE));
	const repeat = $derived(view.fields.find((f) => f.id === TODO_REPEAT));

	function setEntry(row: MemberRow, f: ViewField): CtxItem {
		const base = { id: f.id, label: fieldLabel(f), icon: getFieldIcon(f.type) };
		if (isStatusField(f))
			return {
				...base,
				children: statusOptions(f).map((o) => ({
					label: o.value,
					pill: o.color,
					checked: o.value === statusOf(row, f),
					action: () => rows.writeCell(row, f, o.value)
				}))
			};
		if (f.type === 'repeat')
			return {
				...base,
				children: repeatEntries(rawStatefulValue(row, f), repeatDay(row), (v) =>
					rows.writeCell(row, f, v)
				)
			};
		if (f.type === 'boolean') return { ...base, action: () => rows.toggle(row, f) };
		if (f.type === 'tags') return { ...base, icon: Hash, panel: { draw: tagPanel, id: f.id } };
		return { ...base, panel: { draw: fieldPanel, id: f.id } };
	}

	function rowMenu(rowId: string): CtxEntry[] {
		const row = rows.rows.find((r) => r.id === rowId);
		if (!row) return [];
		if (row.deleted_at)
			return [
				{ label: 'Open', icon: ArrowUpRight, action: () => onOpen?.(rowId) },
				...(rows.canMove(row)
					? [{ label: 'Restore', icon: RotateCcw, action: () => rows.restoreRow(rowId) }]
					: []),
				...(cloudStatus.guest(row.source_id)
					? []
					: [
							{ divider: true as const },
							{
								label: 'Delete forever',
								icon: Trash2,
								danger: true,
								action: () =>
									confirmPrompt.ask({
										title: `Delete "${row.title}" forever?`,
										body: "This can't be undone.",
										run: () => rows.purge(rowId)
									})
							}
						])
			];
		const canEdit = rows.canEdit(row);
		const isTodo = rows.tagSlugsFor(rowId).includes('todo');
		const onToday = rows.todayToggle(row);
		const settable = [
			...(isTodo ? [statusField, due, assigned, repeat] : []),
			...rows.shown.filter(
				(f) =>
					rows.memberOf(row, f) &&
					f.id !== TODO_SCHEDULED &&
					!isReadOnlyField(f) &&
					(f.type === 'tags' || !isDerived(f.type))
			)
		].filter((f, i, all): f is ViewField => !!f && all.indexOf(f) === i);
		return [
			{ label: 'Open', icon: ArrowUpRight, action: () => onOpen?.(rowId) },
			{
				label: 'Open in new tab',
				icon: SquareArrowOutUpRight,
				action: () => onOpen?.(rowId, true)
			},
			{ label: 'Open to the side', icon: Columns2, action: () => onOpen?.(rowId, 'side') },
			{ divider: true },
			...(onToday
				? [
						{
							label: onToday.on ? 'Remove from today' : 'Add to today',
							icon: Sun,
							action: onToday.run
						}
					]
				: []),
			...(isTodo
				? [
						{
							label: 'Schedule',
							icon: CalendarClock,
							children: scheduleEntries(
								rawStatefulValue(row, SCHEDULED_FIELD),
								{ draw: fieldPanel, id: TODO_SCHEDULED },
								(v) => rows.writeCell(row, SCHEDULED_FIELD, v)
							)
						},
						{ divider: true as const }
					]
				: []),
			...(canEdit && settable.length
				? [
						{
							label: 'Set property',
							icon: TextCursorInput,
							children: settable.map((f) => setEntry(row, f))
						}
					]
				: []),
			...(rows.canMove(row)
				? [
						{
							label: 'Move to…',
							icon: FolderInput,
							action: () => {
								moving = row;
								copying = false;
								moveOpen = true;
							}
						}
					]
				: []),
			...(cloudStatus.guest(row.source_id) && row.document_type === 'md'
				? [
						{
							label: 'Copy to your notes…',
							icon: Copy,
							action: () => {
								moving = row;
								copying = true;
								moveOpen = true;
							}
						}
					]
				: []),
			...(canEdit
				? [
						isTodo
							? {
									label: 'Remove from #todo',
									icon: SquareMinus,
									action: () => rows.setTag(rowId, 'todo', false)
								}
							: {
									label: 'Add to #todo',
									icon: SquareCheck,
									action: () => rows.setTag(rowId, 'todo', true)
								}
					]
				: []),
			...removeEntries(row)
		];
	}

	function removeEntries(row: MemberRow): CtxEntry[] {
		if (rows.canMove(row))
			return [
				{ divider: true },
				confirmDelete
					? {
							label: 'Confirm delete',
							icon: Trash2,
							danger: true,
							action: () => rows.delete(row.id)
						}
					: { label: 'Delete', icon: Trash2, keepOpen: true, action: () => (confirmDelete = true) }
			];
		if (!cloudStatus.noteRoot(row.source_id, row.rel_path, row.id)) return [];
		return [
			{ divider: true },
			{
				label: 'Remove from shared',
				icon: X,
				action: () => askLeaveNote(row.source_id, row.title, () => leaveNote(row))
			}
		];
	}

	async function leaveNote(row: MemberRow) {
		const root = cloudStatus.noteRoot(row.source_id, row.rel_path, row.id);
		if (!root) return;
		try {
			await leaveShare(row.source_id, root);
			await rows.load(true);
		} catch (e) {
			reportError(
				e,
				`${mark('note', row.title)} couldn't be removed. ${describeShareError(e)}`,
				() => leaveNote(row)
			);
		}
	}

	export function menu(e: MouseEvent, rowId: string) {
		e.preventDefault();
		e.stopPropagation();
		menuRowId = rowId;
		const row = rows.rows.find((r) => r.id === rowId);
		if (row) loadTags(row);
		contextMenu.show(e.clientX, e.clientY, () => rowMenu(rowId));
	}

	// ── Move: kept apart, a reload can drop the row ────────────────────────────
	let moving: MemberRow | null = $state(null);
	let moveOpen = $state(false);
	let copying = $state(false);

	async function copyOut(row: MemberRow, folder: string) {
		try {
			const copy = await copyToNotes({ id: row.id, source: { id: row.source_id } }, folder);
			toasts.push(`${mark('note', copy.title)} copied to your notes.`, { variant: 'info' });
		} catch (e) {
			reportError(e, describeShareError(e), () => copyOut(row, folder));
		}
	}

	async function moveTo(target: string) {
		if (moving && copying) await copyOut(moving, target);
		else if (moving) await moveInto(target, { kind: 'doc', id: moving.id });
	}

	// a reload can drop the row a popover was opened on
	$effect(() => {
		const ids = new Set(rows.rows.map((r) => r.id));
		if (menuRowId && !ids.has(menuRowId)) contextMenu.close();
		if (tagMenuOpen && tagRowId && !ids.has(tagRowId)) tagMenuOpen = false;
		if (editOpen && editing && !ids.has(editing.rowId)) editOpen = false;
	});
</script>

{#if editingField && editingRow}
	{#if editingField.type === 'text'}
		<CellTextEditor
			bind:open={editOpen}
			anchor={editAnchor}
			value={editingValue == null ? '' : String(editingValue)}
			onCommit={(v) => editingRow && editingField && rows.writeCell(editingRow, editingField, v)}
		/>
	{:else}
		{@render cell(editingRow, editingField, editAnchor, editOpen, setEditOpen)}
	{/if}
{/if}

{@render tagMenu(tagMenuAnchor, tagMenuOpen, (open) => (tagMenuOpen = open))}

{#snippet cell(
	row: MemberRow,
	field: ViewField,
	anchor: HTMLElement | null,
	open: boolean,
	setOpen: (open: boolean) => void
)}
	<CellEditor
		bind:open={() => open, setOpen}
		{anchor}
		{field}
		value={rawStatefulValue(row, field)}
		sourceId={row.source_id}
		relPath={row.rel_path}
		docId={row.id}
		day={repeatDay(row)}
		repeat={repeat && rawStatefulValue(row, repeat)}
		onRepeat={repeat &&
		(field.id === TODO_SCHEDULED || field.id === TODO_DUE) &&
		rows.tagSlugsFor(row.id).includes('todo')
			? (v) => rows.writeCell(row, repeat, v)
			: undefined}
		onChange={(v) => rows.writeCell(row, field, v)}
		onRenameOption={(oldV, newV) =>
			view.renameOption(field, oldV, newV).then(() => rows.load(true))}
	/>
{/snippet}

{#snippet tagMenu(anchor: HTMLElement | null, open: boolean, setOpen: (open: boolean) => void)}
	<TagMenu
		bind:open={() => open, setOpen}
		{anchor}
		selectedIds={tagDraft.map((t) => t.id)}
		inText={textTags}
		onToggle={toggleTag}
		onCreate={createTag}
		onMutated={() => rows.load(true)}
	/>
{/snippet}

{#snippet fieldPanel(anchor: HTMLElement, id: string)}
	{@const field = view.fields.find((f) => f.id === id) ?? SCHEDULED_FIELD}
	{#if menuRow}{@render cell(menuRow, field, anchor, true, closeMenu)}{/if}
{/snippet}

{#snippet tagPanel(anchor: HTMLElement)}
	{@render tagMenu(anchor, true, closeMenu)}
{/snippet}

{#if moving}
	<MoveDialog
		bind:open={moveOpen}
		value={folderId(moving.source_id, folderDir(moving.rel_path))}
		name={moving.title}
		shared={moving.document_type === 'md'}
		copy={copying}
		onMove={moveTo}
	/>
{/if}
