import { Command, Plugin, SettingsPage, Style, TitlebarItem } from "@opencode/plugin/gui"
import { onCleanup } from "solid-js"
import css from "./gui/board.css?inline"
import { Board, newTask } from "./gui/board.js"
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

    const attention = () => store.tasks().filter((t) => t.status === "failed" || t.subStatus === "responding_to_feedback").length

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
      run: openBoard,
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
          { id: "workflow-implementation-prompt", title: "Implementation prompt", keywords: "workflow prompt" },
          { id: "workflow-feedback-prompt", title: "Feedback prompt", keywords: "workflow prompt review" },
          { id: "workflow-branch", title: "Branch name", keywords: "workflow worktree" },
          { id: "workflow-hook-awaiting_review", title: "On Awaiting review hook", keywords: "workflow label script" },
        ]
      },
      render: () => <SettingsView ctx={ctx} store={store} />,
    })
  },
})
