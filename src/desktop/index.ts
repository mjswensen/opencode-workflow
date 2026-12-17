/**
 * The Desktop GUI's window half. OpenCode runs it once per window from `gui/workflow.js`, which `bun run build` bundles
 * from here; `@opencode/plugin` and `@opencode/ui` are the host's modules.
 */
import { createBusy, newTask, openTarget, services } from "./actions.js"
import { createBoard } from "./board.js"
import { addSettingsPage } from "./settings.js"
import { createTaskStore } from "./store.js"

const plugin = require("@opencode/plugin")

export default plugin.defineWindow((ctx) => {
  const host = services(ctx)
  const store = createTaskStore(ctx)
  const busy = createBusy(store.changed)
  const board = createBoard(ctx, host, store, busy)

  // Counts tasks on every connected server; offline servers are left out.
  ctx.AddTitlebarItem({
    id: "board",
    show: () => {
      const count = store.attention()
      return {
        label: count ? `Workflow (${count})` : "Workflow",
        title: count ? `Workflow: ${count} ${count === 1 ? "task needs" : "tasks need"} you` : "Workflow board",
        icon: "workflow",
        pressed: host.Dialog.IsOpen("board"),
      }
    },
    run: board.toggle,
  })

  ctx.AddCommand({
    id: "board",
    title: "Workflow: Open board",
    keywords: "kanban tasks issues pr",
    bind: "mod+shift+j",
    run: board.open,
  })

  ctx.AddCommand({
    id: "next-task",
    title: "Workflow: Next task that needs me",
    description: "Opens the top inbox item: the session that's asking, the feedback session, or the PR",
    keywords: "inbox attention next jump",
    run: () => {
      // Across every project: the board's project filter only applies on the board.
      const top = store.inbox()[0]
      if (!top) {
        host.Toast.Show({ title: "Nothing needs you right now" })
        return
      }
      if (openTarget(host, store, top.entry.server, top.target, board.open)) board.close()
    },
  })

  ctx.AddCommand({
    id: "new-task",
    title: "Workflow: New task",
    keywords: "issue worktree",
    run: () => void newTask(host, store),
  })

  addSettingsPage(ctx, host, store)
})
