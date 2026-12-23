import { execFile } from 'node:child_process'
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const run = promisify(execFile)

/**
 * WHAT OUR PACKAGES SHIP. `ubc-manifest-signin` and `ubc-manifest-live` are installed by every
 * generated app from public npm, so each is held here to what it would publish: `npm pack`, the
 * tarball unpacked into a copy of the skeleton, imported there by a plain Node process.
 *
 * WHAT THIS IS NOT. The dependencies are linked in from the workspace's own install, so nothing
 * here touches a registry and nothing here proves an `npm install` of the published package
 * resolves. That is a later task's.
 */
const KITS = fileURLToPath(new URL('.', import.meta.url))
const SKELETON = fileURLToPath(
  new URL('../../blueprints/node-ts-mongo/skeleton/', import.meta.url),
)
/** The skeleton with `ubc-manifest-live`, for an app whose plan needs it (`optional.test.ts`). */
const WITH_LIVE = fileURLToPath(
  new URL('../../blueprints/node-ts-mongo/agents/optional/live/', import.meta.url),
)
/** npm puts these in every tarball whatever `files` says. */
const ALWAYS_INCLUDED = /^(package\.json|(readme|license|licence)(\..*)?)$/i
const EXACT_VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/
const OWNER = 'The University of British Columbia, Learning Technology Innovation Centre'
/**
 * What means nothing outside this repository, or should not leave it: a section of our design, a
 * plan's or a finding's name, a date, a person's name, another system's.
 */
const OURS_ALONE =
  /§|\b20\d\d-\d\d|\[M\d|\bRich\b|\b(Task|Decision|sitting) \d|\bFE-\d|\b(S|P|A|C|D|F)\d+[a-c]?\b|ORIENTATION|tlef|biocbot/
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)*\.[A-Za-z]{2,}/

const PACKAGES = [
  {
    dir: 'signin',
    /** passport-ubcshib, which it is built on, is under the same. */
    license: 'GPL-3.0-only',
    licenseSays: [
      'GNU GENERAL PUBLIC LICENSE',
      'Version 3, 29 June 2007',
      'END OF TERMS AND CONDITIONS',
      'why-not-lgpl.html',
    ],
    /** The GPL's text is not to be changed, so the copyright line is not in it. */
    copyright: { file: 'README.md', says: `Copyright (C) 2026 ${OWNER}` },
    name: 'ubc-manifest-signin',
    version: '0.1.0',
    /** Whose lockfile installs it, and so holds the hash of what is packed here. */
    installedBy: SKELETON,
    make: 'node scripts/kits-lock.mjs blueprints/node-ts-mongo/skeleton',
    ships: [
      'SKILL.md',
      'attributes.d.ts',
      'attributes.js',
      'helpers.js',
      'index.d.ts',
      'index.js',
      'session.d.ts',
      'session.js',
      'ubcshib.d.ts',
      'ubcshib.js',
    ],
    exports: {
      '.': ['createSignin'],
      // What the skeleton's `auth/` files give their older names to.
      './attributes.js': ['bridge', 'puid'],
      './session.js': ['sessionMiddleware'],
      './ubcshib.js': ['configureCwl', 'logoutUrl', 'samlEnvironment'],
    },
    /** Files a browser loads: it can resolve neither a package name nor a builtin. */
    browser: [] as string[],
  },
  {
    dir: 'live',
    license: 'MIT',
    licenseSays: ['MIT License', 'Permission is hereby granted, free of charge'],
    copyright: { file: 'LICENSE', says: `Copyright (c) 2026 ${OWNER}` },
    name: 'ubc-manifest-live',
    version: '0.1.0',
    installedBy: WITH_LIVE,
    make: 'node scripts/optional-lock.mjs blueprints/node-ts-mongo',
    ships: [
      'README.md',
      'SKILL.md',
      'browser.d.ts',
      'browser.js',
      'index.d.ts',
      'index.js',
    ],
    exports: { '.': ['createLive'], './browser.js': ['follow'] },
    browser: ['browser.js'],
  },
]

