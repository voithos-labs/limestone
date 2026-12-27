<script lang="ts">
	import type { ViewField } from '#lib/models/View.svelte.js';
	import SelectOptionEditor from './SelectOptionEditor.svelte';
	import PersonEditor from './PersonEditor.svelte';
	import RepeatEditor from './RepeatEditor.svelte';
	import FolderValueEditor from './FolderValueEditor.svelte';
	import FilterValueEditor from '../FilterValueEditor.svelte';

	let {
		open = $bindable(false),
		anchor,
		field,
		value,
		sourceId,
		relPath,
		docId,
		title,
		day,
		repeat,
		onRepeat,
		onChange,
		onRenameOption
	}: {
		open: boolean;
		anchor: HTMLElement | null;
		field: ViewField;
		value: unknown;
		sourceId?: string;
		relPath?: string;
		docId?: string;
		title?: string;
		day?: string;
		repeat?: unknown;
		onRepeat?: (value: string | null) => void;
		onChange: (value: unknown, folderDir?: string) => void;
		onRenameOption?: (oldValue: string, newValue: string | null) => void;
	} = $props();

	const isDate = $derived(
		field.type === 'date' || field.type === 'created_at' || field.type === 'updated_at'
	);
</script>

{#if field.type === 'select' || field.type === 'multiselect'}
	<SelectOptionEditor
		bind:open
		{anchor}
		{field}
		{value}
		multiple={field.type === 'multiselect'}
		onChange={(v) => onChange(v)}
		onRenameOption={(oldV, newV) => onRenameOption?.(oldV, newV)}
	/>
{:else if field.type === 'person'}
	<PersonEditor bind:open {anchor} {field} {value} {sourceId} {relPath} {docId} {onChange} />
{:else if field.type === 'repeat'}
	<RepeatEditor bind:open {anchor} {value} {day} {onChange} />
{:else if field.type === 'folder'}
	<FolderValueEditor
		bind:open
		{anchor}
		value={typeof value === 'string' ? value : null}
		{sourceId}
		manage
		moves
		onChange={(id, dir) => {
			onChange(id, dir);
			open = false;
		}}
	/>
{:else}
	<FilterValueEditor
		bind:open
		{anchor}
		{field}
		{value}
		{title}
		{repeat}
		{onRepeat}
		onChange={(v) => {
			onChange(v);
			if (!isDate) open = false;
		}}
	/>
{/if}
