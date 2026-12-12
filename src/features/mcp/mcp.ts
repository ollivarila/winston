import { setTimeout as sleep } from "node:timers/promises";
import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import {
  type CallToolResult,
  createMcpToolName,
  isMcpInputSchemaDeclarable,
  McpClient,
  type McpHttpServerConfig,
  McpSessionExpiredError,
  mcpNamespace,
  normalizeMcpInputSchema,
  StreamableHttpTransport,
  type Tool,
  toLlmContent,
  validateMcpServerConfig,
} from "@earendil-works/pi-mcp";
import { unsafe } from "@earendil-works/pi-schema";
import { log } from "../../shared/log.ts";

/** One `mcpServers` entry: the same shape Claude and Cursor use, validated by pi-mcp. Only http servers are supported. */
export type McpServerEntry = Record<string, unknown>;

export type McpConfig = {
  readonly servers: Readonly<Record<string, McpHttpServerConfig>>;
};

/** Limit for each request that brings a server up, and for how long startup waits for the servers. */
const CONNECT_TIMEOUT_MS = 10_000;
const FIRST_RETRY_MS = 5_000;
const MAX_RETRY_MS = 5 * 60_000;

/**
 * The servers Winston uses, hardcoded. Their names become tool name and namespace prefixes
 * (`mcp__<server>__<tool>`), so they are letters, digits, `_` and `-`.
 *
 * Context7's public endpoint works without a key at a low rate; `CONTEXT7_API_KEY`, when set, is sent as the header.
 */
export const defaultMcpServers = (env: NodeJS.ProcessEnv = process.env): Record<string, McpServerEntry> => {
  const context7: Record<string, unknown> = { type: "http", url: "https://mcp.context7.com/mcp" };
  const apiKey = env.CONTEXT7_API_KEY;
  if (apiKey) context7.headers = { CONTEXT7_API_KEY: apiKey };
  return { context7 };
};

