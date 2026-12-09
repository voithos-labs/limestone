/**
 * the spelling dictionary every editor in limestone shares: English, plus the words the user added
 * with "Add to dictionary", kept on disk for every vault (spelling_commands.rs).
 *
 * It's one object for the whole app, so a word added in one note is accepted at once in every
 * other note and pdf comment, including ones opened later. The saved words are read the first
 * time a word is checked, and every check waits for them, so a saved word never flashes as
 * misspelled while they load.
 */

import { invoke } from '@tauri-apps/api/core';
import { englishDictionary, type Dictionary } from '@voithos-labs/aragonite-spellcheck';

let english: Promise<Dictionary> | null = null;

function loaded(): Promise<Dictionary> {
	english ??= invoke<string[]>('read_spelling_words')
		.catch((e) => {
			console.error("the saved spelling words couldn't be read", e);
			return [];
		})
		.then((words) =>
			englishDictionary({
				words,
				onAddWord: (word) => invoke('add_spelling_word', { word })
			})
		);
	return english;
}

export const spelling: Dictionary = {
	check: async (word) => (await loaded()).check(word),
	suggest: async (word) => (await loaded()).suggest(word),
	add: async (word) => (await loaded()).add?.(word),
	watch(changed) {
		let stop: (() => void) | undefined;
		let stopped = false;
		void loaded().then((dictionary) => {
			if (!stopped) stop = dictionary.watch?.(changed);
		});
		return () => {
			stopped = true;
			stop?.();
		};
	}
};
