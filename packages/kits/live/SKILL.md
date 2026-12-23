---
name: ubc-manifest-live
description: Use when what one person does must appear on other people's open pages without them reloading.
---

# ubc-manifest-live

A page is told at once THAT something changed, then reads the news from the app's own routes, which check who is asking. It works across every copy of the app.

In `server.js`, before `app.use(errorHandler)`:

```js
import { browserFile, createLive } from 'ubc-manifest-live'

const live = createLive({ db: db() })
app.use('/live.js', express.static(browserFile))

// Who may listen, asked as a page connects. null: 403.
app.get('/boards/:id/live', live.stream(async (req) =>
  (await mayRead(req, req.params.id)) ? `board:${req.params.id}` : null))

// In a route, after saving:
await live.changed(`board:${req.params.id}`)
```

At its end, `app.listen`'s result kept:

```js
const server = app.listen(…)
process.once('SIGTERM', async () => {
  const closed = new Promise((done) => server.close(done))
  await live.close() // ends the streams
  await closed
  await client.close()
})
```

The page, in a `<script type="module">` file:

```js
import { follow } from '/live.js'

follow(`/boards/${id}/live`, async () => {
  const answer = await fetch(`/boards/${id}/notes`,
    { redirect: 'manual', signal: AbortSignal.timeout(20_000) }) // under 30 s
  if (answer.status === 401 || answer.type === 'opaqueredirect') return showSignInAgain()
  if (!answer.ok) throw new Error('no news') // tried again
  show(await answer.json())
})
```

`follow` calls it on opening, on changes (at most every 2 s), on reconnecting or waking, and again after it throws; never twice at once. It does the first load too. Redraw without losing what is being typed.

Phones follow what the presenter does; only the page showing results follows the answers.

Never:
- send the news itself, or put it or a name in a channel
- poll with `setInterval` too
- use one channel for everybody when people see different things
- use the `live_signals` collection
