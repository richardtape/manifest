interface Waiting {
  person: string
  asked: number
}

/**
 * WHOSE TURN IT IS. A place in the line is kept by asking again: whoever has not asked for a while has gone, and the next
 * need not wait for them.
 */
export function createLine({
  lostAfterMs,
  now,
}: {
  lostAfterMs: number
  now: () => number
}) {
  // In the order they first came: a Map keeps it when an entry is written again.
  const line = new Map<string, Waiting>()
  const forget = () => {
    for (const [id, { asked }] of line) if (now() - asked > lostAfterMs) line.delete(id)
  }
  return {
    /** Takes a place, or keeps the one it has. */
    ask(id: string, person: string): void {
      forget()
      line.set(id, { person, asked: now() })
    },
    leave: (id: string) => void line.delete(id),
    /** From 1; null for one that does not wait. */
    place(id: string): number | null {
      forget()
      const at = [...line.keys()].indexOf(id)
      return at < 0 ? null : at + 1
    },
    /** Whether it is among the first `free`, past those who may not have one now and so hold nobody up. */
    mayGo(id: string, free: number, busy: (person: string) => boolean): boolean {
      forget()
      const able: string[] = []
      const people = new Set<string>()
      for (const [one, { person }] of line) {
        if (busy(person) || people.has(person)) continue
        people.add(person)
        able.push(one)
      }
      return able.slice(0, Math.max(0, free)).includes(id)
    },
  }
}
