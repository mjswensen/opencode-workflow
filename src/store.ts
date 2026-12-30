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
const AUTO_STARTED_PREFIX = "autostarted/"
const INSTANCE_KEY = "instance"

/** The coordinator protocol this server speaks, reported by `ensureRunning`. */
export const PROTOCOL_VERSION = 1

export const taskKey = (taskID: string) => `${TASK_PREFIX}${taskID}`
export const settingsKey = (projectID: string) => `${SETTINGS_PREFIX}${projectID}`
export const autoStartedKey = (projectID: string) => `${AUTO_STARTED_PREFIX}${projectID}`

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

  /** Every project with stored settings. */
  async listSettings(): Promise<{ projectID: string; settings: Settings }[]> {
    const result: { projectID: string; settings: Settings }[] = []
    let after: string | undefined
    do {
      const page = await this.kv.scan({ prefix: SETTINGS_PREFIX, after, limit: 100 })
      for (const entry of page.entries) {
        const parsed = Settings.safeParse(entry.value)
        if (parsed.success) result.push({ projectID: entry.key.slice(SETTINGS_PREFIX.length), settings: parsed.data })
      }
      after = page.next
    } while (after)
    return result
  }

  /**
   * Issue IDs auto-start has ever started a task for in the project. Kept apart from the tasks, so removing an ended
   * task from the board doesn't start its issue again while the issue is still listed.
   */
  async autoStarted(projectID: string): Promise<string[]> {
    const stored = await this.kv.get(autoStartedKey(projectID))
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : []
  }

  async addAutoStarted(projectID: string, issueID: string) {
    const ids = await this.autoStarted(projectID)
    if (!ids.includes(issueID)) await this.kv.set(autoStartedKey(projectID), [...ids, issueID])
  }

  /** The project's settings as stored, or undefined when it has none (unlike `getSettings`, which defaults to `{}`). */
  async storedSettings(projectID: string): Promise<Settings | undefined> {
    const raw = await this.kv.get(settingsKey(projectID))
    if (raw === undefined || raw === null) return undefined
    const parsed = Settings.safeParse(raw)
    return parsed.success ? parsed.data : undefined
  }

  removeSettings(projectID: string) {
    return this.kv.remove(settingsKey(projectID))
  }

  async setAutoStarted(projectID: string, issueIDs: readonly string[]) {
    if (issueIDs.length) await this.kv.set(autoStartedKey(projectID), [...issueIDs])
    else await this.kv.remove(autoStartedKey(projectID))
  }
}
