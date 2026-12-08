# OpenCode workflow plugin

An OpenCode Desktop plugin that moves an issue through a delivery workflow:

**Initializing → Implementing → Draft → Refining → Ready to merge → Complete**

You give it an issue ID. It then:
- creates a worktree, an optional branch and an implementation session;
- follows the GitHub PR through draft, CI, review and merge;
- starts a feedback session when CI fails, there are conflicts, or review threads are unresolved;
- runs your hook scripts as the task changes status;
- archives the sessions and removes the worktree when the PR is merged or closed.

[SPEC.md](SPEC.md) has the full design.

## Requirements

- OpenCode 2.4.4 or later, with OpenCode Desktop.
- The [GitHub CLI](https://cli.github.com), signed in (`gh auth status`). It must be on the `PATH` of your login shell.

## Install

Install the plugin from the `release` branch. This adds it to your **global** config, `~/.config/opencode/opencode.jsonc`, which is the only config OpenCode Desktop loads GUI plugins from:

```sh
opencode plugin add github:mjswensen/opencode-workflow#release
```

The `release` branch holds the built plugin, including the Desktop GUI in `dist/`, which is gitignored on `main`. A GitHub Action (`.github/workflows/release.yml`) runs the checks, builds the plugin and updates `release` on every push to `main`. Because the config entry follows a branch, OpenCode checks for a newer build at startup and every 24 hours, installs it and reloads the plugin. Run `opencode plugin update` to update right away.

Then turn off idle unloading in the same file:

```jsonc
{
  "plugins": ["github:mjswensen/opencode-workflow#release"], // added by `opencode plugin add`
  "experimental": {
    // Required. The coordinator lives in the home-directory location, which has no sessions of its own
    // and would otherwise be unloaded after 60 idle minutes, stopping the PR polling.
    "location_idle_timeout": false,
  },
}
```

If the plugin's server part was already loaded before you added the GUI part, restart the service (`opencode service restart`) or quit and reopen Desktop so it sees the GUI.

## Use

- Click **Workflow** in the window titlebar, or run **Workflow: Open board** from the command palette.
- Click **New task**, pick a project, and enter an issue ID. The task appears in **Initializing** and moves along by itself.
- When the plugin starts a session (implementation or feedback), the session opens in a background tab so you can watch it. You can also click a card's session buttons to open its sessions. The **⋯** menu has Check now, Retry, Start feedback session, Re-run hook, Abandon and Remove from board.
- Toasts announce status changes. Cards that need you are colored, and a system notification fires when a task enters one of these statuses: Draft (blue, review the PR and mark it ready), Responding to feedback (amber), Ready to merge (green) or Failed (red). A card turns orange, whatever its status, while one of its sessions is waiting for you to answer a question or a permission prompt; that one has no notification of its own.

## Configure (per project)

Open **Settings → Workflow** and pick a project. **Every field is optional. Empty means "skip that step" or "use OpenCode's default".**

| Setting | What it does |
| --- | --- |
| Implementation prompt | Sent to the new implementation session. `{{issueId}}`, `{{branch}}`. |
| Feedback prompt | Sent to each feedback session. `{{issueId}}`, `{{prNumber}}`, `{{prUrl}}`, `{{branch}}`, `{{feedback}}` (a bulleted list of reasons). |
| Agent / Model | For new sessions. The model is written as `provider/model`, as listed by `opencode models`. Empty uses your default. |
| Branch name | `git switch -c` right after the worktree is created, for example `ms/{{issueId}}`. Empty leaves HEAD detached. |
| Base ref | Where the worktree starts, for example `origin/main`. Nothing is fetched. Empty means the main checkout's `HEAD`. |
| Issue ID pattern | A regex the issue ID must match. Default `^[A-Za-z0-9._-]+$`. |
| Poll interval / CI poll interval | Seconds between GitHub checks. Defaults are 60 and 20 (the second applies while CI runs). |
| Hooks | One shell script per status and Refining sub-status, run when the task enters it. |

**Worktree setup.** The worktree is created by OpenCode itself. Its location comes from the `worktree.directory` config, and it runs the project's **setup script** (the project's `commands.start`). Put dependency installation and similar work there.

**Hooks**
- **When they run:** through your login shell, in the worktree, on entering the status or sub-status. Once a PR exists, each hook runs **at most once per PR head commit**.
- **Environment:** `ISSUE_ID`, `PR_NUMBER`, `PR_URL`, `BRANCH`, `TASK_STATUS`, `TASK_HOOK`, `WORKTREE_DIR` and `PROJECT_DIR`.
- **Failures:** a failing hook adds a warning to the card. It never blocks the task.
- **Example:** an **On Awaiting review** hook that labels the PR, and runs again after each new push:

  ```sh
  gh pr edit "$PR_NUMBER" --add-label "ready for review"
  ```

- **Teardown:** the **On Complete / Closed / Abandoned** hooks run after the sessions are archived and before the worktree is removed, so they work as teardown scripts.

## How status is decided

The status is recalculated from the PR's live state on every poll, so it can move backwards, for example back to Draft. Rules are checked in this order:

1. No PR yet: **Implementing**.
2. Merged: **Complete**. Closed: **Closed**.
3. Draft: **Draft**.
4. Any check still running: **Refining › Awaiting CI**.
5. Failing checks, merge conflicts, unresolved review threads, or changes requested: **Refining › Responding to feedback**. This also creates one feedback session per head commit.
6. Approved: **Ready to merge**. Approval follows `reviewDecision`. Without review requirements, it means one approval and no change requests.
7. Otherwise: **Refining › Awaiting review**.

## Cleanup

On **Complete**, **Closed** or **Abandon**:
1. Every session in the worktree is archived, including ones you started by hand.
2. The status hook runs.
3. The worktree is removed without force. A worktree with uncommitted or untracked files is **kept**, and the card shows a warning.

## Development

You need [Bun](https://bun.sh). `mise install` installs the pinned version.

To run a local checkout instead of the `release` build, build the GUI and point your global config at the checkout. Remove the `release` entry first so only one copy loads.

```sh
bun install
bun run build      # builds the Desktop GUI to dist/gui-experimental.cjs
```

```jsonc
{
  "plugins": [{ "package": "/absolute/path/to/opencode-workflow", "options": {} }],
}
```

```sh
bun test           # unit tests: status rules, poller, engine, lifecycle, storage, settings form
bun run typecheck
bun run dev        # rebuild the GUI on change; Desktop reloads it
```

Editing `src/*.ts` hot-reloads the server part. The coordinator resumes from storage: Initializing steps, cleanups and feedback sessions all pick up where they stopped.

**Layout**

| Path | What it is |
| --- | --- |
| `src/index.ts` | Server entry. The coordinator runs only in the home-directory location. |
| `src/coordinator.ts`, `src/store.ts` | The single writer of task state, backed by `ctx.storage`. |
| `src/engine.ts` | Initializing → Implementing: worktree, branch, session, retry and recovery. |
| `src/poller.ts`, `src/github.ts`, `src/evaluate.ts` | PR polling and the status rules. |
| `src/lifecycle.ts` | Hooks, feedback sessions, cleanup and abandon. |
| `src/rpc.ts` | The RPC contract shared by the server and the GUI. |
| `src/gui.tsx`, `src/gui/` | The Desktop GUI: board, settings and notifications. |
