import { contentText } from "@earendil-works/pi-ai";
import {
  type ConversationId,
  configure,
  type Cursor,
  defineExtension,
  defineSignal,
  defineTask,
  defineTool,
  type EntryRecord,
  section,
  SubmissionSettled,
  type TaskId,
  type Tx,
} from "@earendil-works/pi-durable";
import { int, obj, str } from "@earendil-works/pi-schema";
import { log } from "../../shared/log.ts";

const SUBAGENT = "winston.subagent";
const MESSAGE = "winston.subagent-message";
const SETTLED = SubmissionSettled.key("settled");
const Stop = defineSignal({ name: "winston.subagent-stop", version: 1, schema: obj({}) });
const STOP = Stop.key("stop");

/** Idle subagents shown by `subagent_list`; older ones can still be messaged by id. */
const MAX_IDLE_LISTED = 10;

const CHILD_INSTRUCTIONS = `You are a subagent of Winston, a personal agent. Your messages come from the main agent; one that arrives while you work adds to or corrects your task.

Your final reply of a turn goes to the main agent, the only thing it sees of your work. Extreme terse: outcome, exact links, paths and numbers, open problems. No logs, no file dumps. Decide small things yourself. If you cannot go on without an answer, end your turn with the question: the answer comes as your next message.

Other agents work in the same workspace at the same time. Change code only in your own git worktree on your own branch, never in the shared clone; remove the worktree once pushed.`;

const ROOT_PROMPT = `Subagents keep your context small and you free for new events. Give them work that takes more than a few tool calls: code changes, research, long logs. Do quick things yourself. Independent tasks: start several at once; dependent ones: one after another.

A subagent sees nothing of this conversation and cannot write to Discord or schedule jobs. After starting or messaging one, end your turn, do not wait or poll. What it says arrives as a subagent.reply event, a report or a question, or as subagent.failed; passing the outcome on is up to you. cutOff in a reply: the end is missing, ask for the rest.

Use subagent_send to answer its question, to correct it while it works, or for follow-up work it has the context for, e.g. review comments on its PR. Do not reply just to acknowledge.`;

const SUBAGENT_ID = "Id from subagent_start, subagent_list or a subagent event";

/**
 * One message to a subagent, from its delivery until what the subagent said to it is passed on to the root. A message
 * to a working subagent joins the running work, so several messages can end in one reply.
 */
