import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createLogsExtension } from "./extension.ts";

const OWN = '{syslog_identifier="winston"}';

let loki: Server;
let asked: URL[];
let answer: { status: number; body: string };

beforeEach(async () => {
  asked = [];
  answer = { status: 200, body: "" };
  loki = createServer((req, res) => {
    asked.push(new URL(req.url ?? "/", "http://loki"));
    res.writeHead(answer.status).end(answer.body);
  });
  await once(loki.listen(0, "127.0.0.1"), "listening");
});
afterEach(() => {
  loki.closeAllConnections();
  loki.close();
});

const found = (resultType: string, result: unknown[]) => {
  answer = { status: 200, body: JSON.stringify({ status: "success", data: { resultType, result } }) };
};

/** Calls `logs_query` as the model would. */
const query = async (params: { query: string; since?: string; limit?: number }): Promise<string> => {
  const url = `http://127.0.0.1:${(loki.address() as AddressInfo).port}`;
  const [tool] = createLogsExtension({ url }).tools ?? [];
  const { output } = (await tool?.execute(params as never, {} as never, {} as never)) ?? {};
  return String((output?.[0] as { text: string } | undefined)?.text);
};

it("reads lines newest first, across the streams Loki splits them into", async () => {
  found("streams", [
    {
      values: [
        ["1797163200000000000", "oldest"],
        ["1797163202000000000", "newest"],
      ],
    },
    { values: [["1797163201000000000", "middle"]] },
  ]);

  expect(await query({ query: '$logs | json | level="error"', since: "6h", limit: 10 })).toBe(
    ["2026-12-13T12:00:02.000Z newest", "2026-12-13T12:00:01.000Z middle", "2026-12-13T12:00:00.000Z oldest"].join(
      "\n",
    ),
  );
  expect(asked[0]?.pathname).toBe("/loki/api/v1/query_range");
  expect(Object.fromEntries(asked[0]?.searchParams ?? [])).toEqual({
    query: `${OWN} | json | level="error"`,
    since: "6h",
    limit: "10",
  });
});

it("gives numbers with their labels, largest first", async () => {
  found("vector", [
    { metric: { tool: "read" }, value: [1797163200, "2"] },
    { metric: { tool: "bash" }, value: [1797163200, "10"] },
  ]);

  expect(await query({ query: "sum by (tool) (count_over_time($logs | json [24h]))" })).toBe(
    "tool=bash 10\ntool=read 2",
  );
  expect(asked[0]?.pathname).toBe("/loki/api/v1/query");
  expect(asked[0]?.searchParams.get("query")).toBe(`sum by (tool) (count_over_time(${OWN} | json [24h]))`);
});

it.each([
  ['{host="zeus"}'],
  ['$logs or {host="zeus"}'],
  ['sum(count_over_time($logs [1h])) + sum(count_over_time({host="zeus"}[1h]))'],
  ['$logs # `\n or {host="zeus"} # `'],
  ['$logs // "\n or {host="zeus"} // "'],
  ['$logs /* " */ or {host="zeus"} /* " */'],
  ['$logs |= "unclosed {host='],
  ["$logs |= 'x'"],
  ["vector(1)"],
])("refuses what could reach the logs of others: %s", async (attempt) => {
  found("streams", []);

  await expect(query({ query: attempt })).rejects.toThrow("$logs");
  expect(asked).toEqual([]);
});

it("leaves strings alone, whatever is in them", async () => {
  found("streams", []);
  const strings = '|= "{\\"level\\": $logs # //" |~ `"\\d+{2}` / 2';

  expect(await query({ query: `$logs ${strings}` })).toBe("Nothing found.");
  expect(asked[0]?.searchParams.get("query")).toBe(`${OWN} ${strings}`);
});

it("says when lines were left out, so a part is not taken for all", async () => {
  found("streams", [
    {
      values: [
        ["1797163202000000000", "b"],
        ["1797163201000000000", "a"],
      ],
    },
  ]);
  expect(await query({ query: "$logs", limit: 2 })).toContain("Limit of 2 lines reached");

  found("streams", [{ values: [["1797163202000000000", "x".repeat(100_000)]] }]);
  const long = await query({ query: "$logs" });
  expect(long.length).toBeLessThan(31_000);
  expect(long).toContain("Cut off");
});

it("passes on why Loki refused a query, so it can be fixed", async () => {
  answer = { status: 400, body: "parse error at line 1, col 38: syntax error" };

  await expect(query({ query: "$logs | jsonx" })).rejects.toThrow("400 parse error at line 1, col 38");
});
