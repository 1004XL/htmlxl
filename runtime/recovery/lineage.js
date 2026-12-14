import { computeSha256Hex } from '../checkpoint/index.js';
import { DRAFT_ENTRY_STATUS } from '../draft/index.js';
import { assertSqliteHeader } from '../sqlite/codec.js';

export async function verifySnapshotIntegrity(snapshot, env = globalThis) {
	if (!snapshot || !(snapshot.bytes instanceof Uint8Array)) {
		return { valid: false, reason: 'Snapshot bytes missing' };
	}
	try {
		assertSqliteHeader(snapshot.bytes);
	} catch (err) {
		return { valid: false, reason: err.message };
	}
	if (snapshot.sha256) {
		const actualHash = await computeSha256Hex(snapshot.bytes, env);
		if (actualHash !== null && actualHash !== snapshot.sha256) {
			return {
				valid: false,
				reason: `Snapshot SHA-256 mismatch (expected ${snapshot.sha256}, got ${actualHash}).`,
			};
		}
	}
	return { valid: true };
}

export async function findLatestValidSnapshot(
	snapshots = [],
	env = globalThis,
) {
	const invalidSnapshots = [];
	for (const snap of snapshots) {
		const check = await verifySnapshotIntegrity(snap, env);
		if (check.valid) {
			return { validSnapshot: snap, invalidSnapshots };
		}
		invalidSnapshots.push({
			snapshotId: snap?.snapshotId || null,
			reason: check.reason,
		});
	}
	return { validSnapshot: null, invalidSnapshots };
}

