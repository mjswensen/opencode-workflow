var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toCommonJS = (from) => {
  var entry = (__moduleCache ??= new WeakMap).get(from), desc;
  if (entry)
    return entry;
  entry = __defProp({}, "__esModule", { value: true });
  if (from && typeof from === "object" || typeof from === "function") {
    for (var key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(entry, key))
        __defProp(entry, key, {
          get: __accessProp.bind(from, key),
          enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
        });
  }
  __moduleCache.set(from, entry);
  return entry;
};
var __moduleCache;
var __returnValue = (v) => v;
function __exportSetter(name, newValue) {
  this[name] = __returnValue.bind(null, newValue);
}
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: __exportSetter.bind(all, name)
    });
};

// src/desktop/index.ts
var exports_desktop = {};
__export(exports_desktop, {
  default: () => desktop_default
});
module.exports = __toCommonJS(exports_desktop);

// src/constants.ts
var STATUSES = [
  "initializing",
  "implementing",
  "draft",
  "refining",
  "ready_to_merge",
  "complete",
  "closed",
  "failed",
  "abandoned"
];
var SUB_STATUSES = ["awaiting_ci", "responding_to_feedback", "awaiting_review"];
var HOOK_KEYS = [...STATUSES, ...SUB_STATUSES];
var ENDED_STATUSES = ["complete", "closed", "abandoned"];
var PAUSABLE_STATUSES = ["initializing", "implementing", "draft", "refining", "ready_to_merge"];
var NOTE_MAX_LENGTH = 256;
var normalizeNote = (note) => note.replace(/\s+/g, " ").trim();

// src/feedback.ts
function currentFeedbackSession(task2) {
  const sha = task2.pr?.headSha;
  const latest = task2.sessions?.filter((s) => s.kind === "feedback").at(-1);
  return sha && latest?.headSha === sha ? latest : undefined;
}
var respondingToFeedback = (task2) => task2.status === "refining" && task2.subStatus === "responding_to_feedback";
function isFeedbackStalled(task2) {
  const stalled = task2.stalledFeedback;
  if (!stalled || !respondingToFeedback(task2))
    return false;
  const session = currentFeedbackSession(task2);
  return session?.id === stalled.sessionID && stalled.headSha === task2.pr?.headSha;
}

// src/gui/labels.ts
var STATUS_LABELS = {
  initializing: "Initializing",
  implementing: "Implementing",
  draft: "Draft",
  refining: "Refining",
  ready_to_merge: "Ready to merge",
  complete: "Complete",
  closed: "Closed",
  failed: "Failed",
  abandoned: "Abandoned"
};
var SUB_STATUS_LABELS = {
  awaiting_ci: "Awaiting CI",
  responding_to_feedback: "Responding to feedback",
  awaiting_review: "Awaiting review"
};
var HOOK_LABELS = { ...STATUS_LABELS, ...SUB_STATUS_LABELS };
var statusLabel = (task2) => task2.subStatus ? `${STATUS_LABELS[task2.status]} › ${SUB_STATUS_LABELS[task2.subStatus]}` : STATUS_LABELS[task2.status];
var attentionOf = (task2, asking = false) => {
  if (task2.paused)
    return;
  if (asking)
    return "asking";
  if (task2.status === "failed")
    return "failed";
  if (task2.status === "draft")
    return "review_draft";
  if (task2.status === "ready_to_merge")
    return "merge";
  if (isFeedbackStalled(task2))
    return "feedback_stalled";
  if (task2.status === "refining" && task2.subStatus === "responding_to_feedback")
    return "feedback";
  return;
};
var ATTENTION_LABELS = {
  asking: "Answer the agent's question or permission request",
  failed: "Fix the problem, then retry",
  review_draft: "Review the draft PR and mark it ready",
  feedback: "Check that the feedback session fixes what the PR needs",
  feedback_stalled: "Feedback session finished: check its reply",
  merge: "Merge the PR"
};
var sessionLabel = (task2, sessionID) => {
  const index = task2.sessions.findIndex((s) => s.id === sessionID);
  const session = task2.sessions[index];
  if (!session)
    return "agent";
  return session.kind === "implement" ? "Implement" : `Feedback ${index}`;
};
function nextStep(reason, task2, asking) {
  if (reason === "asking" && asking) {
    const label = sessionLabel(task2, asking.sessionID);
    return asking.kind === "permission" ? `Approve or deny the permission request in the ${label} session` : `Answer the question in the ${label} session`;
  }
  return ATTENTION_LABELS[reason];
}
var COLUMNS = [
  { id: "initializing", title: "Initializing", statuses: ["initializing"] },
  { id: "implementing", title: "Implementing", statuses: ["implementing"] },
  { id: "draft", title: "Draft", statuses: ["draft"] },
  { id: "refining", title: "Refining", statuses: ["refining"] },
  { id: "ready_to_merge", title: "Ready to merge", statuses: ["ready_to_merge"] },
  { id: "ended", title: "Done & failed", statuses: ["complete", "closed", "failed", "abandoned"], collapsible: true }
];
function projectFilterOptions(projects, taskProjectKeys, serverName) {
  const counts = new Map;
  for (const key of taskProjectKeys)
    counts.set(key, (counts.get(key) ?? 0) + 1);
  const name = (p) => serverName ? `${p.name} · ${serverName(p.server)}` : p.name;
  return projects.map((p) => ({ key: p.key, name: name(p), count: counts.get(p.key) ?? 0, archived: p.archived })).filter((p) => p.count > 0 || !p.archived).sort((a, b) => Number(b.count > 0) - Number(a.count > 0) || a.name.localeCompare(b.name)).map((p) => ({ value: p.key, label: p.count ? `${p.name} (${p.count})` : p.name }));
}
function resolveProject(projects, task2) {
  return projects.find((p) => p.server === task2.server && p.id === task2.projectID) ?? projects.find((p) => p.server === task2.server && !p.archived && p.directory === task2.projectDirectory);
}
function replacedProjects(projects) {
  return projects.flatMap((old) => {
    if (!old.archived)
      return [];
    const active = projects.filter((p) => !p.archived && p.server === old.server && p.directory === old.directory);
    return active.length === 1 && active[0].id !== old.id ? [{ server: old.server, from: old.id, to: active[0].id }] : [];
  });
}
var projectName = (directory) => directory.split("/").filter(Boolean).at(-1) ?? directory;
var AVATAR_COLORS = ["orange", "yellow", "cyan", "green", "red", "pink", "blue", "purple", "gray"];
var projectAvatar = (name, icon) => {
  const src = icon?.override || (icon?.color ? undefined : icon?.url);
  if (src)
    return { kind: "image", src };
  const key = icon?.color === "mint" ? "cyan" : icon?.color === "lime" ? "green" : icon?.color;
  const color = AVATAR_COLORS.find((c) => c === key) ?? "gray";
  return { kind: "letter", letter: Array.from(name)[0]?.toUpperCase() ?? "", color };
};
var errorMessage = (error) => error && typeof error === "object" && ("message" in error) ? String(error.message) : String(error);

// src/gui/servers.ts
var SUPPORTED_PROTOCOLS = [1];
var supportsProtocol = (version) => typeof version === "number" && SUPPORTED_PROTOCOLS.includes(version);
var LOCAL_SERVER = "local";
var serverKey = (serverID, id) => `${encodeURIComponent(serverID)}:${encodeURIComponent(id)}`;
var rank = (server) => server.builtin ? 0 : server.local ? 1 : 2;
function chooseServers(servers) {
  const best = new Map;
  for (const server of servers) {
    const current = best.get(server.instanceID);
    if (!current || server.connected && !current.connected || server.connected === current.connected && rank(server) < rank(current)) {
      best.set(server.instanceID, server);
    }
  }
  return new Map(servers.map((server) => [server.id, best.get(server.instanceID).id]));
}
var attentionCount = (tasks) => tasks.filter(({ task: task2, online }) => online && !task2.paused && (task2.status === "failed" || task2.subStatus === "responding_to_feedback")).length;
var isOnline = (server) => server?.connected === true;
function defaultServer(input) {
  const { candidates, focused, lastUsed } = input;
  for (const id of [focused, lastUsed, LOCAL_SERVER])
    if (id && candidates.includes(id))
      return id;
  return candidates[0];
}

