# Changelog

All notable changes to keyhush are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- One-line installers for people without Node.js: `install.ps1` on Windows and `install.sh` on macOS and Linux. Each gets a private Node.js LTS copy in the user folder only when Node.js 20.3+ is missing, downloads keyhush (`main` by default, or a tag with `-Ref` on Windows), installs dependencies and starts keyhush. README Quick start shows both commands and keeps `npx` for people who already have Node.js.
- Installable keyhush phone app: a web app manifest, hush mascot icons (192, 512 and Apple touch icon 180), theme colour `#143c3f`, full-screen standalone launch from Add to Home Screen, safe-area padding, and a service worker that caches the app shell. On iPhone, open the LAN address in Safari, tap Share, then Add to Home Screen. A clear **Can't reach your computer** screen with **Try again** appears when the PC is off, `keyhush serve` is stopped, or the Wi-Fi drops. Service workers need a secure context (HTTPS or `localhost`); plain LAN HTTP still shows the reachability screen on an open page, while a cold offline launch needs HTTPS (for example Tailscale Serve or an HTTPS reverse proxy).
- Phone chat feel: streamed safe markdown replies (headings, lists, inline code and fenced code blocks with a **Copy** button), smooth auto-scroll with jump-to-latest, multi-line input that stays above the phone keyboard, send and stop buttons, a **New chat** button, a tidy help sheet with the phone commands, and a provider/model settings sheet. The phone keeps the hush mascot and the site palette (dark teal `#143c3f`, bright teal `#2bb3a3`, aqua `#9ff5e6`, gold `#e0b04a`, cream `#f7f1e3`, ink `#0c1414`).
- Safe phone endpoints `GET /api/providers` and `GET /api/models?provider=<id>&all=1`, both session-authenticated. They return provider and model metadata and a boolean key status only; they never return an API key or a masked key.
- Phone accessibility: labelled buttons and inputs, visible keyboard focus, good contrast, screen-reader live regions, reduced-motion support, 44 px touch targets, and layouts checked from 390 px phone width up to desktop width.
- Phone tests with fake keys and a mocked provider for the safe provider/model endpoints (auth, redaction, no keys), pairing rate limiting, static asset content types and cache headers, the manifest, icons, service worker and markdown renderer, plus browser checks at a 390 px viewport and desktop width and DOM-harness checks for wrong-code, session-expiry, unpair and offline/retry flows.
- `/image off` (aliases `clear`, `remove`, `none`) removes an attached image without clearing the conversation. `/models <filter>` filters the model list. `keyhush -- "<prompt>"` ends option parsing so prompts starting with `-` or looking like commands are sent as prompts. Setup prints a `Get a key here:` link before the hidden key prompt, and README provider rows link to official key pages.
- Provider cost tracking is per `(provider, currency)`: spend caps and remaining checks use that provider's spend, while `/cost` keeps the session-wide currency total. Stopped and failed calls with usage or partial text are counted too using the estimate fallback, and `/cost` says so.

### Changed

- Pairing and session flow on the phone: pairing attempts are rate limited per client IP (20 attempts per 5 minutes, HTTP 429 with `Retry-After`), wrong-code errors are clear, and an expired 12-hour session shows a **Pair again** path that explains how to get a new code from the PC. Missing key, model not found, session expired and computer offline errors appear in plain English.
- Phone assets are served with correct content types and cache headers; the phone page keeps no secrets in logs or HTML and renders all model output as safe text and DOM nodes.
- README provider table now has official key links for every cloud provider, including the v0.6.1 providers. Documented `/image off` and its aliases, image history stripping for non-vision providers, the `--` end-of-options separator, the 1 MiB stdin cap, prompt-length pricing tiers, corrected prices and `KEYHUSH.md` symlink refusal. `docs/` and `ROADMAP.md` are unchanged by this branch.

### Security

- `keyhush serve` keeps the one-use 5-minute pairing code, a per-client cooldown after 5 wrong tries, SHA-256-only session token storage on the PC, and the `HttpOnly`, `SameSite=Strict` session cookie, and adds pairing rate limiting. `--lan` stays explicit opt-in, keys stay on the PC, and no key or masked key is sent to the browser.

### Fixed

