/**
 * A `fetch` that frames a streamed body with `Content-Length`. Without the
 * header a stream goes out chunked, which S3-compatible stores such as R2
 * refuse with 411, and Effect's fetch client removes the header before it calls
 * `fetch`: provide this one as `FetchHttpClient.Fetch` to put it back.
 */
export const fetchWithContentLength = (byteSize: number): typeof globalThis.fetch =>
  Object.assign(
    async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.set("content-length", String(byteSize));
      return globalThis.fetch(input, { ...init, headers });
    },
    { preconnect: globalThis.fetch.preconnect },
  );
