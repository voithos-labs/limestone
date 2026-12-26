import { tick } from 'svelte';
import { openHow, type RowOpen } from '#lib/views/FaceRows.svelte.js';

const FLOATING = '.menu, .pop, .overlay, .ctx-menu, [role="dialog"]';
// `.editor` is aragonite's own class, not a promised API, but it earns its place: focus can
// rest on the editor root, which is neither a form field nor contenteditable, and without it
// arrow keys would scroll the page while the reader is only moving the caret. `#lib/shortcuts`
// depends on it too.
const EDITABLE = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], .editor';
const CONTROL = 'button:not(:disabled), a[href], [role="button"], input, select, textarea';
const ADDS = '.new, .new-card, .new-row, .slot';
const TABBABLE = `:is(${CONTROL}, [tabindex="0"]):not([tabindex="-1"])`;

let keyboard = false;
let trail: (HTMLElement | null)[] = [];
let floated = false;
let dialogs = 0;
let lastItem: HTMLElement | null = null;
let lastGroup: HTMLElement | null = null;
let lastIndex = 0;

export function byKeyboard(): boolean {
	return keyboard;
}

export function typing(): boolean {
	const a = focusedElement();
	return !!a && (a.matches('input, textarea, select') || a.isContentEditable);
}

export function floatingOpen(): boolean {
	return floated || !!document.querySelector(FLOATING);
}

function isEditable(el: Element | null | undefined): boolean {
	return !!el?.closest(EDITABLE);
}

export function inEditable(e: KeyboardEvent): boolean {
	return isEditable(e.target as Element | null) || isEditable(document.activeElement);
}

function shown(el: HTMLElement): boolean {
	return el.getClientRects().length > 0;
}

function focusedElement(): HTMLElement | null {
	const a = document.activeElement as HTMLElement | null;
	return a === document.body || a === document.documentElement ? null : a;
}

function groupOf(el: Element | null): HTMLElement | null {
	return el?.closest<HTMLElement>('[data-arrows]') ?? null;
}

function itemsOf(group: HTMLElement): HTMLElement[] {
	return Array.from(group.querySelectorAll<HTMLElement>(group.dataset.arrows!)).filter(
		(el) => groupOf(el) === group && shown(el)
	);
}

function itemOf(el: Element, group: HTMLElement): HTMLElement | null {
	const item = el.closest<HTMLElement>(group.dataset.arrows!);
	return item && group.contains(item) ? item : null;
}

export function focusItem(el: HTMLElement | null | undefined): boolean {
	if (!el) return false;
	el.focus({ preventScroll: true });
	el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	return true;
}

function remember(target: HTMLElement) {
	const group = groupOf(target);
	const item = group && itemOf(target, group);
	if (!group || !item || group.matches('[role="toolbar"]')) return;
	lastItem = item;
	lastGroup = group;
	lastIndex = itemsOf(group).indexOf(item);
}

function contentItems(pane: Element): HTMLElement[] {
	return Array.from(
		pane.querySelectorAll<HTMLElement>('[data-arrows]:not([role="toolbar"])')
	).flatMap(itemsOf);
}

function overlap(a1: number, a2: number, b1: number, b2: number): boolean {
	return Math.min(a2, b2) - Math.max(a1, b1) > 1;
}

function neighbour(from: HTMLElement, items: HTMLElement[], key: string): HTMLElement | null {
	const a = from.getBoundingClientRect();
	const vertical = key === 'ArrowUp' || key === 'ArrowDown';
	const forward = key === 'ArrowDown' || key === 'ArrowRight';
	let best: HTMLElement | null = null;
	let bestScore: [number, number] = [Infinity, Infinity];
	for (const el of items) {
		if (el === from || el.contains(from)) continue;
		const b = el.getBoundingClientRect();
		const gap = vertical
			? forward
				? b.top - a.bottom
				: a.top - b.bottom
			: forward
				? b.left - a.right
				: a.left - b.right;
		if (gap < -2) continue;
		if (vertical && !overlap(a.left, a.right, b.left, b.right)) continue;
		const drift = vertical ? Math.abs(b.left - a.left) : Math.abs(b.top - a.top);
		const near = Math.round(gap / 4);
		if (near < bestScore[0] || (near === bestScore[0] && drift < bestScore[1])) {
			best = el;
			bestScore = [near, drift];
		}
	}
	return best;
}

