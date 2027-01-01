import type { Component, Snippet } from 'svelte';
import { on } from 'svelte/events';
import type EditorState from '#lib/models/EditorState.svelte.js';
import type { FocusTarget } from '#lib/models/EditorState.svelte.js';

export interface ToastAction {
	label: string;
	run: () => void;
}

export type ToastVariant = 'error' | 'update' | 'info';

export interface Toast {
	id: number;
	message: string;
	action?: ToastAction;
	variant: ToastVariant;
	passing: boolean;
	icon?: Component;
	person?: { id: string; name: string | null } | null;
}

export type MarkKind = 'source' | 'project' | 'folder' | 'tag' | 'note';

const MARK = /<(source|project|folder|tag|note):([^<>]+)>/;

export function mark(kind: MarkKind, name: string): string {
	const clean = name.replace(/[<>]/g, '');
	return clean ? `<${kind}:${clean}>` : `this ${kind}`;
}

export function toastParts(text: string): { text: string; kind: MarkKind | null }[] {
	const pieces = text.split(MARK);
	const out: { text: string; kind: MarkKind | null }[] = [];
	for (let i = 0; i < pieces.length; i += 3) {
		if (pieces[i]) out.push({ text: pieces[i], kind: null });
		if (i + 2 < pieces.length) out.push({ text: pieces[i + 2], kind: pieces[i + 1] as MarkKind });
	}
	return out;
}

class ToastController {
	items = $state<Toast[]>([]);
	private seq = 0;

	push(
		message: string,
		opts: {
			action?: ToastAction;
			timeout?: number;
			variant?: ToastVariant;
			sticky?: boolean;
			icon?: Component;
			person?: Toast['person'];
		} = {}
	): number {
		const shown = this.items.find((t) => t.message === message);
		if (shown) return shown.id;
		const id = ++this.seq;
		const timeout = opts.sticky ? 0 : (opts.timeout ?? (opts.action ? 0 : 5000));
		const { action, variant = 'error', icon, person } = opts;
		this.items = [
			...this.items,
			{ id, message, action, variant, passing: timeout > 0, icon, person }
		];
		if (timeout > 0) setTimeout(() => this.dismiss(id), timeout);
		return id;
	}

	dismiss(id: number): void {
		this.items = this.items.filter((t) => t.id !== id);
	}
}

export const toasts = new ToastController();

export interface UndoHint {
	label: string;
	run: () => unknown;
	placed?: boolean;
}

const UNDO_HINT_MS = 3000;

class UndoHintController {
	current = $state<UndoHint | null>(null);
	visible = $state(false);
	private timer: ReturnType<typeof setTimeout> | null = null;

	show(label: string, run: () => unknown, placed = false): void {
		this.hide();
		this.current = { label, run, placed };
		this.visible = true;
		this.timer = setTimeout(() => this.hide(), UNDO_HINT_MS);
	}

	hide(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		this.visible = false;
	}

	dismiss(): void {
		this.hide();
		this.current = null;
	}

	fire(): boolean {
		const hint = this.current;
		if (!hint) return false;
		this.dismiss();
		void hint.run();
		return true;
	}
}

export const undoHint = new UndoHintController();

export function errorKind(e: unknown): string {
	const kind = (e as { kind?: unknown } | null)?.kind;
	return typeof kind === 'string' ? kind : 'other';
}

export function describeError(e: unknown, fallback: string): string {
	const name = (e as { name?: unknown } | null)?.name;
	const named = typeof name === 'string' && !(e instanceof Error) ? name : null;
	switch (errorKind(e)) {
		case 'source_missing':
			return 'The source folder is unavailable. Check that the drive or folder is connected.';
		case 'not_found':
			return "The file couldn't be found. It may have been moved or deleted outside Limestone.";
		case 'permission':
			return "The file is read-only, held by a sync tool, or you don't have permission to change it.";
		case 'locked':
			return 'The file is open in another app. Close it there and try again.';
		case 'no_space':
			return 'Your disk is out of space.';
		case 'already_exists':
			return named ? `Something named "${named}" is already there.` : 'The name is already taken.';
		case 'invalid_name':
			return named ? `"${named}" can't be used as a name.` : "The name can't be used.";
		case 'invalid_data':
			return "The file isn't readable as text.";
		default:
			return fallback;
	}
}

