---
id: 8
created: 2026-12-08
depends-on: []
---

# Show tasks from every connected server on one board

The board only talks to the desktop app's own server (the sidecar). On a computer that has added another machine as a server, tasks running on that machine don't appear, and session buttons would open on the wrong server.

## Description

Make the GUI server-aware. Each machine with the plugin installed keeps its own coordinator. That coordinator owns the tasks whose worktrees are on that machine, and nothing about this changes. The GUI loads tasks from every listed server that runs a compatible coordinator and shows them on one board. A task's server is always the one it was loaded from. It is not stored in the task, because the same server has a different ID on each client (`"sidecar"` locally, a URL elsewhere).

**Server part**
- `ensureRunning` also returns:
  - `protocolVersion: 1`
  - an `instanceID`: a random ID generated once and saved in `ctx.storage`.

**Task store (`src/gui/tasks.ts`)**
- Follow `ctx.servers.list()` instead of just `"sidecar"`. For each connected server, call `server.client.rpc(Workflow)`: `ensureRunning`, then `listTasks`, then subscribe to `taskUpdated` and `taskRemoved`. Resubscribe and reload whenever that server reconnects or its `client` changes. Events are live only, and `events.on` ends when the stream drops.
- Key tasks by `${serverID}\n${taskID}`, and expose each task with its server ID.
- **No plugin on a server:** when `ensureRunning` fails with an RPC error, skip the server silently and try again on its next connect.
- **Incompatible version:** when `protocolVersion` isn't supported, skip the server's tasks and show a short note on the board.
- **Duplicates:** when two servers report the same `instanceID`, keep one. Prefer the `builtin` server, then a `local` one, then the first in list order.
- **Offline:** when a server disconnects, keep its cards, dimmed, with an "Offline" label and actions and session buttons turned off, until it reconnects and reloads.
- `rpc()` becomes `rpc(serverID)`.

**Cards and board (`src/gui/board.tsx`)**
- Each card uses its task's server for:
  - menu actions
  - session tabs, opening `{ server, id }` instead of `"sidecar"`, both when clicked and when auto-opened
  - the "asking" check (`ctx.servers.get(server)?.data`)
  - project name and icon lookup
- Show a small server-name badge next to the project avatar, only when more than one server has tasks on the board.
- The project filter lists projects from every compatible server, keyed by server and project ID. It shows the server name as a secondary label only when more than one server is in use.
- The "Workflow (N need you)" title bar count includes every connected server. Offline servers are left out.
- Toasts, system notifications and auto-opened tabs fire on every client, whatever server the task is on. Include the server ID in the `attention.notify` ID.

**New task**
- Choose a server, then a project from that server's `project.list`. Default to the focused session's server if it's compatible, then the last-used server (saved in GUI `ctx.storage`), then the sidecar. Hide the server picker when only one compatible server is available.
- No duplicate-issue check across servers. The same project is not expected on more than one machine.

**Settings page**
- Add a server picker above the project picker, defaulting to the sidecar. Each coordinator stores settings for its own projects. Copying settings between machines is out of scope.

**Docs**
- README: add a "Using several machines" section. Install the plugin on every machine you want to run tasks on or view the board from. Tasks live on the machine where they were created.
- SPEC: describe the per-server store, `instanceID`, `protocolVersion`, offline state and duplicate handling.

Note for #7 (inbox): build it on top of this change, or make it server-aware. Its rows open sessions, so it needs the task's server.

## Acceptance criteria

- [ ] On a Desktop with a remote server that runs the plugin, the board shows tasks from both the sidecar and the remote server, and updates live from both.
- [ ] Session buttons, auto-opened tabs, the "asking" color and every menu action act on the task's own server.
- [ ] New task can create a task on a remote server, with the default server chosen as described. The server picker is hidden when only one server is available.
- [ ] The settings page reads and saves settings on the chosen server.
- [ ] Servers without the plugin are skipped silently. Incompatible servers show a note and contribute no tasks.
- [ ] A server listed twice (for example the sidecar and a loopback URL) shows its tasks only once.
- [ ] Disconnecting a server dims its cards and disables their actions. Reconnecting reloads them.
- [ ] Server badges and server labels in the project filter appear only when more than one server is in use.
- [ ] The title bar count covers all connected servers.
- [ ] Pure logic (choosing among duplicates, version checks, task keys, offline state, attention count) is in a GUI module with unit tests.
- [ ] Checked by hand with two machines: create, follow, open sessions and abandon a task on the remote machine from the other machine.
- [ ] README and SPEC are updated.

>>> Agent notes

- SDK facts this relies on (`node_modules/@opencode/plugin`):
  - `ServerRef.client` is an `OpenCodeClient` with `.rpc()` (`gui/host-apis.d.ts:21-22`).
  - RPC calls work only where the plugin's server part is installed.
  - Events come from each server's `/api/event` stream, are live only, and stop for good when the stream drops (`client/dist/chunks/contract-5f99ddep.js:37-47`).
  - `server.info()` has no stable ID (`types.d.ts:4-15`), which is why `instanceID` is needed.
  - The GUI bundle loads only from the local machine's global config.
- Rejected design: one coordinator per task in the worktree location. During Initializing there is no worktree yet, removing the worktree during cleanup unloads the instance doing the cleanup, the single-writer rule breaks, and GitHub polling can't be coordinated.
- Files: `src/index.ts`, `src/rpc.ts` (ensureRunning output), `src/gui/tasks.ts`, `src/gui/board.tsx`, `src/gui/settings.tsx`, `src/gui.tsx` (title bar count), a new pure helper module, tests, README.md and SPEC.md.

>>>
