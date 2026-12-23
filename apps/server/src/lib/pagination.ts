/**
 * `limit` above `maxLimit` is lowered, not refused: released CLIs forward any
 * `--limit`. Callers must page by the `limit` returned here, not the one asked for.
 */
export const parsePagination = (
  urlParams: { page?: number | undefined; limit?: number | undefined },
  defaultLimit = 20,
  maxLimit = 100,
) => {
  const page = urlParams.page ?? 1;
  const limit = Math.min(urlParams.limit ?? defaultLimit, maxLimit);
  const offset = (page - 1) * limit;
  return { page, limit, offset };
};
