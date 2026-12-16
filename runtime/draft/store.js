import { ERROR_CODES, HtmlXLError } from '../core/errors.js';

const IDB_NAME = 'HtmlXL';
const IDB_VERSION = 1;
const STORE_DRAFTS = 'drafts';
const STORE_CHECKPOINTS = 'checkpoints';
const MAX_SNAPSHOTS = 2;

export function makeDraftKey(appId, documentId) {
	return `htmlxl:${appId}:${documentId}:draft`;
}

export function makeCheckpointKey(appId, documentId) {
	return `htmlxl:${appId}:${documentId}:checkpoint`;
}

function openBrowserIdb(idbFactory) {
	return new Promise((resolve, reject) => {
		if (!idbFactory) {
			reject(
				new HtmlXLError(
					ERROR_CODES.CHECKPOINT_FAILED,
					'IndexedDB is unavailable.',
					{ module: 'draft' },
				),
			);
			return;
		}
		const req = idbFactory.open(IDB_NAME, IDB_VERSION);
		req.onupgradeneeded = () => {
			const db = req.result;
			if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
				db.createObjectStore(STORE_DRAFTS);
			}
			if (!db.objectStoreNames.contains(STORE_CHECKPOINTS)) {
				db.createObjectStore(STORE_CHECKPOINTS);
			}
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () =>
			reject(
				new HtmlXLError(
					ERROR_CODES.CHECKPOINT_FAILED,
					`IndexedDB open failed: ${req.error?.message || 'unknown'}`,
					{ module: 'draft', cause: req.error },
				),
			);
	});
}

function runIdbRead(idbFactory, storeName, key) {
	return openBrowserIdb(idbFactory).then(
		(db) =>
			new Promise((resolve, reject) => {
				try {
					const tx = db.transaction(storeName, 'readonly');
					const req = tx.objectStore(storeName).get(key);
					req.onsuccess = () => resolve(req.result ?? null);
					req.onerror = () => reject(req.error);
					tx.oncomplete = () => db.close();
					tx.onerror = () => {
						db.close();
						reject(tx.error);
					};
					tx.onabort = () => {
						db.close();
						reject(tx.error || new Error('IDB_READ_ABORTED'));
					};
				} catch (err) {
					db.close();
					reject(err);
				}
			}),
	);
}

function runIdbWrite(idbFactory, storeName, key, value) {
	return openBrowserIdb(idbFactory).then(
		(db) =>
			new Promise((resolve, reject) => {
				try {
					let tx;
					try {
						tx = db.transaction(storeName, 'readwrite', {
							durability: 'strict',
						});
					} catch {
						tx = db.transaction(storeName, 'readwrite');
					}
					tx.objectStore(storeName).put(value, key);
					tx.oncomplete = () => {
						db.close();
						resolve();
					};
					tx.onerror = () => {
						db.close();
						reject(
							new HtmlXLError(
								ERROR_CODES.CHECKPOINT_FAILED,
								`IndexedDB write failed: ${tx.error?.message || 'unknown'}`,
								{ module: 'draft', cause: tx.error },
							),
						);
					};
					tx.onabort = () => {
						db.close();
						reject(
							new HtmlXLError(
								ERROR_CODES.CHECKPOINT_FAILED,
								`IndexedDB transaction aborted: ${tx.error?.message || 'unknown'}`,
								{ module: 'draft', cause: tx.error },
							),
						);
					};
				} catch (err) {
					db.close();
					reject(err);
				}
			}),
	);
}

function runIdbDelete(idbFactory, storeName, key) {
	return openBrowserIdb(idbFactory).then(
		(db) =>
			new Promise((resolve, reject) => {
				try {
					const tx = db.transaction(storeName, 'readwrite');
					tx.objectStore(storeName).delete(key);
					tx.oncomplete = () => {
						db.close();
						resolve();
					};
					tx.onerror = () => {
						db.close();
						reject(tx.error);
					};
					tx.onabort = () => {
						db.close();
						reject(tx.error || new Error('IDB_DELETE_ABORTED'));
					};
				} catch (err) {
					db.close();
					reject(err);
				}
			}),
	);
}

