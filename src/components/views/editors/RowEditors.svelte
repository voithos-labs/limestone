<script lang="ts">
	import { TODO_ASSIGNED, TODO_DUE, TODO_REPEAT, TODO_SCHEDULED } from '#lib/models/View.svelte.js';
	import {
		ArrowUpRight,
		CircleDashed,
		Columns2,
		Copy,
		FolderInput,
		Repeat,
		RotateCcw,
		SquareArrowOutUpRight,
		SquareCheck,
		SquareMinus,
		UserRound,
		TextCursorInput,
		Trash2,
		Sun
	} from '@lucide/svelte';
	import type View from '#lib/models/View.svelte.js';
	import type { MemberRow, ViewField } from '#lib/models/View.svelte.js';
	import type Tag from '#lib/models/Tag.js';
	import type { FaceRows, RowTag } from '#lib/views/FaceRows.svelte.js';
	import { isDerived, isReadOnlyField, isStatusField } from '#lib/models/View.svelte.js';
	import { contextMenu, mark, reportError, toasts, type CtxEntry } from '#lib/overlays.svelte.js';
	import { copyToNotes, describeShareError } from '#lib/services/cloud.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import {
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
	import CellEditor from './CellEditor.svelte';
	import CellTextEditor from './CellTextEditor.svelte';
	import TagMenu from './TagMenu.svelte';
	import MoveDialog from '../../dialogs/MoveDialog.svelte';
	import { confirmPrompt } from '#lib/views/confirm.svelte.js';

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

	export function edit(row: MemberRow, field: ViewField, anchor: HTMLElement) {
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

	export function tags(row: MemberRow, anchor: HTMLElement) {
		tagRowId = row.id;
		tagDraft = [...(rows.rowTags[row.id] ?? [])];
		textTags = new Map();
		void readTextTags(row);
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
	let menuEl: HTMLElement | null = null;
	let pinEl: HTMLElement | null = $state(null);
	let menuAt = $state({ x: 0, y: 0 });
	let confirmDelete = $state(false);
	$effect(() => {
		if (!contextMenu.open) {
			menuRowId = null;
			confirmDelete = false;
		}
	});
	const statusField = $derived(view.fields.find((f) => isStatusField(f)));
	const assigned = $derived(view.fields.find((f) => f.id === TODO_ASSIGNED));
	const datesRepeat = $derived(
		editingField?.id === TODO_SCHEDULED || editingField?.id === TODO_DUE
	);
	const repeat = $derived(view.fields.find((f) => f.id === TODO_REPEAT));

	function rowMenu(rowId: string): CtxEntry[] {
		const row = rows.rows.find((r) => r.id === rowId);
		if (!row) return [];
		if (row.deleted_at)
			return [
				{ label: 'Open', icon: ArrowUpRight, action: () => onOpen?.(rowId) },
				{ label: 'Restore', icon: RotateCcw, action: () => rows.restoreRow(rowId) },
				{ divider: true },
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
			];
		const canEdit = cloudStatus.canEdit(row.source_id, row.rel_path, row.id);
		const isTodo = rows.tagSlugsFor(rowId).includes('todo');
		const status = statusField;
		const current = status ? statusOf(row, status) : '';
		const anchor = menuEl;
		const onToday = rows.todayToggle(row);
		const settable = rows.shown.filter(
			(f) =>
				rows.memberOf(row, f) &&
				!isStatusField(f) &&
				f.id !== TODO_ASSIGNED &&
				f.id !== TODO_REPEAT &&
				!isReadOnlyField(f) &&
				(f.type === 'tags' || !isDerived(f.type))
		);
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
						},
						{ divider: true as const }
					]
				: []),
			...(canEdit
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
			...(canEdit && anchor && settable.length
				? [
						{
							label: 'Set property',
							icon: TextCursorInput,
							children: settable.map((f) => ({
								label: fieldLabel(f),
								icon: getFieldIcon(f.type),
								action: () => {
									if (f.type === 'boolean') rows.toggle(row, f);
									else if (f.type === 'tags') tags(row, anchor);
									else edit(row, f, anchor);
								}
							}))
						}
					]
				: []),
			...(isTodo && canEdit && assigned && anchor
				? [
						{
							label: 'Assign to…',
							icon: UserRound,
							action: () => edit(row, assigned, anchor)
						}
					]
				: []),
			...(isTodo && canEdit && repeat
				? [
						{
							label: 'Repeat',
							icon: Repeat,
							children: repeatEntries(rawStatefulValue(row, repeat), repeatDay(row), (v) =>
								rows.writeCell(row, repeat, v)
							)
						}
					]
				: []),
			...(isTodo && status
				? [
						{
							label: 'Set status',
							icon: CircleDashed,
							children: statusOptions(status).map((o) => ({
								label: o.value,
								pill: o.color,
								checked: o.value === current,
								action: () => rows.writeCell(row, status, o.value)
							}))
						}
					]
				: []),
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
					},
			{ divider: true },
			confirmDelete
				? {
						label: 'Confirm delete',
						icon: Trash2,
						danger: true,
						action: () => rows.delete(rowId)
					}
				: { label: 'Delete', icon: Trash2, keepOpen: true, action: () => (confirmDelete = true) }
		];
	}

	export function menu(e: MouseEvent, rowId: string) {
		e.preventDefault();
		e.stopPropagation();
		menuRowId = rowId;
		menuAt = { x: e.clientX, y: e.clientY };
		menuEl = pinEl;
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

<span class="pin" bind:this={pinEl} style:left="{menuAt.x}px" style:top="{menuAt.y}px"></span>

{#if editingField && editingRow}
	{#if editingField.type === 'text'}
		<CellTextEditor
			bind:open={editOpen}
			anchor={editAnchor}
			value={editingValue == null ? '' : String(editingValue)}
			onCommit={(v) => editingRow && editingField && rows.writeCell(editingRow, editingField, v)}
		/>
	{:else}
		<CellEditor
			bind:open={editOpen}
			anchor={editAnchor}
			field={editingField}
			value={editingValue}
			sourceId={editingRow.source_id}
			relPath={editingRow.rel_path}
			docId={editingRow.id}
			day={repeatDay(editingRow)}
			repeat={repeat && rawStatefulValue(editingRow, repeat)}
			onRepeat={datesRepeat && repeat && rows.tagSlugsFor(editingRow.id).includes('todo')
				? (v) => editingRow && rows.writeCell(editingRow, repeat, v)
				: undefined}
			onChange={(v) => editingRow && editingField && rows.writeCell(editingRow, editingField, v)}
			onRenameOption={(oldV, newV) =>
				editingField && view.renameOption(editingField, oldV, newV).then(() => rows.load(true))}
		/>
	{/if}
{/if}

<TagMenu
	bind:open={tagMenuOpen}
	anchor={tagMenuAnchor}
	selectedIds={tagDraft.map((t) => t.id)}
	inText={textTags}
	onToggle={toggleTag}
	onCreate={createTag}
	onMutated={() => rows.load(true)}
/>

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

<style>
	.pin {
		position: fixed;
		width: 0;
		height: 0;
		pointer-events: none;
	}
</style>
