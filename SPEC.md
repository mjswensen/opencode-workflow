# OpenCode workflow plugin — specification

An OpenCode V2 plugin that moves an issue through a delivery workflow. It creates a worktree and an implementation session, follows the issue's GitHub PR through draft, CI, review and merge, starts feedback sessions when needed, and cleans up when the work ends.

Source draft: Notion page "OpenCode workflow plugin". This file is the agreed design and supersedes the draft where they differ.

## Architecture

- **Package:** a single Bun/TypeScript package with three parts:
  - `.`: the server part.
  - `./gui-experimental`: the Desktop GUI part, the plugin folder `gui/` (its `plugin.toml`).
  - `./rpc`: the typed RPC contract.
- **Loading:** the plugin is loaded as a local path in the global `opencode.json`, because Desktop only loads GUI parts from the global config. Publishing to npm comes later.
- **Coordinator:** server instances load per location. One instance, pinned to the **home directory location**, owns every task across all projects.
  - It's the only writer of task state, because `ctx.storage` is last-write-wins and has no atomic lease.
  - Instances at any other location do nothing.
  - The GUI sends every RPC call to the coordinator's location. Calls without a location already go to home. The GUI calls `ensureRunning` from its `setup` to wake the coordinator.
  - Users must set `"experimental": { "location_idle_timeout": false }`. Otherwise the home location, which has no sessions, may unload.
  - On every `setup`, the coordinator picks up from storage. Reloads and restarts are expected.
  - **One coordinator per machine.** Each machine with the plugin installed runs its own coordinator, which owns the tasks whose worktrees are on that machine. The GUI shows the tasks of every server it lists (see *Several servers* under GUI).
- **Storage** (`ctx.storage`, global per plugin ID):
  - `task/<projectID>/<issueID>/<createdAt>`: the task record. Its task ID is the part after `task/`. The `createdAt` suffix keeps a later task for the same issue separate from an ended one.
  - `settings/<projectID>`: the project's settings.
  - `autostarted/<projectID>`: the issue IDs auto-start has started a task for, so a removed task doesn't start again.
  - `instance`: the coordinator's `instanceID`, a random ID made on first start and kept.
  - **Replaced projects:** when a folder starts resolving to a new project ID, OpenCode copies its own project data to the new project and archives the old one, but it doesn't touch plugin storage. `adoptProject` moves the workflow's data across: tasks keep their task IDs and only change `projectID`, settings move unless both projects have their own (then neither is changed), and the auto-start lists are merged. Server plugins can't list projects, so the board starts the move (see *Project filter* under GUI).
- **Core logic:** a pure function `(task, prSnapshot, settings) → { status, subStatus, actions, hooks }`, unit-tested with `bun test`. `gh`, `git`, shell execution and `ctx` sit behind small adapters that tests replace. The GUI's pure rules (`labels.ts`, `settings-form.ts`, `servers.ts`) are unit-tested; the rest of the GUI is tested by hand.
- **Shell execution:**
  - Scripts, `gh` and `git` run with `Bun.spawn` through the user's login shell, so they get the user's `PATH` and auth.
  - Every run has a configurable timeout, and the last N KB of output is kept.
  - User values are passed as environment variables, never interpolated into script text.

## Task record

The record holds:
- identity: `projectID`, project directory, `issueID`
- `autoStarted`, when the auto-start command created the task
- state: `status`, `subStatus`
- `paused`, with when, while the user has paused the task (see *Pause*)
- `worktreeDirectory` (the path OpenCode returns, which may carry a `-N` suffix)
- `branch` as last observed
- PR: number, URL, last head SHA
- sessions: IDs and kind (`implement` / `feedback`)
- `adhocSessions`: IDs of sessions the user started from the card
- `lastFeedbackSha`, and for each hook the last SHA it ran on
- warnings, the last error and its output tail
- timestamps

## Statuses

| Status | Meaning |
| --- | --- |
| Initializing | The worktree is being created and OpenCode's setup script is running |
| Implementing | The implementation session exists and no PR has been found yet |
| Draft | The PR is a draft |
| Refining › Awaiting CI | A PR check is queued, pending or in progress |
| Refining › Responding to feedback | Failing checks, merge conflicts or unresolved review threads |
| Refining › Awaiting review | CI is green, there's no feedback, and the PR isn't approved yet |
| Ready to merge | CI is green and the PR is approved |
| Complete | The PR was merged |
| Closed | The PR was closed without merging |
| Failed | Worktree creation or branch setup failed. Retry is available |
| Abandoned | The user abandoned the task |

