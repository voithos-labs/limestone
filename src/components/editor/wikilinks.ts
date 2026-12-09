/**
 * the editor plugin for [[links]] and #tags, in notes and pdf comments.
 *
 * It finds them as the markdown is read: a link is drawn by WikiLink.svelte, and a tag stays text
 * the caret can edit, styled as a pill (editor-tokens.css). Clicking one opens its note or the
 * tag's view, through follow-link.ts. The [[ and # menus (note-links.ts, body-tags.ts) use the
 * helpers here to write links and to tell when a # starts a tag.
 */

import { definePlugin, inline, type Editor } from '@voithos-labs/aragonite/plugin';
import { svelteView } from '@voithos-labs/aragonite/svelte';
import WikiLink from './WikiLink.svelte';
import { parseWikiTarget, type WikiTarget } from '#lib/services/links.svelte.js';

/* ------------------------------- The plugin ------------------------------- */

export const wikiLink = inline<WikiTarget>({
	name: 'link',
	label: 'Wiki link',
	prefix: '[[',
	match: (text, at, end) => recognizeWikiLink(text, at, end)?.end ?? -1,
	read: (claim) => parseWikiTarget(claim.slice(LINK_OPEN.length, -LINK_CLOSE.length)),
	sample: '[[Groceries]]',
	widget: { delete: 'select-first', arrows: 'into', click: 'follow' },
	draw: svelteView(WikiLink),
	follow: ({ target, fragment }, editor, event) =>
		activate(editor, event, { kind: 'wikilink', target, fragment })
});

export const bodyTag = inline<{ name: string }>({
	name: 'tag',
	label: 'Tag',
	prefix: '#',
	match: (text, at, end) => recognizeTag(text, at, end)?.end ?? -1,
	read: (claim) => ({ name: claim.slice(1) }),
	sample: 'filed under #work',
	class: 'body-tag',
	follow: ({ name }, editor, event) => activate(editor, event, { kind: 'tag', target: name })
});

export const wikiLinks = definePlugin({
	name: 'limestone-wikilinks',
	version: '1.0.0',
	editor: '^0.12.0',
	contributes: () => ({ inlines: [wikiLink, bodyTag] })
});

/* --------------------- Recognizing and writing links ---------------------- */

export interface WikiLinkSpan {
	start: number;
	end: number;
	inner: string;
}

export const LINK_OPEN = '[[';
const LINK_CLOSE = ']]';

export function recognizeWikiLink(raw: string, pos: number, end: number): WikiLinkSpan | null {
	if (!raw.startsWith(LINK_OPEN, pos)) return null;
	const innerStart = pos + LINK_OPEN.length;
	for (let i = innerStart; i < end; i++) {
		const ch = raw[i];
		if (ch === '\n' || ch === '[') return null;
		if (ch === ']') {
			if (i + 1 >= end || raw[i + 1] !== ']') return null;
			const inner = raw.slice(innerStart, i);
			const target = inner.split('|')[0].split('#')[0].trim();
			if (!target && !inner.includes('#')) return null;
			return { start: pos, end: i + LINK_CLOSE.length, inner };
		}
	}
	return null;
}

// the link as text, or null when recognizeWikiLink would read it back as a different link, like
// a name with # or | in it. the [[ menu writes its links through this, so none come back wrong
export function writeWikiLink(target: string, fragment?: string): string | null {
	const text = `${LINK_OPEN}${target}${fragment ? `#${fragment}` : ''}${LINK_CLOSE}`;
	const span = recognizeWikiLink(text, 0, text.length);
	if (span?.end !== text.length) return null;
	const back = parseWikiTarget(span.inner);
	const same = back.target === target && back.fragment === fragment && !back.alias;
	return same ? text : null;
}

/* ---------------------------- Recognizing tags ---------------------------- */

export interface TagSpan {
	start: number;
	end: number;
	name: string;
}

const TAG_CHAR = /[\p{L}\p{N}_\-/]/u;

export function recognizeTag(raw: string, pos: number, end: number): TagSpan | null {
	if (raw[pos] !== '#' || !isTagOpening(raw, pos)) return null;
	let i = pos + 1;
	while (i < end && TAG_CHAR.test(raw[i])) i++;
	let name = raw.slice(pos + 1, i);
	while (name.endsWith('/')) name = name.slice(0, -1);
	if (!name || /^\d+$/.test(name)) return null;
	return { start: pos, end: pos + 1 + name.length, name };
}

// a # opens a tag at the start of a block, after whitespace or after (, never mid-word (C#).
// the # menu uses it to decide where it opens
export function isTagOpening(raw: string, pos: number): boolean {
	const prev = pos > 0 ? raw[pos - 1] : '';
	return prev === '' || /\s/.test(prev) || prev === '(';
}

// whether what follows a # could still be a tag name, the empty name included. the # menu
// stays open while it is
export function isTagQuery(query: string): boolean {
	return [...query].every((ch) => TAG_CHAR.test(ch));
}

/* -------------------------- Where a menu opened --------------------------- */

/**
 * The line a menu's trigger was typed in and where the trigger sits in it, read while the menu is
 * open, when the caret is just past what's typed after the trigger. The [[ and # menus use it to
 * look at the character before their trigger.
 */
export function triggerSpot(
	editor: Editor,
	trigger: string,
	query: string
): { text: string; at: number } | null {
	const head = editor.selection?.head;
	if (head === undefined) return null;
	const start = head - query.length - trigger.length;
	const block = editor.doc.blockAt(start);
	const at = block?.offsetAt(start);
	return block && at != null ? { text: block.text, at } : null;
}

/* ------------------------- Clicking a link or tag ------------------------- */

export interface ActivateDetail {
	kind: 'wikilink' | 'tag';
	target: string;
	fragment?: string;
	side?: boolean;
	newTab?: boolean;
}

export const ACTIVATE_EVENT = 'limestone-activate';

// shift-click opens beside and ctrl-click (cmd on a mac) in a new tab. the event goes up the page
// from the editor, for whatever hosts it (a note, a pdf's comments) to open
function activate(
	editor: Editor,
	event: MouseEvent | KeyboardEvent,
	link: Pick<ActivateDetail, 'kind' | 'target' | 'fragment'>
): void {
	const detail: ActivateDetail = {
		...link,
		side: event.shiftKey,
		newTab: event.ctrlKey || event.metaKey
	};
	editor.element.dispatchEvent(new CustomEvent(ACTIVATE_EVENT, { bubbles: true, detail }));
}
