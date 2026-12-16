import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import {
	assertSqliteHeader,
	normalizeSqlRow,
	normalizeSqlValue,
	validateSqlParams,
} from './codec.js';

const READ_VERBS = new Set(['SELECT', 'VALUES', 'WITH']);
const WRITE_VERBS = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'WITH']);
const RESERVED_PREFIX = '__htmlxl_';

function leadingVerb(normalizedSql) {
	const match = /^[A-Z]+/.exec(normalizedSql);
	return match ? match[0] : '';
}

function hasWriteClauseAfterWith(normalizedSql) {
	return (
		/\)(?:INSERT|UPDATE|DELETE|REPLACE)(?![A-Z0-9_])/.test(normalizedSql) ||
		/\b(?:INSERT|UPDATE|DELETE|REPLACE)(?![A-Z0-9_])/.test(normalizedSql)
	);
}

function inspectSingleStatement(db, sql) {
	if (typeof sql !== 'string' || sql.trim().length === 0) {
		throw new HtmlXLError(
			ERROR_CODES.DB_QUERY_FAILED,
			'SQL statement must be a non-empty string.',
			{ module: 'sqlite' },
		);
	}
	let count = 0;
	let normalized = '';
	let it;
	try {
		it = db.iterateStatements(sql);
	} catch (err) {
		throw new HtmlXLError(
			ERROR_CODES.DB_QUERY_FAILED,
			`Failed to parse SQL statement: ${err.message}`,
			{ module: 'sqlite', cause: err },
		);
	}
	try {
		for (const stmt of it) {
			count += 1;
			if (count === 1) {
				normalized = stmt.getNormalizedSQL();
			} else {
				it.return?.();
				throw new HtmlXLError(
					ERROR_CODES.DB_QUERY_FAILED,
					'Multiple SQL statements are not allowed in a single call. Use HtmlXL.db.transaction([...]) for multi-statement writes.',
					{ module: 'sqlite' },
				);
			}
		}
	} catch (err) {
		if (err instanceof HtmlXLError) throw err;
		throw new HtmlXLError(
			ERROR_CODES.DB_QUERY_FAILED,
			`Invalid SQL statement: ${err.message}`,
			{ module: 'sqlite', cause: err },
		);
	}

	if (count === 0) {
		throw new HtmlXLError(
			ERROR_CODES.DB_QUERY_FAILED,
			'SQL input contains no executable statement.',
			{ module: 'sqlite' },
		);
	}
	return normalized;
}

