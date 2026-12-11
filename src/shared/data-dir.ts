import { resolve } from "node:path";

/** Where winston keeps its state: SQLite storage, SSH keys. */
export const loadDataDir = (env: NodeJS.ProcessEnv = process.env): string => resolve(env.WINSTON_DATA_DIR ?? "data");