// src/desktop/actions.ts
function services(ctx) {
  return {
    Server: ctx.GetService("Server"),
    Sessions: ctx.GetService("Sessions"),
    Toast: ctx.GetService("Toast"),
    Dialog: ctx.GetService("Dialog"),
    Menu: ctx.GetService("Menu"),
    Tabs: ctx.GetService("Tabs"),
    Browser: ctx.GetService("Browser"),
    System: ctx.GetService("System"),
    Commands: ctx.GetService("Commands")
  };
}
async function listProjects(host, server, opts = {}) {
  const path = opts.archived ? "/api/project?archived=true" : "/api/project";
  const res = await host.Server.RequestAsync("GET", path, undefined, { server });
  if (!res.ok || !Array.isArray(res.json))
    throw new Error(res.error || res.json?.message || `HTTP ${res.status}`);
  return res.json.map((p) => ({
    key: serverKey(server, p.id),
    server,
    id: p.id,
    directory: p.canonical,
    name: p.name || projectName(p.canonical),
    icon: p.icon,
    archived: p.time?.archived !== undefined
  })).sort((a, b) => a.name.localeCompare(b.name));
}
async function newTask(host, store, preferred) {
  const candidates = store.available();
  if (!candidates.length) {
    host.Toast.Show({ variant: "error", title: "No connected server runs the workflow plugin" });
    return;
  }
  const session = host.Sessions.Routed();
  const focused = session ? store.canonical(session.serverId) : undefined;
  let server;
  if (preferred && candidates.includes(preferred.server)) {
    server = preferred.server;
  } else {
    server = defaultServer({ candidates, focused, lastUsed: store.lastServer.get() });
    if (candidates.length > 1) {
      server = await host.Dialog.SelectAsync({
        title: "New task: choose a server",
        placeholder: "Search servers",
        value: server,
        options: candidates.map((id) => ({ label: store.serverName(id), description: id, value: id }))
      });
    }
  }
  if (!server)
    return;
  let projects;
  try {
    projects = await listProjects(host, server);
  } catch (error) {
    host.Toast.Show({ variant: "error", title: "Could not list projects", description: errorMessage(error) });
    return;
  }
  const current = preferred?.server === server ? preferred.projectID : focused === server ? session?.projectId : undefined;
  const projectID = await host.Dialog.SelectAsync({
    title: candidates.length > 1 ? `New task on ${store.serverName(server)}: choose a project` : "New task: choose a project",
    placeholder: "Search projects",
    value: current,
    options: projects.map((p) => ({ label: p.name, description: p.directory, value: p.id }))
  });
  const project = projects.find((p) => p.id === projectID);
  if (!project)
    return;
  const issueID = (await host.Dialog.PromptAsync({
    title: `New task in ${project.name}`,
    body: "The issue ID names the worktree and fills {{issueId}} in your prompts and scripts.",
    placeholder: "ENG-123",
    confirmLabel: "Create task"
  }))?.trim();
  if (!issueID)
    return;
  try {
    await store.rpc(server)("createTask", { projectID: project.id, projectDirectory: project.directory, issueID });
    store.lastServer.set(server);
  } catch (error) {
    host.Toast.Show({ variant: "error", title: "Could not create the task", description: errorMessage(error) });
  }
}
function openSession(host, server, sessionId) {
  host.Tabs.Open({ server, sessionId, focus: true });
}
var PANE_TIMEOUT_SECONDS = 5;
function openInBrowser(host, server, sessionId, url) {
  if (!sessionId || !host.Browser.Available()) {
    host.System.OpenExternal(url);
    return false;
  }
  openSession(host, server, sessionId);
  task.spawn(async () => {
    const opened = await Promise.race([
      host.Browser.OpenAsync({ url, sessionId }).catch(() => null),
      task.wait(PANE_TIMEOUT_SECONDS).then(() => null)
    ]);
    if (!opened)
      host.System.OpenExternal(url);
  });
  return true;
}
function openTarget(host, store, server, target, showBoard) {
  if (target.kind === "session") {
    openSession(host, server, target.id);
    return true;
  }
  if (target.kind === "pr")
    return openInBrowser(host, server, target.session, target.url);
  store.view.set("board");
  showBoard();
  return false;
}
function createBusy(changed) {
  const busy = new Set;
  return {
    has: (key) => busy.has(key),
    run: async (host, key, title, action) => {
      busy.add(key);
      changed.Fire();
      try {
        await action();
      } catch (error) {
        host.Toast.Show({ variant: "error", title, description: errorMessage(error) });
      } finally {
        busy.delete(key);
        changed.Fire();
      }
    }
  };
}
function taskMenu(host, store, busy, entry, close) {
  const t = entry.task;
  const server = entry.server;
  const ended = ENDED_STATUSES.includes(t.status);
  const rpc = store.rpc(server);
  const taskID = { taskID: t.id };
  const run = (title, action) => () => busy.run(host, entry.key, title, action);
  const editNote = async () => {
    let value = t.note ?? "";
    for (;; ) {
      const input = await host.Dialog.PromptAsync({
        title: `${value ? "Edit" : "Add"} note for ${t.issueID}`,
        body: `One line, up to ${NOTE_MAX_LENGTH} characters. It shows at the top of the card.`,
        placeholder: "Note",
        initial: value,
        confirmLabel: "Save note"
      });
      if (input === null || input === undefined)
        return;
      value = normalizeNote(input);
      if (value.length <= NOTE_MAX_LENGTH)
        break;
      host.Toast.Show({
        variant: "error",
        title: "That note is too long",
        description: `Notes can be up to ${NOTE_MAX_LENGTH} characters; this one has ${value.length}.`
      });
    }
    await busy.run(host, entry.key, "Could not save the note", () => rpc("setNote", { ...taskID, note: value }));
  };
  const abandon = {
    id: "abandon",
    title: "Abandon…",
    icon: "outline-hexagonal-warning",
    danger: true,
    run: async () => {
      const ok = await host.Dialog.ConfirmAsync({
        title: `Abandon ${t.issueID}?`,
        body: "Its sessions are archived, the abandoned hook runs, and the worktree is removed if it has no uncommitted changes.",
        confirmLabel: "Abandon",
        destructive: true
      });
      if (ok)
        await busy.run(host, entry.key, "Could not abandon the task", () => rpc("abandonTask", taskID));
    }
  };
  const items = t.note ? [
    { id: "note-edit", title: "Edit Note", icon: "comment", run: editNote },
    { id: "note-clear", title: "Clear Note", icon: "close", run: run("Could not clear the note", () => rpc("setNote", taskID)) }
  ] : [{ id: "note-add", title: "Add Note", icon: "comment", run: editNote }];
  if (t.paused && !ended) {
    items.push({
      id: "unpause",
      title: "Unpause",
      icon: "outline-arrow-right",
      run: run("Could not unpause the task", () => rpc("unpauseTask", taskID))
    });
    items.push(abandon);
    return items;
  }
  if (PAUSABLE_STATUSES.includes(t.status)) {
    items.push({ id: "pause", title: "Pause", icon: "paused", run: run("Could not pause the task", () => rpc("pauseTask", taskID)) });
  }
  if (!ended && t.status !== "initializing" && t.status !== "failed") {
    items.push({ id: "check", title: "Check now", icon: "refresh", run: run("Could not refresh", () => rpc("refreshTask", taskID)) });
  }
  if (t.status === "failed") {
    items.push({ id: "retry", title: "Retry", icon: "refresh", run: run("Retry failed", () => rpc("retryTask", taskID)) });
  }
  if (!ended && t.pr && t.worktreeDirectory) {
    items.push({
      id: "feedback",
      title: "Start feedback session",
      icon: "plus",
      run: run("Could not start a feedback session", () => rpc("startFeedbackSession", taskID))
    });
  }
  if (!ended && t.worktreeDirectory) {
    items.push({
      id: "ask",
      title: "Ask in a new session",
      icon: "plus",
      run: run("Could not start a session", async () => {
        const { sessionID } = await rpc("startAdhocSession", taskID);
        openSession(host, server, sessionID);
        close();
      })
    });
  }
  if (!ended) {
    const hook = t.subStatus ?? t.status;
    items.push({
      id: "hook",
      title: `Re-run ${HOOK_LABELS[hook]} hook`,
      icon: "console",
      run: run("Could not run the hook", () => rpc("rerunHook", taskID))
    });
    items.push(abandon);
  } else {
    items.push({
      id: "remove",
      title: "Remove from board",
      icon: "outline-trash",
      danger: true,
      run: run("Could not remove the task", () => rpc("deleteTask", taskID))
    });
  }
  return items;
}
async function openTaskMenu(host, store, busy, entry, anchorKey, close) {
  const items = taskMenu(host, store, busy, entry, close);
  const picked = await host.Menu.OpenAsync({
    anchorKey,
    label: `Actions for ${entry.task.issueID}`,
    side: "bottom",
    align: "end",
    items: items.map((item) => ({ id: item.id, title: item.title, icon: item.icon, danger: item.danger }))
  });
  await items.find((item) => item.id === picked)?.run();
}
var canMarkReady = (store, entry) => {
  const t = entry.task;
  return store.online(entry.server) && t.status === "draft" && !t.paused && !!t.pr && !!t.worktreeDirectory;
};

