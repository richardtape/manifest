// Who runs an app: its owners, and the helpers an owner adds by email.
//
// The database answers every time. An app may run in several copies and any of them answers any
// request, so nothing here is remembered in the process: a helper removed through one copy is
// refused by the next request to any other.
//
// One document for each email, `_id` being the address trimmed and lower-cased:
//
//   added    true once `add()` named them; absent for somebody named only in `staff.emails`
//   puid     whose it is, written once, by the first sign-in whose mail matches
//   removed  true from `remove()` until the next `add()`
//
// An email is an invitation, not an identity. UBC guarantees only the PUID (attributes.js says
// why): an address can be given to somebody else later. So it is compared once, at a sign-in, and
// from then on only the PUID counts. A removal keeps its document, because `staff.emails` ships
// with the app and would otherwise let the person back in at the next restart.
//
// A person may have joined under two addresses, their old one and their new. Removing is of the
// person, so it ends every document with their PUID.

/** Injected by the platform. Read as a literal and with no fallback, as in session.js. */
const RAW = {
  MONGODB_DB_NAME: process.env.MONGODB_DB_NAME,
}

function required(name) {
  const value = RAW[name]
  if (!value) throw new Error(`${name} is required and was not injected`)
  return value
}

/** Something before the @, and a domain with a dot in it after. */
const ADDRESS = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/

/** Two writers of one new document: MongoDB lets the first in and tells the second this. */
const ALREADY_THERE = 11000

/**
 * An email address as it is stored and compared. Refuses anything that is not one, an object from a
 * request's body above all: it would reach the database as a query. The error is the caller's
 * (`status` 400).
 */
function normalise(email) {
  const address = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (!ADDRESS.test(address))
    throw Object.assign(new Error('An email address is needed.'), { status: 400 })
  return address
}

/** `staff`, checked at startup: a mistake in it fails the first boot, never a person's request. */
function readStaff(staff) {
  for (const list of ['puids', 'emails'])
    if (
      !Array.isArray(staff?.[list]) ||
      staff[list].some((entry) => typeof entry !== 'string' || !entry.trim())
    )
      throw new Error(`staff.${list} must be a list of strings, each in quotes`)
  // By its place, never by what it says: this is printed in the app's output, and it is about a person.
  const wrong = staff.emails.findIndex((email) => !ADDRESS.test(email.trim()))
  if (wrong !== -1)
    throw new Error(
      `staff.emails: number ${wrong + 1} of ${staff.emails.length} in the list is not an email address`,
    )
  return {
    puids: new Set(staff.puids.map((puid) => puid.trim())),
    emails: new Set(staff.emails.map(normalise)),
  }
}

/** Everything index.js asks about roles, over the app's own `MongoClient`. */
export function staffRecords(client, staff) {
  const { puids, emails } = readStaff(staff)
  const records = client.db(required('MONGODB_DB_NAME')).collection('signin_helpers')

  /**
   * One update that creates the document if it is not there, answering what was there before (`null`
   * for nothing). Between looking and creating, another copy may create it; the second try then
   * finds it. `undefined` when the document is there and `filter` does not accept it.
   */
  async function upsert(filter, update) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        return await records.findOneAndUpdate(filter, update, {
          upsert: true,
          returnDocument: 'before',
        })
      } catch (error) {
        if (error?.code !== ALREADY_THERE) throw error
      }
    }
    return undefined
  }

  return {
    async roleOf(puid) {
      if (puids.has(puid)) return 'owner'
      const theirs = await records.findOne({
        puid,
        removed: { $ne: true },
        // An address taken out of `staff.emails` is out, though its document remains.
        $or: [{ added: true }, { _id: { $in: [...emails] } }],
      })
      return theirs ? 'helper' : null
    },

    /**
     * Called when a sign-in has been checked, with what the IdP said. `puid` is written only where
     * there is none, in the one update that looks: of two people with one address, the first.
     */
    async signedIn({ puid, email }) {
      let address
      try {
        address = normalise(email)
      } catch {
        // The IdP released no address: there is nothing to match, and the sign-in stands.
        return
      }
      const waiting = { _id: address, puid: { $exists: false }, removed: { $ne: true } }
      const theirs = { $set: { puid } }
      if (emails.has(address)) await upsert(waiting, theirs)
      else await records.updateOne({ ...waiting, added: true }, theirs)
    },

    helpers: {
      async list() {
        const found = new Map([...emails].map((email) => [email, false]))
        for (const record of await records.find({}).toArray()) {
          const helps = !record.removed && (record.added || emails.has(record._id))
          if (helps) found.set(record._id, record.puid !== undefined)
          else found.delete(record._id)
        }
        return [...found]
          .map(([email, joined]) => ({ email, joined }))
          .sort((a, b) => (a.email < b.email ? -1 : 1))
      },

      /** Somebody who is a helper already stays as they are, whoever's PUID they have. */
      async add(email) {
        const address = normalise(email)
        if (emails.has(address))
          await upsert(
            { _id: address },
            { $set: { added: true }, $unset: { removed: '' } },
          )
        else
          await upsert(
            { _id: address, added: { $ne: true } },
            { $set: { added: true }, $unset: { removed: '', puid: '' } },
          )
      },

      /**
       * Forgets the PUID too, so an address added again is an invitation again. The person's other
       * addresses go FIRST: were this to fail before the one named is written, that one still says
       * whose it is, and removing it again finishes the work. Not so for somebody who joined under it
       * meanwhile: by then it no longer says so, and if ending their others fails, they stay a helper
       * until one of those others is removed.
       */
      async remove(email) {
        const address = normalise(email)
        const gone = { $set: { removed: true }, $unset: { added: '', puid: '' } }
        const endOthers = (puid) =>
          records.updateMany({ puid, _id: { $ne: address } }, gone)
        const known = (await records.findOne({ _id: address }))?.puid
        if (known !== undefined) await endOthers(known)
        const before = await upsert({ _id: address }, gone)
        if (before === undefined)
          throw new Error('a helper could not be removed: the database refused twice')
        // Somebody joined under this address since it was looked at.
        if (before?.puid !== undefined && before.puid !== known)
          await endOthers(before.puid)
      },
    },
  }
}
