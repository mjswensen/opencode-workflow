---
id: 11
created: 2026-12-11
depends-on: []
---

# Start tasks automatically from labeled issues

Every task starts from **New task**, so the user has to be at the board to start work. A task only needs a project and an issue ID, so the plugin could start tasks itself.

## Description

Add a per-project **Auto-start command** setting. It's a shell script that prints the IDs of issues that should be worked on, one per line. For example, it could list the issues with an `agent-ready` label:

```sh
gh issue list --label agent-ready --json number --jq '.[].number'
```

- The coordinator runs the script on each poll, the same way it runs hooks: through the login shell, with the project directory as the working directory and the hook timeout.
- For each printed ID that matches the project's Issue ID pattern and has no task in this project yet, the coordinator creates a task, the same way **New task** does. "No task yet" includes ended tasks (Complete, Closed, Abandoned), so a task that ended doesn't start again while its issue still has the label.
- Blank lines and surrounding whitespace are ignored. Invalid IDs are skipped, with a warning shown once per ID in Settings.
- A failing script shows its error and output tail in Settings → Workflow and doesn't stop polling.
- There's no cap on how many tasks run and no dry run. The user controls how many tasks start by how many issues they label.
- Auto-started tasks look like any other task, and show a small "auto-started" marker on the card.

Inspiration: Linear Workbench's Loops start agent work from events and labels.

## Acceptance criteria

- [ ] The Settings form has the Auto-start command field. Leaving it empty turns auto-start off.
- [ ] On each poll, each new valid ID creates exactly one task, including after a coordinator restart.
- [ ] IDs that already have a task, including an ended one, are skipped.
- [ ] Script failures and invalid IDs are shown in Settings and don't stop polling.
- [ ] Auto-started cards are marked.
- [ ] Unit tests cover output parsing, skipping existing tasks and invalid IDs.
