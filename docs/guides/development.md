# Development guide

For anyone who works on this repository, person or agent: what to install, which npm scripts exist, how the TypeScript toolchain is set up, what CI runs, how the web version is published, and how a release is made. Branch, commit and pull request rules are in [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Setup

You need:

- Node.js 26 (the current LTS) with the npm it ships. `.nvmrc` holds `26`, so `nvm use` or `fnm use` picks it. `.npmrc` sets `engine-strict=true`: with an older Node, `npm ci` stops with `npm error code EBADENGINE` and `Required: {"node":">=26"}`. The toolchain was set up with Node 26.13.0 and npm 11.20.0.
- git 2.32 or later, for the documentation check and its tests (they use `GIT_CONFIG_GLOBAL`). They were run with git 2.54.0.
- Only for the hardware spikes: macOS and ffmpeg (`brew install ffmpeg`), see [the capture tool](../features/capture-cli-user.md#before-the-first-run).

The documentation check runs without `npm ci`: `npm run docs-check` works on a fresh clone, because the check imports only Node built-ins ([decision](../decisions/docs.md#the-check-uses-only-node-built-ins-and-runs-with-node-type-stripping)). Everything else needs `npm ci` first.

```sh
git clone git@github.com:mateuszsikora/irvis.git
cd irvis
nvm use
npm ci
npm test
npm run docs-check
```

## npm scripts

Defined in the root [package.json](../../package.json). Run them from the repository root; pass options to the script after `--`, as in `npm run docs-check -- --base origin/<branch> -v`.

| Script | Command | What it does |
| --- | --- | --- |
| `npm run docs-check` | `node tools/docs-check/src/check-docs.ts` | Checks that every change on the branch carries its documentation. Options: `--base <ref>` (default `origin/main`, else `main`), `-v`, `--integrity-only`. See [the documentation contract](../features/docs-contract-user.md). Needs no `npm ci`. |
| `npm run capture` | `node tools/capture-cli/src/cli.ts` | The hardware capture tool; pass the command after `--`, as in `npm run capture -- list`. See [the capture tool](../features/capture-cli-user.md). Needs `npm ci`; `list`, `probe` and `capture` need macOS and ffmpeg. |
| `npm run spike:m1` | `node tools/capture-cli/src/cli.ts spike` | The interactive M1 spike on the camera ([M1 findings](../findings/m1.md)). Writes into `captures/`, which git ignores. |
| `npm run bench:irvis` | `node packages/core/test/benchmark/irvis.ts` | The `.irvis` codec benchmark on synthetic scenes: MB per minute, block modes, time per frame and the largest error at T = 0, 8 and 16 raw units ([how to read it](../irvis-format.md#benchmark)). Needs `npm ci`; takes about 10 seconds. `-- --level <0-9>` sets the deflate level (default 6). |
| `npm run decisions-index` | `node tools/docs-check/src/decisions-index.ts` | Rewrites [docs/decisions/README.md](../decisions/README.md) from the files in `docs/decisions/`; with `-- --check` it only reports. Needs no `npm ci`. |
| `npm test` | `vitest run` | Every Vitest project, the documentation check's tests included; see the [testing guide](testing.md). |
| `npm run lint` | `eslint --max-warnings 0 .` | ESLint; see [Lint and format](#lint-and-format). |
| `npm run format:check` | `prettier --check .` | Prettier, without changing files. |
| `npm run format` | `prettier --write .` | Prettier, rewriting the files. |
| `npm run typecheck` | `tsc --build` | Type-checks every TypeScript project. |
| `npm run ffmpeg:build` | `bash apps/desktop/ffmpeg/build.sh` | Builds the minimal LGPL ffmpeg of a desktop package into `apps/desktop/ffmpeg/dist/<target>/`; pass `-- mac-arm64`, `mac-x64`, `linux-x64`, `win-x64` or `source` (default: the host). Needs a C compiler, make, curl and xz; takes about 1.5 minutes on an M-series Mac. See [Bundled ffmpeg](../features/desktop-technical.md#bundled-ffmpeg). |
| `npm run ffmpeg:verify` | `node apps/desktop/ffmpeg/verify.mjs` | Checks that ffmpeg build; pass the same target. |
| `npm run package:desktop` | `npm run build && npm run package --workspace @irvis/desktop --` | Builds everything and packages the desktop app with electron-builder into `apps/desktop/release/`; options after `--` go to electron-builder, as in `-- --mac --arm64 --x64`. Needs `npm run ffmpeg:build` for every packaged target first. See [Packages](../features/desktop-technical.md#packages). |
| `npm run build` | `npm run build --workspaces --if-present` | The `build` script of every workspace that has one; today only `apps/web`, into `apps/web/dist/`. |

npm prints `> <command>` before a script's output.

## npm workspaces

The root `package.json` declares the workspaces `packages/*`, `apps/*` and `tools/*`; today they are `packages/core` (`@irvis/core`, which depends on `fflate` only), `apps/web` (`@irvis/web`), `tools/docs-check` (`@irvis/docs-check`, the documentation check, which depends on nothing) and `tools/capture-cli` (`@irvis/capture-cli`, the hardware capture tool, which depends on `@irvis/core` and node-usb, `usb`). A workspace depends on another with `"@irvis/<name>": "*"`, which npm links to the local directory. Packages export their TypeScript source and have no build step ([decision](../decisions/architecture.md#workspace-packages-are-consumed-as-typescript-source)). Which package may depend on which is enforced by a test ([core: technical](../features/core-technical.md#tests)).

The root scripts are listed under [npm scripts](#npm-scripts).

Every development tool is a `devDependency` of the root `package.json`; a workspace lists only what its own code imports.

The root `package.json` has two `overrides` entries.

`"minimatch@>=7.0.0 <11.0.1": "^11.0.1"` lifts every minimatch in the vulnerable range of [CVE-2026-118764](https://github.com/advisories/GHSA-g3hv-75wg-m249) to 11. Without it, electron-builder 26.18.0 would keep 10.x in `app-builder-lib` (which asks for `^10.2.5`) and 9.x in the `@electron/universal@2.0.3` that `app-builder-lib` pins (which asks for `^9.0.3`). Forcing a major outside those ranges is safe here because of what the two packages use: `app-builder-lib` builds `Minimatch` objects and reads `set`, `negate` and `match()`, and `@electron/universal` calls `minimatch(…, { matchBase: true })`; both work the same in 11. The key is a version range, not a parent package: an override nested under a parent, such as `"app-builder-lib": { "minimatch": … }`, applies to that package's whole subtree, so it would also lift the minimatch 3 that `dir-compare` needs. minimatch 3 and 5 are outside the range and stay as they are.

`"tar@>=7.0.0 <8.0.0": "^8.1.2"` lifts tar 7 to 8. tar 7.5.24 fixes only [CVE-2026-140242](https://github.com/advisories/GHSA-ph3c-p786-j4rp); the symlink, PAX header and extraction advisories ([GHSA-p96f-8xj2-g85p](https://github.com/advisories/GHSA-p96f-8xj2-g85p), [GHSA-rgjp-p5j7-w36x](https://github.com/advisories/GHSA-rgjp-p5j7-w36x), [GHSA-jmj2-9c5q-vw73](https://github.com/advisories/GHSA-jmj2-9c5q-vw73), [GHSA-3wwj-8j6r-q339](https://github.com/advisories/GHSA-3wwj-8j6r-q339), [GHSA-4pf9-5fpx-xmr6](https://github.com/advisories/GHSA-4pf9-5fpx-xmr6), [GHSA-6wwr-g865-f46r](https://github.com/advisories/GHSA-6wwr-g865-f46r), [GHSA-98v3-7xjr-fg83](https://github.com/advisories/GHSA-98v3-7xjr-fg83), [GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm)) are fixed only in 8.0.0. Without the override, electron-builder 26.18.0 would keep 7.x for `app-builder-lib` (which asks for `^7.5.7`) and for the `node-gyp@12.4.0` of `@electron/rebuild` (`^7.5.4`). tar 8 has a new API with the same command names. `app-builder-lib` calls tar in two places, and both work the same in 8:

- `extract({ file, cwd, strip: 1 })` in `out/util/electronGet.js` unpacks the `.tar.gz` tool archives that electron-builder downloads into its cache, such as the 7-Zip toolset, the NSIS bundle and the AppImage runtime. irvis packaging uses this path whenever such an archive is not in the cache yet, as in the Windows and Linux jobs of [Desktop packages](#desktop-packages).
- `create({ file, portable, cwd, prefix }, [dir])` in `out/targets/archive.js` writes the `tar.*` targets. irvis builds none of them (it builds `dmg`, `nsis`, `zip`, `AppImage` and `deb`); with the same input, tar 8 writes the same bytes as tar 7.5.23.

node-gyp does not work with tar 8 when it has to download headers. It pipes the download into `tar.extract({ strip, cwd, filter, onwarn })` as a stream, and tar 8's `extract` without `file` or `input` returns a promise that rejects, so node-gyp stops with `TypeError: extract needs input or file`. With the headers of that Node.js or Electron version already in node-gyp's cache (`~/.cache/node-gyp/<version>` on Linux), it downloads nothing and builds. The override lifts the hoisted `node_modules/node-gyp` (12.4.0, from `@electron/rebuild`), which every one of these paths runs:

- electron-builder with `npmRebuild` or `nodeGypRebuild` set to `true`, and `electron-builder install-app-deps`. `apps/desktop/electron-builder.config.mjs` sets `npmRebuild: false` and leaves `nodeGypRebuild` unset ([desktop technical](../features/desktop-technical.md#packages)), so packaging never calls node-gyp.
- node-usb's `install` script, `node-gyp-build`, which runs `node-gyp rebuild` with the hoisted node-gyp when no prebuild of node-usb loads or with `npm install --build-from-source`. node-usb 2.19.1 has prebuilds for `darwin-x64+arm64`, Linux x64, arm, arm64 and ia32 (glibc and musl) and Windows, so `npm ci` on a supported system and in CI does not build it; on another system, such as Linux riscv64 or FreeBSD, `npm install` now fails with the tar error instead of compiling node-usb.
- `npx node-gyp` from the repository.

A nested override such as `"node-gyp": { "tar": "^7.5.24" }` would keep node-gyp working, but it would also keep the vulnerable tar 7 and its alerts. Before you set `npmRebuild` or `nodeGypRebuild` to `true`, remove this override; that waits for `app-builder-lib` and node-gyp to depend on tar 8 (see below).

After you change `overrides`, run `npm update <package>` (for example `npm update tar`) so that npm re-resolves the existing lockfile entries to the new override; then `npm ls <package> --all` must show no `invalid` entry. With npm 11.20, deleting the entries from `package-lock.json` and running `npm install` does not work: npm leaves the package out of the tree and reports it as missing only in `npm ls`. Remove the minimatch entry once `app-builder-lib` and the `@electron/universal` it pins both depend on minimatch 11.0.1 or later: remove it, refresh the lockfile as above and check that `npm ls minimatch --all` shows nothing below 11.0.1 apart from 3.x and 5.x. Remove the tar entry once `app-builder-lib` and `node-gyp` both depend on tar 8, and check that `npm ls tar --all` shows only 8.x.

glob 7.2.3 has no override, although Dependabot lists it under [CVE-2026-144291](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) (range `<= 14.0.5`, fixed only in 14.0.6). It comes from `@electron/asar@3.4.1` (`glob@^7.1.6`), which `app-builder-lib` pins, `@electron/universal@2.0.3` asks for with `^3.3.1` and `electron-winstaller@5.4.0` with `^3.2.1`, and from `rimraf@2.6.3` (`glob@^7.1.3`) under the `temp` of `electron-winstaller`. The advisory is about the `Ignore` class of glob 9 and later, which pastes the resolved `root` into an absolute ignore pattern without escaping braces; glob 7 compiles each `ignore` pattern as given with `new Minimatch(pattern, { dot: true })` and never builds one from `root`, so it does not have the bug. glob 14 would not work there either: `@electron/asar` 3 wraps `glob.glob` in `promisify` and `rimraf` 2 passes a callback, and glob 9 and later only return promises. The alert is dismissed as inaccurate; glob 7 leaves the tree only when `app-builder-lib`, the `@electron/universal` it pins and `electron-winstaller` all move to `@electron/asar` 4 (which asks for `glob@^14.0.2`) and `electron-winstaller` stops depending on `temp`; then `npm ls glob --all` shows no 7.x.

## TypeScript

TypeScript 6.0 (`~6.0.3`), not 7: typescript-eslint 8.73 supports TypeScript below 6.1 only ([decision](../decisions/architecture.md#typescript-stays-on-60-until-typescript-eslint-supports-7)).

`tsconfig.base.json` holds the options every project shares: `target` ES2022, `module` esnext with `moduleResolution` bundler, `allowImportingTsExtensions` (relative imports end in `.ts` or `.tsx`), `verbatimModuleSyntax`, `erasableSyntaxOnly`, `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noPropertyAccessFromIndexSignature`, `skipLibCheck: false`, `incremental`. Each project sets its own `lib` and `types`.

`tsconfig.json` at the root is a solution file: `tsc --build` builds its references in order.

| Project | Files | `lib`, `types` |
| --- | --- | --- |
| `tsconfig.node.json` | `vitest.config.ts` | ES2024, `node` |
| `packages/core/tsconfig.lib.json` | core's `src/` without tests | ES2022, none ([core](../features/core-technical.md#configuration)) |
| `packages/core/tsconfig.test.json` | core's tests, `test/`, `vitest.config.ts` | ES2024, `node` and `vitest` |
| `apps/web/tsconfig.app.json` | `apps/web/src/` | ES2022, DOM and DOM.Iterable, `vite/client` ([web app](../features/web-app-technical.md#build)) |
| `apps/web/tsconfig.node.json` | `apps/web/vite.config.ts` | ES2024, `node` |
| `tools/docs-check/tsconfig.lib.json` | the documentation check's `src/` without tests | ES2024, `node` ([documentation contract](../features/docs-contract-technical.md#configuration)) |
| `tools/docs-check/tsconfig.test.json` | its tests, `test/`, `vitest.config.ts` | ES2024, `node` and `vitest` |
| `tools/capture-cli/tsconfig.lib.json` | the capture tool's `src/` without tests; references core's library project | ES2024, `node` ([capture tool](../features/capture-cli-technical.md#configuration)) |
| `tools/capture-cli/tsconfig.test.json` | its tests, `test/`, `vitest.config.ts` | ES2024, `node` and `vitest` |

`packages/core/tsconfig.json`, `apps/web/tsconfig.json`, `tools/docs-check/tsconfig.json` and `tools/capture-cli/tsconfig.json` are solution files of their package's projects. Only the library projects of core, the documentation check and the capture tool emit anything: declarations, into `node_modules/.tsbuild/core/lib/` (which `apps/web` and the capture tool type-check against), `node_modules/.tsbuild/docs-check/lib/` and `node_modules/.tsbuild/capture-cli/lib/` (which their tests type-check against). Build info files go to `node_modules/.tsbuild/`. Delete that directory if `tsc --build` reports a project as up to date that is not.

## Lint and format

ESLint 10 with a flat config, `eslint.config.js`:

- `@eslint/js` recommended and typescript-eslint `recommendedTypeChecked` on every file, with type information from the TypeScript projects above (`projectService`). `.js`, `.mjs` and `.cjs` files are linted without types. Unused `eslint-disable` comments are errors.
- ESLint does not read `.gitignore`; the config ignores `node_modules/`, `dist/` and `coverage/` at any depth, the desktop packages in `apps/desktop/release/`, `.context/` and `.claude/worktrees/`.
- In `tools/docs-check/src/` outside the tests, only `node:` modules and relative paths may be imported, and `import()` is rejected: the check runs in CI without `npm ci` ([documentation contract](../features/docs-contract-technical.md#configuration)).
- The rules for core from the architecture decisions (imports only of relative paths and `fflate`, the synchronous `fflate` API, the `Math` allow-list), and the test that makes every exception name a decision: [core: technical](../features/core-technical.md#configuration).
- `npm run lint` fails on any warning (`--max-warnings 0`).

Prettier 3 (`.prettierrc.json`: `printWidth` 100, `singleQuote`) checks every file it knows except those in `.prettierignore`: Markdown, which is formatted by hand ([style](documentation.md#style)), `package-lock.json`, and build output, the desktop packages in `apps/desktop/release/` included. `npm run format` rewrites the files.

## Hooks

There are no git hooks. The documentation check looks at the whole branch, and a commit hook would block a code-only commit whose documentation comes in the next commit of the same pull request; [the decision](../decisions/docs.md#the-check-runs-in-ci-not-as-a-git-hook). Run `npm run docs-check` yourself before you push.

## CI

Every workflow runs on GitHub-hosted runners: `ci.yml`, `pages.yml` and the jobs of `release.yml` on `ubuntu-24.04`, `desktop.yml` on the systems in [Desktop packages](#desktop-packages). The repository has no self-hosted runner, so a pull request from a fork never runs on a machine of the owner's. CI installs the Node version from `.nvmrc` with `actions/setup-node`. See the [runner decision](../decisions/architecture.md#github-actions-use-github-hosted-runners).

[.github/workflows/ci.yml](../../.github/workflows/ci.yml) runs on every pull request event (opened, synchronize, reopened) and on every push to `main`. It has read-only access to the repository contents.

| Job | Runs on | Steps | Timeout |
| --- | --- | --- | --- |
| `docs`, shown as "Documentation contract" | pull requests | `actions/checkout` with `fetch-depth: 0` (a shallow clone has no merge base); `actions/setup-node` with `node-version-file: .nvmrc`; then the step "Documentation contract": `npm run docs-check -- --base "origin/$BASE_REF"`, with `BASE_REF` set from `github.base_ref` through `env`; on the version pull request of the [Release workflow](#release) instead the step "Only the release version changed", which compares the merge commit with its merge base with `origin/main` and fails with `a version pull request of the Release workflow changes nothing but the version in apps/desktop/package.json and package-lock.json; close it, delete the branch and run Release again` unless exactly those two files changed and they are equal once `version` (and the `apps/desktop` entry's `version` in the lockfile) is removed. A version pull request is one whose author is `github-actions[bot]`, whose head is in this repository and whose branch starts with `chore/release-`; the job sets `RELEASE_PR` to `true` for it | 5 minutes |
| `integrity`, shown as "Documentation integrity" | pushes to `main` | `actions/checkout`; `actions/setup-node` with `node-version-file: .nvmrc`; then `npm run docs-check -- --integrity-only` | 5 minutes |
| `typescript`, shown as "TypeScript" | pull requests and pushes to `main` | `actions/checkout`; `actions/setup-node` with `node-version-file: .nvmrc` and `cache: npm`; then the steps Install (`npm ci`), Lint (`npm run lint`), Format (`npm run format:check`), Typecheck (`npm run typecheck`), Test (`npm test`, which includes the documentation check's tests), Build (`npm run build`) | 20 minutes |
| `pages`, shown as "Web build under /irvis/" | pull requests and pushes to `main` | `actions/checkout`; `actions/setup-node` with `node-version-file: .nvmrc` and `cache: npm`; then the steps Install (`npm ci`), Build (`npm run build --workspace @irvis/web`), Install Chromium (`npx playwright install --with-deps chromium`) and "Check the build under /irvis/" (`node apps/web/test/pages-smoke.mjs`, the [Pages smoke check](../features/web-app-technical.md#pages-smoke-check) that [Pages](#pages) runs before it publishes) | 15 minutes |

On `ubuntu-24.04` the `typescript` job took 2 minutes in its first run (17 November 2026). The 20-minute limit dates from the former self-hosted runner, where the job took about 10 minutes (Install about 2, Typecheck about 2, Test about 4) and a 10-minute limit cancelled runs in the middle of Test; it stays as a guard against a hung run.

The two documentation jobs run no `npm ci`: the check imports only Node built-ins, so Node from `actions/setup-node` is all they need. The documentation check's tests run in the `typescript` job with every other test. On a pull request, `actions/checkout` checks out GitHub's merge commit of the branch into the base as it was when the run started. GitHub does not rerun the job when the base moves, so two pull requests that pass alone can break `main` together, for example one renames a heading and the other links to it. The `integrity` job reports that on the push that merges the second one, so the breakage shows up on `main` itself, not first in an unrelated pull request. It does not prevent it: open pull requests turn red on their next run until `main` is fixed.

### Required checks

The repository ruleset `main` (id `27497832`), a copy of [.github/rulesets/main.json](../../.github/rulesets/main.json) ([decision](../decisions/docs.md#ci-checks-are-required-through-a-ruleset-once-the-repository-is-public)), applies to the default branch. It requires "Documentation contract" and "TypeScript" from GitHub Actions, without requiring the branch to be up to date; a pull request with squash merge and no approving review; and it blocks deletion and force pushes. Nobody can bypass it, the owner included. A pull request counts only the checks of its own runs (event `pull_request`): on the version pull request #72 the checks of a CI run started by hand on its branch passed, and GitHub still showed both required checks as "Expected — Waiting for status to be reported".

GitHub does not read the file. After a change to it, update the ruleset, then compare what GitHub stored with the file. GitHub silently drops fields it does not accept, and it adds default values, which is why the file lists them too. The `diff` prints nothing when the two match:

```sh
gh api -X PUT repos/mateuszsikora/irvis/rulesets/27497832 --input .github/rulesets/main.json
diff <(gh api repos/mateuszsikora/irvis/rulesets/27497832 --jq '{name,target,enforcement,conditions,bypass_actors,rules}' | jq -S .) \
     <(jq -S '{name,target,enforcement,conditions,bypass_actors,rules}' .github/rulesets/main.json)
```

In a new copy of the repository, create it with `gh api -X POST repos/<owner>/<repo>/rulesets --input .github/rulesets/main.json`.

A check that is renamed in `ci.yml` must be renamed in the file in the same pull request: a required check that no job reports blocks every pull request.

### Desktop packages

[.github/workflows/desktop.yml](../../.github/workflows/desktop.yml), "Desktop packages", builds the bundled ffmpeg and the desktop packages on GitHub-hosted runners (macOS, Windows and Ubuntu, [decision](../decisions/architecture.md#desktop-packages-are-built-on-github-hosted-runners)). It has read-only access to the repository contents. It runs on pull requests that change what a package is built from or checked with: `apps/desktop/ffmpeg/`, `apps/desktop/src/`, `apps/desktop/electron-builder.config.mjs`, `apps/desktop/package.json`, `apps/desktop/test/package-smoke.mjs`, the root `package.json` and `package-lock.json` (Electron, electron-builder and node-usb versions), `tools/capture-cli/60-irvis.rules`, `tools/capture-cli/iokit-request.c`, `tools/capture-cli/src/ffmpeg.ts` or the workflow itself. Changes to the web UI and the shared packages bundled into `main.cjs` do not start it; by hand (Actions → "Desktop packages" → "Run workflow", or `gh workflow run desktop.yml --repo mateuszsikora/irvis --ref <branch>`); and as a reusable workflow (`workflow_call`), which [Release](#release) uses. Both of the last two take the boolean input `allow-system-ffmpeg` (default `false`); a call also takes `ref`, the commit that every job checks out (default: the caller's commit), which Release sets to the commit that sets the version.

| Job | Runner | Steps | Timeout |
| --- | --- | --- | --- |
| `ffmpeg`, shown as "ffmpeg <target>", one per target `mac-arm64`, `mac-x64` (both `macos-15`), `linux-x64` (`ubuntu-24.04`), `win-x64` (`windows-2025`) | per target | `git config --global core.autocrlf false` (so that `build.sh` keeps LF endings on Windows); `actions/checkout`; `actions/setup-node` with `.nvmrc`; restores `apps/desktop/ffmpeg/dist/<target>` from the cache key `ffmpeg-<target>-<hash of build.sh>`; on a miss, `apps/desktop/ffmpeg/build.sh <target>` (for `win-x64` in MSYS2 UCRT64 from `msys2/setup-msys2` with make, diffutils, curl, tar, xz and the UCRT64 gcc); `node apps/desktop/ffmpeg/verify.mjs <target>`; on a miss, saves the cache; uploads the artifact `ffmpeg-<target>` | 30 minutes |
| `ffmpeg-source`, shown as "ffmpeg source" | `ubuntu-24.04` | `apps/desktop/ffmpeg/build.sh source`; uploads the artifact `ffmpeg-source` with `ffmpeg-9.0.2.tar.xz` and `build.sh`, for the GitHub Release | 5 minutes |
| `package`, shown as "Package <os>", for `mac`, `linux`, `win`, after `ffmpeg` | `macos-15`, `ubuntu-24.04`, `windows-2025` | `actions/checkout`; `actions/setup-node` with `.nvmrc` and the npm cache; downloads the `ffmpeg-<target>` artifacts of the system by name into `apps/desktop/ffmpeg/dist/<target>` (a pattern matching a single artifact would extract it without its directory); `npm ci`; `npm run package:desktop -- <options>` (see [Packages](../features/desktop-technical.md#packages)); on Linux, checks with `dpkg-deb -c` that the deb holds `./usr/lib/udev/rules.d/60-irvis.rules` and runs the AppImage's `--appimage-extract resources/60-irvis.rules` from the [install instructions](../features/desktop-user.md#install-a-package), comparing the result with `tools/capture-cli/60-irvis.rules`; `node test/package-smoke.mjs` on every unpacked app (under `xvfb-run` on Linux, which it installs if missing), and on Linux once more with `--launch` on the AppImage and `APPIMAGE_EXTRACT_AND_RUN=1`; uploads the artifact `irvis-<os>` with the dmg, exe, zip, AppImage and deb files and electron-builder's update file of the system (`latest-mac.yml`, `latest.yml` or `latest-linux.yml`, [Updates](../features/desktop-technical.md#updates)), named `irvis-<os>-without-ffmpeg` when a target was packaged without ffmpeg | 30 minutes |

Artifacts are kept for 14 days. In the public repository anyone signed in to GitHub can download them, those of pull request runs included; they are builds for checking, not releases, and only the `ffmpeg-source` artifact carries a source (none carries node-usb's). A cache hit skips the ffmpeg build but not its check. With `allow-system-ffmpeg`, a failing `ffmpeg` job does not stop packaging: the package of that target is built with `IRVIS_PACKAGE_WITHOUT_FFMPEG=1`, and the smoke test runs with `--ffmpeg-optional` ([fallback](../features/desktop-user.md#use-your-own-ffmpeg)). Such a target gets a warning annotation, a line in the job summary and the `-without-ffmpeg` artifact suffix. Without it, a failing `ffmpeg` job skips every package. The five runs on #57 took 5 to 23 minutes, depending mostly on how long the macOS jobs waited for a runner, so the path filter keeps the workflow off pull requests that do not touch packaging.

`resources/ffmpeg/README.txt` in the packages names `https://github.com/mateuszsikora/irvis/releases` as the place of the ffmpeg source, and `NOTICE` says that the ffmpeg and node-usb sources are published with each release. [Release](#release) publishes the ffmpeg tarball, `build.sh` and `usb-<version>.tgz` there next to the packages. Give packages to others only from a published GitHub Release, not from these artifacts; a draft is not public. The cache key depends only on `build.sh`, so a new compiler in a runner image does not rebuild a cached ffmpeg; `verify.mjs` still checks it on every run.

## Pages

[.github/workflows/pages.yml](../../.github/workflows/pages.yml), "Pages", builds `apps/web` from the tag of a published release, publishes it on GitHub Pages and then checks the published site ([decision](../decisions/architecture.md#the-web-version-is-published-on-github-pages-from-published-releases)). The site's address is `https://mateuszsikora.github.io/irvis/`, which GitHub redirects to `https://no-plan.dev/irvis/`: the account's user site (the repository `mateuszsikora.github.io`) has the custom domain `no-plan.dev`, and project sites are served under it. [Release](#release) calls the workflow (`workflow_call`, input `tag`) when a release that is not a prerelease is published. By hand it publishes the tag of a published release again, for example to go back to an earlier release after a bad one: Actions → "Pages" → "Run workflow", or

```sh
gh workflow run pages.yml --repo mateuszsikora/irvis                # the latest release
gh workflow run pages.yml --repo mateuszsikora/irvis -f tag=v0.2.0
```

Nothing else publishes the site: pull requests and pushes to `main` get no preview and no deploy, only the same check of the build under `/irvis/` in [CI](#ci). A tag published before this workflow existed has no `apps/web/test/pages-smoke.mjs` and an absolute `base`, so a run by hand fails on it; there was no release before it. Every job runs on `ubuntu-24.04`. The workflow default is `contents: read`; only the job "Publish on Pages" gets `pages: write` and `id-token: write`, which `actions/deploy-pages` needs.

| Job | Steps | Timeout |
| --- | --- | --- |
| `build`, shown as "Build the web version" | `actions/checkout` with `fetch-depth: 0` (for `git merge-base`) and without keeping the token in its git configuration; the step "Choose the tag", below, which switches to the tag's commit; `actions/setup-node` with that commit's `.nvmrc` and the npm cache; `npm ci`; `npm run build --workspace @irvis/web`; `npx playwright install --with-deps chromium`; the step "Check the build under /irvis/", `node apps/web/test/pages-smoke.mjs`, which serves the build under `/irvis/` as Pages would ([Pages smoke check](../features/web-app-technical.md#pages-smoke-check)); `actions/upload-pages-artifact` with `apps/web/dist` | 15 minutes |
| `deploy`, shown as "Publish on Pages", after `build`, in the environment `github-pages` | `actions/deploy-pages`; then writes `Published <tag> (<sha>) at <url>` to the run's summary | 10 minutes |
| `check`, shown as "Check the published site", after both | the step "Wait for this build", below; `actions/checkout` of the tag's commit; Node, `npm ci` and Chromium as in `build`; the step "Check the published site", `node apps/web/test/pages-smoke.mjs <url>` with the URL that `actions/deploy-pages` reports | 25 minutes |

"Publish on Pages" runs in the concurrency group `pages` without cancelling the running one: at most one run waits, and a newer run cancels the waiting one. The group is set on the job, so that it also holds when Release calls the workflow. A failing "Check the build under /irvis/" stops the run before anything is published; a failing "Check the published site" comes after the deploy, so the site already serves the new files: publish the previous release by hand if they do not work.

The step "Choose the tag":

1. fails with `run this workflow from main, not from <ref>` unless it was started by hand from `main` or called by Release for a published release of a tag `v*`;
2. takes the latest release when `tag` is empty (`gh release view` without a tag, which never shows a draft or a prerelease), and fails with `there is no published release to publish` when there is none;
3. fails with `<tag> is not a release tag: use v<version>, such as v0.2.0` unless the tag is `v` followed by letters, digits, `.`, `+` and `-`;
4. fails with `<tag> is not a published release of this repository` when `gh release view <tag>` finds no release or a draft (a token with `contents: read` does not see drafts at all), and with `<tag> is a prerelease; only releases that are not prereleases go to Pages`;
5. fails with `the tag <tag> is not in this repository` when the checkout has no such tag, and with `<tag> (<sha>) is not on main; only commits on main are published` unless `git merge-base --is-ancestor <sha> origin/main` holds;
6. switches to the tag's commit, so that the rest of the job builds and checks the commit of the release, the one its desktop packages were built from.

The build job also records the SHA-256 of the built `index.html`, which names the hashed bundle. The step "Wait for this build" fetches the published URL (following the redirect) every 30 seconds until it serves an `index.html` with that hash, because Pages' CDN may still answer with the previous one, and fails with `<url> does not serve the index.html of this build after 10 minutes` after 20 tries.

These checks bind the workflow, not the people who can write to the repository: a run started from another branch or tag uses that copy of `pages.yml`, which can drop them. What GitHub enforces is the environment `github-pages`, whose deployment rules say which branches and tags may publish, and those rules are only as strong as the refs they name. `main` takes changes only through the [ruleset](#required-checks), but no ruleset covers tags: anyone with write access can push a tag `v<anything>` on a commit whose `pages.yml` skips the checks, run it with `gh workflow run pages.yml --ref <that tag>`, and publish whatever that commit builds, or move an existing tag so that publishing it again by hand publishes something else. That only published releases reach the site is therefore a rule for contributors, as it was for the `release` branch before.

The workflow needs two repository settings, which the owner changes outside the repository:

- Settings → Pages → Build and deployment → Source: "GitHub Actions". `gh api repos/mateuszsikora/irvis/pages --jq .build_type` must print `workflow`. Setting it creates the environment `github-pages`.
- Settings → Environments → `github-pages` → Deployment branches and tags: `main`, for runs by hand, and the tag rule `v*`, because Release's call runs on the tag of the published release. Add the tag rule with `gh api -X POST repos/mateuszsikora/irvis/environments/github-pages/deployment-branch-policies -f name='v*' -f type=tag`, and list the rules with `gh api repos/mateuszsikora/irvis/environments/github-pages/deployment-branch-policies --jq '.branch_policies[] | {name, type}'`. Without the tag rule, "Publish on Pages" fails on every release with `Tag "v<version>" is not allowed to deploy to github-pages due to environment protection rules.`; the release stays published, and a run by hand from `main` publishes it.

## Release

[.github/workflows/release.yml](../../.github/workflows/release.yml), "Release", makes a release in two steps ([decision](../decisions/architecture.md#a-release-is-a-draft-github-release-built-from-a-version-commit-on-main)):

1. **Run it** from `main`: Actions → "Release" → "Run workflow", optionally with a version, or `gh workflow run release.yml --repo mateuszsikora/irvis [-f version=0.2.0]`. It merges a pull request that sets the version, builds the desktop packages from that commit and leaves a draft GitHub Release with the packages, the ffmpeg source and the node-usb source with libusb. The run's summary links the draft. While it waits for CI on the version pull request, it may ask you in its log to approve that CI run or to close and reopen the pull request (step 4 of "Merge the version pull request", below).
2. **Publish the draft**: Releases → the draft → edit → "Publish release". Publishing creates the tag `v<version>` on the version commit and, unless it is a prerelease, publishes the web version of that commit on GitHub Pages ([Pages](#pages)).

To discard a release before it is published, delete the draft. `main` keeps the version; run the workflow again with the same version to rebuild the draft without another pull request. A run with an empty version always takes the next patch version, so a second such run (or a rerun of one that merged its pull request) makes a new version, not a new draft of the same one.

The workflow needs the repository setting "Allow GitHub Actions to create and approve pull requests" (Settings → Actions → General → Workflow permissions), which is off by default; without it, opening the pull request fails. Check it with `gh api repos/mateuszsikora/irvis/actions/permissions/workflow`: `can_approve_pull_request_reviews` must be `true` ([Repository settings](../../CONTRIBUTING.md#repository-settings)).

The workflow default is `contents: read`. Runs of the same event share the concurrency group `release-<event>` without cancelling the running one: at most one run waits, and a newer run cancels the waiting one.

| Job | Runs on | Runner | Steps | Timeout |
| --- | --- | --- | --- | --- |
| `version`, shown as "Set the version", with `actions: write`, `contents: write` and `pull-requests: write` | a run by hand | `ubuntu-24.04` | `actions/checkout` of `refs/heads/main`, the tip of `main` when the job starts, not the commit the run was started on, so that a waiting run or a rerun sees the version an earlier run merged; the steps "Choose the version" and "Merge the version pull request", below | 60 minutes, which includes up to 30 minutes of waiting for CI to run on the version pull request and that CI run |
| `packages`, shown as "Packages", after `version` | a run by hand | as in [Desktop packages](#desktop-packages) | calls `desktop.yml` with `allow-system-ffmpeg: false` (a failing ffmpeg build skips every package, and so the draft) and `ref` set to the version commit | as there |
| `draft`, shown as "Draft release", after both, with `contents: write` | a run by hand | `ubuntu-24.04` | downloads the artifacts `irvis-mac`, `irvis-win`, `irvis-linux` and `ffmpeg-source` by name (a package without ffmpeg is named `-without-ffmpeg` and is never picked up); checks out `.nvmrc` and `package-lock.json` of the version commit into `source/` (without keeping the token in its git configuration) and sets up that Node; the step "Fetch the node-usb source", below; then the step "Create the draft release", below | 15 minutes |
| `pages`, shown as "Pages", with `contents: read`, `pages: write` and `id-token: write` | a published release of a tag `v*` that is not a prerelease | `ubuntu-24.04` | calls `pages.yml` with `tag` set to the release's tag ([Pages](#pages)) | as there |

The step "Choose the version":

1. fails with `run this workflow from main, not from <ref>` when it was started from another branch;
2. takes the input without a leading `v`; an empty input means the next patch version of `apps/desktop/package.json` (`0.1.0` → `0.1.1`; `0.2.0-rc.1` → `0.2.0`, as `npm version patch` does);
3. fails with `<version> is not a version: use <major>.<minor>.<patch>, optionally with -<prerelease>` unless it is a [semantic version](https://semver.org/spec/v2.0.0.html) without build metadata (numbers without leading zeros, as in `1.2.3` or `1.2.3-rc.1`, not `01.2.3` or `1.2.3-01`; no empty prerelease identifiers, as in `1.2.3-a..b`) and `chore/release-<version>` is a valid branch name (`git check-ref-format`);
4. fails with `<version> is lower than the current version <current>` when it is lower by semantic version precedence: `0.2.0-rc.1` is lower than `0.2.0` and than `0.2.0-rc.2`, and `0.2.0-rc.10` is higher than `0.2.0-rc.9`; the current version itself passes;
5. fails with `the tag v<version> already exists: choose another version` when the tag is on GitHub, that is, when that version was published, and with `could not list the tags of origin (git ls-remote exited with <code>)` when `git ls-remote` fails for another reason than a missing tag;
6. treats a version with `-` as a prerelease.

The step "Merge the version pull request":

1. does nothing when `apps/desktop/package.json` already holds the version (the draft is then built from the checked-out tip of `main`);
2. fails with `the branch chore/release-<version> is left from an earlier run: close its pull request if it has one, delete the branch and run again` when that branch exists;
3. sets `version` in `apps/desktop/package.json` and the `apps/desktop` entry of `package-lock.json`, commits them as `github-actions[bot]` with the message `chore(release): set the version to <version>`, pushes `chore/release-<version>` and opens a pull request with the same title. If opening it fails, it deletes the pushed branch again and fails with `could not open the pull request; is "Allow GitHub Actions to create and approve pull requests" on?`;
4. waits for the pull request's own CI run (`ci.yml`, event `pull_request`, of the version commit), checking every 15 seconds for up to 30 minutes until there is one that GitHub does not hold. On #72 GitHub held that run (conclusion `action_required`); why, GitHub does not document. For a held run the step tries once to approve it (`POST repos/<repository>/actions/runs/<run>/approve`, best effort: GitHub documents the endpoint for pull requests from forks) and, if that fails, logs the notice `GITHUB_TOKEN could not approve CI on <url>; approve the workflows there ("Approve workflows to run"), and this run goes on` right away and again every 5 minutes. If after a minute there is no run at all, it logs `CI did not start on <url>; close and reopen it, and this run goes on`, again every 5 minutes: closing and reopening the pull request as the owner starts CI on it at once, as it did on #72. A failed `gh run list` counts as no run yet. After 30 minutes it fails with `CI did not run on <url> within 30 minutes; close it, delete the branch chore/release-<version> and run again`; if it waited longer than a minute, the summary says `Waited <seconds> seconds for CI to run on <url>`. It then waits for the run (`gh run watch --exit-status`) and fails with `CI failed on <url> (<run url>); fix main, close the pull request, delete the branch and run again` if the run fails;
5. squash-merges it with `gh pr merge --squash`, retrying up to five times five seconds apart while GitHub computes whether it can be merged, then fails with `could not merge <url>`; GitHub deletes the branch after the merge;
6. hands the merge commit to the later jobs.

The pull request is opened and merged with the workflow's `GITHUB_TOKEN`. CI on the pull request reports the [required checks](#required-checks) on the version commit: "TypeScript" runs, and "Documentation contract" checks that the pull request changes nothing but the two versions. A CI run started by hand on the branch would not do: its checks do not count for the pull request. Step 4 waits for the whole run, so a failing "Web build under /irvis/", which is not required on pull requests, stops the release too. Approving the workflows on the pull request, or reopening it, also starts "Desktop packages" there, because the pull request changes `apps/desktop/package.json` (on #72 GitHub held that run too); that run is not required, and the release builds its own packages in the job `packages`. The pull request is exempt from the pull request rules ([CONTRIBUTING.md](../../CONTRIBUTING.md#what-reaches-main)). The documentation contract itself would fail on it: the version-bump filter accepts only the dependency fields of a `package.json` ([documentation contract](../features/docs-contract-technical.md#version-bump-filter)), so `version` in `apps/desktop/package.json` needs a desktop document under rule F7. [Documentation integrity](#ci) runs on `main` again with the next merged pull request. A left-over pull request and branch of a failed step 4 or 5 make the next run stop at step 2.

The step "Fetch the node-usb source" exists because the node-usb prebuilds in the packages link libusb (LGPL-2.1-or-later) statically ([Packages](../features/desktop-technical.md#packages)). It reads the version and `integrity` of `node_modules/usb` from the version commit's `package-lock.json`, runs `npm pack usb@<version>`, which downloads the published package `usb-<version>.tgz` (node-usb's source with libusb's, and what rebuilds the prebuild) into the assets, and fails with `usb-<version>.tgz from the registry is not the package in package-lock.json` when the integrity of the download differs.

The step "Create the draft release":

1. fails with `the packages hold <n> files matching <pattern> instead of one` unless the downloaded files include exactly one of each: `irvis-<version>-mac-arm64.dmg`, `irvis-<version>-mac-x64.dmg`, `irvis-<version>-win-x64.exe`, `irvis-<version>-win-x64.zip`, `irvis-<version>-linux-x86_64.AppImage`, `irvis-<version>-linux-amd64.deb`, `latest.yml`, `latest-mac.yml`, `latest-linux.yml`, `ffmpeg-*.tar.xz`, `build.sh` and `usb-*.tgz`. Only these twelve files are released; anything else in the artifacts is left out. The desktop app reads the `latest*.yml` files of the latest published release to offer an update ([Updates](../features/desktop-technical.md#updates)), so publishing a release is what offers it to every installed package;
2. deletes every draft release of the tag `v<version>`, which an earlier run of the same version leaves behind;
3. `gh release create v<version> <the twelve files> --draft --target <version commit> --title "irvis <version>" --generate-notes`, with `--prerelease` for a prerelease, and with a first paragraph that the packages are unsigned, links to [Install a package](../features/desktop-user.md#install-a-package) at the tag, and says that the packages carry an LGPL ffmpeg and node-usb with the LGPL libusb, and that the ffmpeg source tarball, its `build.sh` and the node-usb source package are attached. GitHub writes the rest of the notes from the pull requests merged since the previous release. The draft has no tag until it is published. The run's summary gives its URL and says whether publishing it publishes the web version on Pages.

Publishing starts the workflow again with the `release` event, from the tagged commit's copy of the file. A prerelease (marked as such on the draft, which the workflow does for a version with `-`; the box can also be changed before publishing) does not go to Pages. If "Pages" fails, the GitHub Release stays published and the site keeps the release it had; once the cause is fixed, run "Pages" by hand with the tag ([Pages](#pages)).

## Issue templates and security policy

[.github/ISSUE_TEMPLATE/](../../.github/ISSUE_TEMPLATE) holds two issue forms, which GitHub offers on "New issue":

| File | Name | Label | Required fields |
| --- | --- | --- | --- |
| `bug_report.yml` | Bug report | `bug` | What happened, Steps to reproduce, Where (desktop app on macOS, Windows or Linux; web version in Chrome or Edge, or Safari; run from source), irvis version, System and browser versions; Camera and Logs are optional |
| `feature_request.yml` | Feature request | `enhancement` | What irvis should do (a feature or a camera to support), Why; Camera details is optional |

There is no `config.yml`, so the chooser keeps "Open a blank issue" for a report that fits neither form. [.github/SECURITY.md](../../.github/SECURITY.md) is the security policy that GitHub shows on the Security tab: reports go through private vulnerability reporting, never a public issue, and only `main` and the next release get fixes. With private vulnerability reporting on, GitHub adds the security policy and the advisory form to the issue chooser by itself. The repository settings it depends on are listed in [CONTRIBUTING.md](../../CONTRIBUTING.md#repository-settings). The PR template is `.github/pull_request_template.md` ([CONTRIBUTING.md](../../CONTRIBUTING.md#pull-requests)).

## Agent skills

Shared agent skills live in `.agents/skills/`, with symlinks in `.claude/skills/`. The layout and the check for it are in [CONTRIBUTING.md](../../CONTRIBUTING.md#agent-skills).

## See also

- [Testing guide](testing.md)
- [Documentation guide](documentation.md)

## M2 USB spike

`npm run spike:m2 -- <command>` aliases `capture usb`; [M2 findings](../findings/m2.md) gives commands, Linux permissions, and the optional macOS IOKit helper build. Node 26+ and the existing node-usb dependency are required; streaming also needs ffmpeg. The helper is diagnostic source, not a new release build tool.

## Browser diagnostics spike

`npm run spike:m3:web` runs the web Vite server bound to localhost. The page uses the `@irvis/backend-browser` workspace, whose TypeScript project references core and is referenced by the web app and root build. Vite bundles its module Worker with the page. See the [browser diagnostics](../features/backend-browser-user.md) and [M3 owner procedure](../findings/m3.md).

## Desktop spike

`npm run spike:m3:desktop` builds the shared web UI and the Electron main/preload bundles, then opens the desktop window. Node 26+ and system ffmpeg are required for the macOS capture spike. Electron, electron-builder, esbuild and Playwright are desktop workspace development dependencies, and so is `@irvis/core`, which esbuild bundles. The browser-safe `@irvis/backend-electron` package is a TypeScript project reference of the web app; ESLint rejects Electron/Node imports and dynamic imports there. The sandboxed preload alone uses CommonJS require.

Run `npm run test:desktop` after desktop or comparison changes. Expected output: `desktop smoke: build, bridge isolation, module Worker, fetch, localStorage, video and CSP passed` and exit code 0. It generates a temporary video in the built web directory using ffmpeg. Run the usual lint, formatting, typecheck, unit tests, build and docs-check too. Hardware verification follows [M3](../findings/m3.md).

## Shared viewer packages

`packages/ui` exports the React viewer and `packages/backend-replay` exports an in-memory camera backend. Both are source workspace dependencies of `apps/web`, with TypeScript build references in the root solution and web app. Their tests join the existing Vitest workspace discovery; UI tests use jsdom and Testing Library. The same Vite output detects the desktop preload at runtime.


Photo library tests use the development-only `fake-indexeddb` dependency to exercise IndexedDB transactions without a browser. It is not bundled into the application; run the existing `npm test` command.

## Media package

The solution includes `packages/media`, a DOM-capable npm workspace for recording storage and MP4 export. UI and web reference its declaration build. Mediabunny is an MPL-2.0 dependency used without source changes. Only media's TypeScript projects use `skipLibCheck` to avoid duplicate transitive WebCodecs/DOM declarations; source checking remains strict.

### Cross-runtime acceptance

`npm run test:parity` runs the separate Vitest/Playwright Node, Chromium, WebKit and Electron comparison. Install browsers with `npx playwright install chromium webkit` first; see [the testing guide](testing.md#cross-runtime-acceptance-21) for system dependencies, exact comparison semantics and scope. This command is a local acceptance check and is not currently run by CI.

### Sharp and 3D

`npm run test:gpu` runs the shaders of Sharp and of the 3D view in Chromium and WebKit on the computer's graphics processor ([testing guide](testing.md#sharp-and-3d-on-a-graphics-device)). It is a local check that CI does not run.
