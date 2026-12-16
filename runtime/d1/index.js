import { ERROR_CODES, HtmlXLError } from '../core/errors.js';

const d1GuardSetters = new WeakMap();

export function setD1Guard(d1Api, fn) {
	const setter =
		d1Api && typeof d1Api === 'object' ? d1GuardSetters.get(d1Api) : null;
	if (!setter) {
		throw new HtmlXLError(
			ERROR_CODES.MODULE_NOT_FOUND,
			'Internal D1 guard bridge is unavailable.',
			{ module: 'd1' },
		);
	}
	setter(fn);
}

const ACTION_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const STANDALONE_SQL_CONTROL_REGEX =
	/^(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|PRAGMA|ATTACH|DETACH|BEGIN|COMMIT|ROLLBACK|VACUUM|WITH)$/i;

function assertValidActionName(action) {
	if (typeof action !== 'string' || action.trim().length === 0) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'D1 action name must be a non-empty string (e.g. "notes.list").',
			{ module: 'd1' },
		);
	}
	const trimmed = action.trim();
	if (
		STANDALONE_SQL_CONTROL_REGEX.test(trimmed) ||
		trimmed.includes(';') ||
		/\s/.test(trimmed) ||
		!ACTION_NAME_REGEX.test(trimmed)
	) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Invalid D1 action "${trimmed}". Pass a named domain action (e.g. "notes.list"), never raw SQL (DB11/D102).`,
			{ module: 'd1' },
		);
	}
	return trimmed;
}

function assertValidMode(mode, defaultMode) {
	const resolved = mode ?? defaultMode;
	if (resolved !== 'read' && resolved !== 'write') {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Invalid D1 operation mode "${String(resolved)}". Expected "read" or "write".`,
			{ module: 'd1' },
		);
	}
	return resolved;
}

function assertValidTimeout(timeoutMs) {
	if (!Number.isInteger(timeoutMs) || timeoutMs < 1000) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'D1 timeoutMs must be an integer >= 1000.',
			{ module: 'd1' },
		);
	}
	return timeoutMs;
}

function assertNetworkAllowed(networkConfig) {
	if (!networkConfig?.enabled) {
		throw new HtmlXLError(
			ERROR_CODES.D1_NETWORK_DISABLED,
			'D1 requires explicit network.enabled = true in htmlxl.config.js (D103).',
			{ module: 'd1' },
		);
	}
	const origins = Array.isArray(networkConfig.allowedOrigins)
		? networkConfig.allowedOrigins
		: [];
	if (
		origins.length === 0 ||
		origins.some(
			(o) => typeof o !== 'string' || !o.toLowerCase().startsWith('https://'),
		)
	) {
		throw new HtmlXLError(
			ERROR_CODES.D1_INSECURE_ORIGIN,
			'D1 requires at least one explicit https:// origin in network.allowedOrigins (D103).',
			{ module: 'd1' },
		);
	}
}