Initializing → Implementing is one-way. From Implementing on, once a PR exists, every poll **recalculates status from the PR's live state**. For example, a PR moved back to draft returns the task to Draft, and a dismissed approval returns it to Refining. Complete, Closed, Failed and Abandoned are terminal, except that Failed can be retried.

## Workflow

### 1. New task
- The user enters an issue ID and picks a project. The picker uses `ctx.client.project.list` and defaults to the project of the focused session tab.
- The issue ID is an opaque string. It must match the project's ID pattern, default `^[A-Za-z0-9._-]+$`.
- A new task is refused if that project already has a task for the same issue ID that isn't Complete, Closed or Abandoned.

### 1a. Auto-start
- **Setting:** the project's **Auto-start command**, a shell script that prints issue IDs, one per line. Empty turns auto-start off.
- **When:** an `AutoStarter` loop in the coordinator runs each project's command once per poll interval (`pollIntervalSeconds`, default 60). It uses the login shell, the project directory as the working directory, `PROJECT_DIR` in the environment and the script timeout.
- **Project directory:** the server part can't list projects, so the GUI sends `projectDirectory` with every `saveSettings`. A save without it keeps the stored one. With none stored, the directory of one of the project's tasks is used; with neither, the run reports an error.
- **Parsing** (`parseIssueIDs`): lines are trimmed, blank ones are dropped, and each ID is kept once. IDs that don't match the project's issue ID pattern are skipped.
- **Creating:** each valid ID creates a task the same way New task does, through `createTask` with `autoStarted`. In that mode the coordinator also refuses an issue that has **any** task in the project, ended ones included, or is listed in `autostarted/<projectID>`, and records the ID there in the same write. Each ID therefore starts one task, across restarts and after the task is removed from the board. New task still works for such an issue.
- **Failures:** a non-zero exit, a timeout or a spawn failure is recorded with the tail of stderr and stdout; that run's output isn't used. Neither failures nor invalid IDs stop the loop.
- **Status:** the latest run per project, in memory: when it ran, the error, and the invalid IDs of the latest successful run (each once). `getAutoStartStatus` returns it, and Settings shows it.

### 1b. Agent tool
- **Tool:** `workflow_create_task { issueID }`, so an agent (for example in a session an automation started) can start a task without the GUI. It creates the task the same way New task does: same validation and duplicate check, no `autoStarted`, and Initializing starts in the background. It returns the task ID once the task is stored.
- **Project:** the calling session's location: `projectID` is `location.project.id` and `projectDirectory` is `location.project.canonical`, as the GUI sends. A session in a task's worktree therefore creates tasks in the worktree's project. A session at the home directory is refused, since it has no project.
- **Every location offers it:** a session sees the tools of its own location, so each instance registers the tool, not just the coordinator.
- **Reaching the coordinator:** `ctx.rpc` only reaches handlers registered at the caller's own location (`rpc.unavailable` otherwise; checked on OpenCode 2.5.1), so the tool can't call `createTask` over RPC. All locations run in one server process, so the coordinator publishes its create function on `globalThis` under `Symbol.for("opencode-workflow.coordinator.createTask")` once it's ready and withdraws it on cleanup (`src/bridge.ts`). With nothing published, the tool fails with "The workflow coordinator isn't running".
- **Errors:** validation and duplicate failures come back as tool errors with the coordinator's message; a duplicate names the active task.

### 2. Initializing
1. Call `ctx.worktree.create({ projectID, name: issueID, branch: baseRef || undefined })`.
   - The worktree's location comes from OpenCode's `worktree.directory` config.
   - It's always detached, starting from `baseRef` if one is set, or the canonical checkout's `HEAD` otherwise. The plugin doesn't run `git fetch`.
   - `create` resolves after OpenCode's project setup script (`commands.start`) finishes. A setup failure removes the worktree and throws.
   - Store the directory that `create` returns.
2. If the project's branch template is set, run `git switch -c <interpolated template>` in the worktree.
3. **Failure:** any failure sets the status to **Failed**. The task's `error` records:
   - the step that failed: `worktree`, `branch` or `session`
   - the message
   - the setup script's stderr, when there is one
   - any `leftoverWorktree`
4. **Retry** resumes from the failed step:
   - **`worktree`:** removes the leftover worktree, if one was recorded, and creates a new worktree.
   - **`branch`:** keeps the worktree and runs the branch step again.
   - **`session`:** only creates the session again.
