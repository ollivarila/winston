import { expect, it } from "vitest";
import { loadSandboxConfig } from "./config.ts";

const env = { WINSTON_SANDBOX_HOST: "h", WINSTON_WORKSPACE: "/w" };

it("gives tools the agent's time zone", () => {
  expect(loadSandboxConfig("/data", { ...env, TZ: "Europe/Helsinki" }).timeZone).toBe("Europe/Helsinki");
  expect(loadSandboxConfig("/data", env).timeZone).toBeUndefined();
});
