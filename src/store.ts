import { Settings, Task } from "./schema.js"

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

/** The subset of `ctx.storage` the store needs, so tests can substitute an in-memory map. */
export interface KV {
  get(key: string): Promise<unknown>
  set(key: string, value: Json): Promise<void>
  remove(key: string): Promise<void>
  scan(options: { prefix: string; after?: string; limit?: number }): Promise<{
    entries: readonly { key: string; value: unknown }[]
    next?: string
  }>
}

const TASK_PREFIX = "task/"
const SETTINGS_PREFIX = "settings/"
const INSTANCE_KEY = "instance"

/** The coordinator protocol this server speaks, reported by `ensureRunning`. */
export const PROTOCOL_VERSION = 1

export const taskKey = (taskID: string) => `${TASK_PREFIX}${taskID}`
export const settingsKey = (projectID: string) => `${SETTINGS_PREFIX}${projectID}`

const toJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Json

export class Store {
  constructor(
    private readonly kv: KV,
    private readonly warn: (message: string) => void = () => {},
  ) {}

  /** Reads every stored task, skipping (and reporting) records that no longer parse. */
  async loadTasks(): Promise<Task[]> {
    const tasks: Task[] = []
    let after: string | undefined
    do {
      const page = await this.kv.scan({ prefix: TASK_PREFIX, after, limit: 100 })
      for (const entry of page.entries) {
        const parsed = Task.safeParse(entry.value)
        if (parsed.success) tasks.push(parsed.data)
        else this.warn(`Skipping unreadable task record ${entry.key}: ${parsed.error.message}`)
      }
      after = page.next
    } while (after)
    return tasks
  }

  saveTask(task: Task) {
    return this.kv.set(taskKey(task.id), toJson(task))
  }

  removeTask(taskID: string) {
    return this.kv.remove(taskKey(taskID))
  }

  async getSettings(projectID: string): Promise<Settings> {
    const parsed = Settings.safeParse((await this.kv.get(settingsKey(projectID))) ?? {})
    if (parsed.success) return parsed.data
    this.warn(`Ignoring unreadable settings for ${projectID}: ${parsed.error.message}`)
    return {}
  }

  /** A random ID for this machine's coordinator, made once and kept. */
  async instanceID(): Promise<string> {
    const stored = await this.kv.get(INSTANCE_KEY)
    if (typeof stored === "string" && stored) return stored
    const id = crypto.randomUUID()
    await this.kv.set(INSTANCE_KEY, id)
    return id
  }

  saveSettings(projectID: string, settings: Settings) {
    return this.kv.set(settingsKey(projectID), toJson(settings))
  }
}
