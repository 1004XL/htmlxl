import initSqlJs from 'sql.js/dist/sql-wasm-inline.js';
import { createSqliteEngine } from './engine.js';
import { serializeWorkerError, WORKER_MSG_TYPES } from './protocol.js';

let sqlPromise = null;
let engine = null;
let queue = Promise.resolve();

async function getEngine() {
	if (!sqlPromise) {
		sqlPromise = initSqlJs();
	}
	if (!engine) {
		const SQL = await sqlPromise;
		engine = createSqliteEngine(SQL);
	}
	return engine;
}

async function handleRequest(type, payload = {}) {
	if (type === WORKER_MSG_TYPES.DISPOSE) {
		if (engine) {
			engine.dispose();
			engine = null;
		}
		return { result: { disposed: true }, transfer: [] };
	}

	const eng = await getEngine();

	switch (type) {
		case WORKER_MSG_TYPES.INIT: {
			const bytes = payload.buffer
				? new Uint8Array(payload.buffer)
				: null;
			const result = eng.init({
				mode: payload.mode,
				bytes,
				schemaSql: payload.schemaSql,
				schemaVersion: payload.schemaVersion,
				appId: payload.appId,
				initialMeta: payload.initialMeta,
				verifyImportSafety: Boolean(payload.verifyImportSafety),
				trustedSchemaSql: payload.trustedSchemaSql,
				trustedMigrationSqls: payload.trustedMigrationSqls,
			});
			return { result, transfer: [] };
		}
		case WORKER_MSG_TYPES.ALL:
			return {
				result: eng.all(payload.sql, payload.params),
				transfer: [],
			};
		case WORKER_MSG_TYPES.GET:
			return {
				result: eng.get(payload.sql, payload.params),
				transfer: [],
			};
		case WORKER_MSG_TYPES.SCALAR:
			return {
				result: eng.scalar(payload.sql, payload.params),
				transfer: [],
			};
		case WORKER_MSG_TYPES.RUN:
			return {
				result: eng.run(
					payload.sql,
					payload.params,
					payload.metaUpdates || null,
				),
				transfer: [],
			};
		case WORKER_MSG_TYPES.TRANSACTION:
			return {
				result: eng.transaction(
					payload.operations,
					payload.metaUpdates || null,
				),
				transfer: [],
			};
		case WORKER_MSG_TYPES.EXPORT: {
			const bytes = eng.exportBytes();
			const buffer = bytes.buffer;
			return { result: { buffer }, transfer: [buffer] };
		}
		case WORKER_MSG_TYPES.VALIDATE:
			return {
				result: eng.validate({ full: Boolean(payload.full) }),
				transfer: [],
			};
		case WORKER_MSG_TYPES.META_READ:
			return { result: eng.readMeta(), transfer: [] };
		case WORKER_MSG_TYPES.META_WRITE:
			return { result: eng.writeMeta(payload.entries), transfer: [] };
		case WORKER_MSG_TYPES.USER_VERSION_GET:
			return { result: eng.getUserVersion(), transfer: [] };
		case WORKER_MSG_TYPES.MIGRATE:
			return { result: eng.applyMigration(payload), transfer: [] };
		case WORKER_MSG_TYPES.DUPLICATE_SNAPSHOT: {
			const bytes = eng.duplicateWithNewMeta(payload.metaOverrides || {});
			const buffer = bytes.buffer;
			return { result: { buffer }, transfer: [buffer] };
		}
		default:
			throw {
				code: 'DB_QUERY_FAILED',
				message: `Unknown SQLite Worker message type "${String(type)}".`,
				module: 'sqlite',
			};
	}
}

self.addEventListener('message', (event) => {
	const msg = event.data;
	if (!msg || typeof msg.id !== 'number' || typeof msg.type !== 'string') {
		return;
	}
	const { id, type, payload } = msg;

	// Strict FIFO sequential execution inside the Dedicated Worker (DB01/DB07)
	queue = queue
		.then(async () => {
			const { result, transfer } = await handleRequest(type, payload);
			self.postMessage({ id, ok: true, result }, transfer);
		})
		.catch((err) => {
			self.postMessage({
				id,
				ok: false,
				error: serializeWorkerError(err),
			});
		});
});
