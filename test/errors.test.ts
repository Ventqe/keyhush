import assert from 'node:assert/strict';
import test from 'node:test';
import { KeyhushError, ProviderError, describeError, formatErrorText } from '../src/errors.js';
import { buildHttpError, classifyHttpError } from '../src/providers/http.js';
import { Secret } from '../src/security/secrets.js';
import { fakeOpenAIKey } from './helpers.js';

test('missing API key errors say what happened and the next step in one plain message', () => {
  const info = describeError(
    new ProviderError('No API key found for OpenAI.', {
      kind: 'auth',
      hint: 'Run `keyhush init` to save one, or set KEYHUSH_OPENAI_API_KEY or OPENAI_API_KEY.',
    }),
  );
  const text = formatErrorText(info);

  assert.match(info.message, /No API key found for OpenAI\./);
  assert.match(info.message, /keyhush init/);
  assert.match(info.message, /OPENAI_API_KEY/);
  assert.ok(!info.message.includes('\n'));
  assert.equal(text, info.message);
  assert.ok(!text.includes('\x1b'));
});

test('wrong API key errors are plain, keep keys masked and give the next step', () => {
  const raw = fakeOpenAIKey();
  new Secret(raw);
  const error = buildHttpError('OpenAI', 401, `Incorrect API key provided: ${raw}. Check your key.`);
  const info = describeError(error);
  const text = formatErrorText(info);

  assert.match(info.message, /OpenAI refused the API key/);
  assert.match(info.message, /keyhush init/);
  assert.ok(!text.includes(raw));
  assert.ok(text.includes('sk-...4f2a'));
  assert.ok(!text.includes('{'));
  assert.ok(!text.includes('HTTP 401'));
  assert.ok(!text.includes('\n'));
  assert.ok(!text.includes('\x1b'));
});

test('model not found errors classify from HTTP bodies and say how to choose a model', () => {
  assert.equal(classifyHttpError(404, 'The model "gpt-nope" does not exist').kind, 'missing_model');
  assert.equal(classifyHttpError(400, 'Unknown model: gpt-9').kind, 'missing_model');
  assert.equal(classifyHttpError(404, 'Not found').kind, 'not_found');

  const error = buildHttpError('OpenAI', 404, 'The model "gpt-nope" does not exist');
  assert.equal(error.kind, 'missing_model');
  assert.ok(error.message.includes('HTTP 404'));

  const info = describeError(error);
  assert.match(info.message, /model "gpt-nope" was not found/i);
  assert.match(info.message, /\/models/);
  assert.match(info.message, /\/model/);
  assert.ok(!info.message.includes('{'));
  assert.ok(!info.message.includes('model_not_found'));
  assert.ok(!info.message.includes('HTTP 404'));
  assert.ok(!formatErrorText(info).includes('\n'));
});

test('network and timeout errors are plain and do not show raw network codes', () => {
  const network = describeError(
    new ProviderError('Could not connect to OpenAI at api.openai.com (ECONNREFUSED).', {
      kind: 'network',
      hint: 'Check your internet connection and the endpoint, then try again.',
    }),
  );
  assert.match(network.message, /Cannot reach OpenAI/);
  assert.match(network.message, /internet connection/);
  assert.match(network.message, /try again/i);
  assert.ok(!network.message.includes('ECONNREFUSED'));
  assert.ok(!network.message.includes('ENOTFOUND'));

  const timeout = describeError(
    new ProviderError('OpenAI did not respond within 30 seconds.', { kind: 'timeout' }),
  );
  assert.match(timeout.message, /did not respond in time/);
  assert.match(timeout.message, /try again/i);
  assert.ok(!timeout.message.includes('30 seconds'));

  const tls = describeError(
    new ProviderError('Could not verify the TLS certificate for OpenAI at api.openai.com (DEPTH_ZERO_SELF_SIGNED_CERT).', {
      kind: 'network',
      hint: 'Check your network or proxy, or use a valid HTTPS endpoint. Do not turn off certificate checks.',
      provider: 'OpenAI',
    }),
  );
  assert.match(tls.message, /TLS certificate for OpenAI/i);
  assert.match(tls.message, /Do not turn off certificate checks/i);
  assert.doesNotMatch(tls.message, /\bECONNREFUSED\b|DEPTH_ZERO/);
});

test('rate limit errors say what happened and what to do next without raw status codes', () => {
  const error = buildHttpError('OpenAI', 429, 'Rate limit reached for requests');
  assert.equal(error.kind, 'rate_limit');
  const info = describeError(error);
  const text = formatErrorText(info);

  assert.match(info.message, /rate limiting requests/i);
  assert.match(info.message, /Wait a moment and try again/);
  assert.match(info.message, /quota or billing/);
  assert.ok(!text.includes('429'));
  assert.ok(!text.includes('rate_limit_exceeded'));
  assert.ok(!text.includes('\n'));
});

