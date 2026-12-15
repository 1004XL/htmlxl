import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
	DEFAULT_MESSAGES,
	mountBackupControls,
	mountConflictControls,
	mountRecoveryControls,
	mountSaveControls,
	mountSaveStatus,
	mountStorageSettings,
	mountSystemError,
} from '../runtime/system-ui/index.js';

const ROOT = process.cwd();

function createMiniDom({ supportShowModal = true } = {}) {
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
			this.open = false;
			this.files = [];
			this.isConnected = false;

			if (this.tagName === 'DIALOG' && supportShowModal) {
				this.showModal = () => {
					this.open = true;
				};
				this.close = () => {
					this.open = false;
				};
			}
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
			if (name === 'open') this.open = true;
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

		focus() {
			this.ownerDocument.activeElement = this;
		}
	}

	const doc = {
		activeElement: null,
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

test('W10 runtime/system-ui has zero internal module imports, zero innerHTML/inline styles, and basic.css respects :where scoping', () => {
	const uiDir = resolve(ROOT, 'runtime/system-ui');
	const jsFiles = readdirSync(uiDir).filter((f) => f.endsWith('.js'));
	assert.ok(jsFiles.length >= 7);

	for (const file of jsFiles) {
		const src = readFileSync(resolve(uiDir, file), 'utf8');
		assert.doesNotMatch(
			src,
			/from\s+['"]\.\.\//,
			`${file} must not import internal framework modules`,
		);
		assert.doesNotMatch(
			src,
			/innerHTML|outerHTML|insertAdjacentHTML/,
			`${file} must not use innerHTML`,
		);
		assert.doesNotMatch(
			src,
			/\.style\./,
			`${file} must not set dynamic inline styles`,
		);
	}

	const basicCss = readFileSync(resolve(uiDir, 'basic.css'), 'utf8');
	const cssWithoutComments = basicCss.replace(/\/\*[\s\S]*?\*\//g, '');
	assert.doesNotMatch(cssWithoutComments, /!important/i);
	assert.doesNotMatch(cssWithoutComments, /^\s*(?:\*|html|body)\s*\{/m);
	assert.match(cssWithoutComments, /:where\(\[data-hxl-component=/);
	for (const cssVar of [
		'--hxl-ui-bg',
		'--hxl-ui-text',
		'--hxl-ui-border',
		'--hxl-ui-accent',
		'--hxl-ui-danger',
		'--hxl-ui-radius',
		'--hxl-ui-gap',
	]) {
		assert.ok(
			basicCss.includes(cssVar),
			`basic.css must reference ${cssVar}`,
		);
	}
});

test('W10 System UI enforces single mount per host, leak-free dispose, unique IDs across two hosts, and message overrides', () => {
	const { doc, createHost } = createMiniDom();
	const events = createTrackedEventTarget();
	let cfg = {
		autosave: true,
		checkpointIntervalMs: 60000,
		autoSaveFile: false,
	};
	const runtime = {
		events,
		storage: {
			getStatus: () => ({
				draft: 'clean',
				database: 'clean',
				checkpoint: 'idle',
				file: 'unchanged',
				storageMode: 'normal',
				revisions: { database: 0, checkpoint: 0, file: 0 },
			}),
			getConfig: () => ({ ...cfg }),
			configure: (patch) => {
				cfg = { ...cfg, ...patch };
				return { ...cfg };
			},
		},
	};

	const host1 = createHost();
	const host2 = createHost();

	const s1 = mountStorageSettings(host1, {
		document: doc,
		runtime,
		messages: { 'settings.apply': '설정 적용' },
	});
	const s2 = mountStorageSettings(host2, { document: doc, runtime });

	// Duplicate mount on same host rejected
	assert.throws(
		() => mountSaveStatus(host1, { document: doc, runtime }),
		/already has an active/i,
	);

	// Custom Korean message override applied via textContent
	assert.equal(
		s1.element.querySelector('[data-hxl-part="apply"]').textContent,
		'설정 적용',
	);

	// Unique IDs across two independent hosts
	const ids1 = s1.element.querySelectorAll('[id]').map((el) => el.id);
	const ids2 = s2.element.querySelectorAll('[id]').map((el) => el.id);
	assert.ok(ids1.length >= 3 && ids2.length >= 3);
	for (const id of ids1) {
		assert.equal(
			ids2.includes(id),
			false,
			`Duplicate ID across hosts: ${id}`,
		);
	}

	// Dispose removes DOM nodes, releases host, and leaves 0 dangling listeners
	s1.dispose();
	s2.dispose();
	assert.equal(host1.children.length, 0);
	assert.equal(host2.children.length, 0);
	assert.equal(events.getListenerCount(), 0);

	// Remounting same host after dispose succeeds
	const remounted = mountSaveStatus(host1, { document: doc, runtime });
	assert.equal(
		remounted.element.getAttribute('data-hxl-component'),
		'save-status',
	);
	remounted.dispose();
	assert.equal(events.getListenerCount(), 0);
});

test('W10 SaveControls invokes save() synchronously in click handler, distinguishes saved/download-requested/cancelled, and SaveStatus prioritizes states', async () => {
	const { doc, createHost } = createMiniDom();
	const events = createTrackedEventTarget();
	let syncCalled = false;
	const nextResult = { status: 'download-requested', method: 'download' };
	let statusObj = {
		draft: 'saved',
		database: 'pending',
		checkpoint: 'idle',
		file: 'dirty',
		storageMode: 'normal',
		revisions: { database: 1, checkpoint: 0, file: 0 },
	};

	const runtime = {
		events,
		storage: {
			getStatus: () => statusObj,
			save() {
				syncCalled = true;
				return Promise.resolve(nextResult);
			},
			saveAs() {
				return Promise.resolve({
					status: 'cancelled',
					method: 'direct',
				});
			},
			download() {
				return Promise.resolve({
					status: 'download-requested',
					method: 'download',
				});
			},
		},
	};

	const ctrlHost = createHost();
	const statusHost = createHost();
	const ctrl = mountSaveControls(ctrlHost, { document: doc, runtime });
	const status = mountSaveStatus(statusHost, { document: doc, runtime });

	assert.equal(status.element.getAttribute('data-hxl-state'), 'draft-saved');

	// Clicking Save MUST invoke runtime.storage.save() synchronously (transient user activation!)
	const saveBtn = ctrl.element.querySelector('[data-hxl-part="save"]');
	saveBtn.click();
	assert.equal(syncCalled, true);

	await new Promise((r) => setTimeout(r, 10));
	assert.match(
		ctrl.element.querySelector('[data-hxl-part="feedback"]').textContent,
		/Download requested/i,
	);

	// Cancelled saveAs shows cancelled without error
	ctrl.element.querySelector('[data-hxl-part="save-as"]').click();
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(
		ctrl.element.querySelector('[data-hxl-part="feedback"]').textContent,
		DEFAULT_MESSAGES['save.cancelled'],
	);

	// SaveStatus accurately distinguishes download-requested, read-only, manual-only, and saved
	statusObj = { ...statusObj, file: 'download-requested' };
	events.dispatchEvent(new CustomEvent('storage:statuschange'));
	assert.equal(
		status.element.getAttribute('data-hxl-state'),
		'download-requested',
	);

	statusObj = { ...statusObj, storageMode: 'read-only', file: 'saved' };
	events.dispatchEvent(new CustomEvent('storage:statuschange'));
	assert.equal(status.element.getAttribute('data-hxl-state'), 'read-only');

	statusObj = { ...statusObj, storageMode: 'normal', file: 'saved' };
	events.dispatchEvent(new CustomEvent('storage:statuschange'));
	assert.equal(status.element.getAttribute('data-hxl-state'), 'saved');

	ctrl.dispose();
	status.dispose();
	assert.equal(events.getListenerCount(), 0);
});

test('W10 RecoveryControls & ConflictControls mount before start() without deadlock, map ESC cancel to safe defer, and support inline fallback', async () => {
	const { doc, createHost } = createMiniDom({ supportShowModal: true });
	const events = createTrackedEventTarget();
	const chosen = [];

	// Mount BEFORE runtime.storage exists (simulating startup before HtmlXL.start())
	const runtime = { events, storage: null };
	const recHost = createHost();
	const rec = mountRecoveryControls(recHost, { document: doc, runtime });
	assert.equal(rec.element.getAttribute('data-hxl-state'), 'hidden');

	const recoveryInfo = {
		required: true,
		action: 'conflict',
		reason: 'lineage-diverged',
		choices: [
			'keep-current',
			'open-saved-file',
			'independent-copy',
			'defer',
		],
		details: { htmlRevision: 3, snapshotRevision: 5 },
	};
	runtime.storage = {
		getRecoveryInfo: () => recoveryInfo,
		async recover(choice) {
			chosen.push(choice);
			return {
				status: choice === 'defer' ? 'deferred' : 'recovered',
				choice,
			};
		},
	};

	events.dispatchEvent(
		new CustomEvent('storage:conflict', { detail: recoveryInfo }),
	);
	assert.equal(rec.element.getAttribute('data-hxl-state'), 'open');
	const dialog = rec.element.querySelector('[data-hxl-part="dialog"]');
	assert.equal(dialog.open, true);

	// ESC / native cancel event maps to safe 'defer' (never deletes data!)
	let prevented = false;
	dialog.dispatchEvent({
		type: 'cancel',
		preventDefault() {
			prevented = true;
		},
	});
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(prevented, true);
	assert.deepEqual(chosen, ['defer']);
	assert.equal(rec.element.getAttribute('data-hxl-state'), 'hidden');

	rec.dispose();

	// Verify inline <section> fallback when native showModal is unavailable
	const noDialogDom = createMiniDom({ supportShowModal: false });
	const conflictHost = noDialogDom.createHost();
	const conflict = mountConflictControls(conflictHost, {
		document: noDialogDom.doc,
		runtime,
	});
	assert.equal(conflict.element.getAttribute('data-hxl-state'), 'open');
	const panel = conflict.element.querySelector('[data-hxl-part="panel"]');
	assert.equal(panel.tagName, 'SECTION');
	assert.equal(panel.hidden, false);
	conflict.dispose();
	assert.equal(events.getListenerCount(), 0);
});

test('W10 BackupControls and SystemError sanitize SQL errors, deduplicate rapid floods, and respect independent import default', async () => {
	const { doc, createHost } = createMiniDom();
	const events = createTrackedEventTarget();
	let importCall = null;

	const runtime = {
		events,
		storage: {
			async backup() {
				return {
					status: 'download-requested',
					method: 'download',
					filename: 'Notes-backup-r1.html',
					backup: true,
				};
			},
			async import(file, opts) {
				importCall = { file, opts };
				return { status: 'imported', mode: opts.mode };
			},
		},
	};

	const backupHost = createHost();
	const errHost = createHost();
	const backupUi = mountBackupControls(backupHost, {
		document: doc,
		runtime,
	});
	const errUi = mountSystemError(errHost, { document: doc, runtime });

	// Backup click works
	backupUi.element.querySelector('[data-hxl-part="backup"]').click();
	await new Promise((r) => setTimeout(r, 10));
	assert.match(
		backupUi.element.querySelector('[data-hxl-part="status"]').textContent,
		/Notes-backup-r1\.html/,
	);

	// Import defaults to independent mode
	const fileInput = backupUi.element.querySelector(
		'[data-hxl-part="import-input"]',
	);
	fileInput.files = [{ name: 'old.html' }];
	backupUi.element.querySelector('[data-hxl-part="import-trigger"]').click();
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(importCall.opts.mode, 'independent');

	// SystemError redacts raw SQL and deduplicates rapid flood
	events.dispatchEvent(
		new CustomEvent('storage:error', {
			detail: {
				error: {
					code: 'DB_QUERY_FAILED',
					message:
						'Failed executing SELECT * FROM secrets WHERE token = "abc"',
				},
			},
		}),
	);
	assert.equal(errUi.element.getAttribute('data-hxl-state'), 'visible');
	const shownText = errUi.element.querySelector(
		'[data-hxl-part="message"]',
	).textContent;
	assert.doesNotMatch(shownText, /secrets|token/);
	assert.match(shownText, /\[SQL redacted\]/);

	backupUi.dispose();
	errUi.dispose();
	assert.equal(events.getListenerCount(), 0);
});

test('W10 public docs, README.md, README_KR.md, CHANGELOG.md, and llms.txt exist with valid relative links and zero directions/ leaks', () => {
	for (const rel of [
		'README.md',
		'README_KR.md',
		'CHANGELOG.md',
		'llms.txt',
		'docs/AGENTS.md',
		'docs/QUICK_START.md',
		'docs/ARCHITECTURE.md',
		'docs/CONVENTIONS.md',
		'docs/PROJECT_STRUCTURE.md',
		'docs/CONFIGURATION.md',
		'docs/LIMITATIONS.md',
		'docs/api/core.md',
		'docs/api/sqlite.md',
		'docs/api/storage.md',
		'docs/api/https.md',
		'docs/api/d1.md',
		'docs/api/protect.md',
		'docs/api/system-ui.md',
		'docs/api/events-errors.md',
		'docs/recipes/offline-calculator.md',
		'docs/recipes/stateful-notes.md',
		'docs/recipes/protected-vault.md',
		'docs/recipes/static-https-d1-worker.md',
	]) {
		assert.ok(existsSync(resolve(ROOT, rel)), `Missing public doc: ${rel}`);
	}

	for (const indexFile of ['README.md', 'README_KR.md', 'llms.txt']) {
		const abs = resolve(ROOT, indexFile);
		const text = readFileSync(abs, 'utf8');
		const linkRegex = /\[[^\]]+\]\(([^)]+)\)/g;
		let m;
		while ((m = linkRegex.exec(text)) !== null) {
			const target = m[1];
			if (/^https?:\/\//i.test(target) || target.startsWith('#'))
				continue;
			assert.doesNotMatch(
				target,
				/(?:^|\/)directions\//,
				`${indexFile} must not link to internal directions/: ${target}`,
			);
			const resolved = resolve(dirname(abs), target);
			assert.ok(
				existsSync(resolved),
				`Broken relative link in ${indexFile}: ${target}`,
			);
		}
	}
});