interface Manifest {
  name: string
  version: string
  license?: string
  author?: string
  type?: string
  private?: boolean
  files?: string[]
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  exports?: Record<string, { types: string; default: string }>
}

/**
 * Every module a source file names: `import`, `export … from`, `import()`, `require()`,
 * `import('…')` in a type, a JSDoc type or `@import` tag included, and `/// <reference>`. `null` is
 * a specifier that is not a literal, which nobody can check.
 */
function specifiers(fileName: string, text: string): (string | null)[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true)
  const found: (string | null)[] = [
    ...source.referencedFiles.map((ref) => `./${ref.fileName}`),
    ...source.typeReferenceDirectives.map((ref) => ref.fileName),
  ]
  const literal = (node: ts.Node | undefined) =>
    node && ts.isStringLiteralLike(node) ? node.text : null
  const visit = (node: ts.Node): void => {
    // `forEachChild` passes over a node's JSDoc, where a type can import too. Every comment above
    // it: the public `getJSDocCommentsAndTags` answers only the last.
    for (const doc of (node as { jsDoc?: ts.JSDoc[] }).jsDoc ?? []) visit(doc)
    if (
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isJSDocImportTag(node)
    ) {
      if (node.moduleSpecifier) found.push(literal(node.moduleSpecifier))
    } else if (ts.isExternalModuleReference(node)) {
      found.push(literal(node.expression))
    } else if (ts.isImportTypeNode(node)) {
      found.push(
        ts.isLiteralTypeNode(node.argument) ? literal(node.argument.literal) : null,
      )
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      found.push(literal(node.arguments[0]))
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/** `express-session/x` -> `express-session`; `@a/b/c` -> `@a/b`. */
const packageOf = (specifier: string) =>
  specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/')

it('reads every way a module can be named', () => {
  const source = `
    /// <reference path="../a.d.ts" />
    import one from 'one'
    import 'two'
    export * from 'three'
    const four = await import('four')
    const five = require('five')
    /** a comment naming import('not-code') */
    type Six = import('six').Six
    const seven = await import(\`./\${four}.js\`)
    /** @param {import('eight').Eight} it */
    function takes(it) {
      /** @type {Map<string, import('nine').Nine>} */
      const inside = new Map()
    }
    /** @import { Ten } from 'ten' */
    /** @typedef {import('eleven').Eleven} Last, with nothing after it */
  `
  expect(specifiers('x.ts', source)).toEqual([
    './../a.d.ts',
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    null,
    'eight',
    'nine',
    'ten',
    'eleven',
  ])
})

describe.each(PACKAGES)('$name, as it would be published', (kit) => {
  const source = join(KITS, kit.dir)
  let temporary: string
  let app: string
  let installed: string
  let manifest: Manifest
  let packed: string[]
  let integrity: string

  beforeAll(async () => {
    // Outside the worktree, so nothing resolves by walking up into the workspace.
    temporary = await realpath(await mkdtemp(join(tmpdir(), 'mf-kits-')))
    const { stdout } = await run(
      'npm',
      [
        'pack',
        '--json',
        '--offline',
        // Packing must not run anything; a script is refused below.
        '--ignore-scripts',
        '--pack-destination',
        temporary,
      ],
      { cwd: source, env: { ...process.env, npm_config_cache: join(temporary, 'npm') } },
    )
    const [tarball] = JSON.parse(stdout) as [
      { filename: string; integrity: string; files: { path: string }[] },
    ]
    integrity = tarball.integrity
    packed = tarball.files.map((file) => file.path).sort()

    app = join(temporary, 'app')
    await cp(SKELETON, app, {
      recursive: true,
      filter: (from) => !from.split(sep).includes('node_modules'),
    })
    installed = join(app, 'node_modules', kit.name)
    await mkdir(installed, { recursive: true })
    await run('tar', [
      '-xzf',
      join(temporary, tarball.filename),
      '-C',
      installed,
      '--strip-components=1',
    ])
    manifest = JSON.parse(
      await readFile(join(installed, 'package.json'), 'utf8'),
    ) as Manifest

    for (const dependency of Object.keys({
      ...manifest.dependencies,
      ...manifest.peerDependencies,
    })) {
      const link = join(app, 'node_modules', dependency)
      await mkdir(dirname(link), { recursive: true })
      await symlink(await realpath(join(source, 'node_modules', dependency)), link, 'dir')
    }
  }, 120_000)

  afterAll(async () => {
    if (temporary) await rm(temporary, { recursive: true, force: true })
  })

  it('is named, versioned and publishable', () => {
    expect(manifest).toMatchObject({
      name: kit.name,
      version: kit.version,
      type: 'module',
    })
    expect(manifest).not.toHaveProperty('private')
  })

  it('publishes nobody’s email address, in any file', async () => {
    const found: string[] = []
    for (const file of packed) {
      const email = EMAIL.exec(await readFile(join(installed, file), 'utf8'))
      if (email) found.push(`${file}: ${email[0]}`)
    }
    expect(found).toEqual([])
  })

  it('is under its licence, and says whose it is', async () => {
    expect(manifest).toMatchObject({ license: kit.license, author: OWNER })
    const text = await readFile(join(installed, 'LICENSE'), 'utf8')
    for (const words of kit.licenseSays) expect(text).toContain(words)
    const { file, says } = kit.copyright
    expect(await readFile(join(installed, file), 'utf8')).toContain(says)
  })

  it('says nothing in any file that only we would understand', async () => {
    const found: string[] = []
    for (const file of packed.filter((path) => path !== 'LICENSE')) {
      const lines = (await readFile(join(installed, file), 'utf8')).split('\n')
      lines.forEach((line, i) => {
        if (OURS_ALONE.test(line)) found.push(`${file}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(found).toEqual([])
  })

  it('has no script: none to run when it is installed, none to change what is published', () => {
    expect(manifest).not.toHaveProperty('scripts')
  })

  it('ships exactly the files it lists', () => {
    expect([...(manifest.files ?? [])].sort()).toEqual(kit.ships)
    expect(
      packed.filter((path) => !ALWAYS_INCLUDED.test(path) || kit.ships.includes(path)),
    ).toEqual(kit.ships)
    // Its page on npm.
    expect(packed).toContain('README.md')
  })

  it('pins every dependency and peer to the version the skeleton runs', async () => {
    const skeleton = JSON.parse(
      await readFile(join(SKELETON, 'package.json'), 'utf8'),
    ) as Manifest
    expect(manifest.optionalDependencies).toBeUndefined()
    for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
      expect(version, name).toMatch(EXACT_VERSION)
      expect(version, `${name}, as the skeleton pins it`).toBe(
        skeleton.dependencies?.[name],
      )
      const linked = JSON.parse(
        await readFile(join(app, 'node_modules', name, 'package.json'), 'utf8'),
      ) as Manifest
      expect(linked.version, `${name}, as the workspace installed it`).toBe(version)
    }
    // A peer is the app's own copy: any compatible version from the skeleton's up, and the tests
    // here run against exactly the skeleton's.
    for (const [name, range] of Object.entries(manifest.peerDependencies ?? {})) {
      const theirs = skeleton.dependencies?.[name]
      expect(theirs, `${name}, in the skeleton`).toMatch(EXACT_VERSION)
      expect(range, name).toBe(`^${theirs}`)
      expect(manifest.devDependencies?.[name], `${name}, for the tests`).toBe(theirs)
    }
  })

  it('is in its lockfile as it packs now, and brings no second copy of anything', async () => {
    const app = JSON.parse(
      await readFile(join(kit.installedBy, 'package.json'), 'utf8'),
    ) as Manifest
    expect(app.dependencies?.[kit.name]).toBe(kit.version)
    const { packages } = JSON.parse(
      await readFile(join(kit.installedBy, 'package-lock.json'), 'utf8'),
    ) as { packages: Record<string, Record<string, unknown>> }
    expect(packages[`node_modules/${kit.name}`], `run: ${kit.make}`).toMatchObject({
      version: kit.version,
      resolved: `https://registry.npmjs.org/${kit.name}/-/${kit.name}-${kit.version}.tgz`,
      integrity,
      ...(manifest.dependencies && { dependencies: manifest.dependencies }),
      peerDependencies: manifest.peerDependencies,
    })
    // Two passports would be two sign-ins: the app's own and ours, neither knowing the other.
    for (const name of Object.keys({
      ...manifest.dependencies,
      ...manifest.peerDependencies,
    }))
      expect(
        Object.keys(packages).filter((path) => path.endsWith(`node_modules/${name}`)),
      ).toEqual([`node_modules/${name}`])
  })

  it('reaches nothing but its own files, what it declares and node: builtins', async () => {
    const declared = Object.keys({
      ...manifest.dependencies,
      ...manifest.peerDependencies,
    })
    // Ours are not on a registry: the control plane least of all.
    expect(declared.filter((name) => name.startsWith('@manifest/'))).toEqual([])
    const read = async (file: string) =>
      specifiers(file, await readFile(join(installed, file), 'utf8'))
    // What a browser loads, and everything that imports in turn (a Set visits what is added).
    const browser = new Set(kit.browser)
    for (const file of browser) {
      for (const specifier of await read(file)) {
        const next = specifier?.startsWith('.') ? join(dirname(file), specifier) : null
        if (next && packed.includes(next)) browser.add(next)
      }
    }
    const problems: string[] = []
    for (const file of packed.filter((path) => /\.([cm]?js|ts)$/.test(path))) {
      for (const specifier of await read(file)) {
        let allowed = false
        if (specifier === null) {
          allowed = false
        } else if (specifier.startsWith('.')) {
          const target = resolve(installed, dirname(file), specifier)
          allowed = packed.some((path) => join(installed, path) === target)
        } else if (browser.has(file)) {
          allowed = false
        } else if (specifier.startsWith('node:')) {
          // `createRequire` would load anything, unseen by this reading.
          allowed = specifier !== 'node:module'
        } else {
          allowed = declared.includes(packageOf(specifier))
        }
        if (!allowed) problems.push(`${file}: ${specifier ?? '(not a literal)'}`)
      }
    }
    expect(problems).toEqual([])
  })

  it('is imported by an app, with what it depends on', async () => {
    const entries = Object.keys(kit.exports).map((entry) => join(kit.name, entry))
    await writeFile(
      join(app, 'import-kit.mjs'),
      `
const found = { exports: {} }
for (const entry of ${JSON.stringify(entries)}) {
  const module = await import(entry)
  found.exports[entry] = Object.keys(module).filter((key) => typeof module[key] === 'function')
}
for (const name of ${JSON.stringify(Object.keys(manifest.dependencies ?? {}))}) await import(name)
console.log(JSON.stringify(found))
`,
    )
    const { stdout } = await run(process.execPath, ['import-kit.mjs'], {
      cwd: app,
      env: {},
      timeout: 60_000,
    })
    expect(JSON.parse(stdout)).toEqual({
      exports: Object.fromEntries(
        Object.entries(kit.exports).map(([entry, names]) => [
          join(kit.name, entry),
          names,
        ]),
      ),
    })
    expect(Object.keys(manifest.exports ?? {})).toEqual(Object.keys(kit.exports))
    for (const target of Object.values(manifest.exports ?? {})) {
      expect(packed).toContain(join(target.types))
      expect(packed).toContain(join(target.default))
    }
  })

  it('brings a short SKILL.md saying when to use it', async () => {
    const skill = await readFile(join(installed, 'SKILL.md'), 'utf8')
    expect(skill.length).toBeLessThanOrEqual(2000)
    const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1]?.split('\n') ?? []
    expect(frontMatter).toEqual([
      `name: ${kit.name}`,
      expect.stringMatching(/^description: Use when \S.*/),
    ])
  })
})
