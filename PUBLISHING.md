# Publishing keyhush to npm

These steps are for the maintainer only. You need Node.js 20.6 or newer
(22 or 24 is best), Git and an npm account with access to the `keyhush`
package. The commands work in Windows PowerShell.

Do not commit npm tokens, one-time codes or `.npmrc` files.

## 1. Get the latest main

Merge the packaging pull request first. Then open a new terminal:

```bash
git clone https://github.com/Ventqe/keyhush.git
cd keyhush
npm ci
```

If you already have a clone, run `git switch main` and `git pull` instead of
cloning. Check that `package.json` still says the version you want to publish.
Do not publish from an old copy of `main`.

## 2. Check the package

```bash
npm run check
npm pack --dry-run
```

`npm run check` runs the typecheck, tests, secret scan and build.

`npm pack --dry-run` prints the files that will go into the tarball. It must
contain only `dist/`, `README.md`, `LICENSE` and `package.json`.

`npm publish` runs `prepublishOnly` first. That runs `npm run check` again and
builds `dist/`, so a fresh checkout always publishes the built files.

## 3. Log in to npm

```bash
npm login
```

npm opens a browser page. Sign in and approve the login. If npm asks for a
one-time code from your authenticator app in the terminal, enter it. Check the
account:

```bash
npm whoami
```

It must print your npm username.

## 4. Publish

```bash
npm publish
```

`publishConfig` already sets public access. The browser may ask you to approve
the publish, or the terminal may ask for a one-time code. Enter the current
code from your authenticator app. You can also pass it in one command:
`npm publish --otp=123456`.

If npm says the version already exists, stop. Do not publish the same version
twice. Check the version in `package.json` first.

## 5. Check the result

```bash
npm view keyhush version
npx keyhush --version
```

If `npx` asks to install keyhush, type `y` and press Enter.

Then open <https://www.npmjs.com/package/keyhush> in a browser. Check that the
version, README and install command look right.

If `npx keyhush --version` prints an old version, run
`npx keyhush@latest --version` once, then try again.

## If something goes wrong

- If login fails, run `npm login` again.
- If the tarball has extra files, check the `files` list in `package.json`.
- If `npm run check` fails, fix the failure and merge it to `main` first. Do
  not skip the check.
