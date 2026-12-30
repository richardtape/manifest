import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

/**
 * D22: *"If the console needs something the API does not expose, the API is incomplete."*
 * This is the converse, and it is the claim §16's *API completeness* tier exists to make
 * checkable: **every operation the published contract declares has a CALLER in the
 * console.**
 *
 * It reads ONE file — `src/api.ts` — which is the whole reason Decision 6 put every call
 * there. Scanning the screens instead would be a text match over prose and JSX, which is
 * the shape that turned a gate red on a file with no forbidden import (P5b sitting 8, F3).
 *
 * IF THIS TEST IS RED THE HONEST FIXES ARE TWO: add the caller, or add the operation to
 * `DELIBERATELY_UNCALLED` **with a reason a reader can check**. Weakening the regex is not
 * one of them — an operation that no client calls is a claim about the API's completeness,
 * and the list is where that claim is recorded.
 */
const NO_ROOMS_HERE =
  'an agent’s room is worked in by a server that runs an agent (the faculty front-end’s), never by a person in a browser; its events are on this console’s stream, and P11’s console is where an administrator would see rooms'
const DELIBERATELY_UNCALLED: Record<string, string> = {
  // The agent rooms plan, step 2 (2026-12-30): their caller is `manifest-app`’s server, from step 3.
  openAgentRoom: NO_ROOMS_HERE,
  listAgentRooms: NO_ROOMS_HERE,
  getAgentRoom: NO_ROOMS_HERE,
  setAgentRoom: NO_ROOMS_HERE,
  putRoomFiles: NO_ROOMS_HERE,
  restAgentRoom: NO_ROOMS_HERE,
  removeAgentRoom: NO_ROOMS_HERE,
  runInRoom: NO_ROOMS_HERE,
  watchRoomDoor: NO_ROOMS_HERE,
  // **EMPTY AGAIN SINCE THE LOAD REHEARSAL PLAN'S TASK 7 (sitting 5, 2026-10-15)**, and that is a measurement: every
  // operation has a caller. Its Task 5 parked THREE here naming Task 7 as their remover — `runLoadRehearsal`,
  // `getLoadRehearsal` and `listLoadRehearsals`, on the wire a sitting before the launch checklist's *Run the load
  // rehearsal* — and Task 7 added their callers and removed the three in one commit.
  //
  // **EMPTY AGAIN SINCE THE LAUNCH PATH PLAN'S TASK 13 (sitting 10, 2026-10-01)**, and that is a
  // measurement: all 72 operations have a caller. Its Tasks 9–12 parked SIX here naming Task 13 as
  // their remover — `draftIamRegistration` and `submitIamRegistration`, `draftPrivacyAssessment` and
  // `submitPrivacyAssessment` for the Launch records screen's owner half, `requestApproval` for the
  // launch checklist's *Ask an administrator to sign this off*, and `listQueue` for the
  // administrators' Queue screen — and Task 13 added their callers and removed the six in one commit.
  //
  // **EMPTY AGAIN SINCE THE FRONT-END ENABLEMENT PLAN'S TASK 13 (sitting 10, 2026-09-28)**, and
  // that is a measurement: all 66 operations have a caller. That plan parked TWELVE here naming
  // Task 13 as their remover — `listInstances` and `getInstanceOutput` (Task 3), `updateProject`
  // (Task 6), the four agent-session operations and FE-1's two intake operations (Task 10),
  // `archiveProject` and `restoreProject` (Task 11) and `deleteProject` (Task 12) — and Task 13
  // added their callers and removed the twelve parks in one commit (the stale-park check below).
  //
  // **EMPTY AGAIN SINCE THE AUTHORING API PLAN'S TASK 10 (sitting 7, 2026-09-26)**, and that
  // is a measurement: all 51 operations have a caller. That plan's Tasks 5, 6 and 8 parked
  // eight here naming Task 10 as their remover — `getTree`, `getFile`, `listCommits`,
  // `getCommit` and `createCommit` for the Code screen, `listAppSecrets`, `setAppSecret` and
  // `clearAppSecret` for the Secrets screen — and Task 10 added their callers and removed the
  // parks in one commit, which the stale-park check below is what made necessary.
  //
  // **IT WAS EMPTY BEFORE, TOO** — all 43 operations had a caller (P6b Task 10).
  // It was empty through the whole of P5c (34 operations) and again from P6a Task 18 (41).
  // P6b Task 9 parked its two preview operations here naming their remover, and Task 10
  // removed both in the same sitting (P6b Decision 19) — so the console's Approve button was
  // never broken across a session boundary.
  //
  // **AN EMPTY LIST IS NOT A COMPLETE API.** This gate asks whether every operation the
  // document DECLARES has a caller. It cannot ask the converse — whether the console needs
  // an operation the document does not declare — and P6a sitting 10 found one: the diff an
  // administrator approves was computed INSIDE the approval, so no client could show it
  // before the decision. P6b Task 9's stored preview is that missing operation, and this
  // list being empty again is only half of the evidence; the other half is a person reading
  // the preview before deciding (Task 10's click, Task 11's clicked acceptance).
}

