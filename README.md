# OpenCode workflow plugin

An OpenCode Desktop plugin that moves an issue through a delivery workflow:

**Initializing → Implementing → Draft → Refining → Ready to merge → Complete**

You give it an issue ID. It then:
- creates a worktree, an optional branch and an implementation session;
- follows the GitHub PR through draft, CI, review and merge;
- starts a feedback session when CI fails, there are conflicts, or review threads are unresolved;
- runs your hook scripts as the task changes status;
- archives the sessions and removes the worktree when the PR is merged or closed.

![The Workflow board: one column per status. The Draft and Refining cards that need you are tinted and end with a footer naming the next step, and the Draft card has a Mark ready for review button. A Refining card lists its failing CI checks and unresolved review threads, and two Implementing cards carry a note above them.](docs/board.png)

[SPEC.md](SPEC.md) has the full design.

## Requirements

- OpenCode 2.4.4 or later, with OpenCode Desktop.
- The [GitHub CLI](https://cli.github.com), signed in (`gh auth status`). It must be on the `PATH` of your login shell.

## Install

Install the plugin from the `release` branch. This adds it to your **global** config, `~/.config/opencode/opencode.jsonc`, which is the only config OpenCode Desktop loads GUI plugins from:

```sh
opencode plugin add github:mjswensen/opencode-workflow#release
```

The `release` branch holds the built plugin, including the Desktop GUI bundle `gui/workflow.js`, which is gitignored on `main`. A GitHub Action (`.github/workflows/release.yml`) runs the checks, builds the plugin and updates `release` on every push to `main`. Because the config entry follows a branch, OpenCode checks for a newer build at startup and every 24 hours, installs it and reloads the plugin. Run `opencode plugin update` to update right away.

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

- Click **Workflow** in the window titlebar, press `mod+shift+j`, or run **Workflow: Open board** from the command palette. Settings → Workflow → **Shortcuts** lists the plugin's keybinds; change them in Settings → Shortcuts.
- Click **New task**, pick a project, and enter an issue ID. The task appears in **Initializing** and moves along by itself.
- Agents can start tasks too. Every session has a `workflow_create_task` tool that takes an issue ID and creates a task in the session's own project, the same way **New task** does. For example, an automation can run in a project's folder and say "Start a workflow task for each issue labeled agent-ready that doesn't have one yet." The tool returns once the task exists; the worktree and implementation session follow in the background. It fails, with the reason, when the ID doesn't match the Issue ID pattern or the issue already has a task in progress. Unlike auto-start, it can start an issue whose earlier task has ended.
- To have each session the plugin starts (implementation or feedback) open in a background tab, turn on **Open started sessions** in the project's settings. You can also click a card's session buttons to open its sessions. The **⋯** menu has Add Note (or Edit Note and Clear Note), Pause, Check now, Retry, Start feedback session, Ask in a new session, Re-run hook, Abandon and Remove from board. A Draft card also has a **Mark ready for review** button, which takes the PR out of draft on GitHub (`gh pr ready`) and checks it at once.
- **Pause** puts a task on hold. The plugin stops polling its PR, running hooks, starting feedback sessions and, while Initializing, moving on to the next setup step. The card keeps its column, shows a **Paused** chip, and leaves the inbox and the titlebar count, with no notifications. Sessions already running aren't stopped. While paused, the **⋯** menu offers only **Unpause** and **Abandon**. Unpausing checks the PR at once, so hooks and a feedback session run for anything that changed while the task was paused.
- **Ask in a new session** opens an empty session in the task's worktree, for example to ask about the diff. The card links to it as "Ask 1", "Ask 2" and so on, but it never changes the card's status or color; an orange dot on its button means it's waiting for your answer. It uses the project's agent and shares the worktree, so it can edit files. It's archived with the task's other sessions when the task ends.
- Toasts announce status changes. Cards that need you are colored, and a system notification fires when a task enters one of these statuses: Draft (blue, review the PR and mark it ready), Responding to feedback (amber), Ready to merge (green) or Failed (red). A card turns orange, whatever its status, while one of its implementation or feedback sessions is waiting for you to answer a question or a permission prompt; that one has no notification of its own.
- Switch to **Inbox** in the header to see only the tasks that need you, grouped by how much they block (Asking, Failed, Feedback, Draft, Ready to merge), oldest first. Click a row to open the session that's asking, the latest feedback session or the PR. A PR opens in OpenCode's built-in browser, beside the task's latest session, or in your system browser where the built-in one isn't available. **Workflow: Next task that needs me** in the command palette opens the top item from anywhere. It has no keybind by default; you can set one in Settings → Shortcuts.

  ![The Inbox view: tasks that need you, grouped under Feedback, Draft and Ready to merge, each row showing the issue, PR title and next step.](docs/inbox.png)

## Using several machines

Desktop can list more than one server: its own (the sidecar) and other machines you've added. The board shows tasks from every listed server that runs the plugin.

- **Install the plugin on every machine** you want to run tasks on or view the board from, with the same version and the same `location_idle_timeout` setting. A server without the plugin is skipped. A server with a version the board can't read shows a short note instead of its tasks.
- **Tasks live on the machine where they were created.** That machine's coordinator creates the worktree, runs the sessions and hooks, and polls GitHub. Other machines only show the task and send your actions to it.
- **New task** asks which server to use when more than one is available. It defaults to the focused session's server, then the last one you used, then the app's own server.
- **Settings are per machine.** Settings → Workflow has a server picker when more than one server is available. Settings aren't copied between machines.
- When cards from more than one server are on the board, each card shows its server's name, and the project filter shows the server next to each project.
- If a server disconnects, its cards stay on the board, dimmed and marked **Offline**, with their actions turned off. They reload when it reconnects. The titlebar count leaves offline servers out.
- A machine listed twice (for example the app's own server and a `http://127.0.0.1:…` entry for it) shows its tasks once.

## Configure (per project)

Open **Settings → Workflow** and pick a project (and the server, if you have more than one). **Every field is optional. Empty means "skip that step" or "use OpenCode's default".**

| Setting | What it does |
| --- | --- |
| Implementation prompt | Sent to the new implementation session. `{{issueId}}`, `{{branch}}`. |
| Feedback prompt | Sent to each feedback session. `{{issueId}}`, `{{prNumber}}`, `{{prUrl}}`, `{{branch}}`, `{{feedback}}` (a bulleted list of reasons). |
| Agent / Model | For new sessions. Pick the model from the ones the server offers for the project. "OpenCode's default" uses your default. |
| Open started sessions | Opens each implementation or feedback session the plugin starts as a background tab. Off by default. |
| Branch name | `git switch -c` right after the worktree is created, for example `ms/{{issueId}}`. Empty leaves HEAD detached. |
| Base ref | Where the worktree starts, for example `origin/main`. Nothing is fetched. Empty means the main checkout's `HEAD`. |
| Issue ID pattern | A regex the issue ID must match. Default `^[A-Za-z0-9._-]+$`. |
| Poll interval / CI poll interval | Seconds between GitHub checks. Defaults are 60 and 20 (the second applies while CI runs). |
| Auto-start command | A shell script that prints issue IDs, one per line. Each one starts a task. Empty turns auto-start off. See below. |
| Hooks | One shell script per status and Refining sub-status, run when the task enters it. |

**Worktree setup.** The worktree is created by OpenCode itself. Its location comes from the `worktree.directory` config, and it runs the project's **setup script** (the project's `commands.start`). Put dependency installation and similar work there.

**Auto-start**
- **What it does:** starts tasks without you at the board. For example, this command starts a task for each GitHub issue labeled `agent-ready`:

  ```sh
  gh issue list --label agent-ready --json number --jq '.[].number'
  ```

- **When it runs:** every poll interval, through your login shell, in the project folder, with the script timeout. It gets `PROJECT_DIR`.
- **Output:** blank lines and surrounding whitespace are ignored. Each ID that matches the Issue ID pattern starts a task, like **New task**, and the card is marked "auto-started".
- **Each issue starts once:** an issue that has ever had a task in the project is skipped. That includes ended tasks (Complete, Closed or Abandoned) and auto-started tasks you removed from the board. You can still start a task for it with **New task**. There's no cap and no dry run: you choose how many tasks start by how many issues you label.
- **Failures:** a failing command, and IDs that don't match the pattern, are shown under **Auto-start** in Settings → Workflow. Polling continues.
- **Project folder:** the plugin records the project's folder when you save its settings. Settings saved before auto-start existed need one more save.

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
bun run build      # bundles the Desktop GUI to gui/workflow.js
```

```jsonc
{
  "plugins": [{ "package": "/absolute/path/to/opencode-workflow", "options": {} }],
}
```

```sh
bun test           # unit tests: status rules, poller, engine, lifecycle, auto-start, agent tool, storage, settings form, server choice
bun run typecheck
```

Editing `src/*.ts` hot-reloads the server part. The coordinator resumes from storage: Initializing steps, cleanups and feedback sessions all pick up where they stopped. After editing `src/desktop/`, run `bun run build` again and use **Reload** on the plugin in Settings › Extensions › Plugins. Desktop asks you to enable the GUI again whenever its files change.

**Layout**

| Path | What it is |
| --- | --- |
| `src/index.ts` | Server entry. The coordinator runs only in the home-directory location. |
| `src/coordinator.ts`, `src/store.ts` | The single writer of task state, backed by `ctx.storage`. |
| `src/engine.ts` | Initializing → Implementing: worktree, branch, session, retry and recovery. |
| `src/poller.ts`, `src/github.ts`, `src/evaluate.ts` | PR polling and the status rules. |
| `src/lifecycle.ts` | Hooks, feedback and ad-hoc sessions, cleanup and abandon. |
| `src/autostart.ts` | Runs each project's auto-start command and creates its tasks. |
| `src/rpc.ts` | The RPC contract shared by the server and the GUI. |
| `src/tool.ts`, `src/bridge.ts` | The `workflow_create_task` agent tool, offered in every location, and how it reaches the home coordinator in-process. |
| `gui/` | The Desktop GUI's plugin folder: `plugin.toml`, the `init.js` entry, icons, and the `workflow.js` bundle `bun run build` writes. |
| `src/desktop/` | The Desktop GUI's source: task store, board, inbox, card actions and settings page. It runs in OpenCode's plugin runtime (`@opencode/plugin`, `@opencode/ui`) and has its own `tsconfig.json`. |
| `src/gui/` | Plain rules the GUI shares with the tests: labels and attention, the inbox, the settings form, and showing several servers (`servers.ts`). |
