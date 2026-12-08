---
id: 6
created: 2026-12-08
depends-on: []
---

# Show the PR title on task cards

Cards identify tasks only by issue ID (for example `FIT-341`). With several tasks in flight, it's hard to remember what each one is about without opening it.

## Description

Once a task has a PR, show the PR's title on the card, under the issue ID. The poller already fetches the PR over GraphQL (`src/github.ts`), so add `title` to the query and to `PrSnapshot`, and store it on the task's `pr` (`src/schema.ts`). Keep it current on every poll, since titles get edited.

- Clamp the title to two lines and show the full title in a tooltip.
- Before a PR exists, the card looks the same as it does today.
- Stored tasks without a title still load (the field is optional).

Inspiration: danhub's "What I asked" recap answers "what was this for?" when the user lands on an agent. The PR title is the cheapest version of that here. A later step could summarize the implementation prompt for tasks that don't have a PR yet.

## Acceptance criteria

- [ ] Cards for tasks with a PR show the PR title, clamped to two lines, with the full title in a tooltip.
- [ ] Editing the PR title on GitHub updates the card on the next poll.
- [ ] Tasks without a PR, and tasks stored before this change, render as they do today.
- [ ] `parsePullRequests` tests cover the title.
