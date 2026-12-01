import { Effect } from "effect";

import {
  cloudflareCtx,
  cloudflareEnv,
  cloudflareRequest,
  makeD1Session,
  makeReplicaD1Session,
  provideCloudflareRequestContext,
} from "./context";

describe("cloudflare request context", () => {
  it("provideCloudflareRequestContext stores env and ctx", () => {
    const mockEnv = { DB: { withSession: () => ({}) }, SESSION_KV: {} } as unknown as Env;
    const mockCtx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    const mockRequest = new Request("https://example.com/manifest/test");

    expect(
      Effect.runSync(provideCloudflareRequestContext(cloudflareEnv, mockEnv, mockCtx, mockRequest)),
    ).toBe(mockEnv);
    expect(
      Effect.runSync(provideCloudflareRequestContext(cloudflareCtx, mockEnv, mockCtx, mockRequest)),
    ).toBe(mockCtx);
    expect(
      Effect.runSync(
        provideCloudflareRequestContext(cloudflareRequest, mockEnv, mockCtx, mockRequest),
      ),
    ).toBe(mockRequest);
  });
});

describe("D1 session constraints", () => {
  const recordingEnv = () => {
    const constraints: string[] = [];
    const env = {
      DB: {
        withSession: (constraint: string) => {
          constraints.push(constraint);
          return {};
        },
      },
    } as unknown as Env;
    return { env, constraints };
  };

  it("starts sessions on the primary by default, so a request sees earlier requests' writes", () => {
    const { env, constraints } = recordingEnv();
    makeD1Session(env);
    expect(constraints).toStrictEqual(["first-primary"]);
  });

  it("resumes from a client bookmark when one is given", () => {
    const { env, constraints } = recordingEnv();
    makeD1Session(env, "bookmark-123");
    expect(constraints).toStrictEqual(["bookmark-123"]);
  });

  it("lets only the lag-tolerant device routes start on a replica", () => {
    const { env, constraints } = recordingEnv();
    makeReplicaD1Session(env);
    expect(constraints).toStrictEqual(["first-unconstrained"]);
  });
});
