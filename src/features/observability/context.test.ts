import type { Message } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { contextComposition } from "./context.ts";

const system: Message = { role: "system", content: "Be terse.", timestamp: 0 };

it("counts tool definitions apart from the system prompt", () => {
  const tool = { name: "bash", description: "Run a command", parameters: { type: "object" } };
  const bare = contextComposition([system]);
  const withTools = contextComposition([{ ...system, toolsAdded: [tool] }]);

  expect(bare.toolDefinitionTokens).toBe(0);
  expect(withTools.toolDefinitionTokens).toBeGreaterThan(0);
  expect(withTools.systemTokens).toBe(bare.systemTokens);
});

it("attributes messages to their role", () => {
  const result = contextComposition([
    system,
    { role: "user", content: "x".repeat(350), timestamp: 1 },
    {
      role: "toolResult",
      toolCallId: "1",
      toolName: "bash",
      content: [{ type: "text", text: "y".repeat(700) }],
      isError: false,
      timestamp: 2,
    },
  ]);

  expect(result).toMatchObject({ messages: 3, userTokens: 100, toolResultTokens: 200, assistantTokens: 0 });
});
