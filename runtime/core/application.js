import { validateConfig } from './config.js';
import {
	assertCoreCapabilities,
	detectCoreCapabilities,
} from './environment.js';
import { ERROR_CODES, HtmlXLError, toHtmlXLError } from './errors.js';
import { LIFECYCLE_STATUS } from './lifecycle.js';
import { resolveModules } from './modules.js';

const HTMLXL_META_SYMBOL = Symbol.for('htmlxl.runtime.meta');

function createRegistrationSignature(info, resolvedModules) {
	return `${info.appId}|${info.appVersion}|${info.profile}|${resolvedModules
		.map((m) => m.id)
		.join(',')}`;
}

export function createCoreRuntime(options = {}) {
	const {
		config: rawConfig,
		modules: rawModules = [],
		env = globalThis,
		detectEnv = (_profile, targetEnv) => detectCoreCapabilities(targetEnv),
		assertEnv = (_profile, caps) => assertCoreCapabilities(caps),
	} = options;

	const { info, config } = validateConfig(rawConfig);
	const resolvedModules = resolveModules(rawModules, {
		profile: config.profile,
	});
	const moduleIdSet = new Set(resolvedModules.map((m) => m.id));

	// Every module declared in config.modules must be statically provided
	for (const configuredId of config.modules) {
		if (!moduleIdSet.has(configuredId)) {
			throw new HtmlXLError(
				ERROR_CODES.MODULE_NOT_FOUND,
				`Configured module "${configuredId}" was not provided to HtmlXL runtime.`,
				{ module: configuredId },
			);
		}
	}

	const EventTargetCtor = env.EventTarget ?? globalThis.EventTarget;
	const CustomEventCtor = env.CustomEvent ?? globalThis.CustomEvent;
	const events = new EventTargetCtor();

	let status = LIFECYCLE_STATUS.CREATED;
	let capabilities = detectEnv(config.profile, env);
	let startPromise = null;
	let disposePromise = null;
	let disposeRequestedDuringInit = false;
	let initAbortCleanupErrors = [];
	let mountCleanup = null;
	let mountExecuted = false;
	let deferredMountFn = null;

	const initializedModules = [];
	const moduleApisById = new Map();

	function emit(type, detail) {
		events.dispatchEvent(new CustomEventCtor(type, { detail }));
	}

	function setStatus(nextStatus) {
		if (status === nextStatus) return;
		const previousStatus = status;
		status = nextStatus;
		emit('app:statuschange', { previousStatus, status: nextStatus });
	}

	function emitError(error) {
		emit('app:error', {
			error,
			code: error.code,
			module: error.module,
		});
	}

	function attachModuleApi(apiKey, api) {
		Object.defineProperty(runtime, apiKey, {
			value: api,
			writable: false,
			enumerable: true,
			configurable: true,
		});
	}

	function detachModuleApi(apiKey) {
		if (apiKey && Object.prototype.hasOwnProperty.call(runtime, apiKey)) {
			delete runtime[apiKey];
		}
	}

	async function teardownInitialized() {
		const cleanupErrors = [];

		if (typeof mountCleanup === 'function') {
			const fn = mountCleanup;
			mountCleanup = null;
			try {
				await fn();
			} catch (err) {
				cleanupErrors.push(
					toHtmlXLError(
						err,
						ERROR_CODES.MODULE_INIT_FAILED,
						'Mount cleanup failed during dispose',
						'app',
					),
				);
			}
		}

		// Dispose initialized modules in strict reverse order of initialization (R03/R05)
		while (initializedModules.length > 0) {
			const record = initializedModules.pop();
			detachModuleApi(record.apiKey);
			moduleApisById.delete(record.id);
			if (typeof record.dispose === 'function') {
				try {
					await record.dispose();
				} catch (err) {
					cleanupErrors.push(
						toHtmlXLError(
							err,
							ERROR_CODES.MODULE_INIT_FAILED,
							`Module "${record.id}" failed during dispose`,
							record.id,
						),
					);
				}
			}
		}

		return cleanupErrors;
	}

	async function runStart(mount) {
		setStatus(LIFECYCLE_STATUS.INITIALIZING);

		try {
			capabilities = detectEnv(config.profile, env);
			assertEnv(config.profile, capabilities);

			let deferredMountReceiver = null;

			for (const mod of resolvedModules) {
				if (disposeRequestedDuringInit) {
					break;
				}

				const allowedDeps = new Set([
					...mod.requires,
					...mod.requiresAny,
				]);
				const context = Object.freeze({
					info,
					config,
					capabilities,
					events,
					getModuleApi(depId) {
						if (!allowedDeps.has(depId)) {
							throw new HtmlXLError(
								ERROR_CODES.MODULE_NOT_FOUND,
								`Module "${mod.id}" attempted to access undeclared dependency "${depId}".`,
								{ module: mod.id },
							);
						}
						return moduleApisById.get(depId);
					},
				});

				let result;
				try {
					result = await mod.init(context);
				} catch (err) {
					throw toHtmlXLError(
						err,
						ERROR_CODES.MODULE_INIT_FAILED,
						`Module "${mod.id}" initialization failed`,
						mod.id,
					);
				}

				const api = result?.api;
				const disposeFn = result?.dispose;
				if (
					disposeFn !== undefined &&
					typeof disposeFn !== 'function'
				) {
					throw new HtmlXLError(
						ERROR_CODES.MODULE_INIT_FAILED,
						`Module "${mod.id}" returned a non-function "dispose" handler.`,
						{ module: mod.id },
					);
				}

				if (
					result?.deferMount === true &&
					typeof result?.setMountRunner === 'function'
				) {
					deferredMountReceiver = result.setMountRunner;
				}

				initializedModules.push({
					id: mod.id,
					apiKey: mod.apiKey,
					dispose: disposeFn ?? null,
				});

				if (api !== undefined) {
					moduleApisById.set(mod.id, api);
					if (mod.apiKey !== null) {
						attachModuleApi(mod.apiKey, api);
					}
				}
			}

			async function executeMountOnce() {
				if (
					mountExecuted ||
					disposeRequestedDuringInit ||
					status === LIFECYCLE_STATUS.DISPOSING ||
					status === LIFECYCLE_STATUS.DISPOSED ||
					typeof deferredMountFn !== 'function'
				) {
					return;
				}
				mountExecuted = true;
				let cleanup;
				try {
					cleanup = await deferredMountFn(runtime);
				} catch (err) {
					const wrapped = toHtmlXLError(
						err,
						ERROR_CODES.MODULE_INIT_FAILED,
						'Application mount failed during HtmlXL.start()',
						'app',
					);
					emitError(wrapped);
					throw wrapped;
				}
				if (typeof cleanup === 'function') {
					mountCleanup = cleanup;
				}
			}

			if (!disposeRequestedDuringInit && typeof mount === 'function') {
				deferredMountFn = mount;
				if (deferredMountReceiver) {
					deferredMountReceiver(executeMountOnce);
				} else {
					let cleanup;
					try {
						mountExecuted = true;
						cleanup = await mount(runtime);
					} catch (err) {
						throw toHtmlXLError(
							err,
							ERROR_CODES.MODULE_INIT_FAILED,
							'Application mount failed during HtmlXL.start()',
							'app',
						);
					}
					if (typeof cleanup === 'function') {
						mountCleanup = cleanup;
					}
				}
			}

			if (disposeRequestedDuringInit) {
				setStatus(LIFECYCLE_STATUS.DISPOSING);
				initAbortCleanupErrors = await teardownInitialized();
				setStatus(LIFECYCLE_STATUS.DISPOSED);
				for (const cleanupErr of initAbortCleanupErrors) {
					emitError(cleanupErr);
				}
				throw new HtmlXLError(
					ERROR_CODES.MODULE_INIT_FAILED,
					'HtmlXL.start() was aborted by dispose().',
					{ module: 'core' },
				);
			}

			setStatus(LIFECYCLE_STATUS.RUNNING);
			return runtime;
		} catch (err) {
			const htmlxlErr = toHtmlXLError(
				err,
				ERROR_CODES.MODULE_INIT_FAILED,
				'HtmlXL initialization failed',
				'core',
			);

			if (status !== LIFECYCLE_STATUS.DISPOSED) {
				const rollbackErrors = await teardownInitialized();
				setStatus(LIFECYCLE_STATUS.FAILED);
				emitError(htmlxlErr);
				for (const rbErr of rollbackErrors) {
					emitError(rbErr);
				}
			}

			throw htmlxlErr;
		}
	}

	async function start(startOptions = {}) {
		if (status === LIFECYCLE_STATUS.RUNNING) {
			return runtime;
		}
		if (status === LIFECYCLE_STATUS.INITIALIZING && startPromise !== null) {
			return startPromise;
		}
		if (status !== LIFECYCLE_STATUS.CREATED) {
			throw new HtmlXLError(
				ERROR_CODES.MODULE_INIT_FAILED,
				`Cannot call HtmlXL.start() while status is "${status}".`,
				{ module: 'core' },
			);
		}
		if (
			startOptions !== null &&
			startOptions !== undefined &&
			typeof startOptions !== 'object'
		) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				'HtmlXL.start(options) expects an options object when provided.',
				{ module: 'core' },
			);
		}
		const mount = startOptions?.mount;
		if (mount !== undefined && typeof mount !== 'function') {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				'HtmlXL.start({ mount }) option "mount" must be a function.',
				{ module: 'core' },
			);
		}
		startPromise = runStart(mount);
		return startPromise;
	}

	async function dispose() {
		if (status === LIFECYCLE_STATUS.DISPOSED) {
			return;
		}
		if (disposePromise !== null) {
			return disposePromise;
		}

		disposePromise = (async () => {
			if (status === LIFECYCLE_STATUS.CREATED) {
				setStatus(LIFECYCLE_STATUS.DISPOSING);
				setStatus(LIFECYCLE_STATUS.DISPOSED);
				if (initAbortCleanupErrors.length > 0) {
					throw initAbortCleanupErrors[0];
				}
				return;
			}

			if (
				status === LIFECYCLE_STATUS.INITIALIZING &&
				startPromise !== null
			) {
				disposeRequestedDuringInit = true;
				try {
					await startPromise;
				} catch {
					// Expected: aborted start rejects after completing teardown
				}
				if (status !== LIFECYCLE_STATUS.DISPOSED) {
					setStatus(LIFECYCLE_STATUS.DISPOSING);
					const cleanupErrors = await teardownInitialized();
					setStatus(LIFECYCLE_STATUS.DISPOSED);
					if (cleanupErrors.length > 0) {
						for (const cleanupErr of cleanupErrors) {
							emitError(cleanupErr);
						}
						throw cleanupErrors[0];
					}
				}
				if (initAbortCleanupErrors.length > 0) {
					throw initAbortCleanupErrors[0];
				}
				return;
			}

			setStatus(LIFECYCLE_STATUS.DISPOSING);
			const cleanupErrors = await teardownInitialized();
			setStatus(LIFECYCLE_STATUS.DISPOSED);
			if (cleanupErrors.length > 0) {
				for (const cleanupErr of cleanupErrors) {
					emitError(cleanupErr);
				}
				throw cleanupErrors[0];
			}
		})();

		return disposePromise;
	}

	function hasModule(id) {
		return typeof id === 'string' && moduleIdSet.has(id);
	}

	const runtime = {};
	Object.defineProperties(runtime, {
		info: {
			value: info,
			writable: false,
			enumerable: true,
			configurable: false,
		},
		config: {
			value: config,
			writable: false,
			enumerable: true,
			configurable: false,
		},
		status: {
			get() {
				return status;
			},
			enumerable: true,
			configurable: false,
		},
		capabilities: {
			get() {
				return capabilities;
			},
			enumerable: true,
			configurable: false,
		},
		events: {
			value: events,
			writable: false,
			enumerable: true,
			configurable: false,
		},
		hasModule: {
			value: hasModule,
			writable: false,
			enumerable: true,
			configurable: false,
		},
		start: {
			value: start,
			writable: false,
			enumerable: true,
			configurable: false,
		},
		dispose: {
			value: dispose,
			writable: false,
			enumerable: true,
			configurable: false,
		},
		[HTMLXL_META_SYMBOL]: {
			value: Object.freeze({
				signature: createRegistrationSignature(info, resolvedModules),
			}),
			writable: false,
			enumerable: false,
			configurable: false,
		},
	});

	return runtime;
}

export function registerGlobalHtmlXL(options = {}, targetGlobal = globalThis) {
	const { info, config } = validateConfig(options.config);
	const resolvedModules = resolveModules(options.modules ?? [], {
		profile: config.profile,
	});
	const nextSignature = createRegistrationSignature(info, resolvedModules);

	if (
		Object.prototype.hasOwnProperty.call(targetGlobal, 'HtmlXL') &&
		targetGlobal.HtmlXL !== undefined
	) {
		const existing = targetGlobal.HtmlXL;
		const existingMeta = existing?.[HTMLXL_META_SYMBOL];
		if (existingMeta && existingMeta.signature === nextSignature) {
			return existing;
		}
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Global "HtmlXL" already exists with a conflicting registration or foreign value.',
			{ module: 'core' },
		);
	}

	const runtime = createCoreRuntime(options);
	Object.defineProperty(targetGlobal, 'HtmlXL', {
		value: runtime,
		writable: false,
		enumerable: true,
		configurable: false,
	});
	return runtime;
}
