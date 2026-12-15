import {
	assertHostElement,
	createListenerBag,
	createTranslator,
	getDocument,
	resolveRuntime,
	sanitizeErrorSummary,
} from './shared.js';

export function mountSystemError(root, options = {}) {
	const releaseHost = assertHostElement(root, 'mountSystemError');
	const doc = getDocument(root, options);
	const t = createTranslator(options.messages);
	const listeners = createListenerBag();

	const container = doc.createElement('div');
	container.setAttribute('data-hxl-component', 'system-error');
	container.setAttribute('data-hxl-state', 'hidden');
	container.hidden = true;

	const alertBox = doc.createElement('div');
	alertBox.setAttribute('data-hxl-part', 'alert');
	alertBox.setAttribute('role', 'alert');

	const titleEl = doc.createElement('strong');
	titleEl.setAttribute('data-hxl-part', 'title');
	titleEl.textContent = t('error.title');

	const codeEl = doc.createElement('code');
	codeEl.setAttribute('data-hxl-part', 'code');

	const messageEl = doc.createElement('span');
	messageEl.setAttribute('data-hxl-part', 'message');

	const dismissBtn = doc.createElement('button');
	dismissBtn.type = 'button';
	dismissBtn.setAttribute('data-hxl-part', 'dismiss');
	dismissBtn.textContent = t('error.dismiss');

	alertBox.append(titleEl, codeEl, messageEl, dismissBtn);
	container.append(alertBox);

	let lastSignature = null;
	let lastShownAt = 0;
	let disposed = false;

	function clear() {
		if (disposed) return;
		container.setAttribute('data-hxl-state', 'hidden');
		container.hidden = true;
		codeEl.textContent = '';
		messageEl.textContent = '';
		lastSignature = null;
	}

	function showError(err) {
		if (disposed || !err) return;
		const summary = sanitizeErrorSummary(err);
		const sig = `${summary.code}|${summary.message}`;
		const now = Date.now();
		// HUI06: Deduplicate identical rapid error floods while never hiding new errors
		if (
			sig === lastSignature &&
			now - lastShownAt < 2000 &&
			!container.hidden
		) {
			return;
		}
		lastSignature = sig;
		lastShownAt = now;
		codeEl.textContent = summary.code;
		messageEl.textContent = summary.message;
		container.setAttribute('data-hxl-state', 'visible');
		container.hidden = false;
	}

	listeners.on(dismissBtn, 'click', clear);

	const rt = resolveRuntime(options);
	if (rt?.events) {
		const onErr = (ev) => {
			const detail = ev?.detail;
			showError(detail?.error ?? detail);
		};
		listeners.on(rt.events, 'app:error', onErr);
		listeners.on(rt.events, 'storage:error', onErr);
		listeners.on(rt.events, 'd1:error', onErr);
	}

	root.append(container);

	return {
		element: container,
		showError,
		clear,
		update() {},
		dispose() {
			if (disposed) return;
			disposed = true;
			listeners.clear();
			container.remove();
			releaseHost();
		},
	};
}
