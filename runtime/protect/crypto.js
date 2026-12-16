import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import { base64ToBytes, bytesToBase64 } from '../sqlite/codec.js';

export const ENVELOPE_MAGIC = new Uint8Array([
	0x48, 0x58, 0x4c, 0x45, 0x4e, 0x43,
]); // "HXLENC"
export const ENVELOPE_VERSION = 0x01;
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;
export const MIN_PBKDF2_ITERATIONS = 100_000;
export const MAX_PBKDF2_ITERATIONS = 5_000_000;
export const MIN_PASSPHRASE_LENGTH = 8;
const MIN_SALT_BYTES = 16;
const GCM_IV_BYTES = 12;
const WRAPPED_DEK_BYTES = 48; // 32B AES-256 key + 16B GCM auth tag

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function assertWebCrypto(env = globalThis) {
	const cryptoObj = env?.crypto ?? globalThis.crypto;
	if (
		!cryptoObj ||
		!cryptoObj.subtle ||
		typeof cryptoObj.getRandomValues !== 'function'
	) {
		throw new HtmlXLError(
			ERROR_CODES.PROTECT_CRYPTO_UNAVAILABLE,
			'Web Crypto API (crypto.subtle) is unavailable in this context. Plaintext fallback is forbidden when protect is enabled (PR02/P05).',
			{ module: 'protect' },
		);
	}
	return cryptoObj;
}

export function validatePassphrase(
	passphrase,
	{ requireMinLength = true } = {},
) {
	if (typeof passphrase !== 'string' || passphrase.length === 0) {
		throw new HtmlXLError(
			ERROR_CODES.PROTECT_PASSPHRASE_REQUIRED,
			'A passphrase string is required.',
			{ module: 'protect' },
		);
	}
	if (requireMinLength && passphrase.length < MIN_PASSPHRASE_LENGTH) {
		throw new HtmlXLError(
			ERROR_CODES.PROTECT_PASSPHRASE_WEAK,
			`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters long (PR06).`,
			{ module: 'protect' },
		);
	}
	return passphrase;
}

function randomBytes(length, cryptoObj) {
	const buf = new Uint8Array(length);
	cryptoObj.getRandomValues(buf);
	return buf;
}

function bytesToHex(bytes) {
	return Array.from(bytes)
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
}

async function deriveKek(passphrase, salt, iterations, cryptoObj) {
	const baseKey = await cryptoObj.subtle.importKey(
		'raw',
		textEncoder.encode(passphrase),
		'PBKDF2',
		false,
		['deriveKey'],
	);
	return cryptoObj.subtle.deriveKey(
		{
			name: 'PBKDF2',
			salt,
			iterations,
			hash: 'SHA-256',
		},
		baseKey,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt'],
	);
}

function buildWrapAad(keyEpoch) {
	return textEncoder.encode(`HXLENC-WRAP\0${keyEpoch}`);
}

function buildEnvelopeAad(appId, scopeId, purpose, rawHeaderJson) {
	return textEncoder.encode(
		`${appId}\0${scopeId ?? ''}\0${purpose}\0${rawHeaderJson}`,
	);
}

export async function createKeySession(
	passphrase,
	{ iterations = DEFAULT_PBKDF2_ITERATIONS, env = globalThis } = {},
) {
	const cryptoObj = assertWebCrypto(env);
	validatePassphrase(passphrase, { requireMinLength: true });
	if (
		!Number.isInteger(iterations) ||
		iterations < MIN_PBKDF2_ITERATIONS ||
		iterations > MAX_PBKDF2_ITERATIONS
	) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`PBKDF2 iterations must be an integer between ${MIN_PBKDF2_ITERATIONS} and ${MAX_PBKDF2_ITERATIONS}.`,
			{ module: 'protect' },
		);
	}

	const salt = randomBytes(16, cryptoObj);
	const wrapIv = randomBytes(12, cryptoObj);
	const keyEpoch = bytesToHex(randomBytes(16, cryptoObj));
	const rawDek = randomBytes(32, cryptoObj);

	try {
		const kek = await deriveKek(passphrase, salt, iterations, cryptoObj);
		const wrappedBuf = await cryptoObj.subtle.encrypt(
			{
				name: 'AES-GCM',
				iv: wrapIv,
				additionalData: buildWrapAad(keyEpoch),
			},
			kek,
			rawDek,
		);
		const dekKey = await cryptoObj.subtle.importKey(
			'raw',
			rawDek,
			{ name: 'AES-GCM', length: 256 },
			false,
			['encrypt', 'decrypt'],
		);

		const keyBundle = Object.freeze({
			version: ENVELOPE_VERSION,
			kdf: 'PBKDF2-SHA256',
			iterations,
			salt: bytesToBase64(salt),
			keyEpoch,
			wrapIv: bytesToBase64(wrapIv),
			wrappedDek: bytesToBase64(new Uint8Array(wrappedBuf)),
		});

		return {
			keyEpoch,
			keyBundle,
			dekKey,
		};
	} finally {
		rawDek.fill(0);
	}
}

