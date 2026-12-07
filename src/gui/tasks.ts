import type { Plugin } from "@opencode/plugin/gui"
import { createKeyed } from "@opencode/plugin/gui"
import { createSignal, onCleanup } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { Workflow } from "../rpc.js"
import type { Task } from "../schema.js"
import { STATUS_LABELS, attentionOf, errorMessage, statusLabel } from "./labels.js"

type Ctx = Parameters<Plugin.Setup>[0]

/**
 * The window's copy of every task. Loads the full list whenever the server (re)connects, then follows
 * the coordinator's events, which are delivered live only. Raises toasts and notifications on changes.
 */
export function createTaskStore(ctx: Ctx) {
  const [tasks, setTasks] = createStore<Record<string, Task>>({})
  const [ready, setReady] = createSignal(false)
  const [loadError, setLoadError] = createSignal<string>()

  const rpc = () => ctx.client.rpc(Workflow)

  const apply = (task: Task) => {
    const previous = tasks[task.id]
    const known = new Set(previous?.sessions.map((s) => s.id))
    const started = task.sessions.filter((s) => !known.has(s.id))
    setTasks(task.id, reconcile(task))
    // Sessions the coordinator just started open as background tabs, so they can be followed without the board.
    // Only live events get here (load() doesn't), so reconnecting doesn't reopen tabs that were closed on purpose.
    for (const session of started) ctx.tabs.open({ server: "sidecar", id: session.id })
    if (!previous) return
    const statusChanged = previous.status !== task.status
    const subStatusChanged = previous.subStatus !== task.subStatus
    if (statusChanged) {
      ctx.toast.show({
        variant: task.status === "failed" ? "error" : task.status === "complete" ? "success" : "default",
        title: `${task.issueID}: ${STATUS_LABELS[task.status]}`,
        description: task.status === "failed" ? task.error?.message : undefined,
      })
    }
    if ((statusChanged || subStatusChanged) && attentionOf(task)) {
      void ctx.attention.notify({
        title: `${task.issueID}: ${statusLabel(task)}`,
        message: task.feedback?.join("; ") ?? task.error?.message,
        variant: task.status === "failed" ? "error" : "default",
        // One notification across all windows for this change.
        id: `${task.id}:${task.status}:${task.subStatus ?? ""}:${task.updatedAt}`,
      })
    }
  }

  const load = async () => {
    try {
      await rpc().ensureRunning({})
      const { tasks: list } = await rpc().listTasks({})
      setTasks(reconcile(Object.fromEntries(list.map((t) => [t.id, t]))))
      setLoadError(undefined)
      setReady(true)
    } catch (error) {
      setLoadError(errorMessage(error))
    }
  }

  // Each time the app's server is connected (again), reload and resubscribe: events missed while
  // disconnected are gone, so the list is the source of truth.
  createKeyed(
    () => {
      const server = ctx.servers.get("sidecar")
      return server?.connected ? server.client : undefined
    },
    () => {
      const client = rpc()
      onCleanup(client.events.on("taskUpdated", (event) => apply(event.data.task as Task)))
      onCleanup(
        client.events.on("taskRemoved", (event) =>
          setTasks(
            produce((all) => {
              delete all[event.data.taskID]
            }),
          ),
        ),
      )
      void load()
    },
  )

  return {
    tasks: () => Object.values(tasks).sort((a, b) => a.createdAt - b.createdAt),
    ready,
    loadError,
    reload: load,
    rpc,
  }
}

export type TaskStore = ReturnType<typeof createTaskStore>
