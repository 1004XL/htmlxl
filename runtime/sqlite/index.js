import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import { createSqliteWorkerClient } from './client.js';
import { assertSqliteHeader, base64ToBytes, bytesToBase64 } from './codec.js';

export const SQLITE_INTERNAL_SYMBOL = Symbol.for('htmlxl.sqlite.internal');

export function createSqliteModule({
	createWorker,
	schemaSql = '',
	schemaVersion = 1,
	initialMode = 'new',
	initialBytes = null,
	initialMeta = {},
	requestTimeoutMs = 30_000,
	autoInit = true,
} = {}) {
	return {
		id: 'sqlite',
		requires: [],
		apiKey: 'db',

		async init(context) {
			let writeInterceptor = null;
			let accessGuard = null;
			let terminatedListeners = [];

			const client = createSqliteWorkerClient({
				createWorker,
				requestTimeoutMs,
				onWorkerTerminated(error) {
					for (const fn of terminatedListeners) {
						try {
							fn(error);
						} catch {
							// ignore listener errors
						}
					}
					context.events.dispatchEvent(
						new CustomEvent('app:error', {
							detail: {
								error,
								code: error.code,
								module: 'sqlite',
							},
						}),
					);
				},
			});

			let initResult = null;
			if (autoInit) {
				try {
					initResult = await client.init({
						mode: initialMode,
						bytes: initialBytes,
						schemaSql,
						schemaVersion,
						appId: context.info.appId,
						initialMeta,
					});
				} catch (err) {
					await client.dispose();
					throw err;
				}
			}

			function checkAccess(operation) {
				if (typeof accessGuard === 'function') {
					accessGuard(operation);
				}
			}

			// Public HtmlXL.db surface (DB04): strictly async all/get/scalar/run/transaction.
			// Raw worker, raw sql.js Database, and Statement handles are NEVER exposed.
			const publicApi = {
				all(sql, params) {
					try {
						checkAccess('read');
					} catch (err) {
						return Promise.reject(err);
					}
					return client.all(sql, params);
				},
				get(sql, params) {
					try {
						checkAccess('read');
					} catch (err) {
						return Promise.reject(err);
					}
					return client.get(sql, params);
				},
				scalar(sql, params) {
					try {
						checkAccess('read');
					} catch (err) {
						return Promise.reject(err);
					}
					return client.scalar(sql, params);
				},
				run(sql, params) {
					try {
						checkAccess('write');
					} catch (err) {
						return Promise.reject(err);
					}
					if (writeInterceptor) {
						return writeInterceptor.run(sql, params);
					}
					return client.run(sql, params);
				},
				transaction(operations) {
					try {
						checkAccess('write');
					} catch (err) {
						return Promise.reject(err);
					}
					if (writeInterceptor) {
						return writeInterceptor.transaction(operations);
					}
					return client.transaction(operations);
				},
			};

			// Internal non-enumerable bridge for official persistence/recovery modules only
			Object.defineProperty(publicApi, SQLITE_INTERNAL_SYMBOL, {
				value: Object.freeze({
					client,
					getInitResult: () => initResult,
					setInitResult: (next) => {
						initResult = next;
					},
					setWriteInterceptor(interceptor) {
						writeInterceptor = interceptor;
					},
					setAccessGuard(fn) {
						accessGuard = typeof fn === 'function' ? fn : null;
					},
					onWorkerTerminated(fn) {
						terminatedListeners.push(fn);
						return () => {
							terminatedListeners = terminatedListeners.filter(
								(item) => item !== fn,
							);
						};
					},
					schemaSql,
					schemaVersion,
				}),
				writable: false,
				enumerable: false,
				configurable: false,
			});

			Object.freeze(publicApi);

			return {
				api: publicApi,
				async dispose() {
					writeInterceptor = null;
					accessGuard = null;
					terminatedListeners = [];
					await client.dispose();
				},
			};
		},
	};
}

export function getSqliteInternal(dbApi) {
	const internal = dbApi?.[SQLITE_INTERNAL_SYMBOL];
	if (!internal) {
		throw new HtmlXLError(
			ERROR_CODES.MODULE_NOT_FOUND,
			'Internal SQLite bridge is unavailable.',
			{ module: 'sqlite' },
		);
	}
	return internal;
}

export { assertSqliteHeader, base64ToBytes, bytesToBase64 };
export { createSqliteWorkerClient } from './client.js';
export { createSqliteEngine } from './engine.js';
export { WORKER_MSG_TYPES } from './protocol.js';
