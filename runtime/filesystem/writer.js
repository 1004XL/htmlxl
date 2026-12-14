import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import { extractExternalHtmlDataBlock } from '../selfsave/composer.js';

function fileFingerprint(file) {
	return `${file.size}:${file.lastModified ?? 0}`;
}

export async function validateTargetFileHandle({
	handle,
	appId,
	expectedAppVersion = null,
	lastKnownFingerprint = null,
	env = globalThis,
}) {
	if (!handle || typeof handle.getFile !== 'function') {
		return { ok: true, isNewFile: true, fingerprint: null };
	}

	const name = String(handle.name || '');
	if (name && !/\.html?$/i.test(name)) {
		throw new HtmlXLError(
			ERROR_CODES.FILE_WRITE_FAILED,
			`Target file "${name}" must have an .html extension.`,
			{ module: 'filesystem' },
		);
	}

	let file;
	try {
		file = await handle.getFile();
	} catch {
		return { ok: true, isNewFile: true, fingerprint: null };
	}

	if (!file || file.size === 0) {
		return { ok: true, isNewFile: true, fingerprint: '0:0' };
	}

	const fp = fileFingerprint(file);
	if (lastKnownFingerprint !== null && fp !== lastKnownFingerprint) {
		throw new HtmlXLError(
			ERROR_CODES.RECOVERY_REQUIRED,
			`Target file "${name}" was modified externally since the last confirmed save. Automatic overwrite blocked.`,
			{ module: 'filesystem' },
		);
	}

	const text = await file.text();
	if (text.trim().length === 0) {
		return { ok: true, isNewFile: true, fingerprint: fp };
	}

	let extracted;
	try {
		extracted = extractExternalHtmlDataBlock(text, env);
	} catch (err) {
		throw new HtmlXLError(
			ERROR_CODES.FILE_WRITE_FAILED,
			`Target file "${name}" is not a recognized HtmlXL document. Refusing to overwrite.`,
			{ module: 'filesystem', cause: err },
		);
	}

	if (extracted.manifest?.appId !== appId) {
		throw new HtmlXLError(
			ERROR_CODES.FILE_WRITE_FAILED,
			`Target file "${name}" belongs to app "${extracted.manifest?.appId}", not "${appId}". Overwrite blocked.`,
			{ module: 'filesystem' },
		);
	}

	const targetAppVersion =
		extracted.manifest?.appVersion ?? extracted.manifest?.version ?? null;
	if (
		expectedAppVersion &&
		targetAppVersion &&
		targetAppVersion !== expectedAppVersion
	) {
		throw new HtmlXLError(
			ERROR_CODES.RECOVERY_REQUIRED,
			`Target file "${name}" has app version "${targetAppVersion}", which differs from current "${expectedAppVersion}". Automatic overwrite blocked.`,
			{ module: 'filesystem' },
		);
	}

	return {
		ok: true,
		isNewFile: false,
		fingerprint: fp,
		targetManifest: extracted.manifest,
	};
}