5. **Leftover worktrees:** a failed setup script leaves its worktree behind, but OpenCode's error doesn't say where. The engine compares `git worktree list --porcelain` before and after `create` to find it. A leftover found this way is `confirmed`, and Retry force-removes it.
6. **Recovery:** if the plugin reloads or OpenCode restarts while a task is Initializing:
   - If the task's worktree directory is recorded and exists, the task continues from where it stopped.
   - Otherwise the task is marked Failed ("interrupted"). If exactly one unclaimed worktree is named for the issue (`<issueID>` or `<issueID>-N`), it's recorded as an *unconfirmed* leftover. Retry removes an unconfirmed leftover **without force**, so it never discards uncommitted work.
   - The unloaded coordinator refuses further writes, so work still in flight from the old instance can't overwrite the new instance's state.

### 3. Implementing
- Create a session with `ctx.session.create`:
  - `location.directory` = the worktree
  - title `<issueID> · Implement`
  - metadata `{ workflowTask, kind: "implement" }`
  - the project's agent and model, if set
- Send the interpolated implementation prompt immediately with `ctx.session.prompt`. If the prompt is empty, the session is still created and nothing is sent.

### 4. Polling
- **Loop:** one loop runs in the coordinator. It polls about every 60 seconds by default, and about every 20 seconds for tasks in Awaiting CI. Both intervals are configurable per project. Initializing tasks, terminal tasks and paused tasks are skipped.
- **Each poll, for each task:**
  - Read the current branch with `git branch --show-current`. If HEAD is detached, report "no branch yet".
  - Find the PR whose head is that branch with `gh pr list --head <branch>`.
  - Fetch the PR's state with `gh pr view --json` and GraphQL.
- **One GraphQL call per poll**, plus one per extra page of checks (see below): `gh api graphql` fetches up to 5 PRs whose head is the branch. `gh repo view` resolves the repository once per worktree, and the result is cached.
- **Choosing the PR:** an open PR wins. Otherwise the most recently updated merged or closed PR **created after the task** is used. A reused branch name therefore can't instantly complete a new task.
- **CI is settled** when no check, required or not, is queued, pending or in progress. While any check runs, the task waits in Awaiting CI, even if another check has already failed.
  - **The plugin doesn't use GitHub's summary fields.** For the same commit and the same runs, `statusCheckRollup.state` was seen to flip between `SUCCESS` and `FAILURE` from one request to the next. `mergeStateStatus` only reflects the checks that branch protection requires. The per-state totals (`checkRunCountsByState`) count runs that a newer run replaced, so they can show a failure that no longer applies.
  - **Only the latest run of each check counts**, as in GitHub's checks list. A commit can carry several runs of one check, for example when a workflow's concurrency setting cancels a run in favor of a newer one, or when a job is re-run. Check runs are grouped by app, workflow name and check name, and the one with the highest `databaseId` wins. Status contexts already hold only their latest state.
  - **Every check is read.** For an open PR with more than 100 checks, the plugin pages through the rest of the head commit's checks with `CONTEXTS_QUERY`, up to 2,100 in all. Past that, the poll fails with an error rather than guessing.
- **A check fails** when it completes with a failure, timeout, cancelled, action-required or startup-failure result. A status context fails with a failure or error state. Skipped, neutral and stale results count as passing.
- **Changes requested** also counts as feedback, even when it comes with no unresolved threads. Without this, such a PR would sit in Awaiting review.
- **Writes:** a poll only writes the task when something changed: status, sub-status, branch, PR, feedback or a polling error.
  - If a poll fails, the error is recorded in `pollError` and the status stays the same. The next successful poll clears it.
  - If the task left a polled status (for example, it was abandoned) while GitHub was answering, the result is discarded.
- **Refresh:** `refreshTask` polls a task immediately, ignoring its interval.
- **Mark ready:** `markPrReady` runs `gh pr ready <number>` in a Draft task's worktree, then polls the task at once so it moves on without waiting for its interval. It's refused with `invalid_state` unless the task is Draft, unpaused, and has a PR and a worktree. A gh failure is a `github_failed` error with gh's message, and the task is left as it was.
- **Known limit:** only the first 100 review threads are counted.
- **Approval:**
  - If `reviewDecision` is set, use it. It follows branch protection.
  - If it's empty, the PR counts as approved when it has at least one approval and no outstanding change requests.
- **Unresolved threads** are taken from GraphQL `reviewThreads.isResolved`.
- **Mergeability:** if `mergeable` is `UNKNOWN`, the plugin checks again on the next poll and doesn't count it as a conflict.

