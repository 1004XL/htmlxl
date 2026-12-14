import {
	assertHostElement,
	createListenerBag,
	createTranslator,
	getDocument,
	resolveRuntime,
	sanitizeErrorSummary,
} from './shared.js';

export function mountSaveControls(root, options = {}) {
	const releaseHost = assertHostElement(root, 'mountSaveControls');
	const doc = getDocument(root, options);
	const t = createTranslator(options.messages);
	const listeners = createListenerBag();

	const showSaveAs = options.showSaveAs !== false;
	const showDownload = options.showDownload !== false;

	const container = doc.createElement('div');
	container.setAttribute('data-hxl-component', 'save-controls');
	container.setAttribute('data-hxl-state', 'idle');

	const saveBtn = doc.createElement('button');
	saveBtn.type = 'button';
	saveBtn.setAttribute('data-hxl-part', 'save');
	saveBtn.textContent = t('save.button');
	container.append(saveBtn);

	let saveAsBtn = null;
	if (showSaveAs) {
		saveAsBtn = doc.createElement('button');
		saveAsBtn.type = 'button';
		saveAsBtn.setAttribute('data-hxl-part', 'save-as');
		saveAsBtn.textContent = t('save.saveAs');
		container.append(saveAsBtn);
	}

	let downloadBtn = null;
	if (showDownload) {
		downloadBtn = doc.createElement('button');
		downloadBtn.type = 'button';
		downloadBtn.setAttribute('data-hxl-part', 'download');
		downloadBtn.textContent = t('save.download');
		container.append(downloadBtn);
	}

	const feedback = doc.createElement('span');
	feedback.setAttribute('data-hxl-part', 'feedback');
	feedback.setAttribute('role', 'status');
	feedback.setAttribute('aria-live', 'polite');
	feedback.hidden = true;
	container.append(feedback);

	let busy = false;
	let disposed = false;

	function setButtonsDisabled(flag) {
		saveBtn.disabled = flag;
		if (saveAsBtn) saveAsBtn.disabled = flag;
		if (downloadBtn) downloadBtn.disabled = flag;
	}

	function setFeedback(text, isError = false) {
		if (!text) {
			feedback.textContent = '';
			feedback.hidden = true;
			feedback.setAttribute('role', 'status');
			return;
		}
		feedback.setAttribute('role', isError ? 'alert' : 'status');
		feedback.textContent = text;
		feedback.hidden = false;
	}

	function update() {
		if (disposed) return;
		const rt = resolveRuntime(options);
		const storage = rt?.storage;
		if (!storage) {
			container.setAttribute('data-hxl-state', 'idle');
			setButtonsDisabled(true);
			return;
		}
		if (busy) {
			container.setAttribute('data-hxl-state', 'busy');
			setButtonsDisabled(true);
			return;
		}
		const status = storage.getStatus?.();
		if (status?.file === 'failed') {
			container.setAttribute('data-hxl-state', 'error');
		} else if (status?.storageMode === 'read-only') {
			container.setAttribute('data-hxl-state', 'read-only');
		} else {
			container.setAttribute('data-hxl-state', 'idle');
		}
		setButtonsDisabled(false);
	}

	// HUI05 / FS04: Invoke storage.save/saveAs/download synchronously inside click handler
	// with ZERO preceding await so transient user activation stays valid for showSaveFilePicker.
	function runAction(methodName) {
		if (busy || disposed) return;
		const rt = resolveRuntime(options);
		const fn = rt?.storage?.[methodName];
		if (typeof fn !== 'function') {
			setFeedback(t('status.unavailable'), true);
			return;
		}
		busy = true;
		container.setAttribute('data-hxl-state', 'busy');
		setButtonsDisabled(true);
		setFeedback(t('save.saving'), false);

		let promise;
		try {
			promise = Promise.resolve(fn.call(rt.storage));
		} catch (syncErr) {
			promise = Promise.reject(syncErr);
		}

		promise.then(
			(result) => {
				busy = false;
				if (disposed) return;
				if (result?.status === 'saved') {
					setFeedback(t('save.saved'), false);
				} else if (result?.status === 'download-requested') {
					setFeedback(t('save.downloadRequested'), false);
				} else if (result?.status === 'cancelled') {
					setFeedback(t('save.cancelled'), false);
				} else {
					setFeedback('', false);
				}
				update();
				options.onResult?.(result);
			},
			(err) => {
				busy = false;
				if (disposed) return;
				const summary = sanitizeErrorSummary(err);
				container.setAttribute('data-hxl-state', 'error');
				setButtonsDisabled(false);
				setFeedback(`${t('save.failed')} (${summary.code})`, true);
				options.onError?.(err);
			},
		);
	}

	listeners.on(saveBtn, 'click', () => runAction('save'));
	if (saveAsBtn) {
		listeners.on(saveAsBtn, 'click', () => runAction('saveAs'));
	}
	if (downloadBtn) {
		listeners.on(downloadBtn, 'click', () => runAction('download'));
	}

	const rt = resolveRuntime(options);
	if (rt?.events) {
		for (const evt of [
			'app:ready',
			'storage:statuschange',
			'storage:save',
			'storage:error',
			'storage:recoveryrequired',
			'storage:conflict',
			'storage:recovered',
		]) {
			listeners.on(rt.events, evt, update);
		}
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
