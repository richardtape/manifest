import type { Request, RequestHandler } from 'express'
import type { Db } from 'mongodb'

export declare function createLive(o: { db: Db }): Live

export interface Live {
  /**
   * Says that something changed on `channel`, to every page open on it, whichever copy of the app
   * serves it. Call it after the change is saved. It never carries what changed.
   *
   * It resolves once the signal is recorded, or kept to be recorded when the database answers again:
   * within about 2 s, and never as a failure of a change the app has saved. After `close` it tries
   * once, for 2 s at most, and resolves either way. It rejects only for a channel that is not a
   * non-empty string.
   *
   * The one gap left is a copy that ends with a signal unrecorded: a crash between the app's save and
   * the signal, an end while the database is away, or an end while a signal's first attempt is still
   * waiting and then fails. Other copies' pages then learn of that change with their next refresh.
   */
  changed(channel: string): Promise<void>
  /**
   * The route a page follows. `channelOf` is asked once, when the page connects, and is where the
   * app decides who may listen: `null` is answered 403.
   *
   * It is not asked again: a stream that is already open outlives a sign-out, or the person's removal,
   * until the page closes or reconnects. It carries no news, only that something changed. So the
   * routes the page reads from must each check who is asking, as any route does.
   *
   * Each open page holds one connection. Over HTTP/1.1 a browser allows about six to one address, for
   * all its tabs together, so there a seventh page would wait. HTTP/2 has no such limit.
   */
  stream(
    channelOf: (req: Request) => string | null | Promise<string | null>,
  ): RequestHandler
  /**
   * Ends every stream, stops listening, and tries once more to record what is left, for 2 s at most.
   * That is for a process that is asked to stop. One that is replaced may not be asked, and needs
   * nothing: its pages connect to another copy and read the news again.
   *
   * On SIGTERM call `server.close` first, so that no new request comes, but wait for it only after
   * this: it waits for the streams, which only this ends. Then close the database.
   */
  close(): Promise<void>
}

/** The path of the page's half: `app.use('/live.js', express.static(browserFile))`. */
export declare const browserFile: string
