---
id: 9
created: 2026-12-11
depends-on: []
---

# Show the diff on task cards

To judge a task's change, the user has to open the PR on GitHub. Before the first push there's nothing to look at at all. A Draft can't be judged from the board.

## Description

Add the size of the change to each card that has a worktree, and a Diff view that shows the change itself.

- **Diff size:** show `+120 −30 in 6 files` on the card. Compute it with `git diff --shortstat` in the worktree, against the merge base of `HEAD` and the task's base. The base is the project's Base ref setting, or the main checkout's `HEAD` when it's empty. The diff includes uncommitted changes to tracked files, so it moves while the agent works. Refresh it on each coordinator poll and when a session goes idle.
- **Diff view:** clicking the diff size opens a view of the full diff (the same range as the size), grouped by file, with each file collapsible. It's read-only in this issue. #10 adds line comments and #14 adds a guided review.
- Ended tasks don't show a diff, because their worktree is gone.
- The diff is computed on the task's own server (see #8).

Inspiration: Linear Workbench shows the diff beside the conversation and updates it live as the agent edits.

## Acceptance criteria

- [ ] Cards with a worktree show the diff size against the merge base, including uncommitted changes, and it refreshes on poll and when a session goes idle.
- [ ] Clicking the diff size opens a Diff view of the same range, grouped by file.
- [ ] Unit tests cover parsing `--shortstat` output, including when there are no changes.