function beside(from: HTMLElement, group: HTMLElement, pane: Element, forward: boolean) {
	const own = group.getBoundingClientRect();
	const a = from.getBoundingClientRect();
	const top = Math.max(a.top, 0);
	const bottom = Math.max(top, Math.min(a.bottom, window.innerHeight));
	let best: HTMLElement | null = null;
	let bestScore: [number, number] = [Infinity, Infinity];
	for (const el of contentItems(pane)) {
		const side = groupOf(el)!.getBoundingClientRect();
		if (forward ? side.left < own.right - 2 : side.right > own.left + 2) continue;
		const b = el.getBoundingClientRect();
		const away = Math.max(0, b.top - bottom, top - b.bottom);
		const drift = Math.abs(b.top - top);
		if (away < bestScore[0] || (away === bestScore[0] && drift < bestScore[1])) {
			best = el;
			bestScore = [away, drift];
		}
	}
	return best;
}

function step(e: KeyboardEvent, group: HTMLElement, from: HTMLElement): boolean {
	const item = itemOf(from, group);
	const pane = group.closest('.content-area');
	const across = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
	const own = itemsOf(group);

	if (e.key === 'Home') return focusItem(own[0]);
	if (e.key === 'End') return focusItem(own.filter((el) => !el.matches(ADDS)).pop() ?? own[0]);

	if (across && item?.matches('.row')) {
		const controls = Array.from(item.querySelectorAll<HTMLElement>(CONTROL)).filter(shown);
		const at = controls.indexOf(from) + (e.key === 'ArrowRight' ? 1 : -1);
		if (at === -1) return focusItem(item);
		if (controls[at]) return focusItem(controls[at]);
	}

	const all = pane ? contentItems(pane) : own;
	const next =
		neighbour(item ?? from, across ? own : all, e.key) ??
		(across && pane ? beside(item ?? from, group, pane, e.key === 'ArrowRight') : null);
	if (next) return focusItem(next);
	if (!item || !pane || item.closest('[data-col]')) return false;
	const i = own.indexOf(item);
	if (across && item.matches('.row')) return false;
	if (across) return focusItem(own[i + (e.key === 'ArrowRight' ? 1 : -1)]);
	const last = own[own.length - 1];
	const below =
		e.key === 'ArrowDown' &&
		last.getBoundingClientRect().top >= item.getBoundingClientRect().bottom - 2;
	return below && focusItem(last);
}

function enterPage(e: KeyboardEvent): boolean {
	if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return false;
	const pane = document.querySelector('.content-area.active');
	if (!pane) return false;
	if (lastGroup && pane.contains(lastGroup)) {
		if (lastItem?.isConnected) {
			const r = lastItem.getBoundingClientRect();
			if (r.height && r.bottom > 0 && r.top < window.innerHeight) return focusItem(lastItem);
		} else {
			const items = itemsOf(lastGroup);
			if (items.length) return focusItem(items[Math.min(Math.max(lastIndex, 0), items.length - 1)]);
		}
	}
	const items = contentItems(pane);
	if (e.key === 'ArrowUp') return focusItem(items[items.length - 1]);
	const top = Math.min(...items.map((el) => el.getBoundingClientRect().top));
	return focusItem(items.find((el) => el.getBoundingClientRect().top < top + 4));
}

export function itemKey(
	e: KeyboardEvent,
	open: (how: RowOpen) => void,
	toggle?: (() => unknown) | null | false
): void {
	if (e.target !== e.currentTarget || e.defaultPrevented || e.isComposing || floatingOpen()) return;
	if (e.key === 'Enter') open(openHow(e));
	else if (e.key === ' ' && toggle) toggle();
	else return;
	e.preventDefault();
}

const MOVES = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

