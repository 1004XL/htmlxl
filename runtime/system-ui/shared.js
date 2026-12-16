let uiIdCounter = 0;
const mountedHosts = new WeakSet();

export const DEFAULT_MESSAGES = Object.freeze({
	'save.button': 'Save',
	'save.saveAs': 'Save As',
	'save.download': 'Download Copy',
	'save.saving': 'Saving…',
	'save.saved': 'File saved.',
	'save.downloadRequested':
		'Download requested. Disk write is not confirmed by the browser.',
	'save.cancelled': 'Save cancelled.',
	'save.failed': 'Save failed.',
	'status.clean': 'Up to date.',
	'status.editing': 'Editing…',
	'status.draftSaved': 'Draft saved in browser.',
	'status.checkpointDirty':
		'Checkpoint complete — save file to keep on disk.',
	'status.saving': 'Saving file…',
	'status.saved': 'File saved.',
	'status.downloadRequested':
		'Download requested — file write not confirmed.',
	'status.failed': 'Save failed — review error and retry.',
	'status.manualOnly':
		'Manual-only mode — browser storage unavailable. Save file manually.',
	'status.readOnly': 'Read-only mode — edits restricted until resolved.',
	'status.unavailable': 'Storage module not active.',
	'settings.title': 'Storage Settings',
	'settings.intervalLabel': 'Auto-checkpoint interval',
	'settings.interval1m': 'Every 1 minute',
	'settings.interval5m': 'Every 5 minutes',
	'settings.intervalCustom': 'Custom (seconds)',
	'settings.intervalOff': 'Manual checkpoint only',
	'settings.customSecondsLabel': 'Custom interval (seconds, minimum 5)',
	'settings.autoSaveFileLabel':
		'Automatically write to active file after checkpoint',
	'settings.autoSaveFileUnsupported':
		'Direct file writing is not supported in this browser.',
	'settings.apply': 'Apply Settings',
	'settings.invalidInterval':
		'Enter a valid checkpoint interval of at least 5 seconds.',
	'settings.applied': 'Settings applied.',
	'recovery.title': 'Data Recovery Required',
	'conflict.title': 'Document Conflict Detected',
	'recovery.description':
		'HtmlXL paused writes to protect your data. Choose how to proceed. Closing or cancelling keeps edits paused without deleting any data.',
	'recovery.choice.keep-current': 'Keep Browser Snapshot',
	'recovery.choice.open-saved-file': 'Open File Data',
	'recovery.choice.independent-copy': 'Open as Independent Copy',
	'recovery.choice.defer': 'Decide Later (Stay Read-Only)',
	'recovery.reason.lineage-diverged':
		'The browser snapshot and opened HTML file belong to different edit histories.',
	'recovery.reason.same-revision-different-snapshot':
		'The browser snapshot and opened HTML file share a revision number but differ in content.',
	'recovery.reason.backup-opened':
		'This HTML file is marked as a backup. Opening as an independent copy preserves your active workspace.',
	'recovery.reason.uncertain-draft':
		'A previous database write did not complete cleanly. Automatic replay was skipped.',
	'recovery.reason.multi-tab-lock':
		'Another browser tab holds the active write lock for this document.',
	'recovery.reason.schema-migration-blocked':
		'This document schema cannot be migrated automatically by this app version.',
	'recovery.reason.worker-restart-limit-exceeded':
		'The SQLite Worker stopped repeatedly. Manual recovery is required.',
	'recovery.reason.worker-crash-with-uncertain-op':
		'The SQLite Worker stopped during an uncertain operation.',
	'recovery.reason.protect-key-epoch-mismatch':
		'An unsaved browser snapshot encrypted with a different passphrase exists for this document.',
	'backup.create': 'Download Backup HTML',
	'backup.importLabel': 'Restore / Import HTML file',
	'backup.importButton': 'Import as Independent Copy',
	'backup.created': 'Backup download requested.',
	'backup.imported': 'Imported as an independent copy. Save the new file.',
	'backup.noFile': 'Choose an HtmlXL HTML file first.',
	'protect.gate.unlockTitle': 'Unlock Protected Data',
	'protect.gate.setupTitle': 'Set Protection Passphrase',
	'protect.gate.description':
		'Enter your passphrase to decrypt and open this application.',
	'protect.gate.setupDescription':
		'Choose a passphrase (minimum 8 characters) to encrypt your data.',
	'protect.passphraseLabel': 'Passphrase',
	'protect.currentPassphraseLabel': 'Current passphrase',
	'protect.newPassphraseLabel': 'New passphrase (minimum 8 characters)',
	'protect.confirmPassphraseLabel': 'Confirm passphrase',
	'protect.acknowledgeIrreversible':
		'I understand that lost passphrases cannot be recovered.',
	'protect.unlockButton': 'Unlock',
	'protect.setupButton': 'Set Passphrase & Open',
	'protect.working': 'Processing…',
	'protect.error.tooShort': 'Passphrase must be at least 8 characters.',
	'protect.error.mismatch': 'Passphrases do not match.',
	'protect.error.ackRequired':
		'Confirm that lost passphrases cannot be recovered before continuing.',
	'protect.error.unavailable': 'Protect module is not active.',
	'protect.settings.title': 'Protection Settings',
	'protect.settings.statusEnabled': 'Protection: Enabled',
	'protect.settings.statusDisabled': 'Protection: Disabled (plaintext)',
	'protect.settings.lockNow': 'Lock Now',
	'protect.settings.enableButton': 'Enable Protection',
	'protect.settings.changeButton': 'Change Passphrase',
	'protect.settings.disableButton': 'Disable Protection',
	'protect.settings.autoLockLabel': 'Idle auto-lock (minutes, 0 = off)',
	'protect.settings.applyAutoLock': 'Apply Auto-Lock',
	'protect.settings.enabledNotice':
		'Protection enabled. Save HTML to overwrite any older plaintext file on disk.',
	'protect.settings.changedNotice':
		'Passphrase rotated (new encryption key). Save HTML to persist changes.',
	'protect.settings.disabledNotice':
		'Protection disabled. Save HTML to store unencrypted.',
	'protect.settings.autoLockApplied': 'Auto-lock setting updated.',
	'error.title': 'System Error',
	'error.dismiss': 'Dismiss',
});

