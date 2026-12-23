import {
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  spawn,
} from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Writable } from 'node:stream'
import { createGunzip } from 'node:zlib'
import type { Grant } from './app-auth.js'
import { refsOf } from './webhooks.js'

/**
 * GIT OVER HTTP — git's "smart" protocol, served by core git alone (the plan's *Read this
 * first* 2, Task 1's `[M4]`): `GET …/info/refs?service=` answers a pkt-line service header
 * and `git <service> --stateless-rpc --advertise-refs`; `POST …/git-upload-pack` and
 * `…/git-receive-pack` pipe the request through `--stateless-rpc`. Alpine's git package has
 * no `git-http-backend`, and nothing here needs one.
 *
 * Four things over Task 1's probe, and they are GitHub's behaviour as git shows it:
 *  - no credential → `401` with `WWW-Authenticate: Basic realm="GitHub"`, so git asks for
 *    one (and, with `GIT_TERMINAL_PROMPT=0`, fails saying prompts are disabled);
 *  - a credential that cannot SEE the repository → `404` `Repository not found.` — GitHub
 *    hides a private repository's existence, from git as from the REST API;
 *  - `upload-pack` needs `contents: read` and `receive-pack` `contents: write`; short of it
 *    → `403` in GitHub's words — to an App's token, `Write access to repository not granted.`;
 *  - git runs with no system or global config, so the host's `~/.gitconfig` cannot change
 *    what the fake serves.
 *
 * **It records nothing about a credential except its login**, and only in a refusal.
 */

export const GIT_PATH =
  /^\/([^/]+)\/([^/]+?)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/

export interface GitRoute {
  org: string
  repo: string
  op: 'info/refs' | 'git-upload-pack' | 'git-receive-pack'
}

export function gitRouteOf(pathname: string): GitRoute | undefined {
  const m = GIT_PATH.exec(pathname)
  if (m === null) return undefined
  const [, org, repo, op] = m as unknown as [string, string, string, GitRoute['op']]
  return { org, repo, op }
}

export interface GitContext {
  /** The repository's bare directory, when it exists and the credential can see it. */
  resolve(route: GitRoute, grant: Grant): { dir: string; fullName: string } | undefined
  /** Whether the Authorization header named a credential the fake does not recognise. */
  grant: Grant | undefined
  authorizationPresent: boolean
  /**
   * Called once receive-pack has ACCEPTED a push, with who pushed and every ref's commit
   * BEFORE it (Task 9: one `push` webhook per ref that moved). The response to git is ended
   * only after this resolves, so a push that has returned has its deliveries in flight.
   */
  onPushed(route: GitRoute, pusher: Grant, before: Map<string, string>): Promise<void>
  /**
   * TEST-ONLY (the `notFoundAfterCreate` and `writeNotGrantedAfterCreate` quirks; FE-41): whether
   * this request, to a repository that IS there, is refused as GitHub refused one it had made
   * seconds before — `404` not found, or `403` write not granted — and which. Asked once the
   * request is known to be a valid one of `service`, before its permissions.
   */
  notYetReady?(
    route: GitRoute,
    service: 'git-upload-pack' | 'git-receive-pack',
  ): 'not-found' | 'write-not-granted' | undefined
  /**
   * TEST-ONLY (the `protocolV2` quirk; FE-41's fix round 2): a fetch whose client asks for protocol
   * v2 is served v2, as GitHub serves it. Without it the fake speaks v0 to everyone.
   */
  protocolV2?: boolean
}

const pkt = (s: string) => (s.length + 4).toString(16).padStart(4, '0') + s

function plain(
  res: ServerResponse,
  status: number,
  text: string,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers })
  res.end(text)
}

/**
 * git's environment: no system config, no global config, nothing of the caller's — and, under the
 * `protocolV2` quirk, `GIT_PROTOCOL=version=2`, the one value it ever has (never the header's text).
 */
function gitEnv(v2 = false): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    ...(v2 ? { GIT_PROTOCOL: 'version=2' } : {}),
  }
}

