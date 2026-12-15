import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	DEFAULT_MESSAGES,
	mountProtectGate,
	mountProtectSettings,
	mountSystemError,
} from '../runtime/system-ui/index.js';

const ROOT = process.cwd();

function createMiniDom() {
	class MiniElement {
		constructor(tag, ownerDocument) {
			this.tagName = tag.toUpperCase();
			this.ownerDocument = ownerDocument;
			this.attrs = new Map();
			this.children = [];
			this.parentNode = null;
			this._text = '';
			this.listeners = new Map();
			this.hidden = false;
			this.disabled = false;
			this.checked = false;
			this.value = '';
			this.type = '';
			this.id = '';
			this.min = '';
			this.step = '';
			this.isConnected = false;
		}

		get textContent() {
			if (this.children.length === 0) return this._text;
			return this.children.map((c) => c.textContent).join('');
		}

		set textContent(val) {
			this._text = String(val ?? '');
			this.children = [];
		}

		setAttribute(name, val) {
			const str = String(val);
			this.attrs.set(name, str);
			if (name === 'id') this.id = str;
		}

		getAttribute(name) {
			if (name === 'id' && this.id) return this.id;
			return this.attrs.has(name) ? this.attrs.get(name) : null;
		}

		append(...nodes) {
			for (const node of nodes) {
				node.parentNode = this;
				node.isConnected = true;
				this.children.push(node);
			}
		}

		remove() {
			if (!this.parentNode) return;
			const idx = this.parentNode.children.indexOf(this);
			if (idx >= 0) this.parentNode.children.splice(idx, 1);
			this.parentNode = null;
			this.isConnected = false;
		}

		addEventListener(type, fn) {
			if (!this.listeners.has(type)) this.listeners.set(type, new Set());
			this.listeners.get(type).add(fn);
		}

		removeEventListener(type, fn) {
			this.listeners.get(type)?.delete(fn);
		}

		dispatchEvent(ev) {
			const set = this.listeners.get(ev.type);
			if (!set) return true;
			for (const fn of [...set]) {
				fn(ev);
			}
			return !ev.defaultPrevented;
		}

		click() {
			this.dispatchEvent({ type: 'click', preventDefault() {} });
		}

		querySelector(selector) {
			const attrMatch = /^\[([^=\]]+)="([^"]+)"\]$/.exec(selector);
			const stack = [...this.children];
			while (stack.length > 0) {
				const cur = stack.shift();
				if (attrMatch) {
					if (cur.getAttribute(attrMatch[1]) === attrMatch[2]) {
						return cur;
					}
				} else if (cur.tagName === selector.toUpperCase()) {
					return cur;
				}
				stack.push(...cur.children);
			}
			return null;
		}

		querySelectorAll(selector) {
			const attrMatch = /^\[([^=\]]+)(?:="([^"]+)")?\]$/.exec(selector);
			const out = [];
			const walk = (node) => {
				for (const child of node.children) {
					if (attrMatch) {
						const val = child.getAttribute(attrMatch[1]);
						if (
							val !== null &&
							(attrMatch[2] === undefined || val === attrMatch[2])
						) {
							out.push(child);
						}
					} else if (child.tagName === selector.toUpperCase()) {
						out.push(child);
					}
					walk(child);
				}
			};
			walk(this);
			return out;
		}
	}

	const doc = {
		createElement(tag) {
			return new MiniElement(tag, doc);
		},
	};
	return { doc, createHost: () => new MiniElement('div', doc) };
}

function createTrackedEventTarget() {
	const inner = new EventTarget();
	let activeCount = 0;
	return {
		addEventListener(type, fn, opts) {
			activeCount += 1;
			inner.addEventListener(type, fn, opts);
		},
		removeEventListener(type, fn, opts) {
			activeCount -= 1;
			inner.removeEventListener(type, fn, opts);
		},
		dispatchEvent(ev) {
			return inner.dispatchEvent(ev);
		},
		getListenerCount() {
			return activeCount;
		},
	};
}

