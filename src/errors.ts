import { redactText } from './security/secrets.js';

export interface KeyhushErrorOptions {
  hint?: string;
  cause?: unknown;
}

export class KeyhushError extends Error {
  readonly hint?: string;

  constructor(message: string, options: KeyhushErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'KeyhushError';
    this.hint = options.hint;
  }
}

export type ProviderErrorKind =
  | 'aborted'
  | 'auth'
  | 'bad_request'
  | 'empty'
  | 'http'
  | 'missing_model'
  | 'network'
  | 'not_found'
  | 'not_running'
  | 'rate_limit'
  | 'redirect'
  | 'server'
  | 'stream'
  | 'timeout';

export interface ProviderErrorOptions {
  kind: ProviderErrorKind;
  hint?: string;
  status?: number;
  cause?: unknown;
}

export class ProviderError extends KeyhushError {
  readonly kind: ProviderErrorKind;
  readonly status?: number;

  constructor(message: string, options: ProviderErrorOptions) {
    super(redactText(message), { hint: options.hint, cause: options.cause });
    this.name = 'ProviderError';
    this.kind = options.kind;
    this.status = options.status;
  }
}

export class ConfigSecurityError extends KeyhushError {
  constructor(message: string, options: KeyhushErrorOptions = {}) {
    super(message, options);
    this.name = 'ConfigSecurityError';
  }
}

export class ConfigError extends KeyhushError {
  constructor(message: string, options: KeyhushErrorOptions = {}) {
    super(message, options);
    this.name = 'ConfigError';
  }
}

export class KeyStoreError extends KeyhushError {
  constructor(message: string, options: KeyhushErrorOptions = {}) {
    super(redactText(message), options);
    this.name = 'KeyStoreError';
  }
}

/** The OS keychain cannot be used here. A file fallback is allowed. */
export class KeychainUnavailableError extends Error {
  constructor(message = 'The OS keychain is not available.') {
    super(message);
    this.name = 'KeychainUnavailableError';
  }
}

/** The OS keychain exists but refused access (locked, denied). Do not fall back. */
export class KeychainAccessError extends KeyStoreError {
  constructor(message: string) {
    super(message);
    this.name = 'KeychainAccessError';
  }
}

export class RequestAbortedError extends Error {
  constructor() {
    super('Request stopped.');
    this.name = 'AbortError';
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof RequestAbortedError || (error instanceof Error && error.name === 'AbortError');
}

/** Turn any thrown value into display-safe text. Keys are always masked. */
export function describeError(error: unknown): { message: string; hint?: string } {
  if (error instanceof KeyhushError) {
    return {
      message: redactText(error.message),
      ...(error.hint ? { hint: redactText(error.hint) } : {}),
    };
  }
  if (error instanceof Error) {
    return { message: redactText(error.message) };
  }
  return { message: redactText(String(error)) };
}
