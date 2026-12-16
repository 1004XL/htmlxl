import { computeSha256Hex } from '../checkpoint/index.js';
import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import { generateId } from '../draft/index.js';
import { runSchemaMigrations } from '../migration/index.js';
import { extractExternalHtmlDataBlock } from '../selfsave/composer.js';
import { triggerHtmlDownload } from '../selfsave/download.js';
import { assertSqliteHeader, base64ToBytes } from '../sqlite/codec.js';

export const MAX_IMPORT_HTML_BYTES = 100 * 1024 * 1024; // 100 MiB safety cap against OOM imports

function makeBackupFilename(outputFilename, revision) {
	const base = String(outputFilename || 'Application.html').replace(
		/\.html?$/i,
		'',
	);
	return `${base}-backup-r${revision}.html`;
}

export function createBackupController({
	storageInternal,
	schemaSql = '',
	migrations = [],
	schemaVersion = 1,
	onDetachHandle = null,
}) {
	const {
		coordinator,
		store,
		client,
		appId,
		outputFilename,
		composeCurrentHtml,
		events,
		env,
	} = storageInternal;

	async function backup(options = {}) {
		// FS08: Full standalone HTML backup with non-executing data-backup="true" marker.
		// Never overwrites activeHandle or marks the main file as saved!
		const { html, revision } = await composeCurrentHtml({ backup: true });
		const filename =
			options.filename || makeBackupFilename(outputFilename, revision);
		const dl = triggerHtmlDownload(html, filename, env);
		return {
			...dl,
			backup: true,
			revision,
		};
	}

	async function importHtml(fileOrText, options = {}) {
		const mode = options.mode ?? 'independent';
		if (mode !== 'independent' && mode !== 'replace') {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Invalid import mode "${String(mode)}". Expected "independent" or "replace".`,
				{ module: 'backup' },
			);
		}
		if (mode === 'replace' && options.confirmReplace !== true) {
			throw new HtmlXLError(
				ERROR_CODES.RECOVERY_REQUIRED,
				'Replacing the active document requires explicit { mode: "replace", confirmReplace: true }.',
				{ module: 'backup' },
			);
		}

		const maxBytes =
			Number.isInteger(options.maxBytes) && options.maxBytes > 0
				? options.maxBytes
				: MAX_IMPORT_HTML_BYTES;
		if (
			typeof fileOrText?.size === 'number' &&
			fileOrText.size > maxBytes
		) {
			throw new HtmlXLError(
				ERROR_CODES.DATA_CORRUPTED,
				`Imported HTML file exceeds maximum allowed size (${maxBytes} bytes).`,
				{ module: 'backup' },
			);
		}

		const htmlText =
			typeof fileOrText === 'string'
				? fileOrText
				: typeof fileOrText?.text === 'function'
					? await fileOrText.text()
					: null;
		if (typeof htmlText !== 'string') {
			throw new HtmlXLError(
				ERROR_CODES.DATA_CORRUPTED,
				'storage.import() requires an HTML File, Blob, or string.',
				{ module: 'backup' },
			);
		}
		if (htmlText.length > maxBytes) {
			throw new HtmlXLError(
				ERROR_CODES.DATA_CORRUPTED,
				`Imported HTML content exceeds maximum allowed size (${maxBytes} bytes).`,
				{ module: 'backup' },
			);
		}

		// RC09: Non-executing extraction ONLY (never inject external HTML into live DOM)
		const extracted = extractExternalHtmlDataBlock(htmlText, env);
		if (extracted.manifest?.appId !== appId) {
			throw new HtmlXLError(
				ERROR_CODES.DATA_CORRUPTED,
				`Imported HTML belongs to app "${extracted.manifest?.appId}", expected "${appId}".`,
				{ module: 'backup' },
			);
		}
		if (extracted.state !== 'embedded' || !extracted.base64) {
			throw new HtmlXLError(
				ERROR_CODES.DATA_CORRUPTED,
				'Imported HTML does not contain an embedded SQLite database.',
				{ module: 'backup' },
			);
		}

		let importedBytes = base64ToBytes(extracted.base64);
		if (extracted.isEncrypted) {
			if (!options.passphrase) {
				throw new HtmlXLError(
					ERROR_CODES.PROTECT_PASSPHRASE_REQUIRED,
					'Imported HTML database is encrypted. Pass { passphrase } to storage.import() (PR07).',
					{ module: 'protect' },
				);
			}
			const decryptFn = storageInternal.getProtectDecryptExternal?.();
			if (typeof decryptFn !== 'function') {
				throw new HtmlXLError(
					ERROR_CODES.PROTECT_CRYPTO_UNAVAILABLE,
					'Encrypted HTML import requires the protect module.',
					{ module: 'protect' },
				);
			}
			importedBytes = await decryptFn(importedBytes, options.passphrase);
		}
		assertSqliteHeader(importedBytes);

		// Preserve current active DB snapshot in IDB BEFORE replacing Worker DB!
		const currentStatus = coordinator.getStatus();
		let prevBytes = null;
		try {
			prevBytes = await client.exportBytes();
			const prevMeta = await client.readMeta();
			const sha256 = await computeSha256Hex(prevBytes, env);
			await store.saveSnapshot({
				snapshotId: generateId('pre-import'),
				parentSnapshotId: prevMeta.snapshot_id || null,
				lineageId: currentStatus.lineageId,
				appId,
				documentId: currentStatus.documentId,
				schemaVersion,
				dataRevision: currentStatus.revisions.database,
				appliedThrough: Number(prevMeta.applied_through || 0),
				sha256,
				byteLength: prevBytes.byteLength,
				createdAt: new Date().toISOString(),
				bytes: prevBytes,
			});
		} catch {
			// Best effort if IDB unavailable
		}

		// Load imported DB in Worker and run integrity, untrusted trigger/view, and sequential migration checks
		let initRes;
		let migrationResult;
		try {
			initRes = await client.init({
				mode: 'embedded',
				bytes: importedBytes,
				appId,
				schemaVersion,
				verifyImportSafety: true,
				trustedSchemaSql: schemaSql,
				trustedMigrationSqls: migrations.map((m) => m.sql),
			});

			migrationResult = await runSchemaMigrations({
				client,
				migrations,
				targetVersion: schemaVersion,
				store,
				appId,
				documentId: currentStatus.documentId,
				events,
				env,
			});
		} catch (err) {
			// Roll back Worker DB to prior valid bytes so active session is preserved
			if (prevBytes) {
				try {
					await client.init({
						mode: 'embedded',
						bytes: prevBytes,
						appId,
						schemaVersion,
					});
				} catch {
					// ignore secondary rollback error
				}
			}
			throw err;
		}

		// RC09: Always start a brand-new lineage (and brand-new documentId for independent default)
		// so old Drafts can NEVER be replayed onto a restored past revision!
		const nextDocumentId =
			mode === 'independent'
				? generateId('doc')
				: currentStatus.documentId;
		const nextLineageId = generateId('lin');
		const nextRev = migrationResult.migrated
			? migrationResult.dataRevision
			: Number(initRes.meta.data_revision || 0);

		await client.writeMeta({
			document_id: nextDocumentId,
			lineage_id: nextLineageId,
			applied_through: '0',
			data_revision: String(nextRev),
		});

		if (mode === 'independent') {
			onDetachHandle?.();
		} else {
			await store.clearDraft().catch(() => {});
		}

		coordinator.resetLineage({
			nextDocumentId,
			nextLineageId,
			nextRevision: nextRev,
			nextAppliedThrough: 0,
			nextSnapshotId: null,
		});
		coordinator.setFileState('dirty');

		return {
			status: 'imported',
			mode,
			documentId: nextDocumentId,
			lineageId: nextLineageId,
			revision: nextRev,
			wasBackup: extracted.isBackup,
			migrated: migrationResult.migrated,
			fromVersion: migrationResult.fromVersion,
			toVersion: migrationResult.toVersion,
		};
	}

	return {
		backup,
		importHtml,
		restore: importHtml,
	};
}
