export { createCoreRuntime, registerGlobalHtmlXL } from './application.js';
export { deepFreeze, VALID_PROFILES, validateConfig } from './config.js';
export {
	assertCoreCapabilities,
	assertRequiredCapabilities,
	detectCapabilities,
	detectCoreCapabilities,
} from './environment.js';
export { ERROR_CODES, HtmlXLError, toHtmlXLError } from './errors.js';
export { LIFECYCLE_STATUS } from './lifecycle.js';
export {
	CORE_RESERVED_API_KEYS,
	normalizeModuleId,
	OFFICIAL_MODULE_SPECS,
	resolveModules,
	validateModuleSelection,
} from './modules.js';
