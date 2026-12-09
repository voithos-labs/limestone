/**
 * the spelling dictionary every editor in limestone shares: English, plus the words the user added
 * with "Add to dictionary", kept on disk for every vault (spelling_commands.rs).
 *
 * It's one object for the whole app, so a word added in one note is accepted at once in every
 * other note and pdf comment, including ones opened later. The saved words are read once, when the
 * first editor starts checking, and checks wait for them, so a saved word never flashes as
 * misspelled while they load.
 */

import { invoke } from '@tauri-apps/api/core';
import { englishDictionary, type Dictionary } from '@voithos-labs/aragonite-spellcheck';

let english: Dictionary | null = null;
let loading: Promise<Dictionary> | null = null;

function load(): Promise<Dictionary> {
	loading ??= invoke<string[]>('read_spelling_words')
		.catch((e) => {
			console.error("the saved spelling words couldn't be read", e);
			return [];
		})
		.then((words) => {
			english = englishDictionary({
				words,
				onAddWord: (word) => invoke('add_spelling_word', { word })
			});
			return english;
		});
	return loading;
}

// once the words are in, a check answers without a promise, since an answer that comes later
// repaints the whole editor that asked
export const spelling: Dictionary = {
	check: (word) => (english ? english.check(word) : load().then((d) => d.check(word))),
	suggest: (word) => (english ? english.suggest(word) : load().then((d) => d.suggest(word))),
	add: async (word) => (await load()).add?.(word),
	watch(changed) {
		let stop: (() => void) | undefined;
		let stopped = false;
		void load().then((dictionary) => {
			if (!stopped) stop = dictionary.watch?.(changed);
		});
		return () => {
			stopped = true;
			stop?.();
		};
	}
};
