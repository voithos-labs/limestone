<script module lang="ts">
	import { contextMenu, type MenuItem } from '#lib/overlays.svelte.js';

	// a right-click on the page's empty space (outside `chrome`) opens the fab's menu
	export function fabContextMenu(
		e: MouseEvent,
		items: MenuItem[],
		onSelect: (value: string) => void,
		chrome: string
	) {
		const skip = `${chrome}, button, input, textarea, a, [contenteditable]`;
		if (!items.length || (e.target as Element).closest(skip)) return;
		e.preventDefault();
		contextMenu.show(
			e.clientX,
			e.clientY,
			items.map((it) => ({ label: it.label, icon: it.icon, action: () => onSelect(it.value) }))
		);
	}
</script>

<script lang="ts">
	import { Plus } from '@lucide/svelte';
	import Menu from '../ui/Menu.svelte';

	let {
		items,
		onSelect,
		el = $bindable(null)
	}: {
		items: MenuItem[];
		onSelect: (value: string) => void;
		el?: HTMLButtonElement | null;
	} = $props();

	let open = $state(false);
	const only = $derived(items.length === 1 ? items[0] : null);

	function onclick() {
		if (only) onSelect(only.value);
		else open = !open;
	}
</script>

<button class="new-fab" type="button" title={only?.label ?? 'New'} bind:this={el} {onclick}>
	<Plus size={18} strokeWidth={2} />
</button>

<Menu
	bind:open
	anchor={el}
	{items}
	onSelect={(v) => {
		open = false;
		onSelect(v);
	}}
	minWidth={160}
/>

<style>
	.new-fab {
		position: absolute;
		bottom: 24px;
		right: 24px;
		z-index: 5;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 34px;
		height: 34px;
		border: none;
		border-radius: 10px;
		background: var(--color-accent);
		color: var(--color-accent-contrast);
		cursor: pointer;
		box-shadow: var(--menu-shadow);
	}

	.new-fab:hover {
		filter: brightness(1.08);
	}

	.new-fab:focus-visible {
		box-shadow:
			0 0 0 1.5px var(--color-accent),
			inset 0 0 0 1.5px var(--color-surface);
	}
</style>
