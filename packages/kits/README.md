# Our packages

The code every generated app installs from public npm, in place of code each app would write for itself.

| Directory | Package | What it is |
|---|---|---|
| `signin/` | `ubc-manifest-signin` | CWL sign-in and roles |
| `live/` | `ubc-manifest-live` | Live updates |

Both are plain ESM JavaScript with hand-written `.d.ts` files. There is no build step: what is in the
directory is what ships.

`signin` is under GPL-3.0-only, because it is built on `passport-ubcshib`, which is. `live` is under MIT: it is
built on nothing that asks for more. Each has its licence whole in `LICENSE`. The copyright is The University
of British Columbia, Learning Technology Innovation Centre's: `live`'s line is in its `LICENSE`, and `signin`'s in
its `README.md`, since the GPL's text is not to be changed.

## Changing one

- A file that ships is named in that package's `files`, and in the expected list in `kits.test.ts`.
- A file that ships imports only the package's own files, its `dependencies` and `peerDependencies`, and
  `node:` builtins. A browser file imports only the package's own files. Never anything from
  `packages/control-plane`.
- `dependencies` are exact versions, the ones the skeleton runs
  (`blueprints/node-ts-mongo/skeleton/package.json`). `devDependencies` pin the peers the tests run against.
- No `scripts` in its `package.json`: one could run in an app's build, or change what is published.
- `LICENSE`, `README.md` and `package.json` ship whatever `files` says: npm adds them.
- No email address in any file that ships.
- A stranger reads what ships. Say what the code must do and why it must stay, and nothing that only we would
  understand: no history, no section of the design, no plan's or person's name, no other system's. What a
  maintainer needs besides goes in the package's `NOTES.md`, which does not ship. Security matters are reported
  privately, not here.
- `SKILL.md` is what the agent building an app reads: at most 2,000 characters, with `name` (the
  package's) and a `description` beginning "Use when".

Then, because a lockfile holds the hash of what a package it installs would publish, make them again. Run
both after a change to a package or to the skeleton's pins, in this order: the second starts from the first's.

```bash
node scripts/kits-lock.mjs blueprints/node-ts-mongo/skeleton   # add --check to only ask
node scripts/optional-lock.mjs blueprints/node-ts-mongo        # the same
corepack pnpm exec vitest run --project packages packages/kits
pnpm typecheck && pnpm lint && pnpm format:check
```

Either script writes nothing, and names them, if it would add a package that is neither ours nor in the lockfile
already. Look at each first; then `--allow-new` lets them in.

The skeleton does not install `ubc-manifest-live`: an app has it only if its plan needs it. The guide,
package.json and lockfile such an app gets are `blueprints/node-ts-mongo/agents/optional/live/`, served in the
knowledge pack. The last two are `optional-lock.mjs`'s; `SKILL.md` there is `live/SKILL.md` with `name: live`,
copied by hand, and `optional.test.ts` holds the two equal.

A package every app has puts its guide in the pack as `blueprints/node-ts-mongo/agents/pieces/<name>/SKILL.md`:
`signin/SKILL.md` with `name: signin`, copied and held the same way. `AGENTS.md`, *The pieces you build with*,
names each guide.

**The page components are not ours, and not here:** `ubc-web-components` comes from an approved GitHub repository
(RUNBOOK, *A package from GitHub*). The two scripts above name it in the lockfiles from its release, held to the hash in
`infra/verdaccio/from-github.json`. Its guides, `agents/pieces/components/SKILL.md` and `GUIDE.md`, are the release's own
files, byte for byte, under their own name. To move to another version:

```bash
node scripts/github-package.mjs add richardtape/ubc-web-components <version>
# the version in the skeleton's package.json, and in blueprint.yaml's pinned_dependencies
node scripts/kits-lock.mjs blueprints/node-ts-mongo/skeleton
node scripts/optional-lock.mjs blueprints/node-ts-mongo
node scripts/package-guides.mjs blueprints/node-ts-mongo   # copies the guides, and writes their sha256 in guides.json
```

Once it is on npm and off the list (RUNBOOK, the same section), `kits-lock.mjs` moves it no more, and npm does:

```bash
# the version in the skeleton's package.json, and in blueprint.yaml's pinned_dependencies
(cd blueprints/node-ts-mongo/skeleton && npm install --package-lock-only --ignore-scripts)
node scripts/kits-lock.mjs blueprints/node-ts-mongo/skeleton --check   # and look at the diff: only its lines may move
node scripts/optional-lock.mjs blueprints/node-ts-mongo
node scripts/package-guides.mjs blueprints/node-ts-mongo
```

`guides.json` here has the version and the sha256 of each guide. `components.test.ts` holds the pin, both lockfiles and
the guides to it and to the list, without a network. `package-guides.mjs` takes the file the skeleton's lockfile installs,
from the release while the package is on the list, and from npm once it is off it.

`skeleton-boot.test.ts` lifts the code out of each package's `SKILL.md`, puts it in the skeleton's `server.js` and
starts it, so a guide and the skeleton cannot part.

`kits.test.ts` packs each package, unpacks it into a copy of the skeleton and imports it there, with its
dependencies linked from this workspace's install. It does not install from a registry.

`live/live.mongo.test.ts` runs two servers on a real MongoDB, which nothing can stand in for. The docker tier runs
it, on a MongoDB it starts (`control-plane/src/runtime/docker/live-updates.docker.test.ts`). To run it by hand while
changing `live/`, set `MANIFEST_KITS_MONGO_URI` to an administrator's URI of a throwaway MongoDB (the platform's
version, never one that holds anything), and the command above includes it. Without the variable it is not among
the `packages` project's files.

