import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";

import { Forbidden } from "../auth/errors";
import { NotFound } from "../auth/ownership";
import {
  ResolveBuildCredentialsBody,
  ResolveBuildCredentialsResult,
} from "../domain/build-credentials";
import { BadRequest, Conflict } from "../domain/errors";

const projectIdParam = { projectId: Schema.String };

export const BuildCredentialsGroup = HttpApiGroup.make("buildCredentials")
  .add(
    HttpApiEndpoint.post("resolve", "/api/projects/:projectId/build-credentials/resolve", {
      params: { ...projectIdParam },
      payload: ResolveBuildCredentialsBody,
      success: ResolveBuildCredentialsResult,
      error: [NotFound, BadRequest, Forbidden, Conflict],
    }).annotateMerge(
      OpenApi.annotations({
        title: "Resolve build credentials",
        description:
          "Return the encrypted signing envelopes for a project build, plus the provisioning profile on iOS; the client decrypts locally. `profileStale` says the registered device roster changed since the profile was generated: the server never contacts Apple, the CLI regenerates the profile.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "Build Credentials",
      description: "Resolve the encrypted signing assets a CLI build run needs",
    }),
  );