// src/gui/inbox.ts
var INBOX_GROUPS = [
  { id: "asking", title: "Asking", reasons: ["asking"] },
  { id: "failed", title: "Failed", reasons: ["failed"] },
  { id: "feedback", title: "Feedback", reasons: ["feedback_stalled", "feedback"] },
  { id: "draft", title: "Draft", reasons: ["review_draft"] },
  { id: "merge", title: "Ready to merge", reasons: ["merge"] }
];
var groupOf = (reason) => INBOX_GROUPS.findIndex((g) => g.reasons.includes(reason));
function sinceOf(task2, reason, asking) {
  if (reason === "asking" && asking)
    return asking.since;
  if (reason === "feedback_stalled" && task2.stalledFeedback?.at)
    return task2.stalledFeedback.at;
  return task2.statusSince ?? task2.updatedAt;
}
function targetOf(task2, reason, asking) {
  const pr = task2.pr ? { kind: "pr", url: task2.pr.url, session: task2.sessions.at(-1)?.id } : undefined;
  const session = (id) => id ? { kind: "session", id } : undefined;
  switch (reason) {
    case "asking":
      return session(asking?.sessionID) ?? pr ?? { kind: "board" };
    case "failed":
      return session(task2.sessions.at(-1)?.id) ?? pr ?? { kind: "board" };
    case "feedback":
    case "feedback_stalled": {
      const latest = currentFeedbackSession(task2) ?? task2.sessions.filter((s) => s.kind === "feedback").at(-1);
      return session(latest?.id) ?? pr ?? { kind: "board" };
    }
    default:
      return pr ?? { kind: "board" };
  }
}
function inboxItems(entries, askingOf = () => {
  return;
}) {
  return entries.flatMap((entry) => {
    const asking = askingOf(entry);
    const reason = attentionOf(entry.task, !!asking);
    if (!reason)
      return [];
    return [
      {
        entry,
        reason,
        group: groupOf(reason),
        since: sinceOf(entry.task, reason, asking),
        step: nextStep(reason, entry.task, asking),
        target: targetOf(entry.task, reason, asking)
      }
    ];
  }).sort((a, b) => a.group - b.group || a.since - b.since);
}

