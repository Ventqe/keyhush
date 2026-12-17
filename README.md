# keyhush

**Talk to any AI in your terminal.**

keyhush is a free, open source terminal chat for any AI model. Ask about anything,
not only code. Your keys stay in your OS keychain, with no account and no card.
It runs on Windows, macOS and Linux, with Node.js 20.3+ and Git.

<p align="center">
  <img src="assets/hush.png" alt="hush, the keyhush mascot: a small teal blob with a glowing keyhole eye, a shush finger and a gold key above its head" width="180">
</p>

<p align="center">
  <a href="https://github.com/Ventqe/keyhush/actions/workflows/ci.yml"><img src="https://github.com/Ventqe/keyhush/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20.3-brightgreen.svg" alt="Node.js 20.3 or newer">
</p>

<p align="center">
  <a href="https://keyhush.null30627.workers.dev"><strong>Website</strong></a> ·
  <a href="#use-it-from-your-phone"><strong>Phone</strong></a> ·
  <a href="#accessibility"><strong>Accessibility</strong></a> ·
  <a href="#free-ways-to-use-it"><strong>Free ways</strong></a> ·
  <a href="#privacy-and-security"><strong>Security</strong></a> ·
  <a href="#coming-next"><strong>Coming next</strong></a>
</p>

## A quick look

```text
$ npx github:Ventqe/keyhush init
Choose a provider: 4) Groq  key required · free plan with limits
Paste your Groq API key (hidden, required): ********************
Choose a Groq model: openai/gpt-oss-120b  recommended
Setup complete.

$ npx github:Ventqe/keyhush
you › explain race conditions like I'm five
ai › Two kids want the same last cookie. Both grab at once. The result depends on who gets there first. That is a race condition.
you › /provider openrouter
Switched to OpenRouter (model: openrouter/free). History kept.
you › /model z-ai/glm-5.3:free
Model set to z-ai/glm-5.3:free (OpenRouter). History kept.
```

A shortened example session. Replies stream as they arrive, and a real model
answers in its own words.

## Start in three steps

**1. Pick a free provider.** Two easy free starts:

- **Groq.** Free plan with rate limits. Free signup, then paste an API key.
  Default model: `openai/gpt-oss-120b`.
- **Ollama (local).** Free, no key. Runs on your computer. Pull a model first,
  for example `ollama pull gemma4`.
- **LM Studio or llama.cpp (local).** Free, no key. Start the local server and
  keyhush lists the model it serves.