export function createD1Module(options = {}) {
	return {
		id: 'd1',
		requires: [],
		requiresAny: [],
		conflicts: [],
		apiKey: 'd1',
		init(context) {
			const networkConfig = context.config.network;
			let transport =
				typeof options.transport === 'function'
					? options.transport
					: null;
			let defaultTimeoutMs =
				context.config.d1?.timeoutMs ?? options.timeoutMs ?? 15000;
			let pendingCount = 0;
			let lastError = null;
			let guardFn = null;

			function emitEvent(type, detail) {
				const EventCtor = globalThis.CustomEvent;
				if (context.events && typeof EventCtor === 'function') {
					context.events.dispatchEvent(new EventCtor(type, { detail }));
				}
			}

			function recordError(err) {
				lastError = Object.freeze({
					code: err.code,
					message: err.message,
				});
				emitEvent('d1:error', {
					error: err,
					code: err.code,
					message: err.message,
				});
				return err;
			}

			function configure(cfg = {}) {
				if (!cfg || typeof cfg !== 'object') {
					throw new HtmlXLError(
						ERROR_CODES.CONFIG_INVALID,
						'HtmlXL.d1.configure(options) requires an options object.',
						{ module: 'd1' },
					);
				}
				if (typeof cfg.transport !== 'function') {
					throw new HtmlXLError(
						ERROR_CODES.CONFIG_INVALID,
						'HtmlXL.d1.configure({ transport }) requires a transport function.',
						{ module: 'd1' },
					);
				}
				if (cfg.timeoutMs !== undefined) {
					defaultTimeoutMs = assertValidTimeout(cfg.timeoutMs);
				}
				transport = cfg.transport;
				lastError = null;
				emitEvent('d1:ready', {
					configured: true,
					networkEnabled: Boolean(networkConfig?.enabled),
					timeoutMs: defaultTimeoutMs,
				});
			}

			async function executeRequest(request, opts = {}) {
				const mode = request.mode;
				const timeoutMs =
					opts.timeoutMs !== undefined
						? assertValidTimeout(opts.timeoutMs)
						: defaultTimeoutMs;

				try {
					assertNetworkAllowed(networkConfig);
					if (typeof transport !== 'function') {
						throw new HtmlXLError(
							ERROR_CODES.D1_TRANSPORT_MISSING,
							'No D1 transport configured. Call HtmlXL.d1.configure({ transport }) first.',
							{ module: 'd1' },
						);
					}
					if (typeof guardFn === 'function') {
						guardFn({ request, options: opts });
					}
				} catch (preErr) {
					const wrapped =
						preErr instanceof HtmlXLError
							? preErr
							: new HtmlXLError(
									ERROR_CODES.D1_REMOTE_ERROR,
									String(preErr?.message || preErr),
									{ module: 'd1', cause: preErr },
								);
					throw recordError(wrapped);
				}

				const controller =
					typeof AbortController === 'function'
						? new AbortController()
						: null;
				let timedOut = false;
				let timerId = null;
				pendingCount += 1;

				try {
					const timeoutPromise = new Promise((_resolve, reject) => {
						timerId = setTimeout(() => {
							timedOut = true;
							try {
								controller?.abort();
							} catch {
								// ignore abort errors
							}
							if (mode === 'write') {
								reject(
									new HtmlXLError(
										ERROR_CODES.D1_UNCERTAIN_WRITE,
										`D1 write request "${request.kind === 'batch' ? 'batch' : request.action}" timed out after ${timeoutMs}ms. Remote commit state is uncertain; automatic retry is disabled (D104).`,
										{ module: 'd1' },
									),
								);
							} else {
								reject(
									new HtmlXLError(
										ERROR_CODES.D1_TIMEOUT,
										`D1 read request "${request.action}" timed out after ${timeoutMs}ms.`,
										{ module: 'd1' },
									),
								);
							}
						}, timeoutMs);
					});

					const result = await Promise.race([
						Promise.resolve().then(() =>
							transport({
								...request,
								signal: controller?.signal ?? null,
							}),
						),
						timeoutPromise,
					]);
					lastError = null;
					return result;
				} catch (err) {
					let mapped;
					if (err instanceof HtmlXLError) {
						mapped = err;
					} else if (timedOut) {
						mapped = new HtmlXLError(
							mode === 'write'
								? ERROR_CODES.D1_UNCERTAIN_WRITE
								: ERROR_CODES.D1_TIMEOUT,
							err?.message || 'D1 request timed out.',
							{ module: 'd1', cause: err },
						);
					} else if (
						err?.status === 401 ||
						err?.status === 403 ||
						err?.code === 'AUTH_REQUIRED' ||
						err?.code === ERROR_CODES.D1_AUTH_REQUIRED
					) {
						mapped = new HtmlXLError(
							ERROR_CODES.D1_AUTH_REQUIRED,
							err?.message ||
								'D1 Worker endpoint rejected request due to authentication/authorization failure.',
							{ module: 'd1', cause: err },
						);
					} else if (
						mode === 'write' &&
						(err?.uncertain === true ||
							err?.name === 'AbortError' ||
							err?.name === 'TypeError')
					) {
						mapped = new HtmlXLError(
							ERROR_CODES.D1_UNCERTAIN_WRITE,
							`D1 write failed with uncertain remote state (${err?.message || err?.name}); automatic retry is disabled (D104).`,
							{ module: 'd1', cause: err },
						);
					} else {
						mapped = new HtmlXLError(
							ERROR_CODES.D1_REMOTE_ERROR,
							err?.message || 'D1 remote operation failed.',
							{ module: 'd1', cause: err },
						);
					}
					throw recordError(mapped);
				} finally {
					if (timerId !== null) {
						clearTimeout(timerId);
					}
					pendingCount = Math.max(0, pendingCount - 1);
				}
			}

			async function invoke(action, payload = undefined, opts = {}) {
				const cleanAction = assertValidActionName(action);
				const mode = assertValidMode(opts?.mode, 'read');
				return executeRequest(
					{
						kind: 'invoke',
						action: cleanAction,
						payload,
						mode,
					},
					opts,
				);
			}

			async function batch(operations, opts = {}) {
				if (!Array.isArray(operations) || operations.length === 0) {
					throw new HtmlXLError(
						ERROR_CODES.CONFIG_INVALID,
						'HtmlXL.d1.batch(operations) requires a non-empty array of { action, payload? } items.',
						{ module: 'd1' },
					);
				}
				const cleanOps = operations.map((op, index) => {
					if (!op || typeof op !== 'object') {
						throw new HtmlXLError(
							ERROR_CODES.CONFIG_INVALID,
							`D1 batch operation at index ${index} must be an object with an "action" field.`,
							{ module: 'd1' },
						);
					}
					return {
						action: assertValidActionName(op.action),
						payload: op.payload,
					};
				});
				const mode = assertValidMode(opts?.mode, 'write');
				return executeRequest(
					{
						kind: 'batch',
						operations: cleanOps,
						mode,
					},
					opts,
				);
			}

			function getStatus() {
				return Object.freeze({
					configured: typeof transport === 'function',
					networkEnabled: Boolean(networkConfig?.enabled),
					allowedOrigins: Object.freeze([
						...(networkConfig?.allowedOrigins ?? []),
					]),
					busy: pendingCount > 0,
					pendingCount,
					timeoutMs: defaultTimeoutMs,
					lastError,
				});
			}

			const api = Object.freeze({
				configure,
				invoke,
				batch,
				getStatus,
			});
			d1GuardSetters.set(api, (fn) => {
				guardFn = typeof fn === 'function' ? fn : null;
			});

			return {
				api,
				dispose() {
					d1GuardSetters.delete(api);
					transport = null;
					guardFn = null;
					pendingCount = 0;
				},
			};
		},
	};
}