const Message = defineTask<MessageInput, MessageState, null>({
  name: MESSAGE,
  version: 1,
  initial: () => ({ phase: "submit" }),
  phases: {
    submit: async (task, runtime, context) => {
      const { child, message } = task.input;
      const conversation = await runtime.conversation(child, context);
      if (!conversation) throw new Error(`Subagent conversation ${child} is missing`);
      const { model, cwd } = await runtime.agent(context);
      await runtime.commit(async (tx) => {
        // The subagent's copy of these dates from its start; the root's follow the config.
        await configure(tx, child, { model: model ?? null, cwd: cwd ?? null });
        await conversation.admit(tx, {
          type: "input",
          content: message,
          whenBusy: "steer",
          notify: { taskId: task.id, key: SETTLED.key },
        });
        return { status: "sleeping", signals: [SETTLED], checkpoint: { phase: "report" } };
      }, context);
    },
    report: async (task, runtime, context) => {
      const { name, child } = task.input;
      const signal = await runtime.readSignal(SubmissionSettled, SETTLED.key, context);
      if (signal?.kind !== "value") throw new Error("Subagent message woke without a result");
      const settled = signal.value;
      const parent = await runtime.conversation(runtime.conversationId, context);
      if (!parent) throw new Error("The subagent's parent conversation is missing");
      const failed = settled.status !== "done";
      // One commit, so the report arrives exactly once.
      await runtime.commit(async (tx) => {
        const data = failed
          ? { reason: settled.reason, detail: settled.detail }
          : replyOf(settled.answer === undefined ? undefined : await tx.entry(settled.answer));
        const type = failed ? "subagent.failed" : "subagent.reply";
        // Messages that ended in the same reply give one report.
        const end = settled.answer ?? `failed:${task.id}`;
        await parent.admit(tx, {
          type: "input",
          requestId: `subagent-report:${child}:${end}`,
          content: `<event source="subagent" type="${type}" id="${task.owner}" name="${name}" time="${new Date(runtime.now()).toISOString()}">\n${eventBody(data)}\n</event>`,
        });
        return { status: "terminal", outcome: { status: "completed", result: null } };
      }, context);
      const fields = { subagent: task.owner, name, conversation: child };
      if (failed) log.error("subagent.failed", { ...fields, reason: settled.reason, detail: settled.detail });
      else log.info("subagent.reply", fields);
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/** One subagent, asleep until stopped. It owns the conversation and its messages, so stopping it ends those too. */
const Subagent = defineTask<SubagentInput, SubagentState, null>({
  name: SUBAGENT,
  version: 1,
  initial: () => ({ phase: "start" }),
  phases: {
    start: async (task, runtime, context) => {
      const { name, task: message } = task.input;
      await runtime.commit(async (tx) => {
        const ownership = { kind: "task", taskId: task.id } as const;
        const { id: child } = await tx.createConversation({ ownership });
        await configure(tx, child, {
          extensions: null,
          instructions: CHILD_INSTRUCTIONS,
        });
        await tx.createTask(Message, { name, child, message }, { ownership });
        return { status: "sleeping", signals: [STOP], checkpoint: { phase: "stop", child } };
      }, context);
      log.info("subagent.started", { subagent: task.id, name });
    },
    stop: async (task, runtime, context) => {
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
      log.info("subagent.stopped", { subagent: task.id, name: task.input.name });
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/**
 * Lets the root conversation hand work to subagents that run in the background, each in a conversation of its own with
 * the root's model and the extensions all conversations share.
 */
export const SubagentExtension = defineExtension({
  name: "subagent",
  tasks: [Subagent, Message],
  tools: [
    defineTool({
      name: "subagent_start",
      description: "Start a subagent on a task in the background. Returns at once; its reply arrives as an event.",
      parameters: obj({
        name: str({ pattern: "^[a-z0-9-]{1,50}$", description: "Short kebab-case name, e.g. fix-login-test" }),
        task: str({
          minLength: 1,
          description:
            "What to do and what to report. Self-contained: include the repo, links, constraints and everything else it needs from this conversation.",
        }),
      }),
      // The key makes a rerun find the same subagent.
      replay: "safe",
      execute: async ({ name, task }, api, context) => {
        const id = await api.createTask(
          Subagent,
          { name, task },
          // In the background: the root conversation is free meanwhile.
          { ownership: { kind: "conversation" }, background: true, key: "subagent" },
          context,
        );
        return text(`Started ${name}, id ${id}`);
      },
    }),
    defineTool({
      name: "subagent_send",
      description:
        "Send a message to a subagent. A working one gets it at its next step, an idle one starts again with its context. Its reply arrives as an event.",
      parameters: obj({ id: int({ description: SUBAGENT_ID }), message: str({ minLength: 1 }) }),
      // The key makes a rerun find the same message.
      replay: "safe",
      execute: async ({ id, message }, api, context) => {
        const subagent = await api.commit((tx) => findSubagent(tx, id), context);
        if (!subagent)
          return { ...text(`Subagent ${id} is not up: wrong id, stopped, or just started`), isError: true };
        await api.createTask(
          Message,
          { name: subagent.name, child: subagent.child, message },
          { ownership: { kind: "task", taskId: subagent.id }, key: "message" },
          context,
        );
        return text(`Sent to ${subagent.name}`);
      },
    }),
    defineTool({
      name: "subagent_list",
      description: "List your subagents: the working ones and the newest idle ones.",
      parameters: obj({}),
      replay: "safe",
      execute: async (_args, api, context) => {
        const { subagents, messages } = await api.commit(
          async (tx) => ({ subagents: await liveTasks(tx, SUBAGENT), messages: await liveTasks(tx, MESSAGE) }),
          context,
        );
        const messaged = new Set(messages.map(({ owner }) => owner));
        // One that is starting has no message yet.
        const isWorking = ({ id, state }: (typeof subagents)[number]) =>
          messaged.has(id) || (state.checkpoint as SubagentState | undefined)?.phase === "start";
        const line = (state: string) => (subagent: (typeof subagents)[number]) => {
          const { name, task } = subagent.input as SubagentInput;
          return `${subagent.id} ${name} (${state}): ${task.length > 200 ? `${task.slice(0, 200)}…` : task}`;
        };
        const idle = subagents.filter((subagent) => !isWorking(subagent)).slice(0, MAX_IDLE_LISTED);
        const lines = [...subagents.filter(isWorking).map(line("working")), ...idle.map(line("idle"))];
        return text(lines.join("\n") || "No subagents");
      },
    }),
    defineTool({
      name: "subagent_stop",
      description: "Stop a subagent for good, dropping its work. To correct it instead, use subagent_send.",
      parameters: obj({ id: int({ description: SUBAGENT_ID }) }),
      replay: "safe",
      execute: async ({ id }, api, context) => {
        const stopped = await api.commit(async (tx) => {
          const subagent = await findSubagent(tx, id);
          if (subagent) await tx.signal(subagent.id, Stop, STOP.key, {});
          return subagent !== undefined;
        }, context);
        return text(stopped ? `Stopping ${id}` : `Subagent ${id} is not up: wrong id, stopped, or just started`);
      },
    }),
  ],
  sections: [section("subagents", () => ROOT_PROMPT)],
});

type MessageInput = { name: string; child: ConversationId; message: string };

type MessageState = { phase: "submit" } | { phase: "report" };

/** What a subagent said at the end of its turn, and whether the model's output limit cut it short. */
const replyOf = (entry: EntryRecord | undefined) => {
  const answers = (entry?.model ?? []).filter((message) => message.role === "assistant");
  return {
    reply: answers
      .map(({ content }) => contentText(content))
      .join("\n")
      .trim(),
    ...(answers.some(({ stopReason }) => stopReason === "length") && { cutOff: true }),
  };
};

/** JSON without `<`, so text a subagent quotes cannot end the event or pass for another one. */
const eventBody = (data: object): string => JSON.stringify(data, null, 2).replaceAll("<", "\\u003c");

type SubagentInput = { name: string; task: string };

type SubagentState = { phase: "start" } | { phase: "stop"; child: ConversationId };

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

/** A subagent that is up and not stopped. */
const findSubagent = async (tx: Tx, id: number) => {
  const task = await tx.task(id as TaskId);
  if (task?.kind !== SUBAGENT || task.state.status !== "sleeping") return undefined;
  const { name } = task.input as SubagentInput;
  const { child } = task.state.checkpoint as Extract<SubagentState, { phase: "stop" }>;
  return { id: task.id, name, child };
};

/** All tasks of one kind that have not ended, newest first. Only the root conversation has any. */
const liveTasks = async (tx: Tx, kind: string) => {
  const tasks: Awaited<ReturnType<Tx["scanTasks"]>>["items"][number][] = [];
  // By status, so the scan skips the ended ones, which only grow in number.
  for (const status of ["pending", "running", "sleeping"] as const) {
    let cursor: Cursor | undefined;
    do {
      const page = await tx.scanTasks({ kind, status }, 100, cursor);
      tasks.push(...page.items);
      cursor = page.next;
    } while (cursor !== undefined);
  }
  return tasks.toSorted((a, b) => b.id - a.id);
};
