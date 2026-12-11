import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { RemoteExecutionEnv, sshConnection } from "@earendil-works/pi-env";
import type { SandboxConfig } from "./config.ts";

export type ToolEnv = AsyncDisposable & {
  /** Builds the environment for one tool call. */
  readonly create: (cwd: string | undefined) => ExecutionEnv;
};

/**
 * Where tools run: a pi-env daemon started over SSH as the sandbox user, so tools never share the harness's UID,
 * files or environment.
 */
export const openToolEnv = ({ target, workspace }: SandboxConfig): ToolEnv => {
  // Lazy: connects on the first tool call; a failure is that call's error and the next one retries.
  const { connection } = sshConnection(target);
  return {
    create: (cwd) => new RemoteExecutionEnv({ connection, id: "pi-env:winston-sandbox", cwd: cwd ?? workspace }),
    [Symbol.asyncDispose]: () => connection.close(),
  };
};
