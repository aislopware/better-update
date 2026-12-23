import { parsePagination } from "./pagination";

describe(parsePagination, () => {
  it("defaults to the first page", () => {
    expect(parsePagination({})).toStrictEqual({ page: 1, limit: 20, offset: 0 });
    expect(parsePagination({}, 50)).toStrictEqual({ page: 1, limit: 50, offset: 0 });
  });

  it("lowers a large limit and pages by the lowered one", () => {
    expect(parsePagination({ page: 3, limit: 1_000_000 })).toStrictEqual({
      page: 3,
      limit: 100,
      offset: 200,
    });
    expect(parsePagination({ limit: 1_000_000 }, 20, 500).limit).toBe(500);
  });
});
