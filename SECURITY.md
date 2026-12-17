# Security policy

keyhush handles API keys, so security reports are welcome and taken seriously.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.2.x | Yes |
| 0.1.x | No |
| Older or unpublished builds | No |

## Report a vulnerability

**Do not open a public issue for a security problem.**

1. **Revoke or rotate any key that may have leaked first.** Do this in the provider's dashboard before anything else.
2. **Report privately through GitHub.** Use the repository's **Security → Report a vulnerability** button, or this link: [Report a vulnerability](https://github.com/Ventqe/keyhush/security/advisories/new). The maintainer must enable private vulnerability reporting on GitHub for this link to work. If it is not available, open a minimal public issue that asks for a private channel, and share no details there.
3. **Include:**
   - the keyhush version (`keyhush --version`), operating system, Node.js version, terminal, and the provider or endpoint involved;
   - steps to reproduce and the impact;
   - any suggested fix;
   - whether the report can be disclosed publicly, and when.

**Never include real API keys, tokens, private chat messages or personal data** in the report. Use fake values built for the report. If you must show that a key leaked, describe it (for example, "key appeared in the error text") and do not paste the key.

What to expect: the maintainer aims to acknowledge reports within 3 working days, will confirm the impact and severity, and will work with you on a fix and a disclosure date. Please give keyhush a reasonable chance to fix and release before public disclosure. There is no bug bounty program. Reporters are credited in the advisory and changelog if they want credit.

## Security design

Details are also in the README.

- **Key storage.** Keys are looked up in this order: provider environment variable, OS keychain (`@napi-rs/keyring`, service `keyhush`, account = provider ID), then an owner-only fallback file. A locked or denied keychain stops the operation; it never falls back to the file. The fallback file is used only when the keychain is unavailable, is created with mode `0600` in a `0700` folder (Windows: current-user-only ACL), and is removed when a key moves to the keychain.
- **Config never holds keys.** `config.json` stores only version, provider, saved model IDs and an optional custom base URL. Conversations stay in memory.
- **Repo guard.** keyhush refuses a config folder inside the current Git repository, the package folder, or the Git repository containing the package folder. It checks plain paths and real paths, so symlinks into a repo are refused. Config and credential files must be regular files; symlinks are refused. Fallback file permissions are reset to `0600` before reading. Writes are atomic.
- **Secret masking.** API keys are wrapped in `Secret`, which masks itself in `String()`, template literals, `JSON.stringify` and `util.inspect`. Setup, banners, `/status`, `/provider`, error messages and crash output show a masked key only.
- **Redaction.** `redactText` removes loaded secrets (raw, URL-encoded, base64) and common token shapes from error text before display. Provider error bodies are cleaned and shortened. Request headers and raw network errors are not echoed. CLI crash handlers redact unexpected errors and stacks.
- **Network boundary.** Requests go only to the selected provider's fixed endpoint (or the validated custom base URL), or to `http://localhost:11434` for Ollama. Every request sets `redirect: 'manual'`; 3xx responses are blocked so keys cannot follow redirects. No proxy agent is configured and proxy environment variables are not used. Gemini uses the `x-goog-api-key` header, not a URL query parameter. Ollama never receives an `Authorization` header. OpenRouter's public model catalog is requested without the key; the key is used only for chat. Custom endpoints check only `KEYHUSH_CUSTOM_API_KEY`, never another provider's env var. Custom base URLs must use HTTPS, or HTTP only on `localhost`, `127.0.0.1` or `[::1]`, and may not contain credentials, queries or fragments.
- **Phone remote (`keyhush serve`).** The server binds `127.0.0.1` by default; `--lan` and `--host` are opt-in and print a plain-HTTP warning. Pairing uses a random 6-digit single-use code that expires after 5 minutes and locks after 5 wrong tries. Session tokens are 256-bit random values stored only as SHA-256 hashes on the PC, sent in an HttpOnly, SameSite=Strict cookie, expire after 12 hours, and can be revoked by unpairing. The API never returns API keys or masked keys to the browser. Responses use a strict Content-Security-Policy and other security headers. API POSTs require JSON and same-origin requests. Server logs omit keys, tokens, pairing codes and chat text. `Ctrl+C` revokes all sessions and aborts streaming replies.
- **Phone transport.** `keyhush serve` uses plain HTTP and does not implement TLS. Use it only on a trusted local network, or over a VPN such as Tailscale. Never expose the port to the internet.
- **No telemetry.** There is no keyhush server, telemetry, analytics, crash reporting, update check, or advertising. keyhush does not write log files or transcripts.
- **Repository hygiene.** `.gitignore` blocks common secret files. `scripts/scan-secrets.mjs` scans tracked and untracked non-ignored files, or outgoing commits with `--revs`, for private key blocks and common API key shapes. It prints only location and rule name, never the matched text. `.githooks/pre-push` runs it before every push; CI runs it on every push and pull request. Tests and docs use fake or masked keys only.

