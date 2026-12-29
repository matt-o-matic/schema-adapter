/** Every code that this package throws. Codes are stable; messages can change. */
export const ERROR_CODES = {
  INVALID_INPUT: 'An argument is missing or has the wrong type.',
  INVALID_LIMIT: 'A limit is unknown or is not a positive whole number.',
  EMPTY_FILE: 'The file has no bytes.',
  FILE_TOO_LARGE: 'The file is over limits.maxInputBytes.',
  UNSUPPORTED_FILE: 'The file type is not supported.',
  SIGNATURE_MISMATCH: 'The content does not match the file extension.',
  INVALID_FILE: 'The file is malformed.',
  ENCRYPTED_FILE: 'The file is encrypted.',
  ACTIVE_CONTENT: 'The file has macros in a type that does not allow them.',
  LIMIT_EXCEEDED: 'The file is over a limit. Raise the limit or split the file.',
  TIMEOUT: 'The work did not finish within limits.timeoutMs.',
  NO_READABLE_TEXT: 'The file has no text. Use OCR or a provider that reads images.',
  OCR_NOT_INSTALLED: 'OCR needs the optional packages tesseract.js and @tesseract.js-data/eng.',
  OCR_FAILED: 'OCR could not read the image.',
  WORKER_FAILED: 'A worker stopped before it returned a result.',
  ABORTED: 'The caller canceled the work.',
  INVALID_SCHEMA: 'The target schema has errors.',
  INVALID_TABLE: 'The table does not have the expected shape.',
  INVALID_MAPPING: 'The mapping has errors.',
  REVIEW_REQUIRED: 'A person has not reviewed every column.',
  REQUIRED_NOT_MAPPED: 'A required column is skipped.',
  MAPPING_CHANGED: 'The approved mapping was edited after approval.',
  SCHEMA_CHANGED: 'The schema changed after approval.',
  SOURCE_CHANGED: 'The source columns changed after approval.',
  INVALID_DEFINITION: 'The table definition cannot be read.',
  OPEN_QUESTIONS: 'The proposal still has open questions.',
  PROVIDER_REQUIRED: 'This function needs a provider.',
  CONSENT_REQUIRED: 'The caller must agree to send the document to the provider.',
  PROVIDER_FAILED: 'The provider call failed.',
  PROVIDER_INVALID_RESPONSE: 'The provider returned something that does not match the request.'
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export class AdapterError extends Error {
  readonly code: ErrorCode;
  /** Every problem, when there is more than one. */
  readonly problems: Problem[];
  constructor(code: ErrorCode, message: string, options: { cause?: unknown; problems?: Problem[] } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AdapterError';
    this.code = code;
    this.problems = options.problems ?? [];
  }
}

export interface Problem { path: string; message: string }

export function toAdapterError(value: { code?: string; message?: string; problems?: Problem[] }, fallback: ErrorCode): AdapterError {
  const code = value.code && value.code in ERROR_CODES ? value.code as ErrorCode : fallback;
  return new AdapterError(code, value.message || ERROR_CODES[code], { problems: value.problems });
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new AdapterError('ABORTED', 'The work was canceled.', { cause: signal.reason });
}
