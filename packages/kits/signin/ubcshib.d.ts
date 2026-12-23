import type { RequestHandler } from 'express'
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
  callback: RequestHandler
  logout: (returnTo: string) => RequestHandler
}
export declare function logoutUrl(): string
export declare function samlEnvironment(): string
