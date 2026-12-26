<script lang="ts">
	import { byKeyboard, focusItem, typing } from '#lib/focus.js';
	import { onMount, tick } from 'svelte';
	import FeedCard from './FeedCard.svelte';
	import type EditorState from '#lib/models/EditorState.svelte.js';
	import type { TabState } from '#lib/models/EditorState.svelte.js';
	import type { SettingsState } from '#lib/models/Settings.svelte.js';
	import type { MemberRow } from '#lib/models/View.svelte.js';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';
	import Doc, { type AnyDoc } from '#lib/models/Doc.js';
	import { flushAll } from '#lib/services/platform.js';

	let {
		tab,
		editor,
		settings,
		moveable = false,
		onOpen,
		onChanged
	}: {
		tab?: TabState;
		editor: EditorState;
		settings: SettingsState;
		moveable?: boolean;
		onOpen: (rowId: string, how?: boolean | 'side') => void;
		onChanged: () => void;
	} = $props();

	let shown: { doc: AnyDoc; instant: boolean } | null = $state.raw(null);
	let active = $state(false);
	let markEl: HTMLElement | null = $state(null);
	let clicked: HTMLElement | null = null;

	export function open(doc: AnyDoc, instant = false) {
		shown = { doc, instant };
		active = true;
		if (tab) tab.state.open_doc = doc.id;
	}

	export function close() {
		if (!active) return;
		active = false;
		if (tab) tab.state.open_doc = undefined;
		void flushAll().then(onChanged);
	}

	export const isOpen = () => active;

	function origin(): HTMLElement | null {
		const id = shown?.doc.id;
		if (!id) return null;
		if (clicked?.isConnected && clicked.dataset.id === id) return clicked;
		const page = markEl?.parentElement;
		return page?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) ?? null;
	}

	onMount(() => {
		const id = tab?.state.open_doc as string | undefined;
		if (!id) return;
		let left = false;
		Doc.load(id)
			.then((doc) => {
				if (!left && !shown && doc instanceof MarkdownHandle && !doc.deletedAt) open(doc, true);
			})
			.catch(() => {
				if (tab) tab.state.open_doc = undefined;
			});
		return () => (left = true);
	});
</script>

<svelte:window
	onclickcapture={(e) => (clicked = (e.target as Element).closest<HTMLElement>('[data-id]'))}
/>

<span hidden bind:this={markEl}></span>

{#if shown}
	{@const note = shown}
	{#key note}
		<FeedCard
			row={{ id: note.doc.id, title: note.doc.title } as MemberRow}
			date=""
			warm={Promise.resolve(note.doc)}
			{moveable}
			{editor}
			{settings}
			{active}
			onActivate={() => {}}
			onClose={close}
			{onOpen}
			{onChanged}
			ghost={{
				origin,
				instant: note.instant,
				onDone: () => {
					if (shown !== note) return;
					const from = origin();
					shown = null;
					if (byKeyboard()) void tick().then(() => !typing() && focusItem(from));
				}
			}}
		/>
	{/key}
{/if}
