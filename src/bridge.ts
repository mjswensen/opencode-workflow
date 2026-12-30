import type { CreateTaskToolDeps } from "./tool.js"

type CreateTask = CreateTaskToolDeps["createTask"]

/**
 * Hands the coordinator's createTask to the plugin's instances at other locations.
 *
 * A plugin's `ctx.rpc` only reaches handlers registered at its own location, so an instance in a project can't call
 * the home coordinator's RPC. Every location runs in the same server process, though, so the home instance publishes
 * its createTask here. `Symbol.for` keeps the slot shared even if each location loads its own copy of this module.
 */
const SLOT = Symbol.for("opencode-workflow.coordinator.createTask")

type Slot = { [SLOT]?: CreateTask }

/** Publishes the coordinator's createTask. The returned function withdraws it, unless a newer one replaced it. */
export function publishCreateTask(createTask: CreateTask): () => void {
  const slot = globalThis as Slot
  slot[SLOT] = createTask
  return () => {
    if (slot[SLOT] === createTask) delete slot[SLOT]
  }
}

/** Creates a task through the published coordinator, or fails when no coordinator is running in this process. */
export const createTaskThroughCoordinator: CreateTask = (input) => {
  const createTask = (globalThis as Slot)[SLOT]
  if (!createTask) {
    return Promise.reject(
      new Error("The workflow coordinator isn't running. It runs at the home directory location; open the Workflow board to start it."),
    )
  }
  return createTask(input)
}