export function createFileSystemWriter({
	storageInternal,
	downloadFn,
	autoSaveFile = false,
}) {
	const {
		coordinator,
		appId,
		appVersion = null,
		outputFilename,
		composeCurrentHtml,
		events,
		env,
	} = storageInternal;

	let activeHandle = null;
	let lastKnownFingerprint = null;
	let saveInFlight = false;
	let autoSaveEnabled = Boolean(autoSaveFile);

	function emitSave(detail) {
		const CustomEventCtor = env.CustomEvent ?? globalThis.CustomEvent;
		events.dispatchEvent(new CustomEventCtor('storage:save', { detail }));
	}

	async function ensureWritePermission(handle, { prompt = true } = {}) {
		if (typeof handle.queryPermission === 'function') {
			const state = await handle.queryPermission({ mode: 'readwrite' });
			if (state === 'granted') return true;
			if (!prompt) return false;
		}
		if (prompt && typeof handle.requestPermission === 'function') {
			const res = await handle.requestPermission({ mode: 'readwrite' });
			return res === 'granted';
		}
		return prompt;
	}

	async function writeToHandle(handle, { isSaveAs = false, filename } = {}) {
		// 1. Validate existing target BEFORE composing/writing (FS05)
		await validateTargetFileHandle({
			handle,
			appId,
			expectedAppVersion: appVersion,
			lastKnownFingerprint:
				!isSaveAs && handle === activeHandle
					? lastKnownFingerprint
					: null,
			env,
		});

		// 2. Compose HTML from immutable source + Worker export
		coordinator.setFileState('saving');
		let composed;
		try {
			composed = await composeCurrentHtml({
				backup: false,
			});

			// 3. Re-validate target fingerprint immediately before opening writable stream
			if (
				!isSaveAs &&
				handle === activeHandle &&
				lastKnownFingerprint !== null
			) {
				await validateTargetFileHandle({
					handle,
					appId,
					expectedAppVersion: appVersion,
					lastKnownFingerprint,
					env,
				});
			}
		} catch (err) {
			coordinator.setFileState('failed');
			throw err;
		}
		const { html, revision, appliedThrough } = composed;

		// 4. Write and await close() confirmation (FS03)
		const writable = await handle.createWritable();
		try {
			await writable.write(html);
			await writable.close();
		} catch (err) {
			try {
				await writable.abort?.();
			} catch {
				// ignore
			}
			coordinator.setFileState('failed');
			throw new HtmlXLError(
				ERROR_CODES.FILE_WRITE_FAILED,
				`Direct file write failed: ${err.message}`,
				{ module: 'filesystem', cause: err },
			);
		}

		// 5. Capture confirmed file fingerprint and switch activeHandle ONLY after confirmed close()
		activeHandle = handle;
		try {
			const savedFile = await handle.getFile();
			lastKnownFingerprint = fileFingerprint(savedFile);
		} catch {
			lastKnownFingerprint = null;
		}

		await coordinator.confirmDirectFileSaved(revision, appliedThrough);
		const result = {
			status: 'saved',
			method: 'direct',
			filename: handle.name || filename || outputFilename,
			revision,
		};
		emitSave(result);
		return result;
	}

	async function pickFileHandle(suggestedName) {
		try {
			return await env.showSaveFilePicker({
				suggestedName: suggestedName || outputFilename,
				types: [
					{
						description: 'HtmlXL Application',
						accept: { 'text/html': ['.html'] },
					},
				],
			});
		} catch (err) {
			if (err?.name === 'AbortError') {
				// FS04/FS09: User cancellation is NOT an error and MUST NOT auto-download
				return null;
			}
			throw new HtmlXLError(
				ERROR_CODES.FILE_WRITE_FAILED,
				`File picker failed: ${err.message}`,
				{ module: 'filesystem', cause: err },
			);
		}
	}

	async function save(options = {}) {
		if (saveInFlight) {
			throw new HtmlXLError(
				ERROR_CODES.FILE_WRITE_FAILED,
				'Another file save operation is already in progress.',
				{ module: 'filesystem' },
			);
		}
		const supportsFsa = typeof env.showSaveFilePicker === 'function';
		if (!supportsFsa) {
			return downloadFn(options);
		}

		saveInFlight = true;
		try {
			// FS04: Acquire picker / write permission FIRST while transient user activation is active!
			let handle = activeHandle;
			if (!handle) {
				handle = await pickFileHandle(options.filename);
				if (!handle) {
					return { status: 'cancelled', method: 'direct' };
				}
			} else {
				const granted = await ensureWritePermission(handle, {
					prompt: true,
				});
				if (!granted) {
					throw new HtmlXLError(
						ERROR_CODES.FILE_WRITE_FAILED,
						'Write permission was denied for the active file handle.',
						{ module: 'filesystem' },
					);
				}
			}
			return await writeToHandle(handle, {
				isSaveAs: false,
				filename: options.filename,
			});
		} finally {
			saveInFlight = false;
		}
	}

	async function saveAs(options = {}) {
		if (saveInFlight) {
			throw new HtmlXLError(
				ERROR_CODES.FILE_WRITE_FAILED,
				'Another file save operation is already in progress.',
				{ module: 'filesystem' },
			);
		}
		const supportsFsa = typeof env.showSaveFilePicker === 'function';
		if (!supportsFsa) {
			return downloadFn(options);
		}

		saveInFlight = true;
		try {
			const handle = await pickFileHandle(options.filename);
			if (!handle) {
				return { status: 'cancelled', method: 'direct' };
			}
			return await writeToHandle(handle, {
				isSaveAs: true,
				filename: options.filename,
			});
		} finally {
			saveInFlight = false;
		}
	}

	const onCheckpoint = async () => {
		// FS06: Optional auto-file-write (default OFF), only with pre-granted active handle & no prompts
		if (!autoSaveEnabled || !activeHandle || saveInFlight) {
			return;
		}
		const granted = await ensureWritePermission(activeHandle, {
			prompt: false,
		});
		if (!granted) {
			autoSaveEnabled = false;
			coordinator.setFileState('dirty');
			return;
		}
		saveInFlight = true;
		try {
			await writeToHandle(activeHandle, { isSaveAs: false });
		} catch {
			// Preserve data; error state reflected by writeToHandle
		} finally {
			saveInFlight = false;
		}
	};

	events.addEventListener('storage:checkpoint', onCheckpoint);

	return {
		save,
		saveAs,
		hasActiveHandle() {
			return Boolean(activeHandle);
		},
		detachHandle() {
			activeHandle = null;
			lastKnownFingerprint = null;
		},
		setAutoSaveFile(flag) {
			autoSaveEnabled = Boolean(flag);
		},
		isAutoSaveFileEnabled() {
			return autoSaveEnabled;
		},
		dispose() {
			events.removeEventListener('storage:checkpoint', onCheckpoint);
			activeHandle = null;
			lastKnownFingerprint = null;
		},
	};
}
