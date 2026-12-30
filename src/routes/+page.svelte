<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { CloudAlert, CloudOff } from '@lucide/svelte';
	import { listen, type UnlistenFn } from '@tauri-apps/api/event';
	import { getCurrentWindow } from '@tauri-apps/api/window';
	import { getCurrentWebview } from '@tauri-apps/api/webview';
	import TopBar from '../components/shell/TopBar.svelte';
	import { flushAll } from '#lib/services/platform.js';
	import { applyMica, currentThemeBackdrop, currentThemeType } from '#lib/services/theme.svelte.js';
	import Session from '#lib/models/Session.svelte.js';
	import { TabState } from '#lib/models/EditorState.svelte.js';
	import Pane from '../components/shell/Pane.svelte';
	import Rail from '../components/shell/Rail.svelte';
	import { resolveWindowStyle } from '#lib/services/platform.js';
	import Palette from '../components/overlays/Palette.svelte';
	import TabSwitcher from '../components/overlays/TabSwitcher.svelte';
	import MoveConflictDialog from '../components/dialogs/MoveConflictDialog.svelte';
	import WelcomeDialog from '../components/dialogs/WelcomeDialog.svelte';
	import { addSourceRequest, settingsRequest } from '#lib/overlays.svelte.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import ContextMenu from '../components/overlays/ContextMenu.svelte';
	import { actionForKey, keyCapture } from '#lib/shortcuts.js';
	import { editorTakesKey } from '#lib/shortcuts.js';
	import { arrowKey, browserKey, escapeKey, inEditable, tabKey, trackFocus } from '#lib/focus.js';
	import { runStartupUpdateCheck, notePostUpdate } from '#lib/services/updater.svelte.js';
	import { toasts } from '#lib/overlays.svelte.js';
	import { startWatching, onSourceReconciled } from '#lib/models/Source.js';
	import { plan } from '#lib/services/plan.svelte.js';
	import { startCloudSync } from '#lib/services/cloud.js';
	import { openLinks } from '#lib/services/links.js';
	import { startNotifications } from '#lib/services/notifications.svelte.js';
	import MarkdownHandle from '#lib/models/MarkdownHandle.js';

	let session = $state<Session>();

	Session.init().then((s) => (session = s));

	function addSource() {
		addSourceRequest.open();
	}

	$effect(() => {
		if (addSourceRequest.pending) {
			untrack(() => session?.editors[0].focusTab({ kind: 'sources' }));
		}
	});

	$effect(() => {
		const section = settingsRequest.section;
		if (!section) return;
		const kind = section === 'account' || section === 'sources' ? section : 'settings';
		untrack(() => session?.editors[0].focusTab({ kind }));
	});

	const rail = $derived(session?.railed ?? false);
	let peek: boolean | 'held' | null = $state(null);

	$effect.pre(() => {
		void rail;
		const middle = (pane: Element) => {
			const { left, width } = pane.getBoundingClientRect();
			return left + width / 2;
		};
		const panes = [...document.querySelectorAll('.content-area')].map((el) => ({
			el,
			from: middle(el)
		}));
		void tick().then(() => {
			if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
			for (const { el, from } of panes) {
				const dx = from - middle(el);
				if (Math.abs(dx) < 1) continue;
				const slide = (part: Element | null, by: number) =>
					part?.animate([{ transform: `translateX(${by}px)` }, { transform: 'none' }], {
						duration: 80,
						easing: 'ease-out'
					});
				slide(el.firstElementChild, dx);
				if (el === panes[0].el) slide(el.querySelector('[data-still]'), -dx);
			}
		});
	});
	const isMac = $derived(
		resolveWindowStyle(session?.settings.get<string>('appearance.window_style') ?? null) === 'macos'
	);

	const signedOut = $derived(cloudStatus.expired && !cloudStatus.signedIn);
	const storageFull = $derived([...cloudStatus.sources.values()].some((s) => s.files === 'full'));

	$effect(() => {
		if (!signedOut) return;
		toasts.push('You were signed out. Your notes have stopped syncing.', {
			variant: 'info',
			icon: CloudOff,
			action: { label: 'Sign in', run: () => settingsRequest.open('account') }
		});
	});

	$effect(() => {
		if (!storageFull) return;
		toasts.push('Your cloud storage is full. New files are staying on this device.', {
			variant: 'info',
			icon: CloudAlert,
			action: { label: 'Manage storage', run: () => settingsRequest.open('account') }
		});
	});

	$effect(() => onSourceReconciled((id) => void MarkdownHandle.syncSource(id)));

	// watching for external changes
	let unlistenWatch: Promise<UnlistenFn> | undefined;
	$effect(() => {
		if (!session || unlistenWatch) return;
		const watch = () =>
			startWatching(session!.missingSources).catch((err) => {
				console.error('file watching failed to start', err);
				toasts.push("Limestone can't watch your notes for changes made in other apps.", {
					action: {
						label: 'Retry',
						run: () => {
							unlistenWatch = watch();
						}
					}
				});
				return () => {};
			});
		unlistenWatch = watch();
	});

	let updateChecked = false;
	$effect(() => {
		if (!session || updateChecked) return;
		updateChecked = true;
		void notePostUpdate();
		const auto = session.settings.get<boolean>('updates.auto_install') ?? false;
		const s = session;
		void runStartupUpdateCheck(auto, () => {
			const vt = s.getViewTab('settings');
			if (!vt.state) vt.state = {};
			vt.state.activeSection = 'general';
			s.editors[0]?.focusTab({ kind: 'settings' });
		});
	});

	$effect(() => {
		const percent = session?.settings.get<number>('appearance.ui_scale_percent');
		if (percent && percent > 0) getCurrentWebview().setZoom(percent / 100);
	});

	$effect(() => {
		if (!session) return;
		const s = session;
		s.activeTheme;
		untrack(() => void s.applyCurrentTheme());
	});

	$effect(() => {
		if (!session) return;
		const enabled = session.settings.get<boolean>('appearance.mica') ?? false;
		void applyMica(enabled, currentThemeType(), currentThemeBackdrop());
	});

	let micaTimer: ReturnType<typeof setTimeout> | null = null;
	function reapplyMica() {
		if (!session?.settings.get<boolean>('appearance.mica')) return;
		if (micaTimer) clearTimeout(micaTimer);
		micaTimer = setTimeout(
			() => void applyMica(true, currentThemeType(), currentThemeBackdrop()),
			150
		);
	}

	$effect(() => {
		const maxWidth = session?.settings.get<number>('appearance.max_page_width');
		if (maxWidth && maxWidth > 0) {
			document.documentElement.style.setProperty('--page-max-width', maxWidth + 'px');
		}
	});

	$effect(() => {
		const maxWidth = session?.settings.get<number>('appearance.max_view_width');
		if (maxWidth && maxWidth > 0) {
			document.documentElement.style.setProperty('--view-max-width', maxWidth + 'px');
		}
	});

	let persistTimer: ReturnType<typeof setTimeout> | null = null;
	let persistWake = $state(0);
	let persistQuiet = true;
	$effect(() => {
		if (!session) return;
		void persistWake;
		if (persistQuiet) {
			persistQuiet = false;
			$state.snapshot(session.toJSON());
			return;
		}
		if (persistTimer) return;
		persistTimer = setTimeout(() => {
			persistTimer = null;
			session!.persist().catch((e) => {
				console.error('persist failed', e);
				toasts.push("Your open tabs couldn't be saved, so they may not reopen next time.");
			});
			persistQuiet = true;
			persistWake++;
		}, 1000);
	});

	// todo: start collecting launch actionables here
	const reportedSkips = new Map<string, number>();
	function reportScanSkips(sourceId: string, count: number) {
		if (count === (reportedSkips.get(sourceId) ?? 0)) return;
		reportedSkips.set(sourceId, count);
		if (count === 0) return;
		toasts.push(
			count === 1
				? "1 file isn't showing: its name has characters Limestone can't read. Rename it in your file manager to bring it back."
				: `${count} files aren't showing: their names have characters Limestone can't read. Rename them in your file manager to bring them back.`,
			{ timeout: 10000 }
		);
	}

	onMount(() => startNotifications());
	onMount(() => void plan.start().catch((e) => console.error('could not open the plan', e)));
	onMount(() => startCloudSync());

	$effect(() => {
		const s = session;
		if (s) return untrack(() => openLinks(s));
	});

	onMount(() => {
		const win = getCurrentWindow();
		const unlisten = win.onCloseRequested(async (e) => {
			e.preventDefault();
			if (persistTimer) clearTimeout(persistTimer);
			try {
				await Promise.all([flushAll(), session?.persist()]);
			} catch (err) {
				console.error('flush on close failed', err);
			}
			await win.destroy();
		});
		// startup scan
		const unlistenScan = listen<{ source_id: string; skipped: number }>('source-reconciled', (e) =>
			reportScanSkips(e.payload.source_id, e.payload.skipped)
		);
		return () => {
			unlisten.then((f) => f());
			unlistenScan.then((f) => f());
			unlistenWatch?.then((f) => f());
		};
	});

	function onKeydown(e: KeyboardEvent) {
		window.removeEventListener('keydown', onUnclaimedKey);
		window.addEventListener('keydown', onUnclaimedKey);
		if (!session || e.repeat || e.defaultPrevented || keyCapture.active) return;
		// Before the lookup: this handler captures, so anything it takes never reaches the
		// document, even a shortcut the reader has bound to an app action.
		if (editorTakesKey(e)) return;
		const action = actionForKey(e, session.settings);
		if (!action || (action.when && !action.when(session))) return;
		e.preventDefault();
		e.stopPropagation();
		void action.run(session);
	}

	const SCROLL_STEP = 48;

	function activeScroller(): HTMLElement | null {
		const area = document.querySelector('.content-area.active');
		if (!area) return null;
		const r = area.getBoundingClientRect();
		let el = document.elementFromPoint(
			r.left + r.width / 2,
			r.top + r.height / 2
		) as HTMLElement | null;
		while (el && el !== document.body) {
			if (area.contains(el)) {
				const oy = getComputedStyle(el).overflowY;
				if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight - el.clientHeight > 1) return el;
			}
			el = el.parentElement;
		}
		return null;
	}

	function onUnclaimedKey(e: KeyboardEvent) {
		if (e.defaultPrevented || keyCapture.active) return;
		if (tabKey(e) || arrowKey(e) || escapeKey(e) || browserKey(e, isMac)) e.preventDefault();
		else onArrowScroll(e);
	}

	onMount(trackFocus);
	onMount(() => () => window.removeEventListener('keydown', onUnclaimedKey));

	function onArrowScroll(e: KeyboardEvent) {
		if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
		if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
		if (inEditable(e)) return;
		if (document.querySelector('[role="menu"], [role="listbox"], [role="dialog"], .overlay'))
			return;
		const scroller = activeScroller();
		if (!scroller) return;
		e.preventDefault();
		scroller.scrollBy({ top: e.key === 'ArrowDown' ? SCROLL_STEP : -SCROLL_STEP });
	}

	// An empty strip is never a blank window: Home takes the place, on first launch and when
	// the last tab closes.
	$effect(() => {
		if (!session) return;
		session.settlePlaces();
		for (const ed of session.editors) {
			const railHome = ed === session.editors[0];
			if (ed.strip.length === 0 && !railHome) {
				session.closeEditor(ed);
				return;
			}
			const f = ed.focused;
			const valid =
				f?.kind === 'settings' ||
				f?.kind === 'account' ||
				f?.kind === 'sources' ||
				(f?.kind === 'tab' && ed.tabs.some((t) => t.id === f.id));
			if (!valid) {
				if (railHome) ed.showPlace(TabState.forHome());
				else ed.focusTab({ kind: 'tab', id: ed.strip[0].id });
			}
		}
	});

	function onSeamMove(e: PointerEvent) {
		const seam = e.currentTarget as HTMLElement;
		if (!session || !seam.hasPointerCapture(e.pointerId)) return;
		const r = seam.parentElement!.getBoundingClientRect();
		const ratio = Math.min(0.75, Math.max(0.25, (e.clientX - r.left) / r.width));
		session.editors[0].flex = ratio;
		session.editors[1].flex = 1 - ratio;
	}

	function resetSeam() {
		for (const ed of session?.editors ?? []) ed.flex = 1;
	}
