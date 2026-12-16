import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import { isValidWorkerResponse, WORKER_MSG_TYPES } from './protocol.js';

export function createSqliteWorkerClient({
	createWorker,
	requestTimeoutMs = 30_000,
	onWorkerTerminated = null,
} = {}) {
	if (typeof createWorker !== 'function') {
		throw new HtmlXLError(
			ERROR_CODES.DB_INIT_FAILED,
			'SQLite client requires a Dedicated Worker factory (no main-thread fallback).',
			{ module: 'sqlite' },
		);
	}

	let worker = null;
	let nextId = 1;
	let terminated = false;
	const pending = new Map();

	function rejectAllPending(error) {
		for (const [id, entry] of pending.entries()) {
			clearTimeout(entry.timer);
			pending.delete(id);
			entry.reject(error);
		}
	}

	function handleFatalWorkerError(reason, cause) {
		if (terminated) return;
		terminated = true;
		const error = new HtmlXLError(ERROR_CODES.WORKER_TERMINATED, reason, {
			module: 'sqlite',
			cause,
		});
		rejectAllPending(error);
		if (worker) {
			try {
				worker.terminate();
			} catch {
				// ignore
			}
			worker = null;
		}
		if (typeof onWorkerTerminated === 'function') {
			onWorkerTerminated(error);
		}
	}

	function startWorker() {
		terminated = false;
		worker = createWorker();
		worker.addEventListener('message', (event) => {
			const msg = event.data;
			if (!isValidWorkerResponse(msg)) {
				handleFatalWorkerError(
					'SQLite Worker returned a malformed protocol response.',
				);
				return;
			}
			const entry = pending.get(msg.id);
			if (!entry) return;
			clearTimeout(entry.timer);
			pending.delete(msg.id);
			if (msg.ok) {
				entry.resolve(msg.result);
			} else {
				const errInfo = msg.error || {};
				entry.reject(
					new HtmlXLError(
						errInfo.code || ERROR_CODES.DB_QUERY_FAILED,
						errInfo.message || 'SQLite Worker operation failed.',
						{ module: errInfo.module || 'sqlite' },
					),
				);
			}
		});
		worker.addEventListener('error', (event) => {
			if (typeof event?.preventDefault === 'function') {
				event.preventDefault();
			}
			handleFatalWorkerError(
				`SQLite Dedicated Worker crashed: ${event?.message || 'unknown error'}`,
				event?.error,
			);
		});
		worker.addEventListener('messageerror', (event) => {
			handleFatalWorkerError(
				'SQLite Dedicated Worker message deserialization failed.',
				event,
			);
		});
	}

	function send(type, payload = {}, transfer = []) {
		if (!worker || terminated) {
			return Promise.reject(
				new HtmlXLError(
					ERROR_CODES.WORKER_TERMINATED,
					'SQLite Dedicated Worker is not running.',
					{ module: 'sqlite' },
				),
			);
		}

		return new Promise((resolve, reject) => {
			const id = nextId++;
			const timer = setTimeout(() => {
				if (!pending.has(id)) return;
				// Terminate hung Worker immediately to prevent runaway CPU/DoS queries (e.g. recursive CTE)
				// while still reporting uncertain execution outcome for any in-flight write (DB07/RC06).
				handleFatalWorkerError(
					`SQLite Worker request "${type}" timed out after ${requestTimeoutMs}ms (worker terminated; execution outcome uncertain).`,
				);
			}, requestTimeoutMs);

			pending.set(id, { resolve, reject, timer, type });
			try {
				worker.postMessage({ id, type, payload }, transfer);
			} catch (err) {
				clearTimeout(timer);
				pending.delete(id);
				reject(
					new HtmlXLError(
						ERROR_CODES.DB_QUERY_FAILED,
						`Failed to post message to SQLite Worker: ${err.message}`,
						{ module: 'sqlite', cause: err },
					),
				);
			}
		});
	}

	startWorker();

	return {
		isAlive() {
			return Boolean(worker) && !terminated;
		},

		restart() {
			if (worker) {
				try {
					worker.terminate();
				} catch {
					// ignore
				}
				worker = null;
			}
			rejectAllPending(
				new HtmlXLError(
					ERROR_CODES.WORKER_TERMINATED,
					'SQLite Worker restarted.',
					{ module: 'sqlite' },
				),
			);
			startWorker();
		},

		async init(initOptions = {}) {
			const payload = { ...initOptions };
			const transfer = [];
			if (initOptions.bytes instanceof Uint8Array) {
				const copy = new Uint8Array(initOptions.bytes.byteLength);
				copy.set(initOptions.bytes);
				payload.buffer = copy.buffer;
				delete payload.bytes;
				transfer.push(copy.buffer);
			}
			return send(WORKER_MSG_TYPES.INIT, payload, transfer);
		},

		all(sql, params) {
			return send(WORKER_MSG_TYPES.ALL, { sql, params });
		},

		get(sql, params) {
			return send(WORKER_MSG_TYPES.GET, { sql, params });
		},

		scalar(sql, params) {
			return send(WORKER_MSG_TYPES.SCALAR, { sql, params });
		},

		run(sql, params, metaUpdates = null) {
			return send(WORKER_MSG_TYPES.RUN, { sql, params, metaUpdates });
		},

		transaction(operations, metaUpdates = null) {
			return send(WORKER_MSG_TYPES.TRANSACTION, {
				operations,
				metaUpdates,
			});
		},

		async exportBytes() {
			const res = await send(WORKER_MSG_TYPES.EXPORT, {});
			return new Uint8Array(res.buffer);
		},

		validate(options = {}) {
			return send(WORKER_MSG_TYPES.VALIDATE, options);
		},

		readMeta() {
			return send(WORKER_MSG_TYPES.META_READ, {});
		},

		writeMeta(entries) {
			return send(WORKER_MSG_TYPES.META_WRITE, { entries });
		},

		getUserVersion() {
			return send(WORKER_MSG_TYPES.USER_VERSION_GET, {});
		},

		applyMigration(migration) {
			return send(WORKER_MSG_TYPES.MIGRATE, migration);
		},

		async duplicateWithNewMeta(metaOverrides) {
			const res = await send(WORKER_MSG_TYPES.DUPLICATE_SNAPSHOT, {
				metaOverrides,
			});
			return new Uint8Array(res.buffer);
		},

		async dispose() {
			if (!worker || terminated) {
				terminated = true;
				return;
			}
			try {
				await send(WORKER_MSG_TYPES.DISPOSE, {});
			} catch {
				// Best-effort graceful close before terminate
			} finally {
				terminated = true;
				rejectAllPending(
					new HtmlXLError(
						ERROR_CODES.WORKER_TERMINATED,
						'SQLite Worker disposed.',
						{ module: 'sqlite' },
					),
				);
				if (worker) {
					try {
						worker.terminate();
					} catch {
						// ignore
					}
					worker = null;
				}
			}
		},
	};
}