// src/desktop/board.ts
var ui = require("@opencode/ui");
var ATTENTION_STYLE = {
  asking: { fill: "status-warning-bg", border: "avatar-orange" },
  failed: { fill: "status-danger-bg", border: "status-danger" },
  review_draft: { fill: "status-info-bg", border: "status-info" },
  feedback: { fill: "status-warning-bg", border: "status-warning" },
  feedback_stalled: { fill: "surface-1", border: "avatar-purple" },
  merge: { fill: "status-success-bg", border: "status-success" }
};
var COLUMN_WIDTH = 280;
var COLLAPSED_WIDTH = 160;
function createBoard(ctx, host, store, busy) {
  const local = ctx.CreateSignal();
  let projectFilter = "all";
  let expanded = false;
  const openErrors = new Set;
  let projects = [];
  let projectsFor = "";
  const loadProjects = () => {
    const servers = store.servers();
    const key = servers.join(`
`);
    if (key === projectsFor)
      return;
    projectsFor = key;
    task.spawn(async () => {
      const previous = projects;
      const lists = await Promise.all(servers.map((server) => listProjects(host, server, { archived: true }).catch(() => previous.filter((p) => p.server === server))));
      if (projectsFor !== key)
        return;
      projects = lists.flat();
      local.Fire();
      adoptReplaced();
    });
  };
  const adoptAsked = new Set;
  const adoptReplaced = () => {
    for (const move of replacedProjects(projects)) {
      const key = `${move.server}
${move.from}
${move.to}`;
      if (adoptAsked.has(key))
        continue;
      adoptAsked.add(key);
      task.spawn(async () => {
        const result = await store.rpc(move.server)("adoptProject", { from: move.from, to: move.to }).catch(() => {
          return;
        });
        if (!result || !result.tasks && result.settings === "none" && !result.autoStarted)
          return;
        const name = projects.find((p) => p.server === move.server && p.id === move.to)?.name ?? "A project";
        host.Toast.Show({
          variant: result.settings === "kept" ? "default" : "success",
          title: `Moved ${name}'s workflow to its new project`,
          description: result.settings === "kept" ? "Both projects had their own settings, so the old project's settings were left in place." : `${result.tasks} task${result.tasks === 1 ? "" : "s"}${result.settings === "moved" ? " and its settings" : ""}`
        });
      });
    }
  };
  store.changed.Connect(() => {
    if (host.Dialog.IsOpen("board"))
      loadProjects();
  });
  const open = () => {
    if (host.Dialog.IsOpen("board"))
      return;
    projectsFor = "";
    loadProjects();
    host.Dialog.Open("board");
  };
  const close = () => {
    if (host.Dialog.IsOpen("board"))
      host.Dialog.Close();
  };
  const toggle = () => host.Dialog.IsOpen("board") ? close() : open();
  const resolve = (entry) => resolveProject(projects, { server: entry.server, ...entry.task });
  const projectKeyOf = (entry) => resolve(entry)?.key ?? serverKey(entry.server, entry.task.projectID);
  const matchesFilter = (entry) => projectFilter === "all" || projectKeyOf(entry) === projectFilter;
  const projectOf = (entry) => {
    const project = resolve(entry);
    return { name: project?.name ?? projectName(entry.task.projectDirectory), icon: project?.icon };
  };
  const avatar = (key, project) => {
    const a = projectAvatar(project.name, project.icon);
    const letter = (text, fill) => ui.box({ key: `${key}-letter`, w: 18, h: 18, radius: 4, center: true, fill, border: "avatar-ring", borderWidth: 0.5 }, [
      ui.text(text, { size: 11, weight: "semibold", color: "avatar-text" })
    ]);
    if (a.kind === "image") {
      return ui.image({ key, src: a.src, w: 18, h: 18, radius: 4, fit: "cover", role: "img", label: project.name, help: project.name }, letter(Array.from(project.name)[0]?.toUpperCase() ?? "", "surface-3"));
    }
    return ui.box({ key: `${key}-wrap`, role: "img", label: project.name, help: project.name }, [
      letter(a.letter, a.color === "gray" ? "surface-3" : `avatar-${a.color}`)
    ]);
  };
  const chip = (key, text, color = "text-weak", help) => ui.box({ key, px: 6, py: 1, radius: 4, fill: "surface-2", help }, [ui.text(text, { size: 11, color, noWrap: true })]);
  const menuButton = (entry, key, disabled = false) => ui.iconButton({
    key,
    icon: "outline-dots",
    label: `Actions for ${entry.task.issueID}`,
    variant: "ghost",
    size: "small",
    menuTrigger: true,
    disabled,
    onPress: () => void openTaskMenu(host, store, busy, entry, key, close)
  });
  const sessionButton = (key, label, opts) => ui.row({
    key,
    role: "button",
    label,
    help: opts.waiting ?? (opts.running ? "Working" : undefined),
    disabled: opts.disabled,
    align: "center",
    gap: 4,
    px: 8,
    py: 3,
    radius: 6,
    fill: "surface-2",
    hover: "surface-hover",
    press: "surface-press",
    border: opts.waiting ? "avatar-orange" : "border-weak",
    opacity: opts.disabled ? 0.5 : 1,
    onPress: opts.disabled ? undefined : opts.onPress
  }, [
    opts.waiting ? ui.icon("comment", { size: 12, tone: "warning" }) : opts.running ? ui.loader({ size: 10 }) : null,
    ui.text(label, { size: 12, noWrap: true })
  ]);
  const card = (entry, badge) => {
    const t = entry.task;
    const k = `card-${entry.key}`;
    const online = store.online(entry.server);
    const ended = ENDED_STATUSES.includes(t.status);
    const asking = store.asking(entry.key);
    const attention = online ? attentionOf(t, !!asking) : undefined;
    const style = attention ? ATTENTION_STYLE[attention] : undefined;
    const step = attention && nextStep(attention, t, asking);
    const sessionsOpen = !ended && online;
    const close_ = close;
    const openPr = (url) => {
      const session = ended || !online ? undefined : t.sessions.at(-1)?.id;
      if (openInBrowser(host, entry.server, session, url))
        close_();
    };
    const errorOpen = openErrors.has(entry.key);
    const children = [
      t.note ? ui.box({ key: `${k}-note`, px: 10, py: 4, fill: style?.border ?? "surface-3", help: t.note }, [
        ui.text(t.note, { size: 12, weight: "medium", color: style ? "text-on-accent" : "text-base", truncate: true })
      ]) : null,
      ui.col({ key: `${k}-body`, px: 10, pt: 8, pb: step ? 6 : 10, gap: 6 }, [
        ui.row({ key: `${k}-head`, align: "center", gap: 6 }, [
          avatar(`${k}-avatar`, projectOf(entry)),
          badge ? chip(`${k}-server`, badge) : null,
          ui.text(t.issueID, { size: 13, weight: "semibold", color: "text-strong", noWrap: true }),
          t.autoStarted ? chip(`${k}-auto`, "auto-started", "text-weak", "Started by the project's auto-start command") : null,
          ui.spacer({ key: `${k}-spacer` }),
          t.paused && !ended ? chip(`${k}-paused`, "Paused", "status-warning", "Polling, hooks and feedback sessions are on hold until you unpause") : null,
          online ? null : chip(`${k}-offline`, "Offline"),
          busy.has(entry.key) ? ui.loader({ key: `${k}-busy`, size: 12 }) : null,
          menuButton(entry, `${k}-menu`, !online)
        ]),
        t.pr?.title ? ui.text(t.pr.title, { key: `${k}-title`, size: 12, color: "text-base", maxLines: 2, help: t.pr.title }) : null,
        t.status === "refining" && t.subStatus ? chip(`${k}-sub`, SUB_STATUS_LABELS[t.subStatus], t.subStatus === "responding_to_feedback" ? "status-warning" : "text-weak") : null,
        ["complete", "closed", "failed", "abandoned"].includes(t.status) ? chip(`${k}-status`, STATUS_LABELS[t.status], t.status === "failed" ? "status-danger" : t.status === "complete" ? "status-success" : "text-weak") : null,
        t.pr || t.branch ? ui.row({ key: `${k}-meta`, align: "center", gap: 8 }, [
          t.pr ? ui.box({ key: `${k}-pr`, role: "link", label: `Open PR #${t.pr.number}`, onPress: () => openPr(t.pr.url) }, [
            ui.text(`PR #${t.pr.number}`, { size: 12, color: "text-interactive", noWrap: true })
          ]) : null,
          t.branch ? ui.text(t.branch, { key: `${k}-branch`, size: 11, mono: true, color: "text-weak", truncate: true, shrink: true }) : null
        ]) : null,
        t.feedback?.length ? ui.col({ key: `${k}-feedback`, gap: 2 }, t.feedback.map((item, i) => ui.text(`• ${item}`, { key: `${k}-fb-${i}`, size: 12, color: "text-base", wrap: true }))) : null,
        t.error ? ui.col({ key: `${k}-error`, gap: 4 }, [
          ui.row({
            key: `${k}-error-summary`,
            role: "button",
            label: errorOpen ? "Hide the output" : "Show the output",
            gap: 4,
            align: "start",
            onPress: t.error.output ? () => {
              if (errorOpen)
                openErrors.delete(entry.key);
              else
                openErrors.add(entry.key);
              local.Fire();
            } : undefined
          }, [
            t.error.output ? ui.icon(errorOpen ? "chevron-down" : "outline-chevron-right", { size: 12, color: "status-danger" }) : null,
            ui.text(`${t.error.step ? `Failed at ${t.error.step}: ` : ""}${t.error.message}`, {
              size: 12,
              color: "status-danger",
              wrap: true,
              shrink: true
            })
          ]),
          errorOpen && t.error.output ? ui.box({ key: `${k}-error-output`, pad: 6, radius: 4, fill: "surface-2", maxH: 200, scrollY: true }, [
            ui.text(t.error.output, { size: 11, mono: true, wrap: true, selectable: true })
          ]) : null
        ]) : null,
        t.pollError ? ui.text(`Can't check GitHub: ${t.pollError}`, { key: `${k}-poll`, size: 12, color: "status-warning", wrap: true }) : null,
        ...t.warnings.slice(-3).map((warning, i) => ui.text(warning, { key: `${k}-warn-${i}`, size: 12, color: "status-warning", wrap: true })),
        t.sessions.length || t.adhocSessions?.length ? ui.row({ key: `${k}-sessions`, gap: 6, wrap: true }, [
          ...t.sessions.map((session, index) => sessionButton(`${k}-s-${session.id}`, session.kind === "implement" ? "Implement" : `Feedback ${index}`, {
            running: store.sessionRunning(entry, session.id),
            disabled: !sessionsOpen,
            onPress: () => {
              openSession(host, entry.server, session.id);
              close_();
            }
          })),
          ...(t.adhocSessions ?? []).map((session, index) => {
            const kind = store.askingKind(entry, session.id);
            const waiting = kind && (kind === "question" ? "Waiting for your answer" : "Waiting for your permission");
            return sessionButton(`${k}-a-${session.id}`, `Ask ${index + 1}`, {
              running: !waiting && store.sessionRunning(entry, session.id),
              waiting,
              disabled: !sessionsOpen,
              onPress: () => {
                openSession(host, entry.server, session.id);
                close_();
              }
            });
          })
        ]) : null,
        canMarkReady(store, entry) ? ui.row({ key: `${k}-actions` }, [
          ui.button({
            key: `${k}-ready`,
            text: "Mark ready for review",
            variant: "contrast",
            size: "small",
            loading: busy.has(entry.key),
            onPress: () => void busy.run(host, entry.key, "Could not mark the PR ready", () => store.rpc(entry.server)("markPrReady", { taskID: t.id }))
          })
        ]) : null
      ]),
      step && style ? ui.box({ key: `${k}-next`, px: 10, py: 5, fill: style.border }, [
        ui.text(step, { size: 12, weight: "medium", color: "text-on-accent", wrap: true })
      ]) : null
    ];
    return ui.col({
      key: k,
      w: "full",
      radius: 8,
      clip: true,
      fill: style?.fill ?? "surface-1",
      border: style?.border ?? "border-weak",
      borderWidth: 1,
      opacity: online ? t.paused && !ended ? 0.8 : 1 : 0.55
    }, children);
  };
  const columns = (visible, badges) => ui.row({ key: "columns", grow: 1, minH: 0, w: "full", gap: 12, scrollX: true, align: "stretch" }, COLUMNS.map((column) => {
    const cards = visible.filter((entry) => column.statuses.includes(entry.task.status));
    const collapsed = !!column.collapsible && !expanded;
    const ck = `col-${column.id}`;
    return ui.col({ key: ck, w: collapsed ? COLLAPSED_WIDTH : COLUMN_WIDTH, h: "full", minH: 0, gap: 8, shrink: false }, [
      ui.row({
        key: `${ck}-title`,
        role: column.collapsible ? "button" : undefined,
        label: column.collapsible ? collapsed ? `Show ${column.title}` : `Hide ${column.title}` : undefined,
        help: column.collapsible ? collapsed ? "Show" : "Hide" : undefined,
        align: "center",
        gap: 6,
        px: 4,
        py: 2,
        radius: 4,
        hover: column.collapsible ? "surface-hover" : undefined,
        onPress: column.collapsible ? () => {
          expanded = !expanded;
          local.Fire();
        } : undefined
      }, [
        column.collapsible ? ui.icon(collapsed ? "outline-chevron-right" : "chevron-down", { size: 12, color: "icon-weak" }) : null,
        ui.text(column.title, { size: 12, weight: "semibold", color: "text-weak", noWrap: true }),
        ui.text(String(cards.length), { size: 12, color: "text-weaker", tabular: true })
      ]),
      collapsed ? null : ui.col({ key: `${ck}-cards`, grow: 1, minH: 0, gap: 8, scrollY: true, pb: 8 }, cards.length ? cards.map((entry) => card(entry, badges ? store.serverName(entry.server) : undefined)) : [ui.text("No tasks", { key: `${ck}-empty`, size: 12, color: "text-weaker", px: 4 })])
    ]);
  }));
  const inboxRow = (item, badges) => {
    const entry = item.entry;
    const t = entry.task;
    const k = `inbox-${entry.key}`;
    const target = item.target;
    const hint = target.kind === "session" ? `Open the ${sessionLabel(t, target.id)} session` : target.kind === "pr" ? `Open PR #${t.pr?.number}` : "Show on the board";
    const style = ATTENTION_STYLE[item.reason];
    return ui.row({
      key: k,
      w: "full",
      align: "center",
      gap: 8,
      pl: 10,
      pr: 6,
      py: 6,
      radius: 8,
      fill: "surface-1",
      border: style.border,
      borderWidth: 1
    }, [
      ui.row({
        key: `${k}-open`,
        role: "button",
        label: hint,
        help: hint,
        grow: 1,
        shrink: true,
        minW: 0,
        align: "center",
        gap: 8,
        radius: 6,
        hover: "surface-hover",
        onPress: () => {
          if (openTarget(host, store, entry.server, target, () => {
            return;
          }))
            close();
          else
            local.Fire();
        }
      }, [
        avatar(`${k}-avatar`, projectOf(entry)),
        ui.col({ key: `${k}-text`, grow: 1, shrink: true, minW: 0, gap: 2 }, [
          ui.row({ key: `${k}-line`, align: "center", gap: 6 }, [
            badges ? chip(`${k}-server`, store.serverName(entry.server)) : null,
            ui.text(t.issueID, { size: 13, weight: "semibold", color: "text-strong", noWrap: true }),
            t.pr?.title ? ui.text(t.pr.title, { size: 12, color: "text-weak", truncate: true, shrink: true }) : null
          ]),
          ui.text(item.step, { size: 12, color: "text-base", truncate: true })
        ])
      ]),
      busy.has(entry.key) ? ui.loader({ key: `${k}-busy`, size: 12 }) : null,
      menuButton(entry, `${k}-menu`)
    ]);
  };
  const inboxView = (items, badges) => {
    const groups = INBOX_GROUPS.map((group, index) => ({ ...group, items: items.filter((item) => item.group === index) })).filter((group) => group.items.length);
    if (!groups.length) {
      return ui.col({ key: "inbox-empty", grow: 1, center: true }, [
        ui.text("Nothing needs you right now", { size: 13, color: "text-weak" })
      ]);
    }
    return ui.col({ key: "inbox", grow: 1, minH: 0, w: "full", maxW: 760, gap: 16, scrollY: true, pb: 8 }, groups.map((group) => ui.col({ key: `inbox-group-${group.id}`, gap: 6, role: "group", label: group.title }, [
      ui.row({ key: `inbox-group-${group.id}-title`, gap: 6, align: "center", px: 4 }, [
        ui.text(group.title, { size: 12, weight: "semibold", color: "text-weak" }),
        ui.text(String(group.items.length), { size: 12, color: "text-weaker", tabular: true })
      ]),
      ...group.items.map((item) => inboxRow(item, badges))
    ])));
  };
  const viewButton = (id, text) => ui.button({
    key: `view-${id}`,
    text,
    size: "small",
    variant: store.view.get() === id ? "neutral" : "ghost",
    pressed: store.view.get() === id,
    onPress: () => store.view.set(id)
  });
  const build = () => {
    const tasks = store.tasks();
    const visible = tasks.filter(matchesFilter);
    const inbox = store.inbox().filter((item) => matchesFilter(item.entry));
    const multiServer = store.servers().length > 1;
    const badges = new Set(tasks.map((entry) => entry.server)).size > 1;
    const filtered = projects.find((p) => p.key === projectFilter);
    const view = store.view.get();
    return ui.col({ key: "board", w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 12 }, [
      ui.row({ key: "header", w: "full", align: "center", gap: 8 }, [
        ui.text("Workflow", { size: 16, weight: "semibold", color: "text-strong" }),
        ui.row({ key: "views", gap: 2, ml: 8, role: "group", label: "View" }, [
          viewButton("board", "Board"),
          viewButton("inbox", inbox.length ? `Inbox (${inbox.length})` : "Inbox")
        ]),
        ui.spacer({ key: "header-spacer" }),
        ui.select({
          key: "project-filter",
          label: "Project",
          w: 240,
          value: projectFilter,
          options: [
            { value: "all", label: "All projects" },
            ...projectFilterOptions(projects, tasks.map(projectKeyOf), multiServer ? store.serverName : undefined)
          ],
          onChange: (event) => {
            if (typeof event.value === "string") {
              projectFilter = event.value;
              local.Fire();
            }
          }
        }),
        ui.button({
          key: "new-task",
          text: "New task",
          icon: "plus",
          variant: "contrast",
          onPress: () => void newTask(host, store, filtered ? { server: filtered.server, projectID: filtered.id } : undefined)
        }),
        ui.iconButton({ key: "reload", icon: "refresh", label: "Reload", help: "Reload", variant: "ghost", onPress: () => void store.reload() }),
        ui.iconButton({ key: "close", icon: "close", label: "Close", help: "Close", variant: "ghost", onPress: close })
      ]),
      ...store.loadErrors().map((failure) => ui.box({ key: `error-${failure.server}`, w: "full", px: 10, py: 6, radius: 6, fill: "status-danger-bg" }, [
        ui.text(`The workflow coordinator on ${store.serverName(failure.server)} isn't answering: ${failure.message}`, {
          size: 12,
          color: "status-danger-strong",
          wrap: true
        })
      ])),
      ...store.incompatible().map((server) => ui.box({ key: `incompatible-${server}`, w: "full", px: 10, py: 6, radius: 6, fill: "status-info-bg" }, [
        ui.text(`${store.serverName(server)} runs a version of the workflow plugin this board can't read, so its tasks aren't shown. Install the same version on both machines.`, { size: 12, color: "text-base", wrap: true })
      ])),
      !store.ready() ? ui.col({ key: "loading", grow: 1, center: true }, [ui.loader({ size: 24 })]) : view === "inbox" ? ui.col({ key: "inbox-wrap", grow: 1, minH: 0, w: "full", align: "center" }, [inboxView(inbox, badges)]) : columns(visible, badges)
    ]);
  };
  ctx.AddDialog({
    id: "board",
    title: "Workflow board",
    size: "x-large",
    render: (view) => view.Memo("board", `${store.changed.Version()}:${local.Version()}:${view.dark}`, build)
  });
  return { open, close, toggle };
}