- `keyhush serve` no longer prints a phone QR code or a scan sentence for the default `127.0.0.1` loopback address. The QR code appears only for a non-loopback URL that a phone can reach (for example with `--lan`), and the README says phone use needs `--lan` or `--host`. The banner now says Unpair ends that phone session and prints a new code, while `Ctrl+C` stops the server.
- Pairing lockout is now per client with a 60-second cooldown instead of a permanent global lock, so one LAN client cannot lock pairing for everyone. Lockout, code expiry and Unpair rotate and print a fresh pairing code without restarting the server. A lost pairing response can be retried by the same phone for 15 seconds, revoking the earlier token and issuing a fresh one.
- One phone session can run only one chat or command at a time. The session reserves its busy flag before any await, returns HTTP 409 for a second concurrent chat or command, and releases the lock in `finally`. Unpair also cancels an in-flight chat or command so it cannot stream or save config after logout.
- Clear (**New chat**) and **Unpair this phone** ask for confirmation. On touch devices Enter adds a new line and the send button sends; the keyboard behavior is now covered by a small unit-tested helper. Expired and unpaired messages point to the fresh code printed on the PC, and the app-shell cache includes `keys.js`.
- Phone tests cover QR hiding on loopback, per-client pairing cooldown and re-arm after Unpair, expiry and lockout, lost-response retry, 409 on concurrent chat and commands, touch newline behavior, confirmations and banner copy.
- Terminal input: bracketed paste is enabled while the rounded input box is open and disabled on close. Multi-line pastes with `\r`, `\r\n` or Windows-style `\r` line breaks are inserted whole, pasted chunks are redrawn once instead of per character, and split paste markers and escape sequences across chunks are buffered. Typing during a streaming reply is held as type-ahead instead of being lost or echoed as an unsent `> draft`.
- Terminal output: the spinner keeps running until the first visible rendered text is ready and the reply label prints only when text is written (including `/compare`). `/theme` now restyles the input box and readline input, and the spinner is gated on interactive/accessibility settings rather than `/theme plain`. Markdown emphasis rules keep underscores and asterisks in identifiers, filenames, code and maths, while normal `_italic_`, `*soft*` and bold still style. Split escape sequences in hidden key prompts are handled safely.
- Writing to a closed pipe (`| head`) exits 0 quietly instead of printing a crash stack and exiting 1. Piped stdin is capped at 1 MiB with a clear error and exit code 1.
- `KEYHUSH.md` must be a regular file from `lstat`: symlinks are rejected and never read. Only 16 KB plus a few bytes are read, truncated safely on a valid UTF-8 boundary, and read errors use the shared plain error path in chat and pipe mode.
- Corrected prices checked against official provider pages on 2026-12-17: `gpt-6-luna` $0.10/$0.50 up to 272K prompt tokens then $0.20/$0.75; `claude-haiku-5-5` $0.10/$0.50 up to 100K then $0.50/$2.50; `claude-sonnet-5-5` $2/$10; `claude-opus-5-5` $4/$20; `gemini-3.5-flash-lite` $0.30/$2.50; Groq `openai/gpt-oss-120b` $0.33/$0.71 and `openai/gpt-oss-20b` $0.17/$0.36. Prompt-length tiers apply the higher rate to the whole request above the threshold. Removed nonexistent `gpt-6`, `gpt-6-mini`, `gemini-3.5-pro` and legacy `gemini-3.5-flash` rows. Added a dated price test.
- Provider streams now time out if no data arrives for too long, resetting the idle timer on each chunk and cancelling the reader with a clear timeout error. Header timeout stays separate. Replies require the provider end marker (`[DONE]`, Anthropic `message_stop`, Ollama `done`, Gemini finish reason); EOF without it is treated as interrupted. Non-normal stop reasons (`length`, `max_tokens`, content filters, blocked/refusal/safety) give clear truncated or blocked errors and non-zero pipe exit. Anthropic `max_tokens` raised to 16384 and thinking deltas are skipped safely. Cohere's v2 adapter uses the same retries, idle timeout, `message-end` end marker, `MAX_TOKENS` truncation check and `text/plain` JSON handling.
- Network resilience: retries up to twice with short backoff only before the first token, honouring `Retry-After`; TLS certificate errors have a clear certificate hint; Ollama timeouts are no longer reported as "not running"; non-SSE JSON replies sent as `text/plain` are accepted; custom base URLs strip trailing `/chat/completions` or `/models`. Billing and quota errors keep provider codes and say to add credits, raise the limit or switch provider; HTTP 402 gives a credits hint. Gemini `thoughtsTokenCount` is counted in completion tokens and `/cost`.
- Setup: fresh setup defaults to a free option (Ollama when detected, otherwise Groq), prints where to get a key, verifies keys when listing models and discards rejected keys without saving config or saying "Setup complete", and labels keys as `not checked` when no listing ran. Corrupt config no longer blocks `init` recovery or `logout <provider>`. A home folder that is a Git repo no longer blocks the default OS config folder; an explicit `KEYHUSH_CONFIG_DIR` inside a repo is still refused with a `/outside/repo` example.
- Chat: earlier images are replaced with a short text marker for providers without vision; the 400 hint mentions images; `/image off` clears an attached image, and `/compare`, `/duo` and `/swarm` refuse a pending image with a clear message and keep it attached. `/duo` uses stage-specific failure wording ("The writer reply was already sent and counted.") and saves an explicit pair only after the checker cap passes or the run succeeds. `/swarm` recomputes the merger estimate from the real merger messages. Whitespace-only replies count as empty. Reject duplicate `/compare` targets, strip quotes and reject whitespace/control characters in model IDs, fix singular/plural counts ("1 turn") and add one `/help` line for multi-line input.
- CLI routing: only the first argument can be `--version` or `--help`; arguments after `--` are sent as the prompt even if they look like commands or options.

