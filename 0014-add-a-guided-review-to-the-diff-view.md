---
id: 14
created: 2026-12-11
depends-on:
  - 9
---

# Add a guided review to the diff view

The Diff view (#9) lists files in path order. For a large change, that order doesn't help the user understand it, and boilerplate such as lockfiles and generated files sits in between the files that matter.

## Description

Add a guided review to the Diff view: 3 to 6 steps that put the change in an order to read it.

- A model reads the diff and the PR description, if there is one, and writes the steps. Each step has a short title, one or two sentences of explanation, and the hunks it covers.
- Files that only need skimming, such as lockfiles, generated code and mechanical renames, go into a final "Skim" step.
- The steps show as a rail beside the diff. Clicking a step scrolls to its first hunk and highlights its hunks.
- The guided review is generated when the user asks for it with a **Guide me** button, not automatically. It's cached per head commit. Uncommitted changes don't invalidate the cache, and the rail notes when it's older than the working tree.
- It uses the project's Headline model (#12) if one is set, and otherwise the project's Model.
- If the model's steps refer to hunks that don't exist, those references are dropped. If no step has a valid hunk, the rail shows an error and a retry button.

Inspiration: Linear Diffs' guided reviews lay out a change in an order to read it.

## Acceptance criteria

- [ ] **Guide me** produces 3 to 6 steps, each linked to real hunks, with skim-only files last.
- [ ] Clicking a step scrolls to and highlights its hunks.
- [ ] The review is cached per head commit and marked stale when the working tree has changed.
- [ ] Invalid hunk references are dropped, and a failed generation can be retried.
- [ ] Unit tests cover matching the model's hunk references to the diff.
