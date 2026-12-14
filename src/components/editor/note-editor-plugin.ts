/**
 * what only a note's own editor adds to the shared plugins: the [[ and # menus, and the marks a
 * previewed history version shows. Pdf comments don't get these.
 *
 * Each note editor calls it with its own getters, read when they're needed, so a tab that switches
 * notes keeps working without remounting the editor.
 */

import { definePlugin } from '@voithos-labs/aragonite/plugin';
import type { StateDelta } from '#lib/services/history.js';
import { tagMenu } from './body-tags';
import { historyMarks } from './history-marks';
import { noteLinkMenu, type NoteLinkMenuDeps } from './note-links';

export interface NoteEditorDeps extends NoteLinkMenuDeps {
	/** What the version shown in the editor added, or null when it shows the note itself. */
	historyDelta(): StateDelta | null;
}

export const noteEditor = definePlugin<NoteEditorDeps>({
	name: 'limestone-note-editor',
	version: '1.0.0',
	editor: '^0.12.0',
	defaults: { vault: () => null, currentId: () => null, historyDelta: () => null },
	contributes: (deps) => ({
		menus: [noteLinkMenu(deps), tagMenu],
		paint: (block) => historyMarks(block, deps.historyDelta())
	})
});