## [0.6.1] - 2026-12-17

### Added

- More cloud providers: Perplexity, Cohere, Fireworks AI, DeepInfra, Novita AI, Hyperbolic, SambaNova, NVIDIA NIM, Alibaba Qwen (DashScope international), Z.ai (GLM), Moonshot AI (Kimi), MiniMax and SiliconFlow, with streaming chat, model listing, setup in `keyhush init` and `/provider`, `/doctor` support and `/cost` rows. Base URLs, auth headers, default models, model-list endpoints and prices were checked against official provider documentation on 2026-12-17.
  - Perplexity: `https://api.perplexity.ai/orchestrator/v1` (OpenAI-compatible Orchestrator API; older Sonar chat completions ended 2026-09-27), default `perplexity/sonar`, `KEYHUSH_PERPLEXITY_API_KEY` or `PERPLEXITY_API_KEY`, lists `/models`, pricing rows for `perplexity/sonar` and `perplexity/hydra-1-flash`.
  - Cohere: dedicated v2 Chat adapter at `https://api.cohere.com` (`POST /v2/chat`, `Authorization: Bearer`, native `content-delta` and `message-end` SSE events), default `command-a-plus-05-2026`, `KEYHUSH_COHERE_API_KEY` or `COHERE_API_KEY`, lists chat models from `GET /v1/models?endpoint=chat`. Command A+ paid per-token pricing is not published (trial keys are free; production is contact sales), so `/cost` reports unknown for it; pricing rows exist for `command-a-03-2025` and `command-r7b-12-2024`.
  - Fireworks AI: `https://api.fireworks.ai/inference/v1`, default `accounts/fireworks/models/glm-5p3-flash`, `KEYHUSH_FIREWORKS_API_KEY` or `FIREWORKS_API_KEY`, model list from the documented Gateway endpoint `GET https://api.fireworks.ai/v1/accounts/fireworks/models?filter=supports_serverless=true` (`models[]` with `name` and `displayName`), pricing rows for the default and `deepseek-v4p1-flash-1017`.
  - DeepInfra: `https://api.deepinfra.com/v1/openai`, default `deepseek-ai/DeepSeek-V4-Flash-0731`, `KEYHUSH_DEEPINFRA_API_KEY` or `DEEPINFRA_API_KEY`, pricing row $0.06/$0.18 per million tokens.
  - Novita AI: `https://api.novita.ai/openai/v1`, default `deepseek/deepseek-v4.1-flash`, `KEYHUSH_NOVITA_API_KEY` or `NOVITA_API_KEY`, pricing row $0.30/$1.20.
  - Hyperbolic: current API at `https://api.hyperbolic.ai/inference/v1` (older `api.hyperbolic.xyz` is gone), default `glm-5.3-flash`, `KEYHUSH_HYPERBOLIC_API_KEY` or `HYPERBOLIC_API_KEY`, pricing rows for `glm-5.3-flash` and `deepseek-v4.1-flash`.
  - SambaNova: `https://api.sambanova.ai/v1`, default `MiniMax-M3.1-Flash`, `KEYHUSH_SAMBANOVA_API_KEY` or `SAMBANOVA_API_KEY`, pricing rows for `MiniMax-M3.1-Flash`, `GLM-5.3` and `gpt-oss-120b`.
  - NVIDIA NIM: `https://integrate.api.nvidia.com/v1`, default `nvidia/nemotron-3-ultra-550b-a55b`, `KEYHUSH_NVIDIA_API_KEY` or `NVIDIA_API_KEY`, no `stream_options` sent, pricing rows at 0 with a note that hosted prototyping is free and production needs NVIDIA AI Enterprise.
  - Alibaba Qwen (DashScope international): `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`, default `qwen4-max`, `KEYHUSH_QWEN_API_KEY` or `DASHSCOPE_API_KEY`, model list from `GET https://dashscope-intl.aliyuncs.com/api/v1/models` (`output.models[]`), pricing rows for `qwen4-max` and `qwen3.8-max`.
  - Z.ai (GLM): `https://api.z.ai/api/paas/v4`, default `glm-5.4`, `KEYHUSH_ZAI_API_KEY` or `ZAI_API_KEY`, model list from the OpenAI-style `GET /api/paas/v4/models` endpoint (Z.ai docs do not publish a list endpoint; it answers 401 without a key), pricing rows for `glm-5.4`, `glm-5.3-flash` and `glm-5.3`.
  - Moonshot AI (Kimi): `https://api.moonshot.ai/v1`, default `kimi-k3.1-pro`, `KEYHUSH_MOONSHOT_API_KEY` or `MOONSHOT_API_KEY`, pricing rows for `kimi-k3.1-pro` and `kimi-k3`.
  - MiniMax: `https://api.minimax.io/v1` (OpenAI-compatible endpoint), default `MiniMax-M4`, `KEYHUSH_MINIMAX_API_KEY` or `MINIMAX_API_KEY`, pricing rows for `MiniMax-M4` and `MiniMax-M3.1-Flash`.
  - SiliconFlow: `https://api.siliconflow.com/v1` (international), default `deepseek-ai/DeepSeek-V4-Flash`, `KEYHUSH_SILICONFLOW_API_KEY` or `SILICONFLOW_API_KEY`, chat model list with `GET /models?sub_type=chat`, pricing rows for `DeepSeek-V4-Flash` and `DeepSeek-V4.1-Flash`.
