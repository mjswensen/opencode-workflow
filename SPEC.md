# OpenCode workflow plugin — specification

An OpenCode V2 plugin that moves an issue through a delivery workflow. It creates a worktree and an implementation session, follows the issue's GitHub PR through draft, CI, review and merge, starts feedback sessions when needed, and cleans up when the work ends.

Source draft: Notion page "OpenCode workflow plugin". This file is the agreed design and supersedes the draft where they differ.

## Architecture

- **Package:** a single Bun/TypeScript package with three parts:
  - `.`: the server part.
  - `./gui-experimental`: the Desktop GUI part, built to `dist/gui-experimental.cjs`.
  - `./rpc`: the typed RPC contract.
- **Loading:** the plugin is loaded as a local path in the global `opencode.json`, because Desktop only loads GUI parts from the global config. Publishing to npm comes later.
- **Coordinator:** server instances load per location. One instance, pinned to the **home directory location**, owns every task across all projects.
  - It's the only writer of task state, because `ctx.storage` is last-write-wins and has no atomic lease.
  - Instances at any other location do nothing.
  - The GUI sends every RPC call to the coordinator's location. Calls without a location already go to home. The GUI calls `ensureRunning` from its `setup` to wake the coordinator.
  - Users must set `"experimental": { "location_idle_timeout": false }`. Otherwise the home location, which has no sessions, may unload.
  - On every `setup`, the coordinator picks up from storage. Reloads and restarts are expected.
- **Storage** (`ctx.storage`, global per plugin ID):
  - `task/<projectID>/<issueID>/<createdAt>`: the task record. Its task ID is the part after `task/`. The `createdAt` suffix keeps a later task for the same issue separate from an ended one.
  - `settings/<projectID>`: the project's settings.
- **Core logic:** a pure function `(task, prSnapshot, settings) → { status, subStatus, actions, hooks }`, unit-tested with `bun test`. `gh`, `git`, shell execution and `ctx` sit behind small adapters that tests replace. The GUI is tested by hand.
- **Shell execution:**
  - Scripts, `gh` and `git` run with `Bun.spawn` through the user's login shell, so they get the user's `PATH` and auth.
  - Every run has a configurable timeout, and the last N KB of output is kept.
  - User values are passed as environment variables, never interpolated into script text.

## Task record

The record holds:
- identity: `projectID`, project directory, `issueID`
- state: `status`, `subStatus`
- `worktreeDirectory` (the path OpenCode returns, which may carry a `-N` suffix)
- `branch` as last observed
- PR: number, URL, last head SHA
- sessions: IDs and kind (`implement` / `feedback`)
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
- **Loop:** one loop runs in the coordinator. It polls about every 60 seconds by default, and about every 20 seconds for tasks in Awaiting CI. Both intervals are configurable per project. Initializing tasks and terminal tasks are skipped.
- **Each poll, for each task:**
  - Read the current branch with `git branch --show-current`. If HEAD is detached, report "no branch yet".
  - Find the PR whose head is that branch with `gh pr list --head <branch>`.
  - Fetch the PR's state with `gh pr view --json` and GraphQL.
- **One GraphQL call per poll:** `gh api graphql` fetches up to 5 PRs whose head is the branch. `gh repo view` resolves the repository once per worktree, and the result is cached.
- **Choosing the PR:** an open PR wins. Otherwise the most recently updated merged or closed PR **created after the task** is used. A reused branch name therefore can't instantly complete a new task.
- **CI is settled** when no check, required or not, is queued, pending or in progress.
  - Pending and failing are decided from `checkRunCountsByState` and `statusContextCountsByState`. These totals cover every check, even beyond the first 100.
  - Check names, used only for feedback text, come from the first 100 checks.
- **A check fails** when it completes with a failure, timeout, cancelled, action-required or startup-failure result. A status context fails with a failure or error state. Skipped, neutral and stale results count as passing.
- **Changes requested** also counts as feedback, even when it comes with no unresolved threads. Without this, such a PR would sit in Awaiting review.
- **Writes:** a poll only writes the task when something changed: status, sub-status, branch, PR, feedback or a polling error.
  - If a poll fails, the error is recorded in `pollError` and the status stays the same. The next successful poll clears it.
  - If the task left a polled status (for example, it was abandoned) while GitHub was answering, the result is discarded.
