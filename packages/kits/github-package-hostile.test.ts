import { writeFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import {
  assetOf,
  byHand,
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
      'a path that climbs out',
      byHand([real, { path: 'package/../../x', content: 'x' }]),
      'package/../../x',
    ],
    ['a link', byHand([real, { path: 'package/x', type: '2' }]), 'package/x'],
    [
      'a path renamed by an extended header',
      byHand([{ path: 'x', type: 'x', content: '27 path=other/package.json\n' }, real]),
      'extended',
    ],
    [
      'a file after its end',
      byHand([real], Buffer.concat([Buffer.alloc(1024), Buffer.alloc(512, 1)])),
      'after its end',
    ],
    [
      'a build file, which npm runs',
      byHand([real, { path: 'package/binding.gyp', content: '{}' }]),
      'binding.gyp',
    ],
    [
      'packages of its own inside',
      byHand([real, { path: 'package/node_modules/b/package.json', content: other }]),
      'node_modules',
    ],
    [
      'no package.json',
      byHand([{ path: 'package/index.js', content: 'x' }]),
      'no package/package.json',
    ],
    ['no tarball in it', Buffer.from('hello'), 'not a tarball'],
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
