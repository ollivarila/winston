import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import {
  createMcpToolName,
  type McpClient,
  McpClient as McpClientClass,
  type McpServerConfigResult,
  mcpNamespace,
  StreamableHttpTransport,
  StdioTransport,
  toLlmContent,
  validateMcpServerConfig,
} from "@earendil-works/pi-mcp";
import { unsafe } from "@earendil-works/pi-schema";
import { log } from "../../shared/log.ts";

/** One `mcpServers` entry: the same shape Claude and Cursor use, validated by pi-mcp. */
export type McpServerEntry = Record<string, unknown>;

export type McpConfig = {
  readonly servers: Readonly<Record<string, McpServerEntry>>;
};

/**
 * The servers Winston uses, hardcoded. Their names become tool name and namespace prefixes
 * (`mcp__<server>__<tool>`), so they are letters, digits, `_` and `-`.
 *
 * Context7's public endpoint works without a key at a low rate; `CONTEXT7_API_KEY`, when set, is sent as the header.
 */
export const defaultMcpServers = (env: NodeJS.ProcessEnv = process.env): Record<string, McpServerEntry> => {
  const context7: Record<string, unknown> = { type: "http", url: "https://mcp.context7.com/mcp" };
  const apiKey = env.CONTEXT7_API_KEY;
  if (apiKey) context7.headers = { "CONTEXT7_API_KEY": apiKey };
  return { context7 };
};

/** Validates the entries, dropping the invalid ones with a warning: a typo must not keep Winston from starting. */
export const loadMcpConfig = (
  servers: Readonly<Record<string, McpServerEntry>>,
  env: NodeJS.ProcessEnv = process.env,
): McpConfig => {
  const valid: Record<string, McpServerEntry> = {};
  for (const [name, raw] of Object.entries(servers)) {
    const entry = withEnv(raw, env) as McpServerEntry;
    const result = validateMcpServerConfig(name, entry);
    if (result.kind === "invalid") log.warn("mcp.invalid_server", { server: name, error: result.error });
    else if (!("enabled" in entry) || entry.enabled !== false) valid[name] = entry;
  }
  return { servers: valid };
};

/** Replaces `${VAR}` in strings the entry holds, so secrets stay in the env rather than in the code. */
const withEnv = (value: unknown, env: NodeJS.ProcessEnv): unknown => {
  if (typeof value === "string") return value.replace(/\$\{([A-Z0-9_]+)\}/g, (_, name: string) => env[name] ?? "");
  if (Array.isArray(value)) return value.map((item) => withEnv(item, env));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withEnv(item, env)]));
  }
  return value;
};

/** A server that came up, with the client its tools call through. */
type ConnectedServer = {
  readonly name: string;
  readonly transport: McpServerConfigResult;
  readonly client: McpClient;
  readonly tools: Awaited<ReturnType<McpClient["listTools"]>>;
};

export type Mcp = AsyncDisposable & {
  /** One extension with a namespace and the deferred tools of every server that answered. */
  readonly extension: Extension;
};

/**
 * A transport for a validated entry. The validator keeps fields it does not know, so the known ones are narrowed here
 * rather than trusted from the static type.
 */
const transportFor = (valid: McpServerConfigResult) => {
  if (valid.kind === "invalid") throw new Error(valid.error);
  const config: Record<string, unknown> = valid.config;
  const headers = isRecord(config.headers) ? { headers: config.headers as Record<string, string> } : {};
  if (valid.kind === "http") return new StreamableHttpTransport({ url: String(config.url), ...headers });

  const env = isRecord(config.env) ? { env: config.env as Record<string, string> } : {};
  const cwd = typeof config.cwd === "string" ? { cwd: config.cwd } : {};
  const args = Array.isArray(config.args) ? config.args.map(String) : [];
  return new StdioTransport({ command: String(config.command), args, ...env, ...cwd });
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Connects one server; a failure is logged and costs only that server's tools. */
const connect = async (name: string, raw: McpServerEntry): Promise<ConnectedServer | undefined> => {
  const result = validateMcpServerConfig(name, raw);
  if (result.kind === "invalid") return undefined;
  const client = new McpClientClass({ name: "winston", version: "0.0.0" });
  try {
    await client.connect(transportFor(result));
    const tools = await client.listTools();
    log.info("mcp.connected", { server: name, tools: tools.length });
    return { name, transport: result, client, tools };
  } catch (error) {
    log.warn("mcp.connect_failed", { server: name, error });
    await client.close().catch(() => undefined);
    return undefined;
  }
};

/**
 * The tools of `server`, each a deferred tool in the server's namespace. Deferred, so a tool costs the prompt nothing
 * until `tool_search` loads it; the namespace line in the prompt says what the server is for.
 *
 * MCP reports a tool's failure inside the result instead of as an error, so `isError` is passed through.
 */
const toolsOf = (server: ConnectedServer, isTaken: (name: string) => boolean): ToolRegistration[] =>
  server.tools.map((tool) => {
    const name = createMcpToolName(server.name, tool.name, isTaken);
    // Providers want an object schema with `properties`; MCP ships JSON Schema, which `parameters` accepts.
    const parameters = {
      ...(tool.inputSchema as object),
      type: "object",
      properties: (tool.inputSchema as { properties?: object }).properties ?? {},
    };
    return defineTool({
      name,
      description: tool.description ?? tool.name,
      parameters: unsafe<Record<string, unknown>>(parameters),
      deferred: true,
      // A server that is reconnecting or gone fails the call in its own words; nothing to retry here.
      execute: async (args) => {
        const result = await server.client.callTool(tool.name, args as Record<string, unknown>);
        return { output: toLlmContent(result), isError: result.isError === true };
      },
    });
  });

/**
 * Connects the configured MCP servers and turns their tools into one extension. Blocks until every server answered or
 * failed, so the registry, and the prompt, are complete before the harness starts.
 */
export const connectMcp = async ({ servers }: McpConfig): Promise<Mcp> => {
  const connected = (
    await Promise.all(Object.entries(servers).map(([name, entry]) => connect(name, entry)))
  ).filter((server): server is ConnectedServer => server !== undefined);

  const names = new Set<string>();
  const isTaken = (name: string) => names.has(name);
  const tools = connected.flatMap((server) => toolsOf(server, isTaken));
  for (const tool of tools) names.add(tool.name);

  if (connected.length === 0) log.warn("mcp.no_servers");
  const extension = defineExtension({
    name: "mcp",
    tools,
    // One namespace per server, so code mode and the prompt can name a server's tools together.
    namespace:
      connected.length === 1 && connected[0] !== undefined
        ? {
            name: mcpNamespace(connected[0].name),
            description: `MCP tools of the ${connected[0].name} server`,
          }
        : { name: "mcp", description: "MCP tools, one namespace per server" },
  });

  return {
    extension,
    [Symbol.asyncDispose]: async () => {
      await Promise.all(connected.map((server) => server.client.close().catch(() => undefined)));
    },
  };
};
