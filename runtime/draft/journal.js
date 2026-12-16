import { encodeDraftParams } from './codec.js';

export const DRAFT_ENTRY_STATUS = Object.freeze({
	PENDING: 'pending',
	APPLIED: 'applied',
	CANCELLED: 'cancelled',
	UNCERTAIN: 'uncertain',
});

export function generateId(prefix) {
	if (typeof globalThis.crypto?.randomUUID === 'function') {
		return `${prefix}-${globalThis.crypto.randomUUID()}`;
	}
	if (typeof globalThis.crypto?.getRandomValues === 'function') {
		const bytes = new Uint8Array(16);
		globalThis.crypto.getRandomValues(bytes);
		const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(
			'',
		);
		return `${prefix}-${hex}`;
	}
	return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createDraftJournal({
	appId,
	documentId,
	schemaVersion = 1,
	lineageId = generateId('lin'),
	baseRevision = 0,
	appliedThrough = 0,
	nextSequence = 1,
	entries = [],
} = {}) {
	return {
		formatVersion: 1,
		appId,
		documentId,
		schemaVersion,
		lineageId,
		baseRevision,
		appliedThrough,
		nextSequence,
		entries: entries.map((e) => ({ ...e })),
	};
}

export function appendDraftEntry(
	journal,
	{
		mode = 'deferred',
		key = null,
		replaceable = false,
		operations,
		frozenThroughSeq = 0,
	},
) {
	const encodedOps = operations.map((op) => ({
		sql: op.sql,
		params: encodeDraftParams(op.params),
	}));

	// ST03: Safe coalescing ONLY for explicitly replaceable consecutive deferred entry with identical key
	const last = journal.entries[journal.entries.length - 1];
	const canCoalesce =
		mode === 'deferred' &&
		replaceable === true &&
		typeof key === 'string' &&
		key.length > 0 &&
		last &&
		last.mode === 'deferred' &&
		last.replaceable === true &&
		last.key === key &&
		last.status === DRAFT_ENTRY_STATUS.PENDING &&
		last.sequence > frozenThroughSeq;

	if (canCoalesce) {
		const updated = {
			...last,
			operationId: generateId('op'),
			operations: encodedOps,
			updatedAt: new Date().toISOString(),
		};
		journal.entries[journal.entries.length - 1] = updated;
		return { entry: updated, coalesced: true };
	}

	const seq = journal.nextSequence;
	journal.nextSequence += 1;
	const entry = {
		operationId: generateId('op'),
		lineageId: journal.lineageId,
		sequence: seq,
		mode,
		key: typeof key === 'string' && key.length > 0 ? key : null,
		replaceable: Boolean(replaceable && mode === 'deferred'),
		operations: encodedOps,
		status: DRAFT_ENTRY_STATUS.PENDING,
		createdAt: new Date().toISOString(),
	};
	journal.entries.push(entry);
	return { entry, coalesced: false };
}

export function markEntryStatus(journal, operationId, nextStatus) {
	const entry = journal.entries.find((e) => e.operationId === operationId);
	if (!entry) return null;
	entry.status = nextStatus;
	entry.updatedAt = new Date().toISOString();
	journal.appliedThrough = computeAppliedThrough(
		journal.entries,
		journal.appliedThrough,
	);
	return entry;
}

export function computeAppliedThrough(entries, floorSeq = 0) {
	let frontier = floorSeq;
	const sorted = [...entries].sort((a, b) => a.sequence - b.sequence);
	for (const entry of sorted) {
		if (entry.sequence <= frontier) {
			continue;
		}
		if (
			entry.status === DRAFT_ENTRY_STATUS.APPLIED ||
			entry.status === DRAFT_ENTRY_STATUS.CANCELLED
		) {
			frontier = entry.sequence;
		} else {
			// Stop before any pending or uncertain entry — never advance frontier past unresolved gaps (ST06)
			break;
		}
	}
	return frontier;
}

export function pruneConfirmedEntries(journal, confirmedThroughSeq) {
	journal.entries = journal.entries.filter((entry) => {
		if (entry.sequence > confirmedThroughSeq) {
			return true;
		}
		return (
			entry.status !== DRAFT_ENTRY_STATUS.APPLIED &&
			entry.status !== DRAFT_ENTRY_STATUS.CANCELLED
		);
	});
}