- Skipped GitHub Models: GitHub fully retired the playground, model catalog, inference API and BYOK on 2026-07-30, so there is no GitHub-token inference endpoint to add.
- `keyhush init` provider menu: shows the nine most used cloud providers first, then **More cloud providers**, **Local models (no key)** and **Custom endpoint** submenus. Tab completion includes every provider id.
- `/provider` and `/doctor` with many providers: keys are resolved in parallel, provider checks run concurrently, `/doctor` output keeps a stable order, and `/provider` sizes columns from the widest label and shortens very long model IDs.
- Mocked-HTTP tests for every new provider (streaming chat, auth headers, request bodies, model-list parsing, Cohere v2 events, missing-key errors, key masking and usage), init menu and model selection, pricing rows, `/doctor` and `/provider` UI. Pricing tests cover unknown Cohere Command A+ pricing and NVIDIA's zero-cost prototyping rows.

### Changed

- Version bumped to 0.6.1 in `package.json`, `package-lock.json` and `src/version.ts`.
- README provider table, provider notes and environment variables updated for the new providers and the skipped GitHub Models service.
- `src/providers/cohere.ts` adds the dedicated Cohere v2 chat adapter; `src/providers/openai-compatible.ts` adds the Fireworks, Qwen and SiliconFlow model-list handling plus extra non-chat filtering. `docs/`, `ROADMAP.md` and `src/serve/` are unchanged by this release.

### Notes

- Checked on 2026-12-17 with typecheck, the full test suite, the secret scan and the build. Live API calls to the new providers were not exercised. Prices are editable estimates checked on 2026-12-17 and may change. Cohere's default model price is not published; NVIDIA hosted prototyping is free with rate limits and production needs an enterprise licence. Z.ai's model-list endpoint is not documented publicly, so `/models` and `/doctor` for Z.ai should be checked with a real key. Alibaba Qwen uses the legacy shared Singapore domain; a workspace-dedicated domain can be used through Custom endpoint.

## [0.6.0] - 2026-12-17

### Added