const RETRYABLE = new Set(['source_missing', 'locked', 'no_space', 'other']);

export function isRetryable(e: unknown): boolean {
	return RETRYABLE.has(errorKind(e));
}

export function splitMessage(message: string): [string, string | null] {
	const m = /^((?:"[^"]*"|<[^<>]*>|[^"<])+?)(?:: |\. )(.+)$/s.exec(message);
	if (!m) return [message, null];
	return [m[1], m[2][0].toUpperCase() + m[2].slice(1)];
}

export type ReportError = (e: unknown, fallback: string, retry?: () => unknown) => void;

export function reportError(
	e: unknown,
	fallback: string,
	retry?: () => unknown,
	describe = describeError
): void {
	console.error(fallback, e);
	const action = retry && isRetryable(e) ? { label: 'Retry', run: () => void retry() } : undefined;
	const reason = describe(e, '');
	toasts.push(reason ? `${fallback.replace(/\.$/, '')}: ${reason}` : fallback, { action });
}

/**
 * App-wide custom context menu (right click menu)
 */

export interface CtxPanel {
	draw: Snippet<[HTMLElement, string]>;
	id: string;
}

export interface CtxItem {
	label: string;
	icon?: Component;
	emoji?: string; // drawn in the icon's place when set
	action?: () => void;
	danger?: boolean;
	disabled?: boolean;
	checked?: boolean; // drawn with a check, for a choice among several
	keepOpen?: boolean; // the menu stays up after this action (toggles, choices)
	children?: CtxEntry[]; // a flyout instead of an action
	panel?: CtxPanel;
	id?: string;
	aux?: { icon: Component; label: string; action: () => void }; // a second way, on the row's right
	pill?: number; // the label drawn as a pill in this colour
}

export interface CtxDivider {
	divider: true;
	label?: string; // a titled rule, heading the group under it
}

export interface CtxSwatches {
	swatches: { active: number | null; pick: (color: number) => void };
}

export type CtxEntry = CtxItem | CtxDivider | CtxSwatches;

export function isCtxItem(e: CtxEntry): e is CtxItem {
	return !('divider' in e) && !('swatches' in e);
}

type CtxSource = CtxEntry[] | (() => CtxEntry[]);

class ContextMenuController {
	open = $state(false);
	x = $state(0);
	y = $state(0);
	// a function source is re-read while the menu is up, so checks and toggles stay current
	private source = $state<CtxSource>([]);
	minWidth = $state(168);
	anchor: HTMLElement | null = $state(null);

	get items(): CtxEntry[] {
		return typeof this.source === 'function' ? this.source() : this.source;
	}

	show(
		x: number,
		y: number,
		items: CtxSource,
		opts: { minWidth?: number; anchor?: HTMLElement } = {}
	) {
		this.x = x;
		this.y = y;
		this.source = items;
		this.minWidth = opts.minWidth ?? 168;
		this.anchor = opts.anchor ?? null;
		this.open = true;
	}

	showAt(anchor: HTMLElement, items: CtxSource, opts: { minWidth?: number } = {}) {
		const r = anchor.getBoundingClientRect();
		this.show(r.left, r.bottom + 4, items, { ...opts, anchor });
	}

	close() {
		this.open = false;
	}
}

export const contextMenu = new ContextMenuController();

/**
 * Svelte action: `use:ctxMenu={() => entries}`
 */
export function ctxMenu(node: HTMLElement, getItems: () => CtxEntry[] | null | undefined) {
	let provide = getItems;
	function handle(e: MouseEvent) {
		const items = provide();
		if (!items || items.length === 0) return;
		e.preventDefault();
		e.stopPropagation();
		contextMenu.show(e.clientX, e.clientY, () => provide() ?? []);
	}
	const off = on(node, 'contextmenu', handle);
	return {
		update(next: () => CtxEntry[] | null | undefined) {
			provide = next;
		},
		destroy: off
	};
}

// The command palette: one popup for finding things and for doing things. Anything can raise
// it, optionally with a starting query
export interface ShareTarget {
	name: string;
	sourceId: string;
	path: string;
	docId?: string;
	folderId?: string;
}

export interface PickItem {
	id: string;
	label: string;
	hint?: string;
	emoji?: string;
	icon: Component<any>;
	match?: number[];
	snippet?: string;
	run: () => unknown;
	open?: (how: boolean | 'side') => void;
}

