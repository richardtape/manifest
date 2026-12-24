import type { Express, Request, RequestHandler } from 'express'
import type { MongoClient } from 'mongodb'

export declare function createSignin(o: {
  /** The one client the app already holds. */
  client: MongoClient
  /**
   * `config/staff.json`. Owners are named by PUID; an address in `emails` is a helper's. When
   * somebody leaves, call `helpers.remove()`. An address only taken out of `emails` is out once that
   * version runs, but listed again later, the same person is back; and somebody added with
   * `helpers.add()` stays until removed.
   */
  staff: { puids: string[]; emails: string[] }
}): Signin

export interface Signin {
  /**
   * Form parsing, sessions and the sign-in routes. Before every route of the app's own: it also
   * refuses, with 403, a request to change something that began on another site's page.
   */
  mount(app: Express): void
  /** Who is signed in. `email` and `name` are empty when the IdP released none. */
  person(req: Request): { puid: string; email: string; name: string } | null
  /** Read from the database on every call. */
  roleOf(req: Request): Promise<'owner' | 'helper' | null>
  /** Owners and helpers. 401 signed out, 403 otherwise; a page request is sent to /login, and back to that page. */
  requireStaff: RequestHandler
  /** Owners only. */
  requireOwner: RequestHandler
  helpers: {
    /** `joined`: they have signed in since they were added. */
    list(): Promise<{ email: string; joined: boolean }[]>
    /** They are a helper from their next sign-in. */
    add(email: string): Promise<void>
    /**
     * The person, under every address they joined by. Refused from their next request, and until
     * `add()`, even if `staff.emails` names them.
     */
    remove(email: string): Promise<void>
  }
}
