import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2] ?? 'README.md';
let text = readFileSync(file, 'utf8');

const edits = [
  {
    old: `**2. Run the installer.** With Node.js 20.3 or newer and Git:

\`\`\`bash
npx github:Ventqe/keyhush init
\`\`\`

No Node.js yet? Use the [one-line installer](#install-without-nodejs)
instead.`,
    next: `**2. Run the installer.** With Node.js 20.3 or newer:

From npm:

\`\`\`bash
npx keyhush init
\`\`\`

Or install it globally:

\`\`\`bash
npm install -g keyhush
keyhush init
\`\`\`

Or run it straight from GitHub (npm builds it on first run, and Git is needed):

\`\`\`bash
npx github:Ventqe/keyhush init
\`\`\`

No Node.js yet? Use the [one-line installer](#install-without-nodejs)
instead.`,
  },
  {
    old: `Then start chatting:

\`\`\`bash
npx github:Ventqe/keyhush
\`\`\`

If you run \`keyhush\` in a terminal with no config yet, setup starts on its own.
In a pipe, it stops and tells you to run \`keyhush init\`.

> **Release status:** v0.6.0 is on GitHub, not on npm yet. Use
> \`npx github:Ventqe/keyhush\` (npm builds it on first run). After the owner
> publishes to npm, \`npx keyhush\` and \`npm install -g keyhush\` will work too.`,
    next: `Then start chatting:

\`\`\`bash
npx keyhush
\`\`\`

If you installed keyhush globally, run \`keyhush\` instead. If you run either in
a terminal with no config yet, setup starts on its own. In a pipe, it stops
and tells you to run \`keyhush init\`.

> **Release status:** v0.6.1. Install from npm with \`npx keyhush\` or
> \`npm install -g keyhush\`, or run \`npx github:Ventqe/keyhush\` straight from
> the repository.`,
  },
  {
    old: `Already have Node.js 20.3 or newer? Use the \`npx\` commands in
[Start in three steps](#start-in-three-steps).`,
    next: `Already have Node.js 20.3 or newer? You do not need this installer. Run
\`npx keyhush\`, or install it globally with \`npm install -g keyhush\`. The \`npx\`
commands in [Start in three steps](#start-in-three-steps) also work.`,
  },
];

for (const edit of edits) {
  if (!text.includes(edit.old)) {
    console.error(`Missing README text block: ${edit.old.split('\n')[0]}`);
    process.exit(1);
  }
  text = text.split(edit.old).join(edit.next);
}

writeFileSync(file, text);