export interface PickSource {
	label: string;
	verb: string;
	empty: string;
	load: (query: string) => Promise<{ title: string; items: PickItem[] }[]>;
}

class PaletteController {
	open = $state(false);
	initial = $state('');
	mode: 'all' | 'projects' | 'share' | 'pick' = $state('all');
	onShare: ((target: ShareTarget) => void) | null = null;
	parent = $state('');
	picker: PickSource | null = $state.raw(null);

	show(initial = '') {
		this.initial = initial;
		this.mode = 'all';
		this.open = true;
	}

	showProjects(parent = '') {
		this.parent = parent;
		this.initial = '';
		this.mode = 'projects';
		this.open = true;
	}

	showShare(onShare: (target: ShareTarget) => void) {
		this.onShare = onShare;
		this.initial = '';
		this.mode = 'share';
		this.open = true;
	}

	showPick(picker: PickSource) {
		this.picker = picker;
		this.initial = '';
		this.mode = 'pick';
		this.open = true;
	}

	close() {
		this.open = false;
	}
}

export const palette = new PaletteController();

const SWITCHER_DELAY_MS = 150;

class TabSwitcher {
	editor: EditorState | null = $state.raw(null);
	targets: FocusTarget[] = $state.raw([]);
	index = $state(0);
	visible = $state(false);
	private timer: ReturnType<typeof setTimeout> | undefined;

	step(editor: EditorState, delta: number) {
		if (!this.editor) {
			const targets = editor.recentTargets();
			if (targets.length < 2) return;
			this.targets = targets;
			this.index = 0;
			this.editor = editor;
			this.timer = setTimeout(() => (this.visible = true), SWITCHER_DELAY_MS);
		}
		this.index = (this.index + delta + this.targets.length) % this.targets.length;
	}

	commit(index = this.index) {
		const { editor, targets } = this;
		this.cancel();
		editor?.focusTab(targets[index]);
	}

	cancel() {
		clearTimeout(this.timer);
		this.editor = null;
		this.visible = false;
	}
}

export const tabSwitcher = new TabSwitcher();

class AddSourceRequest {
	pending = $state(false);

	open(): void {
		this.pending = true;
	}

	take(): boolean {
		const pending = this.pending;
		this.pending = false;
		return pending;
	}
}

export const addSourceRequest = new AddSourceRequest();

class SettingsRequest {
	section = $state<string | null>(null);

	open(section: string): void {
		this.section = section;
	}

	take(): string | null {
		const section = this.section;
		this.section = null;
		return section;
	}
}

export const settingsRequest = new SettingsRequest();

class ManualSortPrompt {
	current: { sortedBy: string | null; apply: () => void } | null = $state(null);
	private last: { face: string; at: number } | null = null;

	blocked(face: string, sortedBy: string | null, apply: () => void): void {
		const now = Date.now();
		const again = this.last?.face === face && now - this.last.at < 10_000;
		this.last = again ? null : { face, at: now };
		if (again) this.current = { sortedBy, apply };
	}

	answer(ok: boolean): void {
		const asked = this.current;
		this.current = null;
		if (ok) asked?.apply();
	}
}

export const manualSortPrompt = new ManualSortPrompt();

export function clickAway(close: () => void): (e: MouseEvent) => void {
	return (e) => {
		close();
		const layer = e.currentTarget as Node;
		const pane = document
			.elementsFromPoint(e.clientX, e.clientY)
			.find((el) => el.matches('.content-area'));
		if (pane && !pane.contains(layer)) pane.dispatchEvent(new PointerEvent('pointerdown'));
	};
}

export interface MenuItem {
	value: string;
	label: string;
	icon?: Component;
	keepOpen?: boolean;
	danger?: boolean;
	hint?: string; // its current state, trailing in muted text
	font?: string;
	menu?: MenuFlyout;
}

export interface MenuFlyout {
	items: MenuEntry[];
	selected?: string;
	searchable?: boolean;
	placeholder?: string;
	maxWidth?: number;
	onSelect: (value: string) => void;
}

export interface MenuDivider {
	kind: 'divider';
	section?: string;
}

export type MenuEntry = MenuItem | MenuDivider;

export function isMenuItem(e: MenuEntry): e is MenuItem {
	return !('kind' in e);
}