/** Validates the entries, dropping the invalid ones with a warning: a typo must not keep Winston from starting. */
export const loadMcpConfig = (
  servers: Readonly<Record<string, McpServerEntry>>,
  env: NodeJS.ProcessEnv = process.env,
): McpConfig => {
  const valid: Record<string, McpHttpServerConfig> = {};
  for (const [name, raw] of Object.entries(servers)) {
    const result = validateMcpServerConfig(name, withEnv(raw, env));
    if (result.kind === "invalid") log.warn("mcp.invalid_server", { server: name, error: result.error });
    // A stdio server would run outside the tool sandbox, with Winston's secrets in its environment.
    else if (result.kind === "stdio") log.warn("mcp.invalid_server", { server: name, error: "stdio is not supported" });
    else if (result.config.enabled !== false) valid[name] = result.config;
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

type Session = { readonly client: McpClient; readonly ready: Promise<unknown> };

/** A connection to one server that is opened on first use, and again on the next use after it was lost. */
type Connection = {
  readonly listTools: () => Promise<Tool[]>;
  readonly callTool: (
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ) => Promise<CallToolResult>;
  readonly close: () => Promise<void>;
};

const createConnection = ({ url, headers }: McpHttpServerConfig): Connection => {
  // Shared by concurrent calls, so they reconnect once.
  let current: Session | undefined;

  const forget = (session: Session): void => {
    if (current === session) current = undefined;
  };

  const open = async (): Promise<Session> => {
    if (current === undefined) {
      const client = new McpClient({ name: "winston", version: "0.0.0", connectTimeoutMs: CONNECT_TIMEOUT_MS });
      const session = {
        client,
        ready: client.connect(new StreamableHttpTransport({ url, ...(headers && { headers }) })),
      };
      client.onClose(() => forget(session));
      current = session;
    }
    const session = current;
    // A failed connect closes the client, so the next use starts over.
    await session.ready;
    return session;
  };

  return {
    listTools: async () => (await open()).client.listTools({ timeoutMs: CONNECT_TIMEOUT_MS }),
    callTool: async (name, args, signal) => {
      const options = signal ? { signal } : {};
      const session = await open();
      try {
        return await session.client.callTool(name, args, options);
      } catch (error) {
        // The server refused the call without running it, so sending it again is safe. After any other error the call
        // may have run, so that one fails.
        if (!(error instanceof McpSessionExpiredError)) throw error;
        // Not closed: that would fail the other calls in flight, which are about to find out the same way.
        forget(session);
        return (await open()).client.callTool(name, args, options);
      }
    },
    close: async () => {
      await current?.client.close().catch(() => undefined);
    },
  };
};

/**
 * The tools of a server, all offered to the model up front. `names` holds the names in use across servers.
 *
 * Not `deferred`: the model cannot see a deferred tool until `tool_search` loads it, and that extension is not
 * installed. With many tools, save prompt tokens by deferring them, installing `createToolSearchExtension()` and naming
 * the servers in the prompt so the model knows to search.
 *
 * MCP reports a tool's failure inside the result instead of as an error, so `isError` is passed through.
 */
const toolsOf = (
  server: string,
  connection: Connection,
  tools: readonly Tool[],
  names: Set<string>,
): ToolRegistration[] =>
  tools.flatMap((tool) => {
    // Some providers reject the whole request over one bad property name.
    if (!isMcpInputSchemaDeclarable(tool.inputSchema)) {
      log.warn("mcp.tool_skipped", { server, tool: tool.name, error: "unsupported parameter name" });
      return [];
    }
    const name = createMcpToolName(server, tool.name, (candidate) => names.has(candidate));
    names.add(name);
    return defineTool({
      name,
      description: tool.description ?? tool.name,
      parameters: unsafe<Record<string, unknown>>(normalizeMcpInputSchema(tool.inputSchema)),
      execute: async (args, _api, context) => {
        const result = await connection.callTool(tool.name, args, context.abortSignal);
        return { output: toLlmContent(result), isError: result.isError === true };
      },
    });
  });

/**
 * Connects the configured MCP servers and installs one extension per server once it answers. Resolves when every server
 * answered or failed once, so their tools are normally there for the first prompt, but waits no longer than the connect
 * timeout. A server that is down is retried in the background until disposal.
 */
export const connectMcp = async (
  { servers }: McpConfig,
  install: (extension: Extension) => void,
  { firstRetryMs = FIRST_RETRY_MS }: { readonly firstRetryMs?: number } = {},
): Promise<AsyncDisposable> => {
  const stopped = new AbortController();
  const names = new Set<string>();

  const start = (server: string, config: McpHttpServerConfig) => {
    const connection = createConnection(config);

    const attempt = async (): Promise<boolean> => {
      try {
        const tools = await connection.listTools();
        if (stopped.signal.aborted) return false;
        install(
          defineExtension({
            name: `mcp-${server}`,
            tools: toolsOf(server, connection, tools, names),
            namespace: { name: mcpNamespace(server), description: `MCP tools of the ${server} server` },
          }),
        );
        log.info("mcp.connected", { server, tools: tools.length });
        return true;
      } catch (error) {
        if (!stopped.signal.aborted) log.warn("mcp.connect_failed", { server, error });
        await connection.close();
        return false;
      }
    };

    const retry = async (): Promise<void> => {
      for (let delay = firstRetryMs; !stopped.signal.aborted; delay = Math.min(delay * 2, MAX_RETRY_MS)) {
        await sleep(delay, undefined, { signal: stopped.signal }).catch(() => undefined);
        if (stopped.signal.aborted || (await attempt())) return;
      }
    };

    const firstAttempt = attempt();
    void firstAttempt.then((connected) => (connected ? undefined : retry()));
    return { connection, firstAttempt };
  };

  const started = Object.entries(servers).map(([name, config]) => start(name, config));
  const waited = new AbortController();
  await Promise.race([
    Promise.all(started.map(({ firstAttempt }) => firstAttempt)),
    sleep(CONNECT_TIMEOUT_MS, undefined, { signal: waited.signal }).catch(() => undefined),
  ]);
  waited.abort();

  return {
    [Symbol.asyncDispose]: async () => {
      stopped.abort();
      await Promise.all(started.map(({ connection }) => connection.close()));
    },
  };
};
