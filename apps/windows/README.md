# keyhush for Windows

A native Windows desktop app for **keyhush**, written in Rust with `eframe`/`egui`.
It gives keyhush a real desktop window without Node.js. Your API keys stay in
Windows Credential Manager, and your messages go only to the provider you pick.

<p align="center">
  <img src="assets/hush.png" alt="hush, the keyhush mascot" width="140">
</p>

## What it does

- Chat with any of the 27 keyhush providers, with replies streaming as they arrive.
- Stop a reply at any time. A stopped or failed turn is not added to history.
- Pick a provider and model in the app, list models from the provider, and type a
  model ID when you want one that is not listed.
- Add, change, or remove API keys in the app. Keys are stored in Windows
  Credential Manager, never in plain files or logs.
- Local models work with no key: Ollama, LM Studio, and llama.cpp.
- Use a custom OpenAI-compatible endpoint, with an optional key.
- Keep the conversation in the window and start a fresh chat with **New chat**.
- Clear errors for a bad key, a rate limit, a missing model, or an offline
  provider.
- Dark teal, bright teal, aqua, gold, and cream colours, with the hush mascot.

## Run on Windows

You need Windows 10 or 11 and Rust stable 1.95 or newer. Install Rust from
<https://rustup.rs>. Node.js is not needed.

```powershell
git clone https://github.com/Ventqe/keyhush.git
cd keyhush\apps\windows
cargo run --release
```

On first run, the app opens **Settings**. Pick a provider, paste a key if the
provider needs one, then pick a model. For Ollama, LM Studio, or llama.cpp, start
the local server first and choose the local provider. No key is needed.

## Build a release .exe

```powershell
cd apps\windows
cargo build --release
```

The app is at `target\release\keyhush.exe`. It is a single native executable and
does not need Node.js or a separate runtime.

## Tests

```powershell
cd apps\windows
cargo test
```

The tests cover the provider catalog, config files, key handling, HTTP streaming
parsers, provider adapters, error messages, and markdown rendering. They use fake
keys and local mock servers. They never call a real provider or touch your real
credentials.

## CI and artifact

`.github/workflows/windows-app.yml` runs on changes to `apps/windows/`:

- **Linux tests** runs `cargo test` and a release build on `ubuntu-latest`.
- **Windows build** runs the tests and a release build on `windows-latest`, then
  uploads `keyhush.exe` as the artifact **`keyhush-windows-x64`**.

Download the artifact from the workflow run on GitHub, unzip it, and run
`keyhush.exe`.

## Keys and privacy

- **Windows Credential Manager.** Keys are stored with service `keyhush` and the
  provider ID as the account name (for example `groq`). The keyhush CLI uses the
  same service and account naming, so a key saved in Credential Manager works in
  both tools. The app does not read the CLI's optional plaintext fallback file.
- **Environment variables win.** Like the CLI, the app checks
  `KEYHUSH_<PROVIDER>_API_KEY` first, then the provider's standard variable, then
  Credential Manager. For custom endpoints it checks only
  `KEYHUSH_CUSTOM_API_KEY`.
- **No plaintext fallback.** The app never writes keys to `config.json`,
  `credentials.json`, logs, or chat history.
- **Keys go only to the provider you picked.** Local providers never get an
  `Authorization` header. Redirects are refused so a key cannot follow a redirect
  to another host.
- **Shared config.** The app reads and writes `%APPDATA%\keyhush\config.json`,
  the same file as the CLI. It keeps other CLI settings such as theme and spend
  caps when it saves.
- **No telemetry.** There is no keyhush server, no account, no analytics, no
  crash reporting, and no update check. The app is free and MIT licensed.
- **Conversation stays in memory.** v1 does not write chat transcripts to disk.
  Messages are sent to the selected provider with each request so the model has
  context.

## Providers

The app shares the keyhush provider list (27 choices): OpenAI, Anthropic, Google Gemini, Groq,
OpenRouter, DeepSeek, Mistral, xAI, Together AI, Cerebras, Alibaba Qwen
(DashScope), Perplexity, Cohere, Fireworks AI, DeepInfra, Novita AI, Hyperbolic,
SambaNova, NVIDIA NIM, Z.ai, Moonshot AI (Kimi), MiniMax, SiliconFlow, plus:

- **Local, no key:** Ollama (`http://localhost:11434`), LM Studio
  (`http://localhost:1234/v1`), llama.cpp (`http://localhost:8080/v1`).
- **Custom endpoint:** any OpenAI-compatible URL. HTTPS is required, except HTTP
  on loopback addresses.

## v1 limits

Not in this version yet: saved chats, image attachments, `KEYHUSH.md` project
memory, `/compare`, `/duo`, `/swarm`, spend caps in the UI, and automatic updates.
Use the keyhush CLI for those features.

## Project layout

```text
apps/windows/
  Cargo.toml          Rust package and dependencies
  assets/hush.png     hush mascot (from docs/hush.png)
  src/lib.rs          library exports for tests and the app
  src/main.rs         desktop entry point and window setup
  src/app.rs          window state, chat, settings, and UI
  src/catalog.rs      all 27 providers, defaults, URLs, and validation
  src/config.rs       shared config.json load and save
  src/keys.rs         Credential Manager and environment key lookup
  src/error.rs        plain-language errors and redaction
  src/http.rs         HTTP client, SSE and NDJSON parsers
  src/providers.rs    provider chat and model-list adapters
  src/worker.rs       background streaming and model-list jobs
  src/theme.rs        keyhush colours and egui styling
  src/markdown.rs     lightweight reply rendering
```

## License

MIT. See the repository [LICENSE](../../LICENSE).
