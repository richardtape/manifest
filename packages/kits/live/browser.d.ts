/**
 * Follows `url`, a route made with `stream`: `refresh` runs on opening, whenever something changed,
 * on reconnecting, when the page wakes, and every 15 s while there is no connection. Never twice at
 * once.
 *
 * A change is refreshed for at once when the last refresh began 2 s ago or more. Otherwise all that
 * change meanwhile share one, which begins 2 to 2.5 s after the last began. So while things keep
 * changing a page asks for the news about 27 times a minute, and the last change is always read.
 * Give a page the channel of what it shows: the fewer follow a busy channel, the fewer requests.
 *
 * One that rejects, or has not settled after 30 s, has failed, and is tried again every 15 to
 * 18 s until one succeeds: so it must reject when it did not get the news.
 *
 * `refresh` must abort itself within 30 s, as with `AbortSignal.timeout(20_000)` on its `fetch`.
 * `follow` stops waiting then but cannot cancel it, and its late answer could put old news on the
 * page over newer.
 *
 * Answers a function that stops everything.
 */
export declare function follow(url: string, refresh: () => Promise<void>): () => void
