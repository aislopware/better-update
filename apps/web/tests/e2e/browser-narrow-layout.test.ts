import type { BrowserContext, Page } from "playwright";

import {
  createSharedBrowserRuntime,
  E2E_DEFAULT_TIMEOUT_MS,
  loginViaUI,
  shortId,
  uniqueEmail,
  waitForOnboarded,
} from "../helpers/browser-helpers";
import { setupE2EDashboard } from "../helpers/e2e-dashboard";
import { seedUserOrgProject } from "../helpers/web-seeder";

// A long name must not make the page wider than the screen: everything on it,
// the header with the account menu included, then scrolls sideways. jsdom has no
// layout, so this needs a real browser.

const dashboard = setupE2EDashboard();
const runtime = createSharedBrowserRuntime();

const suffix = shortId();
const ownerEmail = uniqueEmail("narrow-layout");
const slug = `narrow-${suffix}`;
const oneWordSlug = `narrow-one-word-${suffix}`;
const longName = (prefix: string) =>
  `${prefix}-checkout-flow-for-subscriptions-on-android-tablets-xx`;

let context: BrowserContext;
let page: Page;
let shortChannelId = "";
let longChannelId = "";

const seedRollout = async (
  owner: { readonly cookies: string; readonly projectId: string },
  names: { readonly channel: string; readonly from: string; readonly to: string },
): Promise<string> => {
  const create = async (path: string, body: object, status: number): Promise<string> => {
    const response = await dashboard.post(path, body, { cookie: owner.cookies });
    expect(response.status).toBe(status);
    const { id } = (await response.json()) as { id: string };
    return id;
  };
  const { projectId } = owner;
  const branchId = await create("/api/branches", { projectId, name: names.from }, 201);
  const newBranchId = await create("/api/branches", { projectId, name: names.to }, 201);
  const channelId = await create(
    "/api/channels",
    { projectId, name: names.channel, branchId },
    201,
  );
  await create(`/api/channels/${channelId}/rollout`, { newBranchId, percentage: 25 }, 200);
  await dashboard.seedSql(`
INSERT INTO "updates" (
  "id", "branch_id", "runtime_version", "platform", "message", "metadata_json",
  "group_id", "rollout_percentage", "is_rollback", "created_at"
)
VALUES (
  '${crypto.randomUUID()}', '${branchId}', '1.0.0', 'ios', 'Fix the checkout button', '{}',
  '${crypto.randomUUID()}', 100, 0, '2024-01-12T00:00:00Z'
);
`);
  return channelId;
};

// A page still settling after its text shows can be too wide for a moment.
const SETTLED = { timeout: 5000 };

const overflowAt = async (width: number): Promise<number> => {
  await page.setViewportSize({ width, height: 800 });
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
};

beforeAll(async () => {
  await runtime.setup();

  const owner = await seedUserOrgProject({
    dashboard,
    name: `Narrow ${suffix}`,
    email: ownerEmail,
    orgName: `Narrow Org ${suffix}`,
    orgSlug: `narrow-${suffix}`,
    projectName: "Example Field Service Companion for Android and iOS Tablets",
    slug,
  });
  // Its runtime version is not the one the updates below have, so the builds page
  // warns that they reach nobody.
  await dashboard.seedSql(`
INSERT INTO "builds" (
  "id", "project_id", "platform", "profile", "distribution", "runtime_version",
  "app_version", "build_number", "bundle_id", "metadata_json", "created_at"
)
VALUES (
  '${crypto.randomUUID()}', '${owner.projectId}', 'ios', 'production', 'ad-hoc', '2.0.0',
  '2.0.0', '1', 'com.example.narrow', '{}', '2024-01-10T00:00:00Z'
);
`);
  const oneWord = await dashboard.post(
    "/api/projects",
    { name: longName("app").replaceAll("-", "_"), slug: oneWordSlug },
    { cookie: owner.cookies },
  );
  expect(oneWord.status).toBe(201);
  shortChannelId = await seedRollout(owner, { channel: "stable", from: "live", to: "beta" });
  longChannelId = await seedRollout(owner, {
    channel: longName("chan"),
    from: longName("from"),
    to: longName("into"),
  });

  context = await runtime.getBrowser().newContext();
  page = await context.newPage();
  page.setDefaultTimeout(E2E_DEFAULT_TIMEOUT_MS);
  await loginViaUI(page, dashboard.getBaseUrl(), { email: ownerEmail });
  await waitForOnboarded(page);
});

afterAll(async () => {
  await context.close();
  await runtime.teardown();
});

describe("narrow layout (browser)", () => {
  it("keeps a long project name inside the header", async () => {
    await page.goto(`${dashboard.getBaseUrl()}/projects/${slug}/settings`);
    await page.getByRole("heading", { name: "Project settings" }).waitFor();

    await expect.poll(async () => overflowAt(320), SETTLED).toBeLessThanOrEqual(0);
    await expect.poll(async () => overflowAt(375), SETTLED).toBeLessThanOrEqual(0);
  });

  it("breaks a project name that is one long word in the title of its page", async () => {
    await page.goto(`${dashboard.getBaseUrl()}/projects/${oneWordSlug}`);
    await page.getByRole("heading", { level: 1 }).waitFor();

    await expect.poll(async () => overflowAt(320), SETTLED).toBeLessThanOrEqual(0);
    await expect.poll(async () => overflowAt(1280), SETTLED).toBeLessThanOrEqual(0);
  });

  it("keeps a channel that is rolling out inside the screen, whatever its names", async () => {
    await page.goto(`${dashboard.getBaseUrl()}/projects/${slug}/channels/${shortChannelId}`);
    await page.getByText("Fix the checkout button").waitFor();
    await expect.poll(async () => overflowAt(320), SETTLED).toBeLessThanOrEqual(0);

    await page.goto(`${dashboard.getBaseUrl()}/projects/${slug}/channels/${longChannelId}`);
    await page.getByText("Fix the checkout button").waitFor();
    await expect.poll(async () => overflowAt(320), SETTLED).toBeLessThanOrEqual(0);
    await expect.poll(async () => overflowAt(768), SETTLED).toBeLessThanOrEqual(0);
  });

  it("keeps the warning about missing builds inside the screen", async () => {
    await page.goto(`${dashboard.getBaseUrl()}/projects/${slug}/builds`);
    await page.getByText("Missing matching builds").waitFor();

    await expect.poll(async () => overflowAt(320), SETTLED).toBeLessThanOrEqual(0);
    await expect.poll(async () => overflowAt(375), SETTLED).toBeLessThanOrEqual(0);
  });
});
