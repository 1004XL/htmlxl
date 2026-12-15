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

export function mountProtectGate(root, options = {}) {
	const releaseHost = assertHostElement(root, 'mountProtectGate');
	const doc = getDocument(root, options);
	const t = createTranslator(options.messages);
	const listeners = createListenerBag();

	const container = doc.createElement('section');
	container.setAttribute('data-hxl-component', 'protect-gate');
	container.setAttribute('data-hxl-state', 'unlocked');
	container.hidden = true;

	const panel = doc.createElement('div');
	panel.setAttribute('data-hxl-part', 'panel');
	panel.setAttribute('role', 'region');

	const title = doc.createElement('h2');
	title.setAttribute('data-hxl-part', 'title');
	title.textContent = t('protect.gate.unlockTitle');

	const desc = doc.createElement('p');
	desc.setAttribute('data-hxl-part', 'description');
	desc.textContent = t('protect.gate.description');

	const form = doc.createElement('form');
	form.setAttribute('data-hxl-part', 'form');

	const passId = nextUiId('protect-pass');
	const passLabel = doc.createElement('label');
	passLabel.setAttribute('for', passId);
	passLabel.setAttribute('data-hxl-part', 'passphrase-label');
	passLabel.textContent = t('protect.passphraseLabel');

	const passInput = doc.createElement('input');
	passInput.type = 'password';
	passInput.id = passId;
	passInput.setAttribute('autocomplete', 'current-password');
	passInput.setAttribute('data-hxl-part', 'passphrase');

	const confirmGroup = doc.createElement('div');
	confirmGroup.setAttribute('data-hxl-part', 'confirm-group');
	confirmGroup.hidden = true;

	const confirmId = nextUiId('protect-confirm');
	const confirmLabel = doc.createElement('label');
	confirmLabel.setAttribute('for', confirmId);
	confirmLabel.textContent = t('protect.confirmPassphraseLabel');

	const confirmInput = doc.createElement('input');
	confirmInput.type = 'password';
	confirmInput.id = confirmId;
	confirmInput.setAttribute('autocomplete', 'new-password');
	confirmInput.setAttribute('data-hxl-part', 'confirm-passphrase');
	confirmGroup.append(confirmLabel, confirmInput);

	const ackGroup = doc.createElement('label');
	ackGroup.setAttribute('data-hxl-part', 'ack-group');
	ackGroup.hidden = true;

	const ackId = nextUiId('protect-ack');
	ackGroup.setAttribute('for', ackId);
	const ackInput = doc.createElement('input');
	ackInput.type = 'checkbox';
	ackInput.id = ackId;
	ackInput.setAttribute('data-hxl-part', 'ack-irreversible');
	const ackText = doc.createElement('span');
	ackText.textContent = t('protect.acknowledgeIrreversible');
	ackGroup.append(ackInput, ackText);

	const submitBtn = doc.createElement('button');
	submitBtn.type = 'submit';
	submitBtn.setAttribute('data-hxl-part', 'submit');
	submitBtn.textContent = t('protect.unlockButton');

	const messageEl = doc.createElement('p');
	messageEl.setAttribute('data-hxl-part', 'message');
	messageEl.setAttribute('role', 'alert');
	messageEl.hidden = true;

	form.append(passLabel, passInput, confirmGroup, ackGroup, submitBtn);
	panel.append(title, desc, form, messageEl);
	container.append(panel);

	let disposed = false;
	let busy = false;
	let boundEvents = null;

	function setMessage(text, isError = true) {
		if (!text) {
			messageEl.textContent = '';
			messageEl.hidden = true;
			return;
		}
		messageEl.setAttribute('role', isError ? 'alert' : 'status');
		messageEl.textContent = text;
		messageEl.hidden = false;
	}

	function clearInputs() {
		passInput.value = '';
		confirmInput.value = '';
		ackInput.checked = false;
	}

	function bindRuntimeEvents() {
		const rt = resolveRuntime(options);
		if (!rt?.events || boundEvents === rt.events) return;
		boundEvents = rt.events;
		listeners.on(rt.events, 'protect:locked', () => update());
		listeners.on(rt.events, 'protect:unlocked', () => {
			clearInputs();
			setMessage('', false);
			update();
		});
		listeners.on(rt.events, 'protect:changed', () => update());
		listeners.on(rt.events, 'app:ready', () => update());
		listeners.on(rt.events, 'app:statuschange', () => update());
	}

	function update() {
		if (disposed) return;
		bindRuntimeEvents();
		const rt = resolveRuntime(options);
		const st = rt?.protect?.getStatus?.();
		if (!st || st.state === 'unlocked') {
			container.setAttribute('data-hxl-state', 'unlocked');
			container.hidden = true;
			return;
		}

		const isSetup = st.state === 'needs-setup';
		container.setAttribute('data-hxl-state', st.state);
		container.hidden = false;
		title.textContent = isSetup
			? t('protect.gate.setupTitle')
			: t('protect.gate.unlockTitle');
		desc.textContent = isSetup
			? t('protect.gate.setupDescription')
			: t('protect.gate.description');
		passInput.setAttribute(
			'autocomplete',
			isSetup ? 'new-password' : 'current-password',
		);
		confirmGroup.hidden = !isSetup;
		ackGroup.hidden = !isSetup;
		submitBtn.textContent = busy
			? t('protect.working')
			: isSetup
				? t('protect.setupButton')
				: t('protect.unlockButton');
		submitBtn.disabled = busy;
	}

	async function handleSubmit(ev) {
		ev?.preventDefault?.();
		if (busy || disposed) return;
		const rt = resolveRuntime(options);
		if (!rt?.protect) {
			setMessage(t('protect.error.unavailable'), true);
			return;
		}
		const st = rt.protect.getStatus();
		const isSetup = st.state === 'needs-setup';
		const pass = passInput.value;

		if (isSetup) {
			if (pass.length < MIN_PASSPHRASE_LENGTH) {
				setMessage(t('protect.error.tooShort'), true);
				return;
			}
			if (pass !== confirmInput.value) {
				setMessage(t('protect.error.mismatch'), true);
				return;
			}
			if (!ackInput.checked) {
				setMessage(t('protect.error.ackRequired'), true);
				return;
			}
		} else if (!pass) {
			setMessage(t('protect.error.tooShort'), true);
			return;
		}

		busy = true;
		setMessage('', false);
		update();

		try {
			if (isSetup) {
				if (typeof options.onSetup === 'function') {
					await options.onSetup(pass, rt);
				} else {
					await rt.protect.setup(pass);
				}
			} else if (typeof options.onUnlock === 'function') {
				await options.onUnlock(pass, rt);
			} else if (typeof options.getKeyBundle === 'function') {
				const bundle = await options.getKeyBundle(rt);
				await rt.protect.unlockWithKeyBundle(bundle, pass);
			} else {
				await rt.protect.unlock(pass);
			}
			clearInputs();
		} catch (err) {
			const summary = sanitizeErrorSummary(err);
			setMessage(`${summary.code}: ${summary.message}`, true);
			passInput.value = '';
		} finally {
			busy = false;
			update();
		}
	}

	listeners.on(form, 'submit', handleSubmit);
	listeners.on(submitBtn, 'click', (ev) => {
		// Support MiniDOM/unit tests that invoke submitBtn.click() directly
		if (typeof form.requestSubmit !== 'function') {
			handleSubmit(ev);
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
			clearInputs();
			listeners.clear();
			container.remove();
			releaseHost();
		},
	};
}
