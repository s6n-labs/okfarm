import { describe, expect, test } from "vite-plus/test";
import { readEnv, readPrivateKey } from "./env.ts";

const KEY = "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----";

const COMPLETE = {
  GITHUB_APP_ID: "1234",
  GITHUB_APP_PRIVATE_KEY: KEY,
  GITHUB_WEBHOOK_SECRET: "secret",
};

describe("readPrivateKey", () => {
  test("accepts a PKCS#8 PEM", () => {
    expect(readPrivateKey(KEY)).toBe(KEY);
  });

  test("un-escapes the newlines a secret store puts in", () => {
    expect(readPrivateKey(KEY.replaceAll("\n", "\\n"))).toBe(KEY);
    expect(readPrivateKey(KEY.replaceAll("\n", "\r\n"))).toBe(KEY);
  });

  test("names a PKCS#1 key and how to convert it", () => {
    expect(() =>
      readPrivateKey("-----BEGIN RSA PRIVATE KEY-----\nx\n-----END RSA PRIVATE KEY-----"),
    ).toThrow(/openssl pkcs8/);
  });

  test("names an OpenSSH key", () => {
    expect(() =>
      readPrivateKey("-----BEGIN OPENSSH PRIVATE KEY-----\nx\n-----END OPENSSH PRIVATE KEY-----"),
    ).toThrow(/OpenSSH/);
  });

  test("rejects anything that is not a PEM at all", () => {
    expect(() => readPrivateKey("hunter2")).toThrow(/PKCS#8 PEM/);
  });
});

describe("readEnv", () => {
  test("fills in the defaults", () => {
    expect(readEnv(COMPLETE)).toEqual({
      appId: "1234",
      privateKey: KEY,
      webhookSecret: "secret",
      logLevel: "info",
      configCacheTtl: 60,
      workflowCacheTtl: 86_400,
    });
  });

  test("names a missing value", () => {
    expect(() => readEnv({ ...COMPLETE, GITHUB_WEBHOOK_SECRET: undefined })).toThrow(
      /GITHUB_WEBHOOK_SECRET/,
    );
    expect(() => readEnv({ ...COMPLETE, GITHUB_WEBHOOK_SECRET: "" })).toThrow(
      /GITHUB_WEBHOOK_SECRET/,
    );
  });

  test("rejects an app slug where the numeric id belongs", () => {
    expect(() => readEnv({ ...COMPLETE, GITHUB_APP_ID: "okfarm" })).toThrow(/numeric app id/);
  });

  test("falls back on a log level or a ttl it does not understand", () => {
    const env = readEnv({ ...COMPLETE, LOG_LEVEL: "loud", CONFIG_CACHE_TTL: "-1" });
    expect(env.logLevel).toBe("info");
    expect(env.configCacheTtl).toBe(60);
  });

  test("reads the ttls it is given", () => {
    const env = readEnv({ ...COMPLETE, CONFIG_CACHE_TTL: "300", WORKFLOW_CACHE_TTL: "60" });
    expect(env.configCacheTtl).toBe(300);
    expect(env.workflowCacheTtl).toBe(60);
  });
});
