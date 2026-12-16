import {
	assertHostElement,
	createListenerBag,
	createTranslator,
	getDocument,
	nextUiId,
	resolveRuntime,
	sanitizeErrorSummary,
} from './shared.js';

const MIN_PASSPHRASE_LENGTH = 8;

export function mountProtectSettings(root, options = {}) {
	const releaseHost = assertHostElement(root, 'mountProtectSettings');
	const doc = getDocument(root, options);
	const t = createTranslator(options.messages);
	const listeners = createListenerBag();

	const container = doc.createElement('section');
	container.setAttribute('data-hxl-component', 'protect-settings');
	container.setAttribute('data-hxl-state', 'idle');

	const title = doc.createElement('h3');
	title.setAttribute('data-hxl-part', 'title');
	title.textContent = t('protect.settings.title');

	const statusLine = doc.createElement('p');
	statusLine.setAttribute('data-hxl-part', 'status');
	statusLine.textContent = t('protect.settings.statusDisabled');

	// Lock now button (shown when enabled & unlocked)
	const lockBtn = doc.createElement('button');
	lockBtn.type = 'button';
	lockBtn.setAttribute('data-hxl-part', 'lock');
	lockBtn.textContent = t('protect.settings.lockNow');
	lockBtn.hidden = true;

	// Enable section (optional mode when currently disabled)
	const enableGroup = doc.createElement('div');
	enableGroup.setAttribute('data-hxl-part', 'enable-group');
	enableGroup.hidden = true;

	const enPassId = nextUiId('protect-enable-pass');
	const enPassLabel = doc.createElement('label');
	enPassLabel.setAttribute('for', enPassId);
	enPassLabel.textContent = t('protect.newPassphraseLabel');
	const enPassInput = doc.createElement('input');
	enPassInput.type = 'password';
	enPassInput.id = enPassId;
	enPassInput.setAttribute('autocomplete', 'new-password');
	enPassInput.setAttribute('data-hxl-part', 'enable-passphrase');

	const enConfId = nextUiId('protect-enable-confirm');
	const enConfLabel = doc.createElement('label');
	enConfLabel.setAttribute('for', enConfId);
	enConfLabel.textContent = t('protect.confirmPassphraseLabel');
	const enConfInput = doc.createElement('input');
	enConfInput.type = 'password';
	enConfInput.id = enConfId;
	enConfInput.setAttribute('autocomplete', 'new-password');
	enConfInput.setAttribute('data-hxl-part', 'enable-confirm');

	const enAckId = nextUiId('protect-enable-ack');
	const enAckLabel = doc.createElement('label');
	enAckLabel.setAttribute('for', enAckId);
	const enAckInput = doc.createElement('input');
	enAckInput.type = 'checkbox';
	enAckInput.id = enAckId;
	enAckInput.setAttribute('data-hxl-part', 'enable-ack');
	const enAckText = doc.createElement('span');
	enAckText.textContent = t('protect.acknowledgeIrreversible');
	enAckLabel.append(enAckInput, enAckText);

	const enableBtn = doc.createElement('button');
	enableBtn.type = 'button';
	enableBtn.setAttribute('data-hxl-part', 'enable');
	enableBtn.textContent = t('protect.settings.enableButton');
	enableGroup.append(
		enPassLabel,
		enPassInput,
		enConfLabel,
		enConfInput,
		enAckLabel,
		enableBtn,
	);

	// Change passphrase section (when enabled & unlocked)
	const changeGroup = doc.createElement('div');
	changeGroup.setAttribute('data-hxl-part', 'change-group');
	changeGroup.hidden = true;

	const curPassId = nextUiId('protect-current-pass');
	const curPassLabel = doc.createElement('label');
	curPassLabel.setAttribute('for', curPassId);
	curPassLabel.textContent = t('protect.currentPassphraseLabel');
	const curPassInput = doc.createElement('input');
	curPassInput.type = 'password';
	curPassInput.id = curPassId;
	curPassInput.setAttribute('autocomplete', 'current-password');
	curPassInput.setAttribute('data-hxl-part', 'current-passphrase');

	const newPassId = nextUiId('protect-new-pass');
	const newPassLabel = doc.createElement('label');
	newPassLabel.setAttribute('for', newPassId);
	newPassLabel.textContent = t('protect.newPassphraseLabel');
	const newPassInput = doc.createElement('input');
	newPassInput.type = 'password';
	newPassInput.id = newPassId;
	newPassInput.setAttribute('autocomplete', 'new-password');
	newPassInput.setAttribute('data-hxl-part', 'new-passphrase');

	const newConfId = nextUiId('protect-new-confirm');
	const newConfLabel = doc.createElement('label');
	newConfLabel.setAttribute('for', newConfId);
	newConfLabel.textContent = t('protect.confirmPassphraseLabel');
	const newConfInput = doc.createElement('input');
	newConfInput.type = 'password';
	newConfInput.id = newConfId;
	newConfInput.setAttribute('autocomplete', 'new-password');
	newConfInput.setAttribute('data-hxl-part', 'new-confirm');

	const chAckId = nextUiId('protect-change-ack');
	const chAckLabel = doc.createElement('label');
	chAckLabel.setAttribute('for', chAckId);
	const chAckInput = doc.createElement('input');
	chAckInput.type = 'checkbox';
	chAckInput.id = chAckId;
	chAckInput.setAttribute('data-hxl-part', 'change-ack');
	const chAckText = doc.createElement('span');
	chAckText.textContent = t('protect.acknowledgeIrreversible');
	chAckLabel.append(chAckInput, chAckText);

	const changeBtn = doc.createElement('button');
	changeBtn.type = 'button';
	changeBtn.setAttribute('data-hxl-part', 'change');
	changeBtn.textContent = t('protect.settings.changeButton');
	changeGroup.append(
		curPassLabel,
		curPassInput,
		newPassLabel,
		newPassInput,
		newConfLabel,
		newConfInput,
		chAckLabel,
		changeBtn,
	);

	// Auto-lock minutes (default 0 = off)
	const autoLockGroup = doc.createElement('div');
	autoLockGroup.setAttribute('data-hxl-part', 'autolock-group');
	autoLockGroup.hidden = true;

	const autoLockId = nextUiId('protect-autolock');
	const autoLockLabel = doc.createElement('label');
	autoLockLabel.setAttribute('for', autoLockId);
	autoLockLabel.textContent = t('protect.settings.autoLockLabel');
	const autoLockInput = doc.createElement('input');
	autoLockInput.type = 'number';
	autoLockInput.id = autoLockId;
	autoLockInput.min = '0';
	autoLockInput.step = '1';
	autoLockInput.value = '0';
	autoLockInput.setAttribute('data-hxl-part', 'autolock-minutes');

	const autoLockBtn = doc.createElement('button');
	autoLockBtn.type = 'button';
	autoLockBtn.setAttribute('data-hxl-part', 'apply-autolock');
	autoLockBtn.textContent = t('protect.settings.applyAutoLock');
	autoLockGroup.append(autoLockLabel, autoLockInput, autoLockBtn);

	// Disable section (optional mode only, when enabled & unlocked)
	const disableGroup = doc.createElement('div');
	disableGroup.setAttribute('data-hxl-part', 'disable-group');
	disableGroup.hidden = true;

	const disPassId = nextUiId('protect-disable-pass');
	const disPassLabel = doc.createElement('label');
	disPassLabel.setAttribute('for', disPassId);
	disPassLabel.textContent = t('protect.currentPassphraseLabel');
	const disPassInput = doc.createElement('input');
	disPassInput.type = 'password';
	disPassInput.id = disPassId;
	disPassInput.setAttribute('autocomplete', 'current-password');
	disPassInput.setAttribute('data-hxl-part', 'disable-passphrase');

	const disableBtn = doc.createElement('button');
	disableBtn.type = 'button';
	disableBtn.setAttribute('data-hxl-part', 'disable');
	disableBtn.textContent = t('protect.settings.disableButton');
	disableGroup.append(disPassLabel, disPassInput, disableBtn);

	const messageEl = doc.createElement('p');
	messageEl.setAttribute('data-hxl-part', 'message');
	messageEl.setAttribute('role', 'status');
	messageEl.hidden = true;

	container.append(
		title,
		statusLine,
		lockBtn,
		enableGroup,
		changeGroup,
		autoLockGroup,
		disableGroup,
		messageEl,
	);

	let disposed = false;
	let busy = false;
	let boundEvents = null;

	function setMessage(text, isError = false) {
		if (!text) {
			messageEl.textContent = '';
			messageEl.hidden = true;
			return;
		}
		messageEl.setAttribute('role', isError ? 'alert' : 'status');
		messageEl.textContent = text;
		messageEl.hidden = false;
	}

	function clearSecrets() {
		enPassInput.value = '';
		enConfInput.value = '';
		enAckInput.checked = false;
		curPassInput.value = '';
		newPassInput.value = '';
		newConfInput.value = '';
		chAckInput.checked = false;
		disPassInput.value = '';
	}

	function bindEvents() {
		const rt = resolveRuntime(options);
		if (!rt?.events || boundEvents === rt.events) return;
		boundEvents = rt.events;
		listeners.on(rt.events, 'protect:locked', update);
		listeners.on(rt.events, 'protect:unlocked', update);
		listeners.on(rt.events, 'protect:changed', update);
		listeners.on(rt.events, 'app:ready', update);
		listeners.on(rt.events, 'app:statuschange', update);
	}

	function update() {
		if (disposed) return;
		bindEvents();
		const rt = resolveRuntime(options);
		const st = rt?.protect?.getStatus?.();
		if (!st) {
			statusLine.textContent = t('protect.error.unavailable');
			lockBtn.hidden = true;
			enableGroup.hidden = true;
			changeGroup.hidden = true;
			autoLockGroup.hidden = true;
			disableGroup.hidden = true;
			container.setAttribute('data-hxl-state', 'unavailable');
			return;
		}

		const isUnlocked = st.state === 'unlocked';
		statusLine.textContent = st.enabled
			? t('protect.settings.statusEnabled')
			: t('protect.settings.statusDisabled');
		container.setAttribute(
			'data-hxl-state',
			busy ? 'busy' : st.enabled ? st.state : 'disabled',
		);

		lockBtn.hidden = !(st.enabled && isUnlocked);
		lockBtn.disabled = busy;
		enableGroup.hidden = !(st.mode === 'optional' && !st.enabled);
		enableBtn.disabled = busy;
		changeGroup.hidden = !(st.enabled && isUnlocked);
		changeBtn.disabled = busy;
		autoLockGroup.hidden = !(st.enabled && isUnlocked);
		autoLockBtn.disabled = busy;
		autoLockInput.value = String(st.autoLockMinutes ?? 0);
		disableGroup.hidden = !(
			st.mode === 'optional' &&
			st.enabled &&
			isUnlocked
		);
		disableBtn.disabled = busy;
	}

	listeners.on(lockBtn, 'click', async () => {
		const rt = resolveRuntime(options);
		if (!rt?.protect || busy) return;
		busy = true;
		update();
		try {
			await rt.protect.lock();
			clearSecrets();
		} catch (err) {
			const s = sanitizeErrorSummary(err);
			setMessage(`${s.code}: ${s.message}`, true);
		} finally {
			busy = false;
			update();
		}
	});

	listeners.on(enableBtn, 'click', async () => {
		const rt = resolveRuntime(options);
		if (!rt?.protect || busy) return;
		const pass = enPassInput.value;
		if (pass.length < MIN_PASSPHRASE_LENGTH) {
			setMessage(t('protect.error.tooShort'), true);
			return;
		}
		if (pass !== enConfInput.value) {
			setMessage(t('protect.error.mismatch'), true);
			return;
		}
		if (!enAckInput.checked) {
			setMessage(t('protect.error.ackRequired'), true);
			return;
		}
		busy = true;
		setMessage('', false);
		update();
		try {
			const res = await rt.protect.enable(pass);
			clearSecrets();
			setMessage(
				res?.warning || t('protect.settings.enabledNotice'),
				false,
			);
		} catch (err) {
			clearSecrets();
			const s = sanitizeErrorSummary(err);
			setMessage(`${s.code}: ${s.message}`, true);
		} finally {
			busy = false;
			update();
		}
	});

	listeners.on(changeBtn, 'click', async () => {
		const rt = resolveRuntime(options);
		if (!rt?.protect || busy) return;
		const oldPass = curPassInput.value;
		const nextPass = newPassInput.value;
		if (nextPass.length < MIN_PASSPHRASE_LENGTH) {
			setMessage(t('protect.error.tooShort'), true);
			return;
		}
		if (nextPass !== newConfInput.value) {
			setMessage(t('protect.error.mismatch'), true);
			return;
		}
		if (!chAckInput.checked) {
			setMessage(t('protect.error.ackRequired'), true);
			return;
		}
		busy = true;
		setMessage('', false);
		update();
		try {
			await rt.protect.changePassphrase(oldPass, nextPass);
			clearSecrets();
			setMessage(t('protect.settings.changedNotice'), false);
		} catch (err) {
			clearSecrets();
			const s = sanitizeErrorSummary(err);
			setMessage(`${s.code}: ${s.message}`, true);
		} finally {
			busy = false;
			update();
		}
	});

	listeners.on(autoLockBtn, 'click', () => {
		const rt = resolveRuntime(options);
		if (!rt?.protect || busy) return;
		const mins = Number(autoLockInput.value);
		try {
			rt.protect.configure({ autoLockMinutes: mins });
			setMessage(t('protect.settings.autoLockApplied'), false);
			update();
		} catch (err) {
			const s = sanitizeErrorSummary(err);
			setMessage(`${s.code}: ${s.message}`, true);
		}
	});

	listeners.on(disableBtn, 'click', async () => {
		const rt = resolveRuntime(options);
		if (!rt?.protect || busy) return;
		const pass = disPassInput.value;
		busy = true;
		setMessage('', false);
		update();
		try {
			await rt.protect.disable(pass);
			clearSecrets();
			setMessage(t('protect.settings.disabledNotice'), false);
		} catch (err) {
			clearSecrets();
			const s = sanitizeErrorSummary(err);
			setMessage(`${s.code}: ${s.message}`, true);
		} finally {
			busy = false;
			update();
		}
	});

	root.append(container);
	update();

	return {
		element: container,
		update,
		dispose() {
			if (disposed) return;
			disposed = true;
			clearSecrets();
			listeners.clear();
			container.remove();
			releaseHost();
		},
	};
}