test('Ollama not running gives the local start command in one plain message', () => {
  const info = describeError(
    new ProviderError('Ollama is not running at http://localhost:11434.', {
      kind: 'not_running',
      hint: 'Install it from https://ollama.com/download if needed, start it with `ollama serve`, then try again.',
    }),
  );

  assert.match(info.message, /Ollama is not running at http:\/\/localhost:11434\./);
  assert.match(info.message, /ollama serve/);
  assert.match(info.message, /try again/i);
});

test('Ollama missing models keep the model name and the pull command', () => {
  const info = describeError(
    new ProviderError('Ollama does not have the model "nope".', {
      kind: 'missing_model',
      hint: 'Install it first: ollama pull nope',
    }),
  );

  assert.match(info.message, /Ollama does not have the model "nope"\./);
  assert.match(info.message, /ollama pull nope/);
});

test('cost cap reached errors tell the user how to raise or clear the cap', () => {
  const info = describeError(new KeyhushError('Cost cap reached.'));
  const text = formatErrorText(info);

  assert.match(info.message, /cost cap/i);
  assert.match(info.message, /\/cost cap <amount>/);
  assert.match(info.message, /\/cost cap off/);
  assert.match(info.message, /try again/i);
  assert.ok(!text.includes('\n'));

  const fromError = describeError(new Error('Spend cap reached for OpenAI'));
  assert.match(fromError.message, /spend cap/i);
  assert.match(fromError.message, /\/cost cap/);
});

test('raw provider JSON is replaced with a readable sentence, a next step, and no raw codes or keys', () => {
  const raw = fakeOpenAIKey();
  new Secret(raw);
  const payload = JSON.stringify({
    error: {
      message: `Incorrect API key provided: ${raw}. Check your key.`,
      type: 'invalid_request_error',
      code: 'invalid_api_key',
    },
  });
  const info = describeError(new Error(payload));
  const text = formatErrorText(info);

  assert.match(info.message, /refused the API key/i);
  assert.match(info.message, /keyhush init/);
  assert.ok(!text.includes(raw));
  assert.ok(!text.includes('sk-...4f2a') || !text.includes(raw));
  assert.ok(!text.includes('{'));
  assert.ok(!text.includes('}'));
  assert.ok(!text.includes('invalid_request_error'));
  assert.ok(!text.includes('invalid_api_key'));
  assert.ok(!text.includes('\n'));

  const codeOnly = describeError({ code: 'model_not_found', message: 'model_not_found' });
  assert.match(codeOnly.message, /model/i);
  assert.match(codeOnly.message, /\/models/);
  assert.ok(!codeOnly.message.includes('model_not_found'));
  assert.ok(!codeOnly.message.includes('{'));
});

test('stack traces, HTML responses and ANSI escapes never reach user-facing error text', () => {
  const withStack = new Error('Database failed\n    at query (/app/db.ts:10:5)\n    at main (/app/index.ts:2:1)');
  const stackInfo = describeError(withStack);
  assert.match(stackInfo.message, /Database failed/);
  assert.match(stackInfo.message, /Try again/);
  assert.ok(!stackInfo.message.includes('at query'));
  assert.ok(!stackInfo.message.includes('/app/db.ts'));
  assert.ok(!stackInfo.message.includes('\n'));

  const htmlInfo = describeError(
    new Error('<!DOCTYPE html><html><body><h1>502 Bad Gateway</h1><p>Try later</p></body></html>'),
  );
  assert.match(htmlInfo.message, /could not read/i);
  assert.match(htmlInfo.message, /Try again/);
  assert.ok(!htmlInfo.message.includes('<'));
  assert.ok(!htmlInfo.message.includes('DOCTYPE'));
  assert.ok(!htmlInfo.message.includes('html'));

  const ansiInfo = describeError(new Error('\u001b[31mboom\u001b[0m'));
  assert.match(ansiInfo.message, /boom/);
  assert.match(ansiInfo.message, /Try again/);
  assert.ok(!ansiInfo.message.includes('\x1b'));
});

test('formatErrorText joins message and hint once on one line without duplicates', () => {
  const duplicate = formatErrorText({
    message: 'No API key found for OpenAI. Run `keyhush init` to save one.',
    hint: 'Run `keyhush init` to save one.',
  });
  assert.equal(duplicate, 'No API key found for OpenAI. Run `keyhush init` to save one.');

  const joined = formatErrorText({
    message: 'Line one.\nLine two.',
    hint: 'Do the\nnext step.',
  });
  assert.equal(joined, 'Line one. Line two. Do the next step.');
  assert.ok(!joined.includes('\n'));
});