export function createBrowserStorageBackend(env = globalThis) {
	const ls = (() => {
		try {
			return env.localStorage ?? null;
		} catch {
			return null;
		}
	})();
	const idb = (() => {
		try {
			return env.indexedDB ?? null;
		} catch {
			return null;
		}
	})();

	return {
		async readDraftLS(key) {
			if (!ls) return null;
			const raw = ls.getItem(key);
			return raw ? JSON.parse(raw) : null;
		},
		async writeDraftLS(key, journal) {
			if (!ls) {
				throw new HtmlXLError(
					ERROR_CODES.DRAFT_WRITE_FAILED,
					'LocalStorage is unavailable.',
					{ module: 'draft' },
				);
			}
			try {
				ls.setItem(key, JSON.stringify(journal));
			} catch (err) {
				throw new HtmlXLError(
					ERROR_CODES.DRAFT_WRITE_FAILED,
					`LocalStorage draft write failed: ${err.message}`,
					{ module: 'draft', cause: err },
				);
			}
		},
		async removeDraftLS(key) {
			if (!ls) return;
			ls.removeItem(key);
		},
		async readDraftIDB(key) {
			if (!idb) return null;
			return runIdbRead(idb, STORE_DRAFTS, key);
		},
		async writeDraftIDB(key, journal) {
			if (!idb) {
				throw new HtmlXLError(
					ERROR_CODES.DRAFT_WRITE_FAILED,
					'IndexedDB draft fallback is unavailable.',
					{ module: 'draft' },
				);
			}
			await runIdbWrite(idb, STORE_DRAFTS, key, journal);
		},
		async removeDraftIDB(key) {
			if (!idb) return;
			await runIdbDelete(idb, STORE_DRAFTS, key);
		},
		async readCheckpointsIDB(key) {
			if (!idb) return null;
			return runIdbRead(idb, STORE_CHECKPOINTS, key);
		},
		async writeCheckpointsIDB(key, record) {
			if (!idb) {
				throw new HtmlXLError(
					ERROR_CODES.CHECKPOINT_FAILED,
					'IndexedDB checkpoint storage is unavailable.',
					{ module: 'checkpoint' },
				);
			}
			await runIdbWrite(idb, STORE_CHECKPOINTS, key, record);
		},
		async removeCheckpointsIDB(key) {
			if (!idb) return;
			await runIdbDelete(idb, STORE_CHECKPOINTS, key);
		},
	};
}

