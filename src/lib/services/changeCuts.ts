import { decodeChange } from '@automerge/automerge/slim';

const CHANGE = 1;
const PRED_COUNTER = 115;

class Reader {
	at = 0;
	constructor(private bytes: Uint8Array) {}

	private leb(signed: boolean): number {
		let value = 0;
		let scale = 1;
		let byte: number;
		do {
			byte = this.bytes[this.at++];
			value += (byte & 0x7f) * scale;
			scale *= 128;
		} while (byte & 0x80);
		return signed && byte & 0x40 ? value - scale : value;
	}

	uint = () => this.leb(false);
	int = () => this.leb(true);
	skip = (n: number) => void (this.at += n);
}

function predCounters(bytes: Uint8Array): number[] {
	const r = new Reader(bytes);
	r.skip(8);
	if (bytes[r.at++] !== CHANGE) throw new Error('not a plain change');
	r.uint();
	r.skip(r.uint() * 32);
	r.skip(r.uint());
	r.uint();
	r.uint();
	r.int();
	r.skip(r.uint());
	for (let actors = r.uint(); actors > 0; actors--) r.skip(r.uint());
	const columns = Array.from({ length: r.uint() }, () => ({ spec: r.uint(), size: r.uint() }));
	const found = columns.findIndex((c) => c.spec === PRED_COUNTER);
	if (found < 0) return [];
	for (const { size } of columns.slice(0, found)) r.skip(size);
	const end = r.at + columns[found].size;
	const out: number[] = [];
	let last = 0;
	while (r.at < end) {
		const run = r.int();
		if (run === 0) r.uint();
		else if (run > 0) for (let i = 0, step = r.int(); i < run; i++) out.push((last += step));
		else for (let i = run; i < 0; i++) out.push((last += r.int()));
	}
	if (r.at !== end) throw new Error('misread column');
	return out;
}

export function cutsIn(bytes: Uint8Array): number[] {
	try {
		return predCounters(bytes);
	} catch {
		const { ops } = decodeChange(bytes);
		return ops.flatMap((op) =>
			op.action === 'del' && 'elemId' in op ? parseInt(String(op.elemId)) : []
		);
	}
}