### 5. Feedback sessions
- **When:** whenever a task is in Responding to feedback and its PR head SHA differs from `lastFeedbackSha`. This creates **at most one feedback session per PR head SHA**.
  - Title: `<issueID> · Feedback`
  - Metadata: `kind: "feedback"`
  - Prompt: the interpolated feedback prompt, sent immediately. `{{feedback}}` is a bulleted list of the reasons. An empty prompt means the session is created and nothing is sent.
- **Failures:** if the session can't be created, the card gets a warning. The SHA is still recorded, so a broken setup doesn't retry on every poll.
- **Manual start:** the card's **Start feedback session** action (`startFeedbackSession`) creates one regardless of the SHA, for review comments that arrive with no new push. It needs a PR and a task that hasn't ended.
- **Stopped without pushing:** a feedback session can finish its turn without pushing, for example to ask a question, because the feedback doesn't apply, or because the fix needed no commit (replying to and resolving a thread, re-running a CI job). The flag only changes the card's color and footer. It never holds back the status: if the PR is clean on the next poll, the task moves on and the flag is cleared. The `FeedbackWatcher` sets `stalledFeedback` (session ID and head SHA) when the task is in Responding to feedback, and its latest feedback session was started for the PR's current head SHA and is idle after finishing a turn. Older feedback sessions are ignored, and so is a session that has never run a turn.
  - It clears the flag when the session is busy again, the head SHA changes, or a newer feedback session starts. `isFeedbackStalled` in `feedback.ts` ignores a stale flag at once, before the watcher clears it.
  - It follows `session.status` and `session.idle` events. A sweep every 15 seconds, also run at startup, reads each session's activity from `session.get` (`time.busy` newer than `time.idle` means busy). The sweep catches missed events and recalculates the flag after a restart.

#### Ad-hoc sessions
- **What:** the card's **Ask in a new session** action (`startAdhocSession`) starts an empty session in the task's worktree, for example to ask about the diff. It needs a worktree and a task that hasn't ended.
  - Title: `<issueID> · Ask`
  - Metadata: `kind: "adhoc"`
  - The project's agent and model, if set. No prompt is sent.
- **No bearing on state:** they never affect the status, card color, next step, inbox or notifications. They're stored in `adhocSessions`, apart from `sessions`, so none of those rules see them, and a version without the field still reads the record.
- **Queued:** creation runs in the `Lifecycle` queue, so it waits for a running hook and is refused if the task has ended by its turn.
- **Failures:** returned to the caller and shown as a toast. The task isn't changed.
- The session shares the worktree with the other agents, so edits or pushes it makes have their usual effect on the PR and on cleanup.

### 6. Hooks
- **Keys:** every status and every Refining sub-status (`awaiting_ci`, `responding_to_feedback`, `awaiting_review`) can have an optional **on-enter script** per project. Empty means skip.
- **When:** a hook runs when the task enters its key. Entering a Refining sub-status from another status runs both the `refining` hook and the sub-status hook.
- **Once per SHA:** once a PR exists, each hook runs **at most once per head SHA**, recorded in `hookShas`. For example, the Awaiting review hook (such as adding a "ready for review" label) runs again only after a new push goes through CI and comes back. Hooks for statuses before a PR exists run on every entry.
- **Environment:** every script gets `ISSUE_ID`, `PR_NUMBER`, `PR_URL`, `BRANCH`, `TASK_STATUS`, `TASK_HOOK`, `WORKTREE_DIR` and `PROJECT_DIR`.
  - It runs in the worktree, or in the project directory when there's no worktree.
  - It uses the login shell, with the project's script timeout (default 600 s).
- **Failures:** a failing hook adds a warning to the card and doesn't change the status. The warning includes the exit code and the last lines of stderr. **Re-run hook** (`rerunHook`) runs a hook again regardless of the SHA. By default it runs the hook for the task's current sub-status or status.
- **Reactions:** hooks, feedback sessions and cleanup run in a `Lifecycle` component.
  - It reacts to each saved task change, outside the coordinator's write queue, one reaction at a time per task.
  - A change persisted just before a restart can lose its hook; cleanup and feedback sessions are resumed, because they're derived from the task's state.

### 7. Cleanup (Complete, Closed, Abandon)
1. **Archive** the task's sessions, plus every unarchived session in the worktree directory, with `ctx.session.update({ sessionID, archived: true })`. This includes sessions the user started there by hand.
2. **Run** the status's on-enter hook (`complete`, `closed` or `abandoned`). This also serves as the teardown script, and the worktree still exists while it runs.
3. **Remove** the worktree, and any recorded leftover worktree, without force. If it's dirty, it's kept and the card shows a warning.

