---
id: 9
created: 2026-12-11
depends-on: []
---

# Show the diff and test result on task cards

To judge a task's change, the user has to open the PR on GitHub. Before the first push there's nothing to look at at all. A Draft can't be judged from the board.

## Description

Add the size of the change and the last test result to each card that has a worktree, and a Diff view that shows the change itself.

- **Diff size:** show `+120 −30 in 6 files` on the card. Compute it with `git diff --shortstat` in the worktree, against the merge base of `HEAD` and the task's base. The base is the project's Base ref setting, or the main checkout's `HEAD` when it's empty. The diff includes uncommitted changes to tracked files, so it moves while the agent works. Refresh it on each coordinator poll and when a session goes idle.
- **Test result:** show the last test run from the task's sessions and whether it passed, for example `✓ bun test` or `✗ bun test`. Find it by reading the sessions' shell tool calls and taking the latest one whose command matches a new per-project **Test command pattern** setting (a regex). When the setting is empty, show no test result.
- **Diff view:** clicking the diff size opens a view of the full diff (the same range as the size), grouped by file, with each file collapsible. It's read-only in this issue. #10 adds line comments and #14 adds a guided review.
- Ended tasks don't show either one, because their worktree is gone.
- Each diff and test check runs on the task's own server (see #8).

Inspiration: Linear Workbench shows the diff and test results beside the conversation and updates them live as the agent edits.

## Acceptance criteria

- [ ] Cards with a worktree show the diff size against the merge base, including uncommitted changes, and it refreshes on poll and when a session goes idle.
- [ ] When a Test command pattern is set, cards show the latest matching test run and whether it passed.
- [ ] Clicking the diff size opens a Diff view of the same range, grouped by file.
- [ ] The Settings form has the Test command pattern field, and an invalid regex is rejected.
- [ ] Unit tests cover parsing `--shortstat` output (including no changes) and picking the latest matching test run.