export async function unlockKeySession(
	keyBundle,
	passphrase,
	{ env = globalThis } = {},
) {
	const cryptoObj = assertWebCrypto(env);
	validatePassphrase(passphrase, { requireMinLength: false });
	if (
		!keyBundle ||
		typeof keyBundle !== 'object' ||
		keyBundle.kdf !== 'PBKDF2-SHA256' ||
		!Number.isInteger(keyBundle.iterations) ||
		keyBundle.iterations < MIN_PBKDF2_ITERATIONS ||
		keyBundle.iterations > MAX_PBKDF2_ITERATIONS ||
		typeof keyBundle.salt !== 'string' ||
		typeof keyBundle.wrapIv !== 'string' ||
		typeof keyBundle.wrappedDek !== 'string' ||
		typeof keyBundle.keyEpoch !== 'string' ||
		!keyBundle.salt ||
		!keyBundle.wrapIv ||
		!keyBundle.wrappedDek ||
		!keyBundle.keyEpoch
	) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Invalid, weak, or malformed protect KeyBundle.',
			{ module: 'protect' },
		);
	}

	const salt = base64ToBytes(keyBundle.salt);
	const wrapIv = base64ToBytes(keyBundle.wrapIv);
	const wrappedDek = base64ToBytes(keyBundle.wrappedDek);
	if (
		salt.byteLength < MIN_SALT_BYTES ||
		wrapIv.byteLength !== GCM_IV_BYTES ||
		wrappedDek.byteLength !== WRAPPED_DEK_BYTES
	) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Malformed protect KeyBundle cryptographic parameter length.',
			{ module: 'protect' },
		);
	}
	const kek = await deriveKek(
		passphrase,
		salt,
		keyBundle.iterations,
		cryptoObj,
	);

	let rawDekBuf;
	try {
		rawDekBuf = await cryptoObj.subtle.decrypt(
			{
				name: 'AES-GCM',
				iv: wrapIv,
				additionalData: buildWrapAad(keyBundle.keyEpoch),
			},
			kek,
			wrappedDek,
		);
	} catch (err) {
		throw new HtmlXLError(
			ERROR_CODES.PROTECT_INVALID_PASSPHRASE,
			'Incorrect passphrase or tampered encryption header.',
			{ module: 'protect', cause: err },
		);
	}

	const rawDek = new Uint8Array(rawDekBuf);
	try {
		const dekKey = await cryptoObj.subtle.importKey(
			'raw',
			rawDek,
			{ name: 'AES-GCM', length: 256 },
			false,
			['encrypt', 'decrypt'],
		);
		return {
			keyEpoch: keyBundle.keyEpoch,
			keyBundle: Object.freeze({
				version: keyBundle.version ?? ENVELOPE_VERSION,
				kdf: keyBundle.kdf,
				iterations: keyBundle.iterations,
				salt: keyBundle.salt,
				keyEpoch: keyBundle.keyEpoch,
				wrapIv: keyBundle.wrapIv,
				wrappedDek: keyBundle.wrappedDek,
			}),
			dekKey,
		};
	} finally {
		rawDek.fill(0);
	}
}

export function isHxlEncBytes(bytes) {
	if (!(bytes instanceof Uint8Array) || bytes.byteLength < 9) {
		return false;
	}
	for (let i = 0; i < ENVELOPE_MAGIC.length; i += 1) {
		if (bytes[i] !== ENVELOPE_MAGIC[i]) return false;
	}
	return bytes[6] === ENVELOPE_VERSION;
}

