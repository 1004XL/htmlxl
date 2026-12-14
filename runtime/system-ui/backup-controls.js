import {
	assertHostElement,
	createListenerBag,
	createTranslator,
	getDocument,
	nextUiId,
	resolveRuntime,
	sanitizeErrorSummary,
} from './shared.js';

export function mountBackupControls(root, options = {}) {
	const releaseHost = assertHostElement(root, 'mountBackupControls');
	const doc = getDocument(root, options);
	const t = createTranslator(options.messages);
	const listeners = createListenerBag();

	const container = doc.createElement('section');
	container.setAttribute('data-hxl-component', 'backup-controls');
	container.setAttribute('data-hxl-state', 'idle');

	const backupBtn = doc.createElement('button');
	backupBtn.type = 'button';
	backupBtn.setAttribute('data-hxl-part', 'backup');
	backupBtn.textContent = t('backup.create');

	const fileInputId = nextUiId('backup-file');
	const importLabel = doc.createElement('label');
	importLabel.setAttribute('for', fileInputId);
	importLabel.setAttribute('data-hxl-part', 'import-label');
	importLabel.textContent = t('backup.importLabel');

	const fileInput = doc.createElement('input');
	fileInput.type = 'file';
	fileInput.id = fileInputId;
	fileInput.accept = '.html,text/html';
	fileInput.setAttribute('data-hxl-part', 'import-input');

	const importBtn = doc.createElement('button');
	importBtn.type = 'button';
	importBtn.setAttribute('data-hxl-part', 'import-trigger');
	importBtn.textContent = t('backup.importButton');

	const statusEl = doc.createElement('p');
	statusEl.setAttribute('data-hxl-part', 'status');
	statusEl.setAttribute('role', 'status');
	statusEl.hidden = true;

	container.append(backupBtn, importLabel, fileInput, importBtn, statusEl);

	let busy = false;
	let disposed = false;

	function setBusy(flag) {
		busy = flag;
		backupBtn.disabled = flag;
		importBtn.disabled = flag;
		fileInput.disabled = flag;
		container.setAttribute('data-hxl-state', flag ? 'busy' : 'idle');
	}

	function setStatus(text, isError = false) {
		if (!text) {
			statusEl.textContent = '';
			statusEl.hidden = true;
			return;
		}
		statusEl.setAttribute('role', isError ? 'alert' : 'status');
		statusEl.textContent = text;
		statusEl.hidden = false;
	}

	function update() {
		if (disposed) return;
		const rt = resolveRuntime(options);
		const available = Boolean(rt?.storage?.backup && rt?.storage?.import);
		if (!available) {
			backupBtn.disabled = true;
			importBtn.disabled = true;
			fileInput.disabled = true;
		} else if (!busy) {
			backupBtn.disabled = false;
			importBtn.disabled = false;
			fileInput.disabled = false;
		}
	}

	listeners.on(backupBtn, 'click', async () => {
		if (busy || disposed) return;
		const rt = resolveRuntime(options);
		if (!rt?.storage?.backup) return;
		setBusy(true);
		try {
			const res = await rt.storage.backup();
			if (disposed) return;
			setBusy(false);
			setStatus(`${t('backup.created')} (${res.filename})`, false);
			options.onBackup?.(res);
		} catch (err) {
			if (disposed) return;
			const summary = sanitizeErrorSummary(err);
			setBusy(false);
			container.setAttribute('data-hxl-state', 'error');
			setStatus(`${summary.code}: ${summary.message}`, true);
			options.onError?.(err);
		}
	});

	listeners.on(importBtn, 'click', async () => {
		if (busy || disposed) return;
		const rt = resolveRuntime(options);
		if (!rt?.storage?.import) return;
		const file = fileInput.files?.[0];
		if (!file) {
			setStatus(t('backup.noFile'), true);
			return;
		}
		setBusy(true);
		try {
			const res = await rt.storage.import(file, {
				mode: options.importMode ?? 'independent',
				confirmReplace: options.confirmReplace === true,
			});
			if (disposed) return;
			setBusy(false);
			setStatus(t('backup.imported'), false);
			options.onImport?.(res);
		} catch (err) {
			if (disposed) return;
			const summary = sanitizeErrorSummary(err);
			setBusy(false);
			container.setAttribute('data-hxl-state', 'error');
			setStatus(`${summary.code}: ${summary.message}`, true);
			options.onError?.(err);
		}
	});

	const rt = resolveRuntime(options);
	if (rt?.events) {
		listeners.on(rt.events, 'app:ready', update);
	}

	root.append(container);
	update();

	return {
		element: container,
		update,
		dispose() {
			if (disposed) return;
			disposed = true;
			listeners.clear();
			container.remove();
			releaseHost();
		},
	};
}
