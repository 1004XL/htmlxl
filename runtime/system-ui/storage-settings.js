import {
	assertHostElement,
	createListenerBag,
	createTranslator,
	getDocument,
	nextUiId,
	resolveRuntime,
	sanitizeErrorSummary,
} from './shared.js';

const MIN_CUSTOM_SECONDS = 5;

export function mountStorageSettings(root, options = {}) {
	const releaseHost = assertHostElement(root, 'mountStorageSettings');
	const doc = getDocument(root, options);
	const env = options.env ?? globalThis;
	const t = createTranslator(options.messages);
	const listeners = createListenerBag();

	const container = doc.createElement('section');
	container.setAttribute('data-hxl-component', 'storage-settings');
	container.setAttribute('data-hxl-state', 'idle');

	const title = doc.createElement('h3');
	title.setAttribute('data-hxl-part', 'title');
	title.textContent = t('settings.title');

	const selectId = nextUiId('interval-select');
	const intervalLabel = doc.createElement('label');
	intervalLabel.setAttribute('for', selectId);
	intervalLabel.setAttribute('data-hxl-part', 'interval-label');
	intervalLabel.textContent = t('settings.intervalLabel');

	const intervalSelect = doc.createElement('select');
	intervalSelect.id = selectId;
	intervalSelect.setAttribute('data-hxl-part', 'interval-select');

	for (const [val, labelKey] of [
		['60000', 'settings.interval1m'],
		['300000', 'settings.interval5m'],
		['custom', 'settings.intervalCustom'],
		['off', 'settings.intervalOff'],
	]) {
		const opt = doc.createElement('option');
		opt.value = val;
		opt.textContent = t(labelKey);
		intervalSelect.append(opt);
	}

	const customId = nextUiId('custom-interval');
	const customWrap = doc.createElement('div');
	customWrap.setAttribute('data-hxl-part', 'custom-interval-group');
	customWrap.hidden = true;

	const customLabel = doc.createElement('label');
	customLabel.setAttribute('for', customId);
	customLabel.textContent = t('settings.customSecondsLabel');

	const customInput = doc.createElement('input');
	customInput.type = 'number';
	customInput.id = customId;
	customInput.min = String(MIN_CUSTOM_SECONDS);
	customInput.step = '1';
	customInput.value = '60';
	customInput.setAttribute('data-hxl-part', 'custom-interval');
	customWrap.append(customLabel, customInput);

	const autoSaveId = nextUiId('autosave-file');
	const autoSaveLabel = doc.createElement('label');
	autoSaveLabel.setAttribute('for', autoSaveId);
	autoSaveLabel.setAttribute('data-hxl-part', 'auto-save-file-label');

	const autoSaveInput = doc.createElement('input');
	autoSaveInput.type = 'checkbox';
	autoSaveInput.id = autoSaveId;
	autoSaveInput.setAttribute('data-hxl-part', 'auto-save-file');

	const fsaSupported = typeof env.showSaveFilePicker === 'function';
	autoSaveInput.disabled = !fsaSupported;

	const autoSaveText = doc.createElement('span');
	autoSaveText.textContent = fsaSupported
		? t('settings.autoSaveFileLabel')
		: t('settings.autoSaveFileUnsupported');
	autoSaveLabel.append(autoSaveInput, autoSaveText);

	const applyBtn = doc.createElement('button');
	applyBtn.type = 'button';
	applyBtn.setAttribute('data-hxl-part', 'apply');
	applyBtn.textContent = t('settings.apply');

	const statusMsg = doc.createElement('p');
	statusMsg.setAttribute('data-hxl-part', 'message');
	statusMsg.setAttribute('role', 'status');
	statusMsg.hidden = true;

	container.append(
		title,
		intervalLabel,
		intervalSelect,
		customWrap,
		autoSaveLabel,
		applyBtn,
		statusMsg,
	);

	let disposed = false;

	function syncCustomVisibility() {
		customWrap.hidden = intervalSelect.value !== 'custom';
	}

	function setMessage(text, isError = false) {
		if (!text) {
			statusMsg.textContent = '';
			statusMsg.hidden = true;
			return;
		}
		statusMsg.setAttribute('role', isError ? 'alert' : 'status');
		statusMsg.textContent = text;
		statusMsg.hidden = false;
	}

	function update() {
		if (disposed) return;
		const rt = resolveRuntime(options);
		const cfg = rt?.storage?.getConfig?.();
		if (!cfg) {
			applyBtn.disabled = true;
			return;
		}
		applyBtn.disabled = false;
		if (!cfg.autosave) {
			intervalSelect.value = 'off';
		} else if (cfg.checkpointIntervalMs === 60000) {
			intervalSelect.value = '60000';
		} else if (cfg.checkpointIntervalMs === 300000) {
			intervalSelect.value = '300000';
		} else {
			intervalSelect.value = 'custom';
			customInput.value = String(
				Math.max(
					MIN_CUSTOM_SECONDS,
					Math.round(cfg.checkpointIntervalMs / 1000),
				),
			);
		}
		syncCustomVisibility();
		autoSaveInput.checked = fsaSupported && Boolean(cfg.autoSaveFile);
		container.setAttribute('data-hxl-state', 'idle');
	}

	listeners.on(intervalSelect, 'change', syncCustomVisibility);
	listeners.on(applyBtn, 'click', () => {
		const rt = resolveRuntime(options);
		if (!rt?.storage?.configure) {
			setMessage(t('status.unavailable'), true);
			return;
		}
		const patch = {};
		const choice = intervalSelect.value;
		if (choice === 'off') {
			patch.autosave = false;
		} else if (choice === 'custom') {
			const seconds = Number(customInput.value);
			if (!Number.isFinite(seconds) || seconds < MIN_CUSTOM_SECONDS) {
				container.setAttribute('data-hxl-state', 'error');
				setMessage(t('settings.invalidInterval'), true);
				return;
			}
			patch.autosave = true;
			patch.checkpointIntervalMs = Math.round(seconds * 1000);
		} else {
			patch.autosave = true;
			patch.checkpointIntervalMs = Number(choice);
		}
		if (fsaSupported) {
			patch.autoSaveFile = Boolean(autoSaveInput.checked);
		}
		try {
			rt.storage.configure(patch);
			update();
			setMessage(t('settings.applied'), false);
		} catch (err) {
			const summary = sanitizeErrorSummary(err);
			container.setAttribute('data-hxl-state', 'error');
			setMessage(`${summary.code}: ${summary.message}`, true);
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
