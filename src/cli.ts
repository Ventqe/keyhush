#!/usr/bin/env node
import { runCli } from './app.js';
import { describeError, formatErrorText } from './errors.js';
import { redactText } from './security/secrets.js';

/**
 * Last line of defense: any unexpected crash prints one plain, redacted sentence
 * with a next step. No stack trace or raw provider payload is shown.
 * Keys are masked by describeError and redactText, so they cannot appear here.
 */
function crash(error: unknown): never {
  const info = describeError(error);
  const text = redactText(formatErrorText(info));
  process.stderr.write(`\nkeyhush hit an unexpected error: ${text}\n`);
  process.exit(1);
}

process.on('uncaughtException', crash);
process.on('unhandledRejection', (reason) => crash(reason));

/** Exit quietly when a downstream pipe closes (for example `keyhush ... | head`). */
function onStreamError(error: NodeJS.ErrnoException): void {
  if (error?.code === 'EPIPE') process.exit(0);
  throw error;
}

process.stdout.on('error', onStreamError);
process.stderr.on('error', onStreamError);

runCli(process.argv.slice(2))
  .then((code) => {
    if (process.stdin.isTTY) process.stdin.pause();
    process.exitCode = code;
  })
  .catch(crash);
