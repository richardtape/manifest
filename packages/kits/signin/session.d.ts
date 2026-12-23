import type { RequestHandler } from 'express'
import type { MongoClient } from 'mongodb'

/** Sessions in the app's own database. `createSignin(...).mount(app)` already does this. */
export declare function sessionMiddleware(client: MongoClient): RequestHandler
