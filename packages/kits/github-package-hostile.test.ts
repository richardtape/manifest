import { writeFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import {
  assetOf,
  byHand,
  entryOf,
  command,
  held,
  LIMIT,
  list,
  listed,
  packed,
  releases,
  REPO,
  sent,
} from './github-package.testing.js'

/**
 * WHAT A RELEASE COULD HOLD TO GET PAST scripts/github-package.mjs. npm drops the first part of every
 * path in a tarball, whatever it is, and keeps the last file of a name, so a check that reads only
 * `package/package.json` can be shown one package while npm installs another (the review of 2026-12-23).
 */
const good = { name: 'a-package', version: '1.2.3' }
const real = { path: 'package/package.json', content: JSON.stringify(good) }
const other = JSON.stringify({ ...good, scripts: { postinstall: 'x' } })

async function refused(why: string) {
  const { code, said } = await command('add', REPO, '1.2.3')
  expect(said).toContain(why)
  expect(code).toBe(1)
  expect(sent).toEqual([])
}

describe('a file is refused, with nothing sent and nothing written down', () => {
  const odd = 'is not written as'
  const hidden = Buffer.concat(
    entryOf({ path: 'package/package.json', content: other }),
  ).toString('latin1')
  it.each<[string, Buffer, string]>([
    [
      'a second package.json under another folder',
      byHand([real, { path: 'other/package.json', content: other }]),
      'other/package.json',
    ],
    [
      'one under no folder',
      byHand([real, { path: './package.json', content: other }]),
      './package.json',
    ],
    ['one written twice', byHand([real, { ...real, content: other }]), 'twice'],
    [
      'one in another case',
      byHand([real, { path: 'package/PACKAGE.json', content: other }]),
      'twice',
    ],
    [
      'one with a letter a disk takes for another',
      byHand([real, { path: 'package/package.j\xc5\xbfon', content: other }]),
      'characters',
    ],
    [
      'one hidden in a folder that has a size',
      byHand([real, { path: 'package/d', content: hidden, over: { 156: '5' } }]),
      odd,
    ],
    [
      'one hidden in a file that has a link’s name',
      byHand([real, { path: 'package/x', content: hidden, over: { 157: 'y' } }]),
      odd,
    ],
    [
      'one hidden by a checksum npm reads on past',
      byHand([real, { path: 'package/x', content: hidden, sum: '00012345' }]),
      odd,
    ],
    [
      'one whose folder npm does not read',
      byHand([
        real,
        {
          path: 'x/package.json',
          content: other,
          over: { 257: 'ustar  \0', 345: 'package' },
        },
      ]),
      odd,
    ],
    [
      'a path that climbs out',
      byHand([real, { path: 'package/../../x', content: 'x' }]),
      'package/../../x',
    ],
    [
      'a link',
      byHand([real, { path: 'package/x', over: { 156: '2', 157: 'package.json' } }]),
      odd,
    ],
    [
      'an extended header',
      byHand([
        { path: 'x', content: '27\tpath=other/package.json\n', over: { 156: 'x' } },
        real,
      ]),
      odd,
    ],
    [
      'a path too long for one header',
      byHand([real, { path: `package/${'a'.repeat(92)}` }]),
      odd,
    ],
    [
      'a file after its end',
      byHand(
        [real],
        Buffer.concat([Buffer.alloc(1024), ...entryOf({ ...real, content: other })]),
      ),
      'does not end',
    ],
    [
      'something after a file',
      byHand([
        {
          ...real,
          content: `${real.content}\0{}`,
          over: { 124: `${real.content.length.toString(8).padStart(10, '0')} \0` },
        },
      ]),
      'hidden after',
    ],
    [
      'a second gzip after some zeros',
      Buffer.concat([
        byHand([real]),
        Buffer.alloc(64),
        byHand([{ ...real, content: other }]),
      ]),
      'more after its end',
    ],
    [
      'a build file, which npm runs',
      byHand([real, { path: 'package/binding.gyp', content: '{}' }]),
      'binding.gyp',
    ],
    [
      'packages of its own inside',
      byHand([real, { path: 'package/Node_Modules/b/package.json', content: other }]),
      'node_modules',
    ],
    [
      'no package.json',
      byHand([{ path: 'package/index.js', content: 'x' }]),
      'no package/package.json',
    ],
    ['no tarball in it', Buffer.from('hello'), 'not a tarball'],
    [
      'a list of its own of what to install',
      byHand([real, { path: 'package/NPM-shrinkwrap.json', content: '{}' }]),
      'list of its own',
    ],
    [
      'a file that is the folder of another',
      byHand([{ path: 'package/Package.json/x', content: 'x' }, real]),
      'is a folder of another file',
    ],
  ])(
    '%s',
    async (_what, bytes, why) => {
      releases.set(assetOf('1.2.3'), bytes)
      await refused(why)
      expect(await listed()).toEqual({})
    },
    LIMIT,
  )

  it(
    'one that GitHub sends on to another repository, as it does when one is renamed or given away',
    async () => {
      releases.set(assetOf('1.2.3', 'stranger/a-package'), await packed(good))
      releases.set(assetOf('1.2.3'), {
        to: `/github${assetOf('1.2.3', 'stranger/a-package')}`,
      })
      await refused('stranger/a-package')
    },
    LIMIT,
  )

  it(
    'a package with a scope, which its address and the rules of the mirror are not made for',
    async () => {
      await writeFile(
        list,
        JSON.stringify({ [REPO]: { package: '@ubc/thing', versions: {} } }),
      )
      await refused('@ubc/thing has a scope')
    },
    LIMIT,
  )
})

describe('what an approved package brings with it comes from npm, by name', () => {
  it.each([
    ['dependencies', 'https://example.invalid/evil.tgz'],
    ['dependencies', 'someone/else'],
    ['optionalDependencies', 'git+ssh://git@example.invalid/x.git'],
    ['peerDependencies', 'file:../x'],
    ['dependencies', 'npm:other@1.0.0'],
    ['dependencies', 7],
  ])(
    'refused: %s naming %s',
    async (kind, asked) => {
      releases.set(
        assetOf('1.2.3'),
        byHand([
          {
            path: 'package/package.json',
            content: JSON.stringify({ ...good, [kind]: { stranger: asked } }),
          },
        ]),
      )
      await refused('asks for stranger by an address')
      expect(await listed()).toEqual({})
    },
    LIMIT,
  )

  it(
    'taken: ranges of versions, and a private one; and what only a registry may say is left out',
    async () => {
      const content = JSON.stringify({
        ...good,
        private: true,
        _hasShrinkwrap: true,
        _resolved: 'x',
        dependencies: { a: '^1.0.0 || >=2 <3', b: '*' },
      })
      releases.set(assetOf('1.2.3'), byHand([{ path: 'package/package.json', content }]))
      expect((await command('add', REPO, '1.2.3')).code).toBe(0)
      const said = JSON.parse(sent[0]!.body).versions['1.2.3']
      expect(Object.keys(said).filter((key) => key.startsWith('_'))).toEqual(['_id'])
      expect(said.dependencies).toEqual({ a: '^1.0.0 || >=2 <3', b: '*' })
    },
    LIMIT,
  )
})

it(
  'a file made by npm pack itself is taken, with a long path and a program in it',
  async () => {
    const bytes = await packed(good, {
      'bin/run.sh': '#!/bin/sh\n',
      [`docs/${'a'.repeat(80)}.html`]: 'x',
    })
    releases.set(assetOf('1.2.3'), bytes)
    expect((await command('add', REPO, '1.2.3')).said).toContain('is in the mirror')
  },
  LIMIT,
)

describe('the version npm takes when none is named', () => {
  it.each([
    ['1.0.0', '1.0.1', true],
    ['1.0.0', '0.9.1', false],
    ['1.0.0', '1.1.0-rc.1', false],
    ['1.0.0-rc.2', '1.0.0-rc.10', true],
    ['1.0.0-rc.1', '1.0.0', true],
  ])(
    'with %s held, adding %s: it becomes the new one, %s',
    async (before, version, moves) => {
      releases.set(assetOf(version), await packed({ name: 'a-package', version }))
      held.set('a-package', {
        versions: { [before]: { dist: { integrity: 'sha512-x' } } },
      })
      expect((await command('add', REPO, version)).code).toBe(0)
      expect(JSON.parse(sent[0]!.body)['dist-tags'].latest).toBe(
        moves ? version : undefined,
      )
    },
    LIMIT,
  )
})