/**
 * COMMENTS OUT, STRING BODIES KEPT. The THIRD copy of this scanner in the repository, after
 * `packages/journey/src/boundary.test.ts` and this package's own `boundary.test.ts`, and
 * the duplication is deliberate for the reason that file states: it lives in a test file,
 * and a test file is not a module anything imports — importing one from another would
 * register its suites twice.
 *
 * It matters MORE here than there, because of the direction the failure points. A comment
 * in `api.ts` that happened to contain `client.GET('/v1/…')` would make this gate report an
 * operation as CALLED when nothing calls it — a gate that says *"the API is complete"* when
 * it is not. The boundary test's false positive costs a gate; this one would cost the
 * claim.
 */
function executableSource(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const two = text.slice(i, i + 2)
    if (two === '//') {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (two === '/*') {
      i += 2
      while (i < text.length && text.slice(i, i + 2) !== '*/') i++
      i += 2
      continue
    }
    const ch = text[i]!
    if (ch === "'" || ch === '"' || ch === '`') {
      out += ch
      i++
      while (i < text.length && text[i] !== ch) {
        if (text[i] === '\\') {
          out += text.slice(i, i + 2)
          i += 2
          continue
        }
        out += text[i]
        i++
      }
      out += ch
      i++
      continue
    }
    out += ch
    i++
  }
  return out
}

interface Document {
  paths: Record<string, Record<string, { operationId?: string }>>
}

describe('§16’s API completeness tier (D22)', () => {
  it('every operation in the published contract has a caller in the console', async () => {
    const document = JSON.parse(
      await readFile(new URL('../../contract/openapi.json', import.meta.url), 'utf8'),
    ) as Document
    const source = executableSource(
      await readFile(new URL('./api.ts', import.meta.url), 'utf8'),
    )
    const stream = executableSource(
      await readFile(new URL('./stream.ts', import.meta.url), 'utf8'),
    )
    const auth = executableSource(
      await readFile(new URL('./auth.ts', import.meta.url), 'utf8'),
    )

    const uncalled: string[] = []
    // A PARKED OPERATION THAT HAS A CALLER IS A STALE PARK (P6b Task 10): the entry outlived
    // its remover, and from then on it hides that caller's deletion from this gate. Task 9
    // parked two and Task 10 removed both; this is what says the removal happened.
    const staleParks: string[] = []
    let checked = 0
    for (const [path, operations] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        const id = operation.operationId
        if (id === undefined) continue
        checked++
        // THE STREAM IS ONE OF THE 34, NOT A 35th (P5c sitting 1, F5): it is in `d.paths`
        // as `GET /v1/projects/{projectId}/events`. It is not a client method either —
        // `subscribe` opens it, from stream.ts — so it is COUNTED and looked for there.
        const called =
          id === 'streamProjectEvents'
            ? /\bsubscribe\s*\(/.test(stream)
            : new RegExp(
                `client\\.${method.toUpperCase()}\\(\\s*['"]${path.replace(/[{}]/g, '\\$&')}['"]`,
              ).test(source)
        if (id in DELIBERATELY_UNCALLED) {
          if (called) staleParks.push(id)
          continue
        }
        if (!called) uncalled.push(`${method.toUpperCase()} ${path} (${id})`)
      }
    }

    expect(uncalled).toEqual([])
    expect(staleParks).toEqual([])
    // A document that failed to parse, or a path table that came back empty, validates
    // perfectly against an empty list. Assert what was READ (P5b sitting 8, F3).
    expect(checked, 'no operations were read from the document').toBeGreaterThan(30)
    // And that auth.ts still owns the two endpoints the client cannot carry, because they
    // are deliberately outside /v1 (D23.8) and so are outside the count above.
    expect(auth).toContain('/auth/login')
    expect(auth).toContain('/auth/logout')
  })

  /**
   * THE SCANNER'S OWN CLAIM, because everything above rests on it — and on the one
   * direction that would make this gate lie: a call that exists only inside a comment must
   * NOT count as a caller.
   */
  it('does not count a call that exists only in a comment', () => {
    const stripped = executableSource(
      [
        "// client.GET('/v1/ghost')",
        "/** and a doc comment saying client.GET('/v1/phantom'). */",
        "const real = client.GET('/v1/me')",
      ].join('\n'),
    )
    expect(/client\.GET\(\s*['"]\/v1\/ghost['"]/.test(stripped)).toBe(false)
    expect(/client\.GET\(\s*['"]\/v1\/phantom['"]/.test(stripped)).toBe(false)
    // The positive half: a scanner that ate the source would also answer false above.
    expect(/client\.GET\(\s*['"]\/v1\/me['"]/.test(stripped)).toBe(true)
  })
})
