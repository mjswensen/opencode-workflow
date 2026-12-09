---
id: 2
created: 2026-12-07
depends-on: []
---

# Improve project filter

## Description

Requirements:

- The dropdown should honor the configuration setting to hide the sidecar server's projects, if set
- Order the projects filter by whether or not it has visible tasks on the board (yes first, no later), then name
- Display the number of board-visible tasks next to the project name; the count should be displayed to the right of the project title in lower-contrast and smaller text than the title

## Notes

- **Hidden servers: dropped.** The app's per-server "Hidden" flag (Settings › Servers) isn't available to GUI plugins: `ServerRef` has no such field. We're not reading host internals or adding a separate toggle. If the host ever exposes the flag (for example as `ServerRef.hidden`), file a new issue to honor it.
- **Count styling:** `Ui.Select` options only take plain text, so the count is appended to the name, as in "web (3)", rather than shown smaller and in lower contrast. Projects without tasks show no count.
