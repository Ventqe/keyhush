# Contributing to keyhush

Thanks for helping. keyhush is small on purpose: security and privacy come first.

## Ground rules

- **Never commit a real key, token or credential.** Use fake keys built at runtime, and masked examples such as `sk-...4f2a` in docs. The pre-push scan and CI secret scan will block pushes that look like they contain a key.
- **No telemetry, analytics, crash reporting, update checks, proxies or keyhush servers.** This is a hard rule, not a preference.
- **Keys stay out of the project.** A key may only go to the provider it belongs to. Do not add a path that reads another provider's env var or sends a key to a new host without a security review.
- **Keep dependencies minimal.** `@napi-rs/keyring` is the only runtime dependency. Open an issue before you propose another runtime dependency; justify why it is needed and how it is maintained.
- **No invented endpoints or models.** Provider changes must cite official provider docs and the date they were checked. Do not guess model IDs, headers, request shapes or free-tier rules.
- **Tests for behavior changes.** Add or update tests for config, key masking, key storage, provider selection, URL validation, request building, stream parsing and error redaction. A bug fix should include a test that would have failed before the fix.
- **Write plain English.** Short sentences, active voice, no unexplained jargon. This helps users who read English as a second language.

## Set up

You need Node.js 20.3 or newer and Git.

```bash
git clone https://github.com/Ventqe/keyhush.git
cd keyhush
npm ci
npm run hooks:install   # optional but recommended: pre-push secret scan for your clone
npm run check           # typecheck + tests + secret scan + build
```

`npm run hooks:install` sets `core.hooksPath` to `.githooks` in your clone's local Git config. The hook runs `node scripts/scan-secrets.mjs --revs ...` on commits that are about to be pushed. Do not bypass it with `--no-verify`.

Useful scripts:

| Script | Purpose |
| --- | --- |
| `npm test` | Node test runner with `tsx`, runs `test/*.test.ts` |
| `npm run typecheck` | Strict TypeScript check for `src/` and `test/` |
| `npm run build` | Compile `src/` to `dist/` |
| `npm run scan:secrets` | Scan the working tree for secrets |
| `npm run scan:secrets -- --revs main..HEAD` | Scan commits on your branch |
| `npm run check` | Typecheck, tests, secret scan, then build |

## Where things live

| Path | Area |
| --- | --- |
| `src/cli.ts`, `src/app.ts` | Entry point, crash handlers, command routing |
| `src/commands/init.ts` | Guided setup wizard |
| `src/commands/chat.ts` | Chat session and slash commands |
| `src/commands/serve.ts` | `keyhush serve` command, options, startup banner and LAN warning |
| `src/serve/` | Phone web server, pairing and sessions, built-in QR code, page assets |
| `src/config/config.ts` | Config shape, validation, per-provider models |
| `src/config/paths.ts` | OS config folders and the repo/symlink guard |
| `src/config/safe-fs.ts` | Owner-only atomic file writes and permission checks |
| `src/config/key-store.ts` | Key lookup order, keychain backend, fallback file |
| `src/providers/catalog.ts` | Provider metadata, defaults, env vars, custom URL rules |
| `src/providers/http.ts` | The one HTTP path: redirects blocked, errors classified and sanitized |
| `src/providers/stream.ts` | SSE and NDJSON readers |
| `src/providers/*.ts` | Provider adapters |
| `src/security/secrets.ts` | `maskKey`, `Secret`, `redactText` |
| `src/ui/` | Terminal prompts, hidden input, line input, colors |
| `scripts/scan-secrets.mjs` | Zero-dependency secret scanner |
| `test/` | Unit tests with fake keys and mocked HTTP |

## Types of changes

### Fixing a bug

1. Describe what you saw and what you expected.
2. Add a test that fails before the fix, using fake keys or a mock transport.
3. Keep the fix focused. Do not mix refactors into a bug fix.
4. Run `npm run check`.

### Adding or changing a provider

1. Cite the official docs for the endpoint, auth header, streaming format, model list endpoint and default model, with the date checked.
2. Update `src/providers/catalog.ts` for label, access text, env vars, default model, base URL, docs link and keys URL.
3. Add or update the adapter. Use `sendFetch` from `src/providers/http.ts` so redirects stay blocked and errors stay sanitized. Never call global `fetch` directly in an adapter.
4. Use only that provider's env vars. Custom endpoints stay limited to `KEYHUSH_CUSTOM_API_KEY`.
5. Add tests with a mock `fetch`: URL, method, auth header, no key in URL or body, streaming deltas, error redaction, model parsing and non-chat filtering.
6. Make sure keys never appear in messages, hints or thrown errors. Provider errors should be `ProviderError` (the constructor redacts text).
7. If you change a default model or free-tier label, update the README provider table and `CHANGELOG.md` with the date checked.

### Changing the UI

- Keep the prompt text plain and short. Add commands to `/help`.
- Use `describeError` or `redactText` for anything derived from an error or external text. Do not write raw errors to the terminal.
- Keep non-TTY (piped) mode working. Prompting must require a TTY and must never echo a secret.
- Check `NO_COLOR=1` and `TERM=dumb` output. Colors are optional; information must not depend on them.

### Documentation

- Do not claim a provider, model or free tier that you have not checked in official docs. Include the date checked.
- Do not show complete API keys, even fake ones that look real. Use masked forms or placeholders such as `<your-key>`.
- Describe what was tested and what was not. Do not claim live verification you did not do.
- Update `CHANGELOG.md` under `## [Unreleased]` for user-visible changes.

## Pull requests

- Branch from `main`, keep each pull request focused, and describe the security impact.
- Run `npm run check` before you push. The pre-push hook and CI run the secret scan again.
- Link related issues. For security reports, do not open a public pull request; follow [SECURITY.md](SECURITY.md).
- Do not commit `dist/`, `node_modules/`, `.env*`, `credentials.json`, `config.json`, `*.tgz` or logs. They are ignored or refused on purpose.
- By contributing, you agree that your contributions are licensed under the MIT License.

## Reporting security issues

Do not open a public issue. Read [SECURITY.md](SECURITY.md) and use GitHub private vulnerability reporting. Revoke any key that may have leaked before you report it.
