/**
 * App Store Connect **customer reviews**. Backs the `reviews` command group: list
 * public reviews and post a developer response. Token/CI-safe.
 *
 * Reviews are read over the REST API rather than with apple-utils'
 * `getCustomerReviewsAsync`, whose `limit` is only a page size: it reads every
 * review of the app.
 *
 * A reply publishes publicly and is moderated by Apple (`PENDING_PUBLISH` →
 * `PUBLISHED`); there is no update API, so editing a reply means delete + recreate.
 */
import { toDbNull } from "@better-update/type-guards";
import AppleUtils from "@expo/apple-utils";
import { Effect, Schema } from "effect";

import { wrapConnect } from "../lib/apple-asc-connect";
import { ASC_MAX_PAGE_SIZE, AscPageLinks, AscRelation, collectAscPages } from "../lib/asc-rest";

import type { AppleConnectError } from "../lib/apple-asc-connect";

/** A customer review projected to the fields the CLI surfaces. */
export interface ReviewView {
  readonly id: string;
  readonly rating: number;
  readonly title: string | null;
  readonly reviewerNickname: string;
  readonly territory: string;
  readonly createdDate: string;
  readonly responseState: string | null;
}

const ReviewsPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      attributes: Schema.Struct({
        rating: Schema.Number,
        title: Schema.optional(Schema.NullOr(Schema.String)),
        reviewerNickname: Schema.String,
        territory: Schema.String,
        createdDate: Schema.String,
      }),
      relationships: Schema.optional(Schema.Struct({ response: AscRelation })),
    }),
  ),
  included: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        attributes: Schema.optional(Schema.Struct({ state: Schema.optional(Schema.String) })),
      }),
    ),
  ),
  links: AscPageLinks,
});

/** Project one page, joining each review with the state of its included response. */
const toViews = (page: typeof ReviewsPage.Type): readonly ReviewView[] => {
  const states = new Map((page.included ?? []).map((entry) => [entry.id, entry.attributes?.state]));
  return page.data.map(({ id, attributes, relationships }) => {
    const responseId = relationships?.response?.data?.id;
    return {
      id,
      rating: attributes.rating,
      title: toDbNull(attributes.title),
      reviewerNickname: attributes.reviewerNickname,
      territory: attributes.territory,
      createdDate: attributes.createdDate,
      responseState: responseId === undefined ? null : toDbNull(states.get(responseId)),
    };
  });
};

export interface ListReviewsInput {
  readonly rating: number | undefined;
  readonly territory: string | undefined;
  readonly limit: number;
}

/** List the app's customer reviews, newest first, optionally filtered by rating/territory. */
export const listReviews = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  input: ListReviewsInput,
): Effect.Effect<readonly ReviewView[], AppleConnectError> => {
  const query = new URLSearchParams({
    limit: String(Math.min(input.limit, ASC_MAX_PAGE_SIZE)),
    sort: "-createdDate",
    include: "response",
  });
  if (input.rating !== undefined) {
    query.set("filter[rating]", String(input.rating));
  }
  if (input.territory !== undefined) {
    query.set("filter[territory]", input.territory);
  }
  return collectAscPages({
    ctx,
    step: "apple-list-reviews",
    url: `/v1/apps/${appId}/customerReviews?${query.toString()}`,
    schema: ReviewsPage,
    limit: input.limit,
    rowsOf: toViews,
  });
};

/**
 * Post (or replace) the developer response to a review. The response starts in
 * `PENDING_PUBLISH` and becomes `PUBLISHED` after Apple moderation.
 */
export const replyToReview = (
  ctx: AppleUtils.RequestContext,
  reviewId: string,
  responseBody: string,
) =>
  wrapConnect("apple-reply-review", async () =>
    AppleUtils.CustomerReviewResponse.createAsync(ctx, { responseBody, reviewId }),
  ).pipe(
    Effect.map((response) => ({
      id: response.id,
      reviewId,
      state: response.attributes.state,
    })),
  );
