/**
 * the [[ menu, for linking to another note or to one of its headings.
 *
 * Typing [[ in a note lists the vault's notes by title, [[Note# lists that note's headings, and a
 * bare [[# lists this note's own. Each pick is written by writeWikiLink, so it reads back as the
 * same wikilink.
 */

import { builtin, menu, type Doc, type MenuRow } from '@voithos-labs/aragonite/plugin';
import { headingFragment, linkTargets, resolveWikiLink } from '#lib/services/links.svelte.js';
import { readTextFile } from '@tauri-apps/plugin-fs';
import MarkdownHandle from '#lib/models/MarkdownHandle.js';
import { searchTitles } from '#lib/services/search.js';
import { LINK_OPEN, triggerSpot, writeWikiLink } from './wikilinks';
import { noteGrammar } from './editor-plugins';

/* -------------------------------------------------------------------------- */
/*                             A note's headings                              */
/* -------------------------------------------------------------------------- */

/**
 * A note's headings as link fragments, and which one a fragment names. The [[Note# menu lists
 * these and a heading link jumps with findHeading, so anything the menu writes always lands.
 */

export interface NoteHeading {
	text: string;
	level: number;
	/** Where the heading starts in the note's text. */
	from: number;
}

export function noteHeadings(doc: Doc): NoteHeading[] {
	const headings: NoteHeading[] = [];
	for (const block of doc.walk()) {
		if (!block.is(builtin.blocks.heading) && !block.is(builtin.blocks.setextHeading)) continue;
		const text = headingFragment(block.body);
		if (text) headings.push({ text, level: block.data.level, from: block.from });
	}
	return headings;
}

// The first heading with exactly this text, else the first that differs only by case (a link
// typed by hand), else null
export function findHeading(doc: Doc, fragment: string): NoteHeading | null {
	const wanted = headingFragment(fragment);
	const headings = noteHeadings(doc);
	return (
		headings.find((h) => h.text === wanted) ??
		headings.find((h) => h.text.toLowerCase() === wanted.toLowerCase()) ??
		null
	);
}

/* -------------------------------------------------------------------------- */
/*                                The [[ menu                                 */
/* -------------------------------------------------------------------------- */

export interface NoteLinkMenuDeps {
	/** The vault the open note lives in, or null while none is loaded. */
	vault(): { id: string; path: string } | null;
	/** The open note, left out of the list since opening it put it top of the recents. */
	currentId(): string | null;
}

const MAX_ROWS = 20;

type LinkRow = MenuRow & { insert: string };

export function noteLinkMenu(deps: NoteLinkMenuDeps) {
	return menu<LinkRow>({
		label: 'Link a note',
		trigger: LINK_OPEN,
		where: 'anywhere',
		// closes on ] (the link closed by hand), | (an alias starts) or [ (no link holds one), and
		// never opens on ![[, which is an image embed, not a link to a note
		accepts: (query, { editor }) => {
			const spot = triggerSpot(editor, LINK_OPEN, query);
			return !/[[\]|\n]/.test(query) && !!spot && spot.text[spot.at - 1] !== '!';
		},
		rows: async (query, { editor }) => {
			const vault = deps.vault();
			if (!vault) return [];
			const hash = query.indexOf('#');
			if (hash < 0) return noteRows(vault.id, deps.currentId(), query);
			const here = { target: '', doc: editor.doc };
			return headingRows(vault, here, query.slice(0, hash), query.slice(hash + 1));
		},
		pick: (row, pick) => void pick.write(row.insert)
	});
}

/* ---------------------------- Notes, after [[ ----------------------------- */

async function noteRows(
	vaultId: string,
	currentId: string | null,
	query: string
): Promise<LinkRow[]> {
	const found = await searchTitles(query, { sql: 'd.source_id = ?', params: [vaultId] });
	const docs = found
		.filter((r) => r.id !== currentId)
		.slice(0, MAX_ROWS)
		.flatMap((r) => (r.rel_path ? [{ id: r.id, rel_path: r.rel_path, title: r.title }] : []));
	const targets = await linkTargets(vaultId, docs);
	return docs.flatMap((doc) => {
		const target = targets.get(doc.id);
		// a name holding # or | can't be written as a link at all, so it isn't offered
		const insert = target ? writeWikiLink(target) : null;
		if (!insert) return [];
		const slash = doc.rel_path.lastIndexOf('/');
		const folder = slash > 0 ? doc.rel_path.slice(0, slash) : undefined;
		return [{ id: doc.id, label: doc.title, detail: folder, icon: 'link' as const, insert }];
	});
}

/* ------------------------ Headings, after [[Note# ------------------------- */

async function headingRows(
	vault: { id: string; path: string },
	here: { target: string; doc: Doc },
	notePart: string,
	headingQuery: string
): Promise<LinkRow[]> {
	const note = notePart.trim();
	const found = note ? await otherNote(vault, note) : here;
	if (!found) return [];
	const wanted = headingQuery.trim().toLowerCase();
	const seen = new Set<string>();
	const rows: LinkRow[] = [];
	for (const heading of noteHeadings(found.doc)) {
		if (seen.has(heading.text) || !heading.text.toLowerCase().includes(wanted)) continue;
		const insert = writeWikiLink(found.target, heading.text);
		if (!insert) continue;
		seen.add(heading.text);
		rows.push({
			id: heading.text,
			label: heading.text,
			detail: `H${heading.level}`,
			icon: 'heading',
			insert
		});
		if (rows.length === MAX_ROWS) break;
	}
	return rows;
}

// the note named before the #, found the same way clicking the finished link would find it
async function otherNote(
	vault: { id: string; path: string },
	note: string
): Promise<{ target: string; doc: Doc } | null> {
	const hit = await resolveWikiLink(vault.id, note);
	if (!hit || !/\.md$/i.test(hit.rel_path)) return null;
	try {
		const raw = await readTextFile(`${vault.path}/${hit.rel_path}`);
		const target = (await linkTargets(vault.id, [hit])).get(hit.id) ?? note;
		return { target, doc: noteGrammar.parse(MarkdownHandle.stripFence(raw)) };
	} catch {
		return null;
	}
}
