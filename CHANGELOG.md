# Changelog

All notable changes to keyhush are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-16

First public release.

### Added

- Terminal chat CLI (`keyhush`) with streamed replies and in-memory multi-turn conversation history.
- Chat commands: `/help`, `/model [id]`, `/models [all]`, `/provider [name]`, `/status`, `/clear`, and `/exit` (alias `/quit`).
- Guided setup wizard (`keyhush init`, alias `keyhush login`): choose a provider, paste a key with echo turned off, pick a model, save. First run of `keyhush` in a terminal starts setup when no config exists.
- Providers:
  - OpenAI (Chat Completions API, default model `gpt-6-luna`; paid, no free tier verified).
  - Anthropic (Messages API, default model `claude-haiku-5-5`; paid, no free tier).
  - Google Gemini (`streamGenerateContent` with SSE, default model `gemini-3.5-flash-lite`; free tier available).
  - Groq (OpenAI-compatible API, default model `openai/gpt-oss-120b`; free plan with limits).
  - OpenRouter (OpenAI-compatible chat; free models listed first, default `openrouter/free`; public model catalog).
  - Ollama at `http://localhost:11434` (no key; detects whether it is running, lists installed models, streams NDJSON).
  - Custom OpenAI-compatible base URL (HTTPS, or HTTP on loopback; key optional; validated base URL).
- `keyhush logout [provider]` (alias `forget`) removes saved keys from the keychain and fallback file.
- `keyhush --version` and `keyhush --help`.
- Per-provider saved models, so switching providers keeps each model choice.
- Piped input mode with clear errors and no interactive prompts.
- `Ctrl+C` stops a streaming reply and discards the partial turn; `Ctrl+C` at idle or `Ctrl+D` exits.
- Provider model listing with `/models`; OpenRouter shows free models only by default and all models with `/models all`.

### Security

- API keys are stored in the OS keychain via `@napi-rs/keyring` (service `keyhush`, account = provider ID). If the keychain is unavailable, keyhush falls back to `credentials.json` in the OS config folder with mode `0600` (Windows: current-user-only ACL). A locked or denied keychain is an error and never falls back to a file. Stale fallback copies are removed after a successful keychain save.
- Keys resolve in this order: provider-specific env var, OS keychain, fallback file. Namespaced variables (`KEYHUSH_<PROVIDER>_API_KEY`) win over standard ones. Custom endpoints use only `KEYHUSH_CUSTOM_API_KEY`.
- Config and credential files must be regular files. Symlinks are refused. Config writes are atomic and owner-only. Fallback file permissions are reset to `0600` before reading.
- Repo guard: keyhush refuses to keep config inside the current Git repository, the package folder, or the Git repository containing the package folder, including paths reached through symlinks.
- `Secret` wrapper masks keys in strings, templates, JSON and `inspect`. Setup, banners, `/status`, `/provider`, errors and crash handlers show masked keys only (for example, `sk-...4f2a`).
- `redactText` removes loaded secrets (raw, URL-encoded and base64 forms) and common token shapes from error text. Provider error details are cleaned and shortened; request headers and raw network errors are not displayed.
- All provider requests use `redirect: 'manual'` and reject redirects, so keys stay on the selected host. No proxy agent is configured. Gemini sends its key in `x-goog-api-key`, not in a URL. Ollama never receives an `Authorization` header. OpenRouter's model catalog is fetched without the key.
- Custom base URLs must be HTTPS, or HTTP only for `localhost`, `127.0.0.1` or `[::1]`; embedded credentials, queries and fragments are rejected.
- Conversations are kept in memory only. No telemetry, analytics, crash reporting, update checks, proxies or keyhush servers.
- `.gitignore` blocks common secret files. `scripts/scan-secrets.mjs` scans the working tree or outgoing commits for secret patterns without printing matched values. A pre-push hook (`.githooks/pre-push`, installed with `npm run hooks:install`) and the CI workflow run the scanner.
- `SECURITY.md` documents private reporting, design notes, known limits and scope.

### Documentation

- README with quick start, text demo, commands, provider table, custom endpoint rules, storage model, privacy details, verification notes and development setup.
- Security policy, contribution guide, changelog, bug and feature issue forms.

### Notes

- Endpoints, request shapes, default model IDs and free-tier labels follow official provider documentation checked on 2026-12-16. They have not been exercised against live provider accounts in this release's test suite. Tests use fake keys and mocked HTTP transports; a local pseudo-terminal smoke test used a local mock server.
- Not published to npm by this change. The repository owner must run `npm publish` after logging in.