// src/gui/settings-form.ts
var toForm = (s) => ({
  implementationPrompt: s.implementationPrompt ?? "",
  feedbackPrompt: s.feedbackPrompt ?? "",
  branchTemplate: s.branchTemplate ?? "",
  baseRef: s.baseRef ?? "",
  agent: s.agent ?? "",
  model: s.model ? `${s.model.providerID}/${s.model.id}` : "",
  pollIntervalSeconds: s.pollIntervalSeconds?.toString() ?? "",
  ciPollIntervalSeconds: s.ciPollIntervalSeconds?.toString() ?? "",
  issueIdPattern: s.issueIdPattern ?? "",
  scriptTimeoutSeconds: s.scriptTimeoutSeconds?.toString() ?? "",
  autoStartCommand: s.autoStartCommand ?? "",
  openStartedSessions: s.openStartedSessions ?? false,
  hooks: { ...s.hooks }
});
function fromForm(form) {
  const text = (value) => value.trim() || undefined;
  const number = (label, value) => {
    if (!value.trim())
      return;
    const n = Number(value);
    if (!Number.isInteger(n) || n <= 0)
      throw new Error(`${label} must be a whole number of seconds`);
    return n;
  };
  let model;
  if (form.model.trim()) {
    const [providerID, ...rest] = form.model.trim().split("/");
    if (!providerID || !rest.length)
      throw new Error('Model must look like "provider/model"');
    model = { providerID, id: rest.join("/") };
  }
  const hooks = Object.fromEntries(Object.entries(form.hooks).filter((entry) => !!entry[1]?.trim()));
  return {
    implementationPrompt: text(form.implementationPrompt),
    feedbackPrompt: text(form.feedbackPrompt),
    branchTemplate: text(form.branchTemplate),
    baseRef: text(form.baseRef),
    agent: text(form.agent),
    model,
    pollIntervalSeconds: number("Poll interval", form.pollIntervalSeconds),
    ciPollIntervalSeconds: number("CI poll interval", form.ciPollIntervalSeconds),
    issueIdPattern: text(form.issueIdPattern),
    scriptTimeoutSeconds: number("Script timeout", form.scriptTimeoutSeconds),
    autoStartCommand: text(form.autoStartCommand),
    openStartedSessions: form.openStartedSessions || undefined,
    hooks: hooks && Object.keys(hooks).length ? hooks : undefined
  };
}

