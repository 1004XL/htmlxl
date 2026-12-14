export const ERROR_CODES = Object.freeze({
	CONFIG_INVALID: 'CONFIG_INVALID',
	MODULE_NOT_FOUND: 'MODULE_NOT_FOUND',
	MODULE_INIT_FAILED: 'MODULE_INIT_FAILED',
	ENV_UNSUPPORTED: 'ENV_UNSUPPORTED',
	DB_INIT_FAILED: 'DB_INIT_FAILED',
	DB_QUERY_FAILED: 'DB_QUERY_FAILED',
	WORKER_TERMINATED: 'WORKER_TERMINATED',
	DRAFT_WRITE_FAILED: 'DRAFT_WRITE_FAILED',
	CHECKPOINT_FAILED: 'CHECKPOINT_FAILED',
	FILE_WRITE_FAILED: 'FILE_WRITE_FAILED',
	RECOVERY_REQUIRED: 'RECOVERY_REQUIRED',
	DATA_CORRUPTED: 'DATA_CORRUPTED',
});

export class HtmlXLError extends Error {
	constructor(code, message, options = {}) {
		const { module = null, cause } = options;
		super(message, cause !== undefined ? { cause } : undefined);
		this.name = 'HtmlXLError';
		this.code = code;
		this.module = module;
		if (cause !== undefined && !('cause' in this)) {
			this.cause = cause;
		}
	}
}

export function toHtmlXLError(
	err,
	fallbackCode,
	fallbackMessage,
	module = null,
) {
	if (err instanceof HtmlXLError) {
		return err;
	}
	const message =
		err instanceof Error && err.message
			? `${fallbackMessage}: ${err.message}`
			: fallbackMessage;
	return new HtmlXLError(fallbackCode, message, { module, cause: err });
}
