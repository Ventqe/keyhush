# keyhush

**Private, bring-your-own-key AI chat for your terminal.**

[![CI](https://github.com/Ventqe/keyhush/actions/workflows/ci.yml/badge.svg)](https://github.com/Ventqe/keyhush/actions/workflows/ci.yml)

keyhush is a small open source chat CLI. Pick a provider, paste a key once, and chat in your terminal. Keys go to your OS keychain. Nothing is sent anywhere except the provider you choose. No telemetry, no analytics, no proxy, no account.

- **Bring your own key, or bring none.** OpenAI, Anthropic, Google Gemini, Groq, OpenRouter, a local Ollama model, or any OpenAI-compatible endpoint.
- **Keys stay out of your project.** Keys live in your OS keychain, or in an owner-only fallback file when no keychain is available. keyhush refuses to keep config inside a Git repo.
- **Keys stay out of your output.** Setup, `/status`, errors and crashes show a masked key only, such as `sk-...4f2a`.
- **Small surface.** TypeScript ESM for Node.js 20.3+, one runtime dependency (`@napi-rs/keyring`), no framework.

## Install

Requires Node.js 20.3 or newer.

```bash
npm install -g keyhush
# or run it without installing:
npx keyhush
```

> **Release status:** v0.1.0 is not on npm yet. Until the owner publishes it, run it straight from GitHub: `npx github:Ventqe/keyhush` (needs Git; npm builds it on first run). `npx keyhush` works after `npm publish`.

## Quick start

```bash
keyhush init     # guided setup (alias: keyhush login)
keyhush          # start chatting
```

`init` asks you to choose a provider, paste a key with echo turned off, and choose a model. The key is saved to your OS keychain when possible. If you run `keyhush` in a terminal with no config yet, setup starts automatically. In a pipe, it stops and tells you to run `keyhush init`.

## Demo

Real text capture from keyhush v0.1.0 in a pseudo-terminal with `NO_COLOR=1`, against a local mock OpenAI-compatible server. The port, the temp folder path and the input line-redraw codes are shortened or removed for readability. The key was an ephemeral test key. A mock server produced the replies, so this shows the UI flow, not a real model.

```text
$ keyhush init
keyhush setup
A key is saved in your OS keychain when available. It is never written into this project.

Choose a provider:
  ❯ 1) OpenAI  key required · paid API
    2) Anthropic  key required · paid API (no free tier)
    3) Google Gemini  key required · free tier available
    4) Groq  key required · free plan with limits
    5) OpenRouter  key required · free models available
    6) Ollama (local)  no key · runs on your computer
    7) Custom endpoint  OpenAI-compatible URL · key optional
Select 1-7 [1]: 7
Base URL (OpenAI-compatible, usually ends in /v1): http://127.0.0.1:<port>/v1
Paste an API key (hidden, press Enter to skip if the endpoint needs none): ***********************
Found 2 models at 127.0.0.1:<port>.
Choose a model:
  ❯ 1) mock-model
    2) mock-model-2
    3) Type another model ID
Select 1-3 [1]:
Setup complete.
  provider  Custom endpoint
  endpoint  http://127.0.0.1:<port>/v1
  model     mock-model
  key       ...wxyz (owner-only file fallback)

Run `keyhush` to start chatting.

$ keyhush

  keyhush v0.1.0  · private terminal AI

  provider  Custom endpoint
  model     mock-model
  key       ...wxyz (owner-only file fallback)
  help      /help  ·  exit  /exit

you › Hello keyhush
ai › Mock reply to: Hello keyhush

you › /models
Fetching models from Custom endpoint ...
Custom endpoint models (2):
  mock-model
  mock-model-2
Use /model <id> to set a model.
you › /status
Status
  provider  Custom endpoint
  model     mock-model
  key       ...wxyz (owner-only file fallback)
  endpoint  http://127.0.0.1:<port>/v1
  history   2 messages (1 turns)
you › /model mock-model-2
Model set to mock-model-2 (Custom endpoint). History kept.
you › Second question
ai › Mock reply to: Second question

you › /status
Status
  provider  Custom endpoint
  model     mock-model-2
  key       ...wxyz (owner-only file fallback)
  endpoint  http://127.0.0.1:<port>/v1
  history   4 messages (2 turns)
you › /clear
Conversation cleared.
you › /exit
```

In this run the sandbox had no OS keychain, so keyhush used the owner-only fallback file and said so.

## Commands

Inside chat:

| Command | What it does |
| --- | --- |
| `/help` | Show the command list |
| `/model [id]` | Show the current model, or set one for this provider. The model is remembered per provider |
| `/models [all]` | List models. OpenRouter shows free models by default; `/models all` shows paid ones too. Ollama lists installed local models |
| `/provider [name]` | List providers and their saved state, or switch provider. Conversation history is kept |
| `/status` | Show provider, model, masked key and its source, endpoint, and history size. For Ollama, also show whether it is running |
| `/clear` | Clear the conversation |
| `/exit`, `/quit` | Quit |

- `Ctrl+C` while a reply is streaming stops the reply and discards the partial turn. `Ctrl+C` at the prompt or `Ctrl+D` exits.
- A turn is added to history only after the reply completes. A failed or stopped turn is not kept.
- Piped input works too: `printf 'Explain rust ownership\n/exit\n' | keyhush`. User lines are echoed in piped mode.

From the shell:

| Command | What it does |
| --- | --- |
| `keyhush`, `keyhush chat` | Start chatting. In a terminal with no config, setup starts first |
| `keyhush init`, `keyhush login` | Guided setup: provider, hidden key input, model |
| `keyhush logout [provider]`, `keyhush forget [provider]` | Remove a saved key from the OS keychain and the fallback file. Default is the active provider. It does not unset environment variables; it names any variable that is still set |
| `keyhush --version` | Print the version |
| `keyhush --help` | Print help |

If no API key is found for a provider, `init` and `chat` tell you which environment variable to set.

## Providers

Default model IDs, endpoints and access labels follow official provider documentation checked on **2026-12-16**. Providers change models, prices and limits often. Use `/models` to see what your key can access today, and read the linked docs before you rely on a free tier.

| Provider | Key and plan | Default model | Standard env var | Official docs |
| --- | --- | --- | --- | --- |
| OpenAI | Key required. Paid API. No free tier verified. | `gpt-6-luna` | `OPENAI_API_KEY` | [Models](https://developers.openai.com/api/docs/models) |
| Anthropic | Key required. Paid API. No free tier. | `claude-haiku-5-5` | `ANTHROPIC_API_KEY` | [Claude models](https://platform.claude.com/docs/en/models/haiku-5-5/overview) |
| Google Gemini | Key required. Free tier available. On the free tier, content may be used to improve Google products. | `gemini-3.5-flash-lite` | `GEMINI_API_KEY` | [Text generation](https://ai.google.dev/gemini-api/docs/text-generation?generate-content=true) |
| Groq | Key required. Free plan with rate limits. | `openai/gpt-oss-120b` | `GROQ_API_KEY` | [Models](https://console.groq.com/docs/models) |
| OpenRouter | Key required. Free models available, with rate limits. | `openrouter/free` | `OPENROUTER_API_KEY` | [Models API](https://openrouter.ai/docs/api_reference/models) |
| Ollama (local) | No key. Runs on your computer at `http://localhost:11434`. | A model you pulled, for example `gemma4` | none | [Ollama API](https://docs.ollama.com/api/chat) |
| Custom endpoint | Key optional. Any OpenAI-compatible endpoint. HTTPS only, except HTTP on loopback. | Any model the endpoint lists or you type | `KEYHUSH_CUSTOM_API_KEY` | [Custom endpoints](#custom-endpoints) |

How keys and defaults are resolved:

- Every cloud provider checks `KEYHUSH_<PROVIDER>_API_KEY` first (for example `KEYHUSH_GROQ_API_KEY`), then the standard env var in the table. A small set of aliases works in commands: `google` → `gemini`, `claude` → `anthropic`, `local` → `ollama`, `openai-compatible` → `custom`.
- Custom endpoints check only `KEYHUSH_CUSTOM_API_KEY`. They never borrow `OPENAI_API_KEY` or another provider's variable.
- OpenRouter's model catalog is public. keyhush fetches it without your key; the key is sent only for chat. A model counts as free only when its prompt, completion and request prices are all zero.
- Groq's setup lists models with your key and hides non-chat entries such as Whisper, TTS and prompt guard. Other providers list models with `/models` or let you type a model ID.
- Ollama needs no key. keyhush checks `GET /api/version`, lists installed models with `GET /api/tags`, and streams replies from `POST /api/chat`. It never sends an `Authorization` header to Ollama. If Ollama is not running, keyhush says so and tells you to start `ollama serve`.
- If a key is removed or missing, `/provider <name>` may still switch; it warns that no key was found. The next message then stops with a clear error before any network request.

## Custom endpoints

Choose **Custom endpoint** in `keyhush init` and enter a base URL such as `https://api.example.com/v1` or `http://127.0.0.1:1234/v1`.

- HTTPS is required. Plain `http://` is allowed only for `localhost`, `127.0.0.1`, and `[::1]`.
- A URL with a username, password, `?query` or `#fragment` is rejected.
- keyhush calls `<base>/chat/completions` with `stream: true` and lists models from `<base>/models`.
- The key is optional. If you provide one, keyhush sends it as `Authorization: Bearer <key>` only to that base URL. If you skip the key, no `Authorization` header is sent.
- `KEYHUSH_CUSTOM_API_KEY` overrides a saved custom key. No other env var is used for custom endpoints.
- If model listing fails, setup asks you to type a model ID. Common OpenAI-compatible servers expose `/v1` as their base.

## How keys are stored and protected

### Lookup order

1. **Environment variable.** `KEYHUSH_<PROVIDER>_API_KEY`, then the standard variable for that provider. For custom endpoints, only `KEYHUSH_CUSTOM_API_KEY`. An env var wins over a saved key.
2. **OS keychain**, via `@napi-rs/keyring`. Service name `keyhush`, account name = provider ID. On Linux, keyhush uses the Secret Service store (gnome-keyring, KWallet, KeePassXC).
3. **Owner-only fallback file**, only when the keychain is unavailable.

What "unavailable" means:

- The keychain library is missing, or no keychain store exists on this system: keyhush falls back to the file and says so.
- The keychain exists but is locked or denies access: keyhush stops with an error. It does **not** fall back to the file.
- Once a key is saved to the keychain, any stale copy in the fallback file is removed, so a key is not kept in two places.

### Files and permissions

| Item | Where |
| --- | --- |
| Config folder (Linux) | `~/.config/keyhush` or `$XDG_CONFIG_HOME/keyhush` |
| Config folder (macOS) | `~/Library/Application Support/keyhush` |
| Config folder (Windows) | `%APPDATA%\keyhush` |
| Override | `KEYHUSH_CONFIG_DIR` |
| Config | `config.json` in the config folder, mode `0600`, folder mode `0700` |
| Fallback keys | `credentials.json` in the config folder, mode `0600` (on Windows, an ACL that grants only the current user) |

- `config.json` holds only `version`, `provider`, the last model for each provider, and an optional `customBaseUrl`. It never holds keys, tokens or transcripts.
- The fallback file is plaintext. It exists only for systems without a working keychain (common on headless Linux, containers, SSH sessions and some remote desktops). Prefer an env var on shared machines, or unlock or install a Secret Service provider.
- keyhush refuses a config folder inside the current Git repository, inside the keyhush package folder, or inside the Git repository that contains the package folder. It checks the plain path and the resolved real path, so a symlink that points into a repo is refused too.
- `config.json` and `credentials.json` must be regular files. Symlinks and folders are refused. Permissions are reset to owner-only before the fallback file is read.
- Writes are atomic: a temporary file is created with owner-only permissions, synced, then renamed into place.

### Environment variables

Environment variables are convenient for CI and temporary sessions. They are visible to other processes that run as your user, and exports may be kept in shell history. keyhush never writes env vars to disk. `keyhush logout` removes saved keys; it cannot unset an env var, and it prints a note when one overrides the saved key.

## Privacy

**There is no keyhush server.** keyhush has no account system, no telemetry, no analytics, no crash reporting, no update checks, no ads, and no proxy configuration. Requests go directly from your machine to the endpoint of the provider you selected.

What leaves your machine:

| Action | Destination | What is sent |
| --- | --- | --- |
| Send a chat message | The selected cloud provider's API endpoint | Your provider key in an auth header, the model ID, and the conversation so far |
| Send a local chat message | `http://localhost:11434` (Ollama) | The model ID and the conversation. No key and no auth header |
| Send a custom-endpoint chat message | The HTTPS base URL you configured | The model ID, conversation, and the key if you saved one |
| `/models` or setup model picker | The selected provider | A model-list request (with your key, except OpenRouter's public catalog and Ollama) |
| Setup with Ollama | `http://localhost:11434/api/version` | A local version check |
| Setup with custom endpoint | The base URL you typed | `GET <base>/models` (with the key if you saved one) |

- **Conversation history stays in memory** for the session. It is sent to the provider with each message so the model has context. It is not written to disk. keyhush does not write transcripts or log files.
- **Provider handling is up to the provider.** Messages you send are processed under that provider's terms, retention policy and account settings. Gemini's free tier may use content to improve Google products (checked 2026-12-16); paid tiers and other providers differ, so check their docs. Ollama stays on your machine. A custom endpoint is run by whoever you point it at.
- **Do not paste secrets into chat.** Prompts are sent to the provider and are not redacted. keyhush protects API keys from accidental display; it does not scan your messages for sensitive content.
- **Redirects are refused.** Every provider request uses `redirect: 'manual'`, and any 3xx response is blocked so a key cannot follow a redirect to another host.
- **Keys stay with their provider.** The key is sent only to the endpoint of the selected provider: OpenAI keys to OpenAI, Groq keys to Groq, OpenRouter keys to OpenRouter for chat only, and so on. Gemini sends its key in the `x-goog-api-key` header, not in a URL. Ollama never gets an auth header. Custom endpoints get only the key saved for `custom` or `KEYHUSH_CUSTOM_API_KEY`.

## Security

- Keys are masked in setup, banners, `/status`, `/provider`, errors and crash output. A `Secret` wrapper masks itself in strings, templates, JSON and `inspect`. Error text passes through a redactor that removes loaded keys (raw, URL-encoded and base64 forms) and common token shapes before display.
- Provider error bodies are cleaned and shortened before display; request headers and raw network errors are never shown. The CLI crash handlers print only redacted text.
- keyhush refuses config inside a project or repo, refuses symlinked config files, and uses atomic owner-only writes.
- `.gitignore` blocks `.env*`, `.npmrc`, `credentials.json`, `secrets.json`, `.keyhush/`, `*.key`, `*.pem`, `*.p12` and similar files.
- `npm run scan:secrets` scans the working tree (tracked and untracked, non-ignored files) for common key and token shapes. With `--revs`, it scans commits that are about to be pushed. It reports only the path, line and rule, never the matched text. The pre-push hook (`.githooks/pre-push`) runs it for outgoing commits; `npm run hooks:install` enables the hook in your clone. CI runs the scan on every push and pull request.
- Tests use fake keys built at runtime and mocked HTTP transports. No real provider key is stored in this repository.

Please report security problems privately. Read [SECURITY.md](SECURITY.md) for the reporting steps, design notes, known limits and scope.

## What is verified in v0.1.0

- Automated tests cover key masking and redaction, config validation, the repo and symlink guard, key lookup order, keychain-unavailable fallback, keychain-denied behavior, owner-only file modes, custom URL validation, provider request shapes and stream parsing with mocked HTTP, redirect blocking, error sanitization, and the chat loop including `/model`, `/provider`, `/models`, `/status`, `/clear`, `/exit` and `Ctrl+C` during streaming.
- A manual pseudo-terminal smoke test ran the built CLI against a local mock OpenAI-compatible server. It checked hidden key input, the fallback file (`0600` file and `0700` folder on Linux), streamed replies, multi-turn history, `/models`, `/status`, `/model`, `/clear`, `/exit`, piped mode, and that the fake key never appeared in output.
- Not exercised live in this repository: real API calls to OpenAI, Anthropic, Gemini, Groq or OpenRouter; a real OS keychain on macOS, Windows or a Linux desktop; Windows ACLs; and a live Ollama server. Those paths follow official docs and are covered by tests with fakes. Please report anything that does not match the real service.

## Development

Requires Node.js 20.3 or newer and Git.

```bash
npm ci                 # install from the lockfile
npm run hooks:install  # optional: run the secret scan before every git push in this clone
npm run check          # typecheck + tests + secret scan + build
```

Useful scripts:

| Script | What it does |
| --- | --- |
| `npm test` | Run the test suite with the Node test runner and `tsx` |
| `npm run typecheck` | Strict TypeScript check for source and tests |
| `npm run build` | Compile `src/` to `dist/` |
| `npm run scan:secrets` | Scan the working tree for secrets |
| `npm run scan:secrets -- --revs main..HEAD` | Scan commits added on your branch |
| `npm run hooks:install` | Set this clone's `core.hooksPath` to `.githooks` so the pre-push hook runs |
| `npm run check` | Run typecheck, tests, secret scan, then build |

Source layout:

```text
src/cli.ts               entry point and crash handlers
src/app.ts               command routing (chat, init, logout, help, version)
src/commands/            chat session and guided setup wizard
src/config/              config, paths and repo guard, key store and keychain backend
src/providers/           provider catalog, HTTP/SSE/NDJSON handling, provider adapters
src/security/            masking, Secret wrapper, redaction
src/ui/                  terminal prompts, line input, colors
test/                    unit tests with fake keys and mocked HTTP
scripts/                 test runner, secret scanner, hook installer
.githooks/pre-push       pre-push secret scan
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request. Security first: no real keys, no telemetry, no proxies, and keep dependencies minimal.

## License

[MIT](LICENSE) © 2026 Ventqe. keyhush is not affiliated with OpenAI, Anthropic, Google, Groq, OpenRouter or Ollama.
