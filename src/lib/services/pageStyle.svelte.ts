import { invoke } from '@tauri-apps/api/core';
import { SvelteMap } from 'svelte/reactivity';
import type { DocRef } from '#lib/services/history.js';

export const PAGE_WIDTHS = {
	narrow: { label: 'Narrow', size: '650px' },
	medium: { label: 'Medium', size: '750px' },
	wide: { label: 'Wide', size: '1000px' },
	full: { label: 'Full', size: '100%' }
};

export interface PageStyle {
	font?: string;
	width?: string;
}

class PageStyles {
	private held = new SvelteMap<string, PageStyle>();

	of(id: string): PageStyle {
		return this.held.get(id) ?? {};
	}

	font(id: string): string | null {
		const { font } = this.of(id);
		return typeof font === 'string' && CSS.supports('font-family', font) ? font : null;
	}

	width(id: string): string | null {
		const { width } = this.of(id);
		return PAGE_WIDTHS[width as keyof typeof PAGE_WIDTHS]?.size ?? null;
	}

	hold(id: string, style: PageStyle | null): void {
		if (!this.held.has(id)) this.held.set(id, style ?? {});
	}

	async load(doc: DocRef): Promise<PageStyle> {
		if (!this.held.has(doc.id)) {
			const style = await invoke<PageStyle | null>('page_style_load', {
				sourceId: doc.source.id,
				docId: doc.id
			});
			this.hold(doc.id, style);
		}
		return this.of(doc.id);
	}

	async save(doc: DocRef, relPath: string, style: PageStyle): Promise<void> {
		await invoke('page_style_save', { sourceId: doc.source.id, docId: doc.id, relPath, style });
		this.held.set(doc.id, style);
	}

	async copy(from: DocRef, to: DocRef, relPath: string): Promise<void> {
		const style = await this.load(from);
		if (Object.keys(style).length) await this.save(to, relPath, style);
	}
}

export const pageStyles = new PageStyles();
