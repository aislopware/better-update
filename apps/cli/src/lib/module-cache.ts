import nodePath from "node:path";

/**
 * `@expo/config` evaluates a dynamic config through `require`, which caches it
 * and every module it imports: `process.env` reads and the content of a required
 * `app.json` stay as they were at the first load. Each evaluation therefore takes
 * the project modules it loaded back out of the cache.
 */
export const loadedModules = (): ReadonlySet<string> => new Set(Object.keys(require.cache));

/**
 * Forget the project modules loaded since `loaded` was taken. The keys are
 * compared because neither the path (a symlinked root is cached by its real path)
 * nor the entry module's `children` (empty under Bun) finds all of them. Packages
 * stay cached: they do not change while the CLI runs.
 */
export const evictModulesLoadedSince = (loaded: ReadonlySet<string>): void => {
  for (const file of Object.keys(require.cache)) {
    if (!loaded.has(file) && !file.split(nodePath.sep).includes("node_modules")) {
      // eslint-disable-next-line typescript/no-dynamic-delete -- the module cache is keyed by file path
      delete require.cache[file];
    }
  }
};
