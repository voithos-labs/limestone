/**
 * the editor plugin that turns a citation, `![[p3 - words]]`, into a card.
 *
 * It runs while the markdown is parsed, with no index to ask, so it only claims embeds whose target
 * is shaped like an annotation note's title. Every other `![[note]]` is left alone.
 */

import { definePlugin, inline } from '@voithos-labs/aragonite/plugin';
import { svelteView } from '@voithos-labs/aragonite/svelte';
import CitationCard from './CitationCard.svelte';
import { isImageTarget, OPEN, wikiImageEmbed } from './image-embeds';
import { recognizeWikiLink } from './wikilinks';
import { parseAnnotationTitle } from '#lib/pdf/annotation.js';
import { parseExcerpt } from '#lib/pdf/citation.js';

/* ------------------- Recognizing and drawing citations -------------------- */

export interface AnnotationEmbed {
	start: number;
	end: number;
	/** The annotation note's title. */
	target: string;
	pdfTitle: string;
	page: number;
}

const citation = inline<{ target: string }>({
	name: 'citation',
	label: 'Citation',
	prefix: OPEN,
	match: (text, at, end) => recognizeAnnotationEmbed(text, at, end)?.end ?? -1,
	read: (claim) => ({ target: recognizeAnnotationEmbed(claim, 0, claim.length)?.target ?? '' }),
	sample: '![[p3 - the passage]]',
	// image embeds share the prefix and get first look
	after: wikiImageEmbed,
	widget: { delete: 'select-first', arrows: 'into', click: 'follow', height: 'tall' },
	draw: svelteView(CitationCard),
	// a click opens the pdf only from the card's header, not its passage or comment; Enter or
	// Space on the focused card always does
	follow: (_data, _editor, event) => {
		const at = event.target as Element | null;
		const from = event instanceof KeyboardEvent ? at : at?.closest('.head');
		from?.dispatchEvent(new CustomEvent(OPEN_CITATION_EVENT, { bubbles: true }));
	}
});

/** The plugin that draws a citation as a card; the header above says which embeds it claims. */
export const annotationEmbeds = definePlugin({
	name: 'limestone-annotation-embeds',
	version: '1.0.0',
	editor: '^0.12.0',
	contributes: () => ({ inlines: [citation] })
});

/**
 * The citation starting at `pos` (the `!`), or null. Pure, so a test can call it directly. Shares
 * the image embeds' rules for where an embed ends and when a `(` makes it a Markdown image.
 */
export function recognizeAnnotationEmbed(
	raw: string,
	pos: number,
	end: number
): AnnotationEmbed | null {
	if (!raw.startsWith(OPEN, pos)) return null;
	const link = recognizeWikiLink(raw, pos + 1, end);
	if (!link) return null;
	if (link.end < end && raw[link.end] === '(') return null;
	const target = link.inner.split('|')[0].trim();
	const excerpt = parseExcerpt(link.inner);
	if (excerpt) {
		return { start: pos, end: link.end, target, pdfTitle: excerpt.pdfTitle, page: excerpt.page };
	}
	const title = parseAnnotationTitle(target);
	if (!title || isImageTarget(target)) return null;
	return { start: pos, end: link.end, target, ...title };
}

/* ---------------------- Opening the cited annotation ---------------------- */

export interface OpenAnnotationDetail {
	pdf: string;
	/** The annotation note's document id. */
	id: string;
	place?: { page: number; offset: number };
}

/** Asks the document's editor to open a PDF at one of its annotations. */
export const OPEN_ANNOTATION_EVENT = 'limestone-open-annotation';

/** Tells a citation card its header was clicked; the card knows which annotation it shows. */
export const OPEN_CITATION_EVENT = 'limestone-open-citation';
