import {
	assertHostElement,
	createListenerBag,
	createTranslator,
	getDocument,
	resolveRuntime,
} from './shared.js';

function projectStatus(status, t) {
	if (!status) {
		return {
			state: 'clean',
			message: t('status.unavailable'),
			detail: '',
		};
	}

	const rev = status.revisions?.database ?? 0;
	const detail = `rev ${rev} · ${status.storageMode}`;

	// HUI05: Prioritize error / read-only / manual-only / download-requested over success
	if (
		status.file === 'failed' ||
		status.checkpoint === 'failed' ||
		status.draft === 'failed'
	) {
		return { state: 'failed', message: t('status.failed'), detail };
	}
	if (status.storageMode === 'read-only') {
		return { state: 'read-only', message: t('status.readOnly'), detail };
	}
	if (status.storageMode === 'manual-only') {
		return {
			state: 'manual-only',
			message: t('status.manualOnly'),
			detail,
		};
	}
	if (status.file === 'saving' || status.checkpoint === 'saving') {
		return { state: 'saving', message: t('status.saving'), detail };
	}
	if (status.file === 'download-requested') {
		return {
			state: 'download-requested',
			message: t('status.downloadRequested'),
			detail,
		};
	}
	if (status.file === 'saved') {
		return { state: 'saved', message: t('status.saved'), detail };
	}
	if (status.file === 'dirty') {
		if (status.checkpoint === 'saved' && status.draft === 'clean') {
			return {
				state: 'checkpoint-dirty',
				message: t('status.checkpointDirty'),
				detail,
			};
		}
		if (status.draft === 'saved') {
			return {
				state: 'draft-saved',
				message: t('status.draftSaved'),
				detail,
			};
		}
		return { state: 'editing', message: t('status.editing'), detail };
	}
	return { state: 'clean', message: t('status.clean'), detail };
}

export function mountSaveStatus(root, options = {}) {
	const releaseHost = assertHostElement(root, 'mountSaveStatus');
	const doc = getDocument(root, options);
	const t = createTranslator(options.messages);
	const listeners = createListenerBag();

	const container = doc.createElement('div');
	container.setAttribute('data-hxl-component', 'save-status');
	container.setAttribute('data-hxl-state', 'clean');

	const msgEl = doc.createElement('span');
	msgEl.setAttribute('data-hxl-part', 'message');
	msgEl.setAttribute('role', 'status');
	msgEl.setAttribute('aria-live', 'polite');

	const detailEl = doc.createElement('span');
	detailEl.setAttribute('data-hxl-part', 'detail');

	container.append(msgEl, detailEl);

	let lastAnnouncedKey = null;
	let disposed = false;

	function update() {
		if (disposed) return;
		const rt = resolveRuntime(options);
		const status = rt?.storage?.getStatus?.() ?? null;
		const projected = projectStatus(status, t);

		container.setAttribute('data-hxl-state', projected.state);
		detailEl.textContent = projected.detail;

		// HUI07: Announce only meaningful status transitions (never spam polite live region)
		const announceKey = `${projected.state}|${projected.message}`;
		if (announceKey !== lastAnnouncedKey) {
			lastAnnouncedKey = announceKey;
			msgEl.textContent = projected.message;
		}
	}

	const rt = resolveRuntime(options);
	if (rt?.events) {
		for (const evt of [
			'app:ready',
			'storage:statuschange',
			'storage:checkpoint',
			'storage:save',
			'storage:recovered',
			'storage:conflict',
			'storage:recoveryrequired',
			'storage:error',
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
