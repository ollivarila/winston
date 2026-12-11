import { defineExtension, GenerationTask, hook, type Report, ToolTask } from "@earendil-works/pi-durable";
import { log } from "../../shared/log.ts";

/** Logs every model response and tool result. Hooks only observe; they never change what the agent sees. */
export const createObservabilityExtension = () => {
  // In memory: a call cut off by a restart logs no duration.
  const toolStarts = new Map<string, number>();
  return defineExtension({
    name: "observability",
    hooks: [
      hook(GenerationTask, {
        afterResponse: (message, api) => {
          const { usage } = message;
          log[message.stopReason === "error" ? "error" : "info"]("model.response", {
            conversation: api.conversationId,
            model: `${message.provider}/${message.model}`,
            stopReason: message.stopReason,
            toolCalls: message.content.filter((part) => part.type === "toolCall").length,
            inputTokens: usage.input,
            outputTokens: usage.output,
            cacheReadTokens: usage.cacheRead,
            costUsd: usage.cost.total,
            error: message.errorMessage,
          });
        },
      }),
      hook(ToolTask, {
        beforeTool: (call) => {
          // Runs again on every wake of a parked call; keep the first start.
          if (!toolStarts.has(call.id)) toolStarts.set(call.id, Date.now());
          return undefined;
        },
        afterTool: (call, result, api) => {
          const start = toolStarts.get(call.id);
          toolStarts.delete(call.id);
          log[result.isError ? "warn" : "info"]("tool.result", {
            conversation: api.conversationId,
            tool: call.name,
            callId: call.id,
            nested: call.parent !== undefined,
            ok: !result.isError,
            durationMs: start === undefined ? undefined : Date.now() - start,
            codes: result.diagnostics?.flatMap((diagnostic) => (diagnostic.code ? [diagnostic.code] : [])),
          });
          return undefined;
        },
      }),
    ],
  });
};

/** `HarnessOptions.onReport`: failures inside the harness that no caller sees. */
export const logReport = ({ error, ...info }: Report): void => {
  log[info.kind === "storage_failed" || info.kind === "task_faulted" ? "error" : "warn"]("harness.report", {
    ...info,
    error,
  });
};