export function evaluateRecoveryState({
	appId,
	documentId,
	htmlState = 'new',
	htmlIsBackup = false,
	htmlMeta = {},
	validSnapshot = null,
	draftJournal = null,
}) {
	const htmlRevision = Number(htmlMeta.data_revision || 0);
	const htmlLineage = htmlMeta.lineage_id || null;
	const htmlSnapshotId = htmlMeta.snapshot_id || null;

	// FS08 / RC09: Backup HTML must never auto-apply newer snapshots or touch existing document drafts
	if (htmlIsBackup) {
		return {
			action: 'recovery-required',
			reason: 'backup-opened',
			safeAutoRecover: false,
			choices: ['independent-copy', 'open-saved-file', 'defer'],
			details: {
				htmlRevision,
				htmlLineage,
				hasBrowserSnapshot: Boolean(validSnapshot),
			},
		};
	}

	// Check for uncertain draft entries first (never auto-replay!)
	if (
		draftJournal &&
		Array.isArray(draftJournal.entries) &&
		draftJournal.entries.some(
			(e) => e.status === DRAFT_ENTRY_STATUS.UNCERTAIN,
		)
	) {
		return {
			action: 'recovery-required',
			reason: 'uncertain-draft',
			safeAutoRecover: false,
			choices: [
				'keep-current',
				'open-saved-file',
				'independent-copy',
				'defer',
			],
			details: {
				htmlRevision,
				htmlLineage,
				draftLineage: draftJournal.lineageId,
			},
		};
	}

	const snapMatchesDoc =
		validSnapshot &&
		validSnapshot.appId === appId &&
		validSnapshot.documentId === documentId;

	if (snapMatchesDoc) {
		// Same documentId with DIFFERENT lineage -> Conflict (RC03/RC04: never judge by revision/time alone!)
		if (
			htmlState === 'embedded' &&
			htmlLineage &&
			validSnapshot.lineageId &&
			validSnapshot.lineageId !== htmlLineage
		) {
			return {
				action: 'conflict',
				reason: 'lineage-diverged',
				safeAutoRecover: false,
				choices: [
					'keep-current',
					'open-saved-file',
					'save-as',
					'independent-copy',
					'defer',
				],
				details: {
					htmlRevision,
					htmlLineage,
					htmlSnapshotId,
					snapshotRevision: validSnapshot.dataRevision,
					snapshotLineage: validSnapshot.lineageId,
					snapshotId: validSnapshot.snapshotId,
				},
			};
		}

		// Same documentId and same revision but different snapshot ID -> Conflict (branch at same rev!)
		if (
			htmlState === 'embedded' &&
			htmlSnapshotId &&
			validSnapshot.snapshotId &&
			validSnapshot.dataRevision === htmlRevision &&
			validSnapshot.snapshotId !== htmlSnapshotId
		) {
			return {
				action: 'conflict',
				reason: 'same-revision-different-snapshot',
				safeAutoRecover: false,
				choices: [
					'keep-current',
					'open-saved-file',
					'save-as',
					'independent-copy',
					'defer',
				],
				details: {
					htmlRevision,
					htmlSnapshotId,
					snapshotRevision: validSnapshot.dataRevision,
					snapshotId: validSnapshot.snapshotId,
				},
			};
		}

		// HTML file is NEWER than browser snapshot (e.g. edited elsewhere and copied back!)
		if (
			htmlState === 'embedded' &&
			htmlRevision > validSnapshot.dataRevision
		) {
			// Safe to use the newer HTML file if no conflicting pending drafts exist on the stale snapshot
			const hasPendingDraft =
				draftJournal &&
				draftJournal.entries?.some(
					(e) => e.status === DRAFT_ENTRY_STATUS.PENDING,
				);
			if (hasPendingDraft) {
				return {
					action: 'conflict',
					reason: 'html-newer-with-pending-draft',
					safeAutoRecover: false,
					choices: [
						'open-saved-file',
						'keep-current',
						'independent-copy',
						'defer',
					],
					details: {
						htmlRevision,
						snapshotRevision: validSnapshot.dataRevision,
					},
				};
			}
			return {
				action: 'clean',
				reason: 'html-is-latest',
				safeAutoRecover: false,
				choices: [],
				details: { htmlRevision },
			};
		}

		// Snapshot is strictly ahead of HTML on proven matching lineage (or initial new HTML)
		if (htmlState === 'new' || validSnapshot.dataRevision > htmlRevision) {
			const draftMatchesSnap =
				!draftJournal ||
				draftJournal.lineageId === validSnapshot.lineageId;
			if (!draftMatchesSnap) {
				return {
					action: 'conflict',
					reason: 'draft-lineage-mismatch',
					safeAutoRecover: false,
					choices: [
						'keep-current',
						'open-saved-file',
						'independent-copy',
						'defer',
					],
					details: {
						snapshotLineage: validSnapshot.lineageId,
						draftLineage: draftJournal.lineageId,
					},
				};
			}
			return {
				action: 'safe-auto-recover',
				reason: 'snapshot-ahead-same-lineage',
				safeAutoRecover: true,
				useSnapshot: validSnapshot,
				replayDraft: Boolean(
					draftJournal && draftJournal.entries?.length > 0,
				),
				choices: [],
				details: {
					htmlRevision,
					snapshotRevision: validSnapshot.dataRevision,
					snapshotId: validSnapshot.snapshotId,
				},
			};
		}
	}

	// No newer snapshot, check Draft on HTML base
	if (draftJournal && draftJournal.entries?.length > 0) {
		if (
			htmlState === 'embedded' &&
			htmlLineage &&
			draftJournal.lineageId !== htmlLineage
		) {
			return {
				action: 'conflict',
				reason: 'draft-lineage-mismatch',
				safeAutoRecover: false,
				choices: ['open-saved-file', 'independent-copy', 'defer'],
				details: {
					htmlLineage,
					draftLineage: draftJournal.lineageId,
				},
			};
		}
		return {
			action: 'safe-auto-recover',
			reason: 'unapplied-draft-same-lineage',
			safeAutoRecover: true,
			useSnapshot: null,
			replayDraft: true,
			choices: [],
			details: { htmlRevision },
		};
	}

	return {
		action: 'clean',
		reason: 'up-to-date',
		safeAutoRecover: false,
		choices: [],
		details: { htmlRevision },
	};
}