OpenRouter's free models and Gemini's free tier work too. See
[Free ways to use it](#free-ways-to-use-it).

**2. Run the installer.** With Node.js 20.3 or newer:

From npm:

```bash
npx keyhush init
```

Or install it globally:

```bash
npm install -g keyhush
keyhush init
```

Or run it straight from GitHub (npm builds it on first run, and Git is needed):

```bash
npx github:Ventqe/keyhush init
```

No Node.js yet? Use the [one-line installer](#install-without-nodejs)
instead.

**3. Paste your hidden key.** Choose your provider, then paste the key when asked.
Input is hidden. keyhush saves the key in your OS keychain and remembers your
choice. With a local provider (Ollama, LM Studio or llama.cpp), there is no key
to paste.

Then start chatting:

```bash
npx keyhush
```

If you installed keyhush globally, run `keyhush` instead. If you run either in
a terminal with no config yet, setup starts on its own. In a pipe, it stops
and tells you to run `keyhush init`.

> **Release status:** v0.6.1. Install from npm with `npx keyhush` or
> `npm install -g keyhush`, or run `npx github:Ventqe/keyhush` straight from
> the repository.

## Install without Node.js

No Node.js yet? Run the one-line installer for your system. It puts a private
copy of Node.js 20.3 or newer in your user folder only if you need one, then
downloads keyhush, installs it and starts it. No admin rights and no
system-wide install.

**Windows (PowerShell 5 or newer):**

```powershell
irm https://raw.githubusercontent.com/Ventqe/keyhush/main/install.ps1 | iex
```

**macOS and Linux:**

```bash
curl -fsSL https://raw.githubusercontent.com/Ventqe/keyhush/main/install.sh | sh
```

When setup finishes, keyhush starts. On the first run, setup starts on its own
if there is no config yet. To start keyhush again later, run the same command.

Already have Node.js 20.3 or newer? You do not need this installer. Run
`npx keyhush`, or install it globally with `npm install -g keyhush`. The `npx`
commands in [Start in three steps](#start-in-three-steps) also work.

## Why keyhush

I'm Mark. I'm 16, and I built keyhush for myself. I wanted one free, open place
to talk to any model from the terminal, without an account, a card, or a company
in the middle.

Most AI terminal tools assume you are coding. keyhush does not. Coding is one
thing you can use it for. You can also ask about homework, an idea you cannot
phrase yet, a recipe, or anything else on your mind.

The mascot is hush: a small teal blob with a keyhole eye, a finger to its lips
and a gold key above its head. Quiet, keep the key. That is the idea. There is
no keyhush server, so there is nobody to sign you in or collect your data. No
account, no telemetry, no analytics, no crash reports, no update checks. Your
key goes to your OS keychain. Your messages go to the provider you choose.

keyhush is MIT licensed. There is no paid tier and no upsell. Read the code,
fork it, change it, or open an issue if something is wrong.

## Use it from your phone

`keyhush serve` starts a small web app on your PC that you can install on your
phone home screen. The phone is only a screen and keyboard. The PC holds your
keys, reads the same config and keychain as the CLI, and talks to the provider.
There is no app store app, no keyhush server, no account, no sign-up form and
no email.

The phone app is an installable web app. It adds to your home screen and opens
full screen, without the browser address bar. It keeps the cartoony hush look
from the website: dark teal, bright teal, aqua, gold and cream, with the hush
mascot. Safe-area padding keeps controls clear of notches and home indicators.

**1. Start it on your PC.**

```bash
# this PC only (safe default): http://127.0.0.1:7575/
npx github:Ventqe/keyhush serve

# for your phone on the same Wi-Fi: listen on your local network
npx github:Ventqe/keyhush serve --lan
```

Use `--port <number>` if port 7575 is busy. Use `--host <address>` to bind one
address. `--lan` and `--host` are opt-in. Without them, the server listens only
on `127.0.0.1`, and no other device can connect. The default PC-only banner has
no phone QR code, because a phone cannot reach `127.0.0.1`. For phone use on the
same Wi-Fi, run with `--lan` (or `--host` with an address your phone can reach).

**2. Open the address, install it, and enter the pairing code.**

With `--lan` or `--host`, the terminal prints the phone address, a QR code of
that address and a one-time 6-digit pairing code. Open the address on your
phone, install the app on your home screen, then type the code. To install on
iPhone:

1. On your PC, run `npx github:Ventqe/keyhush serve --lan`.
2. Connect your iPhone to the same Wi-Fi network.
3. In Safari, open the address shown in the terminal, or scan the QR code.
4. Tap **Share**, then **Add to Home Screen**, then **Add**.
5. Open the keyhush icon on your home screen and enter the 6-digit code.

On Android, open the address in Chrome. On HTTPS it can offer **Install app**.
On plain LAN HTTP, use the browser menu **Add to Home screen** to make a
shortcut. Add to Home Screen on iPhone uses Safari.

A short LAN session looks like this:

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

- The code is single-use and expires after 5 minutes. Five wrong codes pause
  pairing for that client for about a minute, then the client can try again. If
  the phone sends a right code but the response is lost, the same phone can
  retry the same code for 15 seconds.
- Pairing attempts are rate limited per client IP: 20 attempts per 5 minutes. A
  rate-limited or locked-out request gets HTTP 429 with `Retry-After`. The
  cooldown is per client, so one device cannot lock pairing for everyone.
- When the code expires, a client locks out, or you tap **Unpair this phone**,
  the PC rotates the code and prints a fresh code on a new line. The server
  does not need a restart to pair again.
- The session token stays in the phone browser as an `HttpOnly`,
  `SameSite=Strict` cookie. On the PC, only a SHA-256 hash of the token is stored.
- Sessions expire after 12 hours. After expiry, the page shows a clear
  **Pair again** path and asks you to check the PC terminal for the new code.
  **Unpair this phone** in the page settings ends the session and revokes the
  token on the PC, then prints a fresh code for another phone. `Ctrl+C` on the PC
  stops the server and ends all sessions.

**3. Chat.**

- Replies stream into message bubbles and render safe markdown: headings,
  lists, inline code and fenced code blocks. Each code block has a **Copy**
  button.
- Tap the send button to send. Tap the stop button to cancel a reply in
  progress; the partial turn is discarded. **New chat** asks for confirmation,
  then clears the conversation. **Unpair this phone** also asks for confirmation.
- The input grows for multi-line messages and stays above the phone keyboard.
  On a phone, Return adds a new line and the send button sends. On a keyboard,
  Enter sends and Shift+Enter adds a new line.
- The state bar shows the current provider and model. Tap it or the settings
  button to switch provider, pick from available models, or type a model ID.
  Only the session-authenticated `GET /api/providers` and
  `GET /api/models?provider=<id>&all=1` endpoints supply this data. They return
  provider and model metadata and a boolean key status only. They never return
  an API key or a masked key. Changes on the phone save the same config as the
  CLI and keep the conversation history.
- The help button opens a tidy sheet with the phone commands: `/help`,
  `/clear`, `/status`, `/provider [name]`, `/model [id]` and `/models [all]`.
  `/exit` and `/quit` are not needed: tap **Unpair this phone** to end the
  session and print a new code on the PC. The phone page does not have
  `/memory`, `/image`, `/cost`, `/theme`,
  `/compare`, `/duo`, `/swarm` or `/undo`; use the terminal for those.
- Errors appear in plain English. Missing key, model not found, session expired
  and computer offline each say what to do next.

**Offline and "can't reach your computer".**

If the PC is off, `keyhush serve` is stopped, or the Wi-Fi drops, the phone
shows a clear **Can't reach your computer** screen with a **Try again** button.
A service worker caches the app shell (page, styles, scripts, manifest and
icons) so the app can open offline when the browser allows service workers.

Service workers need a secure context: HTTPS or `localhost`. On a plain HTTP
LAN address such as `http://192.168.1.20:7575/`, iPhone and Android browsers do
not enable service workers. On iPhone, the Home Screen icon opens full screen
when the PC is reachable; on Android over plain HTTP it may open as a browser
shortcut instead. An open page shows the **Can't reach your computer** screen
if the PC goes away. A cold offline launch from the home screen needs HTTPS,
for example an HTTPS reverse proxy or Tailscale Serve. The plain LAN URL stays
HTTP, as warned below.

**Read this before you use `--lan`.**

- **Plain LAN traffic is not encrypted on Wi-Fi.** With `--lan`, the page and
  your chat messages travel over plain HTTP on your local network. Use it only
  on a Wi-Fi network you trust, such as your home network.
- **For anything outside home, use Tailscale or another VPN.** Install Tailscale
  on the PC and the phone. Keep `keyhush serve --lan`, or use `--host` with your
  Tailscale address, then open the PC's Tailscale address (usually
  `100.x.y.z:7575`) on the phone. Tailscale encrypts the traffic between your
  phone and PC. The page itself still uses HTTP, so the VPN is what protects it.
  For a secure browser context, such as an offline service worker, use Tailscale
  Serve or another HTTPS endpoint.
- **Never expose the port to the internet.** Do not forward port 7575 on your
  router, and do not open it in your firewall to the public internet. keyhush has
  no TLS and no login beyond the pairing code and session cookie.
- **Keys never go to the browser, in any form, not even masked.** The page never
  receives an API key. `/status` on the phone shows only whether a key is saved
  on the PC. `GET /api/providers` returns a boolean key status, and
  `GET /api/models` returns model metadata. Neither endpoint returns a key or a
  masked key. Server logs do not contain keys, tokens, pairing codes or chat
  text. Errors are redacted before they reach the phone. Static assets are
  served with the right content types and cache headers.
- **Only the PC talks to the provider.** The phone talks only to the PC. The
  page loads no external scripts, fonts, CDNs or analytics, and has no HTML forms.
- **One pairing at a time.** A code pairs one phone and is then used. The PC
  prints a fresh code after the code expires, a lockout, or **Unpair this
  phone**. To pair another phone sooner, tap Unpair on the first phone (if you
  still have it) or stop the server and start it again.

## Free ways to use it

| Provider | Free option | Key needed? | Notes |
| --- | --- | --- | --- |
| Groq | Free plan with rate limits | Yes, free signup | Fast open-weight models. Default: `openai/gpt-oss-120b` |
| OpenRouter | Free models (`:free` variants and `openrouter/free`) | Yes, free signup | `/models` lists free chat models by default. `/models all` shows paid ones too |
| Google Gemini | Free tier available | Yes, free signup | On the free tier, content may be used to improve Google products |
| Ollama (local) | Free, no key | No | Runs on your computer at `http://localhost:11434`. Pull a model first, for example `ollama pull gemma4` |
| LM Studio (local) | Free, no key | No | Runs on your computer at `http://localhost:1234/v1`. Start the server in LM Studio's Developer tab (`lms server start`) |
| llama.cpp (local) | Free, no key | No | Runs on your computer at `http://localhost:8080/v1` by default. Recent llama.cpp builds listen on port 9931, so start with `--port 8080` or use Custom endpoint |
| Together AI | One free model listed (`Prism-ML/Ternary-Bonsai-27B`) | Yes, paid API (account activation needed) | Default: `MiniMaxAI/MiniMax-M3.1-Flash`. Other models are paid |
| Cerebras | $5 trial credits (payment method needed) | Yes, paid API after the trial | Default: `qwen-3.8-27b`. Trial credits expire after 30 days |
| DeepSeek | No free tier verified | Yes, paid API | Default: `deepseek-flash`. Peak prices; off-peak is half |
| Mistral | No free tier verified | Yes, paid API | Default: `mistral-small-latest` |
| xAI (Grok) | No free tier verified | Yes, paid API | Default: `grok-4.7` |
| OpenAI | No free tier verified | Yes, paid API | Default: `gpt-6-luna` |
| Anthropic | No free tier | Yes, paid API | Default: `claude-haiku-5-5` |
| Custom endpoint | Depends on the endpoint | Optional | Any OpenAI-compatible URL. HTTPS, or HTTP on loopback |

**The one-setting rule:** you only need to choose the provider. `keyhush init`
fills in the endpoint and a default model where one exists, saves your key in
the OS keychain, and remembers your choice. Switch later with `/provider`;
change the model with `/model`.

Free tiers change. Check the provider's docs before you rely on one. Use
`/models` to see what your key can access today.

## What you can do today (v0.6.0)

Simple by default. Start with `keyhush init`, then `keyhush`, and chat. The rest
is there when you want it.

The terminal has a small welcome banner, a rounded input box, a thinking spinner
with words like Simmering…, and streamed markdown replies with colour. Pick a
look with `/theme hush`, `/theme dark`, `/theme light`, `/theme plain` or
`/theme contrast`. The default is hush teal. Screen reader mode skips the banner
and input box and prints plain text; see [Accessibility](#accessibility).

v0.6.0 adds more providers (DeepSeek, Mistral, xAI, Together AI, Cerebras,
LM Studio and llama.cpp), a first-run masked key scan, and `/doctor` for quick
troubleshooting. The default first-run flow stays simple: choose a provider,
paste a hidden key when the provider needs one, pick a model, and chat.

From the shell:

| Command | What it does |
| --- | --- |
| `keyhush`, `keyhush chat` | Start chatting. In a terminal with no config, setup starts first |
| `keyhush --accessible`, `keyhush chat --accessible` | Start chatting in screen reader mode: plain line-by-line output, no spinner animations, no box drawing and no ANSI escapes. Also works with `keyhush serve --accessible` and `keyhush init --accessible`; same as `KEYHUSH_ACCESSIBLE=1` and the saved `/a11y on` setting. See [Accessibility](#accessibility) |
| `keyhush "<prompt>"` | One-shot: send one prompt, stream the reply to stdout, then exit. Does not start the chat screen |
| `keyhush -- "<prompt>"` | End-of-options one-shot: send everything after `--` as the prompt, even if it starts with `-` or looks like a command, for example `keyhush -- "-1 + 1"`. Only `--version` and `--help` are special as the first argument |
| `git diff \| keyhush "review this"` | One-shot with piped stdin: send the piped text plus the prompt |
| `echo "explain this" \| keyhush` | One-shot with piped stdin only: send the piped text as the prompt |
| `keyhush init`, `keyhush login` | Guided setup: shows saved keys masked (env and keychain), then provider, hidden key input, model. Add `--skip-scan` (or set `KEYHUSH_SKIP_KEY_SCAN=1`) to skip the saved-key scan |
| `keyhush logout [provider]`, `keyhush forget [provider]` | Remove a saved key from the OS keychain and the fallback file. Default is the active provider. It does not unset environment variables; it names any variable that is still set |
| `keyhush serve [--lan] [--port N] [--host ADDR] [--accessible]` | Start the phone chat page on this PC. This PC only by default. `--accessible` prints plain pairing messages without a QR code or colour. See [Use it from your phone](#use-it-from-your-phone) |
| `keyhush --version`, `keyhush -v`, `keyhush version` | Print the version |
| `keyhush --help`, `keyhush -h`, `keyhush help` | Print help |

Inside chat:

| Command | What it does |
| --- | --- |
| `/help` | Show the command list (a plain list with no padded columns in screen reader mode) |
| `/doctor` | Check keyhush (version, Node.js version, config health) and each configured provider (key present, reachable, model valid). Prints a short pass/fail line per check with a next step when something fails |
| `/provider [name]` | List providers and their saved state, or switch provider. Conversation history is kept. New cloud providers list models to pick from; LM Studio and llama.cpp pick from the running local server like Ollama |
| `/model [id]` | Show the current model, or set one for this provider. The model is remembered per provider |
| `/models [all\|filter]` | List models. OpenRouter shows free models by default; `/models all` shows paid ones too, and `/models <filter>` filters the list. DeepSeek, Mistral, xAI, Together AI and Cerebras list chat models. Ollama, LM Studio and llama.cpp list local models from the running server |
| `/status` | Show provider, model, theme, screen reader mode, masked key and its source, endpoint, history size, and the loaded memory file (for example `KEYHUSH.md`) |
| `/theme [name]` | List themes or switch between `hush`, `dark`, `light`, `plain` and `contrast`. `contrast` is a high contrast theme for dark and light terminals (alias `high-contrast`). Saved in your config |
| `/a11y [on\|off]` | Show screen reader mode status, or turn it on or off. Saved in your config. `--accessible` or `KEYHUSH_ACCESSIBLE=1` also turns it on |
| `/memory [init]` | Show whether a `KEYHUSH.md` memory file is loaded, or create a starter `KEYHUSH.md` in the current folder |
| `/image <path>` | Attach a local image (PNG, JPEG, GIF or WebP, up to 5 MB) to the next message for vision models. Use `/image off` (aliases `clear`, `remove`, `none`) to remove an attached image |
| `/cost [cap <amount>\|off]` | Show estimated session tokens and cost, or set or clear a spend cap in the provider's currency (plain number, for example `/cost cap 0.50`) |
| `/compare [question]` | Send one question to two models at once. `/compare a \| b` sets a pair; `/compare a, b :: question` runs an explicit pair; plain `/compare question` uses the remembered pair or the current model plus another ready model |
| `/duo [task]` | One model writes, a second checks for mistakes and gives a verdict and fixes. `/duo writer \| checker` sets the pair; `/duo writer \| checker :: task` runs an explicit pair |
| `/swarm [task]` | Send a task to 3 or more models in parallel, then one model merges the answers. Shows cost estimates first and asks `Run? [y/N]`; `/swarm m1 \| m2 \| m3` sets the workers |
| `/undo` | Remove your last message and the assistant reply from conversation history, including after `/compare`, `/duo` or `/swarm` |
| `/clear` | Clear the conversation, undo history and any attached image |
| `/exit`, `/quit` | Quit |

- `Ctrl+C` while a reply is streaming stops that reply cleanly and returns to
  the prompt without exiting keyhush. The partial turn is discarded.
- `Ctrl+C` at an empty prompt exits keyhush, as before. `Ctrl+D` or the end of
  piped input also exits.
- `Tab` completes slash commands and arguments so a keyboard-only user never
  has to type them in full. It completes command names, theme names, provider
  IDs, `/a11y on|off`, `/memory init`, `/models all`, `/cost cap`, and configured
  `provider:model` targets for `/compare`, `/duo` and `/swarm`. With several
  matches, keyhush lists the choices.
- `/compare`, `/duo`, `/swarm`, `/undo` and the `/swarm` `Run? [y/N]` prompt
  all work with the keyboard (`y`, `n` or Enter).
- A turn is added to history only after the reply completes. A failed or stopped
  turn is not kept.
- `keyhush chat` still reads piped lines as chat input:
  `printf 'Explain rust ownership\n/exit\n' | keyhush chat`. A bare `keyhush`
  with piped stdin is one-shot mode instead. See the next section.

These are all the slash commands today, including `/doctor`, `/theme`, `/a11y`,
`/memory`, `/image`, `/cost`, `/compare`, `/duo`, `/swarm` and `/undo`.
`/agent`, `/file` and the rest are still planned; see
[Coming next](#coming-next).

### First-run masked key scan

On first run, and every time `keyhush init` runs, keyhush checks whether keys
are already saved in environment variables, the OS keychain or the owner-only
fallback file. It shows each one masked, for example `sk-...4f2a` (never the
full key) and where it came from, so you know what is set up before you choose
a provider. Local providers (Ollama, LM Studio, llama.cpp) use no key and are
not listed.

- Skip the scan with `keyhush init --skip-scan`, `keyhush --skip-scan`, or
  `KEYHUSH_SKIP_KEY_SCAN=1`.
- In chat, the scan shows once after you upgrade, then remembers that in
  `config.json` (`keyScanShown`).
- Screen reader mode and `NO_COLOR` are respected: the scan prints plain lines
  with no colour or box drawing.
- A locked or missing keychain is reported in plain words without printing any
  key value.

### `/doctor`

Run `/doctor` in chat when something is not working:

- Checks the keyhush version, the Node.js version (20.3 or newer is needed) and
  the config file health (valid config, active provider and model, custom base
  URL when needed).
- Checks each configured provider: the active provider, any provider with a
  saved or environment key, and local providers with a saved model. For each one
  it checks that the key is present (shown masked), that the provider is
  reachable (a model-list request), and that the chosen model is valid
  (including provider aliases).
- Prints one short pass or fail line per check. A failing line says what went
  wrong and what to do next, using the same plain-language errors as the rest
  of keyhush.

### Pipe and one-shot mode

Send one prompt from a script or a pipe. keyhush does not start the chat screen,
does not run setup and never prompts for a key.

```bash
git diff | keyhush "review this"
echo "explain this" | keyhush
keyhush "summarise README.md"
```

- Piped stdin and the prompt text go to your configured provider and model as
  one message. Exit code `0` means success, `1` means an error, and `2` means
  there was nothing to send.
- Piped stdin is capped at 1 MiB (1,048,576 bytes). Larger input stops with a
  clear error and exit code `1`.
- Put `--` before a prompt that starts with `-` or looks like a command, for
  example `keyhush -- "-1 + 1"` or `keyhush -- logout`. Everything after `--`
  is sent as the prompt.
- It uses the same config, provider, model and key storage as chat. If there is
  no config or no key, it stops with a clear message that tells you to run
  `keyhush init`.
- The spinner writes to stderr only when stdout is a terminal. When stdout is
  piped or redirected, the reply is plain text with no spinner and no colour.
  Screen reader mode (`--accessible`, `KEYHUSH_ACCESSIBLE=1` or `/a11y on`) or
  `NO_COLOR=1` also turns off the spinner and prints plain text.
- A `KEYHUSH.md` memory file is included as context, and your spend cap applies.
  In pipe mode there is nobody to ask, so a request that would pass the cap
  stops with an error.
- Images are a chat command (`/image`), not a pipe flag.

### Project memory (KEYHUSH.md)

If a file named `KEYHUSH.md` exists in the current folder or a parent folder,
keyhush finds the nearest one, reads it, and adds it as context for chat and
pipe mode. Use it for project notes, rules and style hints, like `CLAUDE.md`.

- `/memory` shows whether a memory file is loaded and where it is.
- `/memory init` creates a small starter `KEYHUSH.md` in the current folder. It
  will not overwrite an existing file.
- `/status` shows a short memory line, for example `memory    KEYHUSH.md`.
- Keep it small, plain markdown and short. The whole file is sent to the chosen
  provider with your messages, so do not put secrets, keys or private data in it.
- Files are capped at 16 KB. A larger file is cut off and keyhush says so.
- Only regular files are used. A symlink named `KEYHUSH.md` is ignored and
  never read, so a repository cannot point keyhush at a file outside the project.
- Prompt injection is still possible in a memory file. Treat it as part of your
  own notes, and check what you put in it.

### Images in chat (`/image`)

`/image <path>` attaches one local image to your next message for models that
can see images.

- Supported files: PNG, JPEG, GIF and WebP, detected from the file contents.
  The limit is 5 MB per image. Missing files, folders, other file types and large
  files get a clear error.
- Vision works with OpenAI, Anthropic, Google Gemini, OpenRouter, Ollama and
  custom OpenAI-compatible endpoints. Groq and other providers do not support
  images in keyhush
  yet and gives a friendly error before you attach one.
- keyhush shows the file name and size and tells you it is attached. Send your
  next message to include it. `/image off` (also `/image clear`, `/image remove` or `/image none`) removes
  an attached image without clearing the chat, and `/clear` removes the
  attached image as well as the conversation history.
- The image is read from your PC and sent only to the provider you selected with
  that message. keyhush does not upload it anywhere else and does not write a
  copy into the config folder.
- Earlier images in the conversation are sent only to providers that support
  vision. If you switch to a provider without vision, keyhush replaces each old
  image with a short text marker instead of sending it.
- Model support varies. If a model cannot read images, the provider returns an
  error and keyhush shows a plain message.

### Spend cap and `/cost`

`/cost` shows the token usage and estimated cost for this chat session. `/cost`
uses a small editable price table in `src/cost/pricing.ts` with common models.
Prices are rough estimates, not live billing.

- `/cost` shows estimated input and output tokens, the request count, the
  estimated cost in the provider's currency (usually USD; the table also allows
  GBP), and your current cap.
- `/cost cap 0.50` sets a cap of `0.50` in the provider's currency for this
  provider. Use a plain number with no currency symbol. keyhush says which
  currency it means. `/cost cap off` clears the cap. Caps are saved per provider
  in `config.json`; no secret data is stored.
- Before each request keyhush estimates the cost. If that estimate would pass
  your cap in interactive chat, keyhush stops and asks whether to go over. Say
  `y` to continue or anything else to stop. Pipe mode cannot ask, so it stops
  with a clear error.
- Token counts come from the provider when it reports them. Otherwise keyhush
  estimates them from text length and labels them as estimates.
- When a model is not in the price table, keyhush says the cost is unknown
  instead of guessing. Free OpenRouter `:free` models and local models (Ollama,
  LM Studio, llama.cpp) show as free (0 cost). Prices were checked against
  official provider pages on 2026-12-17. The table includes common DeepSeek,
  Mistral, xAI, Together AI and Cerebras models; other models from those
  providers say pricing is unknown.
- Prompt-length tiers apply to OpenAI `gpt-6-luna` (higher rates above 272K
  input tokens) and Anthropic `claude-haiku-5-5` (higher rates above 100K input
  tokens). The higher rate applies to all tokens in that request. Nonexistent
  `gpt-6`, `gpt-6-mini` and `gemini-3.5-pro` rows were removed.
- A cap is a guard rail, not a bill. Providers may change prices, cache tokens
  or charge for extras. Check your provider dashboard for real costs.

### Multi-model commands (`/compare`, `/duo`, `/swarm`)

These commands use the same providers, keys, project memory (KEYHUSH.md) and
spend caps as normal chat, and add each finished exchange to chat history for
later messages. Name a model as `provider:model` to use another provider, or
give just a model ID to use the current provider. A model must be set up first
(a saved model, and a key where the provider needs one); otherwise keyhush
stops with a clear error before sending. Custom endpoints also need their base
URL; local providers (Ollama, LM Studio, llama.cpp) need no key.

**`/compare`** sends the same question to two models at once.

```text
/compare providerA:modelA, providerB:modelB :: Which answer is clearer?
/compare groq:openai/gpt-oss-120b | openrouter:meta-llama/llama-3.3-70b-instruct
/compare Which answer is clearer?
```

- `/compare` alone shows the remembered pair and a hint.
- `/compare a | b` remembers a pair. Provider-qualified models work across
  providers; unqualified model IDs use the current provider.
- `/compare a, b :: question` runs an explicit pair and remembers it.
- `/compare question` uses the remembered pair. If no pair is set, it uses the
  current model plus another ready configured model (or two ready models if
  the current one is not ready).
- Both answers stream one after another, clearly labelled (the second reply is
  held until the first finishes so the sections do not mix on screen). A final
  summary block shows time, token usage and estimated cost for each model, plus
  which model was faster. Unknown prices are labelled unknown, and each
  completed call counts in `/cost`.

**`/duo`** uses one model as the writer and a second as the checker.

```text
/duo writer | checker
/duo groq:openai/gpt-oss-120b | openrouter:meta-llama/llama-3.3-70b-instruct :: Review this function
/duo Review this function
```

- `/duo writer | checker` remembers the pair, and `/duo` alone shows it.
- `/duo writer | checker :: task` runs an explicit pair and remembers it.
- `/duo task` uses the remembered pair, or the current model plus another ready
  model if no pair is set (or two ready models if the current one is not
  ready).
- Stage 1 is the writer's answer or code. Stage 2 is the checker's review, with
  a verdict and fixes for mistakes or missing facts. Both stages are shown
  clearly, and each completed call counts in `/cost`.

**`/swarm`** sends a task to three or more models in parallel, then one model
merges the best parts into a single final answer.

```text
/swarm groq:openai/gpt-oss-120b, openrouter:meta-llama/llama-3.3-70b-instruct, ollama:gemma4 :: Compare these plans
/swarm groq:openai/gpt-oss-120b | openrouter:meta-llama/llama-3.3-70b-instruct | ollama:gemma4
/swarm Compare these plans
```

- `/swarm m1 | m2 | m3` (or a provider-qualified comma list) remembers the
  worker models. Add `-> merger` to remember the merger model too.
- `/swarm m1, m2, m3 :: task` runs an explicit set and remembers the workers;
  add `-> merger` before `::` to choose and remember the merger. Without
  `-> merger`, the merger is your current model (or the first worker if the
  current model is not ready).
- `/swarm task` uses the remembered set, or a sensible default of three ready
  configured models. Its merger is the remembered merger if one was set, then
  your current model, then the first ready worker.
- Before any request, keyhush shows an estimate of input and output tokens and
  cost for every model (workers and merger), then asks `Run? [y/N]`. Nothing is
  sent and saved model choices are not changed unless you answer `y` or `yes`.
  Unknown prices are labelled unknown, and warnings appear if an estimate would
  pass a spend cap; answering `y` to `Run? [y/N]` is also your go-ahead to pass
  that cap. For `/compare` and `/duo`, a cap breach asks before going over in
  interactive chat and stops when keyhush cannot ask, like normal chat; a
  stopped cap check does not save an explicit pair.
- On `y`, the workers run in parallel. Each reply is shown as a short collapsed
  preview, then the merger writes the final answer using the successful replies.
  If a worker fails while answering, the others continue, the failed model is
  named, and the merger still runs with the replies that worked. A missing key
  or endpoint is caught before the estimate instead. Each completed call counts
  in `/cost`.

### Undo (`/undo`)

`/undo` removes your last message and the assistant reply from the
conversation history, so your next message goes out as if that exchange never
happened.

- It removes the whole last exchange, including after `/compare`, `/duo` or
  `/swarm`.
- keyhush prints what it removed. If there is nothing to undo, it says so.
- `/clear` clears the conversation, undo history and any attached image.
- Undo changes only the in-memory conversation context. Tokens already used and
  spend already counted stay in `/cost`, and the provider's own logs or billing
  are not changed.

## Accessibility

keyhush stays terminal-first, free and account-free. Normal output is unchanged
for everyone else. These options make it usable with a screen reader, high
contrast or no colour, and with the keyboard alone.

### Screen reader mode

Turn it on in any of these ways:

```bash
keyhush --accessible             # also: keyhush chat --accessible
keyhush serve --accessible       # plain pairing message, no QR code
keyhush init --accessible
KEYHUSH_ACCESSIBLE=1 keyhush     # 0, false, no or off turns it off
```

Inside chat, `/a11y on` turns screen reader mode on and `/a11y off` turns it
off. The setting is saved in `config.json`. `/a11y` with no argument shows the
status. A flag or environment variable overrides the saved setting and says so.

In screen reader mode keyhush:

- turns off animated spinners and live redrawing. Output prints line by line as
  plain text, wrapped to the terminal width, with no cursor rewrites or
  reprinting the whole block.
- emits no ANSI escape codes, skips the welcome banner, box drawing and tables,
  uses plain labels instead of padded columns and box characters, shows `/help`
  as a clean list, and wraps replies to the terminal width.
- applies this to chat replies, `/compare`, `/duo`, `/swarm`, `/doctor`, the
  first-run key scan, errors, cost cap warnings and `keyhush serve` pairing
  messages. One-shot/pipe mode uses plain output when the flag or environment
  variable is set.
- uses plain-language errors (see below).
- `TERM=dumb` skips spinner animations automatically, with or without screen
  reader mode.

### Colour and contrast

- `NO_COLOR=1 keyhush` respects the [NO_COLOR](https://no-color.org/) standard:
  keyhush emits no ANSI colour, cursor or box escape codes. Any non-empty
  `NO_COLOR` value disables colour. The plain line input is used instead of the
  box, and the spinner is turned off.
- `/theme contrast` (alias `/theme high-contrast`) switches to a high contrast
theme with explicit foreground and background colours that is readable on dark
and light terminals. It is saved in your config.
- `/theme plain` stays for plain output. `/theme hush`, `/theme dark` and
`/theme light` are unchanged. `/theme` lists all themes.

### Keyboard

- **Ctrl+C during a reply** stops that reply cleanly (the partial turn is
  discarded) and returns to the prompt without exiting keyhush.
- **Ctrl+C at an empty prompt** exits keyhush. `Ctrl+D` or the end of piped
  input also exits.
- **Tab** completes slash commands and arguments: command names, `/theme`
  names, `/provider` IDs, `/a11y on|off`, `/memory init`, `/models all`,
  `/cost cap|off`, and the configured `provider:model` targets for `/compare`,
  `/duo` and `/swarm` (including after `|`, `,` or `->`). With several
  matches, keyhush lists the choices.
- `/compare`, `/duo`, `/swarm`, `/undo` and the `/swarm` `Run? [y/N]` prompt
  work fully from the keyboard. Type `y` or `yes` to run, `n` or Enter to stop.

### Plain-language errors

Every user-facing error says what went wrong and the next step in the same
short message, in simple English. Raw JSON, stack traces and raw provider codes
are replaced with a readable sentence, optionally with cleaned detail after it.
This covers a missing key, a rejected key, a model that was not found, a
network failure, a rate limit, a local server not running (Ollama, LM Studio or
llama.cpp), and the spend cap being reached.

## Providers

Default model IDs, endpoints and access labels follow official provider
documentation checked on **2026-12-17**. Providers change models, prices and
limits often. Use `/models` to see what your key can access today, and read the
linked docs before you rely on a free tier.

| Provider | Key and plan | Default model | Standard env var | Get a key | Official docs |
| --- | --- | --- | --- | --- | --- |
| OpenAI | Key required. Paid API. No free tier verified. | `gpt-6-luna` | `OPENAI_API_KEY` | [API keys](https://platform.openai.com/api-keys) | [Models](https://developers.openai.com/api/docs/models) |
| Anthropic | Key required. Paid API. No free tier. | `claude-haiku-5-5` | `ANTHROPIC_API_KEY` | [Console](https://platform.claude.com/) | [Claude models](https://platform.claude.com/docs/en/models/haiku-5-5/overview) |
| Google Gemini | Key required. Free tier available. On the free tier, content may be used to improve Google products. | `gemini-3.5-flash-lite` | `GEMINI_API_KEY` | [AI Studio keys](https://aistudio.google.com/api-keys) | [Text generation](https://ai.google.dev/gemini-api/docs/text-generation?generate-content=true) |
| Groq | Key required. Free plan with rate limits. | `openai/gpt-oss-120b` | `GROQ_API_KEY` | [Groq keys](https://console.groq.com/keys) | [Models](https://console.groq.com/docs/models) |
| OpenRouter | Key required. Free models available, with rate limits. | `openrouter/free` | `OPENROUTER_API_KEY` | [OpenRouter keys](https://openrouter.ai/settings/keys) | [Models API](https://openrouter.ai/docs/api_reference/models) |
| DeepSeek | Key required. Paid API. No free tier verified. | `deepseek-flash` | `DEEPSEEK_API_KEY` | [DeepSeek keys](https://platform.deepseek.com/api_keys) | [Models and pricing](https://api-docs.deepseek.com/quick_start/pricing) |
| Mistral | Key required. Paid API. No free tier verified. | `mistral-small-latest` | `MISTRAL_API_KEY` | [Mistral keys](https://console.mistral.ai/api-keys/) | [Pricing](https://docs.mistral.ai/inference/pricing) |
| xAI (Grok) | Key required. Paid API. No free tier verified. | `grok-4.7` | `XAI_API_KEY` | [xAI console](https://console.x.ai/) | [Models](https://docs.x.ai/developers/models) |
| Together AI | Key required. Paid API. One free model listed (`Prism-ML/Ternary-Bonsai-27B`); account activation needed. | `MiniMaxAI/MiniMax-M3.1-Flash` | `TOGETHER_API_KEY` | [Together keys](https://api.together.ai/settings/api-keys) | [Available models](https://docs.together.ai/docs/serverless/models) |
| Cerebras | Key required. Paid API. New accounts get $5 trial credits (payment method needed, expires after 30 days). | `qwen-3.8-27b` | `CEREBRAS_API_KEY` | [Cerebras console](https://cloud.cerebras.ai/) | [Model catalog](https://inference-docs.cerebras.ai/models/overview) |
| Perplexity | Key required. Paid API (credits). No free tier verified. Uses the Orchestrator API; older Sonar chat completions ended 2026-09-27. | `perplexity/sonar` | `PERPLEXITY_API_KEY` | [Perplexity console](https://console.perplexity.ai/) | [Orchestrator quickstart](https://docs.perplexity.ai/docs/orchestrator/quickstart) |
| Cohere | Key required. Free trial key available (rate-limited). Command A+ paid per-token price is not published; production needs contact sales. | `command-a-plus-05-2026` | `COHERE_API_KEY` | [Cohere keys](https://dashboard.cohere.com/api-keys) | [v2 Chat streaming](https://docs.cohere.com/v2/reference/chat-stream) |
| Fireworks AI | Key required. Paid API. No free tier verified. | `accounts/fireworks/models/glm-5p3-flash` | `FIREWORKS_API_KEY` | [Fireworks keys](https://app.fireworks.ai/settings/users/api-keys) | [OpenAI compatibility](https://docs.fireworks.ai/tools-sdks/openai-compatibility) |
| DeepInfra | Key required. Paid API. No free tier verified. | `deepseek-ai/DeepSeek-V4-Flash-0731` | `DEEPINFRA_API_KEY` | [DeepInfra keys](https://deepinfra.com/dash/api_keys) | [Chat overview](https://docs.deepinfra.com/chat/overview) |
| Novita AI | Key required. Paid API with account credits. Some models may need account verification. | `deepseek/deepseek-v4.1-flash` | `NOVITA_API_KEY` | [Novita keys](https://novita.ai/settings/key-management) | [API overview](https://docs.novita.ai/api-reference/api-reference-overview) |
| Hyperbolic | Key required. Paid API. Personal accounts need the one-time Pro deposit ($5). | `glm-5.3-flash` | `HYPERBOLIC_API_KEY` | [Hyperbolic keys](https://www.hyperbolic.ai/) | [Inference overview](https://www.hyperbolic.ai/docs/inference/overview) |
| SambaNova | Key required. Free tier with daily limits; paid developer tier for higher limits. | `MiniMax-M3.1-Flash` | `SAMBANOVA_API_KEY` | [SambaNova keys](https://cloud.sambanova.ai/apis) | [Quickstart](https://docs.sambanova.ai/cloud/docs/get-started/quickstart) |
| NVIDIA NIM | Key required. Free hosted prototyping with rate limits; production use needs NVIDIA AI Enterprise. No published per-token price. | `nvidia/nemotron-3-ultra-550b-a55b` | `NVIDIA_API_KEY` | [NVIDIA keys](https://build.nvidia.com/settings/api-keys) | [LLM APIs](https://docs.api.nvidia.com/nim/reference/llm-apis) |
| Alibaba Qwen (DashScope) | Key required. Paid API (Model Studio international, Singapore shared domain). | `qwen4-max` | `DASHSCOPE_API_KEY` | [Model Studio keys](https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key) | [OpenAI compatibility](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope) |
| Z.ai (GLM) | Key required. Paid API (Standard API key). | `glm-5.4` | `ZAI_API_KEY` | [Z.ai keys](https://z.ai/manage-apikey/apikey-list) | [API introduction](https://docs.z.ai/api-reference/introduction) |
| Moonshot AI (Kimi) | Key required. Paid API; a minimum recharge is needed for international accounts. | `kimi-k3.1-pro` | `MOONSHOT_API_KEY` | [Moonshot keys](https://platform.moonshot.ai/console/api-keys) | [Chat API](https://platform.moonshot.ai/docs/api/chat) |
| MiniMax | Key required. Paid API (pay-as-you-go balance). | `MiniMax-M4` | `MINIMAX_API_KEY` | [MiniMax keys](https://platform.minimax.io/) | [OpenAI SDK](https://platform.minimax.io/docs/api-reference/text-openai-api) |
| SiliconFlow | Key required. Paid API (international console and key). | `deepseek-ai/DeepSeek-V4-Flash` | `SILICONFLOW_API_KEY` | [SiliconFlow keys](https://cloud.siliconflow.com/account/ak) | [Chat completions](https://docs.siliconflow.com/en/api-reference/chat-completions/chat-completions) |
| Ollama (local) | No key. Runs on your computer at `http://localhost:11434`. | A model you pulled, for example `gemma4` | none | No key needed | [Ollama API](https://docs.ollama.com/api/chat) |
| LM Studio (local) | No key. Runs on your computer at `http://localhost:1234/v1`. | A model loaded in LM Studio | none | No key needed | [OpenAI compatibility](https://lmstudio.ai/docs/developer/openai-compat) |
| llama.cpp (local) | No key. Runs on your computer at `http://localhost:8080/v1` by default. | A model served by llama-server | none | No key needed | [Server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) |
| Custom endpoint | Key optional. Any OpenAI-compatible endpoint. HTTPS only, except HTTP on loopback. | Any model the endpoint lists or you type | `KEYHUSH_CUSTOM_API_KEY` | Depends on the endpoint | [Custom endpoints](#custom-endpoints) |

GitHub Models is not included. GitHub fully retired the Models playground,
model catalog, inference API and BYOK on 2026-07-30
([retirement notice](https://github.blog/changelog/2026-07-30-github-models-is-now-retired)),
so there is no GitHub-token inference endpoint to call.

How keys and defaults resolve:

- Every cloud provider checks `KEYHUSH_<PROVIDER>_API_KEY` first (for example
  `KEYHUSH_GROQ_API_KEY`), then the standard env var in the table. A small set of
  aliases works in commands: `google` to `gemini`, `claude` to `anthropic`,
  `local` to `ollama`, `openai-compatible` to `custom`, `grok` to `xai`,
  `together-ai` to `together`, `lm-studio` to `lmstudio`, `llama.cpp` or
  `llama-cpp` to `llamacpp`, `pplx` to `perplexity`, `fireworks-ai` to
  `fireworks`, `dashscope` or `alibaba` to `qwen`, `glm` or `zhipu` to `zai`,
  `kimi` to `moonshot`, `nim` or `nvidia-nim` to `nvidia`, `novita-ai` to
  `novita`, and `silicon-flow` to `siliconflow`.
- Custom endpoints check only `KEYHUSH_CUSTOM_API_KEY`. They never borrow
  `OPENAI_API_KEY` or another provider's variable.
- OpenRouter's model catalog is public. keyhush fetches it without your key; the
  key is sent only for chat. A model counts as free only when its prompt,
  completion and request prices are all zero.
- Most cloud providers list chat models during setup and with `/models`, using
  one request to their model-list endpoint. Groq hides Whisper, TTS and prompt
  guard; Mistral, xAI, Together AI, Cerebras, Perplexity, DeepInfra, Novita,
  Hyperbolic, SambaNova, NVIDIA NIM, Z.ai, Moonshot AI, MiniMax and SiliconFlow
  hide obvious non-chat entries such as embeddings, image, audio and video.
  Fireworks AI uses its documented Gateway list
  (`GET https://api.fireworks.ai/v1/accounts/fireworks/models?filter=supports_serverless=true`,
  returning `models[]` with `name` and `displayName`). Alibaba Qwen uses the
  DashScope list at `GET https://dashscope-intl.aliyuncs.com/api/v1/models`
  (returning `output.models[]`). Cohere uses
  `GET https://api.cohere.com/v1/models?endpoint=chat`. SiliconFlow asks for chat
  models with `?sub_type=chat`. Z.ai does not publish a model-list endpoint in
  its docs; keyhush calls its OpenAI-style `GET /api/paas/v4/models` endpoint
  (it answers 401 without a key). OpenAI, Anthropic and Gemini let you type a
  model ID or use `/models`.
- DeepSeek, Mistral, xAI, Together AI, Cerebras, Perplexity, Fireworks AI,
  DeepInfra, Novita AI, Hyperbolic, SambaNova, NVIDIA NIM, Alibaba Qwen, Z.ai,
  Moonshot AI, MiniMax and SiliconFlow are OpenAI-compatible: they send your key
  as `Authorization: Bearer <key>` and stream replies from `/chat/completions`.
  Cohere uses the v2 Chat API (`POST https://api.cohere.com/v2/chat`) with its
  own stream adapter because native v2 SSE events are not OpenAI-shaped. Base
  URLs: DeepSeek `https://api.deepseek.com`, Mistral `https://api.mistral.ai/v1`,
  xAI `https://api.x.ai/v1`, Together AI `https://api.together.ai/v1`, Cerebras
  `https://api.cerebras.ai/v1`, Perplexity
  `https://api.perplexity.ai/orchestrator/v1`, Fireworks AI
  `https://api.fireworks.ai/inference/v1`, DeepInfra
  `https://api.deepinfra.com/v1/openai`, Novita AI
  `https://api.novita.ai/openai/v1`, Hyperbolic
  `https://api.hyperbolic.ai/inference/v1`, SambaNova
  `https://api.sambanova.ai/v1`, NVIDIA NIM `https://integrate.api.nvidia.com/v1`,
  Alibaba Qwen `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`, Z.ai
  `https://api.z.ai/api/paas/v4`, Moonshot AI `https://api.moonshot.ai/v1`,
  MiniMax `https://api.minimax.io/v1`, and SiliconFlow
  `https://api.siliconflow.com/v1`. Alibaba Qwen's shared domain is the legacy
  Singapore endpoint; a workspace-dedicated domain also works through Custom
  endpoint.
- Cohere's default `command-a-plus-05-2026` has no published paid per-token
  price (trial keys are free; production is contact sales), so `/cost` reports
  unknown for it. Command A and Command R7B rows are included. NVIDIA NIM
  hosted prototyping has no per-token price, so its rows are 0 with a note that
  production needs NVIDIA AI Enterprise. No price is ever guessed.
- `keyhush init` shows the nine most used cloud providers first, then **More
  cloud providers**, **Local models (no key)** and **Custom endpoint**, so the
  full list stays short and easy to scan. `/provider` lists all providers with
  parallel key lookup and aligned columns.
- Ollama, LM Studio and llama.cpp need no key. Ollama checks `GET /api/version`,
  lists installed models with `GET /api/tags`, and streams replies from
  `POST /api/chat` at `http://localhost:11434`. LM Studio and llama.cpp use the
  OpenAI-compatible `GET /models` and `POST /chat/completions` at
  `http://localhost:1234/v1` and `http://localhost:8080/v1`. Local providers
  never get an `Authorization` header. If a local server is not running,
  keyhush says so and gives the start command or setting to check. Recent
  llama.cpp builds listen on port 9931 by default: start `llama-server` with
  `--port 8080` for the built-in llama.cpp provider, or choose Custom endpoint
  with `http://localhost:9931/v1`.
- LM Studio and llama.cpp have no fixed default model. Setup and `/provider`
  list the model from the running server and let you pick it.
- If a key is removed or missing, `/provider <name>` may still switch; it warns
  that no key was found. The next message then stops with a clear error before
  any network request.

### Custom endpoints

Choose **Custom endpoint** in `keyhush init` and enter a base URL such as
`https://api.example.com/v1` or `http://127.0.0.1:1234/v1`.

- HTTPS is required. Plain `http://` is allowed only for `localhost`,
  `127.0.0.1` and `[::1]`.
- A URL with a username, password, `?query` or `#fragment` is rejected.
- keyhush calls `<base>/chat/completions` with `stream: true` and lists models
  from `<base>/models`. A trailing `/chat/completions` or `/models` on the base
  URL is stripped automatically.
- The key is optional. If you provide one, keyhush sends it as
  `Authorization: Bearer <key>` only to that base URL. If you skip the key, no
  `Authorization` header is sent.
- `KEYHUSH_CUSTOM_API_KEY` overrides a saved custom key. No other env var is used
  for custom endpoints.
- If model listing fails, setup asks you to type a model ID. Common
  OpenAI-compatible servers expose `/v1` as their base.

### Environment variables

| Variable | What it does |
| --- | --- |
| `KEYHUSH_<PROVIDER>_API_KEY` | Namespaced key for any cloud provider, for example `KEYHUSH_DEEPSEEK_API_KEY` or `KEYHUSH_XAI_API_KEY`. Wins over saved keys |
| `DEEPSEEK_API_KEY`, `MISTRAL_API_KEY`, `XAI_API_KEY`, `TOGETHER_API_KEY`, `CEREBRAS_API_KEY` | Standard keys for the v0.6.0 cloud providers (plus `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`) |
| `PERPLEXITY_API_KEY`, `COHERE_API_KEY`, `FIREWORKS_API_KEY`, `DEEPINFRA_API_KEY`, `NOVITA_API_KEY`, `HYPERBOLIC_API_KEY`, `SAMBANOVA_API_KEY`, `NVIDIA_API_KEY`, `DASHSCOPE_API_KEY`, `ZAI_API_KEY`, `MOONSHOT_API_KEY`, `MINIMAX_API_KEY`, `SILICONFLOW_API_KEY` | Standard keys for the v0.6.1 cloud providers. Each also accepts `KEYHUSH_<PROVIDER>_API_KEY` first |
| `KEYHUSH_CUSTOM_API_KEY` | Optional key for a custom endpoint |
| `KEYHUSH_SKIP_KEY_SCAN` | Set to `1` to skip the saved-key scan on first run and in `keyhush init` (same as `--skip-scan`) |
| `KEYHUSH_CONFIG_DIR` | Config folder override (refused if it is inside a Git repo) |

Local providers (Ollama, LM Studio, llama.cpp) need no API key and read no key
environment variable.

## Privacy and security

**There is no keyhush server.** keyhush has no account system, no telemetry, no
analytics, no crash reporting, no update checks, no ads, and no proxy
configuration. Requests go directly from your machine to the endpoint of the
provider you selected. With `keyhush serve`, your phone talks only to your PC
over your local network or a VPN; the PC still makes the same direct provider
requests.

"Nothing leaves your machine" means there is no keyhush server and no telemetry.
Your chat messages do go to the provider you choose. This table lists exactly
what is sent:

| Action | Destination | What is sent |
| --- | --- | --- |
| Chat from the phone page (`keyhush serve`) | Your phone browser to your PC over your local network (or Tailscale) | Pairing code (during pairing), chat messages, commands and the session cookie. No API key. The PC then sends the message to the provider as in the next row |
| Send a chat message or one-shot prompt | The selected cloud provider's API endpoint | Your provider key in an auth header, the model ID, the conversation so far, any attached image, and the contents of `KEYHUSH.md` if one is loaded |
| Send a local chat message | `http://localhost:11434` (Ollama), `http://localhost:1234/v1` (LM Studio) or `http://localhost:8080/v1` (llama.cpp) | The model ID, the conversation, any attached image, and `KEYHUSH.md` if one is loaded. No key and no auth header. Requests go only to localhost |
| Send a custom-endpoint chat message | The HTTPS base URL you configured | The model ID, conversation, any attached image, `KEYHUSH.md` if one is loaded, and the key if you saved one |
| Use `/compare`, `/duo` or `/swarm` | Each selected model's endpoint (cloud provider, local server or your custom base URL) | For `/compare` and `/swarm` workers and the `/duo` writer: the task, chat history so far, and `KEYHUSH.md` if loaded. For the `/duo` checker: the task, the writer's draft, and `KEYHUSH.md` if loaded. For the `/swarm` merger: the task, the successful worker replies, and `KEYHUSH.md` if loaded. Each provider gets only its own key |
| Use `/undo` | Nothing is sent | Removes your last message and assistant reply from in-memory conversation history. `/clear` resets undo history |
| Attach an image with `/image <path>` | Nothing is sent when you attach | keyhush reads the file from your PC and keeps it in memory for the next message. It goes only to the selected provider with that message |
| `/models` or setup model picker | The selected provider | A model-list request (with your key, except OpenRouter's public catalog and local servers) |
| Setup with Ollama | `http://localhost:11434/api/version` | A local version check |
| Setup or `/provider` with LM Studio or llama.cpp | The local server (`GET /models`) | A local model-list request. No key and no auth header |
| Setup with custom endpoint | The base URL you typed | `GET <base>/models` (with the key if you saved one) |
| First-run masked key scan | Nothing is sent | Reads your environment variables, OS keychain and owner-only fallback file on this PC only. Prints masked keys such as `sk-...4f2a`, never a full key |
| `/doctor` | Only the model-list endpoints of configured providers (active provider, providers with a key or env key, local providers with a saved model) | A model-list request per configured provider using its own key if it needs one, plus local checks: version, Node.js, config. Local servers are contacted on localhost only. Keys are shown masked |

- **Conversation history stays in memory** for the session, and for each paired
  phone session. It is sent to the provider with each message so the model has
  context. It is not written to disk. keyhush does not write transcripts or log
  files. `keyhush serve` does not log chat text.
- **Provider handling is up to the provider.** Messages you send are processed
  under that provider's terms, retention policy and account settings. Gemini's
  free tier may use content to improve Google products (checked 2026-12-16);
  paid tiers and other providers differ, so check their docs. Local models
  (Ollama, LM Studio, llama.cpp) stay on your machine. A custom endpoint is run
  by whoever you point it at.
- **Multi-model commands send to more than one provider.** `/compare`, `/duo`
  and `/swarm` send your task and the context needed to each model you choose.
  Only send what you are happy to share with every selected provider.
- **Do not paste secrets into chat.** Prompts are sent to the provider and are
  not redacted. keyhush protects API keys from accidental display; it does not
  scan your messages for sensitive content.
- **Redirects are refused.** Every provider request uses `redirect: 'manual'`,
  and any 3xx response is blocked so a key cannot follow a redirect to another
  host.
- **Keys stay with their provider.** The key is sent only to the endpoint of the
  selected provider: OpenAI keys to OpenAI, Groq keys to Groq, DeepSeek keys to
  DeepSeek, and so on. OpenRouter's key is used for chat only. Gemini sends its
  key in the `x-goog-api-key` header, not in a URL. Ollama, LM Studio and
  llama.cpp never get an auth header. Custom endpoints get only the key saved
  for `custom` or `KEYHUSH_CUSTOM_API_KEY`.

### How keys are stored and protected

Short version: env var first, then your OS keychain, then an owner-only fallback
file when no keychain exists. `keyhush serve` uses the same lookup on the PC and
never sends a key to the phone browser.

**Lookup order:**

1. **Environment variable.** `KEYHUSH_<PROVIDER>_API_KEY`, then the standard
   variable for that provider. For custom endpoints, only
   `KEYHUSH_CUSTOM_API_KEY`. An env var wins over a saved key.
2. **OS keychain**, via `@napi-rs/keyring`. Service name `keyhush`, account name
   is the provider ID. On Linux, keyhush uses the Secret Service store
   (gnome-keyring, KWallet, KeePassXC).
3. **Owner-only fallback file**, only when the keychain is unavailable.

What "unavailable" means:

- The keychain library is missing, or no keychain store exists on this system:
  keyhush falls back to the file and says so.
- The keychain exists but is locked or denies access: keyhush stops with an
  error. It does **not** fall back to the file.
- Once a key is saved to the keychain, any stale copy in the fallback file is
  removed, so a key is not kept in two places.

| Item | Where |
| --- | --- |
| Config folder (Linux) | `~/.config/keyhush` or `$XDG_CONFIG_HOME/keyhush` |
| Config folder (macOS) | `~/Library/Application Support/keyhush` |
| Config folder (Windows) | `%APPDATA%\keyhush` |
| Override | `KEYHUSH_CONFIG_DIR` |
| Config | `config.json` in the config folder, mode `0600`, folder mode `0700` |
| Fallback keys | `credentials.json` in the config folder, mode `0600` (on Windows, an ACL that grants only the current user) |

- `config.json` holds only `version`, `provider`, the last model for each
  provider, the last model for each provider, an optional `customBaseUrl`, an
  optional `theme`, an optional `accessible` screen reader setting, an optional
  `keyScanShown` flag for the first-run key scan, optional `costCaps` (spend
  caps per provider), and optional `multi` model preferences for `/compare`,
  `/duo` and `/swarm` (canonical `provider:model` strings). It never holds keys,
  tokens, transcripts or images.
- The fallback file is plaintext. It exists only for systems without a working
  keychain (common on headless Linux, containers, SSH sessions and some remote
  desktops). Prefer an env var on shared machines, or unlock or install a Secret
  Service provider.
- keyhush refuses a config folder inside the current Git repository, inside the
  keyhush package folder, or inside the Git repository that contains the package
  folder. It checks the plain path and the resolved real path, so a symlink that
  points into a repo is refused too.
- `config.json` and `credentials.json` must be regular files. Symlinks and
  folders are refused. Permissions are reset to owner-only before the fallback
  file is read. Writes are atomic: a temporary file is created with owner-only
  permissions, synced, then renamed into place.
- Env vars are convenient for CI and temporary sessions, but they are visible to
  other processes that run as your user, and exports may be kept in shell
  history. keyhush never writes env vars to disk. `keyhush logout` removes saved
  keys; it cannot unset an env var, and it prints a note when one overrides the
  saved key.

### Honest limits and protections

- **Keys are masked.** Setup, banners, `/status`, `/provider`, `/doctor`, the
  first-run key scan, errors and crash output show a masked key only, such as
  `sk-...4f2a`. A `Secret` wrapper masks
  itself in strings, templates, JSON and `inspect`. Error text passes through a
  redactor that removes loaded keys (raw, URL-encoded and base64 forms) and
  common token shapes before display.
- **Provider error bodies are cleaned and shortened** before display; request
  headers and raw network errors are never shown. The CLI crash handlers print
  only redacted text.
- **Keys stay out of your project.** keyhush refuses config inside a project or
  repo, refuses symlinked config files, and uses atomic owner-only writes.
- `.gitignore` blocks `.env*`, `.npmrc`, `credentials.json`, `secrets.json`,
  `.keyhush/`, `*.key`, `*.pem`, `*.p12` and similar files. The pre-push hook
  (`.githooks/pre-push`) runs `npm run scan:secrets` on outgoing commits;
  `npm run hooks:install` enables it in your clone. CI runs the scan on every
  push and pull request.
- **The phone page is locked down.** The phone browser never receives an API
  key, not even a masked one. The session token lives in an HttpOnly,
  SameSite=Strict cookie; only its SHA-256 hash is stored on the PC. The
  one-use pairing code expires after 5 minutes. After 5 wrong tries that client
  gets a 60-second cooldown, not a global lock, and the code rotates. Pairing
  attempts are rate limited per client IP (20 per 5 minutes, HTTP 429 with
  `Retry-After`). The page loads no external scripts, fonts, CDNs or
  analytics and has no HTML forms. With `--lan`, traffic is plain HTTP and not
  encrypted on Wi-Fi: use trusted Wi-Fi or Tailscale, and never expose the port
  to the internet.
- Tests use fake keys built at runtime and mocked HTTP transports. No real
  provider key is stored in this repository.

Please report security problems privately. Read [SECURITY.md](SECURITY.md) for
the reporting steps, design notes, known limits and scope.

## What is tested in 0.6.0

- Automated tests cover key masking and redaction, config validation, the repo
  and symlink guard, key lookup order, keychain-unavailable fallback,
  keychain-denied behavior, owner-only file modes, custom URL validation,
  provider request shapes and stream parsing with mocked HTTP, redirect
  blocking, error sanitization, and the chat loop including `/model`,
  `/provider`, `/models`, `/status`, `/clear`, `/exit` and `Ctrl+C` during
  streaming.
- Terminal look tests cover the welcome banner, input box fallback and multi-line
  keys, spinner word selection and stop, markdown rendering and streaming, and
  theme selection and config validation.
- v0.3.0 tests with fake keys and mocked providers cover one-shot pipe mode
  (stdin plus prompt, clean stdout, spinner on stderr only for a terminal,
  exit codes, missing setup), `KEYHUSH.md` discovery, `/memory` and
  `/memory init`, `/image` checks and image parts for each vision provider,
  `/cost` estimates and caps, the ask-before-going-over flow, and CLI routing.
- v0.4.0 tests with fake keys and mocked providers cover `/compare` (explicit and
  remembered pairs, the same question sent to both models, summary with timing,
  tokens, cost and the faster model, clear setup errors), `/duo` (writer then
  checker, remembered pair, clear stages), `/swarm` (cost estimate and
  `Run? [y/N]` before any request, parallel workers, collapsed previews, merged
  answer, one failing model continuing with the others, remembered and default
  sets), `/undo` (normal and multi-model exchanges removed from later context,
  `/clear` resets undo), and multi-model config validation. No real keys or
  network calls are used.
- Serve tests cover `keyhush serve` with fake keys and a mocked provider:
  option parsing and the `--lan` warning, QR hiding on loopback, pairing code
  expiry rotation, one-time use with a brief lost-response retry, per-client
  cooldown and lockout rotation, session token expiry, unpair revocation and
  re-arm, shutdown, unpaired chat and command refusal, 409 on concurrent chat
  and commands, phone commands, per-session history, streaming, and that no key,
  token or pairing code appears in server responses or logs. The built-in QR
  encoder was checked with an external decoder during development.
- v0.6.0 tests with fake keys and mocked HTTP transports cover every new
  provider (streaming chat request URL, auth header, model body and model-list
  parsing with non-chat filtering, missing-key errors, and local LM Studio and
  llama.cpp with no auth header and plain not-running errors), pricing rows for
  the new providers and free local providers, the first-run masked key scan
  (environment variables, keychain, fallback file, key masking, skip flag and
  `KEYHUSH_SKIP_KEY_SCAN`, screen reader and `NO_COLOR` output), and `/doctor`
  checks (version, Node.js version, config health, missing key, unreachable
  provider, invalid model, aliases and masked output). No real keys or network
  calls are used.
- v0.5.0 tests with fake keys and mocked providers cover screen reader mode
  (`--accessible`, `KEYHUSH_ACCESSIBLE=1`, `/a11y on|off` saved in config), no
  ANSI escape codes and no spinner redraw in screen reader mode and with
  `NO_COLOR=1`, the `contrast` theme, skipping the banner, plain wrapped output
  and `/help`, Tab completion suggestions, `Ctrl+C` cancelling a streaming reply
  without exiting keyhush, plain-language errors, keyboard `/swarm`
  `Run? [y/N]`, `keyhush serve` accessible pairing messages, and pipe mode.
  A real screen reader, a physical high contrast terminal and live provider
  accounts were not exercised here.
- A manual pseudo-terminal smoke test ran the built CLI against a local mock
  OpenAI-compatible server: hidden key input, the fallback file (`0600` file and
  `0700` folder on Linux), streamed replies, multi-turn history, `/models`,
  `/status`, `/model`, `/clear`, `/exit`, piped mode, and no fake key in output.
- Phone app tests with fake keys and a mocked provider cover the safe
  `/api/providers` and `/api/models` endpoints (auth, redaction, and no key or
  masked key in responses), pairing attempt rate limiting and per-client
  cooldown (HTTP 429 with `Retry-After`), the one-use code with lost-response
  retry, 5-minute expiry and code rotation, re-arm after Unpair, session expiry,
  concurrent chat/command 409 responses, touch newline behavior, Clear and
  Unpair confirmations, static asset content types and cache headers, and the
  manifest, icons, keys helper and service worker assets.
- The phone app was checked in a Chromium browser at a 390 px phone viewport and
  at desktop width against a local `keyhush serve` with a mocked provider:
  pairing, streamed markdown replies, fenced code blocks with Copy, stop, new
  chat, multi-line input, the help sheet, provider and model controls, `/status`
  without a key, plain-English missing-key and model-not-found errors, install
  metadata, and service worker registration. A local DOM harness against the
  real serve server also checked wrong-code errors, session expiry and Pair
  again, unpair, and the cannot-reach screen with Try again (a failed retry and
  recovery). A physical iPhone, a real iOS/Android screen reader and a cold
  offline launch over plain LAN HTTP were not exercised.
- The v0.2.0 packed tarball (`npm pack`) installed in a clean folder printed
  `keyhush 0.2.0` and served the phone page. CI runs the checks on Node 20, 22
  and 24.
- Terminal smoke tests run the built CLI against a local mock provider: a piped
  one-shot prompt with clean stdout, `/image` attachment with a mock vision
  reply, and v0.4.0 `/compare`, `/duo`, `/swarm` (cost estimate, `Run? [y/N]` and
  merged reply) and `/undo` against the mock server. Pricing figures in
  `src/cost/pricing.ts` are rough editable estimates and are not checked against
  live provider bills.
- **Not exercised live in this repository:** real API calls to OpenAI,
  Anthropic, Gemini, Groq, OpenRouter, DeepSeek, Mistral, xAI, Together AI or
  Cerebras; vision or multi-model requests to real providers; a real OS keychain
  on macOS, Windows or a Linux desktop; Windows ACLs; a live Ollama, LM Studio
  or llama.cpp server; a physical phone on a real Wi-Fi, LAN or Tailscale
  network; and OS firewalls. Endpoints, default models and prices were checked
  against official provider docs on 2026-12-17, and the v0.6.0 provider tests
  use mocked HTTP, not live accounts or local servers. Those paths follow
  official docs or setup notes and are covered by tests with fakes where
  possible. Please report anything that does not match the real service.

## Coming next

Planned, not in 0.6.0 yet. No dates are promised.

- **Files and context.** `/file`, `/context`.
- **Workflow and safety.** `/agent` (asks before each shell command or file
  edit).
- **Sessions and export.** `/resume`, `/export`.
- **Custom-endpoint presets.** A custom OpenAI-compatible URL already works.

## Development

Simple by default, powerful when you want it. These commands are for working on
keyhush itself or checking your own fork. They are not needed for normal use.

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
src/app.ts               command routing (chat, pipe/one-shot, serve, init, logout, help, version)
src/accessibility.ts     screen reader mode resolution (flag, env var and saved config)
src/doctor.ts            /doctor checks for keyhush, config and configured providers
src/commands/            chat session, pipe/one-shot mode, guided setup wizard, serve command
src/config/              config, paths and repo guard, key store and keychain backend
src/memory.ts            KEYHUSH.md project memory discovery, starter file and context
src/image.ts             local image checks and loading for /image
src/multimodel.ts        model targets, prompts and helpers for /compare, /duo and /swarm
src/cost/                editable price table, token and cost estimates, spend cap
src/providers/           provider catalog, HTTP/SSE/NDJSON handling, provider adapters
src/security/            masking, Secret wrapper, redaction
src/serve/               phone web server, pairing and sessions, built-in QR, page assets
src/ui/                  terminal prompts, line and plain input, completion, wrapping, colors
test/                    unit tests with fake keys and mocked HTTP
scripts/                 test runner, secret scanner, hook installer
assets/                  mascot and README images
.githooks/pre-push       pre-push secret scan
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request. Security
first: no real keys, no telemetry, no proxies, and keep dependencies minimal.

## License

[MIT](LICENSE) © 2026 Ventqe. keyhush is not affiliated with OpenAI, Anthropic,
Google, Groq, OpenRouter, Ollama, DeepSeek, Mistral, xAI, Together AI, Cerebras,
LM Studio or llama.cpp.