export function arrowKey(e: KeyboardEvent): boolean {
	if (!MOVES.has(e.key) || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
	if (inEditable(e) || floatingOpen()) return false;
	const from = focusedElement();
	const group = groupOf(from);
	if (from && group) return step(e, group, from);
	if (from?.matches(`${CONTROL}, [role="menuitem"], [tabindex="0"]`)) return false;
	return enterPage(e);
}

export function edgeColumn(e: KeyboardEvent, root: Element | null | undefined): number | null {
	const up = e.key === 'ArrowUp';
	if ((!up && e.key !== 'ArrowDown') || e.defaultPrevented || e.isComposing) return null;
	if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return null;
	const menus = document.querySelectorAll('.md-menu:not(.selection-toolbar)');
	if (!up && [...menus].some((m) => m.getClientRects().length)) return null;
	const blocks = root?.querySelectorAll<HTMLElement>('.block-list [contenteditable="true"]');
	const edge = blocks?.[up ? 0 : blocks.length - 1];
	const caret = getSelection();
	if (!up && !edge?.matches('.text-editable-block')) return null;
	if (!up && edge?.closest('.details-block, .admonition')) return null;
	if (!caret?.isCollapsed || !edge?.contains(caret.anchorNode)) return null;
	const rest = document.createRange();
	rest.selectNodeContents(edge);
	if (up) rest.setEnd(caret.anchorNode!, caret.anchorOffset);
	else rest.setStart(caret.anchorNode!, caret.anchorOffset);
	const lines = rest.getClientRects();
	if (lines.length && lines[lines.length - 1].top >= lines[0].bottom - 2) return null;
	return rest.toString().length;
}

function barItems(bar: HTMLElement): HTMLElement[] {
	const spots = itemsOf(bar).map((el) => ({ el, at: el.getBoundingClientRect() }));
	return spots
		.sort((a, b) =>
			a.at.bottom <= b.at.top ? -1 : b.at.bottom <= a.at.top ? 1 : a.at.left - b.at.left
		)
		.map((s) => s.el);
}

export function enterBar(bar: HTMLElement | null): boolean {
	return !!bar && focusItem(barItems(bar)[0]);
}

export function barKey(e: KeyboardEvent, leave: (up: boolean) => void): void {
	if (!MOVES.has(e.key) || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
	if (e.defaultPrevented || typing() || document.querySelector('.menu, .pop, .ctx-menu')) return;
	const bar = e.currentTarget as HTMLElement;
	const item = itemOf(e.target as Element, bar);
	if (!item) return;
	e.preventDefault();
	const items = barItems(bar);
	const i = items.indexOf(item);
	if (e.key === 'Home') focusItem(items[0]);
	else if (e.key === 'End') focusItem(items[items.length - 1]);
	else if (e.key === 'ArrowLeft') focusItem(items[i - 1]);
	else if (e.key === 'ArrowRight') focusItem(items[i + 1]);
	else if (!focusItem(neighbour(item, items, e.key))) leave(e.key === 'ArrowUp');
}

export function escapeKey(e: KeyboardEvent): boolean {
	if (e.key !== 'Escape' || e.isComposing || floatingOpen()) return false;
	const from = focusedElement();
	if (!from) return false;
	const note = from.closest('.editor');
	if (note) {
		if (from.closest('.editor-header')) return false;
		from.blur();
		return true;
	}
	if (isEditable(from)) return false;
	const group = groupOf(from);
	if (!group) return false;
	const item = itemOf(from, group);
	if (item && item !== from) return focusItem(item);
	from.blur();
	return true;
}

function hold(item: HTMLElement) {
	const inner = `${CONTROL}, [tabindex="0"], [contenteditable="true"]`;
	for (const el of item.querySelectorAll<HTMLElement>(inner)) {
		if (el.tabIndex < 0) continue;
		el.dataset.held = el.getAttribute('tabindex') ?? '';
		el.tabIndex = -1;
	}
}

function release(root: ParentNode) {
	for (const el of root.querySelectorAll<HTMLElement>('[data-held]')) {
		if (el.dataset.held) el.setAttribute('tabindex', el.dataset.held);
		else el.removeAttribute('tabindex');
		delete el.dataset.held;
	}
}

function setStops(root: ParentNode) {
	release(root);
	for (const group of root.querySelectorAll<HTMLElement>('[data-arrows]')) {
		const items = itemsOf(group);
		const stop =
			items.find((el) => el.contains(document.activeElement)) ??
			items.find((el) => el === lastItem) ??
			items.find((el) => el.matches('.active, .on')) ??
			items[0];
		for (const el of items) {
			const at = el === stop ? 0 : -1;
			if (el.tabIndex !== at) el.tabIndex = at;
			if (el === document.activeElement || !el.contains(document.activeElement)) hold(el);
		}
	}
}

export function tabKey(e: KeyboardEvent): boolean {
	if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return false;
	setStops(document);
	const modals = document.querySelectorAll<HTMLElement>('[aria-modal="true"]');
	const modal = modals[modals.length - 1];
	const from = focusedElement();
	if (!modal || from?.closest('.menu, .pop, .ctx-menu')) return false;
	const stops = Array.from(modal.querySelectorAll<HTMLElement>(TABBABLE)).filter(
		(el) => shown(el) && !el.matches(':disabled') && !el.closest('[inert]')
	);
	if (!stops.length) return true;
	const first = stops[0];
	const last = stops[stops.length - 1];
	if (from && modal.contains(from) && from !== modal) {
		if (from.closest('.editor') && !from.closest('.editor-header')) return false;
		if (from !== (e.shiftKey ? first : last)) return false;
	}
	(e.shiftKey ? last : first).focus();
	return true;
}

export function returnFocus(node: HTMLElement) {
	const before = trail.filter((el) => !el || !node.contains(el));
	return {
		destroy() {
			if (!keyboard) return;
			void tick().then(() => {
				const from = before.find((el) => !el || el.isConnected);
				if (!from || focusedElement()) return;
				if (from.closest('.content-area:not(.active)')) return;
				from.focus({ preventScroll: true });
			});
		}
	};
}

export function modal(node: HTMLElement) {
	node.setAttribute('aria-modal', 'true');
	const heading = node.querySelector('h3');
	if (heading && !node.hasAttribute('aria-label')) {
		heading.id ||= `dialog-title-${++dialogs}`;
		node.setAttribute('aria-labelledby', heading.id);
	}
	if (!node.contains(document.activeElement)) node.focus();
	return returnFocus(node);
}

const BROWSER_KEYS = new Set([
	...['d', 'f', 'g', 'h', 'j', 'n', 'o', 'p', 's', 't', 'u', 'w'],
	...['+', '=', '-', '0']
]);
const BROWSER_FN_KEYS = new Set(['F3', 'F7']);

export function browserKey(e: KeyboardEvent, isMac: boolean): boolean {
	if (BROWSER_FN_KEYS.has(e.key)) return true;
	if (e.altKey) return !isMac && (e.key === 'ArrowLeft' || e.key === 'ArrowRight');
	if (!(isMac ? e.metaKey : e.ctrlKey)) return false;
	const key = e.key.toLowerCase();
	if (e.shiftKey && key === 'j') return false;
	return BROWSER_KEYS.has(key);
}

function visit(el: HTMLElement | null) {
	trail = [el, ...trail].slice(0, 8);
}

export function trackFocus(): () => void {
	const onKey = () => {
		keyboard = true;
		floated = !!document.querySelector(FLOATING);
	};
	const onPointer = () => (keyboard = false);
	const onIn = (e: FocusEvent) => {
		const t = e.target as HTMLElement;
		remember(t);
		visit(t);
	};
	const onOut = (e: FocusEvent) => {
		if (e.relatedTarget || !document.hasFocus()) return;
		queueMicrotask(() => {
			if ((e.target as Node).isConnected && !focusedElement()) visit(null);
		});
	};
	window.addEventListener('keydown', onKey, true);
	window.addEventListener('pointerdown', onPointer, true);
	window.addEventListener('focusin', onIn);
	window.addEventListener('focusout', onOut);
	return () => {
		window.removeEventListener('keydown', onKey, true);
		window.removeEventListener('pointerdown', onPointer, true);
		window.removeEventListener('focusin', onIn);
		window.removeEventListener('focusout', onOut);
	};
}
