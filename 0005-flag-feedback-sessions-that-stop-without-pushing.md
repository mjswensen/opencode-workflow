---
id: 5
created: 2026-12-08
depends-on: []
---

# Flag feedback sessions that stop without pushing

A feedback session can finish its turn without pushing a new commit. For example, it might ask a question in chat, decide the feedback doesn't apply, or give up. The task stays in **Refining › Responding to feedback** with an amber card. The card looks like work is still in progress, but it's actually waiting on the user.

## Description

Detect when the task's latest feedback session goes idle while the PR's head SHA is still the one it was started for (`TaskSession.headSha`). When that happens, mark the task as needing attention with a reason like "Feedback session finished without pushing a new commit".

- Treat this as its own attention reason in `attentionOf` (`src/gui/labels.ts`), separate from `feedback`, with its own color and a system notification.
- If an open question or permission prompt is also present, `asking` still wins.
- Clear the state when a new commit is pushed (the head SHA changes), when the user sends the session another prompt and it becomes busy again, or when the user starts a new feedback session.
- Only the latest feedback session for the current head SHA counts. Older feedback sessions are ignored.
- The detection must survive a coordinator restart. An idle session found on resume should be flagged.

Inspiration: danhub separates "the turn changed the repo" from "it only replied", because they are different kinds of done.

## Acceptance criteria

- [ ] When the latest feedback session goes idle and the PR head SHA hasn't changed, the card shows a distinct attention state and a system notification fires once.
- [ ] Pushing a new commit, or the session becoming busy again, clears the state.
- [ ] `asking` still takes precedence over this state.
- [ ] The state is recalculated correctly after a coordinator restart.
- [ ] Unit tests cover idle-without-push, idle-after-push, busy again and restart.
