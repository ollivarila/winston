import type { Message } from "@earendil-works/pi-ai";
import { estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";

/** What fills the model context, in estimated tokens. Tool definitions are counted apart from the system prompt. */
export const contextComposition = (messages: readonly Message[]) => {
  const tokens = { system: 0, tools: 0, user: 0, assistant: 0, toolResult: 0 };
  for (const message of messages) {
    const total = estimateMessageTokens(message);
    if (message.role !== "system") {
      tokens[message.role] += total;
      continue;
    }
    const { toolsAdded: _added, toolsRemoved: _removed, ...prompt } = message;
    const system = estimateMessageTokens(prompt);
    tokens.system += system;
    tokens.tools += total - system;
  }
  return {
    messages: messages.length,
    systemTokens: tokens.system,
    toolDefinitionTokens: tokens.tools,
    userTokens: tokens.user,
    assistantTokens: tokens.assistant,
    toolResultTokens: tokens.toolResult,
  };
};
