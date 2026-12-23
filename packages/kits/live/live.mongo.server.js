// One copy of an app, for live.mongo.test.ts: a count a channel, kept in the app's own database.
// Everything ends on SIGTERM by itself: there is no process.exit, so a leak keeps it alive.
import express from 'express'
import { MongoClient } from 'mongodb'
import { createLive } from './index.js'

const client = await new MongoClient(process.env.MONGO).connect()
const db = client.db()
const live = createLive({ db })
const counts = db.collection('counts')

const app = express()
app.get(
  '/news/:channel',
  live.stream((req) => (req.params.channel === 'nobody' ? null : req.params.channel)),
)
app.get('/count/:channel', async (req, res, next) => {
  try {
    const found = await counts.findOne({ _id: req.params.channel })
    res.json(found?.count ?? 0)
  } catch (error) {
    next(error)
  }
})
async function change(channel) {
  // By `_id`, which is unique: two servers' first changes at once must not make two counts.
  await counts.updateOne({ _id: channel }, { $inc: { count: 1 } }, { upsert: true })
  await live.changed(channel)
}
app.post('/change/:channel', async (req, res, next) => {
  try {
    const times = Array.from({ length: Number(req.query.times) })
    await Promise.all(times.map(() => change(req.params.channel)))
    res.end()
  } catch (error) {
    next(error)
  }
})

app.post('/signal/:channel', async (req, res, next) => {
  try {
    await live.changed(req.params.channel)
    res.end()
  } catch (error) {
    next(error)
  }
})

// A request that is still running when live updates have closed: it saves its change only then.
let liveClosed
const afterLive = new Promise((resolve) => (liveClosed = resolve))
app.post('/late/:channel', async (req, res, next) => {
  try {
    process.send('late')
    await afterLive
    await change(req.params.channel)
    res.end()
  } catch (error) {
    next(error)
  }
})

const server = app.listen(Number(process.env.PORT), '127.0.0.1', () =>
  process.send({ port: server.address().port }),
)
process.once('SIGTERM', async () => {
  const closed = new Promise((done) => server.close(done))
  await live.close()
  liveClosed()
  await closed
  await client.close()
  process.disconnect()
})