- More providers: DeepSeek, Mistral, xAI (Grok), Together AI, Cerebras, LM Studio and llama.cpp, with streaming chat, model listing where the provider supports it, OS keychain storage for cloud keys, and setup in `keyhush init` and `/provider`. Endpoints, auth headers, default models and prices were checked against official provider documentation on 2026-12-17.
  - DeepSeek: `https://api.deepseek.com`, default `deepseek-flash` (also `deepseek-v4-pro`), `KEYHUSH_DEEPSEEK_API_KEY` or `DEEPSEEK_API_KEY`, pricing rows for `deepseek-flash` and `deepseek-v4-pro` (peak prices; off-peak is half).
  - Mistral: `https://api.mistral.ai/v1`, default `mistral-small-latest`, `KEYHUSH_MISTRAL_API_KEY` or `MISTRAL_API_KEY`, lists chat models and skips non-chat models, pricing rows for `mistral-small-latest`, `mistral-large-latest` and `ministral-*-latest`.
  - xAI (Grok): `https://api.x.ai/v1`, default `grok-4.7`, `KEYHUSH_XAI_API_KEY` or `XAI_API_KEY`, lists chat models with aliases, short-context pricing rows for `grok-4.7`, `grok-4.6`, `grok-4.5` and `grok-4.3`.
  - Together AI: `https://api.together.ai/v1`, default `MiniMaxAI/MiniMax-M3.1-Flash`, `KEYHUSH_TOGETHER_API_KEY` or `TOGETHER_API_KEY`, lists chat models, pricing rows for common serverless models including the free `Prism-ML/Ternary-Bonsai-27B`.
  - Cerebras: `https://api.cerebras.ai/v1`, default `qwen-3.8-27b`, `KEYHUSH_CEREBRAS_API_KEY` or `CEREBRAS_API_KEY`, lists chat models, pricing rows for `qwen-3.8-27b` and `gpt-oss-120b`; other models report unknown pricing in `/cost`.
  - LM Studio (local): OpenAI-compatible at `http://localhost:1234/v1`, no key, picks the model from the running server, never sends an auth header, plain hint when the server is not running.
  - llama.cpp (local): OpenAI-compatible at `http://localhost:8080/v1` by default, no key, picks the model from the running server, never sends an auth header, plain hint when the server is not running. Recent llama.cpp builds listen on port 9931 by default; start with `--port 8080` or use Custom endpoint with `http://localhost:9931/v1`.
- First-run masked key scan: on first run and every time in `keyhush init`, keyhush checks saved keys in environment variables, the OS keychain and the owner-only fallback file for key-based providers and prints them masked (for example `sk-...4f2a`) with their source. It never prints a full key, respects screen reader mode and `NO_COLOR`, and can be skipped with `keyhush init --skip-scan`, `keyhush --skip-scan` or `KEYHUSH_SKIP_KEY_SCAN=1`. Chat shows the scan once after upgrade and remembers it as the non-secret `keyScanShown` field in `config.json`.
- `/doctor` in chat: checks keyhush version, Node.js version (20.3 or newer), config health (valid config, active provider and model, custom base URL when needed) and each configured provider (key present and masked, reachable with a model-list request, chosen model valid including provider aliases). Prints one short pass/fail line per check with a plain-language next step when a check fails.
- Pricing: `/cost` rows for the new cloud models; local providers (Ollama, LM Studio, llama.cpp) report 0 cost as local; models with no row report unknown pricing instead of guessing.
- Tests with fake keys and mocked HTTP transports for every new provider (chat requests, auth headers, model-list parsing and filtering, missing-key errors, local not-running errors), key masking in the first-run key scan, `/doctor` checks, and new pricing rows.

### Changed

- Version bumped to 0.6.0.
- `keyhush init` and `/provider` now pick models from the running server for LM Studio and llama.cpp, like Ollama, and list models for the new cloud providers. The default first-run flow stays simple: choose a provider, paste a hidden key when needed, pick a model, and chat.
- `config.json` accepts the optional non-secret `keyScanShown` flag. `--help`, Tab completion and error labels cover the new providers and `/doctor`.
- README provider list, command tables, environment variables, privacy table and test notes updated for v0.6.0. `docs/` website pages and `ROADMAP.md` are unchanged by this release.

### Notes

- v0.6.0 was checked with local tests, mocked HTTP transports, and a terminal smoke test of the built CLI against a local mock OpenAI-compatible server (init with LM Studio, masked key scan, `/doctor` with the server on and off, and a streamed chat reply). Live API calls to the new cloud providers (DeepSeek, Mistral, xAI, Together AI, Cerebras) and live LM Studio and llama.cpp servers were not exercised here. Prices are editable estimates checked on 2026-12-17 and may change. LM Studio and llama.cpp have no fixed default model because it comes from the running server.

## [0.5.0] - 2026-12-17

### Added

