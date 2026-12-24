<script lang="ts">
	import Menu from '../../ui/Menu.svelte';
	import { repeatMenu } from '#lib/views/repeatMenu.svelte.js';

	let {
		open = $bindable(false),
		anchor,
		value,
		day,
		placement = 'bottom',
		onChange
	}: {
		open: boolean;
		anchor: HTMLElement | null;
		value: unknown;
		day?: string;
		placement?: 'bottom' | 'right';
		onChange: (value: string | null) => void;
	} = $props();

	const menu = $derived(repeatMenu(value, day, (v) => onChange(v)));
</script>

<Menu
	bind:open
	{anchor}
	{placement}
	items={menu.items}
	selected={menu.selected}
	onSelect={menu.pick}
	minWidth={190}
/>