export function nextUiId(prefix) {
	uiIdCounter += 1;
	return `hxl-${prefix}-${uiIdCounter}`;
}

export function createTranslator(customMessages = {}) {
	return (key) => {
		if (
			customMessages &&
			Object.prototype.hasOwnProperty.call(customMessages, key) &&
			typeof customMessages[key] === 'string'
		) {
			return customMessages[key];
		}
		return DEFAULT_MESSAGES[key] ?? key;
	};
}

export function assertHostElement(root, componentName) {
	if (
		!root ||
		typeof root !== 'object' ||
		typeof root.append !== 'function'
	) {
		throw new TypeError(
			`${componentName} requires a valid DOM host element.`,
		);
	}
	if (mountedHosts.has(root)) {
		throw new Error(
			`Host element already has an active HtmlXL System UI component. Call dispose() before remounting.`,
		);
	}
	mountedHosts.add(root);
	return () => {
		mountedHosts.delete(root);
	};
}

export function getDocument(root, options) {
	return options?.document ?? root?.ownerDocument ?? globalThis.document;
}

export function resolveRuntime(options) {
	return options?.runtime ?? globalThis.HtmlXL ?? null;
}

export function createListenerBag() {
	const entries = [];
	return {
		on(target, type, handler, opts) {
			if (!target || typeof target.addEventListener !== 'function') {
				return;
			}
			target.addEventListener(type, handler, opts);
			entries.push(() => {
				target.removeEventListener(type, handler, opts);
			});
		},
		clear() {
			while (entries.length > 0) {
				const off = entries.pop();
				try {
					off();
				} catch {
					// ignore cleanup error
				}
			}
		},
	};
}

export function sanitizeErrorSummary(err) {
	const code =
		typeof err?.code === 'string' && err.code.trim()
			? err.code.trim()
			: 'SYSTEM_ERROR';
	const rawMsg =
		typeof err?.message === 'string' && err.message.trim()
			? err.message.trim()
			: 'An unexpected system error occurred.';
	// Strip potential SQL statements or excessively long details (HUI06 / QA07)
	const compact = rawMsg
		.replace(/\s+/g, ' ')
		.replace(
			/\b(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|WITH|PRAGMA|CREATE|ALTER|DROP|ATTACH|DETACH|VACUUM)\b[\s\S]*/i,
			'[SQL redacted]',
		)
		.slice(0, 220);
	return { code, message: compact };
}
