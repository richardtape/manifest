import type { EngineClient } from '../../docker/engine.js'
import { talk } from './talk.js'

/** Runs a short program of OURS in a container, to its end: its code and its lines. Never one whose words are long. */
export async function execute(
  engine: EngineClient,
  container: string,
  command: string[],
  options: { user?: string; within?: number } = {},
): Promise<{ code: number | null; lines: string[] }> {
  const one = talk(engine, container, command, options)
  one.end()
  const late = setTimeout(() => one.drop(), options.within ?? 30_000)
  const lines: string[] = []
  try {
    for await (const line of one.lines) if (lines.length < 1_000) lines.push(line)
    return { code: await one.closed, lines }
  } finally {
    clearTimeout(late)
  }
}
