import type { Request, RequestHandler } from 'express'
import type { MongoClient } from 'mongodb'

/** The handlers `createSignin(...).mount(app)` already mounts. */
export declare function configureCwl(
  client: MongoClient,
  /** Runs once a sign-in has been checked, before there is a session. Failing fails the sign-in. */
  signedIn?: (user: {
    profile: unknown
    user: Record<string, string>
  }) => Promise<void> | void,
): {
  login: RequestHandler
  /** `login`, for a sign-in that ends on `to`: a path of this app's, which you have checked. */
  loginTo: (to: string | undefined) => RequestHandler
  callback: RequestHandler
  /** After `callback`: the page this sign-in was for. */
  pageAfter: (req: Request) => string | undefined
  logout: (returnTo: string) => RequestHandler
}
export declare function logoutUrl(): string
export declare function samlEnvironment(): string
