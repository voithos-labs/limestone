import { onLive, sayLive, syncEdit, type LiveMessage } from '#lib/services/cloud.js';
import { livePlace, livePlaces, type DocRef, type Place } from '#lib/services/history.js';

const TICK_MS = 50;

type Peer = Omit<NonNullable<LiveMessage['here']>, 'doc'>;

export type PlacedPeer = Omit<Peer, 'at'> & { at: [number, number] | null; said: string };

export interface Seat {
	ref: DocRef;
	read(): { text: string; at: [number, number] | null };
	show(text: string, peers: PlacedPeer[]): boolean;
}

export interface Seated {
	edited(): void;
	moved(): void;
	refresh(): void;
	leave(): void;
}

class Room {
	readonly seats = new Set<Seat>();
	readonly peers = new Map<string, Peer>();
	private timer: ReturnType<typeof setTimeout> | null = null;
	private retry: ReturnType<typeof setTimeout> | null = null;
	private told: string | null = null;

	constructor(readonly ref: DocRef) {}

	tell(seat: Seat): void {
		this.timer ??= setTimeout(() => {
			this.timer = null;
			this.tellNow(seat).catch((e) => console.error('telling others the caret failed', e));
		}, TICK_MS);
	}

	private async tellNow(seat: Seat): Promise<void> {
		if (!this.seats.size) return;
		const { text, at } = seat.read();
		const place = at && (await livePlace(this.ref, text, at));
		if (!this.seats.size) return;
		if (at && !place && this.peers.size) this.tell(seat);
		if (this.told === String(place) || (at && !place && this.told !== null)) return;
		this.told = String(place);
		sayLive({ here: { doc: this.ref.id, at: place } });
	}

	greet(): void {
		this.told = null;
		for (const seat of this.seats) this.tell(seat);
	}

	hear(peer: Peer): void {
		if (!this.peers.has(peer.id)) for (const seat of this.seats) this.tell(seat);
		this.peers.set(peer.id, peer);
		this.show();
	}

	drop(id?: string): void {
		if (id) this.peers.delete(id);
		else this.peers.clear();
		this.show();
	}

	show(): void {
		if (this.retry) clearTimeout(this.retry);
		this.retry = null;
		const peers = [...this.peers.values()];
		livePlaces(
			this.ref,
			peers.map((p) => p.at)
		)
			.then(({ text, places }) => {
				const placed = peers
					.map((p, i) => ({ ...p, at: places[i], said: String(p.at) }))
					.filter((p) => this.peers.has(p.id));
				const shown = [...this.seats].map((seat) => seat.show(text, placed));
				if (shown.includes(false)) this.retry ??= setTimeout(() => this.show(), TICK_MS);
			})
			.catch((e) => console.error('placing live carets failed', e));
	}
}

const rooms = new Map<string, Room>();

export function sitDown(seat: Seat): Seated {
	const { ref } = seat;
	const room = rooms.get(ref.id) ?? new Room(ref);
	rooms.set(ref.id, room);
	room.seats.add(seat);
	room.tell(seat);
	return {
		edited: () => {
			if (room.peers.size) syncEdit(ref.source.id, ref.id);
			room.tell(seat);
		},
		moved: () => room.tell(seat),
		refresh: () => room.peers.size && room.show(),
		leave: () => {
			room.seats.delete(seat);
			if (room.seats.size) return;
			rooms.delete(ref.id);
			sayLive({ away: ref.id });
		}
	};
}

onLive({
	up: () => rooms.forEach((room) => room.greet()),
	down: () => rooms.forEach((room) => room.drop()),
	hear: ({ here, away }) => {
		if (away) rooms.get(away.doc)?.drop(away.id);
		if (!here) return;
		const { doc, ...peer } = here;
		rooms.get(doc)?.hear(peer);
	}
});
