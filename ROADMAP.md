<!-- keyhush roadmap source. One line: the live version comes from package.json; each "## vX.Y.Z — Title" block is a planned release and each "- **Name**: description" line is one item. Add a release or bump package.json, then run `node scripts/sync-site.mjs` (the Sync site workflow does this on main). -->

# keyhush roadmap

Planned releases after the current version. No dates are promised. Every item
below is planned, not live yet.

## v0.5.0 — More providers, safer setup

- **More providers**: DeepSeek, Mistral, xAI, Together, Cerebras, LM Studio and llama.cpp.
- **First-run masked key scan**: Checks for saved keys on first run and shows them masked.
- **`/doctor`**: Checks keyhush, your key and your provider.

## v0.6.0 — Agent and files

- **`/agent`**: Asks for your okay before each action.
- **`/context`**: Shows what fills the context window.
- **`/file`**: Adds a local file to the chat.
- **`/resume`**: Picks up an earlier chat.
- **`/export`**: Saves a chat to a file.