- Screen reader mode: turns off animated spinners and live redrawing, and prints plain text line by line with clean wrapping to the terminal width. No ANSI escape codes, cursor rewrites or block reprinting. The welcome banner, rounded input box, box drawing and padded tables are skipped; replies use plain left-aligned `you>` and `AI:` labels and `/help` reads as a clean list. Turn it on with `keyhush --accessible` (also `keyhush chat --accessible`, `keyhush serve --accessible`, `keyhush init --accessible`), `KEYHUSH_ACCESSIBLE=1` (`0`, `false`, `no` or `off` turns it off), or `/a11y on` in chat. `/a11y off` turns it off, `/a11y` shows the status, and the setting is saved as a non-secret `accessible` field in `config.json`. It applies to chat replies, `/compare`, `/duo`, `/swarm`, errors, cost cap warnings, one-shot/pipe output and `keyhush serve` pairing messages. `TERM=dumb` also skips spinner animations.
- Colour accessibility: `NO_COLOR=1` (any non-empty `NO_COLOR`) disables all ANSI colour, cursor and box escape codes, uses the plain line input and turns off the spinner. New high contrast theme `/theme contrast` (alias `/theme high-contrast`) with explicit foreground and background colours that is readable on dark and light terminals. `/theme plain` stays; `/theme hush`, `/theme dark` and `/theme light` are unchanged.
- Keyboard accessibility: `Ctrl+C` during a reply stops that reply cleanly and returns to the prompt without exiting keyhush; `Ctrl+C` at an empty prompt exits. `Tab` completes slash commands and arguments, including theme names, provider IDs, `/a11y on|off`, `/memory init`, `/models all`, `/cost cap|off`, and configured `provider:model` targets for `/compare`, `/duo` and `/swarm` (including after `|`, `,` or `->`), listing choices when there are several matches. `/compare`, `/duo`, `/swarm`, `/undo` and the `/swarm` `Run? [y/N]` prompt all work with the keyboard.
- Plain-language errors: user-facing errors say what went wrong and the next step in one short message, replacing raw JSON, stack traces and raw provider codes with a readable sentence, optionally with cleaned detail after it. Covers missing key, rejected key, model not found, network failure, rate limit, Ollama not running and spend cap reached.
- `keyhush serve --accessible` prints a plain line-by-line pairing message (provider, model, URL, pairing code and expiry) with no QR code, box drawing or ANSI colour.
- `keyhush --help` documents `--accessible`, `KEYHUSH_ACCESSIBLE`, `NO_COLOR`, `/a11y`, `/theme contrast`, Tab completion and the updated `Ctrl+C` behaviour.
- Unit and integration tests with fake keys and mocked providers for screen reader mode and `NO_COLOR=1` (no ANSI escapes, no spinner redraw), the `contrast` theme, banner skipping and wrapping, Tab completion suggestions, `Ctrl+C` cancelling a streaming reply while the app keeps running, plain-language error messages, keyboard `/swarm` `Run? [y/N]`, accessible serve pairing output and pipe mode.

### Changed

- Version bumped to 0.5.0.
- `NO_COLOR` now also avoids the rounded input box and disables the spinner in pipe mode.
- README command tables, an Accessibility section, storage notes and tested notes updated for v0.5.0. `docs/` website pages and `ROADMAP.md` are unchanged by this release.

### Notes

- v0.5.0 was checked with local tests, mocked providers and mocked terminal streams. A real screen reader (NVDA, JAWS, VoiceOver or Orca), a physical high contrast terminal, live provider accounts and a live Ollama server were not exercised here. Please report anything that reads badly or wraps awkwardly in your terminal.

## [0.4.0] - 2026-12-17

### Added

