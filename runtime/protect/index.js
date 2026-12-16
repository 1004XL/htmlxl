import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import { setD1Guard } from '../d1/index.js';
import { makeCheckpointKey } from '../draft/index.js';
import { getStorageInternal } from '../selfsave/index.js';
import {
	assertWebCrypto,
	base64ToBytes,
	bytesToBase64,
	createKeySession,
	decryptDraftJournal,
	decryptEnvelope,
	decryptEnvelopeWithPassphrase,
	DEFAULT_PBKDF2_ITERATIONS,
	encryptDraftJournal,
	encryptEnvelope,
	isHxlEncBytes,
	MIN_PASSPHRASE_LENGTH,
	parseEnvelopeHeader,
	unlockKeySession,
	validatePassphrase,
} from './crypto.js';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function packSnapshotPayload(snapshot) {
	const metaObj = {
		snapshotId: snapshot.snapshotId,
		parentSnapshotId: snapshot.parentSnapshotId ?? null,
		lineageId: snapshot.lineageId ?? null,
		appId: snapshot.appId,
		documentId: snapshot.documentId,
		schemaVersion: snapshot.schemaVersion,
		dataRevision: snapshot.dataRevision,
		appliedThrough: snapshot.appliedThrough,
		sha256: snapshot.sha256 ?? null,
		byteLength: snapshot.byteLength,
		createdAt: snapshot.createdAt,
	};
	const metaBytes = textEncoder.encode(JSON.stringify(metaObj));
	const dbBytes =
		snapshot.bytes instanceof Uint8Array
			? snapshot.bytes
			: new Uint8Array(snapshot.bytes);
	const out = new Uint8Array(4 + metaBytes.byteLength + dbBytes.byteLength);
	const view = new DataView(out.buffer);
	view.setUint32(0, metaBytes.byteLength, false);
	out.set(metaBytes, 4);
	out.set(dbBytes, 4 + metaBytes.byteLength);
	return out;
}

function unpackSnapshotPayload(packedBytes) {
	if (!(packedBytes instanceof Uint8Array) || packedBytes.byteLength < 5) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Decrypted snapshot payload is truncated.',
			{ module: 'protect' },
		);
	}
	const view = new DataView(
		packedBytes.buffer,
		packedBytes.byteOffset,
		packedBytes.byteLength,
	);
	const metaLen = view.getUint32(0, false);
	const metaEnd = 4 + metaLen;
	if (metaLen === 0 || metaEnd > packedBytes.byteLength) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Decrypted snapshot metadata length is invalid.',
			{ module: 'protect' },
		);
	}
	const meta = JSON.parse(
		textDecoder.decode(packedBytes.subarray(4, metaEnd)),
	);
	const bytes = packedBytes.slice(metaEnd);
	return {
		...meta,
		bytes,
	};
}

