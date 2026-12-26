/**
 * the aragonite plugins limestone's editors run with.
 *
 * A note's editor and a pdf comment's both start from EDITOR_PLUGINS; the note editor adds its own
 * menus and history marks on top (note-editor-plugin.ts). The latex, mermaid and code highlighting
 * plugins ship without katex, mermaid and highlight.js, so the renderer imports pull those in.
 */

import { grammar } from '@voithos-labs/aragonite/plugin';
import type { PluginError, PluginsProp, SyntaxOptions } from '@voithos-labs/aragonite';
import { admonitions } from '@voithos-labs/aragonite-admonitions';
import { carousel } from '@voithos-labs/aragonite-carousel';
import { details } from '@voithos-labs/aragonite-details';
import { emoji } from '@voithos-labs/aragonite-emoji';
import { footnotes } from '@voithos-labs/aragonite-footnotes';
import { highlight } from '@voithos-labs/aragonite-highlight';
import { allLanguages } from '@voithos-labs/aragonite-highlight/languages';
import { highlightJs } from '@voithos-labs/aragonite-highlight/renderer';
import { latex } from '@voithos-labs/aragonite-latex';
import { katexRenderer } from '@voithos-labs/aragonite-latex/renderer';
import { mermaid } from '@voithos-labs/aragonite-mermaid';
import { mermaidRenderer } from '@voithos-labs/aragonite-mermaid/renderer';
import { parrot } from '@voithos-labs/aragonite-parrot';
import { slashCommands } from '@voithos-labs/aragonite-slash-commands';
import { spellcheck } from '@voithos-labs/aragonite-spellcheck';
import { toc } from '@voithos-labs/aragonite-toc';
import { annotationEmbeds } from './citation-embeds';
import { wikiImageEmbeds } from './image-embeds';
import { spelling } from './spelling';
import { wikiLinks } from './wikilinks';

export const EDITOR_SYNTAX: SyntaxOptions = { indentedCode: false };

export const EDITOR_PLUGINS: PluginsProp = [
	admonitions,
	carousel,
	details,
	emoji,
	footnotes,
	// every language highlight.js knows; each one loads the first time a code block names it
	highlight({ renderer: highlightJs({ languages: allLanguages }) }),
	latex({ renderer: katexRenderer }),
	mermaid({ renderer: mermaidRenderer }),
	parrot,
	slashCommands,
	// one dictionary for every editor, so a word added anywhere is accepted everywhere
	spellcheck({ dictionary: spelling }),
	toc,
	wikiImageEmbeds,
	annotationEmbeds,
	wikiLinks
];

/**
 * the plugins for text inside a citation card: all of them except citation cards, so a comment
 * that cites its own annotation can't nest cards forever
 */
export const IN_CARD_PLUGINS: PluginsProp = EDITOR_PLUGINS.filter((p) => p !== annotationEmbeds);

/** reads a note that isn't open (its headings, its tags) the way its editor would */
export const noteGrammar = grammar(EDITOR_PLUGINS, { syntax: EDITOR_SYNTAX });

/** what both editors do with a plugin's error, the ones thrown while an editor mounts included */
export function logPluginError(err: PluginError): void {
	console.error('[editor plugin]', err.plugin, err.doing, err.cause);
}
