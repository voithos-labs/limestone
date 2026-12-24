import { Crop, ImageUp, Maximize2, Minimize2, X } from '@lucide/svelte';
import type { SettingsState } from '#lib/models/Settings.svelte.js';
import { buildCover, parseCover } from '#lib/models/View.svelte.js';
import { reportError } from '#lib/overlays.svelte.js';
import { globalCoverUrl } from '#lib/services/assets.js';
import { readInk } from '#lib/util/coverInk.js';

const COVER_HEIGHT = 198;
const SIZES = [
	[1000, 800],
	[600, 800],
	[1600, 1000],
	[2400, 1300]
];
const TEXT = { top: 50, height: 130 };

interface Tint {
	ink: string;
	toolInk: string;
	dim: number;
}

const tints = new Map<string, Tint>();

interface PageCoverOptions {
	root: () => HTMLElement | null;
	contrast: () => number | null;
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
			const tint = this.read();
			this.ink = tint?.ink ?? '';
			this.toolInk = tint?.toolInk ?? '';
			this.dim = tint?.dim ?? 0;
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

	private read(): Tint | undefined {
		const root = this.options.root();
		if (!root || !this.url) return;
		const { x, y, z } = this.spec;
		const contrast = this.options.contrast();
		const surface = getComputedStyle(root).getPropertyValue('--color-surface');
		const key = [this.url, x, y, z, this.full, contrast, surface].join(' ');
		const known = tints.get(key);
		const img = this.probe;
		if (known || !img) return known;
		const read = (w: number, h: number, part: DOMRect, against: number) =>
			readInk(
				img,
				new DOMRect(0, 0, w, this.full ? h : COVER_HEIGHT),
				part,
				x,
				y,
				z,
				against,
				surface
			);
		const [w, h] = SIZES[0];
		const corner = read(w, h, new DOMRect(w - 130, 8, 120, 34), 3).best;
		const text =
			contrast === null
				? { ink: '', dim: 0 }
				: SIZES.map(([w, h]) =>
						read(w, h, new DOMRect(0, TEXT.top, w, TEXT.height), contrast)
					).reduce((a, b) => (b.dim > a.dim ? b : a));
		const tint = { ink: text.ink, toolInk: text.dim ? text.ink : corner, dim: text.dim };
		tints.set(key, tint);
		return tint;
	}
}