</script>

<svelte:window onkeydowncapture={onKeydown} onfocus={reapplyMica} onresize={reapplyMica} />

{#if session}
	{@const [first, second] = session.editors}
	<div
		class="app-layout"
		class:railed={rail}
		class:held={peek === 'held'}
		class:peek={peek === true}
		class:unpeek={peek === false}
		class:mac={isMac}
		style:--pane-cols={second
			? session.editors.map((e) => `minmax(0, ${e.flex}fr)`).join(' ')
			: '1fr'}
	>
		<Rail {session} grip={rail && !isMac} bind:peek />
		<TopBar {session} />
		<div class="panes">
			{#each session.editors as editor (editor)}
				<Pane {editor} {session} />
			{/each}
			{#if second}
				<div
					class="seam"
					style:left="{(first.flex / (first.flex + second.flex)) * 100}%"
					onpointerdown={(e) => {
						e.preventDefault();
						e.currentTarget.setPointerCapture(e.pointerId);
					}}
					onpointermove={onSeamMove}
					ondblclick={resetSeam}
					role="separator"
					aria-orientation="vertical"
				></div>
			{/if}
		</div>
	</div>
	<ContextMenu />
	<Palette {session} onAddSource={addSource} />
	<TabSwitcher />
	<MoveConflictDialog {session} />
	<WelcomeDialog {session} />
{/if}

<style>
	.app-layout {
		--rail-width: 48px;
		--peek-time: 0ms;
		display: grid;
		grid-template-columns: 0 minmax(0, 1fr);
		grid-template-rows: auto minmax(0, 1fr);
		height: 100vh;
		background: transparent;
	}

	.app-layout.railed {
		grid-template-columns: var(--rail-width) minmax(0, 1fr);
		--pane-inset-left: 0px;
	}

	.app-layout:not(.railed) :global(.content-area:first-of-type) {
		--rail-gap: 36px;
	}

	@media (prefers-reduced-motion: no-preference) {
		.app-layout {
			--peek-time: 80ms;
		}
	}

	.app-layout:not(.mac) :global(.content-area.leads:first-of-type) {
		--tucked-radius: 0 8px 8px 8px;
	}

	.app-layout:not(.mac) :global(.strip:first-child .tab.active:first-child::before) {
		transition: opacity var(--peek-time) ease-out;
	}

	.app-layout:is(.peek, .held):not(.mac)
		:global(.strip:first-child .tab.active:first-child::before) {
		opacity: 0;
	}

	.app-layout.held :global(.content-area:first-of-type) {
		clip-path: inset(
			0 0 0 calc(var(--rail-width) - 12px) round var(--tucked-radius, var(--pane-radius))
		);
	}

	.app-layout.peek :global(.content-area:first-of-type) {
		animation: tuck var(--peek-time) ease-out both;
	}

	.app-layout.unpeek :global(.content-area:first-of-type) {
		animation: untuck var(--peek-time) ease-out;
	}

	@keyframes tuck {
		from {
			clip-path: inset(0 round var(--pane-radius));
		}
		to {
			clip-path: inset(
				0 0 0 calc(var(--rail-width) - 12px) round var(--tucked-radius, var(--pane-radius))
			);
		}
	}

	@keyframes untuck {
		from {
			clip-path: inset(
				0 0 0 calc(var(--rail-width) - 12px) round var(--tucked-radius, var(--pane-radius))
			);
		}
		to {
			clip-path: inset(0 round var(--pane-radius));
		}
	}

	.app-layout > :global(.rail) {
		grid-column: 1;
		grid-row: 1 / 3;
	}

	.app-layout > :global(.nav-bar) {
		grid-column: 2;
		grid-row: 1;
	}

	.app-layout > .panes {
		grid-column: 2;
		grid-row: 2;
	}

	.app-layout.mac > :global(.rail) {
		grid-row: 2;
	}

	.app-layout.mac > :global(.nav-bar) {
		grid-column: 1 / 3;
	}

	.panes {
		position: relative;
		display: grid;
		grid-template-columns: var(--pane-cols);
		grid-template-rows: minmax(0, 1fr);
		min-height: 0;
	}

	.seam {
		position: absolute;
		top: 0;
		bottom: 12px;
		width: 8px;
		transform: translateX(-50%);
		cursor: col-resize;
	}
</style>
