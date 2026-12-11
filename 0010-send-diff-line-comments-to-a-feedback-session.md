---
id: 10
created: 2026-12-11
depends-on:
  - 9
---

# Send diff line comments to a feedback session

Feedback sessions start only from GitHub: failing CI, conflicts or unresolved review threads. To ask for changes after reading the diff, the user has to comment on the PR, which other people can see, or write a prompt by hand that names files and lines.

## Description

In the Diff view (#9), let the user comment on diff lines and send the comments to the agent together.

- Click a line, or drag across a range, to add a comment. Comments are drafts until sent, and can be edited or deleted.
- A **Send to agent** button batches every draft comment into one prompt and starts a feedback session, the same way **Start feedback session** does.
  - The prompt lists each comment as `path:line` (or `path:start-end`), the quoted line or lines, and the comment text.
  - The feedback session uses the project's Feedback prompt, with the comments as `{{feedback}}`.
- Nothing is posted on the PR.
- Drafts are kept in plugin storage beside the task, so they survive closing the view and a coordinator restart. They're cleared once sent.
- Sending works before a PR exists, for example during Implementing. In that case `{{prNumber}}` and `{{prUrl}}` are empty.

Inspiration: Linear Workbench's Mobile Diffs let the user comment on lines and send a fix back to the agent.

## Acceptance criteria

- [ ] The user can add, edit and delete comments on single lines and line ranges in the Diff view.
- [ ] **Send to agent** starts a feedback session whose `{{feedback}}` lists each comment with its location and quoted lines.
- [ ] Nothing is posted to GitHub.
- [ ] Drafts survive closing the view and a coordinator restart, and are cleared after sending.
- [ ] Unit tests cover building the feedback text from comments.
