import { Crop, ImageUp, Maximize2, Minimize2, X } from '@lucide/svelte';
import type { SettingsState } from '#lib/models/Settings.svelte.js';
import { buildCover, parseCover } from '#lib/models/View.svelte.js';
import { reportError } from '#lib/overlays.svelte.js';
import { globalCoverUrl } from '#lib/services/assets.js';
import { readInk } from '#lib/util/coverInk.js';

const COVER_HEIGHT = 198;

interface PageCoverOptions {
	root: () => HTMLElement | null;
	text: () => string;
	contrast: () => number;
	layout: () => unknown;
}

export class PageCover {
	adjusting = $state(false);
	picking = $state(false);
	probe: HTMLImageElement | null = $state.raw(null);
	ink = $state('');
	dim = $state(0);
	toolInk = $state('');
	nearTop = $state(false);
	private broken = $state('');
	private readonly settings: SettingsState;
	private readonly page: string;
	private readonly options: PageCoverOptions;

	constructor(settings: SettingsState, page: string, options: PageCoverOptions) {
		this.settings = settings;
		this.page = page;
		this.options = options;
		$effect(() => {
			options.layout();
			void this.full;
			this.read();
		});
	}

	readonly spec = $derived.by(() =>
		parseCover(this.settings.get<string>(`${this.page}.cover`) ?? '')
	);
	readonly url = $derived.by(() =>
		this.spec.ref && this.spec.ref !== this.broken ? globalCoverUrl(this.spec.ref) : ''
	);
	readonly full = $derived.by(
		() => !!this.url && (this.settings.get<boolean>(`${this.page}.cover_full`) ?? false)
	);

	get tools() {
		return [
			{ label: 'Adjust cover', icon: Crop, run: () => (this.adjusting = true) },
			{ label: 'Replace cover', icon: ImageUp, run: () => (this.picking = true) },
			{
				label: this.full ? 'Cover the top only' : 'Cover the full page',
				icon: this.full ? Minimize2 : Maximize2,
				run: () => this.set('cover_full', !this.full)
			},
			{ label: 'Remove cover', icon: X, run: () => this.set('cover', '') }
		];
	}

	pick(ref: string): void {
		this.broken = '';
		this.set('cover', ref);
	}

	place(x: number, y: number, z: number): void {
		this.set('cover', buildCover(this.spec.ref, x, y, z));
	}

	failed(): void {
		this.broken = this.spec.ref;
	}

	track(e: PointerEvent): void {
		const root = this.options.root();
		const scroll = root?.querySelector('.scroll');
		if (!root || !scroll || !this.url) return;
		this.nearTop = e.clientY - root.getBoundingClientRect().top + scroll.scrollTop < COVER_HEIGHT;
	}

	private set(key: string, value: string | boolean): void {
		this.settings
			.set(`${this.page}.${key}`, value)
			.catch((e) => reportError(e, "That couldn't be saved."));
	}

	private read(): void {
		const { x, y, z } = this.spec;
		const root = this.options.root();
		const contrast = this.options.contrast();
		if (!this.probe) {
			this.ink = '';
			this.dim = 0;
			this.toolInk = '';
			return;
		}
		const box = root?.querySelector('.banner')?.getBoundingClientRect();
		const tools = root?.querySelector('.tools')?.getBoundingClientRect();
		if (!root || !box || !tools) return;
		const parts = [...root.querySelectorAll(this.options.text())]
			.map((el) => el.getBoundingClientRect())
			.filter((b) => b.width);
		const surface = getComputedStyle(root).getPropertyValue('--color-surface');
		const corner = readInk(this.probe, box, tools, x, y, z, 3, surface).best;
		if (!parts.length) {
			this.ink = '';
			this.dim = 0;
			this.toolInk = corner;
			return;
		}
		const left = Math.min(...parts.map((b) => b.left));
		const top = Math.min(...parts.map((b) => b.top));
		const text = new DOMRect(
			left,
			top,
			Math.max(...parts.map((b) => b.right)) - left,
			Math.max(...parts.map((b) => b.bottom)) - top
		);
		const read = readInk(this.probe, box, text, x, y, z, contrast, surface);
		this.ink = read.ink;
		this.dim = read.dim;
		this.toolInk = read.dim ? read.ink : corner;
	}
}