export function createProtectModule(options = {}) {
	const env = options.env ?? globalThis;
	const pbkdf2Iterations =
		options.iterations ?? DEFAULT_PBKDF2_ITERATIONS;

	return {
		id: 'protect',
		requires: [],
		requiresAny: ['storage', 'sqlite', 'd1'],
		conflicts: [],
		apiKey: 'protect',

		async init(context) {
			// PR02 / P05: Fail closed immediately if Web Crypto is unavailable
			assertWebCrypto(env);

			const appId = context.info.appId;
			const protectConfig = context.config.protect ?? {};
			const mode = protectConfig.mode ?? 'optional';
			let autoLockMinutes = protectConfig.autoLockMinutes ?? 0;

			const storageApi = context.getModuleApi('storage');
			const storageInternal = getStorageInternal(storageApi);
			const d1Api = context.getModuleApi('d1') ?? null;

			const hasSqlite = Boolean(storageInternal);
			const hasD1 = Boolean(d1Api);

			let session = null; // { keyEpoch, keyBundle, dekKey }
			let protectionEnabled = false;
			let state = 'unlocked'; // 'unlocked' | 'locked' | 'needs-setup'
			let lastDocumentId = null;
			let deferredMountRunner = null;
			let idleTimerId = null;
			let disposed = false;

			function emitEvent(type, detail) {
				const EventCtor = env.CustomEvent ?? globalThis.CustomEvent;
				if (context.events && typeof EventCtor === 'function') {
					context.events.dispatchEvent(new EventCtor(type, { detail }));
				}
			}

			function clearIdleTimer() {
				if (idleTimerId !== null) {
					clearTimeout(idleTimerId);
					idleTimerId = null;
				}
			}

			function scheduleIdleTimer() {
				clearIdleTimer();
				if (
					disposed ||
					!protectionEnabled ||
					state !== 'unlocked' ||
					!Number.isFinite(autoLockMinutes) ||
					autoLockMinutes <= 0
				) {
					return;
				}
				const ms = Math.max(1000, Math.round(autoLockMinutes * 60_000));
				idleTimerId = setTimeout(() => {
					idleTimerId = null;
					if (!disposed && state === 'unlocked' && protectionEnabled) {
						lock().catch(() => {});
					}
				}, ms);
			}

			const onUserActivity = () => {
				if (!disposed && protectionEnabled && state === 'unlocked') {
					scheduleIdleTimer();
				}
			};
			env.document?.addEventListener?.('pointerdown', onUserActivity, {
				passive: true,
			});
			env.document?.addEventListener?.('keydown', onUserActivity, {
				passive: true,
			});

			function assertUnlockedWithSession() {
				if (!protectionEnabled || state !== 'unlocked' || !session) {
					throw new HtmlXLError(
						ERROR_CODES.PROTECT_LOCKED,
						'Protect vault is locked. Unlock or setup a passphrase first.',
						{ module: 'protect' },
					);
				}
			}

			async function runDeferredMountIfPending() {
				if (typeof deferredMountRunner === 'function') {
					const runner = deferredMountRunner;
					deferredMountRunner = null;
					await runner();
				}
			}

			// Helper: create encrypted store codec bound to current in-memory session
			function createStoreCryptoCodec(documentId) {
				return {
					isActive: () =>
						Boolean(
							protectionEnabled &&
								state === 'unlocked' &&
								session?.dekKey,
						),
					async encryptDraft(journal) {
						return encryptDraftJournal(journal, session, {
							appId,
							documentId,
							env,
						});
					},
					async decryptDraft(record) {
						return decryptDraftJournal(record, session, {
							appId,
							documentId,
							env,
						});
					},
					async encryptSnapshot(snapshot) {
						const packed = packSnapshotPayload(snapshot);
						const envelopeBytes = await encryptEnvelope(
							packed,
							session,
							{
								appId,
								scopeId: documentId,
								purpose: 'snapshot',
								env,
							},
						);
						return {
							encrypted: true,
							format: 'HXLENC-SNAP-1',
							keyEpoch: session.keyEpoch,
							snapshotId: snapshot.snapshotId,
							appId,
							documentId,
							byteLength: envelopeBytes.byteLength,
							createdAt: snapshot.createdAt,
							envelopeBytes,
						};
					},
					async decryptSnapshot(storedRecord) {
						if (!storedRecord?.encrypted) return null;
						const rawEnv =
							storedRecord.envelopeBytes instanceof Uint8Array
								? storedRecord.envelopeBytes
								: new Uint8Array(storedRecord.envelopeBytes);
						const { bytes } = await decryptEnvelope(
							rawEnv,
							session,
							{
								appId,
								scopeId: documentId,
								purpose: 'snapshot',
								env,
							},
						);
						return unpackSnapshotPayload(bytes);
					},
				};
			}

			// Wire bridge into sqlite/selfsave storage if active
			if (hasSqlite) {
				storageInternal.setProtectBridge({
					isEncrypted: () => protectionEnabled,
					async encryptDbBytes(plainBytes, documentId) {
						assertUnlockedWithSession();
						return encryptEnvelope(plainBytes, session, {
							appId,
							scopeId: documentId,
							purpose: 'db',
							env,
						});
					},
					async decryptExternalDb(envelopeBytes, passphrase) {
						const { bytes } = await decryptEnvelopeWithPassphrase(
							envelopeBytes,
							passphrase,
							{ appId, scopeId: null, purpose: 'db', env },
						);
						return bytes;
					},
					createStoreCryptoCodec,
				});
			}

			// Wire lock guard into D1 if active (PR08)
			if (hasD1) {
				setD1Guard(d1Api, ({ options: reqOpts }) => {
					if (reqOpts?.protected === false) return;
					if (protectionEnabled && state !== 'unlocked') {
						throw new HtmlXLError(
							ERROR_CODES.PROTECT_LOCKED,
							'D1 request blocked while HtmlXL.protect is locked. Unlock first or pass { protected: false } for public key-bundle bootstrap (PR08).',
							{ module: 'protect' },
						);
					}
					if (mode === 'required' && state !== 'unlocked') {
						throw new HtmlXLError(
							ERROR_CODES.PROTECT_LOCKED,
							'D1 request blocked until HtmlXL.protect is initialized or unlocked (PR08).',
							{ module: 'protect' },
						);
					}
				});
			}

			// Determine initial lock state on boot
			let deferMount = false;
			if (hasSqlite) {
				const dbBlock = storageInternal.dbBlock;
				if (dbBlock.isEncrypted) {
					protectionEnabled = true;
					state = 'locked';
					deferMount = true;
					if (dbBlock.bytes && isHxlEncBytes(dbBlock.bytes)) {
						try {
							const parsed = parseEnvelopeHeader(dbBlock.bytes);
							lastDocumentId = parsed.header.scopeId || null;
						} catch {
							// handled on unlock
						}
					}
				} else if (mode === 'required') {
					protectionEnabled = true;
					state = 'needs-setup';
					deferMount = true;
					lastDocumentId = storageInternal.resolveInitialDocumentId();
				} else {
					protectionEnabled = false;
					state = 'unlocked';
					lastDocumentId = storageInternal.getDocumentId();
				}
			} else if (hasD1) {
				if (mode === 'required') {
					protectionEnabled = true;
					state = 'locked';
					deferMount = true;
				} else {
					protectionEnabled = false;
					state = 'unlocked';
				}
			}

			// Read raw encrypted IDB snapshots for a documentId (for keyEpoch crash recovery & reopenAfterLock)
			async function readRawIdbSnapshots(documentId) {
				if (!hasSqlite || !documentId) return [];
				try {
					const key = makeCheckpointKey(appId, documentId);
					const rec =
						await storageInternal.storageBackend.readCheckpointsIDB(
							key,
						);
					return Array.isArray(rec?.snapshots) ? rec.snapshots : [];
				} catch {
					return [];
				}
			}

			async function tryDecryptSnapshotWithPassphrase(
				rawSnap,
				passphrase,
				documentId,
			) {
				if (!rawSnap?.encrypted || !rawSnap?.envelopeBytes) return null;
				const envBytes =
					rawSnap.envelopeBytes instanceof Uint8Array
						? rawSnap.envelopeBytes
						: new Uint8Array(rawSnap.envelopeBytes);
				try {
					const { bytes, session: snapSession } =
						await decryptEnvelopeWithPassphrase(
							envBytes,
							passphrase,
							{
								appId,
								scopeId: documentId,
								purpose: 'snapshot',
								env,
							},
						);
					const unpacked = unpackSnapshotPayload(bytes);
					return { snapshot: unpacked, session: snapSession };
				} catch {
					return null;
				}
			}

			async function setup(passphrase) {
				validatePassphrase(passphrase, { requireMinLength: true });
				const nextSession = await createKeySession(passphrase, {
					iterations: pbkdf2Iterations,
					env,
				});
				session = nextSession;
				protectionEnabled = true;
				state = 'unlocked';

				if (hasSqlite) {
					if (!storageInternal.isSessionOpen()) {
						const docId =
							lastDocumentId ||
							storageInternal.resolveInitialDocumentId();
						const opened = await storageInternal.openSession({
							preKnownDocumentId: docId,
						});
						lastDocumentId = opened.documentId;
						// Immediately persist an initial encrypted checkpoint so lock()->unlock() works even before Save HTML
						await storageInternal.rewriteBrowserStorageForProtectionChange();
					} else {
						await storageInternal.rewriteBrowserStorageForProtectionChange();
					}
				}

				scheduleIdleTimer();
				emitEvent('protect:unlocked', {
					state: 'unlocked',
					keyEpoch: session.keyEpoch,
					setup: true,
				});
				emitEvent('protect:changed', {
					enabled: true,
					keyEpoch: session.keyEpoch,
				});
				await runDeferredMountIfPending();
				return {
					status: 'unlocked',
					keyEpoch: session.keyEpoch,
					keyBundle: session.keyBundle,
				};
			}

			async function unlock(passphrase) {
				validatePassphrase(passphrase, { requireMinLength: false });
				if (state === 'unlocked' && session) {
					return { status: 'unlocked', keyEpoch: session.keyEpoch };
				}

				if (!hasSqlite) {
					throw new HtmlXLError(
						ERROR_CODES.CONFIG_INVALID,
						'For D1-only apps, call HtmlXL.protect.unlockWithKeyBundle(keyBundle, passphrase) or setup(passphrase).',
						{ module: 'protect' },
					);
				}

				const dbBlock = storageInternal.dbBlock;
				const wasReopenAfterLock =
					lastDocumentId !== null && !storageInternal.isSessionOpen();

				// Inspect HTML encrypted header (if embedded encrypted HTML)
				let htmlDocId = lastDocumentId;
				let htmlKeyEpoch = null;
				if (dbBlock.isEncrypted && dbBlock.bytes) {
					const parsed = parseEnvelopeHeader(dbBlock.bytes);
					htmlDocId = parsed.header.scopeId || htmlDocId;
					htmlKeyEpoch = parsed.header.keyEpoch;
				}
				const targetDocId =
					htmlDocId || storageInternal.resolveInitialDocumentId();
				const rawIdbSnaps = await readRawIdbSnapshots(targetDocId);
				const encryptedIdbSnaps = rawIdbSnaps.filter(
					(s) => s?.encrypted,
				);

				// PR07: Check encrypted IDB snapshots first in case passphrase was changed & saved to IDB before Save HTML (or after lock())
				let matchedIdb = null;
				for (const rawSnap of encryptedIdbSnaps) {
					const res = await tryDecryptSnapshotWithPassphrase(
						rawSnap,
						passphrase,
						targetDocId,
					);
					if (res) {
						matchedIdb = res;
						break;
					}
				}

				// Try decrypting HTML embedded DB if present and encrypted
				let matchedHtml = null;
				if (dbBlock.isEncrypted && dbBlock.bytes) {
					try {
						matchedHtml = await decryptEnvelopeWithPassphrase(
							dbBlock.bytes,
							passphrase,
							{
								appId,
								scopeId: targetDocId,
								purpose: 'db',
								env,
							},
						);
					} catch (err) {
						if (
							err?.code !== ERROR_CODES.PROTECT_INVALID_PASSPHRASE
						) {
							throw err;
						}
					}
				}

				if (!matchedIdb && !matchedHtml) {
					throw new HtmlXLError(
						ERROR_CODES.PROTECT_INVALID_PASSPHRASE,
						'Incorrect passphrase. Database remains locked and unmodified.',
						{ module: 'protect' },
					);
				}

				// Case 1: Entered passphrase unlocks newer-epoch IDB snapshot (even though HTML still has older epoch, or post-lock reopen)
				if (
					matchedIdb &&
					(!matchedHtml ||
						(htmlKeyEpoch &&
							matchedIdb.session.keyEpoch !== htmlKeyEpoch))
				) {
					session = matchedIdb.session;
					protectionEnabled = true;
					state = 'unlocked';
					lastDocumentId = targetDocId;
					await storageInternal.openSession({
						decryptedHtmlBytes: matchedHtml?.bytes ?? null,
						recoveredFromIdbSnapshot: matchedIdb.snapshot,
						preKnownDocumentId: targetDocId,
						isReopenAfterLock: wasReopenAfterLock && Boolean(matchedHtml),
					});
					scheduleIdleTimer();
					emitEvent('protect:unlocked', {
						state: 'unlocked',
						keyEpoch: session.keyEpoch,
						recoveredFromKeyEpochSnapshot:
							Boolean(htmlKeyEpoch) &&
							matchedIdb.session.keyEpoch !== htmlKeyEpoch,
					});
					await runDeferredMountIfPending();
					return {
						status: 'unlocked',
						keyEpoch: session.keyEpoch,
						recoveredFromKeyEpochSnapshot:
							Boolean(htmlKeyEpoch) &&
							matchedIdb.session.keyEpoch !== htmlKeyEpoch,
					};
				}

				// Case 2: Entered passphrase unlocks HTML DB — check if an undecryptable different-epoch encrypted IDB snapshot exists (PR07!)
				const otherEpochSnap = encryptedIdbSnaps.find(
					(s) => s.keyEpoch && s.keyEpoch !== matchedHtml.session.keyEpoch,
				);
				session = matchedHtml.session;
				protectionEnabled = true;
				state = 'unlocked';
				lastDocumentId = targetDocId;

				const epochMismatchDetails = otherEpochSnap
					? {
							htmlKeyEpoch: matchedHtml.session.keyEpoch,
							browserSnapshotKeyEpoch: otherEpochSnap.keyEpoch,
							message:
								'An unsaved browser snapshot encrypted with a different passphrase exists for this document.',
						}
					: null;

				await storageInternal.openSession({
					decryptedHtmlBytes: matchedHtml.bytes,
					preKnownDocumentId: targetDocId,
					epochMismatchDetails,
					isReopenAfterLock: wasReopenAfterLock,
				});

				scheduleIdleTimer();
				emitEvent('protect:unlocked', {
					state: 'unlocked',
					keyEpoch: session.keyEpoch,
					hasKeyEpochConflict: Boolean(epochMismatchDetails),
				});
				await runDeferredMountIfPending();
				return {
					status: 'unlocked',
					keyEpoch: session.keyEpoch,
					hasKeyEpochConflict: Boolean(epochMismatchDetails),
				};
			}

			async function unlockWithKeyBundle(keyBundle, passphrase) {
				const nextSession = await unlockKeySession(
					keyBundle,
					passphrase,
					{ env },
				);
				session = nextSession;
				protectionEnabled = true;
				state = 'unlocked';
				scheduleIdleTimer();
				emitEvent('protect:unlocked', {
					state: 'unlocked',
					keyEpoch: session.keyEpoch,
				});
				await runDeferredMountIfPending();
				return {
					status: 'unlocked',
					keyEpoch: session.keyEpoch,
				};
			}

			async function lock() {
				clearIdleTimer();
				if (!protectionEnabled) {
					throw new HtmlXLError(
						ERROR_CODES.CONFIG_INVALID,
						'Protection is not enabled. Call HtmlXL.protect.enable(passphrase) or setup(passphrase) first.',
						{ module: 'protect' },
					);
				}
				if (state === 'locked') {
					return { status: 'locked' };
				}

				// PR03: Flush pending encrypted drafts/checkpoint BEFORE wiping key & terminating Worker
				if (hasSqlite && storageInternal.isSessionOpen()) {
					lastDocumentId =
						storageInternal.getDocumentId() ?? lastDocumentId;
					await storageInternal.lockSession();
				}

				session = null;
				state = 'locked';
				emitEvent('protect:locked', { state: 'locked' });
				return { status: 'locked' };
			}

			async function changePassphrase(oldPassphrase, newPassphrase) {
				assertUnlockedWithSession();
				// Verify current passphrase first
				await unlockKeySession(session.keyBundle, oldPassphrase, {
					env,
				});
				validatePassphrase(newPassphrase, { requireMinLength: true });

				// PR06: Rotate to a brand-new random DEK and keyEpoch so original distributor/old DEK cannot decrypt future saves!
				const rotatedSession = await createKeySession(newPassphrase, {
					iterations: pbkdf2Iterations,
					env,
				});
				session = rotatedSession;

				if (hasSqlite) {
					await storageInternal.rewriteBrowserStorageForProtectionChange();
				}

				scheduleIdleTimer();
				emitEvent('protect:changed', {
					enabled: true,
					keyEpoch: session.keyEpoch,
					rotatedDek: true,
				});
				return {
					status: 'changed',
					keyEpoch: session.keyEpoch,
					keyBundle: session.keyBundle,
					rotatedDek: true,
				};
			}

			async function enable(passphrase) {
				if (mode !== 'optional') {
					throw new HtmlXLError(
						ERROR_CODES.CONFIG_INVALID,
						'HtmlXL.protect.enable() is only for protect.mode = "optional". Use setup() in "required" mode.',
						{ module: 'protect' },
					);
				}
				if (protectionEnabled) {
					throw new HtmlXLError(
						ERROR_CODES.CONFIG_INVALID,
						'Protection is already enabled. Use changePassphrase() to rotate credentials.',
						{ module: 'protect' },
					);
				}
				validatePassphrase(passphrase, { requireMinLength: true });
				const nextSession = await createKeySession(passphrase, {
					iterations: pbkdf2Iterations,
					env,
				});
				session = nextSession;
				protectionEnabled = true;
				state = 'unlocked';

				if (hasSqlite) {
					await storageInternal.rewriteBrowserStorageForProtectionChange();
				}

				scheduleIdleTimer();
				const warning =
					'Browser drafts and snapshots are now encrypted, but any previously saved plaintext HTML file on disk remains unencrypted until overwritten via Save HTML or manually deleted.';
				emitEvent('protect:changed', {
					enabled: true,
					keyEpoch: session.keyEpoch,
					warning,
				});
				return {
					status: 'enabled',
					enabled: true,
					keyEpoch: session.keyEpoch,
					keyBundle: session.keyBundle,
					warning,
				};
			}

			async function disable(currentPassphrase) {
				if (mode !== 'optional') {
					throw new HtmlXLError(
						ERROR_CODES.CONFIG_INVALID,
						'Cannot disable protection when protect.mode is "required".',
						{ module: 'protect' },
					);
				}
				assertUnlockedWithSession();
				await unlockKeySession(session.keyBundle, currentPassphrase, {
					env,
				});

				clearIdleTimer();
				protectionEnabled = false;
				session = null;
				state = 'unlocked';

				if (hasSqlite) {
					await storageInternal.rewriteBrowserStorageForProtectionChange();
				}

				emitEvent('protect:changed', { enabled: false });
				return {
					status: 'disabled',
					enabled: false,
				};
			}

			function exportKeyBundle() {
				assertUnlockedWithSession();
				return session.keyBundle;
			}

			async function encryptData(value, opts = {}) {
				assertUnlockedWithSession();
				const scopeId = opts.scopeId ?? '';
				const purpose = opts.purpose ?? 'd1-record';
				const rawBytes =
					value instanceof Uint8Array
						? value
						: textEncoder.encode(
								JSON.stringify({ v: 1, data: value }),
							);
				const envelope = await encryptEnvelope(rawBytes, session, {
					appId,
					scopeId,
					purpose,
					env,
				});
				return bytesToBase64(envelope);
			}

			async function decryptData(base64Envelope, opts = {}) {
				assertUnlockedWithSession();
				if (typeof base64Envelope !== 'string' || !base64Envelope) {
					throw new HtmlXLError(
						ERROR_CODES.DATA_CORRUPTED,
						'decryptData() requires a non-empty Base64 HXLENC string.',
						{ module: 'protect' },
					);
				}
				const scopeId = opts.scopeId ?? '';
				const purpose = opts.purpose ?? 'd1-record';
				const envelopeBytes = base64ToBytes(base64Envelope);
				const { bytes } = await decryptEnvelope(
					envelopeBytes,
					session,
					{
						appId,
						scopeId,
						purpose,
						env,
					},
				);
				if (opts.rawBytes === true) {
					return bytes;
				}
				const parsed = JSON.parse(textDecoder.decode(bytes));
				return parsed.data;
			}

			function configure(nextOpts = {}) {
				if (!nextOpts || typeof nextOpts !== 'object') {
					throw new HtmlXLError(
						ERROR_CODES.CONFIG_INVALID,
						'HtmlXL.protect.configure() requires an options object.',
						{ module: 'protect' },
					);
				}
				if (nextOpts.autoLockMinutes !== undefined) {
					const mins = nextOpts.autoLockMinutes;
					if (
						typeof mins !== 'number' ||
						!Number.isFinite(mins) ||
						mins < 0
					) {
						throw new HtmlXLError(
							ERROR_CODES.CONFIG_INVALID,
							'autoLockMinutes must be a non-negative finite number.',
							{ module: 'protect' },
						);
					}
					autoLockMinutes = mins;
					scheduleIdleTimer();
				}
				return getStatus();
			}

			function getStatus() {
				return Object.freeze({
					enabled: protectionEnabled,
					mode,
					state,
					autoLockMinutes,
					keyEpoch: session?.keyEpoch ?? null,
					minPassphraseLength: MIN_PASSPHRASE_LENGTH,
					backedBy: hasSqlite && hasD1
						? 'sqlite+d1'
						: hasSqlite
							? 'sqlite'
							: 'd1',
				});
			}

			const api = Object.freeze({
				getStatus,
				setup,
				unlock,
				unlockWithKeyBundle,
				lock,
				changePassphrase,
				enable,
				disable,
				exportKeyBundle,
				encryptData,
				decryptData,
				configure,
			});

			// Emit initial locked event asynchronously/synchronously so pre-mounted gates display immediately
			if (deferMount) {
				emitEvent('protect:locked', { state, mode });
			}

			return {
				api,
				deferMount,
				setMountRunner(fn) {
					deferredMountRunner = fn;
				},
				dispose() {
					disposed = true;
					clearIdleTimer();
					env.document?.removeEventListener?.(
						'pointerdown',
						onUserActivity,
					);
					env.document?.removeEventListener?.(
						'keydown',
						onUserActivity,
					);
					if (hasD1) {
						try {
							setD1Guard(d1Api, null);
						} catch {
							// D1 may already have been disposed
						}
					}
					session = null;
					deferredMountRunner = null;
				},
			};
		},
	};
}

export {
	assertWebCrypto,
	createKeySession,
	decryptDraftJournal,
	decryptEnvelope,
	decryptEnvelopeWithPassphrase,
	DEFAULT_PBKDF2_ITERATIONS,
	encryptDraftJournal,
	encryptEnvelope,
	ENVELOPE_MAGIC,
	ENVELOPE_VERSION,
	isHxlEncBytes,
	MAX_PBKDF2_ITERATIONS,
	MIN_PASSPHRASE_LENGTH,
	MIN_PBKDF2_ITERATIONS,
	parseEnvelopeHeader,
	unlockKeySession,
	validatePassphrase,
} from './crypto.js';
