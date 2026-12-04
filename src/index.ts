import { homedir } from "node:os"
import { Plugin } from "@opencode/plugin"
import { Coordinator, CoordinatorError } from "./coordinator.js"
import { Workflow } from "./rpc.js"
import type { Status, Task } from "./schema.js"
import { Store } from "./store.js"

export const PLUGIN_ID = "opencode-workflow"

const log = (message: string) => console.log(`[${PLUGIN_ID}] ${message}`)

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    // Every location loads this plugin. Only the home-directory instance coordinates;
    // the rest stay inert so there is exactly one writer of workflow state.
    if (ctx.location.directory !== homedir()) return

    const startedAt = Date.now()
    const store = new Store(ctx.storage, log)
    // Assigned once the RPC is registered; tasks can't change before then.
    let emitTaskUpdated: (task: Task, previousStatus: Status | undefined) => Promise<void> = async () => {}
    const coordinator = new Coordinator({
      store,
      onTaskUpdated: (task, previousStatus) => emitTaskUpdated(task, previousStatus),
    })
    await coordinator.load()

    const registration = await ctx.rpc.register(Workflow, {
      ensureRunning: async () => ({
        directory: ctx.location.directory,
        pid: process.pid,
        startedAt,
        version: ctx.app.version,
      }),
      listTasks: async ({ projectID }) => ({ tasks: coordinator.listTasks({ projectID }) }),
      getTask: async ({ taskID }, context) => {
        const task = coordinator.getTask(taskID)
        return task ? { task } : context.error("not_found", `Unknown task ${taskID}`, { taskID })
      },
      createTask: async (input, context) => {
        try {
          return { task: await coordinator.createTask(input) }
        } catch (error) {
          if (error instanceof CoordinatorError && error.type === "invalid_issue_id") {
            return context.error("invalid_issue_id", error.message, error.data)
          }
          if (error instanceof CoordinatorError && error.type === "duplicate") {
            return context.error("duplicate", error.message, error.data)
          }
          throw error
        }
      },
      getSettings: async ({ projectID }) => ({ settings: await coordinator.getSettings(projectID) }),
      saveSettings: async ({ projectID, settings }, context) => {
        try {
          return { settings: await coordinator.saveSettings(projectID, settings) }
        } catch (error) {
          if (error instanceof CoordinatorError && error.type === "invalid_settings") {
            return context.error("invalid_settings", error.message, error.data)
          }
          throw error
        }
      },
    })

    emitTaskUpdated = async (task, previousStatus) => {
      await registration.events.emit("taskUpdated", { task, ...(previousStatus ? { previousStatus } : {}) })
    }

    log(`coordinator ready in ${ctx.location.directory} with ${coordinator.listTasks().length} task(s)`)
    return () => log("coordinator stopped")
  },
})
