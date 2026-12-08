import { homedir } from "node:os"
import { Plugin } from "@opencode/plugin"
import { Coordinator, CoordinatorError } from "./coordinator.js"
import { Engine } from "./engine.js"
import { Lifecycle } from "./lifecycle.js"
import { makeGitHub } from "./github.js"
import { Poller } from "./poller.js"
import { makePorts } from "./ports.js"
import { Workflow } from "./rpc.js"
import type { Task } from "./schema.js"
import { PROTOCOL_VERSION, Store } from "./store.js"

export const PLUGIN_ID = "opencode-workflow"

const log = (message: string) => console.log(`[${PLUGIN_ID}] ${message}`)

/**
 * Runs `work`, turning a CoordinatorError whose type the method declares into a typed RPC error.
 * Anything else propagates as an internal error.
 */
async function declared<T, E extends string>(
  work: () => Promise<T>,
  types: readonly E[],
  raise: (type: E, message: string, data: never) => unknown,
): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof CoordinatorError && (types as readonly string[]).includes(error.type)) {
      throw raise(error.type as E, error.message, error.data as never)
    }
    throw error
  }
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    // Every location loads this plugin. Only the home-directory instance coordinates;
    // the rest stay inert so there is exactly one writer of workflow state.
    if (ctx.location.directory !== homedir()) return

    const startedAt = Date.now()
    // Assigned once the RPC is registered; tasks can't change before then.
    let emitTaskUpdated: (task: Task, previous: Task | undefined) => Promise<void> = async () => {}
    let emitTaskRemoved: (taskID: string) => Promise<void> = async () => {}
    const store = new Store(ctx.storage, log)
    const instanceID = await store.instanceID()
    const coordinator = new Coordinator({
      store,
      onTaskUpdated: (task, previous) => emitTaskUpdated(task, previous),
      onTaskRemoved: (taskID) => emitTaskRemoved(taskID),
    })
    await coordinator.load()
    const ports = makePorts(ctx)
    const engine = new Engine(coordinator, ports, log)
    const lifecycle = new Lifecycle(coordinator, ports, { log, isInitializing: (id) => engine.isRunning(id) })
    const poller = new Poller(coordinator, makeGitHub(), { log })

    const registration = await ctx.rpc.register(Workflow, {
      ensureRunning: async () => ({
        directory: ctx.location.directory,
        pid: process.pid,
        startedAt,
        version: ctx.app.version,
        protocolVersion: PROTOCOL_VERSION,
        instanceID,
      }),
      listTasks: async ({ projectID }) => ({ tasks: coordinator.listTasks({ projectID }) }),
      getTask: async ({ taskID }, context) => {
        const task = coordinator.getTask(taskID)
        return task ? { task } : context.error("not_found", `Unknown task ${taskID}`, { taskID })
      },
      createTask: (input, context) =>
        declared(
          async () => {
            const task = await coordinator.createTask(input)
            void engine.start(task.id)
            return { task }
          },
          ["invalid_issue_id", "duplicate"] as const,
          context.error,
        ),
      retryTask: ({ taskID }, context) =>
        declared(async () => ({ task: await engine.retry(taskID) }), ["not_found", "invalid_state"] as const, context.error),
      abandonTask: ({ taskID }, context) =>
        declared(async () => ({ task: await lifecycle.abandon(taskID) }), ["not_found", "invalid_state"] as const, context.error),
      startFeedbackSession: ({ taskID }, context) =>
        declared(
          async () => ({ task: await lifecycle.startFeedbackSession(taskID) }),
          ["not_found", "invalid_state"] as const,
          context.error,
        ),
      rerunHook: ({ taskID, hook }, context) =>
        declared(
          async () => ({ task: await lifecycle.rerunHook(taskID, hook) }),
          ["not_found", "invalid_state"] as const,
          context.error,
        ),
      refreshTask: async ({ taskID }, context) => {
        if (!coordinator.getTask(taskID)) return context.error("not_found", `Unknown task ${taskID}`, { taskID })
        await poller.pollNow(taskID)
        return { task: coordinator.getTask(taskID)! }
      },
      deleteTask: ({ taskID }, context) =>
        declared(
          async () => {
            await coordinator.deleteTask(taskID)
            return {}
          },
          ["not_found"] as const,
          context.error,
        ),
      getSettings: async ({ projectID }) => ({ settings: await coordinator.getSettings(projectID) }),
      saveSettings: ({ projectID, settings }, context) =>
        declared(
          async () => ({ settings: await coordinator.saveSettings(projectID, settings) }),
          ["invalid_settings"] as const,
          context.error,
        ),
    })

    emitTaskUpdated = async (task, previous) => {
      lifecycle.notify(task, previous)
      await registration.events.emit("taskUpdated", { task, ...(previous ? { previousStatus: previous.status } : {}) })
    }

    emitTaskRemoved = async (taskID) => {
      await registration.events.emit("taskRemoved", { taskID })
    }

    await engine.recover()
    lifecycle.resume()
    poller.start()
    log(`coordinator ready in ${ctx.location.directory} with ${coordinator.listTasks().length} task(s)`)
    return () => {
      poller.stop()
      coordinator.dispose()
      log("coordinator stopped")
    }
  },
})
