import {
	assertHostElement,
	createListenerBag,
	createTranslator,
	getDocument,
	nextUiId,
	resolveRuntime,
	sanitizeErrorSummary,
} from './shared.js';

function mountRecoveryOrConflict(root, options, { componentName, mode }) {
	const releaseHost = assertHostElement(root, componentName);
	const doc = getDocument(root, options);
	const t = createTranslator(options.messages);
	const listeners = createListenerBag();

	const titleId = nextUiId(`${mode}-title`);
	const descId = nextUiId(`${mode}-desc`);

	const wrapper = doc.createElement('div');
	wrapper.setAttribute('data-hxl-component', componentName);
	wrapper.setAttribute('data-hxl-state', 'hidden');

	const prefersDialog = options.useDialog !== false;
	const testDialog = prefersDialog ? doc.createElement('dialog') : null;
	const canUseModal =
		Boolean(testDialog) && typeof testDialog.showModal === 'function';

	const panel = canUseModal ? testDialog : doc.createElement('section');
	panel.setAttribute('data-hxl-part', canUseModal ? 'dialog' : 'panel');
	panel.setAttribute('aria-labelledby', titleId);
	panel.setAttribute('aria-describedby', descId);
	if (!canUseModal) {
		panel.setAttribute('role', 'region');
		panel.hidden = true;
	}

	const titleEl = doc.createElement('h2');
	titleEl.id = titleId;
	titleEl.setAttribute('data-hxl-part', 'title');
	titleEl.textContent =
		mode === 'conflict' ? t('conflict.title') : t('recovery.title');

	const descEl = doc.createElement('p');
	descEl.id = descId;
	descEl.setAttribute('data-hxl-part', 'description');
	descEl.textContent = t('recovery.description');

	const metaEl = doc.createElement('p');
	metaEl.setAttribute('data-hxl-part', 'meta');

	const actionsEl = doc.createElement('div');
	actionsEl.setAttribute('data-hxl-part', 'actions');

	const errEl = doc.createElement('p');
	errEl.setAttribute('data-hxl-part', 'error');
	errEl.setAttribute('role', 'alert');
	errEl.hidden = true;

	panel.append(titleEl, descEl, metaEl, actionsEl, errEl);
	wrapper.append(panel);

	let busy = false;
	let disposed = false;
	let previousFocus = null;
	let currentInfo = null;

	function closePanel() {
		wrapper.setAttribute('data-hxl-state', 'hidden');
		if (canUseModal) {
			if (panel.open) {
				try {
					panel.close();
				} catch {
					// ignore
				}
			}
		} else {
			panel.hidden = true;
		}
		if (
			previousFocus &&
			typeof previousFocus.focus === 'function' &&
			previousFocus.isConnected !== false
		) {
			try {
				previousFocus.focus();
			} catch {
				// ignore
			}
		}
		previousFocus = null;
	}

	function openPanel() {
		wrapper.setAttribute('data-hxl-state', 'open');
		if (canUseModal) {
			if (!panel.open) {
				previousFocus = doc.activeElement ?? null;
				try {
					panel.showModal();
				} catch {
					panel.setAttribute('open', '');
				}
			}
		} else {
			if (panel.hidden) {
				previousFocus = doc.activeElement ?? null;
			}
			panel.hidden = false;
		}
	}

	function matchesMode(info) {
		if (!info || !info.required) return false;
		if (mode === 'conflict') {
			return info.action === 'conflict';
		}
		return (
			info.action === 'recovery-required' ||
			(options.includeConflicts !== false && info.action === 'conflict')
		);
	}

	async function executeChoice(choice) {
		if (busy || disposed) return;
		const rt = resolveRuntime(options);
		if (!rt?.storage?.recover) {
			errEl.textContent = t('status.unavailable');
			errEl.hidden = false;
			return;
		}
		busy = true;
		wrapper.setAttribute('data-hxl-state', 'busy');
		errEl.hidden = true;
		for (const btn of actionsEl.children) {
			btn.disabled = true;
		}
		try {
			const res = await rt.storage.recover(choice);
			busy = false;
			if (disposed) return;
			if (choice === 'defer' || res?.status === 'recovered') {
				closePanel();
			} else {
				update();
			}
			options.onResolved?.(res);
		} catch (err) {
			busy = false;
			if (disposed) return;
			const summary = sanitizeErrorSummary(err);
			wrapper.setAttribute('data-hxl-state', 'error');
			errEl.textContent = `${summary.code}: ${summary.message}`;
			errEl.hidden = false;
			for (const btn of actionsEl.children) {
				btn.disabled = false;
			}
			options.onError?.(err);
		}
	}

	function renderInfo(info) {
		currentInfo = info;
		if (!matchesMode(info)) {
			closePanel();
			return;
		}

		const reasonKey = `recovery.reason.${info.reason}`;
		const reasonText = t(reasonKey);
		const displayReason =
			reasonText !== reasonKey ? reasonText : String(info.reason || '');
		const detailsParts = [];
		if (displayReason) detailsParts.push(displayReason);
		if (info.details?.htmlRevision !== undefined) {
			detailsParts.push(`File rev: ${info.details.htmlRevision}`);
		}
		if (info.details?.snapshotRevision !== undefined) {
			detailsParts.push(`Browser rev: ${info.details.snapshotRevision}`);
		}
		metaEl.textContent = detailsParts.join(' · ');

		actionsEl.textContent = '';
		const choices =
			Array.isArray(info.choices) && info.choices.length > 0
				? info.choices
				: ['defer'];

		// Place safe default ('defer' / 'independent-copy') visibly; wire each choice
		for (const choice of choices) {
			const btn = doc.createElement('button');
			btn.type = 'button';
			btn.setAttribute('data-hxl-part', `action-${choice}`);
			btn.textContent = t(`recovery.choice.${choice}`);
			btn.addEventListener('click', () => {
				executeChoice(choice);
			});
			actionsEl.append(btn);
		}

		openPanel();
	}

	function update(eventDetail = null) {
		if (disposed) return;
		const rt = resolveRuntime(options);
		const info =
			eventDetail &&
			typeof eventDetail === 'object' &&
			'required' in eventDetail
				? eventDetail
				: (rt?.storage?.getRecoveryInfo?.() ?? null);
		renderInfo(info);
	}

	// HUI06: ESC / native dialog cancel MUST map to safe 'defer' — NEVER delete data!
	if (canUseModal) {
		listeners.on(panel, 'cancel', (ev) => {
			ev.preventDefault();
			if (currentInfo?.required) {
				executeChoice('defer');
			} else {
				closePanel();
			}
		});
	}

	const rt = resolveRuntime(options);
	if (rt?.events) {
		listeners.on(rt.events, 'storage:recoveryrequired', (ev) =>
			update(ev?.detail ?? null),
		);
		listeners.on(rt.events, 'storage:conflict', (ev) =>
			update(ev?.detail ?? null),
		);
		listeners.on(rt.events, 'storage:migrationrequired', (ev) =>
			update(ev?.detail ?? null),
		);
		listeners.on(rt.events, 'storage:recovered', () => update());
		listeners.on(rt.events, 'app:ready', () => update());
	}

	root.append(wrapper);
	update();

	return {
		element: wrapper,
		update,
		dispose() {
			if (disposed) return;
			disposed = true;
			listeners.clear();
			closePanel();
			wrapper.remove();
			releaseHost();
		},
	};
}

export function mountRecoveryControls(root, options = {}) {
	return mountRecoveryOrConflict(root, options, {
		componentName: 'recovery-controls',
		mode: 'recovery',
	});
}

export function mountConflictControls(root, options = {}) {
	return mountRecoveryOrConflict(root, options, {
		componentName: 'conflict-controls',
		mode: 'conflict',
	});
}
