import { cp, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** `ubc-manifest-signin`, whose code the skeleton's `auth/` files re-export. */
export const SIGNIN_PACKAGE = fileURLToPath(
  new URL('../../../kits/signin/', import.meta.url),
)

/**
 * Puts the package where `npm ci` would put it in an app laid out for a test: the files it ships and
 * nothing of its own `node_modules`, so what it imports is whatever the test placed beside it.
 */
export async function installSignin(app: string): Promise<void> {
  const into = join(app, 'node_modules/ubc-manifest-signin')
  await mkdir(into, { recursive: true })
  const { files } = JSON.parse(
    await readFile(join(SIGNIN_PACKAGE, 'package.json'), 'utf8'),
  ) as { files: string[] }
  for (const file of ['package.json', ...files])
    await cp(join(SIGNIN_PACKAGE, file), join(into, file))
}
