import { describe, expect, it } from "vitest";
import { defaultMcpServers, loadMcpConfig } from "./mcp.ts";

describe("loadMcpConfig", () => {
  it("keeps a valid http server", () => {
    const config = loadMcpConfig({ docs: { type: "http", url: "https://example.test/mcp" } });
    expect(Object.keys(config.servers)).toEqual(["docs"]);
  });

  it("drops invalid entries and disabled servers", () => {
    const config = loadMcpConfig({
      broken: { type: "http", url: 42 },
      off: { type: "http", url: "https://example.test/mcp", enabled: false },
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
