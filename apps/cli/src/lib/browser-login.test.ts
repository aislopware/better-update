import { runInNewContext } from "node:vm";

import { Effect } from "effect";

import {
  BrowserLoginSessionClosedError,
  BrowserLoginTimeoutError,
  CALLBACK_PAGE,
  createBrowserLoginSession,
} from "./browser-login";

describe("callback page script", () => {
  it("posts the token below the path it was served from", async () => {
    const posts: string[] = [];
    const script = CALLBACK_PAGE.slice(
      CALLBACK_PAGE.indexOf("<script>") + "<script>".length,
      CALLBACK_PAGE.indexOf("</script>"),
    );
    runInNewContext(script, {
      URLSearchParams,
      document: { title: "", getElementById: () => null },
      window: {
        location: { hash: "#token=one_time", pathname: "/callback/nonce" },
        history: { replaceState: () => undefined },
      },
      fetch: async (url: string, init: { readonly body: string }) => {
        posts.push(`${url} ${init.body}`);
        return Response.json({ ok: true });
      },
    });
    expect(posts).toStrictEqual(['/callback/nonce/token {"token":"one_time"}']);
  });
});

describe(createBrowserLoginSession, () => {
  it("serves the callback page HTML", async () => {
    const session = createBrowserLoginSession({ timeoutMs: 1000 });

    try {
      const response = await session.handleRequest(
        new Request(`http://127.0.0.1${session.callbackPath}`),
      );
      const html = await response.text();

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(html).toContain("Completing CLI login");
      expect(html).toContain(CALLBACK_PAGE.slice(0, 15));
    } finally {
      session.dispose();
    }
  });

  it("resolves the submitted token", async () => {
    const session = createBrowserLoginSession({ timeoutMs: 1000 });

    try {
      const response = await session.handleRequest(
        new Request(`http://127.0.0.1${session.callbackPath}/token`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "bu_secret_123" }),
        }),
      );

      expect(response.status).toBe(200);
      await expect(Effect.runPromise(session.waitForToken)).resolves.toBe("bu_secret_123");
    } finally {
      session.dispose();
    }
  });

  it("serves only its own unguessable path", async () => {
    const session = createBrowserLoginSession({ timeoutMs: 50 });
    const other = createBrowserLoginSession({ timeoutMs: 50 });
    // What another page in the browser can send without a preflight.
    const crossSitePost = {
      method: "POST",
      headers: { "content-type": "text/plain", origin: "https://other.example.com" },
      body: JSON.stringify({ token: "foreign_token" }),
    };

    try {
      expect(session.callbackPath).not.toBe(other.callbackPath);
      const responses = await Promise.all(
        ["/callback/token", `${other.callbackPath}/token`].map(async (requestPath) =>
          session.handleRequest(new Request(`http://127.0.0.1${requestPath}`, crossSitePost)),
        ),
      );
      expect(responses.map((response) => response.status)).toStrictEqual([404, 404]);
      const page = await session.handleRequest(new Request("http://127.0.0.1/callback"));
      expect(page.status).toBe(404);

      const error = await Effect.runPromise(Effect.flip(session.waitForToken));
      expect(error).toBeInstanceOf(BrowserLoginTimeoutError);
    } finally {
      session.dispose();
      other.dispose();
    }
  });

  it("rejects invalid callback payloads", async () => {
    const session = createBrowserLoginSession({ timeoutMs: 50 });

    try {
      const response = await session.handleRequest(
        new Request(`http://127.0.0.1${session.callbackPath}/token`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "" }),
        }),
      );

      expect(response.status).toBe(400);
      const error = await Effect.runPromise(Effect.flip(session.waitForToken));
      expect(error).toBeInstanceOf(BrowserLoginTimeoutError);
      expect(error._tag).toBe("BrowserLoginTimeoutError");
    } finally {
      session.dispose();
    }
  });

  it("times out when no token arrives", async () => {
    const session = createBrowserLoginSession({ timeoutMs: 20 });

    try {
      const error = await Effect.runPromise(Effect.flip(session.waitForToken));
      expect(error).toBeInstanceOf(BrowserLoginTimeoutError);
      expect(error._tag).toBe("BrowserLoginTimeoutError");
    } finally {
      session.dispose();
    }
  });

  it("fails with a tagged error when the session is disposed", async () => {
    const session = createBrowserLoginSession({ timeoutMs: 1000 });

    session.dispose();

    const error = await Effect.runPromise(Effect.flip(session.waitForToken));
    expect(error).toBeInstanceOf(BrowserLoginSessionClosedError);
    expect(error._tag).toBe("BrowserLoginSessionClosedError");
  });
});