- **Refresh:** `refreshTask` polls a task immediately, ignoring its interval.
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

## RPC contract (`src/rpc.ts`, id `opencode-workflow`)

**Methods**
- `ensureRunning`
- `listTasks`
- `getTask`
- `createTask`, which starts Initializing in the background
- `retryTask`
- `abandonTask`
- `startFeedbackSession`
- `rerunHook`
- `refreshTask`
- `deleteTask`, which removes only the record and leaves the worktree and sessions alone
- `getSettings`
- `saveSettings`

**Events:** `taskUpdated { task, previousStatus? }` and `taskRemoved { taskID }`.

**Errors:** expected failures are typed RPC errors: `not_found`, `invalid_issue_id`, `duplicate`, `invalid_state` and `invalid_settings`.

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

## GUI (Desktop, `@opencode/plugin/gui`)

The GUI part lives in `src/gui.tsx` and `src/gui/`. It's built with Vite to `dist/gui-experimental.cjs` (`bun run build`).

- **Entry points:**
  - A `TitlebarItem` ("Workflow", or "Workflow (N need you)") toggles the board. It sits in the upper right with horizontal tabs, or in the sidebar footer with vertical tabs.
  - Palette commands **Workflow: Open board** and **Workflow: New task**.
- **Board container:** opened with `ctx.dialogs.open`.
  - The host supplies the backdrop, Escape handling, click-outside and a full-viewport, centered layer.
  - The board renders its own container at `100vw − 32px` by `100vh − 32px`, instead of `ui.Dialog`, whose largest size is 880×680.
  - It's styled with the app's `--v2-*` theme variables.
- **Board layout:**
  - Columns: Initializing, Implementing, Draft, Refining, Ready to merge, and a collapsible **Done & failed** column for Complete, Closed, Failed and Abandoned.
  - Header: a project filter, **New task**, Reload and Close.
- **New task:**
  - A project picker (`dialogs.select`) defaults to the filtered project or the focused session's project.
  - An issue ID prompt (`dialogs.prompt`) follows.
  - Errors appear as toasts.
- **Cards** show:
  - the issue ID and a project badge
  - a sub-status chip (Refining) or an end-state chip
  - the PR link (opened externally) and the branch
  - the feedback list
  - the failure (expandable, with output)
  - any polling error and the last 3 warnings
  - session buttons, which open the session's tab and close the board
- **Cards waiting on the user** get a colored border and tint from the `--v2-state-*` variables: Draft (info), Responding to feedback (warning), Ready to merge (success) and Failed (danger). A card whose sessions have an open question or permission prompt is orange (`--v2-orange-100`/`300`, or `1200`/`900` in the dark scheme) whatever its status; the card reads these from the sidecar's synced data (`session.form` and `session.permission`), fetching each session's list once and then following events. `attentionOf` in `labels.ts` defines this set, and the notifications below use the same function, without the question case.
- **Card actions** (in a menu):
  - Check now
  - Retry (when the task has Failed)
  - Start feedback session
  - Re-run the current hook
  - Abandon… (with a destructive confirmation)
  - Remove from board (ended tasks only)
- **Window task store:** each window keeps a copy of every task.
  - It loads the full list (after `ensureRunning`) whenever the app's server connects or reconnects, then follows `taskUpdated` and `taskRemoved`.
  - It shows a toast on every status change.
  - It calls `ctx.attention.notify` on entering Draft, Responding to feedback, Ready to merge or Failed. The notification ID is unique per change, so only one window notifies.
- **Settings:** a `SettingsPage` named "Workflow".
  - It has a project picker, defaulting to the focused session's project, and a Save action.
  - Its sections are Sessions (prompts, agent, model), Worktree (branch name, base ref, issue ID pattern), Polling, and Hooks (timeout plus one script per status and sub-status).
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