## Known limitations

keyhush protects keys from accidental leaks into project files, config, logs, error output, transcripts, shell display and wrong network destinations. It is not a defense against a compromised device or account.

- **Same-user processes and administrators.** Malware, another process running as your user, or an administrator can read environment variables, inspect process memory, or read the plaintext fallback file when no keychain is available. Use a working keychain and a trusted machine.
- **Plaintext fallback.** When the OS keychain is unavailable (common on headless Linux, containers and some SSH sessions), the fallback file stores keys as plaintext JSON with owner-only permissions. It is not encrypted at rest. Prefer an env var on shared machines, or set up a Secret Service provider.
- **Providers receive your data.** The selected provider receives your API key and your messages by design. Provider logging, retention, training and account controls are governed by that provider's terms. On Gemini's free tier, content may be used to improve Google products (checked 2026-12-16); check current terms before sending sensitive data. A custom endpoint is operated by whoever runs it.
- **Prompts are not redacted.** Do not put passwords, keys or other secrets in chat messages. keyhush masks API keys in its own UI and errors, not in your prompt text.
- **Transport trust.** keyhush relies on Node.js TLS and the system certificate store. It does not pin certificates or defend against a compromised certificate authority, DNS or local network attacker on an HTTPS connection. Plain HTTP is allowed only on loopback for custom endpoints.
- **Plain HTTP on the phone page.** With `keyhush serve --lan`, the page, chat messages, pairing code and session cookie travel over plain HTTP on the local network. Anyone who can observe that network traffic (for example on public Wi-Fi or a compromised router) can read the session cookie and chat, and could reuse the cookie during its 12-hour lifetime. Use only a trusted Wi-Fi network, or Tailscale (or another VPN) outside home, and never forward the port to the internet. A compromised phone browser or device is out of scope, like other same-user risks.
- **Model output is untrusted text.** keyhush only displays replies. It does not run commands or tools. Review any command or code a model suggests before you use it.
- **Supply chain.** keyhush has one runtime dependency, `@napi-rs/keyring`, plus npm's resolution tree recorded in `package-lock.json`. No software can fully protect against a compromised dependency, Node.js runtime or operating system. Review dependency updates and run `npm audit` as part of your own review.
- **CI and forks.** The secret scanner is a pattern matcher, not a guarantee. It complements, but does not replace, GitHub secret scanning and push protection, which the repository owner should enable in the repository settings.

## Out of scope

- Reports that require an attacker who already has your user account, root or administrator access, physical access to an unlocked device, or control of your terminal or shell.
- Provider-side incidents: breaches, billing, quotas, rate limits, model behavior, content moderation, or provider retention and training practices.
- Keys or secrets that you pasted into a chat message, a public issue, a commit, or shell history yourself. Revoke them at the provider.
- Missing hardening that depends on a feature the project intentionally does not use, such as telemetry, a proxy, or a keyhush server.
- Vulnerabilities in Node.js, npm, the operating system, or a provider SDK that cannot be triggered through keyhush's own code.
- Denial of service against your own machine through very large prompts or replies, unless it exposes a separate security flaw.
- Attacks that depend on exposing the `keyhush serve` port to the internet, or on using it over an untrusted network against the documented warning.

## Recommended GitHub settings for maintainers

Enable these repository settings (the owner must do this in GitHub; they are not writable from this codebase):

- **Private vulnerability reporting** (Settings → Security), so the advisory link above works.
- **Secret scanning** and **push protection** (Settings → Security), so GitHub blocks known secret patterns before they are pushed.
- **Dependabot alerts** and automated dependency updates, so the single runtime dependency and dev tools stay current.
- Branch protection on `main` that requires the CI workflow to pass.
