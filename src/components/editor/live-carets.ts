import { definePlugin, mapPos, type Paint, type Pin } from '@voithos-labs/aragonite/plugin';
import type { EditorInstance } from '@voithos-labs/aragonite';
import type { PlacedPeer } from '#lib/services/together.js';
import { avatarHue } from '#lib/util/avatarHue.js';
import { gliding } from './gliding';

export const ARRIVED = {};

const NAME_MS = 2000;

interface Person {
	anchor: number;
	head: number;
	said: string;
	hue: number;
	el: HTMLElement;
	pin: Pin | null;
	timer: ReturnType<typeof setTimeout> | null;
}

function caret(name: string, hue: number): HTMLElement {
	const el = document.createElement('div');
	el.className = 'live-caret';
	el.style.setProperty('--hue', String(hue));
	el.setAttribute('aria-hidden', 'true');
	const label = document.createElement('span');
	label.className = 'live-name';
	label.textContent = name;
	el.append(label);
	return el;
}

export function liveCarets() {
	const people = new Map<string, Person>();
	let glides: ReturnType<typeof gliding> | null = null;

	const plugin = definePlugin({
		name: 'limestone-live-carets',
		version: '1.0.0',
		editor: '^0.12.1',
		contributes: () => ({
			paint: (block) =>
				[...people.values()].flatMap(({ anchor, head, hue }): Paint[] => {
					const from = Math.max(block.from, Math.min(anchor, head));
					const to = Math.min(block.to, Math.max(anchor, head));
					const attrs = { style: `--hue: ${hue}` };
					return from < to ? [{ type: 'mark', from, to, class: 'live-selection', attrs }] : [];
				}),
			setup(editor) {
				const glide = (glides = gliding(editor.view));
				editor.on('edit', ({ changes, origin }) => {
					if (!people.size) return;
					glide.edited(changes, origin !== ARRIVED);
					let ranges = false;
					for (const person of people.values()) {
						const way = Math.sign(person.head - person.anchor);
						if (way === 0) {
							const before = mapPos(person.head, changes, -1);
							const after = origin === ARRIVED ? mapPos(person.head, changes, 1) : before;
							person.anchor = person.head = after;
							person.pin?.move(after);
							if (after > before) glide.arrived(person.el, before, after, changes);
							continue;
						}
						ranges = true;
						person.anchor = mapPos(person.anchor, changes, way < 0 ? -1 : 1);
						person.head = mapPos(person.head, changes, way > 0 ? -1 : 1);
						person.pin?.move(person.head);
					}
					if (ranges) editor.repaint();
				});
				return glide.off;
			}
		})
	});

	function drop(id: string, person: Person): void {
		if (person.timer) clearTimeout(person.timer);
		people.delete(id);
		glides?.stop(person.el);
		person.pin?.off();
		person.el.remove();
	}

	function show(editor: EditorInstance, peers: PlacedPeer[]): void {
		let painted = false;
		for (const [id, person] of people) {
			if (peers.some((p) => p.id === id)) continue;
			painted ||= person.anchor !== person.head;
			drop(id, person);
		}
		for (const { id, user, name, at, said } of peers) {
			if (!at) continue;
			const [anchor, head] = at;
			let person = people.get(id);
			if (!person) {
				const hue = avatarHue(user, name);
				person = {
					anchor: -1,
					head: -1,
					said,
					hue,
					el: caret(name, hue),
					pin: null,
					timer: null
				};
				people.set(id, person);
			}
			if (person.pin && person.said === said) continue;
			person.said = said;
			if (person.pin && person.anchor === anchor && person.head === head) continue;
			glides?.stop(person.el);
			painted ||= person.anchor !== person.head || anchor !== head;
			person.anchor = anchor;
			person.head = head;
			if (person.pin) person.pin.move(head);
			else {
				const held = person;
				person.pin = editor.view.pin(person.el, head, () => (held.pin = null));
			}
			const { el } = person;
			el.classList.add('named');
			if (person.timer) clearTimeout(person.timer);
			person.timer = setTimeout(() => el.classList.remove('named'), NAME_MS);
		}
		if (painted) editor.repaint();
	}

	function clear(editor: EditorInstance): void {
		const painted = [...people.values()].some((p) => p.anchor !== p.head);
		for (const [id, person] of people) drop(id, person);
		if (painted) editor.repaint();
	}

	return { plugin, show, clear };
}
