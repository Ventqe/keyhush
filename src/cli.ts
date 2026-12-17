#!/usr/bin/env node
import { runCli } from './app.js';
import { redactText } from './security/secrets.js';

/**
 * Last line of defense: any unexpected crash prints a redacted error and stack.
 * Keys are masked by redactText, so they cannot appear in crash output.
 */
function crash(error: unknown): never {
  const raw = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error);
  process.stderr.write(`\nkeyhush hit an unexpected error.\n${redactText(raw)}\n`);
  process.exit(1);
}

process.on('uncaughtException', crash);
process.on('unhandledRejection', (reason) => crash(reason));

runCli(process.argv.slice(2))
  .then((code) => {
    if (process.stdin.isTTY) process.stdin.pause();
    process.exitCode = code;
  })
  .catch(crash);
