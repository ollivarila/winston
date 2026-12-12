import { contentText } from "@earendil-works/pi-ai";
import { McpClient, StreamableHttpTransport, toLlmContent } from "@earendil-works/pi-mcp";
import type { WebSearchProvider } from "./extension.ts";

const SERVER_URL = "https://mcp.exa.ai/mcp";
const TIMEOUT_MS = 30_000;

/** Exa through its hosted MCP server, which, unlike its plain API, also works without a key, at a low rate limit. */
export const createExa = (apiKey: string | undefined): WebSearchProvider => {
  /** Connects for each call: calls are rare, and this leaves no session to keep alive. */
  const call = async (tool: string, args: Record<string, unknown>, signal: AbortSignal | undefined) => {
    const client = new McpClient({ name: "winston", version: "0.0.0", requestTimeoutMs: TIMEOUT_MS });
    try {
      await client.connect(
        new StreamableHttpTransport({ url: SERVER_URL, ...(apiKey && { headers: { "x-api-key": apiKey } }) }),
      );
      const result = await client.callTool(tool, args, signal ? { signal } : {});
      const text = contentText(toLlmContent(result));
      // MCP reports a failure, e.g. a reached rate limit, inside the result.
      if (result.isError) throw new Error(`Exa: ${text}`);
      return text;
    } finally {
      await client.close().catch(() => undefined);
    }
  };

  return {
    search: ({ query, goal }, signal) => call("web_search_exa", { query, objective: goal }, signal),
    read: async (url, offset, signal) => {
      const page = await call("web_fetch_exa", { urls: [url], offset }, signal);
      // The note at the end of a long page names Exa's tool, which the agent does not have.
      return page.replace("Call web_fetch_exa with this URL", "Call web_read with this URL");
    },
  };
};
