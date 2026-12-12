import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { createExa } from "./exa.ts";

type ToolCall = { readonly name: string; readonly arguments: unknown; readonly headers: IncomingHttpHeaders };

/** Exa's MCP server, answering every tool call with `text`. */
const startFakeExa = async (text: string, isError = false) => {
  const calls: ToolCall[] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") return void response.writeHead(405).end();
    let body = "";
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) return void response.writeHead(202).end();
    if (method === "tools/call") calls.push({ ...params, headers: request.headers });
    const result =
      method === "initialize"
        ? {
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "exa", version: "1" },
          }
        : { content: [{ type: "text", text }], isError };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    calls,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    [Symbol.asyncDispose]: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
};

const query = { query: "node 26 release", goal: "the date" };

it("searches without a key", async () => {
  await using server = await startFakeExa("May 2026");
  expect(await createExa(undefined, server.url).search(query, undefined)).toBe("May 2026");
  expect(server.calls).toMatchObject([
    { name: "web_search_exa", arguments: { query: "node 26 release", objective: "the date" } },
  ]);
  expect(server.calls[0]?.headers).not.toHaveProperty("x-api-key");
});

it("sends the key when there is one", async () => {
  await using server = await startFakeExa("May 2026");
  await createExa("secret", server.url).search(query, undefined);
  expect(server.calls[0]?.headers["x-api-key"]).toBe("secret");
});

it("fails when Exa reports an error", async () => {
  await using server = await startFakeExa("rate limit reached", true);
  const exa = createExa(undefined, server.url);
  await expect(exa.search(query, undefined)).rejects.toThrow("rate limit reached");
  await expect(exa.read("https://example.test", 0, undefined)).rejects.toThrow("rate limit reached");
});

it("fails when Exa is down", async () => {
  const server = await startFakeExa("");
  await server[Symbol.asyncDispose]();
  await expect(createExa(undefined, server.url).search(query, undefined)).rejects.toThrow();
});

it("reads a page from an offset and points to web_read for the rest", async () => {
  await using server = await startFakeExa("Text\n[Call web_fetch_exa with this URL and offset=900 to read more.]");
  const page = await createExa(undefined, server.url).read("https://example.test", 500, undefined);
  expect(page).toBe("Text\n[Call web_read with this URL and offset=900 to read more.]");
  expect(server.calls).toMatchObject([
    { name: "web_fetch_exa", arguments: { urls: ["https://example.test"], offset: 500 } },
  ]);
});
