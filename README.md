# keyhush

**A free, open source AI terminal. Your keys, your models, nothing leaves your machine.**

<p align="center">
  <img src="assets/hush.jpg" alt="hush, the keyhush mascot: a small teal blob with a glowing keyhole eye, a shush finger and a gold key above its head" width="180">
</p>

<p align="center">
  <a href="https://github.com/Ventqe/keyhush/actions/workflows/ci.yml"><img src="https://github.com/Ventqe/keyhush/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20.3-brightgreen.svg" alt="Node.js 20.3 or newer">
</p>

<p align="center">
  <a href="https://ventqe.github.io/keyhush/"><strong>Website →</strong></a> ·
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="#use-it-from-your-phone"><strong>Phone</strong></a> ·
  <a href="#free-ways-to-use-it"><strong>Free ways to use it</strong></a> ·
  <a href="#coming-in-v02"><strong>Roadmap</strong></a>
</p>

keyhush is a small chat CLI for your terminal, with an optional phone page served by your own PC. Pick a provider, paste a key once, and chat. Your key goes to your OS keychain. Your messages go only to the provider you choose. There is no keyhush server, no account, no telemetry, no analytics and no proxy.

> **Release status:** v0.2.0 is on GitHub, not on npm yet. Run it with `npx github:Ventqe/keyhush` (needs Node.js 20.3+ and Git; npm builds it on first run). After the owner publishes to npm, `npx keyhush` and `npm install -g keyhush` will work too.

## Why keyhush

- **Free and open source, not freemium.** MIT licence. No paid tier, no account. Read the code, fork it, change it.
- **Your key stays yours, not ours.** Saved in your OS keychain, masked everywhere, never sent to a keyhush server. There is no keyhush server.
- **Any model you want, not one vendor's menu.** Groq, OpenRouter, Google Gemini, Ollama, OpenAI, Anthropic, or any OpenAI-compatible endpoint.
- **No telemetry, not even a ping.** No account, no analytics, no crash reporting, no update checks, no ads, no proxy. Requests go straight from your machine to the provider you choose.
- **One setting to learn.** Choose the provider. `init` fills in the endpoint and a default model where one exists. Switch later with `/provider`; change the model with `/model`.
- **Use it from your phone, through your own PC.** `keyhush serve` opens a small phone page on your PC. The phone is only a screen and keyboard. The PC holds the keys and talks to the provider. No app store app, no account, no keyhush server.
- **Chat first, agents later.** v0.2.0 is a small, honest chat tool: a terminal chat plus a phone page on your own PC. Agent mode, with confirmation before each shell command or file edit, is still planned.

## Quick start

Three steps for a first run. It takes about 30 seconds.

**1. Pick a free provider.** Two easy free starts:

- **Groq.** Free plan with rate limits. Free signup, then paste an API key. Default model: `openai/gpt-oss-120b`.
- **Ollama (local).** Free, no key. Runs on your computer. Pull a model first, for example `ollama pull gemma4`.