Each step's progress is recorded in `task.cleanup`, so a restart resumes from the next step.

**Abandon** (`abandonTask`) works from any status that hasn't ended. It's refused while Initializing is still running.

Abandon asks for confirmation.

### 8. Pause
- **What:** the card's **Pause** action (`pauseTask`) puts a task on hold until **Unpause** (`unpauseTask`). It sets `paused { at }` and leaves the status, sub-status and `statusSince` alone, so the card stays in its column.
- **Pausable statuses:** Initializing, Implementing, Draft, Refining and Ready to merge. Failed isn't pausable, because it already waits for Retry, and ended tasks have nothing left to run. Pausing a paused task, or unpausing a task that isn't paused, changes nothing.
- **What stops:**
  - Polling. The poller skips paused tasks, and drops the result of a poll that was under way when the task was paused. The status therefore freezes until Unpause.
  - On-enter hooks and automatic feedback sessions. `Lifecycle` checks before each hook and before a feedback session, so a hook already running finishes, but the ones after it are skipped, not deferred.
  - Initializing. The engine stops at the next step boundary (before the branch or the implement session). A step already under way, such as `worktree.create` with the setup script, finishes and records its result.
- **What keeps going:** agent sessions already running aren't interrupted, and the `FeedbackWatcher` keeps the stalled-feedback flag current.
- **Manual actions:** only Unpause and Abandon, besides editing the card's note. `retryTask`, `startFeedbackSession`, `startAdhocSession`, `rerunHook`, `refreshTask` and `markPrReady` refuse a paused task with `invalid_state`.
- **Unpause:** clears the flag, then continues Initializing with `engine.start`, or polls the task at once with `poller.pollNow`. A status change from that poll runs the usual hooks and feedback session. Clearing the flag is itself a task change, so a feedback session still owed for the current head SHA starts then, too.
- **Abandon** clears the flag in the same write, so cleanup runs. A failure while Initializing clears it too, since Failed can't be paused.
- **Restart:** the flag is stored, so a paused task stays paused. `Engine.recover` doesn't resume a paused Initializing task. One interrupted before its worktree was recorded is still marked Failed, and unpaused.

## RPC contract (`src/rpc.ts`, id `opencode-workflow`)

**Methods**
- `ensureRunning`, which wakes the coordinator and reports `directory`, `pid`, `startedAt`, `version`, `protocolVersion` (currently `1`) and `instanceID`. A GUI only talks to coordinators whose `protocolVersion` it supports; bump it on breaking contract changes.
- `listTasks`
- `getTask`
- `createTask`, which starts Initializing in the background
- `retryTask`
- `abandonTask`
- `pauseTask` and `unpauseTask`
- `startFeedbackSession`
- `startAdhocSession`, which also returns the new `sessionID` so the GUI can open it
- `rerunHook`
- `refreshTask`
- `markPrReady`
- `setNote`, which sets the card's note (one line, up to 256 characters) or clears it when empty. It works in any status, paused or not, and never changes the task's state
- `deleteTask`, which removes only the record and leaves the worktree and sessions alone
- `getSettings`
- `saveSettings`
- `getAutoStartStatus`, the project's latest auto-start run; missing while auto-start is off or hasn't run
- `adoptProject { from, to }`, which moves the workflow's data from a replaced project to its replacement and reports what moved; it does nothing when nothing is left to move

**Events:** `taskUpdated { task, previousStatus? }` and `taskRemoved { taskID }`.

**Errors:** expected failures are typed RPC errors: `not_found`, `invalid_issue_id`, `duplicate`, `invalid_state`, `invalid_settings`, `github_failed` and `invalid_move`.

## Prompt interpolation

Prompts support `{{issueId}}`, `{{prNumber}}`, `{{prUrl}}`, `{{branch}}` and `{{feedback}}`.

`{{feedback}}` is a short summary the plugin generates: the names of failing checks, any merge conflict, and the number of unresolved threads. The agent fetches the details itself with `gh`.

## Project settings

Settings are per project, with no global defaults. Any value left empty or unset means its step is skipped.

- Implementation prompt
- Feedback prompt
- Branch name template (for example `ms/{{issueId}}`)
- Base ref (for example `origin/main`)
- On-enter script for each status
- Agent and model for sessions
- Polling interval and Awaiting CI polling interval
- Issue ID pattern
- Script timeout
- Auto-start command

## GUI (Desktop plugin runtime, `plugin.toml`)