export function parseEnvelopeHeader(envelopeBytes) {
	if (!isHxlEncBytes(envelopeBytes)) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Encrypted payload does not start with a valid HXLENC v1 header.',
			{ module: 'protect' },
		);
	}
	const headerLen = (envelopeBytes[7] << 8) | envelopeBytes[8];
	const headerEnd = 9 + headerLen;
	if (headerLen === 0 || headerEnd >= envelopeBytes.byteLength) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Encrypted envelope header length is invalid or truncated.',
			{ module: 'protect' },
		);
	}
	const rawHeaderJson = textDecoder.decode(
		envelopeBytes.subarray(9, headerEnd),
	);
	let header;
	try {
		header = JSON.parse(rawHeaderJson);
	} catch (err) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			`Malformed HXLENC header JSON: ${err.message}`,
			{ module: 'protect', cause: err },
		);
	}
	const ciphertext = envelopeBytes.subarray(headerEnd);
	const keyBundle = Object.freeze({
		version: ENVELOPE_VERSION,
		kdf: header.kdf,
		iterations: header.iterations,
		salt: header.salt,
		keyEpoch: header.keyEpoch,
		wrapIv: header.wrapIv,
		wrappedDek: header.wrappedDek,
	});
	return {
		header,
		rawHeaderJson,
		keyBundle,
		ciphertext,
	};
}

export async function encryptEnvelope(
	plainBytes,
	session,
	{ appId, scopeId = '', purpose = 'db', env = globalThis } = {},
) {
	const cryptoObj = assertWebCrypto(env);
	if (!session?.dekKey || !session?.keyBundle) {
		throw new HtmlXLError(
			ERROR_CODES.PROTECT_LOCKED,
			'Cannot encrypt while protect session is locked.',
			{ module: 'protect' },
		);
	}
	const bytes =
		plainBytes instanceof Uint8Array
			? plainBytes
			: new Uint8Array(plainBytes);
	const iv = randomBytes(12, cryptoObj);
	const header = {
		kdf: session.keyBundle.kdf,
		iterations: session.keyBundle.iterations,
		salt: session.keyBundle.salt,
		keyEpoch: session.keyBundle.keyEpoch,
		wrapIv: session.keyBundle.wrapIv,
		wrappedDek: session.keyBundle.wrappedDek,
		cipher: 'AES-256-GCM',
		iv: bytesToBase64(iv),
		purpose,
		scopeId: scopeId ?? '',
	};
	const rawHeaderJson = JSON.stringify(header);
	const headerBytes = textEncoder.encode(rawHeaderJson);
	if (headerBytes.byteLength > 0xffff) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Encrypted envelope header exceeds 64 KiB limit.',
			{ module: 'protect' },
		);
	}
	const aad = buildEnvelopeAad(appId, scopeId ?? '', purpose, rawHeaderJson);
	const cipherBuf = await cryptoObj.subtle.encrypt(
		{
			name: 'AES-GCM',
			iv,
			additionalData: aad,
		},
		session.dekKey,
		bytes,
	);
	const cipherBytes = new Uint8Array(cipherBuf);
	const out = new Uint8Array(9 + headerBytes.byteLength + cipherBytes.byteLength);
	out.set(ENVELOPE_MAGIC, 0);
	out[6] = ENVELOPE_VERSION;
	out[7] = (headerBytes.byteLength >> 8) & 0xff;
	out[8] = headerBytes.byteLength & 0xff;
	out.set(headerBytes, 9);
	out.set(cipherBytes, 9 + headerBytes.byteLength);
	return out;
}

export async function decryptEnvelope(
	envelopeBytes,
	session,
	{ appId, scopeId = '', purpose = 'db', env = globalThis } = {},
) {
	const cryptoObj = assertWebCrypto(env);
	if (!session?.dekKey) {
		throw new HtmlXLError(
			ERROR_CODES.PROTECT_LOCKED,
			'Cannot decrypt while protect session is locked.',
			{ module: 'protect' },
		);
	}
	const { header, rawHeaderJson, ciphertext } =
		parseEnvelopeHeader(envelopeBytes);
	if (header.cipher !== 'AES-256-GCM') {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			`Unsupported encrypted envelope cipher "${String(header.cipher)}".`,
			{ module: 'protect' },
		);
	}
	if (header.purpose !== purpose) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			`Encrypted envelope purpose mismatch: expected "${purpose}", got "${header.purpose}".`,
			{ module: 'protect' },
		);
	}
	if (header.keyEpoch !== session.keyEpoch) {
		throw new HtmlXLError(
			ERROR_CODES.PROTECT_INVALID_PASSPHRASE,
			'Encrypted envelope belongs to a different key epoch.',
			{ module: 'protect' },
		);
	}
	const iv = base64ToBytes(header.iv);
	if (iv.byteLength !== GCM_IV_BYTES) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Encrypted envelope IV length must be 12 bytes for AES-256-GCM.',
			{ module: 'protect' },
		);
	}
	const aad = buildEnvelopeAad(
		appId,
		scopeId ?? header.scopeId ?? '',
		purpose,
		rawHeaderJson,
	);
	try {
		const plainBuf = await cryptoObj.subtle.decrypt(
			{
				name: 'AES-GCM',
				iv,
				additionalData: aad,
			},
			session.dekKey,
			ciphertext,
		);
		return {
			bytes: new Uint8Array(plainBuf),
			header,
		};
	} catch (err) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Encrypted payload failed AES-GCM authentication (tampered data or mismatched app/scope AAD).',
			{ module: 'protect', cause: err },
		);
	}
}

