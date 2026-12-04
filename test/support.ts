import { Coordinator } from "../src/coordinator.js"
import type { Task } from "../src/schema.js"
import { type KV, Store } from "../src/store.js"

export class MemoryKV implements KV {
  readonly data = new Map<string, unknown>()
  async get(key: string) {
    return structuredClone(this.data.get(key))
  }
  async set(key: string, value: unknown) {
    this.data.set(key, structuredClone(value))
  }
  async remove(key: string) {
    this.data.delete(key)
  }
  async scan({ prefix, after, limit = 100 }: { prefix: string; after?: string; limit?: number }) {
    const keys = [...this.data.keys()].filter((k) => k.startsWith(prefix) && (!after || k > after)).sort()
    const page = keys.slice(0, limit)
    return {
      entries: page.map((key) => ({ key, value: structuredClone(this.data.get(key)) })),
      next: keys.length > limit ? page.at(-1) : undefined,
    }
  }
}

export function makeCoordinator(kv = new MemoryKV()) {
  let clock = 1_000
  const events: { task: Task; previousStatus?: string }[] = []
  const coordinator = new Coordinator({
    store: new Store(kv),
    now: () => clock++,
    onTaskUpdated: (task, previousStatus) => void events.push({ task, previousStatus }),
  })
  return { kv, coordinator, events }
}

export async function rejection(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    return error as Error & { type: string; data: unknown }
  }
  throw new Error("expected rejection")
}