The GUI part is the plugin folder `gui/`: `plugin.toml` (id `opencode-workflow`, capabilities `server-write` for RPC calls and `embeds` for the browser pane), the `init.js` window half, and icons. Its source is TypeScript in `src/desktop/`, bundled by `bun run build` (Bun, CommonJS, with `@opencode/plugin` and `@opencode/ui` left to the host) to `gui/workflow.js`, which `init.js` loads. The plain rules in `src/gui/` (labels, inbox, settings form, servers) are bundled in and unit-tested. Views are `ui.*` node trees; state is plain data, and each change fires a signal whose version the views' memos read.

- **Entry points:**
  - A titlebar item ("Workflow", or "Workflow (N)" with the count in its title) toggles the board.
  - Palette commands **Workflow: Open board** (default keybind `mod+shift+j`) and **Workflow: New task**.
  - **Workflow: Next task that needs me** (palette only, no default keybind) opens the top inbox item's target across every project, or shows a "Nothing needs you right now" toast. If the target is the board, it opens the window on the Board view.
- **Board container:** an `x-large` plugin dialog (`ctx.AddDialog`, opened with `Dialog.Open`). The host supplies the backdrop, Escape handling and click-outside. Colors are the host's semantic tokens, so they follow the theme.
- **Board layout:**
  - Columns: Initializing, Implementing, Draft, Refining, Ready to merge, and a collapsible **Done & failed** column for Complete, Closed, Failed and Abandoned.
  - Header: a Board / Inbox view switcher, a project filter, **New task**, Reload and Close. The view is kept between openings (a `Store.Value`). The project filter applies to both views.
- **Inbox view** (`src/gui/inbox.ts`, unit-tested): lists only the tasks that need the user, on connected servers. It groups them by how much they block: Asking, Failed, Feedback (Responding to feedback and stopped feedback sessions), Draft, Ready to merge. Within a group the oldest comes first, by when the task entered that state:
  - Asking: when this window first saw the question or permission prompt. Forms and permission requests carry no timestamp.
  - Stopped feedback: `stalledFeedback.at`.
  - Everything else: `statusSince`, which the coordinator stamps whenever status or sub-status changes. Tasks stored before it existed fall back to `updatedAt`.
  - Each row shows the project avatar, the server's name (when there are several), the issue ID, the PR title, and the next step (`nextStep`). It also has the card's ⋯ menu.
  - Clicking a row opens its target: the session that's asking; the latest feedback session (preferring the current head's) for feedback; the PR for drafts and ready to merge; for Failed, the latest session, else the PR. With nothing to open, it switches to the Board view. Opening a session closes the window.
  - A PR opens in OpenCode's built-in browser. The browser pane belongs to a session, so the row first focuses the task's latest session as a tab (closing the window), then opens the PR in that session's pane once it can. The system browser opens it instead when the task has no session, the browser plugin isn't running (as on the web), or the pane can't open it within 5 seconds.
  - With nothing to show: "Nothing needs you right now".
- **New task:**
  - A server picker (`Dialog.SelectAsync`), shown only when more than one server can take tasks. It defaults to the focused session's server if it can, then the last server used (a `Store.Value`), then the app's own server (`local`). A filtered project fixes the server and skips the picker.
  - A project picker (`Dialog.SelectAsync`) lists that server's `GET /api/project` and defaults to the filtered project or the focused session's project.
  - An issue ID prompt (`Dialog.PromptAsync`) follows.
  - There's no duplicate-issue check across servers; the same project isn't expected on two machines.
  - Errors appear as toasts.
- **Cards** show:
  - the user's note, when set: a band across the top of the card, styled like the next-step footer and in the same color (the card's border color when it isn't waiting on the user), cut to one line with the full text in its tooltip
  - the project avatar, then the server's name when cards from more than one server are on the board, then the issue ID, then an "auto-started" marker for tasks the auto-start command created
  - a sub-status chip (Refining) or an end-state chip
  - the PR link and the branch. The link opens the PR as an inbox row does: in the built-in browser beside the task's latest session, closing the window, with the same fallbacks to the system browser. An ended task or an offline server always uses the system browser, since its sessions can't open.
  - the feedback list
  - the failure (expandable, with output)
  - any polling error and the last 3 warnings
  - session buttons, which open the session's tab and close the board. Ad-hoc sessions come last, as "Ask N"; one with an open question or permission prompt gets an orange border and a speech-bubble icon on its button, and the card's color doesn't change
  - on an unpaused Draft card with a PR, a **Mark ready for review** button (`markPrReady`). Errors appear as toasts
