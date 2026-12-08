---
id: 7
created: 2026-12-08
depends-on: []
---

# Add an inbox view

The board shows where every task is, but not what to do next. To find the tasks that need the user, they have to scan every column for colored cards.

## Description

Add an **Inbox** view to the workflow window, as an alternative to the board. Put a view switcher (Board / Inbox) in the header, to the left of the project filter. The project filter applies to both views. Remember the selected view between openings.

The inbox lists only the tasks that need the user, ordered by how much they block:

1. **Asking**: a session has an open question or permission prompt.
2. **Failed**.
3. **Responding to feedback**, plus any new attention reasons (for example, the one in #5).
4. **Draft**: review the PR and mark it ready.
5. **Ready to merge**.

Within each group, show the oldest first (by the time the task entered that state).

Each row shows the project icon, the issue ID, the PR title when there is one (#6), and a one-line description of the next step (for example "Answer the question in the Feedback session" or "Review the draft PR and mark it ready"). Clicking a row opens the most relevant thing: the session that's asking, the latest feedback session, or the PR. The row also has the card's ⋯ menu.

Add a **Workflow: Next task that needs me** command (with a keybind) that opens the top inbox item's target, so the user can work through the inbox without opening the window.

When nothing needs the user, show an empty state like "Nothing needs you right now".

Relation to #4: the next-step text should come from the same source as #4's card footer, so the board and the inbox use the same wording.

Inspiration: danhub's "Needs you" list (asks first, then reviews, then replies) and its Ctrl+N to jump to the next one.

## Acceptance criteria

- [ ] A Board/Inbox switcher sits to the left of the project filter, and the selected view persists.
- [ ] The inbox lists only tasks that need attention, grouped and ordered as described above, and respects the project filter.
- [ ] Each row shows the project icon, issue ID, PR title if any, and the next-step text, and clicking it opens the relevant session or PR.
- [ ] A "Workflow: Next task that needs me" command opens the top item's target.
- [ ] The inbox updates live as tasks change, including when a session starts or stops asking.
- [ ] There's an empty state.
- [ ] Unit tests cover the ordering and next-step logic.
