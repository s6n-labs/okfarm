import { describe, expect, test } from "vite-plus/test";
import pullRequestOpened from "../test/fixtures/pull_request.opened.json" with { type: "json" };
import { createFakeGitHub, createTestContext, pullRequest } from "../test/fake-github.ts";
import { createWebhookHandler, verifySignature } from "./webhook.ts";

const SECRET = "It's a Secret to Everybody";
const PAYLOAD = "Hello, World!";
/** The vector from GitHub's own documentation on validating a delivery. */
const SIGNATURE = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

describe("verifySignature", () => {
  test("accepts the documented vector", async () => {
    expect(await verifySignature(SECRET, PAYLOAD, SIGNATURE)).toBe(true);
  });

  test("rejects a tag for another payload", async () => {
    expect(await verifySignature(SECRET, "Hello, World?", SIGNATURE)).toBe(false);
  });

  test("rejects a tag under another secret", async () => {
    expect(await verifySignature("another secret", PAYLOAD, SIGNATURE)).toBe(false);
  });

  test("rejects a missing or malformed header", async () => {
    expect(await verifySignature(SECRET, PAYLOAD, null)).toBe(false);
    expect(await verifySignature(SECRET, PAYLOAD, "sha1=abc")).toBe(false);
    expect(await verifySignature(SECRET, PAYLOAD, "sha256=nothex")).toBe(false);
    expect(await verifySignature(SECRET, PAYLOAD, `${SIGNATURE}00`)).toBe(false);
  });
});

async function sign(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return `sha256=${[...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function post(body: string, headers: Record<string, string>): Request {
  return new Request("https://okfarm.example/webhooks/github", { method: "POST", body, headers });
}

describe("createWebhookHandler", () => {
  test("answers a health check without a signature", async () => {
    const { api } = createFakeGitHub();
    const { context } = createTestContext(api);
    const response = await createWebhookHandler(context)(
      new Request("https://okfarm.example/health"),
    );
    expect(response.status).toBe(200);
  });

  test("404s anything that is not the webhook endpoint", async () => {
    const { api } = createFakeGitHub();
    const { context } = createTestContext(api);
    const response = await createWebhookHandler(context)(
      new Request("https://okfarm.example/elsewhere", { method: "POST" }),
    );
    expect(response.status).toBe(404);
  });

  test("accepts a signed delivery and does the work after the response", async () => {
    const { api, state } = createFakeGitHub({
      pullRequests: new Map([[7, pullRequest()]]),
      workflowFiles: new Map([[".github/workflows/ci.yml", "on: pull_request\n"]]),
    });
    const { context, flush } = createTestContext(api);
    const body = JSON.stringify(pullRequestOpened);

    const response = await createWebhookHandler(context)(
      post(body, {
        "x-github-event": "pull_request",
        "x-github-delivery": "3f2b1a08-0000-4000-8000-000000000000",
        "x-hub-signature-256": await sign(context.env.webhookSecret, body),
      }),
    );

    expect(response.status).toBe(202);
    // Nothing has run yet: the 202 goes out first.
    expect(state.checkRuns).toEqual([]);
    await flush();
    expect(state.checkRuns).toHaveLength(1);
  });

  test("never processes a delivery that fails verification", async () => {
    const { api, state } = createFakeGitHub({ pullRequests: new Map([[7, pullRequest()]]) });
    const { context, flush } = createTestContext(api);
    const body = JSON.stringify(pullRequestOpened);

    const response = await createWebhookHandler(context)(
      post(body, {
        "x-github-event": "pull_request",
        "x-github-delivery": "3f2b1a08-0000-4000-8000-000000000000",
        "x-hub-signature-256": await sign("the wrong secret", body),
      }),
    );

    expect(response.status).toBe(401);
    await flush();
    expect(state.checkRuns).toEqual([]);
  });

  test("rejects a delivery without the GitHub headers", async () => {
    const { api } = createFakeGitHub();
    const { context } = createTestContext(api);
    const response = await createWebhookHandler(context)(post("{}", {}));
    expect(response.status).toBe(400);
  });

  test("rejects a signed body that is not JSON", async () => {
    const { api } = createFakeGitHub();
    const { context } = createTestContext(api);
    const body = "not json";
    const response = await createWebhookHandler(context)(
      post(body, {
        "x-github-event": "pull_request",
        "x-github-delivery": "3f2b1a08-0000-4000-8000-000000000000",
        "x-hub-signature-256": await sign(context.env.webhookSecret, body),
      }),
    );
    expect(response.status).toBe(400);
  });

  test("a failure in the deferred work never escapes", async () => {
    const { api } = createFakeGitHub();
    const { context, flush } = createTestContext(api, {
      github: {
        forInstallation: () => {
          throw new Error("boom");
        },
      },
    });
    const body = JSON.stringify(pullRequestOpened);
    await createWebhookHandler(context)(
      post(body, {
        "x-github-event": "pull_request",
        "x-github-delivery": "3f2b1a08-0000-4000-8000-000000000000",
        "x-hub-signature-256": await sign(context.env.webhookSecret, body),
      }),
    );
    await expect(flush()).resolves.toBeUndefined();
  });
});