- **Cards waiting on the user** get a colored border and tint from the `status-*` tokens: Draft (info), Responding to feedback (warning), Ready to merge (success) and Failed (danger). A Responding to feedback card whose feedback session stopped without pushing has a purple border instead (`feedback_stalled`). A card whose workflow sessions (not ad-hoc ones) have an open question or permission prompt has an orange border whatever its status. The window task store reads this from the `Sessions` service's `status` (`waiting-question`, `waiting-permission`, `busy`) for every open task's sessions, whether or not the board is open. For a session the app doesn't hold, it fetches the session's forms and permission requests once per connection, again on `form.*` and `permission.*` events, and follows `session.execution.*` and `session.idle` for whether it's working. `attentionOf` in `labels.ts` defines this set, and the notifications below use the same function, without the question case.
- **Next step footer:** each card waiting on the user ends with a footer naming what to do next. The text comes from `nextStep` in `labels.ts`, which the inbox shares: answer the question, or approve or deny the permission request, in the named session (for example "Feedback 1"); fix the problem, then retry (Failed); review the draft PR and mark it ready (Draft); check that the feedback session fixes what the PR needs (Responding to feedback); check the reply of a feedback session that finished without pushing; merge the PR (Ready to merge). Offline cards show no footer, matching their color.
- **Paused cards** show a **Paused** chip and are slightly faded. `attentionOf` returns nothing for them, even while a session asks a question, so they get no attention color or footer, and drop out of the inbox, Next task and notifications. The titlebar count (`attentionCount`) leaves them out too. A session button still shows its waiting mark. Unpausing doesn't notify, since nothing new happened; a later status change does.
- **Card actions** (in a menu). Every card first offers **Add Note**, or **Edit Note** and **Clear Note** when it has one. The note is a single-line prompt; one over 256 characters is refused with a toast and asked for again. Besides those, a paused card offers only Unpause and Abandon:
  - Pause (Initializing through Ready to merge)
  - Check now
  - Retry (when the task has Failed)
  - Start feedback session
  - Ask in a new session, which opens and focuses the session and closes the board
  - Re-run the current hook
  - Abandon… (with a destructive confirmation)
  - Remove from board (ended tasks only)
