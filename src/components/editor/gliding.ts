/**
 * Somebody's letters come in a few at a time, so they're uncovered at the pace of typing: the
 * writer's caret starts where it was and slides over them, a cover in the page's color between it
 * and the last letter. Only looks: the text is in the note at once, and nothing else knows.
 */
import { mapPos, type Change } from '@voithos-labs/aragonite/plugin';
import type { EditorInstance } from '@voithos-labs/aragonite';

const CATCH_UP_MS = 200;
const LONGEST = 40;

interface Glide {
	from: number;
	to: number;
	// how much of the line from `from` to `to` shows, in px
	shown: number;
	width: number;
	speed: number;
	grew: boolean;
}

export function gliding(view: EditorInstance['view']) {
	const glides = new Map<HTMLElement, Glide>();
	let untrack: (() => void) | null = null;
	let frame = 0;
	let last = 0;

	function look(): () => void {
		const writes = [...glides].map(([caret, glide]) => {
			const [start, end] = [view.caretBoxAt(glide.from), view.caretBoxAt(glide.to)];
			if (!start || !end || Math.abs(start.top - end.top) > 1) return () => stop(caret);
			const { grew } = glide;
			// never back from where the caret is on the page right now
			const shown = Math.max(glide.shown, caret.getBoundingClientRect().right - 1 - start.left);
			const color = grew ? colorBehind(start.left + shown, end) : undefined;
			if (color === null) return () => stop(caret);
			return () => {
				Object.assign(glide, { shown, width: end.left - start.left });
				if (grew) glide.speed = (glide.width - shown) / CATCH_UP_MS;
				glide.grew = false;
				if (color) caret.style.setProperty('--behind', color);
				slide(caret, glide);
			};
		});
		return () => {
			for (const write of writes) write();
			if (!glides.size || frame) return;
			last = performance.now();
			frame = requestAnimationFrame(step);
		};
	}

	function step(now: number): void {
		for (const [caret, glide] of glides) {
			glide.shown += glide.speed * Math.max(0, now - last);
			slide(caret, glide);
		}
		last = now;
		frame = glides.size ? requestAnimationFrame(step) : 0;
	}

	function slide(caret: HTMLElement, { shown, width }: Glide): void {
		const dot = devicePixelRatio;
		const covered = Math.round((width - shown) * dot) / dot;
		if (covered <= 0) return stop(caret);
		caret.style.setProperty('--covered', `${covered}px`);
		caret.classList.add('gliding');
	}

	function stop(caret: HTMLElement): void {
		if (!glides.delete(caret)) return;
		caret.classList.remove('gliding');
		if (glides.size) return;
		untrack?.();
		untrack = null;
	}

	return {
		stop,

		/** `caret` went from `from` to `to` over letters that came in there */
		arrived(caret: HTMLElement, from: number, to: number, changes: readonly Change[]): void {
			const plain = changes.some((c) => c.insert.length > LONGEST || c.insert.includes('\n'));
			if (plain || matchMedia('(prefers-reduced-motion: reduce)').matches) return stop(caret);
			const glide = glides.get(caret) ?? { from, to, shown: 0, width: 0, speed: 0, grew: true };
			glides.set(caret, Object.assign(glide, { to, grew: true }));
			if (untrack) return;
			// the page doesn't have the letters yet, the next look is after it does
			let early = true;
			untrack = view.track(() => (early ? undefined : look()));
			early = false;
		},

		/** follows an edit, and stops where the reader typed in what's still coming */
		edited(changes: readonly Change[], mine: boolean): void {
			for (const [caret, glide] of glides) {
				const { from, to } = glide;
				if (mine && changes.some((c) => c.from < to && c.to > from)) stop(caret);
				glide.from = mapPos(from, changes, 1);
				glide.to = mapPos(to, changes, -1);
			}
		},

		off(): void {
			cancelAnimationFrame(frame);
			for (const caret of glides.keys()) stop(caret);
		}
	};
}

/** the page's color behind a stretch of a line, or null where it isn't one plain color */
function colorBehind(left: number, end: DOMRect): string | null {
	const y = (end.top + end.bottom) / 2;
	const [a, b] = [left + 1, end.left - 1].map((x) => {
		let el = document.elementFromPoint(x, y);
		const editor = el?.closest('.editor');
		if (!editor) return null;
		for (; el; el = el.parentElement) {
			const { backgroundColor: color, backgroundImage: image } = getComputedStyle(el);
			if (image !== 'none') return null;
			if (color === 'rgba(0, 0, 0, 0)') continue;
			return el.contains(editor) && color.startsWith('rgb(') ? color : null;
		}
		return null;
	});
	return a === b ? a : null;
}
