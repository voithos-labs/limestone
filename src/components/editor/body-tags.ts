/**
 * the #tags written in a note's text, and the # menu for typing them.
 *
 * wikilinks.ts teaches aragonite to read each #tag. This file finds those same tags in the note,
 * so the tag row at the top of a note can show them and a click can jump to where one is written.
 * It also has the # menu, offering tags already in use as you type.
 */

import { menu, type Doc, type MenuRow, type Piece } from '@voithos-labs/aragonite/plugin';
import { tagSlug } from '#lib/models/Tag.js';
import { bodyTag, isTagOpening, isTagQuery, triggerSpot } from './wikilinks';
import { select } from '#lib/services/db.js';

/* ------------------------- Tags written in a note ------------------------- */

/**
 * The #tags written in a note's text, found the way the editor reads them, so a # in code,
 * mid-word or in a link's address isn't one.
 */

export interface BodyTag {
	slug: string;
	/** Every place it's written, in reading order, as positions in the note's text. */
	places: { from: number; to: number }[];
}

export type TagPlace = BodyTag['places'][number];

export function bodyTags(doc: Doc): BodyTag[] {
	const bySlug = new Map<string, BodyTag>();
	for (const block of doc.walk()) {
		if (!block.prose) continue;
		for (const tag of tagPieces(block.pieces)) {
			const slug = tagSlug(tag.data.name);
			if (!slug) continue;
			const entry = bySlug.get(slug) ?? { slug, places: [] };
			entry.places.push({ from: tag.from, to: tag.to });
			bySlug.set(slug, entry);
		}
	}
	return [...bySlug.values()];
}

function tagPieces(pieces: readonly Piece[]): Piece<{ name: string }>[] {
	return pieces.flatMap((p) => (p.is(bodyTag) ? [p] : tagPieces(p.children)));
}

// steps through where a tag is written, for clicks on the tag row: each call for the same tag
// gives its next place in reading order, wrapping round, and another tag starts over
export function createTagStepper(): (tags: BodyTag[], slug: string) => TagPlace | null {
	let last = { slug: '', index: -1 };
	return (tags, slug) => {
		const places = tags.find((t) => t.slug === slug)?.places ?? [];
		if (places.length === 0) return null;
		const index = last.slug === slug ? (last.index + 1) % places.length : 0;
		last = { slug, index };
		return places[index];
	};
}

/* ------------------------------- The # menu ------------------------------- */

/**
 * The # menu: tags already used somewhere in the library, filtered as you type. A # opens it only
 * where recognizeTag would read a tag, and a pick completes the tag; typing past a pick just
 * makes a new tag, as typing always has.
 */

const MAX_ROWS = 8;

type TagRow = MenuRow & { insert: string };

export const tagMenu = menu<TagRow>({
	label: 'Tags',
	trigger: '#',
	// where a tag can start, which is also after a ( and not only after a space
	where: 'anywhere',
	accepts: (query, { editor }) => {
		const spot = triggerSpot(editor, '#', query);
		return isTagQuery(query) && !!spot && isTagOpening(spot.text, spot.at);
	},
	rows: (query) => usedTags(query.toLowerCase()),
	pick: (row, pick) => void pick.write(row.insert)
});

/**
 * Tags starting with the query, or with a nested part that does (#proj finds work/project). The
 * tag already typed in full comes first, so Enter on it changes nothing rather than completing
 * it into a longer one.
 */
async function usedTags(query: string): Promise<TagRow[]> {
	const rows = await select<{ slug: string; n: number }>(
		`SELECT t.slug, COUNT(*) AS n FROM tags t
		 JOIN document_tags dt ON dt.tag_id = t.id
		 JOIN documents d ON d.id = dt.document_id AND d.deleted_at IS NULL
		 WHERE substr(t.slug, 1, length(?1)) = ?1 OR instr(t.slug, '/' || ?1) > 0
		 GROUP BY t.id
		 ORDER BY t.slug = ?1 DESC, substr(t.slug, 1, length(?1)) = ?1 DESC, n DESC, t.slug
		 LIMIT ?2`,
		[query, MAX_ROWS]
	);
	return rows.map((r) => ({
		id: r.slug,
		label: `#${r.slug}`,
		detail: String(r.n),
		insert: `#${r.slug}`
	}));
}