export function createSqliteEngine(SQL) {
	let db = null;
	let allowInternalMetaWrite = false;
	let closed = false;

	function requireOpenDb() {
		if (closed || !db) {
			throw new HtmlXLError(
				ERROR_CODES.DB_INIT_FAILED,
				'SQLite database engine is not initialized or has been disposed.',
				{ module: 'sqlite' },
			);
		}
		return db;
	}

	function installMetaGuards(targetDb) {
		targetDb.create_function('__htmlxl_meta_unlocked', () =>
			allowInternalMetaWrite ? 1 : 0,
		);
		targetDb.run(`
			CREATE TEMP TRIGGER IF NOT EXISTS __htmlxl_guard_meta_ins
			BEFORE INSERT ON main.__htmlxl_meta
			WHEN __htmlxl_meta_unlocked() = 0
			BEGIN SELECT RAISE(ABORT, 'HTMLXL_META_PROTECTED'); END;
		`);
		targetDb.run(`
			CREATE TEMP TRIGGER IF NOT EXISTS __htmlxl_guard_meta_upd
			BEFORE UPDATE ON main.__htmlxl_meta
			WHEN __htmlxl_meta_unlocked() = 0
			BEGIN SELECT RAISE(ABORT, 'HTMLXL_META_PROTECTED'); END;
		`);
		targetDb.run(`
			CREATE TEMP TRIGGER IF NOT EXISTS __htmlxl_guard_meta_del
			BEFORE DELETE ON main.__htmlxl_meta
			WHEN __htmlxl_meta_unlocked() = 0
			BEGIN SELECT RAISE(ABORT, 'HTMLXL_META_PROTECTED'); END;
		`);
	}

	function withInternalMetaWrite(fn) {
		allowInternalMetaWrite = true;
		try {
			return fn();
		} finally {
			allowInternalMetaWrite = false;
		}
	}

	function execValidatedTrustedDdl(targetDb, sql, label) {
		if (typeof sql !== 'string' || sql.trim().length === 0) {
			return;
		}
		const it = targetDb.iterateStatements(sql);
		for (const stmt of it) {
			const norm = stmt.getNormalizedSQL();
			if (norm.toLowerCase().includes(RESERVED_PREFIX)) {
				it.return?.();
				throw new HtmlXLError(
					ERROR_CODES.DB_INIT_FAILED,
					`${label} must not reference reserved "${RESERVED_PREFIX}*" tables or objects.`,
					{ module: 'sqlite' },
				);
			}
			if (/^PRAGMA(?![A-Z0-9_])/.test(norm)) {
				it.return?.();
				throw new HtmlXLError(
					ERROR_CODES.DB_INIT_FAILED,
					`${label} must not execute PRAGMA statements directly.`,
					{ module: 'sqlite' },
				);
			}
			if (
				/^(?:BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM)(?![A-Z0-9_])/.test(
					norm,
				)
			) {
				it.return?.();
				throw new HtmlXLError(
					ERROR_CODES.DB_INIT_FAILED,
					`${label} must not contain transaction control, ATTACH, or VACUUM statements.`,
					{ module: 'sqlite' },
				);
			}
			while (stmt.step()) {
				// consume rows if any
			}
		}
	}

	function writeMetaEntriesInternal(targetDb, entries) {
		if (!entries || Object.keys(entries).length === 0) return;
		withInternalMetaWrite(() => {
			const stmt = targetDb.prepare(
				'INSERT OR REPLACE INTO __htmlxl_meta(key, value) VALUES (?, ?)',
			);
			try {
				for (const [key, value] of Object.entries(entries)) {
					stmt.run([String(key), String(value)]);
				}
			} finally {
				stmt.free();
			}
		});
	}

	function readMetaInternal(targetDb) {
		const meta = {};
		const stmt = targetDb.prepare('SELECT key, value FROM __htmlxl_meta');
		try {
			while (stmt.step()) {
				const row = stmt.getAsObject();
				meta[row.key] = row.value;
			}
		} finally {
			stmt.free();
		}
		return meta;
	}

	function runIntegrityChecks(targetDb, { full = false } = {}) {
		const checkPragma = full
			? 'PRAGMA integrity_check'
			: 'PRAGMA quick_check';
		const checkRows = targetDb.exec(checkPragma);
		const checkValues = checkRows[0]?.values?.map((r) => r[0]) ?? [];
		const integrityOk = checkValues.length === 1 && checkValues[0] === 'ok';

		const fkRows = targetDb.exec('PRAGMA foreign_key_check');
		const fkViolations = fkRows[0]?.values ?? [];
		const fkOk = fkViolations.length === 0;

		return {
			ok: integrityOk && fkOk,
			integrityOk,
			integrityMessages: checkValues,
			fkOk,
			fkViolationCount: fkViolations.length,
		};
	}

	function canonicalizeSqliteDdl(sql) {
		const input = String(sql || '');
		let out = '';
		let i = 0;
		while (i < input.length) {
			const ch = input[i];
			const next = input[i + 1];
			// Preserve single-quoted string literals verbatim
			if (ch === "'") {
				out += ch;
				i += 1;
				while (i < input.length) {
					out += input[i];
					if (input[i] === "'" && input[i + 1] === "'") {
						out += input[i + 1];
						i += 2;
						continue;
					}
					if (input[i] === "'") {
						i += 1;
						break;
					}
					i += 1;
				}
				continue;
			}
			// Preserve double-quoted identifiers verbatim
			if (ch === '"') {
				out += ch;
				i += 1;
				while (i < input.length) {
					out += input[i];
					if (input[i] === '"' && input[i + 1] === '"') {
						out += input[i + 1];
						i += 2;
						continue;
					}
					if (input[i] === '"') {
						i += 1;
						break;
					}
					i += 1;
				}
				continue;
			}
			// Strip -- line comments
			if (ch === '-' && next === '-') {
				i += 2;
				while (i < input.length && input[i] !== '\n') i += 1;
				out += ' ';
				continue;
			}
			// Strip /* block comments */
			if (ch === '/' && next === '*') {
				i += 2;
				while (
					i < input.length &&
					!(input[i] === '*' && input[i + 1] === '/')
				) {
					i += 1;
				}
				i += 2;
				out += ' ';
				continue;
			}
			out += ch.toUpperCase();
			i += 1;
		}
		return out
			.replace(/\s+/g, ' ')
			.replace(/\s*;\s*$/, '')
			.trim();
	}

	function extractTrustedTriggersAndViews(
		trustedSchemaSql = '',
		trustedMigrationSqls = [],
	) {
		const allowed = new Map();
		const sources = [trustedSchemaSql, ...trustedMigrationSqls].filter(
			(s) => typeof s === 'string' && s.trim().length > 0,
		);
		if (sources.length === 0) {
			return allowed;
		}
		const refDb = new SQL.Database();
		try {
			for (const src of sources) {
				try {
					execValidatedTrustedDdl(refDb, src, 'trusted schema');
				} catch {
					// If schema.sql is already at latest version and older migrations alter existing columns,
					// collect any triggers/views already created in refDb cleanly.
				}
			}
			const rows = refDb.exec(
				"SELECT type, name, sql FROM sqlite_master WHERE type IN ('trigger', 'view')",
			);
			for (const [rawType, rawName, rawSql] of rows[0]?.values ?? []) {
				const type = String(rawType || '').toLowerCase();
				const name = String(rawName || '').toLowerCase();
				const canonical = canonicalizeSqliteDdl(rawSql);
				if (canonical) {
					allowed.set(`${type}:${name}`, canonical);
				}
			}
		} finally {
			refDb.close();
		}
		return allowed;
	}

	function verifyImportedTriggersAndViews(
		opened,
		trustedSchemaSql = '',
		trustedMigrationSqls = [],
	) {
		const rows = opened.exec(
			"SELECT type, name, sql FROM sqlite_master WHERE type IN ('trigger', 'view')",
		);
		const found = rows[0]?.values ?? [];
		if (found.length === 0) {
			return;
		}
		const allowed = extractTrustedTriggersAndViews(
			trustedSchemaSql,
			trustedMigrationSqls,
		);
		for (const [rawType, rawName, rawSql] of found) {
			const type = String(rawType || '').toLowerCase();
			const name = String(rawName || '').toLowerCase();
			const key = `${type}:${name}`;
			if (!allowed.has(key)) {
				throw new HtmlXLError(
					ERROR_CODES.DATA_CORRUPTED,
					`Imported SQLite database contains untrusted ${type} "${rawName}".`,
					{ module: 'sqlite' },
				);
			}
			const actualCanonical = canonicalizeSqliteDdl(rawSql);
			if (!actualCanonical || actualCanonical !== allowed.get(key)) {
				throw new HtmlXLError(
					ERROR_CODES.DATA_CORRUPTED,
					`Imported SQLite database contains modified ${type} "${rawName}" that does not match app schema.`,
					{ module: 'sqlite' },
				);
			}
		}
	}

	function init({
		mode = 'new',
		bytes = null,
		schemaSql = '',
		schemaVersion = 1,
		appId,
		initialMeta = {},
		verifyImportSafety = false,
		trustedSchemaSql = '',
		trustedMigrationSqls = [],
	} = {}) {
		if (db) {
			db.close();
			db = null;
		}
		closed = false;

		if (mode !== 'new' && mode !== 'embedded') {
			throw new HtmlXLError(
				ERROR_CODES.DB_INIT_FAILED,
				`Invalid SQLite initialization mode "${String(mode)}". Expected "new" or "embedded".`,
				{ module: 'sqlite' },
			);
		}

		if (mode === 'embedded') {
			if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
				throw new HtmlXLError(
					ERROR_CODES.DATA_CORRUPTED,
					'Embedded SQLite database bytes are missing. Refusing to substitute an empty database.',
					{ module: 'sqlite' },
				);
			}
			assertSqliteHeader(bytes);
			let opened;
			try {
				opened = new SQL.Database(bytes);
			} catch (err) {
				throw new HtmlXLError(
					ERROR_CODES.DATA_CORRUPTED,
					`Failed to open embedded SQLite binary: ${err.message}`,
					{ module: 'sqlite', cause: err },
				);
			}

			try {
				opened.run('PRAGMA foreign_keys = ON');
				const integrity = runIntegrityChecks(opened, { full: false });
				if (!integrity.integrityOk) {
					throw new HtmlXLError(
						ERROR_CODES.DATA_CORRUPTED,
						`SQLite quick_check failed: ${integrity.integrityMessages.join('; ')}`,
						{ module: 'sqlite' },
					);
				}

				const hasMetaTable =
					opened.exec(
						"SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '__htmlxl_meta'",
					)[0]?.values?.[0]?.[0] === 1;
				if (!hasMetaTable) {
					throw new HtmlXLError(
						ERROR_CODES.DATA_CORRUPTED,
						'Embedded SQLite database is missing required __htmlxl_meta table.',
						{ module: 'sqlite' },
					);
				}

				installMetaGuards(opened);
				const meta = readMetaInternal(opened);
				if (appId && meta.app_id && meta.app_id !== appId) {
					throw new HtmlXLError(
						ERROR_CODES.DATA_CORRUPTED,
						`Database app_id "${meta.app_id}" does not match expected app "${appId}".`,
						{ module: 'sqlite' },
					);
				}
				if (verifyImportSafety) {
					verifyImportedTriggersAndViews(
						opened,
						trustedSchemaSql,
						trustedMigrationSqls,
					);
				}
				const userVersion = Number(
					opened.exec('PRAGMA user_version')[0]?.values?.[0]?.[0] ??
						0,
				);
				db = opened;
				return {
					mode: 'embedded',
					sqliteVersion: String(
						opened.exec('SELECT sqlite_version()')[0].values[0][0],
					),
					userVersion,
					meta,
					integrity,
				};
			} catch (err) {
				opened.close();
				throw err;
			}
		}

		// mode === 'new'
		const created = new SQL.Database();
		try {
			created.run('PRAGMA foreign_keys = ON');
			created.run(
				'CREATE TABLE __htmlxl_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
			);
			installMetaGuards(created);

			created.run('BEGIN IMMEDIATE');
			try {
				if (schemaSql && schemaSql.trim().length > 0) {
					execValidatedTrustedDdl(created, schemaSql, 'schema.sql');
				}
				const metaDefaults = {
					app_id: appId || 'unknown',
					data_revision: '0',
					created_at: new Date().toISOString(),
					...initialMeta,
				};
				writeMetaEntriesInternal(created, metaDefaults);
				if (Number.isInteger(schemaVersion) && schemaVersion >= 0) {
					created.run(`PRAGMA user_version = ${schemaVersion}`);
				}
				created.run('COMMIT');
			} catch (err) {
				try {
					created.run('ROLLBACK');
				} catch {
					// ignore if already rolled back
				}
				if (err instanceof HtmlXLError) throw err;
				throw new HtmlXLError(
					ERROR_CODES.DB_INIT_FAILED,
					`Failed to initialize SQLite schema: ${err.message}`,
					{ module: 'sqlite', cause: err },
				);
			}

			const integrity = runIntegrityChecks(created, { full: false });
			const meta = readMetaInternal(created);
			const userVersion = Number(
				created.exec('PRAGMA user_version')[0]?.values?.[0]?.[0] ?? 0,
			);
			db = created;
			return {
				mode: 'new',
				sqliteVersion: String(
					created.exec('SELECT sqlite_version()')[0].values[0][0],
				),
				userVersion,
				meta,
				integrity,
			};
		} catch (err) {
			created.close();
			throw err;
		}
	}

	function assertReadSql(targetDb, sql) {
		const norm = inspectSingleStatement(targetDb, sql);
		const verb = leadingVerb(norm);
		if (!READ_VERBS.has(verb)) {
			throw new HtmlXLError(
				ERROR_CODES.DB_QUERY_FAILED,
				`Read-only query API does not allow "${verb || 'UNKNOWN'}" statements.`,
				{ module: 'sqlite' },
			);
		}
		if (norm.toLowerCase().includes(RESERVED_PREFIX)) {
			throw new HtmlXLError(
				ERROR_CODES.DB_QUERY_FAILED,
				`Direct access to reserved "${RESERVED_PREFIX}*" tables is forbidden.`,
				{ module: 'sqlite' },
			);
		}
		return norm;
	}

	function assertWriteSql(targetDb, sql) {
		const norm = inspectSingleStatement(targetDb, sql);
		const verb = leadingVerb(norm);
		if (!WRITE_VERBS.has(verb)) {
			throw new HtmlXLError(
				ERROR_CODES.DB_QUERY_FAILED,
				`Write API does not allow "${verb || 'UNKNOWN'}" statements. Schema changes and transaction control are managed by HtmlXL.`,
				{ module: 'sqlite' },
			);
		}
		if (verb === 'WITH' && !hasWriteClauseAfterWith(norm)) {
			throw new HtmlXLError(
				ERROR_CODES.DB_QUERY_FAILED,
				'Read-only WITH/SELECT statements must use all(), get(), or scalar().',
				{ module: 'sqlite' },
			);
		}
		if (norm.toLowerCase().includes(RESERVED_PREFIX)) {
			throw new HtmlXLError(
				ERROR_CODES.DB_QUERY_FAILED,
				`Direct modification of reserved "${RESERVED_PREFIX}*" tables is forbidden.`,
				{ module: 'sqlite' },
			);
		}
		return norm;
	}

	function all(sql, params) {
		const targetDb = requireOpenDb();
		validateSqlParams(params);
		assertReadSql(targetDb, sql);
		targetDb.run('PRAGMA query_only = ON');
		let stmt;
		try {
			stmt = targetDb.prepare(sql);
			if (params !== undefined && params !== null) {
				stmt.bind(params);
			}
			const rows = [];
			while (stmt.step()) {
				rows.push(
					normalizeSqlRow(
						stmt.getAsObject(null, { useBigInt: true }),
					),
				);
			}
			return rows;
		} catch (err) {
			if (err instanceof HtmlXLError) throw err;
			throw new HtmlXLError(
				ERROR_CODES.DB_QUERY_FAILED,
				`SQL query failed: ${err.message}`,
				{ module: 'sqlite', cause: err },
			);
		} finally {
			stmt?.free();
			targetDb.run('PRAGMA query_only = OFF');
		}
	}

	function get(sql, params) {
		const rows = all(sql, params);
		return rows.length > 0 ? rows[0] : null;
	}

	function scalar(sql, params) {
		const targetDb = requireOpenDb();
		validateSqlParams(params);
		assertReadSql(targetDb, sql);
		targetDb.run('PRAGMA query_only = ON');
		let stmt;
		try {
			stmt = targetDb.prepare(sql);
			if (params !== undefined && params !== null) {
				stmt.bind(params);
			}
			if (!stmt.step()) {
				return null;
			}
			const values = stmt.get(null, { useBigInt: true });
			return values.length > 0 ? normalizeSqlValue(values[0]) : null;
		} catch (err) {
			if (err instanceof HtmlXLError) throw err;
			throw new HtmlXLError(
				ERROR_CODES.DB_QUERY_FAILED,
				`SQL scalar query failed: ${err.message}`,
				{ module: 'sqlite', cause: err },
			);
		} finally {
			stmt?.free();
			targetDb.run('PRAGMA query_only = OFF');
		}
	}

	function execSingleWriteInTx(targetDb, sql, params) {
		validateSqlParams(params);
		assertWriteSql(targetDb, sql);
		let stmt;
		try {
			stmt = targetDb.prepare(sql);
			stmt.run(params);
			const changes = targetDb.getRowsModified();
			let lastInsertRowid = 0;
			const rowidStmt = targetDb.prepare('SELECT last_insert_rowid()');
			try {
				if (rowidStmt.step()) {
					lastInsertRowid = normalizeSqlValue(
						rowidStmt.get(null, { useBigInt: true })[0],
					);
				}
			} finally {
				rowidStmt.free();
			}
			return { changes, lastInsertRowid };
		} catch (err) {
			if (err instanceof HtmlXLError) throw err;
			throw new HtmlXLError(
				ERROR_CODES.DB_QUERY_FAILED,
				`SQL write failed: ${err.message}`,
				{ module: 'sqlite', cause: err },
			);
		} finally {
			stmt?.free();
		}
	}

	function run(sql, params, metaUpdates = null) {
		const targetDb = requireOpenDb();
		validateSqlParams(params);
		assertWriteSql(targetDb, sql);
		targetDb.run('BEGIN IMMEDIATE');
		try {
			const result = execSingleWriteInTx(targetDb, sql, params);
			if (metaUpdates) {
				writeMetaEntriesInternal(targetDb, metaUpdates);
			}
			targetDb.run('COMMIT');
			return result;
		} catch (err) {
			try {
				targetDb.run('ROLLBACK');
			} catch {
				// Ignore rollback failure if SQLite already auto-aborted transaction
			}
			if (err instanceof HtmlXLError) throw err;
			throw new HtmlXLError(
				ERROR_CODES.DB_QUERY_FAILED,
				`SQL run failed: ${err.message}`,
				{ module: 'sqlite', cause: err },
			);
		}
	}

	function transaction(operations, metaUpdates = null) {
		const targetDb = requireOpenDb();
		if (!Array.isArray(operations) || operations.length === 0) {
			throw new HtmlXLError(
				ERROR_CODES.DB_QUERY_FAILED,
				'HtmlXL.db.transaction() requires a non-empty array of { sql, params? } items.',
				{ module: 'sqlite' },
			);
		}
		for (let i = 0; i < operations.length; i += 1) {
			const op = operations[i];
			if (!op || typeof op !== 'object') {
				throw new HtmlXLError(
					ERROR_CODES.DB_QUERY_FAILED,
					`Transaction entry #${i} must be an object with "sql".`,
					{ module: 'sqlite' },
				);
			}
			validateSqlParams(op.params);
			assertWriteSql(targetDb, op.sql);
		}

		targetDb.run('BEGIN IMMEDIATE');
		try {
			const results = [];
			for (const op of operations) {
				results.push(execSingleWriteInTx(targetDb, op.sql, op.params));
			}
			if (metaUpdates) {
				writeMetaEntriesInternal(targetDb, metaUpdates);
			}
			targetDb.run('COMMIT');
			return results;
		} catch (err) {
			try {
				targetDb.run('ROLLBACK');
			} catch {
				// Ignore if already rolled back
			}
			if (err instanceof HtmlXLError) throw err;
			throw new HtmlXLError(
				ERROR_CODES.DB_QUERY_FAILED,
				`SQL transaction failed: ${err.message}`,
				{ module: 'sqlite', cause: err },
			);
		}
	}

	function applyMigration({
		fromVersion,
		toVersion,
		sql,
		metaUpdates = null,
	}) {
		const targetDb = requireOpenDb();
		const currentVersion = Number(
			targetDb.exec('PRAGMA user_version')[0]?.values?.[0]?.[0] ?? 0,
		);
		if (currentVersion !== fromVersion) {
			throw new HtmlXLError(
				ERROR_CODES.DB_INIT_FAILED,
				`Migration expects schema version ${fromVersion}, but database is at version ${currentVersion}.`,
				{ module: 'sqlite' },
			);
		}
		targetDb.run('BEGIN IMMEDIATE');
		try {
			execValidatedTrustedDdl(
				targetDb,
				sql,
				`migration ${fromVersion}->${toVersion}`,
			);
			const check = runIntegrityChecks(targetDb, { full: false });
			if (!check.ok) {
				throw new HtmlXLError(
					ERROR_CODES.DATA_CORRUPTED,
					`Migration ${fromVersion}->${toVersion} failed integrity/FK check.`,
					{ module: 'sqlite' },
				);
			}
			targetDb.run(`PRAGMA user_version = ${toVersion}`);
			if (metaUpdates) {
				writeMetaEntriesInternal(targetDb, metaUpdates);
			}
			targetDb.run('COMMIT');
			return {
				userVersion: toVersion,
				meta: readMetaInternal(targetDb),
				integrity: check,
			};
		} catch (err) {
			try {
				targetDb.run('ROLLBACK');
			} catch {
				// ignore
			}
			if (err instanceof HtmlXLError) throw err;
			throw new HtmlXLError(
				ERROR_CODES.DB_INIT_FAILED,
				`Migration ${fromVersion}->${toVersion} failed: ${err.message}`,
				{ module: 'sqlite', cause: err },
			);
		}
	}

	function exportBytes() {
		const targetDb = requireOpenDb();
		const exported = targetDb.export();
		// Independent owned ArrayBuffer copy so transferable postMessage never detaches WASM memory
		const copy = new Uint8Array(exported.byteLength);
		copy.set(exported);
		// Re-assert foreign_keys after export (DB03)
		targetDb.run('PRAGMA foreign_keys = ON');
		return copy;
	}

	function validate({ full = false } = {}) {
		const targetDb = requireOpenDb();
		return runIntegrityChecks(targetDb, { full });
	}

	function readMeta() {
		const targetDb = requireOpenDb();
		return readMetaInternal(targetDb);
	}

	function writeMeta(entries) {
		const targetDb = requireOpenDb();
		targetDb.run('BEGIN IMMEDIATE');
		try {
			writeMetaEntriesInternal(targetDb, entries);
			targetDb.run('COMMIT');
			return readMetaInternal(targetDb);
		} catch (err) {
			try {
				targetDb.run('ROLLBACK');
			} catch {
				// ignore
			}
			throw err;
		}
	}

	function getUserVersion() {
		const targetDb = requireOpenDb();
		return Number(
			targetDb.exec('PRAGMA user_version')[0]?.values?.[0]?.[0] ?? 0,
		);
	}

	function duplicateWithNewMeta(metaOverrides) {
		const snapshot = exportBytes();
		// Short-lived temporary DB inside Worker for Document duplicate/backup isolation (FS07)
		const tempDb = new SQL.Database(snapshot);
		try {
			tempDb.run('PRAGMA foreign_keys = ON');
			const stmt = tempDb.prepare(
				'INSERT OR REPLACE INTO __htmlxl_meta(key, value) VALUES (?, ?)',
			);
			try {
				for (const [key, value] of Object.entries(metaOverrides)) {
					stmt.run([String(key), String(value)]);
				}
			} finally {
				stmt.free();
			}
			const out = tempDb.export();
			const copy = new Uint8Array(out.byteLength);
			copy.set(out);
			return copy;
		} finally {
			tempDb.close();
		}
	}

	function dispose() {
		closed = true;
		if (db) {
			db.close();
			db = null;
		}
	}

	return {
		init,
		all,
		get,
		scalar,
		run,
		transaction,
		applyMigration,
		exportBytes,
		validate,
		readMeta,
		writeMeta,
		getUserVersion,
		duplicateWithNewMeta,
		dispose,
	};
}
