<script lang="ts">
	import type { Component } from 'svelte';
	import type { ViewField } from '#lib/models/View.svelte.js';
	import { SquareCheck, Square } from '@lucide/svelte';
	import Menu from '../ui/Menu.svelte';
	import TagMenu from './editors/TagMenu.svelte';
	import InputPopover from '../ui/InputPopover.svelte';
	import FolderValueEditor from './editors/FolderValueEditor.svelte';
	import PersonEditor from './editors/PersonEditor.svelte';
	import DateValueEditor from './editors/DateValueEditor.svelte';

	interface MenuItem {
		value: string;
		label: string;
		icon?: Component;
	}

	let {
		open = $bindable(false),
		anchor,
		field,
		value,
		op = '',
		sourceId,
		title,
		repeat,
		onRepeat,
		onChange
	}: {
		open: boolean;
		anchor: HTMLElement | null;
		field: ViewField;
		value: unknown;
		op?: string;
		title?: string;
		repeat?: unknown;
		onRepeat?: (value: string | null) => void;
		sourceId?: string;
		onChange: (newValue: unknown) => void;
	} = $props();

	const opValue = $derived(op);

	function toggleValue(v: string) {
		const arr = Array.isArray(value) ? [...(value as string[])] : [];
		const i = arr.indexOf(v);
		if (i >= 0) arr.splice(i, 1);
		else arr.push(v);
		onChange(arr);
	}

	const optionItems: MenuItem[] = $derived.by(() => {
		const opts = (field.config?.options ?? []) as Array<{ value: string; label?: string }>;
		return opts.map((o) => ({ value: o.value, label: o.label ?? o.value }));
	});

	const booleanItems: MenuItem[] = [
		{ value: 'true', label: 'Checked', icon: SquareCheck },
		{ value: 'false', label: 'Unchecked', icon: Square }
	];

	function asString(v: unknown): string {
		if (v === null || v === undefined) return '';
		return String(v);
	}

	function inputType(): 'text' | 'number' {
		if (field.type === 'number') return 'number';
		return 'text';
	}

	function commitInput(s: string) {
		if (field.type === 'number') {
			if (s.trim() === '') {
				onChange(null);
				return;
			}
			const n = Number(s);
			onChange(Number.isFinite(n) ? n : null);
		} else {
			onChange(s);
		}
	}

	function toggleTag(id: string) {
		const arr = Array.isArray(value) ? [...(value as string[])] : [];
		const i = arr.indexOf(id);
		if (i >= 0) arr.splice(i, 1);
		else arr.push(id);
		onChange(arr);
	}
</script>

{#if field.type === 'date' || field.type === 'created_at' || field.type === 'updated_at'}
	<DateValueEditor
		bind:open
		{anchor}
		{value}
		mode="date"
		relative
		{title}
		{repeat}
		{onRepeat}
		clearable={field.type === 'date' || opValue !== ''}
		onChange={(v) => onChange(v)}
	/>
{:else if field.type === 'text' || field.type === 'title' || field.type === 'number' || (field.type === 'folder' && opValue !== 'in' && opValue !== 'not_in' && opValue !== 'is')}
	<InputPopover
		bind:open
		{anchor}
		value={asString(value)}
		inputType={inputType()}
		onChange={commitInput}
	/>
{:else if field.type === 'person'}
	<PersonEditor bind:open {anchor} {field} {value} filter {onChange} />
{:else if field.type === 'boolean'}
	<Menu
		bind:open
		{anchor}
		items={booleanItems}
		selected={value === true ? 'true' : value === false ? 'false' : undefined}
		onSelect={(v) => onChange(v === 'true')}
		minWidth={120}
	/>
{:else if opValue === 'any_of' || opValue === 'has_all'}
	<Menu
		bind:open
		{anchor}
		items={optionItems}
		multiple
		selectedValues={Array.isArray(value) ? (value as string[]) : []}
		onSelect={toggleValue}
		searchable={optionItems.length > 7}
	/>
{:else if field.type === 'select' || field.type === 'multiselect'}
	<Menu
		bind:open
		{anchor}
		items={optionItems}
		selected={typeof value === 'string' ? value : undefined}
		onSelect={(v) => onChange(v)}
		searchable={optionItems.length > 7}
	/>
{:else if field.type === 'tags'}
	<TagMenu
		bind:open
		{anchor}
		selectedIds={Array.isArray(value) ? (value as string[]) : []}
		onToggle={(t) => toggleTag(t.id)}
	/>
{:else if field.type === 'folder'}
	<FolderValueEditor
		bind:open
		{anchor}
		value={typeof value === 'string' ? value : null}
		{sourceId}
		manage
		onChange={(v) => onChange(v)}
	/>
{:else}
	<InputPopover
		bind:open
		{anchor}
		value={asString(value)}
		inputType="text"
		onChange={commitInput}
	/>
{/if}