// src/desktop/settings.ts
var ui2 = require("@opencode/ui");
var DEFAULT_MODEL = "default";
var AUTO_START_REFRESH_SECONDS = 10;
var SHORTCUTS = [
  { command: "board", title: "Open board", description: "Opens the Workflow board from anywhere." },
  { command: "next-task", title: "Next task that needs me", description: "Opens the top inbox item." },
  { command: "new-task", title: "New task", description: "Starts a task for an issue." }
];
var SETTINGS_ENTRIES = [
  { id: "workflow-server", title: "Server", keywords: "workflow machine remote" },
  { id: "workflow-implementation-prompt", title: "Implementation prompt", keywords: "workflow prompt" },
  { id: "workflow-feedback-prompt", title: "Feedback prompt", keywords: "workflow prompt review" },
  { id: "workflow-branch", title: "Branch name", keywords: "workflow worktree" },
  { id: "workflow-auto-start", title: "Auto-start command", keywords: "workflow issues automatic" },
  { id: "workflow-hook-awaiting_review", title: "On Awaiting review hook", keywords: "workflow label script" },
  { id: "workflow-shortcuts", title: "Shortcuts", keywords: "workflow keyboard keybind hotkey" }
];
async function listModels(host, server, directory) {
  const res = await host.Server.RequestAsync("GET", "/api/model?types=chat", undefined, { server, directory });
  if (!res.ok)
    throw new Error(res.error || `HTTP ${res.status}`);
  const data = res.json?.data ?? [];
  const models = data.filter((m) => m.enabled !== false).sort((a, b) => a.providerID.localeCompare(b.providerID) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const counts = new Map;
  for (const m of models)
    counts.set(`${m.providerID}
${m.name}`, (counts.get(`${m.providerID}
${m.name}`) ?? 0) + 1);
  return models.map((m) => {
    const name = counts.get(`${m.providerID}
${m.name}`) > 1 ? `${m.name} (${m.id})` : m.name;
    return { value: `${m.providerID}/${m.id}`, label: `${name} · ${m.providerID}` };
  });
}
var timeOf = (at) => new Date(at).toLocaleTimeString();
function addSettingsPage(ctx, host, store) {
  const local = ctx.CreateSignal();
  const editors = {
    implementationPrompt: ctx.CreateEditor(),
    feedbackPrompt: ctx.CreateEditor(),
    branchTemplate: ctx.CreateEditor(),
    baseRef: ctx.CreateEditor(),
    agent: ctx.CreateEditor(),
    pollIntervalSeconds: ctx.CreateEditor(),
    ciPollIntervalSeconds: ctx.CreateEditor(),
    issueIdPattern: ctx.CreateEditor(),
    scriptTimeoutSeconds: ctx.CreateEditor(),
    autoStartCommand: ctx.CreateEditor()
  };
  const hookEditors = Object.fromEntries(HOOK_KEYS.map((key) => [key, ctx.CreateEditor()]));
  editors.autoStartCommand.Changed.Connect(() => local.Fire());
  let model = "";
  let openStartedSessions = false;
  const setForm = (form) => {
    for (const key of Object.keys(editors))
      editors[key].SetText(form[key]);
    for (const key of HOOK_KEYS)
      hookEditors[key].SetText(form.hooks[key] ?? "");
    model = form.model;
    openStartedSessions = form.openStartedSessions;
  };
  const getForm = () => ({
    ...Object.fromEntries(Object.keys(editors).map((key) => [key, editors[key].Text()])),
    model,
    openStartedSessions,
    hooks: Object.fromEntries(HOOK_KEYS.map((key) => [key, hookEditors[key].Text()]))
  });
  let chosenServer;
  let projectID;
  let projects = [];
  let projectsFor;
  let models = [];
  let modelsFor;
  let autoStart;
  let autoStartFor;
  let autoStartAt = 0;
  let formFor;
  let loading = false;
  let saving = false;
  let error;
  let lastRender = 0;
  const server = () => {
    const available = store.available();
    if (chosenServer && available.includes(chosenServer))
      return chosenServer;
    return defaultServer({ candidates: available });
  };
  const project = () => projects.find((p) => p.id === projectID);
  const loadProjects = (serverID) => {
    projectsFor = serverID;
    projects = [];
    task.spawn(async () => {
      const list = await listProjects(host, serverID).catch(() => []);
      if (projectsFor !== serverID)
        return;
      projects = list;
      if (!projectID || !list.some((p) => p.id === projectID)) {
        const session = host.Sessions.Routed();
        const current = session && store.canonical(session.serverId) === serverID ? session.projectId : undefined;
        projectID = list.find((p) => p.id === current)?.id ?? list[0]?.id;
      }
      sync();
      local.Fire();
    });
  };
  const loadForm = (serverID, id) => {
    const key = `${serverID}
${id}`;
    formFor = key;
    loading = true;
    error = undefined;
    task.spawn(async () => {
      try {
        const { settings } = await store.rpc(serverID)("getSettings", { projectID: id });
        if (formFor === key)
          setForm(toForm(settings));
      } catch (e) {
        if (formFor === key)
          error = errorMessage(e);
      } finally {
        if (formFor === key)
          loading = false;
        local.Fire();
      }
    });
  };
  const loadModels = (serverID, directory) => {
    const key = `${serverID}
${directory}`;
    modelsFor = key;
    models = [];
    task.spawn(async () => {
      const list = await listModels(host, serverID, directory).catch(() => []);
      if (modelsFor !== key)
        return;
      models = list;
      local.Fire();
    });
  };
  const loadAutoStart = (serverID, id) => {
    const key = `${serverID}
${id}`;
    if (autoStartFor !== key)
      autoStart = undefined;
    autoStartFor = key;
    autoStartAt = Date.now();
    task.spawn(async () => {
      const status = await store.rpc(serverID)("getAutoStartStatus", { projectID: id }).then((r) => r.status).catch(() => {
        return;
      });
      if (autoStartFor !== key)
        return;
      autoStart = status;
      local.Fire();
    });
  };
  const sync = () => {
    const serverID = server();
    if (!serverID)
      return;
    if (projectsFor !== serverID)
      loadProjects(serverID);
    const p = project();
    if (!p)
      return;
    if (formFor !== `${serverID}
${p.id}`)
      loadForm(serverID, p.id);
    if (modelsFor !== `${serverID}
${p.directory}`)
      loadModels(serverID, p.directory);
    if (autoStartFor !== `${serverID}
${p.id}` || Date.now() - autoStartAt > AUTO_START_REFRESH_SECONDS * 1000) {
      loadAutoStart(serverID, p.id);
    }
  };
  setInterval(() => {
    if (Date.now() - lastRender < (AUTO_START_REFRESH_SECONDS + 5) * 1000)
      sync();
  }, AUTO_START_REFRESH_SECONDS * 1000);
  const save = async () => {
    const serverID = server();
    const p = project();
    if (!serverID || !p)
      return;
    error = undefined;
    saving = true;
    local.Fire();
    try {
      const { settings } = await store.rpc(serverID)("saveSettings", {
        projectID: p.id,
        settings: { ...fromForm(getForm()), projectDirectory: p.directory }
      });
      setForm(toForm(settings));
      host.Toast.Show({ variant: "success", title: "Workflow settings saved" });
      loadAutoStart(serverID, p.id);
    } catch (e) {
      error = errorMessage(e);
    } finally {
      saving = false;
      local.Fire();
    }
  };
  const field = (id, title, description, key, placeholder = "", multiline = false) => ui2.settingsRow({ key: id, id, title, description }, ui2.field({
    key: `${id}-field`,
    editor: editors[key],
    label: title,
    placeholder,
    multiline,
    mono: multiline,
    w: multiline ? 420 : 260,
    minH: multiline ? 96 : undefined,
    disabled: loading
  }));
  const muted = (key, text) => ui2.text(text, { key, size: 12, color: "text-weak", wrap: true });
  const autoStartFooter = () => {
    const status = editors.autoStartCommand.Text().trim() ? autoStart : undefined;
    if (!status)
      return null;
    return ui2.col({ key: "auto-start-status", gap: 4, px: 4 }, [
      status.error ? ui2.col({ key: "auto-start-error", gap: 4 }, [
        ui2.text(`${timeOf(status.at)}: ${status.error.message}`, { size: 12, color: "status-danger", wrap: true }),
        status.error.output ? ui2.box({ key: "auto-start-output", pad: 6, radius: 4, fill: "surface-2", maxH: 160, scrollY: true }, [
          ui2.text(status.error.output, { size: 11, mono: true, wrap: true, selectable: true })
        ]) : null
      ]) : muted("auto-start-ok", `Last run ${timeOf(status.at)}: OK`),
      status.invalidIDs.length ? ui2.text(`Skipped IDs that don't match the issue ID pattern: ${status.invalidIDs.join(", ")}`, {
        key: "auto-start-invalid",
        size: 12,
        color: "status-warning",
        wrap: true
      }) : null
    ]);
  };
  const build = () => {
    const available = store.available();
    const serverID = server();
    const modelOptions = [{ value: DEFAULT_MODEL, label: "OpenCode's default" }, ...models];
    if (model && !models.some((m) => m.value === model))
      modelOptions.push({ value: model, label: `${model} (unavailable)` });
    if (!serverID) {
      return ui2.col({ key: "workflow-settings", gap: 16 }, [
        muted("no-server", "No connected server runs the workflow plugin.")
      ]);
    }
    const sections = [
      ui2.settingsList({ key: "section-project", title: "Project" }, [
        available.length > 1 ? ui2.settingsRow({ key: "workflow-server", id: "workflow-server", title: "Server", description: "The machine whose projects these settings are for." }, ui2.select({
          key: "workflow-server-select",
          label: "Server",
          w: 260,
          value: serverID,
          options: available.map((id) => ({ value: id, label: store.serverName(id) })),
          onChange: (event) => {
            if (typeof event.value !== "string" || event.value === serverID)
              return;
            projectID = undefined;
            chosenServer = event.value;
            sync();
            local.Fire();
          }
        })) : null,
        ui2.settingsRow({ key: "workflow-project", id: "workflow-project", title: "Project", description: "The project these settings apply to." }, ui2.select({
          key: "workflow-project-select",
          label: "Project",
          w: 260,
          value: projectID,
          placeholder: "Choose a project",
          options: projects.map((p) => ({ value: p.id, label: p.name })),
          onChange: (event) => {
            if (typeof event.value !== "string" || event.value === projectID)
              return;
            projectID = event.value;
            sync();
            local.Fire();
          }
        }))
      ]),
      error ? ui2.box({ key: "settings-error", px: 10, py: 6, radius: 6, fill: "status-danger-bg" }, [
        ui2.text(error, { size: 12, color: "status-danger-strong", wrap: true })
      ]) : null
    ];
    if (!project())
      return ui2.col({ key: "workflow-settings", gap: 16 }, sections);
    if (loading) {
      sections.push(ui2.row({ key: "settings-loading", center: true, py: 16 }, [ui2.loader({ size: 20 })]));
    } else {
      sections.push(ui2.settingsList({ key: "section-sessions", title: "Sessions" }, [
        field("workflow-implementation-prompt", "Implementation prompt", "Sent to the new session. Variables: {{issueId}}, {{branch}}.", "implementationPrompt", "Implement {{issueId}}…", true),
        field("workflow-feedback-prompt", "Feedback prompt", "Sent to each feedback session. Variables: {{issueId}}, {{prNumber}}, {{prUrl}}, {{branch}}, {{feedback}}.", "feedbackPrompt", `Address the feedback on PR #{{prNumber}}:
{{feedback}}`, true),
        field("workflow-agent", "Agent", "The agent for new sessions.", "agent", "build"),
        ui2.settingsRow({ key: "workflow-model", id: "workflow-model", title: "Model", description: "The model for new sessions." }, ui2.select({
          key: "workflow-model-select",
          label: "Model",
          w: 260,
          value: model || DEFAULT_MODEL,
          options: modelOptions,
          onChange: (event) => {
            if (typeof event.value !== "string")
              return;
            model = event.value === DEFAULT_MODEL ? "" : event.value;
            local.Fire();
          }
        })),
        ui2.settingsRow({
          key: "workflow-open-started-sessions",
          id: "workflow-open-started-sessions",
          title: "Open started sessions",
          description: "Open each implementation or feedback session the plugin starts as a background tab."
        }, ui2.switch({
          key: "workflow-open-started-sessions-switch",
          label: "Open started sessions",
          checked: openStartedSessions,
          onChange: (event) => {
            openStartedSessions = event.checked === true;
            local.Fire();
          }
        }))
      ]), ui2.settingsList({ key: "section-worktree", title: "Worktree" }, [
        field("workflow-branch", "Branch name", "Created after the worktree. Variable: {{issueId}}.", "branchTemplate", "ms/{{issueId}}"),
        field("workflow-base", "Base ref", "Where the worktree starts. No fetch is done.", "baseRef", "origin/main"),
        field("workflow-pattern", "Issue ID pattern", "A regular expression issue IDs must match.", "issueIdPattern", "^[A-Za-z0-9._-]+$")
      ]), ui2.settingsList({ key: "section-polling", title: "Polling" }, [
        field("workflow-poll", "Poll interval", "Seconds between GitHub checks.", "pollIntervalSeconds", "60"),
        field("workflow-ci-poll", "CI poll interval", "Seconds between checks while CI runs.", "ciPollIntervalSeconds", "20")
      ]), ui2.col({ key: "section-auto-start-wrap", gap: 8 }, [
        ui2.settingsList({ key: "section-auto-start", title: "Auto-start" }, [
          field("workflow-auto-start", "Auto-start command", "Prints the IDs of issues to start tasks for, one per line. Runs in the project folder on every poll. Each issue starts once: an issue that has had a task in this project, even an ended one, is skipped.", "autoStartCommand", "gh issue list --label agent-ready --json number --jq '.[].number'", true)
        ]),
        autoStartFooter()
      ]), ui2.settingsList({ key: "section-hooks", title: "Hooks" }, [
        field("workflow-timeout", "Script timeout", "Seconds before a hook is stopped. Hooks get ISSUE_ID, PR_NUMBER, PR_URL, BRANCH, TASK_STATUS, TASK_HOOK, WORKTREE_DIR and PROJECT_DIR.", "scriptTimeoutSeconds", "600"),
        ...HOOK_KEYS.map((key) => ui2.settingsRow({ key: `workflow-hook-${key}`, id: `workflow-hook-${key}`, title: `On ${HOOK_LABELS[key]}` }, ui2.field({
          key: `workflow-hook-${key}-field`,
          editor: hookEditors[key],
          label: `On ${HOOK_LABELS[key]}`,
          placeholder: key === "awaiting_review" ? 'gh pr edit "$PR_NUMBER" --add-label ready' : "",
          mono: true,
          w: 320
        })))
      ]));
    }
    sections.push(ui2.col({ key: "section-shortcuts-wrap", gap: 8 }, [
      ui2.settingsList({ key: "section-shortcuts", title: "Shortcuts" }, SHORTCUTS.map((shortcut, i) => {
        const command = `${ctx.id}.${shortcut.command}`;
        const keys = host.Commands.Keybind(command);
        return ui2.settingsRow({
          key: `workflow-shortcut-${shortcut.command}`,
          id: i === 0 ? "workflow-shortcuts" : `workflow-shortcut-${shortcut.command}`,
          title: shortcut.title,
          description: shortcut.description
        }, keys ? ui2.keybind({ key: `workflow-shortcut-${shortcut.command}-keys`, command }) : muted(`workflow-shortcut-${shortcut.command}-none`, "Not set"));
      })),
      muted("shortcuts-note", "These apply in every project. Change them in Settings › Shortcuts.")
    ]));
    return ui2.col({ key: "workflow-settings", gap: 16 }, sections);
  };
  ctx.AddSettingsPage({
    id: "workflow",
    title: "Workflow",
    description: "Per-project settings. Leave a field empty to skip that step or use OpenCode's default.",
    icon: "workflow",
    entries: SETTINGS_ENTRIES,
    render: (view) => {
      lastRender = Date.now();
      task.defer(sync);
      return view.Memo("workflow-settings", `${local.Version()}:${store.changed.Version()}:${view.dark}`, build);
    },
    renderActions: () => ui2.button({
      key: "workflow-save",
      text: "Save",
      variant: "contrast",
      loading: saving,
      disabled: loading || !project(),
      onPress: () => void save()
    })
  });
}

// src/desktop/rpc.ts
var RPC_ID = "opencode-workflow";

class RpcFailure extends Error {
  type;
  status;
  constructor(message, type, status) {
    super(message);
    this.type = type;
    this.status = status;
  }
}
var isRpcError = (error) => error instanceof RpcFailure && !!error.type;
function rpcClient(Server, server) {
  return async (method, input) => {
    const res = await Server.RequestAsync("POST", `/api/rpc/${RPC_ID}/${method}`, { input }, { server });
    const json = res.json;
    if (res.ok && json && typeof json === "object" && "output" in json)
      return json.output;
    if (json && typeof json === "object" && typeof json.type === "string" && typeof json.message === "string") {
      throw new RpcFailure(json.message, json.type, res.status);
    }
    if (res.ok)
      throw new RpcFailure("The coordinator's answer had no output", undefined, res.status);
    const reason = res.error || json && typeof json === "object" && json.message || res.text || `HTTP ${res.status}`;
    throw new RpcFailure(String(reason), undefined, res.status);
  };
}
function eventData(event) {
  const payload = event.data;
  if (!payload || typeof payload !== "object")
    return;
  if ("location" in payload && payload.data && typeof payload.data === "object")
    return payload.data;
  return payload;
}

// src/desktop/store.ts
var sessionKey = (server, sessionID) => `${server}
${sessionID}`;
var sessionOf = (event) => {
  const data = eventData(event);
  const id = data?.sessionID ?? data?.sessionId;
  return typeof id === "string" ? id : undefined;
};
function createTaskStore(ctx) {
  const Servers = ctx.GetService("Servers");
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const Store = ctx.GetService("Store");
  const Toast = ctx.GetService("Toast");
  const Notifications = ctx.GetService("Notifications");
  const Tabs = ctx.GetService("Tabs");
  const changed = ctx.CreateSignal();
  const entries = new Map;
  const phases = new Map;
  const errors = new Map;
  const loads = new Map;
  const connected = new Map;
  let listed = [];
  const lastServer = Store.Value("new-task-server", {});
  const viewStore = Store.Value("view", {});
  lastServer.Changed.Connect(() => changed.Fire());
  viewStore.Changed.Connect(() => changed.Fire());
  const rpcOf = (server) => rpcClient(Server, server);
  const info = (server) => listed.find((s) => s.key === server);
  const online = (server) => isOnline(info(server) && { connected: info(server).state === "ready" });
  let chosen = new Map;
  let tasks = [];
  let asking = new Map;
  let inbox = [];
  let tracked = new Map;
  const shown = (server) => chosen.get(server) === server;
  const isOpen = (entry) => online(entry.server) && !ENDED_STATUSES.includes(entry.task.status);
  const sessionIDs = (task2) => [...task2.sessions, ...task2.adhocSessions ?? []].map((s) => s.id);
  const fetched = new Map;
  const probed = new Set;
  const probe = (server, sessionID) => {
    const key = sessionKey(server, sessionID);
    probed.add(key);
    task.spawn(async () => {
      const path = `/api/session/${Server.EncodeUri(sessionID)}`;
      const [forms, permissions] = await Promise.all([
        Server.RequestAsync("GET", `${path}/form`, undefined, { server }),
        Server.RequestAsync("GET", `${path}/permission`, undefined, { server })
      ]);
      const count = (res) => res.ok ? (Array.isArray(res.json) ? res.json : Array.isArray(res.json?.data) ? res.json.data : []).length : 0;
      const kind = count(forms) ? "question" : count(permissions) ? "permission" : undefined;
      fetched.set(key, { ...fetched.get(key), asking: kind });
      update();
    });
  };
  const sessionState = (entry, sessionID) => {
    if (!isOpen(entry))
      return {};
    const status = Sessions.Get(sessionID, entry.server)?.status;
    if (status) {
      return {
        asking: status === "waiting-question" ? "question" : status === "waiting-permission" ? "permission" : undefined,
        running: status === "busy" || status === "waiting-question" || status === "waiting-permission"
      };
    }
    return fetched.get(sessionKey(entry.server, sessionID)) ?? {};
  };
  const askingKind = (entry, sessionID) => sessionState(entry, sessionID).asking;
  const sessionRunning = (entry, sessionID) => !!sessionState(entry, sessionID).running;
  const recompute = () => {
    chosen = chooseServers(listed.flatMap((server) => {
      const phase = phases.get(server.key);
      if (phase?.kind !== "ready")
        return [];
      return [
        {
          id: server.key,
          instanceID: phase.instanceID,
          builtin: server.key === "local",
          local: server.isLocal,
          connected: server.state === "ready"
        }
      ];
    }));
    tasks = [...entries.values()].filter((entry) => shown(entry.server)).sort((a, b) => a.task.createdAt - b.task.createdAt);
    const nextTracked = new Map;
    for (const entry of tasks) {
      if (!isOpen(entry))
        continue;
      for (const id of sessionIDs(entry.task)) {
        const key = sessionKey(entry.server, id);
        const status = Sessions.Get(id, entry.server)?.status;
        nextTracked.set(key, status ?? "");
        if (!status && !probed.has(key))
          probe(entry.server, id);
      }
    }
    tracked = nextTracked;
    const nextAsking = new Map;
    for (const entry of tasks) {
      for (const { id } of [...entry.task.sessions].reverse()) {
        const kind = askingKind(entry, id);
        if (!kind)
          continue;
        const previous = asking.get(entry.key);
        const since = previous?.sessionID === id && previous.kind === kind ? previous.since : Date.now();
        nextAsking.set(entry.key, { sessionID: id, kind, since });
        break;
      }
    }
    asking = nextAsking;
    inbox = inboxItems(tasks.filter((entry) => online(entry.server)), (entry) => asking.get(entry.key));
  };
  const update = () => {
    recompute();
    changed.Fire();
  };
  const dropServer = (server) => {
    for (const [key, entry] of entries)
      if (entry.server === server)
        entries.delete(key);
  };
  const forgetSessions = (server) => {
    for (const key of [...probed])
      if (key.startsWith(`${server}
`))
        probed.delete(key);
    for (const key of [...fetched.keys()])
      if (key.startsWith(`${server}
`))
        fetched.delete(key);
  };
  const openStarted = async (server, projectID, sessions) => {
    let open;
    try {
      open = (await rpcOf(server)("getSettings", { projectID })).settings.openStartedSessions;
    } catch {
      return;
    }
    if (open)
      for (const session of sessions)
        Tabs.Open({ server, sessionId: session.id, focus: false });
  };
  const apply = (server, task2) => {
    const key = serverKey(server, task2.id);
    const previous = entries.get(key)?.task;
    entries.set(key, { key, server, task: task2 });
    update();
    if (!shown(server))
      return;
    const known = new Set(previous?.sessions.map((s) => s.id));
    const started = task2.sessions.filter((s) => !known.has(s.id));
    if (started.length)
      openStarted(server, task2.projectID, started);
    if (!previous)
      return;
    const statusChanged = previous.status !== task2.status;
    const subStatusChanged = previous.subStatus !== task2.subStatus;
    if (statusChanged) {
      Toast.Show({
        variant: task2.status === "failed" ? "error" : task2.status === "complete" ? "success" : "default",
        title: `${task2.issueID}: ${STATUS_LABELS[task2.status]}`,
        description: task2.status === "failed" ? task2.error?.message : undefined
      });
    }
    const reason = attentionOf(task2);
    const stalledNow = reason === "feedback_stalled" && attentionOf(previous) !== "feedback_stalled" && !previous.paused;
    if (stalledNow) {
      Notifications.Notify({
        id: `${server}:${task2.id}:feedback_stalled:${task2.stalledFeedback?.sessionID ?? ""}:${task2.updatedAt}`,
        title: `${task2.issueID}: Feedback session finished`,
        body: ATTENTION_LABELS.feedback_stalled,
        variant: "default"
      });
    } else if ((statusChanged || subStatusChanged) && reason) {
      Notifications.Notify({
        id: `${server}:${task2.id}:${task2.status}:${task2.subStatus ?? ""}:${task2.updatedAt}`,
        title: `${task2.issueID}: ${statusLabel(task2)}`,
        body: task2.feedback?.join("; ") ?? task2.error?.message,
        variant: task2.status === "failed" ? "error" : "default"
      });
    }
  };
  const remove = (server, taskID) => {
    entries.delete(serverKey(server, taskID));
    update();
  };
  const load = async (server) => {
    const token = {};
    loads.set(server, token);
    const live = () => loads.get(server) === token;
    const rpc = rpcOf(server);
    let running;
    try {
      running = await rpc("ensureRunning", {});
    } catch (error) {
      if (!live())
        return;
      if (isRpcError(error)) {
        phases.set(server, { kind: "missing" });
        errors.delete(server);
        dropServer(server);
      } else {
        errors.set(server, errorMessage(error));
      }
      return update();
    }
    if (!live())
      return;
    if (!supportsProtocol(running.protocolVersion) || !running.instanceID) {
      phases.set(server, { kind: "incompatible", protocolVersion: running.protocolVersion });
      errors.delete(server);
      dropServer(server);
      return update();
    }
    try {
      const { tasks: list } = await rpc("listTasks", {});
      if (!live())
        return;
      const keep = new Set(list.map((task2) => serverKey(server, task2.id)));
      for (const [key, entry] of entries)
        if (entry.server === server && !keep.has(key))
          entries.delete(key);
      for (const task2 of list) {
        const key = serverKey(server, task2.id);
        entries.set(key, { key, server, task: task2 });
      }
      phases.set(server, { kind: "ready", instanceID: running.instanceID });
      errors.delete(server);
    } catch (error) {
      if (live())
        errors.set(server, errorMessage(error));
    }
    update();
  };
  const syncServers = () => {
    listed = Servers.List();
    const keys = new Set(listed.map((server) => server.key));
    for (const key of [...connected.keys()]) {
      if (keys.has(key))
        continue;
      connected.delete(key);
      loads.delete(key);
      phases.delete(key);
      errors.delete(key);
      dropServer(key);
      forgetSessions(key);
    }
    for (const server of listed) {
      const up = server.state === "ready";
      const was = connected.get(server.key) ?? false;
      connected.set(server.key, up);
      if (!phases.has(server.key))
        phases.set(server.key, { kind: "pending" });
      if (up && !was) {
        forgetSessions(server.key);
        load(server.key);
      } else if (!up && was) {
        loads.delete(server.key);
      }
    }
    update();
  };
  Servers.Changed.Connect(syncServers);
  Server.OnEvent(`rpc.${RPC_ID}.`, { server: "*" }).Connect((event) => {
    const server = event.serverId;
    if (!loads.has(server))
      return;
    const data = eventData(event);
    if (!data)
      return;
    if (event.type.endsWith(".taskUpdated") && data.task)
      apply(server, data.task);
    else if (event.type.endsWith(".taskRemoved") && typeof data.taskID === "string")
      remove(server, data.taskID);
  });
  Sessions.Changed.Connect((session) => {
    const key = sessionKey(session.serverId, session.id);
    if (!tracked.has(key) || tracked.get(key) === (session.status ?? ""))
      return;
    update();
  });
  const followFallback = (prefix, handle) => Server.OnEvent(prefix, { server: "*" }).Connect((event) => {
    const sessionID = sessionOf(event);
    if (!sessionID)
      return;
    const key = sessionKey(event.serverId, sessionID);
    if (!tracked.has(key) || tracked.get(key))
      return;
    handle(key, event.serverId, sessionID, event.type);
  });
  followFallback("form.", (_key, server, id) => probe(server, id));
  followFallback("permission.", (_key, server, id) => probe(server, id));
  followFallback("session.execution.", (key, _server, _id, type) => {
    fetched.set(key, { ...fetched.get(key), running: type === "session.execution.started" });
    update();
  });
  followFallback("session.idle", (key) => {
    fetched.set(key, { ...fetched.get(key), running: false });
    update();
  });
  syncServers();
  const servers = () => listed.map((server) => server.key).filter(shown);
  return {
    changed,
    tasks: () => tasks,
    asking: (key) => asking.get(key),
    askingKind,
    sessionRunning,
    inbox: () => inbox,
    servers,
    available: () => servers().filter(online),
    canonical: (server) => chosen.get(server),
    online,
    serverName: (server) => info(server)?.name ?? server,
    ready: () => {
      const keys = listed.map((server) => server.key);
      const up = keys.filter(online);
      return keys.some((key) => phases.get(key)?.kind === "ready") || up.length > 0 && up.every((key) => errors.has(key) || phases.get(key) && phases.get(key).kind !== "pending");
    },
    loadErrors: () => listed.flatMap((server) => {
      const message = errors.get(server.key);
      const duplicate = chosen.has(server.key) && !shown(server.key);
      return message !== undefined && online(server.key) && !duplicate ? [{ server: server.key, message }] : [];
    }),
    incompatible: () => listed.map((server) => server.key).filter((key) => phases.get(key)?.kind === "incompatible"),
    attention: () => attentionCount(tasks.map((entry) => ({ task: entry.task, online: online(entry.server) }))),
    reload: () => Promise.all([...loads.keys()].map(load)),
    rpc: rpcOf,
    view: {
      get: () => viewStore.Get().view ?? "board",
      set: (view) => viewStore.Set({ view })
    },
    lastServer: {
      get: () => lastServer.Get().server,
      set: (server) => lastServer.Set({ server })
    }
  };
}

// src/desktop/index.ts
var plugin = require("@opencode/plugin");
var desktop_default = plugin.defineWindow((ctx) => {
  const host = services(ctx);
  const store = createTaskStore(ctx);
  const busy = createBusy(store.changed);
  const board = createBoard(ctx, host, store, busy);
  ctx.AddTitlebarItem({
    id: "board",
    show: () => {
      const count = store.attention();
      return {
        label: count ? `Workflow (${count})` : "Workflow",
        title: count ? `Workflow: ${count} ${count === 1 ? "task needs" : "tasks need"} you` : "Workflow board",
        icon: "workflow",
        pressed: host.Dialog.IsOpen("board")
      };
    },
    run: board.toggle
  });
  ctx.AddCommand({
    id: "board",
    title: "Workflow: Open board",
    keywords: "kanban tasks issues pr",
    bind: "mod+shift+j",
    run: board.open
  });
  ctx.AddCommand({
    id: "next-task",
    title: "Workflow: Next task that needs me",
    description: "Opens the top inbox item: the session that's asking, the feedback session, or the PR",
    keywords: "inbox attention next jump",
    run: () => {
      const top = store.inbox()[0];
      if (!top) {
        host.Toast.Show({ title: "Nothing needs you right now" });
        return;
      }
      if (openTarget(host, store, top.entry.server, top.target, board.open))
        board.close();
    }
  });
  ctx.AddCommand({
    id: "new-task",
    title: "Workflow: New task",
    keywords: "issue worktree",
    run: () => void newTask(host, store)
  });
  addSettingsPage(ctx, host, store);
});