test('W18 mountProtectGate mounts before start(), enforces setup validation, unlocks, clears inputs, and re-locks', async () => {
	const { doc, createHost } = createMiniDom();
	const events = createTrackedEventTarget();
	let status = {
		enabled: true,
		mode: 'required',
		state: 'needs-setup',
		autoLockMinutes: 0,
	};
	const calls = [];

	// Mounted BEFORE runtime.protect exists (simulating startup before HtmlXL.start())
	const runtime = { events, protect: null };
	const host = createHost();
	const gate = mountProtectGate(host, {
		document: doc,
		runtime,
		messages: { 'protect.gate.setupTitle': '초기 암호 설정' },
	});
	assert.equal(gate.element.hidden, true);
	assert.equal(gate.element.getAttribute('data-hxl-state'), 'unlocked');

	// Attach runtime.protect and fire app:statuschange (start completed with deferMount)
	runtime.protect = {
		getStatus: () => ({ ...status }),
		async setup(pass) {
			calls.push(['setup', pass]);
			status = { ...status, state: 'unlocked', enabled: true };
			events.dispatchEvent(new CustomEvent('protect:unlocked'));
		},
		async unlock(pass) {
			calls.push(['unlock', pass]);
			if (pass !== 'correct-pass-123') {
				const err = new Error('Incorrect passphrase.');
				err.code = 'PROTECT_INVALID_PASSPHRASE';
				throw err;
			}
			status = { ...status, state: 'unlocked' };
			events.dispatchEvent(new CustomEvent('protect:unlocked'));
		},
	};
	events.dispatchEvent(new CustomEvent('app:statuschange'));

	assert.equal(gate.element.hidden, false);
	assert.equal(gate.element.getAttribute('data-hxl-state'), 'needs-setup');
	assert.equal(
		gate.element.querySelector('[data-hxl-part="title"]').textContent,
		'초기 암호 설정',
	);
	assert.equal(
		gate.element.querySelector('[data-hxl-part="confirm-group"]').hidden,
		false,
	);
	assert.equal(
		gate.element.querySelector('[data-hxl-part="ack-group"]').hidden,
		false,
	);

	const passInput = gate.element.querySelector('[data-hxl-part="passphrase"]');
	const confirmInput = gate.element.querySelector(
		'[data-hxl-part="confirm-passphrase"]',
	);
	const ackInput = gate.element.querySelector(
		'[data-hxl-part="ack-irreversible"]',
	);
	const submitBtn = gate.element.querySelector('[data-hxl-part="submit"]');
	const msgEl = gate.element.querySelector('[data-hxl-part="message"]');

	// 1) Short passphrase rejected
	passInput.value = 'short';
	confirmInput.value = 'short';
	ackInput.checked = true;
	submitBtn.click();
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(msgEl.textContent, DEFAULT_MESSAGES['protect.error.tooShort']);
	assert.equal(calls.length, 0);

	// 2) Mismatch rejected
	passInput.value = 'correct-pass-123';
	confirmInput.value = 'different-pass-123';
	ackInput.checked = true;
	submitBtn.click();
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(msgEl.textContent, DEFAULT_MESSAGES['protect.error.mismatch']);
	assert.equal(calls.length, 0);

	// 3) Missing irreversible ack rejected
	passInput.value = 'correct-pass-123';
	confirmInput.value = 'correct-pass-123';
	ackInput.checked = false;
	submitBtn.click();
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(
		msgEl.textContent,
		DEFAULT_MESSAGES['protect.error.ackRequired'],
	);
	assert.equal(calls.length, 0);

	// 4) Valid setup succeeds, clears inputs, and hides gate
	ackInput.checked = true;
	submitBtn.click();
	await new Promise((r) => setTimeout(r, 10));
	assert.deepEqual(calls[0], ['setup', 'correct-pass-123']);
	assert.equal(passInput.value, '');
	assert.equal(confirmInput.value, '');
	assert.equal(ackInput.checked, false);
	assert.equal(gate.element.hidden, true);
	assert.equal(gate.element.getAttribute('data-hxl-state'), 'unlocked');

	// 5) Re-lock re-shows gate in 'locked' state (confirm/ack hidden)
	status = { ...status, state: 'locked' };
	events.dispatchEvent(new CustomEvent('protect:locked'));
	assert.equal(gate.element.hidden, false);
	assert.equal(gate.element.getAttribute('data-hxl-state'), 'locked');
	assert.equal(
		gate.element.querySelector('[data-hxl-part="confirm-group"]').hidden,
		true,
	);
	assert.equal(
		gate.element.querySelector('[data-hxl-part="ack-group"]').hidden,
		true,
	);

	// 6) Wrong passphrase shows sanitized error and wipes pass input
	passInput.value = 'wrong-passphrase';
	submitBtn.click();
	await new Promise((r) => setTimeout(r, 10));
	assert.match(msgEl.textContent, /PROTECT_INVALID_PASSPHRASE/);
	assert.equal(passInput.value, '');
	assert.equal(gate.element.hidden, false);

	// 7) Correct passphrase unlocks and hides gate
	passInput.value = 'correct-pass-123';
	submitBtn.click();
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(gate.element.hidden, true);
	assert.equal(passInput.value, '');

	// 8) Duplicate mount rejected; dispose releases host and removes all listeners
	assert.throws(
		() => mountProtectGate(host, { document: doc, runtime }),
		/already has an active/i,
	);
	gate.dispose();
	assert.equal(host.children.length, 0);
	assert.equal(events.getListenerCount(), 0);
});

