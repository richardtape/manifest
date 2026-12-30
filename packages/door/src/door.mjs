import http from 'node:http'
import { mirrorPath, namesAsked } from './mirror.mjs'
import { passing } from './passing.mjs'
import { checkEmbedding, checkQuestion, question } from './question.mjs'
import { Refused, refuse, TooLarge } from './refusal.mjs'

const MAX_BODY = 20 * 1024 * 1024
/** Every body, together, from its first byte until it has been sent on. */
const MAX_HELD = 24 * 1024 * 1024
/** The mirror writes the address it was asked by into what it answers, and npm keeps that in a lockfile: npm's own. */
const AS_NPM = { host: 'registry.npmjs.org', 'x-forwarded-proto': 'https' }
/** The words a caller acts on: it makes its conversation shorter. */
const TOO_LARGE = JSON.stringify({
  error: { message: 'request_too_large: the request is too large', type: 'refused_here' },
})
const ASKS = { '/v1/chat/completions': checkQuestion }

/**
 * THE DOOR: the one way out of a room. One port for the agent and its model, one for the app it tries and the models that
 * may have, one for the package mirror. Everything else is refused before anything is sent on.
 */
export function createDoor({
  key,
  agentModel,
  appModels,
  host,
  names,
  ports,
  model,
  mirror,
  log,
  missingSoFar = 0,
  quietMs = 15 * 60 * 1000,
}) {
  let held = 0
  const pass = passing({ key, model, log, quietMs })
  const packages = namesAsked({ missingSoFar, log })
  const say413 = (res) => {
    res.writeHead(413, { 'content-type': 'application/json', connection: 'close' })
    res.end(TOO_LARGE)
  }
  const say403 = (res, why) => {
    const message = `The door does not let this through: ${why}.`
    res.writeHead(403, { 'content-type': 'application/json', connection: 'close' })
    res.end(
      JSON.stringify({ error: res.forNpm ? message : { message, type: 'door_refused' } }),
    )
  }

  function toModel(models, paths) {
    return (req, res, record) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        log({ ...record, status: 200 })
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(
          JSON.stringify({
            object: 'list',
            data: models().map((id) => ({ id, object: 'model', owned_by: 'manifest' })),
          }),
        )
      }
      const check =
        req.method === 'POST' && Object.hasOwn(paths, req.url) ? paths[req.url] : null
      if (check === null) refuse('a path or method that is not allowed')
      const parts = []
      let size = 0,
        all = 0,
        over = null
      const free = () => {
        held -= size
        size = 0
      }
      req.on('close', () => {
        if (!req.complete) free()
      })
      req.on('data', (c) => {
        if ((all += c.length) > 4 * MAX_BODY) return req.destroy() // enough: it is not going to end
        if (over) return
        size += c.length
        held += c.length
        const why =
          size > MAX_BODY ? 'a body over 20 MB' : held > MAX_HELD ? 'busy' : null
        // Refused, but read to its end and thrown away: a caller that is still sending does not hear an early answer.
        if (why) {
          parts.length = 0
          free()
          over =
            why !== 'busy'
              ? () => {
                  log({ ...record, status: 413, why })
                  say413(res)
                }
              : () => {
                  log({ ...record, status: 503, why })
                  res.writeHead(503, {
                    'content-type': 'application/json',
                    'retry-after': '5',
                    connection: 'close',
                  })
                  res.end(
                    '{"error":{"message":"The door is busy with another large question. Try again."}}',
                  )
                }
          return
        }
        parts.push(c)
      })
      req.on('end', () => {
        if (over) return over()
        try {
          const q = question(Buffer.concat(parts), models(), check)
          parts.length = 0
          const body = Buffer.from(JSON.stringify(q)) // what we checked is what is sent, not what pi wrote
          pass(
            req,
            res,
            { ...record, model: q.model },
            {
              to: model,
              method: 'POST',
              path: req.url,
              body,
              sent: free,
              headers: {
                host: `${model.host}:${model.port}`,
                authorization: `Bearer ${key}`,
                'content-type': 'application/json',
                'content-length': body.length,
              },
            },
          )
        } catch (e) {
          free()
          answerRefusal(e, res, record)
        }
      })
    }
  }

  function toMirror(req, res, record) {
    if (!['GET', 'HEAD'].includes(req.method)) refuse('only reading is allowed')
    const path = mirrorPath(req.url)
    if (req.headers['content-length'] || req.headers['transfer-encoding'])
      refuse('a body')
    packages.ask(path, {
      ask: (seen, wantAnswer) =>
        pass(req, res, record, {
          to: mirror,
          method: req.method,
          path,
          headers: { ...AS_NPM },
          seen,
          wantAnswer,
        }),
      again() {
        log({ ...record, status: 404, again: true })
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end('{"error":"no such package available"}')
      },
      tooMany: () =>
        answerRefusal(
          new Refused(
            'too many names that do not exist have been asked for, so no new package can be fetched',
          ),
          res,
          record,
        ),
    })
  }

  function answerRefusal(e, res, record) {
    const why = e instanceof Refused ? e.message : 'the door failed'
    const large = e instanceof TooLarge
    log({
      ...record,
      status: large ? 413 : 403,
      why,
      ...(e instanceof Refused ? {} : { fault: e.name }),
    })
    if (!res.headersSent) {
      if (large) say413(res)
      else say403(res, why)
    }
  }

  const doorPorts = {}
  const servers = Object.entries({
    agent: toModel(() => [agentModel], ASKS),
    app: toModel(() => appModels, { ...ASKS, '/v1/embeddings': checkEmbedding }),
    mirror: toMirror,
  }).map(([which, handle]) => {
    const record = (req) => ({
      t: new Date().toISOString(),
      port: which,
      method: req.method,
      path: String(req.url).slice(0, 240),
    })
    const server = http.createServer({ maxHeaderSize: 16384 }, (req, res) => {
      res.on('error', () => {})
      res.forNpm = which === 'mirror' // npm prints `error` only when it is text
      try {
        if (
          !names.includes(String(req.headers.host).replace(/:\d+$/, '')) ||
          !String(req.headers.host).endsWith(`:${doorPorts[which]}`)
        )
          refuse('another host')
        if (req.headers.upgrade) refuse('an upgrade')
        handle(req, res, record(req))
      } catch (e) {
        req.resume()
        answerRefusal(e, res, record(req))
      }
    })
    const slam = (req, socket) => {
      log({ ...record(req), status: 403, why: 'a tunnel or an upgrade' })
      socket.on('error', () => {})
      socket.end(
        'HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
      )
    }
    server.on('connect', slam)
    server.on('upgrade', slam)
    return [which, server]
  })
  const listening = Promise.all(
    servers.map(
      ([which, s]) =>
        new Promise((ok, no) => {
          s.on('error', no)
          s.listen(ports[which], host, () => {
            doorPorts[which] = s.address().port
            ok()
          })
        }),
    ),
  )
  return {
    listening,
    ports: doorPorts,
    setAppModels: (m) => {
      appModels = m
    },
    setMissing: (n) => packages.set(n),
    close: () =>
      Promise.all(
        servers.map(
          ([, s]) =>
            new Promise((ok) => {
              s.close(ok)
              s.closeAllConnections()
            }),
        ),
      ),
  }
}