export async function decryptEnvelopeWithPassphrase(
	envelopeBytes,
	passphrase,
	{ appId, scopeId = null, purpose = 'db', env = globalThis } = {},
) {
	const parsed = parseEnvelopeHeader(envelopeBytes);
	const session = await unlockKeySession(parsed.keyBundle, passphrase, {
		env,
	});
	const resolvedScope = scopeId !== null ? scopeId : (parsed.header.scopeId ?? '');
	const { bytes, header } = await decryptEnvelope(envelopeBytes, session, {
		appId,
		scopeId: resolvedScope,
		purpose,
		env,
	});
	return {
		bytes,
		header,
		session,
	};
}

export async function encryptDraftJournal(
	journal,
	session,
	{ appId, documentId, env = globalThis } = {},
) {
	const cryptoObj = assertWebCrypto(env);
	if (!session?.dekKey) {
		throw new HtmlXLError(
			ERROR_CODES.PROTECT_LOCKED,
			'Cannot encrypt draft while protect session is locked.',
			{ module: 'protect' },
		);
	}
	const iv = randomBytes(12, cryptoObj);
	const aad = textEncoder.encode(
		`${appId}\0${documentId}\0draft\0${session.keyEpoch}`,
	);
	const plain = textEncoder.encode(JSON.stringify(journal));
	const cipherBuf = await cryptoObj.subtle.encrypt(
		{
			name: 'AES-GCM',
			iv,
			additionalData: aad,
		},
		session.dekKey,
		plain,
	);
	return {
		encrypted: true,
		format: 'HXLENC-DRAFT-1',
		appId,
		documentId,
		keyEpoch: session.keyEpoch,
		iv: bytesToBase64(iv),
		ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
	};
}

export async function decryptDraftJournal(
	record,
	session,
	{ appId, documentId, env = globalThis } = {},
) {
	if (!record || record.encrypted !== true) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Refusing to decrypt unencrypted draft record while protect is active.',
			{ module: 'protect' },
		);
	}
	if (record.format !== 'HXLENC-DRAFT-1') {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			`Unsupported encrypted draft format "${String(record.format)}".`,
			{ module: 'protect' },
		);
	}
	const cryptoObj = assertWebCrypto(env);
	if (!session?.dekKey) {
		throw new HtmlXLError(
			ERROR_CODES.PROTECT_LOCKED,
			'Cannot decrypt draft while protect session is locked.',
			{ module: 'protect' },
		);
	}
	if (record.keyEpoch !== session.keyEpoch) {
		throw new HtmlXLError(
			ERROR_CODES.PROTECT_INVALID_PASSPHRASE,
			'Encrypted draft belongs to a different key epoch.',
			{ module: 'protect' },
		);
	}
	const iv = base64ToBytes(record.iv);
	if (iv.byteLength !== GCM_IV_BYTES) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Encrypted draft IV length must be 12 bytes for AES-256-GCM.',
			{ module: 'protect' },
		);
	}
	const ciphertext = base64ToBytes(record.ciphertext);
	const aad = textEncoder.encode(
		`${appId}\0${documentId}\0draft\0${record.keyEpoch}`,
	);
	try {
		const plainBuf = await cryptoObj.subtle.decrypt(
			{
				name: 'AES-GCM',
				iv,
				additionalData: aad,
			},
			session.dekKey,
			ciphertext,
		);
		return JSON.parse(textDecoder.decode(new Uint8Array(plainBuf)));
	} catch (err) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Encrypted draft failed AES-GCM authentication.',
			{ module: 'protect', cause: err },
		);
	}
}

export { base64ToBytes, bytesToBase64 };