export function createPersistenceStore({
	appId,
	documentId,
	backend = createBrowserStorageBackend(),
	cryptoCodec = null,
} = {}) {
	const draftKey = makeDraftKey(appId, documentId);
	const checkpointKey = makeCheckpointKey(appId, documentId);

	let lsAvailable = true;
	let idbAvailable = true;
	let draftMedium = 'localStorage'; // 'localStorage' | 'indexedDB' | 'none'
	let activeCryptoCodec = cryptoCodec;

	function getStorageMode() {
		if (lsAvailable && idbAvailable) return 'normal';
		if (lsAvailable || idbAvailable) return 'fallback';
		return 'manual-only';
	}

	async function saveDraft(journal) {
		const payload =
			activeCryptoCodec && activeCryptoCodec.isActive()
				? await activeCryptoCodec.encryptDraft(journal)
				: journal;
		if (draftMedium === 'localStorage' && lsAvailable) {
			try {
				await backend.writeDraftLS(draftKey, payload);
				return {
					medium: 'localStorage',
					storageMode: getStorageMode(),
				};
			} catch (lsErr) {
				lsAvailable = false;
				if (!idbAvailable) {
					draftMedium = 'none';
					throw lsErr;
				}
				// ST07: Attempt one-way fallback to IndexedDB draft; only clear LS after IDB confirms write
				try {
					await backend.writeDraftIDB(draftKey, payload);
					draftMedium = 'indexedDB';
					try {
						await backend.removeDraftLS(draftKey);
					} catch {
						// ignore best-effort cleanup of failed LS
					}
					return {
						medium: 'indexedDB',
						storageMode: getStorageMode(),
						fallbackFrom: 'localStorage',
					};
				} catch (idbErr) {
					idbAvailable = false;
					draftMedium = 'none';
					throw new HtmlXLError(
						ERROR_CODES.DRAFT_WRITE_FAILED,
						`Both LocalStorage and IndexedDB draft persistence failed: ${idbErr.message}`,
						{ module: 'draft', cause: idbErr },
					);
				}
			}
		}

		if (draftMedium === 'indexedDB' && idbAvailable) {
			try {
				await backend.writeDraftIDB(draftKey, payload);
				return { medium: 'indexedDB', storageMode: getStorageMode() };
			} catch (idbErr) {
				idbAvailable = false;
				draftMedium = 'none';
				throw new HtmlXLError(
					ERROR_CODES.DRAFT_WRITE_FAILED,
					`IndexedDB draft write failed: ${idbErr.message}`,
					{ module: 'draft', cause: idbErr },
				);
			}
		}

		throw new HtmlXLError(
			ERROR_CODES.DRAFT_WRITE_FAILED,
			'No browser draft storage medium is available.',
			{ module: 'draft' },
		);
	}

	async function loadDraft() {
		let lsJournal = null;
		let idbJournal = null;
		try {
			lsJournal = await backend.readDraftLS(draftKey);
		} catch {
			lsAvailable = false;
		}
		try {
			idbJournal = await backend.readDraftIDB(draftKey);
		} catch {
			idbAvailable = false;
		}
		if (!lsAvailable && idbAvailable) {
			draftMedium = 'indexedDB';
		} else if (!lsAvailable && !idbAvailable) {
			draftMedium = 'none';
		}
		if (activeCryptoCodec && activeCryptoCodec.isActive()) {
			if (lsJournal) {
				if (lsJournal.encrypted === true) {
					try {
						lsJournal =
							await activeCryptoCodec.decryptDraft(lsJournal);
					} catch {
						lsJournal = null;
					}
				} else {
					// PR04: Refuse plaintext draft downgrade when encryption is active
					lsJournal = null;
				}
			}
			if (idbJournal) {
				if (idbJournal.encrypted === true) {
					try {
						idbJournal =
							await activeCryptoCodec.decryptDraft(idbJournal);
					} catch {
						idbJournal = null;
					}
				} else {
					idbJournal = null;
				}
			}
		} else {
			if (lsJournal?.encrypted === true) {
				lsJournal = null;
			}
			if (idbJournal?.encrypted === true) {
				idbJournal = null;
			}
		}
		return { lsJournal, idbJournal };
	}

	async function clearDraft() {
		const errors = [];
		try {
			await backend.removeDraftLS(draftKey);
		} catch (err) {
			errors.push(err);
		}
		try {
			await backend.removeDraftIDB(draftKey);
		} catch (err) {
			errors.push(err);
		}
		if (errors.length > 0) {
			throw new HtmlXLError(
				ERROR_CODES.DRAFT_WRITE_FAILED,
				`Failed to clean up draft storage: ${errors[0].message}`,
				{ module: 'draft', cause: errors[0] },
			);
		}
	}

	async function saveSnapshot(snapshot) {
		if (!idbAvailable) {
			throw new HtmlXLError(
				ERROR_CODES.CHECKPOINT_FAILED,
				'IndexedDB snapshot storage is unavailable.',
				{ module: 'checkpoint' },
			);
		}
		const storedSnapshot =
			activeCryptoCodec && activeCryptoCodec.isActive()
				? await activeCryptoCodec.encryptSnapshot(snapshot)
				: snapshot;
		let existing = null;
		try {
			existing = await backend.readCheckpointsIDB(checkpointKey);
		} catch {
			existing = null;
		}

		const history = Array.isArray(existing?.snapshots)
			? [...existing.snapshots]
			: [];
		// RC07: Keep latest + previous valid snapshot (max 2); write new list atomically before replacing
		const nextSnapshots = [storedSnapshot, ...history].slice(
			0,
			MAX_SNAPSHOTS,
		);
		const record = {
			formatVersion: 1,
			appId,
			documentId,
			updatedAt: new Date().toISOString(),
			snapshots: nextSnapshots,
		};

		try {
			await backend.writeCheckpointsIDB(checkpointKey, record);
			return record;
		} catch (err) {
			idbAvailable = false;
			throw new HtmlXLError(
				ERROR_CODES.CHECKPOINT_FAILED,
				`Failed to persist checkpoint snapshot to IndexedDB: ${err.message}`,
				{ module: 'checkpoint', cause: err },
			);
		}
	}

	async function loadRawSnapshots() {
		try {
			const record = await backend.readCheckpointsIDB(checkpointKey);
			return Array.isArray(record?.snapshots) ? record.snapshots : [];
		} catch {
			return [];
		}
	}

	async function loadSnapshots() {
		const rawList = await loadRawSnapshots();
		if (!(activeCryptoCodec && activeCryptoCodec.isActive())) {
			return rawList.filter((s) => !s?.encrypted);
		}
		const decrypted = [];
		for (const item of rawList) {
			if (!item?.encrypted) continue;
			try {
				const plain = await activeCryptoCodec.decryptSnapshot(item);
				if (plain) decrypted.push(plain);
			} catch {
				// Different keyEpoch or tampered snapshot; skipped from matching list
			}
		}
		return decrypted;
	}

	async function clearSnapshots() {
		if (typeof backend.removeCheckpointsIDB === 'function') {
			await backend.removeCheckpointsIDB(checkpointKey);
		} else {
			await backend.writeCheckpointsIDB(checkpointKey, {
				formatVersion: 1,
				appId,
				documentId,
				updatedAt: new Date().toISOString(),
				snapshots: [],
			});
		}
	}

	return {
		draftKey,
		checkpointKey,
		setCryptoCodec(codec) {
			activeCryptoCodec = codec ?? null;
		},
		getStorageMode,
		getCapabilities() {
			return {
				localStorage: lsAvailable,
				indexedDB: idbAvailable,
				draftMedium,
			};
		},
		saveDraft,
		loadDraft,
		clearDraft,
		saveSnapshot,
		loadSnapshots,
		loadRawSnapshots,
		clearSnapshots,
	};
}