- `/compare`: send one question to two models at once. Use `/compare a | b` to remember a pair, `/compare providerA:modelA, providerB:modelB :: question` for an explicit pair, or `/compare question` with the remembered pair or the current model plus another ready model. Answers appear one after another, clearly labelled, then a summary shows time, token usage, estimated cost per model and which was faster. Clear errors when a provider, key or model is not set up. Each completed call counts in `/cost`.
- `/duo`: one writer model answers, then a checker model reviews for mistakes and gives a verdict and fixes. `/duo writer | checker` remembers the pair; `/duo writer | checker :: task` runs an explicit pair; `/duo task` reuses the remembered pair or a sensible default. Both stages are shown clearly, and each completed call counts in `/cost`.
- `/swarm`: send a task to three or more models in parallel, then one merger model combines the best parts into one final answer. Workers can be remembered with `/swarm m1 | m2 | m3` (or a provider-qualified comma list, with optional `-> merger`); `/swarm m1, m2, m3 :: task` runs an explicit set and remembers the workers (and merger if given); `/swarm task` uses remembered or default ready models. Before any request keyhush shows input/output token and cost estimates for every worker and the merger and asks `Run? [y/N]`. Each reply is shown as a collapsed preview, then the merged answer. If a worker fails while answering, the others continue, the failed model is named, and the merger uses the successful replies. Each completed call counts in `/cost`. Spend cap warnings appear in the estimate, and `y` to `Run? [y/N]` is also the go-ahead to pass a cap.
- `/undo`: remove your last message and assistant reply from the conversation history so the next message goes out as if that exchange never happened. Works after normal messages and after `/compare`, `/duo` or `/swarm` (removes the whole exchange) and says what was removed. `/clear` resets undo history.
- Optional non-secret `multi` preferences in `config.json` remember chosen `provider:model` targets. No keys or secrets are stored.
- Tests for multi-model command parsing, config validation, `/compare`, `/duo`, `/swarm` (cost estimate before running, `Run? [y/N]`, one failing model continuing), `/undo` state, and CLI help, using fake keys and mocked providers.

### Changed

- Version bumped to 0.4.0.
- README command tables, multi-model and undo sections, privacy notes, tested notes and Coming next updated for v0.4.0.

### Notes

- v0.4.0 was checked with local tests, mocked providers and a terminal smoke test against a local mock provider. Real multi-model requests and live provider accounts were not exercised here. Pricing figures are rough editable estimates, not live billing.

## [0.3.0] - 2026-12-17

### Added

- Claude Code-style terminal experience while keyhush stays a general chat for any AI model:
  - Compact welcome banner with the hush mascot as small teal ASCII/ANSI art, `* Welcome to keyhush!`, a short friendly line, a provider/model header and a `/help` hint. Respects `NO_COLOR`, `TERM=dumb`, narrow terminals and piped output.
  - Rounded input box with a `>` prompt and multi-line input: Shift+Enter (CSI u / modifyOtherKeys), Ctrl+J, Alt+Enter or a trailing backslash. Falls back to the plain readline prompt with backslash continuation when raw mode is not available (piped input, `TERM=dumb`, `KEYHUSH_PLAIN_INPUT=1`).
  - Thinking spinner with an animated mark and one random word per request: Simmering…, Cooking…, Thinking…, Brewing…, Hushing…, Marinating…, Whipping something up…, Percolating…. Stops on the first token, on error and on Ctrl+C, and stays off when stdout is not a TTY.
  - Streamed markdown replies with colour for headings, bold, italic, inline code, code blocks, lists, quotes and links. Uses a small built-in renderer (no new dependency), flushes cleanly and keeps non-TTY output plain.
  - `/theme [hush|dark|light|plain]` command saved in the user config. The default is the hush teal theme; `/status` shows the current theme.
- One-shot pipe mode: `git diff | keyhush "review this"`, `echo "explain this" | keyhush` and `keyhush "summarise README.md"` send piped stdin plus the prompt once, stream the reply to stdout and exit. Exit code `0` is success, `1` is an error and `2` means nothing to send. The spinner goes to stderr only when stdout is a terminal; piped output is plain text. It never starts the chat screen or runs setup, uses the configured provider, key and model, includes `KEYHUSH.md`, and applies the spend cap. Missing setup stops with a clear error.
- Project memory: a `KEYHUSH.md` file in the current folder or a parent folder (up to 16 KB) is read and added as context in chat and pipe mode. `/memory` shows whether one is loaded and where it is, and `/memory init` creates a starter `KEYHUSH.md` without overwriting an existing file. `/status` shows a short `memory` line.
- `/image <path>` in chat: attaches one local PNG, JPEG, GIF or WebP image (up to 5 MB, checked from file contents) to the next message. Provider-specific image parts for OpenAI, Anthropic, Google Gemini, OpenRouter, Ollama and custom OpenAI-compatible endpoints; Groq gives a friendly error. `/clear` removes an attached image.
- `/cost` and spend cap: `/cost` shows estimated session tokens and estimated cost from a small editable pricing table (`src/cost/pricing.ts`). `/cost cap 0.50` sets a per-provider cap in the provider's currency (plain numbers; USD/GBP shown), saved in `config.json`; `/cost cap off` clears it. Before each request keyhush estimates the cost and, if the cap would be passed, stops with a clear message and asks in interactive chat before going over. Pipe mode cannot ask and refuses. Unknown prices are labelled unknown, and nothing secret is stored.
- `keyhush --help` documents pipe mode, project memory and the new chat commands.
- Tests for spinner word selection and stop, theme selection and config validation, input box fallback and multi-line keys, markdown rendering and streaming, banner output, and plain non-TTY chat output (fake providers only).
- Tests for pipe mode, memory discovery and starter file, image checks and provider image payloads, pricing lookup and spend caps, chat `/memory`, `/image` and `/cost` flows (including ask-before-over), and CLI routing, all with fake keys and mocked providers.

