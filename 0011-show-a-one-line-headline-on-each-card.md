---
id: 11
created: 2026-12-11
depends-on: []
---

# Show a one-line headline on each card

The card footer says what the user should do next, but not why. To find out what the agent did, or what it's asking, the user has to open the session.

## Description

Show a one-line headline under each card's title that summarizes the latest session's last assistant message. For example, "Fixed the failing lint check and pushed" or "Asks whether to keep the old endpoint".

- A new per-project **Headline model** setting (`provider/model`, as listed by `opencode models`) sets which model writes headlines. Leaving it empty turns headlines off for that project. A small, cheap model is the intended choice.
- Generate a headline when one of the task's sessions goes idle or starts asking a question. Use the most recent such session.
- Cache the headline by session and last message ID, so a reload, poll or restart doesn't regenerate it. Keep it in the task record.
- Keep each headline under about 80 characters. Truncate with an ellipsis if the model returns more.
- If generation fails, keep the previous headline and don't add a warning to the card.
- The Inbox rows (#7) show the same headline.

Inspiration: Linear Workbench shows a summary as a display property on each chat.

## Acceptance criteria

- [ ] The Settings form has the Headline model field, and the value is validated like the existing Model field.
- [ ] With a headline model set, cards and Inbox rows show a headline after a session goes idle or starts asking.
- [ ] Headlines aren't regenerated for the same session message, including after a restart.
- [ ] With no headline model set, no headlines are generated or shown.
- [ ] Unit tests cover when a headline is regenerated and truncation.