test('W18 mountProtectGate supports D1 getKeyBundle, onUnlock, and onSetup hooks', async () => {
	const { doc, createHost } = createMiniDom();
	const events = createTrackedEventTarget();
	let unlockedBundle = null;
	let setupPass = null;
	let status = { enabled: true, mode: 'required', state: 'locked' };

	const runtime = {
		events,
		protect: {
			getStatus: () => ({ ...status }),
			async unlockWithKeyBundle(bundle, pass) {
				unlockedBundle = { bundle, pass };
				status = { ...status, state: 'unlocked' };
				events.dispatchEvent(new CustomEvent('protect:unlocked'));
			},
		},
	};

	const host1 = createHost();
	const gate1 = mountProtectGate(host1, {
		document: doc,
		runtime,
		getKeyBundle: async () => ({ v: 1, keyEpoch: 'ep-d1' }),
	});
	const pass1 = gate1.element.querySelector('[data-hxl-part="passphrase"]');
	pass1.value = 'd1-secret-pass';
	gate1.element.querySelector('[data-hxl-part="submit"]').click();
	await new Promise((r) => setTimeout(r, 10));
	assert.deepEqual(unlockedBundle, {
		bundle: { v: 1, keyEpoch: 'ep-d1' },
		pass: 'd1-secret-pass',
	});
	assert.equal(gate1.element.hidden, true);

	// Verify unique IDs across two independent hosts & onSetup hook
	status = { enabled: true, mode: 'required', state: 'needs-setup' };
	const host2 = createHost();
	const gate2 = mountProtectGate(host2, {
		document: doc,
		runtime,
		onSetup: async (pass) => {
			setupPass = pass;
			status = { ...status, state: 'unlocked' };
			events.dispatchEvent(new CustomEvent('protect:unlocked'));
		},
	});
	const ids1 = gate1.element.querySelectorAll('[id]').map((el) => el.id);
	const ids2 = gate2.element.querySelectorAll('[id]').map((el) => el.id);
	assert.ok(ids1.length >= 3 && ids2.length >= 3);
	for (const id of ids1) {
		assert.equal(ids2.includes(id), false, `Duplicate ID: ${id}`);
	}

	gate2.element.querySelector('[data-hxl-part="passphrase"]').value =
		'fresh-d1-pass';
	gate2.element.querySelector('[data-hxl-part="confirm-passphrase"]').value =
		'fresh-d1-pass';
	gate2.element.querySelector('[data-hxl-part="ack-irreversible"]').checked =
		true;
	gate2.element.querySelector('[data-hxl-part="submit"]').click();
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(setupPass, 'fresh-d1-pass');

	gate1.dispose();
	gate2.dispose();
	assert.equal(events.getListenerCount(), 0);
});