## Versioning

Semantic versioning, one number per package, in its `package.json`. While the major is `0`, a change that
breaks an app raises the minor, and anything else the patch. A version that has been published is never
changed or reused. An app pins an exact version, so it moves only when its `package.json` and lockfile do.

## Releasing

**Rich publishes. An agent never does.**

Every command is run from the repository's root, in one terminal, unless a step says otherwise. In the
commands, `<name>` is `ubc-manifest-signin` or `ubc-manifest-live`, `<dir>` is `signin` or `live`, and
`<version>` is the `version` in `packages/kits/<dir>/package.json`.

**A version, once published, can never be used again, not even after it is unpublished.** A mistake is
mended by publishing the next number.

### 1. Commit the version

Set the new `version` in the package's `package.json`, and the same number wherever it is pinned or
expected: `kits.test.ts`, `kits-lock.test.ts` and `optional.test.ts`, and for `signin` also the skeleton's
`package.json` and `blueprint.yaml`'s `pinned_dependencies`. Update `SKILL.md` if what it says has changed,
run the commands under *Changing one*, and commit with the tests passing. A candidate is a version like
`0.1.0-rc.1`. Before going on, `git status --short packages blueprints` must print nothing.

### 2. Use the Node and npm that made the hashes

A lockfile holds the hash of the bytes this machine's `npm pack` made. Another Node or npm may pack other
bytes. The hashes were made with Node 24.22.2 and npm 11.19.1:

```bash
nvm install 24.22.2
nvm use 24.22.2
node -v   # v24.22.2
npm -v    # 11.19.1. If not: npm install -g npm@11.19.1
```

If you made the lockfiles again with another Node or npm, publish with that one, and write it here.

### 3. See what will be sent, before sending it

```bash
node scripts/kits-lock.mjs blueprints/node-ts-mongo/skeleton --check   # "... is current"
node scripts/optional-lock.mjs blueprints/node-ts-mongo --check        # "... is current", twice
(cd packages/kits/<dir> && npm pack --dry-run)                         # the files, by name
(cd packages/kits/<dir> && npm pack --dry-run --json | grep '"integrity"')
```

The last must be the hash the lockfile holds for that package:

```bash
# signin
node -p "require('./blueprints/node-ts-mongo/skeleton/package-lock.json').packages['node_modules/ubc-manifest-signin'].integrity"
# live
node -p "require('./blueprints/node-ts-mongo/agents/optional/live/package-lock.json').packages['node_modules/ubc-manifest-live'].integrity"
```

If they differ, stop: publish nothing.

### 4. Publish

```bash
npm login --registry https://registry.npmjs.org/    # once; follow what it asks
npm whoami --registry https://registry.npmjs.org/   # your npm user name
cd packages/kits/<dir>
npm publish --tag rc --registry https://registry.npmjs.org/
cd ../../..
```

`--tag rc` is for a candidate: npm refuses a prerelease without a tag, and the tag keeps `npm install
<name>` from choosing it. (The first version ever published of a new name may be shown as `latest` too.) For a
version that is not a prerelease, leave out `--tag rc`. A published package ends with `+ <name>@<version>`.

### 5. Compare what npm has with the lockfile

```bash
npm view <name>@<version> dist.integrity --registry https://registry.npmjs.org/
```

It must print the same `sha512-...` as the lockfile (step 3). It can take a minute to appear. If it differs,
no app can build with it: merge nothing, and publish a new number.

### 6. Before any merge: install both, for real

Do not skip this. `make seed` turns a failed install into a warning, and `make verify` compares names and
versions, not hashes, so neither would stop on a wrong one. With the platform running (its package mirror is
at `127.0.0.1:7108`), install each lockfile with an empty cache, in a throwaway copy:

```bash
for d in blueprints/node-ts-mongo/skeleton blueprints/node-ts-mongo/agents/optional/live; do
  tmp=$(mktemp -d)
  cp "$d/package.json" "$d/package-lock.json" "$tmp/"
  if (cd "$tmp" && npm ci --ignore-scripts --no-audit --no-fund --cache "$tmp/cache" \
        --registry http://127.0.0.1:7108/); then
    echo "OK $d"
  else
    echo "FAILED $d -- DO NOT MERGE"
  fi
  rm -rf "$tmp"
done
```

Both must say `OK`. `EINTEGRITY` means that what was published is not what the lockfile names.

### 7. Merge, then seed

Merge only after step 6. Then `make seed`: the platform's package mirror must have the version before an app
can build.
