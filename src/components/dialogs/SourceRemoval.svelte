<script lang="ts">
	import ConfirmDialog from './ConfirmDialog.svelte';
	import { describeError } from '#lib/overlays.svelte.js';
	import { removeSource, sourceName, type Source } from '#lib/models/Source.js';
	import { deleteCloudSource, removeSyncedSource } from '#lib/services/cloud.js';
	import { cloudStatus } from '#lib/services/cloudStatus.svelte.js';
	import { select } from '#lib/services/db.js';

	let {
		onDone,
		onError
	}: {
		onDone?: (s: Source) => void;
		onError: (message: string) => void;
	} = $props();

	interface Ask {
		source: Source;
		title: string;
		body: string;
		action: string;
		danger: boolean;
		run: () => Promise<void>;
	}

	const BIN = navigator.userAgent.includes('Windows') ? 'Recycle Bin' : 'Trash';

	let ask: Ask | null = $state(null);
	let open = $state(false);

	function show(next: Ask) {
		ask = next;
		open = true;
	}

	export function remove(s: Source) {
		const name = sourceName(s);
		if (cloudStatus.synced.has(s.id)) {
			return show({
				source: s,
				title: `Remove ${name} from this device?`,
				body: `It stays on your account and your other devices. The copy on this device moves to the ${BIN}.`,
				action: 'Remove',
				danger: false,
				run: () => removeSyncedSource(s.id)
			});
		}
		show({
			source: s,
			title: `Remove ${name} from Limestone?`,
			body: 'The folder and everything in it stay where they are.',
			action: 'Remove',
			danger: false,
			run: () => removeSource(s.id)
		});
	}

	export async function erase(s: Source) {
		const name = sourceName(s);
		const [row] = await select<{ c: number }>(
			`SELECT COUNT(*) as c FROM documents WHERE source_id = ?1 AND deleted_at IS NULL`,
			[s.id]
		).catch(() => []);
		const notes = !row ? 'its notes' : row.c === 1 ? 'its 1 note' : `its ${row.c} notes`;
		if (!cloudStatus.synced.has(s.id)) {
			return show({
				source: s,
				title: `Delete ${name}?`,
				body: `The folder and ${notes} move to the ${BIN}.`,
				action: 'Delete',
				danger: true,
				run: () => removeSource(s.id, true)
			});
		}
		if (!cloudStatus.signedIn) {
			return onError('Sign in to delete a synced source from all your devices.');
		}
		if (cloudStatus.sources.get(s.id)?.phase === 'unconfirmed') {
			return onError('Confirm your email to delete a synced source from all your devices.');
		}
		show({
			source: s,
			title: `Delete ${name} from all your devices?`,
			body: `${name} and ${notes} are removed from your account. Other devices move their copy to their ${BIN}, or keep it and stop syncing if it has unsynced changes or sits in a folder you chose.`,
			action: 'Delete',
			danger: true,
			run: () => deleteCloudSource(s.id)
		});
	}

	async function run() {
		const current = ask;
		if (!current) return;
		try {
			await current.run();
		} catch (e) {
			const fallback = current.danger
				? "That source couldn't be deleted. Check your connection and try again."
				: "That source couldn't be removed.";
			onError(describeError(e, fallback));
			return;
		}
		onDone?.(current.source);
	}
</script>

<ConfirmDialog
	bind:open
	title={ask?.title ?? ''}
	body={ask?.body ?? ''}
	action={ask?.action ?? ''}
	danger={ask?.danger}
	onConfirm={run}
/>
