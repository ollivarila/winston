import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { describe, expect, it, vi } from "vitest";
import { connectMcp, defaultMcpServers, loadMcpConfig } from "./mcp.ts";

describe("loadMcpConfig", () => {
  it("keeps a valid http server", () => {
    const config = loadMcpConfig({ docs: { type: "http", url: "https://example.test/mcp" } });
    expect(Object.keys(config.servers)).toEqual(["docs"]);
  });

  it("drops invalid, disabled and stdio servers", () => {
    const config = loadMcpConfig({
      broken: { type: "http", url: 42 },
      off: { type: "http", url: "https://example.test/mcp", enabled: false },
      stdio: { command: "some-mcp-server" },
    });
    expect(config.servers).toEqual({});
  });

  it("fills ${VAR} references from the environment", () => {
    const config = loadMcpConfig(
      { docs: { type: "http", url: "https://example.test/mcp", headers: { Authorization: "Bearer ${DOCS_TOKEN}" } } },
      { DOCS_TOKEN: "secret" },
    );
    expect(config.servers.docs).toMatchObject({ headers: { Authorization: "Bearer secret" } });
  });
});

describe("defaultMcpServers", () => {
  it("has Context7, with the key header only when a key is set", () => {
    expect(defaultMcpServers({}).context7).toEqual({ type: "http", url: "https://mcp.context7.com/mcp" });
    expect(defaultMcpServers({ CONTEXT7_API_KEY: "k" }).context7).toMatchObject({ headers: { CONTEXT7_API_KEY: "k" } });
  });
});

const context = BACKGROUND_CONTEXT;

type FakeTool = { readonly name: string; readonly properties?: Record<string, unknown> };

/** An MCP server over HTTP with sessions, whose tools answer with their own name, or never when named `hang`. */
const startMcpServer = async (tools: readonly FakeTool[]) => {
  const state = { up: true, session: 0, hanging: 0, cancelled: 0 };
  const server = createServer(async (request, response) => {
    if (!state.up) return void response.writeHead(503).end();
    if (request.method !== "POST") return void response.writeHead(405).end();
    let body = "";
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const session = `s${state.session}`;
    if (method !== "initialize" && request.headers["mcp-session-id"] !== session) {
      return void response.writeHead(404).end();
    }
    if (id === undefined) {
      if (method === "notifications/cancelled") state.cancelled++;
      return void response.writeHead(202).end();
    }
    if (method === "tools/call" && params.name === "hang") return void state.hanging++;
    const results: Record<string, () => unknown> = {
      initialize: () => ({
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fake", version: "1" },
      }),
      "tools/list": () => ({
        tools: tools.map(({ name, properties = {} }) => ({ name, inputSchema: { type: "object", properties } })),
      }),
      "tools/call": () => ({ content: [{ type: "text", text: `ran ${params.name}` }] }),
    };
    response.writeHead(200, { "content-type": "application/json", "mcp-session-id": session });
    response.end(JSON.stringify({ jsonrpc: "2.0", id, result: results[method]?.() }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    state,
    config: loadMcpConfig({
      docs: { type: "http", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
    }),
    [Symbol.asyncDispose]: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
};

/** An agent on the registry whose model makes the given tool call and then stops. */
const startAgent = async (registry: ReturnType<typeof createRegistry>, toolName: string) => {
  const faux = fauxProvider();
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall(toolName, {}), { stopReason: "toolUse" }),
    fauxAssistantMessage("done"),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  await root.submit({ type: "input", content: "go" }, context);
  harness.resume();
  return {
    root,
    transcript: async () => JSON.stringify((await root.entries({}, 50, undefined, context)).items),
    [Symbol.asyncDispose]: () => harness.close(context),
  };
};

const toolNames = (registry: ReturnType<typeof createRegistry>) =>
  registry
    .snapshot()
    .tools()
    .map(({ tool }) => tool.name);

describe("connectMcp", () => {
  it("offers the tools to the model and runs them", async () => {
    await using server = await startMcpServer([{ name: "search" }]);
    const registry = createRegistry();
    await using _mcp = await connectMcp(server.config, (extension) => registry.install(extension));
    await using agent = await startAgent(registry, "mcp__docs__search");
    await agent.root.waitForIdle(context);

    expect((await agent.root.agent(context)).tools.map((tool) => tool.name)).toEqual(["mcp__docs__search"]);
    expect(await agent.transcript()).toContain("ran search");
  });

  it("gives tools with clashing names different ones, and skips parameters that models reject", async () => {
    await using server = await startMcpServer([
      { name: "get-docs" },
      { name: "get_docs" },
      { name: "bad", properties: { $where: { type: "string" } } },
    ]);
    const registry = createRegistry();
    await using _mcp = await connectMcp(server.config, (extension) => registry.install(extension));

    expect(toolNames(registry)).toEqual(["mcp__docs__get_docs", expect.stringMatching(/^mcp__docs__get_docs_\w{8}$/)]);
  });

  it("reconnects when the session expired", async () => {
    await using server = await startMcpServer([{ name: "search" }]);
    const registry = createRegistry();
    await using _mcp = await connectMcp(server.config, (extension) => registry.install(extension));
    server.state.session++;
    await using agent = await startAgent(registry, "mcp__docs__search");
    await agent.root.waitForIdle(context);

    expect(await agent.transcript()).toContain("ran search");
  });

  it("adds the tools of a server that was down at startup once it is up", async () => {
    await using server = await startMcpServer([{ name: "search" }]);
    server.state.up = false;
    const registry = createRegistry();
    await using _mcp = await connectMcp(server.config, (extension) => registry.install(extension), { firstRetryMs: 5 });
    expect(toolNames(registry)).toEqual([]);

    server.state.up = true;
    await vi.waitFor(() => expect(toolNames(registry)).toEqual(["mcp__docs__search"]));
  });

  it("cancels a running call when the run is aborted", async () => {
    await using server = await startMcpServer([{ name: "hang" }]);
    const registry = createRegistry();
    await using _mcp = await connectMcp(server.config, (extension) => registry.install(extension));
    await using agent = await startAgent(registry, "mcp__docs__hang");
    await vi.waitFor(() => expect(server.state.hanging).toBe(1));

    await agent.root.abort(context);
    await vi.waitFor(() => expect(server.state.cancelled).toBe(1));
  });
});
