---
id: 9
created: 2026-12-11
depends-on: []
---

# Open a task's changes from its card

To look at a task's change, the user has to open the PR on GitHub, or open a session and then the review panel by hand. Before the first push there's no PR to look at.

## Description

Add a **Changes** button to each card, next to its most recent session button. It opens that session and shows OpenCode's native review panel for it.

- The GUI SDK exposes the review panel through the `Changes` contract (`@opencode/plugin/gui/review`). Follow it with `ctx.use(Changes)`. `open(session)` opens the side region on the changes, or switches to the Changes view on narrow screens.
- The review panel works per session, so the button uses the task's most recent session (implement or feedback), the same one the card's latest session button opens.
- On click:
  1. Open and focus the session's tab with `ctx.tabs.open({ server, id }, { focus: true })`, as the session buttons already do, and close the board.
  2. Once the session shows up in `ctx.sessions.list()`, call `changes.open(session)` with that `SessionRef`. `Changes` reads only the routed session, so it has to wait until the tab is routed. Don't call it right after `tabs.open`.
- The panel shows whatever review mode the user has selected. The plugin doesn't choose the mode or the diff range.
- Hide the button when the task has no session yet (Initializing, or Failed before a session started) or has ended, and disable it while the task's server is offline (see #8).
- While `Changes` isn't `active` (for example, if the app's review plugin is off), hide the button instead of showing one that does nothing.
- Add the same action to the card's ⋯ menu and to Inbox rows (#7), as **Show changes**.

Inspiration: Linear Workbench shows the diff beside the conversation that made it.

## Acceptance criteria

- [ ] Cards with a session show a **Changes** button next to the latest session button.
- [ ] Clicking it opens the latest session and the review panel on that session's changes, including for a session whose tab wasn't open before.
- [ ] It works for tasks on another connected server.
- [ ] The button is hidden for tasks without a session, for ended tasks, and while `Changes` isn't active. It's disabled while the server is offline.
- [ ] **Show changes** is in the ⋯ menu and on Inbox rows.
