---
id: 12
created: 2026-12-11
depends-on: []
---

# Preview a task from its dev server

To try a change before merging, the user has to open a terminal in the worktree, start the dev server on a free port, and find the URL. The board doesn't help.

## Description

Add a per-project **Preview command** setting, for example `bun run dev --port $PORT`, and a **Preview** button on cards whose task has a worktree.

- The coordinator picks a free port for each task and keeps it in the task record, so the URL stays the same across restarts where possible.
- Clicking **Preview** starts the command in the worktree, if it isn't already running, through the login shell. It gets the hook environment plus `PORT`. When `http://localhost:$PORT` responds, the button opens it in OpenCode's browser.
- Add **Stop preview** and **Restart preview** to the card's ⋯ menu. The button shows whether the preview is starting, running or has failed. When it has failed, the last output tail is available.
- Stop the preview during cleanup, before the worktree is removed, and when a task is abandoned.
- Restarting the coordinator stops its previews. The user starts them again with **Preview**.
- The preview runs on the task's own server (see #8). From another machine, the button stays and shows the server-local URL.
- When the Preview command is empty, no Preview button is shown.

Inspiration: Linear Workbench has a dev server you configure once and a Preview button in the chat header.

## Acceptance criteria

- [ ] The Settings form has the Preview command field.
- [ ] **Preview** starts the command with a per-task `PORT` and opens the URL once it responds.
- [ ] **Stop preview** and **Restart preview** work, and the card shows starting, running and failed states.
- [ ] Cleanup and Abandon stop the preview before the worktree is removed.
- [ ] Unit tests cover port assignment and stopping on cleanup.