export function serveGit(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  route: GitRoute,
  ctx: GitContext,
): void {
  if (ctx.grant === undefined) {
    // GitHub answers an anonymous request for a private (or absent) repository with a
    // challenge, never with a 404 that would say whether it exists.
    plain(
      res,
      401,
      ctx.authorizationPresent
        ? 'Invalid username or token. Password authentication is not supported for Git operations.\n'
        : '',
      { 'www-authenticate': 'Basic realm="GitHub"' },
    )
    return
  }
  const grant = ctx.grant
  const found = ctx.resolve(route, grant)
  if (found === undefined) return plain(res, 404, 'Repository not found.\n')

  const service = route.op === 'info/refs' ? url.searchParams.get('service') : route.op
  if (service !== 'git-upload-pack' && service !== 'git-receive-pack') {
    return plain(res, 403, 'Service not enabled.\n')
  }
  if ((route.op === 'info/refs') !== (req.method === 'GET')) {
    return plain(res, 405, 'Method not allowed.\n')
  }
  const notReady = ctx.notYetReady?.(route, service)
  if (notReady !== undefined) {
    req.resume() // a refused push's pack is drained, never read
    return notReady === 'not-found'
      ? plain(res, 404, 'Repository not found.\n')
      : plain(res, 403, 'Write access to repository not granted.\n')
  }
  const held = grant.permissions.contents
  const allowed = service === 'git-upload-pack' ? held !== undefined : held === 'write'
  if (!allowed) {
    // GitHub's own words to an installation token, measured 2026-09-24 (conformance C11) —
    // not the "Permission to <repo> denied to <login>" that community answers report, which
    // is its answer to a PERSON.
    return plain(
      res,
      403,
      grant.kind === 'installation'
        ? 'Write access to repository not granted.\n'
        : `Permission to ${found.fullName}.git denied to ${grant.login}.\n`,
    )
  }

  // PROTOCOL V2 for a fetch, under the test-only quirk alone (FE-41's fix round 2), as GitHub and
  // `git http-backend` speak it: `GIT_PROTOCOL=version=2` when the client's `Git-Protocol` asks for
  // it, and no `# service=` header before v2's capabilities. A fetch is then three requests — the
  // advertisement, `ls-refs`, `fetch` — where v0's is two. A push stays v0: git has no v2 push.
  const v2 =
    ctx.protocolV2 === true &&
    service === 'git-upload-pack' &&
    /(^|:)version=2(:|$)/.test(String(req.headers['git-protocol'] ?? ''))
  const verb = service.slice(4)
  if (route.op === 'info/refs') {
    res.writeHead(200, {
      'content-type': `application/x-${service}-advertisement`,
      'cache-control': 'no-cache',
    })
    if (!v2) res.write(pkt(`# service=${service}\n`) + '0000')
    const p = spawn('git', [verb, '--stateless-rpc', '--advertise-refs', found.dir], {
      env: gitEnv(v2),
    })
    if (!wire(p, res, `${verb} --advertise-refs`)) return
    p.stdout.pipe(res)
    return
  }

  if (service === 'git-receive-pack') {
    void receive(req, res, route, found.dir, grant, ctx)
    return
  }
  res.writeHead(200, {
    'content-type': `application/x-${service}-result`,
    'cache-control': 'no-cache',
  })
  const p = spawn('git', [verb, '--stateless-rpc', found.dir], { env: gitEnv(v2) })
  if (!wire(p, res, verb)) return
  sendBody(req, p.stdin, verb)
  p.stdout.pipe(res)
}

const bodyOf = (req: IncomingMessage) =>
  req.headers['content-encoding'] === 'gzip' ? req.pipe(createGunzip()) : req

/**
 * The request's body into git's stdin. git may exit before reading it all, and `pipe` leaves
 * that EPIPE uncaught unless someone listens — it would end the fake. git's exit is what
 * `wire` reports; the rest of the request is drained, never read.
 */
function sendBody(req: IncomingMessage, stdin: Writable, what: string): void {
  const body = bodyOf(req)
  stdin.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') {
      console.error(`github-fake: writing to git ${what} failed: ${error.message}`)
    }
  })
  stdin.on('close', () => {
    body.unpipe(stdin)
    body.resume()
  })
  body.pipe(stdin)
}

/**
 * A PUSH: the refs snapshotted first, then receive-pack, then — only if it accepted the push
 * — `onPushed` with that snapshot, and only then the end of the response.
 */
async function receive(
  req: IncomingMessage,
  res: ServerResponse,
  route: GitRoute,
  dir: string,
  grant: Grant,
  ctx: GitContext,
): Promise<void> {
  let before: Map<string, string>
  try {
    before = await refsOf(dir)
  } catch (error) {
    console.error(`github-fake: cannot read the refs of ${dir}: ${String(error)}`)
    return plain(res, 500, 'the repository cannot be read\n')
  }
  res.writeHead(200, {
    'content-type': 'application/x-git-receive-pack-result',
    'cache-control': 'no-cache',
  })
  const p = spawn('git', ['receive-pack', '--stateless-rpc', dir], { env: gitEnv() })
  if (!wire(p, res, 'receive-pack')) return
  sendBody(req, p.stdin, 'receive-pack')
  p.stdout.pipe(res, { end: false })
  p.on('close', (code) => {
    if (code !== 0) return void res.end()
    ctx.onPushed(route, grant, before).then(
      () => res.end(),
      (error: unknown) => {
        // The push itself succeeded; a webhook the fake could not build is its operator's.
        console.error(`github-fake: after a push to ${dir}: ${String(error)}`)
        res.end()
      },
    )
  })
}

/**
 * A git that cannot start (not installed — Task 5's control (e)) or that fails is an
 * operator line and an ended response, never a request left hanging. False when git has no
 * pipes — out of file descriptors — and the caller then leaves it to these listeners.
 */
function wire(
  p: ChildProcess,
  res: ServerResponse,
  what: string,
): p is ChildProcessWithoutNullStreams {
  let stderr = ''
  p.stderr?.on('data', (d: Buffer) => {
    stderr += d.toString()
  })
  p.on('error', (error) => {
    console.error(`github-fake: git ${what} could not start: ${error.message}`)
    if (!res.headersSent) plain(res, 500, 'git is not available\n')
    else res.end()
  })
  p.on('close', (code) => {
    if (code !== 0) {
      console.error(
        `github-fake: git ${what} exited ${code}: ${stderr.trim().slice(0, 500)}`,
      )
    }
  })
  return Boolean(p.stdin && p.stdout && p.stderr)
}
