import { Command, Plugin, SettingsPage, Style, TitlebarItem } from "@opencode/plugin/gui"
import { onCleanup } from "solid-js"
import css from "./gui/board.css?inline"
import { Board, newTask, openTarget } from "./gui/board.js"
import { SettingsView } from "./gui/settings.js"
import { createTaskStore } from "./gui/tasks.js"

export default Plugin.define({
  setup(ctx) {
    ctx.add(Style, css)
    const store = createTaskStore(ctx)

    let board: { close(): void } | undefined
    const openBoard = () => {
      if (board) return
      const handle = ctx.dialogs.open((dialog) => {
        // The host also closes it on Escape or a click outside; forget the handle however it closes.
        onCleanup(() => (board = undefined))
        return <Board ctx={ctx} store={store} close={dialog.close} />
      })
      board = handle
    }
    const toggleBoard = () => (board ? board.close() : openBoard())

    // Counts tasks on every connected server; offline servers are left out.
    const attention = store.attention

    ctx.add(TitlebarItem, (): TitlebarItem => ({
      id: "board",
      label: attention() ? `Workflow (${attention()} need you)` : "Workflow",
      icon: "task",
      run: toggleBoard,
    }))

    ctx.add(Command, () => ({
      id: "board",
      title: "Workflow: Open board",
      keywords: "kanban tasks issues pr",
      bind: "mod+shift+j",
      run: openBoard,
    }))

    ctx.add(Command, () => ({
      id: "next-task",
      title: "Workflow: Next task that needs me",
      description: "Opens the top inbox item: the session that's asking, the feedback session, or the PR",
      keywords: "inbox attention next jump",
      run: () => {
        // Across every project: the window's project filter only lives while the window is open.
        const top = store.inbox()[0]
        if (!top) {
          ctx.toast.show({ title: "Nothing needs you right now" })
          return
        }
        if (openTarget(ctx, store, top.entry.server, top.target, openBoard)) board?.close()
      },
    }))

    ctx.add(Command, () => ({
      id: "new-task",
      title: "Workflow: New task",
      keywords: "issue worktree",
      run: () => void newTask(ctx, store),
    }))

    ctx.add(SettingsPage, {
      id: "workflow",
      icon: "task",
      get title() {
        return "Workflow"
      },
      get entries() {
        return [
          { id: "workflow-server", title: "Server", keywords: "workflow machine remote" },
          { id: "workflow-implementation-prompt", title: "Implementation prompt", keywords: "workflow prompt" },
          { id: "workflow-feedback-prompt", title: "Feedback prompt", keywords: "workflow prompt review" },
          { id: "workflow-branch", title: "Branch name", keywords: "workflow worktree" },
          { id: "workflow-hook-awaiting_review", title: "On Awaiting review hook", keywords: "workflow label script" },
          { id: "workflow-shortcuts", title: "Shortcuts", keywords: "workflow keyboard keybind hotkey" },
        ]
      },
      render: () => <SettingsView ctx={ctx} store={store} />,
    })
  },
})