### Changed

- Version bumped to 0.3.0.
- README command tables, privacy table, tested notes and Coming next updated for v0.3.0.

### Notes

- Pricing in `src/cost/pricing.ts` is a rough, editable estimate table, not live billing. Edit it if your provider's prices differ. Token counts and costs are labelled as estimates where they are counted locally, and unknown prices are labelled unknown.
- Images are read from local disk, kept in memory and sent only to the chosen provider with the next message. The 5 MB limit is per image.
- v0.3.0 was checked with local tests, mocked providers and a terminal smoke test against a mock server. Real vision requests, live provider usage reporting and real bills were not exercised here.

## [0.2.0] - 2026-12-17

### Added

- `keyhush serve [--lan] [--host <address>] [--port <number>]`: a local web server that serves a mobile-friendly chat page for your phone. The PC holds the keys and makes the provider requests; the phone is only a screen and keyboard.
  - Binds `127.0.0.1` (this PC only) by default. `--lan` binds `0.0.0.0` and `--host` binds one address. Network mode prints a clear plain-HTTP warning. Default port is `7575`.
  - The terminal prints the URL, a one-time 6-digit pairing code (5-minute expiry, one use, locks after 5 wrong tries) and a QR code of the URL from the built-in encoder (no new dependency).
  - Sessions use a random 256-bit token kept in an HttpOnly, SameSite=Strict cookie on the phone. On the PC only the SHA-256 hash is stored. Sessions expire after 12 hours; **Unpair this phone** revokes the token; `Ctrl+C` stops the server and ends all sessions.
  - Phone page: dark teal hush design with the mascot, streamed replies in message bubbles, provider and model shown, working `/help`, `/clear`, `/status`, `/provider [name]`, `/model [id]` and `/models [all]`, plus a provider/model settings sheet and an unpair button. No external CDNs, analytics, accounts, email or HTML forms.
  - The server reads the same config and keychain as the CLI. `/provider` and `/model` changes on the phone save to the same config.
- `keyhush --help` lists `keyhush serve` and its options.
- Tests for pairing code expiry, one-time use and lockout; session token expiry and revocation; unpaired chat and command refusal; provider/model commands; key-free server responses and logs; and the built-in QR encoder (checked with an external decoder during development).

### Security

- The phone API never returns API keys, in any form, including masked keys. `/status` and `/provider` on the phone show only whether a key is saved on the PC. Provider errors are redacted and any masked key is replaced with `[hidden]` before it reaches the browser.
- Server logs never include keys, tokens, pairing codes or chat text. Unexpected server errors log only a short generic line.
- Security headers on responses: strict Content-Security-Policy (`default-src 'self'`, no inline scripts or styles, `frame-ancestors 'none'`, `form-action 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and a restrictive Permissions-Policy. No CORS headers are sent; cross-origin POSTs are refused; API POSTs require `application/json`; request bodies and chat messages have size limits.
- Plain HTTP warning for `--lan`, plus clear notes in the terminal, README and SECURITY.md: traffic is not encrypted on Wi-Fi; use a trusted Wi-Fi or Tailscale outside home; never expose the port to the internet.
- Keys stay in the OS keychain or the owner-only fallback file on the PC. Still one runtime dependency, `@napi-rs/keyring`.

### Changed

- Version bumped to 0.2.0.
- `npm run build` copies the phone page assets into `dist/serve/assets` so the package can serve the page.

### Notes

- Still not published to npm by this change. The repository owner must run `npm publish` after logging in.
- The phone page was checked in a browser at a phone-sized viewport against a local server with a fake key and a mocked provider. It was not exercised on a physical phone or over a real Wi-Fi, LAN or Tailscale network in this repository.
- `keyhush serve` does not provide TLS. The one-time code allows one phone per server run; restart the server for a new code.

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
