export const WORKER_MSG_TYPES = Object.freeze({
	INIT: 'init',
	ALL: 'all',
	GET: 'get',
	SCALAR: 'scalar',
	RUN: 'run',
	TRANSACTION: 'transaction',
	APPLY_OPS: 'apply-ops',
	EXPORT: 'export',
	VALIDATE: 'validate',
	META_READ: 'meta-read',
	META_WRITE: 'meta-write',
	USER_VERSION_GET: 'user-version-get',
	MIGRATE: 'migrate',
	DUPLICATE_SNAPSHOT: 'duplicate-snapshot',
	DISPOSE: 'dispose',
});

export function serializeWorkerError(err, fallbackCode = 'DB_QUERY_FAILED') {
	return {
		code: err?.code || fallbackCode,
		message: err?.message || String(err),
		module: err?.module || 'sqlite',
	};
}

export function isValidWorkerResponse(msg) {
	return (
		typeof msg === 'object' &&
		msg !== null &&
		typeof msg.id === 'number' &&
		typeof msg.ok === 'boolean'
	);
}
