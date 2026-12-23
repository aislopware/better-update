/**
 * True when running inside the `bun build --compile` single binary: the bundle
 * lives on Bun's virtual filesystem (`/$bunfs/...` on POSIX, `B:\~BUN\...` on
 * Windows) instead of a real path. Under `bun src/index.ts` / `bun dist/…` this
 * is false and `process.execPath` is the bun runtime, not the CLI.
 */
export const isStandaloneBinary = (): boolean =>
  import.meta.filename.includes("$bunfs") || import.meta.filename.includes("~BUN");

/**
 * The command that starts this CLI again with `args`. Inside the compiled single binary
 * `process.execPath` IS the CLI, so no entry file is passed; under `bun src/index.ts`
 * (dev) the entry file has to be repeated.
 */
export const selfCommand = (
  args: readonly string[],
): { readonly command: string; readonly args: readonly string[] } => ({
  command: process.execPath,
  args: isStandaloneBinary() ? args : [...process.argv.slice(1, 2), ...args],
});
