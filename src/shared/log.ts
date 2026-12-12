export const log = {
  info: (event: string, fields?: Fields) => write("info", event, fields),
  warn: (event: string, fields?: Fields) => write("warn", event, fields),
  error: (event: string, fields?: Fields) => write("error", event, fields),
};

type Fields = Record<string, unknown>;

/** One JSON line per event, so Loki can filter and aggregate fields with `| json`. */
const write = (level: Level, event: string, fields: Fields = {}): void => {
  const { error, ...rest } = fields;
  const line = JSON.stringify({ level, event, ...rest, ...(error === undefined ? {} : errorFields(error)) });
  (level === "info" ? console.log : console.error)(line);
};

type Level = "info" | "warn" | "error";

const errorFields = (error: unknown): Fields =>
  error instanceof Error ? { error: error.message, stack: error.stack } : { error: String(error) };