OpenRouter's free models and Gemini's free tier work too. See [Free ways to use it](#free-ways-to-use-it).

**2. Run the installer.** Needs Node.js 20.3 or newer and Git.

```bash
npx github:Ventqe/keyhush init
```

**3. Paste your hidden key.** Choose your provider, then paste the key when asked. Input is hidden. keyhush saves the key in your OS keychain and remembers your choice. With Ollama, there is no key to paste.

Then start chatting:

```bash
npx github:Ventqe/keyhush
```

If you run `keyhush` in a terminal with no config yet, setup starts automatically. In a pipe, it stops and tells you to run `keyhush init`.

Example session (shortened):

```text
$ npx github:Ventqe/keyhush init
Choose a provider: 4) Groq  key required · free plan with limits
Paste your Groq API key (hidden, required): ********************
Choose a Groq model: openai/gpt-oss-120b  recommended
Setup complete.
  provider  Groq
  model     openai/gpt-oss-120b
  key       gsk_...7x6w (OS keychain)

$ npx github:Ventqe/keyhush
you › explain race conditions like I'm five
ai › Two kids want the same last cookie. Both grab at once. The result depends on who gets there first. That is a race condition.
you › /provider openrouter
Switched to OpenRouter (model: openrouter/free). History kept.
you › /model z-ai/glm-5.3:free
Model set to z-ai/glm-5.3:free (OpenRouter). History kept.
you › /duo
# later release preview: two providers, one writes and one checks.
```

`/duo` is still planned. It is not in 0.2.0 yet. Everything above it works in 0.2.0 today. Replies stream as they arrive. The example is shortened, and a real model will answer in its own words.

## Use it from your phone

`keyhush serve` starts a small web page on your PC that you can open from your phone. The phone is only a screen and keyboard. The PC holds your keys, reads the same config and keychain as the CLI, and talks to the provider. There is no app store app, no keyhush server, no account, no sign-up form and no email.

**1. Start it on your PC.**

```bash
# this PC only (safe default): http://127.0.0.1:7575/
npx github:Ventqe/keyhush serve

# for your phone on the same Wi-Fi: listen on your local network
npx github:Ventqe/keyhush serve --lan
```

Use `--port <number>` if port 7575 is busy. Use `--host <address>` to bind one specific address. `--lan` and `--host` are opt-in: without them, the server listens only on `127.0.0.1`, and no other device can connect.

**2. Open the address and enter the pairing code.**

The terminal prints the address, a one-time 6-digit pairing code, and a QR code of the address. Open the address on your phone (or scan the QR code), then type the code. A short LAN session looks like this:

```text
$ npx github:Ventqe/keyhush serve --lan

  ! Network mode is ON. Other devices on this network can open this page.
  ! Traffic is plain HTTP. It is not encrypted on Wi-Fi.
  ! Use a trusted Wi-Fi, or Tailscale outside home. Never expose this port to the internet.

  Open on your phone or this PC:
    http://192.168.1.20:7575/

  Pairing code: 482913
  One use only. Expires in 5 minutes.
```

- The code is single-use and expires after 5 minutes. After 5 wrong codes, pairing locks until you restart the server. The server prints one code per run, so restart `keyhush serve` for a new code.
- The session token stays in the phone browser as an `HttpOnly`, `SameSite=Strict` cookie. On the PC, only a SHA-256 hash of the token is stored.
- Sessions expire after 12 hours. **Unpair this phone** in the page settings ends the session and revokes the token on the PC. `Ctrl+C` on the PC stops the server and ends all sessions.

**3. Chat.**

The phone page uses the same dark teal look and hush mascot as the website. It shows the provider and model, streams replies into message bubbles, and works with the chat commands: `/help`, `/clear`, `/status`, `/provider [name]`, `/model [id]` and `/models [all]`. The settings button opens provider and model controls. Switching provider or model on the phone saves the same config as the CLI, and keeps the conversation history. `/exit` and `/quit` are not needed: tap **Unpair this phone** to end the session.

**Security: read this before you use `--lan`.**

- **Plain LAN traffic is not encrypted on Wi-Fi.** With `--lan`, the page and your chat messages travel over plain HTTP on your local network. Use it only on a Wi-Fi network you trust, such as your home network.
- **For anything outside home, use Tailscale (or another VPN).** Install Tailscale on the PC and the phone. Keep `keyhush serve --lan` (or use `--host` with your Tailscale address), then open the PC's Tailscale address (usually `100.x.y.z:7575`) on the phone. Tailscale encrypts the traffic between your phone and PC. The page itself still uses HTTP, so the VPN is what protects it.
- **Never expose the port to the internet.** Do not forward port 7575 on your router, and do not open it in your firewall to the public internet. keyhush has no TLS and no login beyond the pairing code and session cookie.
- **Keys never go to the browser, in any form, not even masked.** The page never receives an API key. `/status` on the phone shows only whether a key is saved on the PC. Server logs do not contain keys, tokens, pairing codes or chat text. Errors are redacted before they reach the phone.
- **Only the PC talks to the provider.** The phone talks only to the PC. The page loads no external scripts, fonts, CDNs or analytics, and has no HTML forms.
- **One pairing at a time.** A server run accepts one pairing code, which can be used once. To pair another phone, stop the server and start it again.

## Free ways to use it

| Provider | Free option | Key needed? | Notes |
| --- | --- | --- | --- |
| Groq | Free plan with rate limits | Yes, free signup | Fast open-weight models. Default: `openai/gpt-oss-120b` |
| OpenRouter | Free models (`:free` variants and `openrouter/free`) | Yes, free signup | `/models` lists free chat models by default. `/models all` shows paid ones too |
| Google Gemini | Free tier available | Yes, free signup | On the free tier, content may be used to improve Google products |
| Ollama (local) | Free, no key | No | Runs on your computer at `http://localhost:11434`. Pull a model first, for example `ollama pull gemma4` |
| OpenAI | No free tier verified | Yes, paid API | Default: `gpt-6-luna` |
| Anthropic | No free tier | Yes, paid API | Default: `claude-haiku-5-5` |
| Custom endpoint | Depends on the endpoint | Optional | Any OpenAI-compatible URL. HTTPS, or HTTP on loopback |

**The one-setting rule:** you only need to choose one thing: the provider. `keyhush init` fills in the endpoint and a default model where one exists, saves your key in the OS keychain, and remembers your choice. Switch later with `/provider`; change the model with `/model`.

Free tiers change. Check the provider's docs before you rely on one. Use `/models` to see what your key can access today.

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
| `keyhush serve [--lan] [--port N] [--host ADDR]` | Start the phone chat page on this PC. This PC only by default. See [Use it from your phone](#use-it-from-your-phone) |
| `keyhush init`, `keyhush login` | Guided setup: provider, hidden key input, model |
| `keyhush logout [provider]`, `keyhush forget [provider]` | Remove a saved key from the OS keychain and the fallback file. Default is the active provider. It does not unset environment variables; it names any variable that is still set |
| `keyhush --version`, `keyhush -v`, `keyhush version` | Print the version |
| `keyhush --help`, `keyhush -h`, `keyhush help` | Print help |

These are the only slash commands in 0.2.0. `/duo`, `/agent` and the rest are still planned; see the roadmap below.

<a name="coming-in-v02" id="coming-in-v02"></a>

## Coming in later releases

These are planned. They are not in 0.2.0 yet. No dates are promised.

| Planned | What it will do |
| --- | --- |
| `/agent` | Agent mode. Asks for confirmation before each shell command or file edit |
| `/undo` | Undo the last change |
| `/compare`, `/duo` | Multi-agent chat with any two providers. One writes, the other checks |
| `/swarm` | 3 or more providers work on one task, then keyhush merges the results. The cost is shown first |
| One-shot pipe mode | Answer one prompt from piped input and exit, for scripts and quick checks. Example: `git diff \| keyhush "review this"` |
| Project memory file | A local project memory file, like `CLAUDE.md`, so keyhush keeps project notes and rules across sessions |
| `/image` | Send screenshots to vision models |
| Spend cap | Track estimated spend and stop when a limit you set is reached |
| `/doctor` | Check your setup |
| `/cost` | Show session cost |
| `/context` | Show context usage |
| `/file` | Add a file to the conversation |
| `/resume` | Resume an earlier session |
| `/theme` | Change the terminal theme |
| `/export` | Export a conversation |
| More providers | DeepSeek, Mistral, xAI, Together, Cerebras, LM Studio, llama.cpp, and custom-endpoint presets. (A custom endpoint already works in 0.2.0) |
| First-run scan | Look for existing local tools and keys on your machine. Keys are shown masked. Nothing is uploaded |

## Install

Requires Node.js 20.3 or newer. Works on Windows, macOS and Linux.

```bash
# run without installing (v0.2.0 is on GitHub, not npm yet)
npx github:Ventqe/keyhush init

# after npm publish
npm install -g keyhush
npx keyhush
```

`init` asks you to choose a provider, paste a key with echo turned off, and choose a model. The key is saved to your OS keychain when possible. If you run `keyhush` in a terminal with no config yet, setup starts automatically. In a pipe, it stops and tells you to run `keyhush init`.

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

## Privacy: what leaves your machine

**There is no keyhush server.** keyhush has no account system, no telemetry, no analytics, no crash reporting, no update checks, no ads, and no proxy configuration. Requests go directly from your machine to the endpoint of the provider you selected. With `keyhush serve`, your phone talks only to your PC over your local network or a VPN; the PC still makes the same direct provider requests.

The pitch says "nothing leaves your machine" because there is no keyhush server and no telemetry. Your chat messages do go to the provider you choose. This section lists exactly what is sent.

| Action | Destination | What is sent |
| --- | --- | --- |
| Chat from the phone page (`keyhush serve`) | Your phone browser to your PC over your local network (or Tailscale) | Pairing code (during pairing), chat messages, commands and the session cookie. No API key. The PC then sends the message to the provider as in the next row |
| Send a chat message | The selected cloud provider's API endpoint | Your provider key in an auth header, the model ID, and the conversation so far |
| Send a local chat message | `http://localhost:11434` (Ollama) | The model ID and the conversation. No key and no auth header |
| Send a custom-endpoint chat message | The HTTPS base URL you configured | The model ID, conversation, and the key if you saved one |
| `/models` or setup model picker | The selected provider | A model-list request (with your key, except OpenRouter's public catalog and Ollama) |
| Setup with Ollama | `http://localhost:11434/api/version` | A local version check |
| Setup with custom endpoint | The base URL you typed | `GET <base>/models` (with the key if you saved one) |

- **Conversation history stays in memory** for the session, and for each paired phone session. It is sent to the provider with each message so the model has context. It is not written to disk. keyhush does not write transcripts or log files. `keyhush serve` does not log chat text.
- **Provider handling is up to the provider.** Messages you send are processed under that provider's terms, retention policy and account settings. Gemini's free tier may use content to improve Google products (checked 2026-12-16); paid tiers and other providers differ, so check their docs. Ollama stays on your machine. A custom endpoint is run by whoever you point it at.
- **Do not paste secrets into chat.** Prompts are sent to the provider and are not redacted. keyhush protects API keys from accidental display; it does not scan your messages for sensitive content.
- **Phone page.** The phone browser talks only to the PC that runs `keyhush serve`. It never receives an API key, not even a masked one. The session token lives in an HttpOnly, SameSite=Strict cookie on the phone; only its SHA-256 hash is stored on the PC. The page loads no external scripts, fonts, CDNs or analytics and has no HTML forms. With `--lan`, traffic between phone and PC is plain HTTP and is not encrypted on Wi-Fi: use a trusted Wi-Fi or Tailscale, and never expose the port to the internet. See [Use it from your phone](#use-it-from-your-phone).
- **Redirects are refused.** Every provider request uses `redirect: 'manual'`, and any 3xx response is blocked so a key cannot follow a redirect to another host.
- **Keys stay with their provider.** The key is sent only to the endpoint of the selected provider: OpenAI keys to OpenAI, Groq keys to Groq, OpenRouter keys to OpenRouter for chat only, and so on. Gemini sends its key in the `x-goog-api-key` header, not in a URL. Ollama never gets an auth header. Custom endpoints get only the key saved for `custom` or `KEYHUSH_CUSTOM_API_KEY`.

## How keys are stored and protected

Short version: env var first, then your OS keychain, then an owner-only fallback file when no keychain exists. `keyhush serve` uses the same lookup on the PC and never sends a key to the phone browser. Details below.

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

### Honest limits and protections

- **Keys are masked.** Setup, banners, `/status`, `/provider`, errors and crash output show a masked key only, such as `sk-...4f2a`. A `Secret` wrapper masks itself in strings, templates, JSON and `inspect`. Error text passes through a redactor that removes loaded keys (raw, URL-encoded and base64 forms) and common token shapes before display.
- **Provider error bodies are cleaned and shortened** before display; request headers and raw network errors are never shown. The CLI crash handlers print only redacted text.
- **Keys stay out of your project.** keyhush refuses config inside a project or repo, refuses symlinked config files, and uses atomic owner-only writes.
- `.gitignore` blocks `.env*`, `.npmrc`, `credentials.json`, `secrets.json`, `.keyhush/`, `*.key`, `*.pem`, `*.p12` and similar files.
- `npm run scan:secrets` scans the working tree (tracked and untracked, non-ignored files) for common key and token shapes. With `--revs`, it scans commits that are about to be pushed. It reports only the path, line and rule, never the matched text. The pre-push hook (`.githooks/pre-push`) runs it for outgoing commits; `npm run hooks:install` enables the hook in your clone. CI runs the scan on every push and pull request.
- Tests use fake keys built at runtime and mocked HTTP transports. No real provider key is stored in this repository.

Please report security problems privately. Read [SECURITY.md](SECURITY.md) for the reporting steps, design notes, known limits and scope.

## What is verified in 0.2.0

- Automated tests cover key masking and redaction, config validation, the repo and symlink guard, key lookup order, keychain-unavailable fallback, keychain-denied behavior, owner-only file modes, custom URL validation, provider request shapes and stream parsing with mocked HTTP, redirect blocking, error sanitization, and the chat loop including `/model`, `/provider`, `/models`, `/status`, `/clear`, `/exit` and `Ctrl+C` during streaming.
- v0.2.0 tests cover `keyhush serve` with fake keys and a mocked provider: option parsing and the `--lan` warning text, pairing code expiry, one-time use and lockout, session token expiry, unpair revocation and shutdown, unpaired chat and command refusal, `/provider`, `/model`, `/models`, `/status`, `/clear`, per-session history, streaming, and that no key or masked key appears in server responses or logs. The built-in QR encoder was checked with an external decoder during development.
- A manual pseudo-terminal smoke test ran the built CLI against a local mock OpenAI-compatible server. It checked hidden key input, the fallback file (`0600` file and `0700` folder on Linux), streamed replies, multi-turn history, `/models`, `/status`, `/model`, `/clear`, `/exit`, piped mode, and that the fake key never appeared in output.
- The phone page was checked in a browser at a phone-sized viewport against a local `keyhush serve` with a fake key and a mocked provider: pairing, streamed replies, provider and model controls, `/status` without a key, `/clear`, the settings sheet and unpair.
- A packed tarball (`npm pack`) installed in a clean folder printed `keyhush 0.2.0` and served the phone page.
- CI runs the checks on Node 20, 22 and 24.
- Not exercised live in this repository: real API calls to OpenAI, Anthropic, Gemini, Groq or OpenRouter; a real OS keychain on macOS, Windows or a Linux desktop; Windows ACLs; a live Ollama server; a physical phone on a real Wi-Fi, LAN or Tailscale network; and OS firewalls. Those paths follow official docs or the setup notes and are covered by tests with fakes where possible. Please report anything that does not match the real service.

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
| `npm run build` | Compile `src/` to `dist/` and copy the phone page assets into `dist/serve/assets` |
| `npm run scan:secrets` | Scan the working tree for secrets |
| `npm run scan:secrets -- --revs main..HEAD` | Scan commits added on your branch |
| `npm run hooks:install` | Set this clone's `core.hooksPath` to `.githooks` so the pre-push hook runs |
| `npm run check` | Run typecheck, tests, secret scan, then build |

Source layout:

```text
src/cli.ts               entry point and crash handlers
src/app.ts               command routing (chat, serve, init, logout, help, version)
src/commands/            chat session, guided setup wizard, serve command
src/config/              config, paths and repo guard, key store and keychain backend
src/providers/           provider catalog, HTTP/SSE/NDJSON handling, provider adapters
src/security/            masking, Secret wrapper, redaction
src/serve/               phone web server, pairing and sessions, built-in QR, page assets
src/ui/                  terminal prompts, line input, colors
test/                    unit tests with fake keys and mocked HTTP
scripts/                 test runner, secret scanner, hook installer
assets/                  mascot and README images
.githooks/pre-push       pre-push secret scan
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request. Security first: no real keys, no telemetry, no proxies, and keep dependencies minimal.

## License

[MIT](LICENSE) © 2026 Ventqe. keyhush is not affiliated with OpenAI, Anthropic, Google, Groq, OpenRouter or Ollama.
