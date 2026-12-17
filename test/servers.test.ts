import { describe, expect, test } from "bun:test"
import {
  attentionCount,
  chooseServers,
  defaultServer,
  isOnline,
  isRpcError,
  serverKey,
  supportsProtocol,
} from "../src/gui/servers.js"
import { PROTOCOL_VERSION, Store } from "../src/store.js"
import { MemoryKV } from "./support.js"

const server = (id: string, instanceID: string, extra: { builtin?: boolean; local?: boolean; connected?: boolean } = {}) => ({
  id,
  instanceID,
  builtin: extra.builtin ?? false,
  local: extra.local ?? false,
  connected: extra.connected ?? true,
})

describe("serverKey", () => {
  test("keeps the same task ID on two servers apart", () => {
    expect(serverKey("sidecar", "p/ENG-1/1")).not.toBe(serverKey("http://box:4096", "p/ENG-1/1"))
  })

  test("doesn't let a separator in one part make two keys equal", () => {
    expect(serverKey("a:b", "c")).not.toBe(serverKey("a", "b:c"))
  })

  // The host's select finds options with `[data-key="${value}"]`; these characters make that selector throw.
  test("is safe inside a quoted CSS attribute selector", () => {
    for (const key of [
      serverKey("sidecar", "prj_1"),
      serverKey("http://box:4096", "p/ENG-1/1"),
      serverKey('we"ird\\server\n', 'id"\n\\'),
    ]) {
      expect(key).not.toMatch(/["\\\n\r]/)
    }
  })
})

describe("supportsProtocol", () => {
  test("accepts the version the server part speaks", () => {
    expect(supportsProtocol(PROTOCOL_VERSION)).toBe(true)
  })

  test("rejects other versions and coordinators that report none", () => {
    expect(supportsProtocol(2)).toBe(false)
    expect(supportsProtocol(undefined)).toBe(false)
    expect(supportsProtocol("1")).toBe(false)
  })
})

describe("isRpcError", () => {
  test("tells a typed RPC error from a transport failure", () => {
    expect(isRpcError({ type: "not_found", message: "Unknown RPC opencode-workflow" })).toBe(true)
    expect(isRpcError(new TypeError("fetch failed"))).toBe(false)
    expect(isRpcError(undefined)).toBe(false)
    expect(isRpcError("boom")).toBe(false)
  })
})

describe("chooseServers", () => {
  test("keeps servers on different machines", () => {
    const chosen = chooseServers([server("sidecar", "a", { builtin: true }), server("http://box", "b")])
    expect(chosen.get("sidecar")).toBe("sidecar")
    expect(chosen.get("http://box")).toBe("http://box")
  })

  test("prefers the builtin server over a loopback URL for the same machine, whatever the order", () => {
    const chosen = chooseServers([
      server("http://127.0.0.1:4096", "a", { local: true }),
      server("sidecar", "a", { builtin: true, local: true }),
    ])
    expect(chosen.get("http://127.0.0.1:4096")).toBe("sidecar")
    expect(chosen.get("sidecar")).toBe("sidecar")
  })

  test("prefers a local server over a remote one, then the first listed", () => {
    expect(chooseServers([server("http://a", "x"), server("http://b", "x", { local: true })]).get("http://a")).toBe("http://b")
    expect(chooseServers([server("http://a", "x"), server("http://b", "x")]).get("http://b")).toBe("http://a")
  })

  test("prefers a connected duplicate over a disconnected one", () => {
    const chosen = chooseServers([
      server("sidecar", "a", { builtin: true, connected: false }),
      server("http://127.0.0.1:4096", "a", { local: true }),
    ])
    expect(chosen.get("sidecar")).toBe("http://127.0.0.1:4096")
  })
})

describe("isOnline", () => {
  test("is true only while the server is listed and connected", () => {
    expect(isOnline({ connected: true })).toBe(true)
    expect(isOnline({ connected: false })).toBe(false)
    expect(isOnline(undefined)).toBe(false)
  })
})

describe("attentionCount", () => {
  test("counts failed tasks and tasks responding to feedback on connected servers", () => {
    expect(
      attentionCount([
        { task: { status: "failed" }, online: true },
        { task: { status: "refining", subStatus: "responding_to_feedback" }, online: true },
        { task: { status: "refining", subStatus: "awaiting_review" }, online: true },
        { task: { status: "failed" }, online: false },
      ]),
    ).toBe(2)
  })

  test("leaves paused tasks out", () => {
    expect(
      attentionCount([
        { task: { status: "refining", subStatus: "responding_to_feedback", paused: { at: 1 } }, online: true },
        { task: { status: "refining", subStatus: "responding_to_feedback" }, online: true },
      ]),
    ).toBe(1)
  })
})

describe("defaultServer", () => {
  const candidates = ["http://box", "local", "http://other"]

  test("uses the focused session's server when it can take tasks", () => {
    expect(defaultServer({ candidates, focused: "http://other", lastUsed: "http://box" })).toBe("http://other")
  })

  test("then the last server used, then the app's own server, then the first", () => {
    expect(defaultServer({ candidates, focused: "http://gone", lastUsed: "http://box" })).toBe("http://box")
    expect(defaultServer({ candidates, lastUsed: "http://gone" })).toBe("local")
    expect(defaultServer({ candidates: ["http://box", "http://other"] })).toBe("http://box")
    expect(defaultServer({ candidates: [] })).toBeUndefined()
  })
})

describe("Store.instanceID", () => {
  test("is made once and kept", async () => {
    const kv = new MemoryKV()
    const first = await new Store(kv).instanceID()
    expect(first).toMatch(/^[0-9a-f-]{36}$/)
    expect(await new Store(kv).instanceID()).toBe(first)
    expect(await new Store(new MemoryKV()).instanceID()).not.toBe(first)
  })
})