- **Window task store** (`src/desktop/store.ts`): each window keeps a copy of every task on every server it lists.
  - It follows `Servers.List()`. For each server in the `ready` state it calls the coordinator (`POST /api/rpc/opencode-workflow/<method>` with `{ input }`, through `Server.RequestAsync` with the server's key): `ensureRunning`, then `listTasks`. It follows `taskUpdated` and `taskRemoved` from every connected server with one `Server.OnEvent("rpc.opencode-workflow.", { server: "*" })`. Events are live only, so it reloads a server whenever it becomes `ready` again.
  - Tasks are keyed `${serverID}\n${taskID}` and carry the ID of the server they were loaded from. That server is the task's server for every action. It isn't stored in the task, because each client names the same server differently (`"local"` for the app's own server, a URL or a source's key elsewhere).
  - It shows a toast on every status change, and opens each implementation or feedback session the coordinator starts as a background tab on the task's server when the project's `openStartedSessions` setting is on. It reads the setting with `getSettings` each time a session starts; when that fails, no tab opens.
  - It calls `Notifications.Notify` on entering Draft, Responding to feedback, Ready to merge or Failed, and once each time a feedback session stops without pushing. The notification ID includes the server ID and is unique per change, so only one window notifies.
- **Several servers:** the rules live in `src/gui/servers.ts`, which is unit-tested.
  - **No plugin:** when `ensureRunning` fails with an RPC error, the server is skipped silently and tried again on its next connect. Other failures show a banner naming the server.
  - **Incompatible:** when `protocolVersion` isn't one the GUI supports, the server contributes no tasks and the board shows a short note.
  - **Duplicates:** servers that report the same `instanceID` are one machine; only one of them shows tasks and raises toasts, tabs and notifications. A connected server wins, then the `builtin` one, then a `local` one, then the first in list order.
  - **Offline:** when a server disconnects, its cards stay, dimmed and labelled "Offline", with the action menu and session buttons turned off, until it reconnects and reloads. A failed reload keeps the last cards too.
  - **Title bar:** "Workflow (N)" counts Failed and Responding to feedback tasks on every connected server; offline servers are left out.
  - **Project filter:** lists the projects of every shown server, keyed by server and project ID, with the server's name after the project when more than one server is in use. Projects with tasks on the board come first, then the rest, each group by name (`projectFilterOptions` in `labels.ts`). A project with tasks shows their count after its name, as in "web (3)". Every column counts, whatever the filter. The count is plain text because `ui.select` options are strings. Projects of servers hidden in Settings › Servers are still listed, because plugins can't see that flag.
  - **Archived projects:** the board lists projects with `archived=true`, because a task keeps the project it was created in after that project is archived. The filter offers an archived project only while it has tasks. A task whose project is gone shows under the active project for its directory on the same server (`resolveProject`). An archived project whose directory has exactly one active project on the same server was replaced by it (`replacedProjects`), and the board calls `adoptProject` for that pair once per window. A toast says what moved; an older coordinator without the method is skipped silently.
- **Settings:** a settings page (`ctx.AddSettingsPage`) named "Workflow". Its text fields are host editors (`ctx.CreateEditor`), made once at setup.
  - It has a server picker (shown when more than one server is available, defaulting to the app's own server), a project picker for that server, defaulting to the focused session's project, and a Save action. Each coordinator stores the settings of its own projects; nothing is copied between machines.
  - Its sections are Sessions (prompts, agent, model, and an **Open started sessions** switch), Worktree (branch name, base ref, issue ID pattern), Polling, Auto-start (the command, plus the latest run's error and output tail and any invalid IDs, refreshed every 10 seconds), and Hooks (timeout plus one script per status and sub-status). A last Shortcuts section lists each command with its effective keybind from `Commands.Keybind` as `ui.keybind` chips ("Not set" when unbound); it isn't per project and has nothing to save. Rebinding happens in the host's Settings > Shortcuts.
  - Empty fields are saved as unset.

## Build order

1. **Coordinator test:** check that the home directory loads as a location, the polling timer survives there with idle unload turned off, and `worktree.create` and `session.create` work across projects.
2. Server part: task storage, the RPC contract, and `ensureRunning`.
3. Initializing, then Implementing.
4. The PR poller, with unit tests for the status logic.
5. Hooks, feedback sessions and cleanup.
6. GUI: the titlebar button, the board, card actions, notifications and the settings page.
7. README covering setup, the required config and the settings.

## Coordinator test results (OpenCode 2.4.4, 2026-12-04)

A throwaway test plugin, not kept in the repo, was loaded from the global config with `location_idle_timeout: false`.

**Plugin loading**
- At service start the plugin loads in **every** known location, all in one server process (one PID). That includes the home directory, every project, and every existing worktree. The home directory is a project of its own (`canonical: ~`).
- An RPC call without `location` goes to the home instance.

**RPC over HTTP**
- Calls are `POST /api/rpc/<id>/<method>` with body `{ "input": … }`, and the response is `{ "output": … }`.
- To pick a location, add `?location[directory]=…`.

**Worktrees** (the home instance can create them for any project)
- `ctx.worktree.create({ projectID, name, branch })` took about 50 ms with no setup script. The result was **detached** at `branch`.
- A name collision returns `<name>-2`.
- A bad ref fails fast with `Git.WorktreeError` and git's message.
- When the setup script fails, the error is `AppProcessError { command, exitCode, stderr }`. Only stderr is included, not stdout.
- **A failed setup leaves the worktree in place**, both on disk and in `git worktree list`. Retry must therefore remove it first with `ctx.worktree.remove({ force: true })`, or a retry gets `<name>-2`.
- `ctx.worktree.remove({ force: false })`:
  - On a dirty worktree it fails with `Git.WorktreeError { forceRequired: true }`.
  - On a clean worktree it succeeds.

**Sessions** (the home instance can create them in another project's worktree)
- `ctx.session.create({ location: { directory: worktree } })` works.
- `ctx.session.prompt` ran the agent there.
- `ctx.session.update({ archived: true })` sets `time.archived`.

**Reloads and the timer**
- Editing the plugin source hot-reloads it: cleanup runs and then `setup` runs again in every location. Storage values survive. Recovering from storage is required.
- **The timer survived 75 minutes in the home location**, which had no sessions of its own. It ran from the 21:27:40Z reload to 22:43Z.
  - The tick count reached 150, exactly one tick every 30 s, with no gaps.
  - There was no further cleanup or `setup` and no tick errors.
  - The PID didn't change.
- This was tested only with `location_idle_timeout: false`. The default 60-minute timeout wasn't tested, so the setting stays a documented requirement.

## Known risks and open facts

- The full-window overlay isn't a supported dialog size.
- A setup-script failure reports only stderr, not stdout.
- Plugin storage has no atomic operations. The single-writer coordinator is what keeps task state consistent.