test('W18 mountProtectSettings handles optional enable/change/autoLock/lock/disable and hides disable in required mode', async () => {
	const { doc, createHost } = createMiniDom();
	const events = createTrackedEventTarget();
	let status = {
		enabled: false,
		mode: 'optional',
		state: 'unlocked',
		autoLockMinutes: 0,
	};
	const log = [];

	const runtime = {
		events,
		protect: {
			getStatus: () => ({ ...status }),
			async enable(pass) {
				log.push(['enable', pass]);
				status = { ...status, enabled: true, state: 'unlocked' };
				events.dispatchEvent(new CustomEvent('protect:changed'));
				return {
					status: 'enabled',
					warning: 'Plaintext disk copies remain until overwritten.',
				};
			},
			async changePassphrase(oldPass, newPass) {
				log.push(['change', oldPass, newPass]);
				events.dispatchEvent(new CustomEvent('protect:changed'));
			},
			configure(opts) {
				log.push(['configure', opts]);
				status = { ...status, autoLockMinutes: opts.autoLockMinutes };
				return { ...status };
			},
			async lock() {
				log.push(['lock']);
				status = { ...status, state: 'locked' };
				events.dispatchEvent(new CustomEvent('protect:locked'));
			},
			async disable(pass) {
				log.push(['disable', pass]);
				status = { ...status, enabled: false, state: 'unlocked' };
				events.dispatchEvent(new CustomEvent('protect:changed'));
			},
		},
	};

	const host = createHost();
	const ui = mountProtectSettings(host, { document: doc, runtime });

	// Initially optional & disabled: only enable-group visible
	assert.equal(
		ui.element.querySelector('[data-hxl-part="enable-group"]').hidden,
		false,
	);
	assert.equal(
		ui.element.querySelector('[data-hxl-part="change-group"]').hidden,
		true,
	);
	assert.equal(
		ui.element.querySelector('[data-hxl-part="disable-group"]').hidden,
		true,
	);
	assert.equal(
		ui.element.querySelector('[data-hxl-part="lock"]').hidden,
		true,
	);

	// Enable protection (validates min length, match, ack)
	ui.element.querySelector('[data-hxl-part="enable-passphrase"]').value =
		'vault-pass-1';
	ui.element.querySelector('[data-hxl-part="enable-confirm"]').value =
		'vault-pass-1';
	ui.element.querySelector('[data-hxl-part="enable-ack"]').checked = true;
	ui.element.querySelector('[data-hxl-part="enable"]').click();
	await new Promise((r) => setTimeout(r, 10));

	assert.deepEqual(log[0], ['enable', 'vault-pass-1']);
	assert.equal(
		ui.element.querySelector('[data-hxl-part="enable-passphrase"]').value,
		'',
	);
	assert.match(
		ui.element.querySelector('[data-hxl-part="message"]').textContent,
		/Plaintext disk copies remain/,
	);
	assert.equal(
		ui.element.querySelector('[data-hxl-part="change-group"]').hidden,
		false,
	);
	assert.equal(
		ui.element.querySelector('[data-hxl-part="disable-group"]').hidden,
		false,
	);
	assert.equal(
		ui.element.querySelector('[data-hxl-part="lock"]').hidden,
		false,
	);

	// Change passphrase
	ui.element.querySelector('[data-hxl-part="current-passphrase"]').value =
		'vault-pass-1';
	ui.element.querySelector('[data-hxl-part="new-passphrase"]').value =
		'vault-pass-2';
	ui.element.querySelector('[data-hxl-part="new-confirm"]').value =
		'vault-pass-2';
	ui.element.querySelector('[data-hxl-part="change-ack"]').checked = true;
	ui.element.querySelector('[data-hxl-part="change"]').click();
	await new Promise((r) => setTimeout(r, 10));
	assert.deepEqual(log[1], ['change', 'vault-pass-1', 'vault-pass-2']);
	assert.equal(
		ui.element.querySelector('[data-hxl-part="new-passphrase"]').value,
		'',
	);

	// Configure auto-lock minutes
	ui.element.querySelector('[data-hxl-part="autolock-minutes"]').value = '15';
	ui.element.querySelector('[data-hxl-part="apply-autolock"]').click();
	assert.deepEqual(log[2], ['configure', { autoLockMinutes: 15 }]);

	// Disable protection (optional mode)
	ui.element.querySelector('[data-hxl-part="disable-passphrase"]').value =
		'vault-pass-2';
	ui.element.querySelector('[data-hxl-part="disable"]').click();
	await new Promise((r) => setTimeout(r, 10));
	assert.deepEqual(log[3], ['disable', 'vault-pass-2']);
	assert.equal(
		ui.element.querySelector('[data-hxl-part="disable-passphrase"]').value,
		'',
	);
	assert.equal(
		ui.element.querySelector('[data-hxl-part="enable-group"]').hidden,
		false,
	);

	// Required mode hides disable-group even when enabled & unlocked
	status = {
		enabled: true,
		mode: 'required',
		state: 'unlocked',
		autoLockMinutes: 0,
	};
	ui.update();
	assert.equal(
		ui.element.querySelector('[data-hxl-part="disable-group"]').hidden,
		true,
	);
	assert.equal(
		ui.element.querySelector('[data-hxl-part="lock"]').hidden,
		false,
	);

	// Lock now button triggers lock()
	ui.element.querySelector('[data-hxl-part="lock"]').click();
	await new Promise((r) => setTimeout(r, 10));
	assert.deepEqual(log[4], ['lock']);
	assert.equal(
		ui.element.querySelector('[data-hxl-part="change-group"]').hidden,
		true,
	);

	ui.dispose();
	assert.equal(events.getListenerCount(), 0);
});

test('W18 mountSystemError handles d1:error events and basic.css scopes protect components', () => {
	const { doc, createHost } = createMiniDom();
	const events = createTrackedEventTarget();
	const host = createHost();
	const errUi = mountSystemError(host, {
		document: doc,
		runtime: { events },
	});

	events.dispatchEvent(
		new CustomEvent('d1:error', {
			detail: {
				error: {
					code: 'D1_UNCERTAIN_WRITE',
					message: 'Worker timed out after submitting write.',
				},
			},
		}),
	);
	assert.equal(errUi.element.getAttribute('data-hxl-state'), 'visible');
	assert.equal(
		errUi.element.querySelector('[data-hxl-part="code"]').textContent,
		'D1_UNCERTAIN_WRITE',
	);

	errUi.dispose();
	assert.equal(events.getListenerCount(), 0);

	const basicCss = readFileSync(
		resolve(ROOT, 'runtime/system-ui/basic.css'),
		'utf8',
	);
	assert.match(
		basicCss,
		/:where\(\[data-hxl-component=['"]protect-gate['"]\]\)/,
	);
	assert.match(
		basicCss,
		/:where\(\[data-hxl-component=['"]protect-settings['"]\]\)/,
	);
});
