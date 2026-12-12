import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type Memory = {
  /** Identifies the memory; setting another one with the same name replaces it. */
  readonly name: string;
  readonly text: string;
};

export type Memories = {
  list(): readonly Memory[];
  /** Adds or replaces a memory. Throws if all of them together would get too long for the prompt. */
  set(memory: Memory): Promise<void>;
  /** False if there is no such memory. */
  remove(name: string): Promise<boolean>;
};

/** All memories are part of every request, so their total length is limited: about 2000 tokens. */
export const MAX_TOTAL_CHARS = 8_000;

export const memoriesPath = (dataDir: string): string => join(dataDir, "memory.json");

/** One memory per line, as the agent sees them. */
export const formatMemories = (memories: readonly Memory[]): string =>
  memories.map(({ name, text }) => `- ${name}: ${text}`).join("\n");

/** Opens the memories kept in the file at `path`. */
export const openMemories = async (path: string): Promise<Memories> => {
  const saved = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "[]";
    throw error;
  });
  let memories = JSON.parse(saved) as readonly Memory[];
  await mkdir(dirname(path), { recursive: true });

  let writing: Promise<void> = Promise.resolve();
  /** Changes are applied one at a time, and only count once they are on disk. */
  const update = (change: (current: readonly Memory[]) => readonly Memory[]): Promise<void> => {
    const write = writing.then(async () => {
      const changed = change(memories);
      // Renamed into place, so a crash never leaves a half-written file.
      await writeFile(`${path}.tmp`, JSON.stringify(changed, null, 2));
      await rename(`${path}.tmp`, path);
      memories = changed;
    });
    writing = write.catch(() => {});
    return write;
  };

  return {
    list: () => memories,
    set: ({ name, text }) =>
      update((current) => {
        const changed = [...current.filter((other) => other.name !== name), { name, text }];
        const length = formatMemories(changed).length;
        if (length > MAX_TOTAL_CHARS) {
          throw new Error(
            `Memory full: ${length} of ${MAX_TOTAL_CHARS} characters. Remove, merge or shorten memories first.`,
          );
        }
        return changed;
      }),
    remove: async (name) => {
      let found = false;
      await update((current) => {
        found = current.some((memory) => memory.name === name);
        return current.filter((memory) => memory.name !== name);
      });
      return found;
    },
  };
};
