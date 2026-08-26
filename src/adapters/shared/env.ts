import type { Env } from "../../ports.ts";

function required(source: Record<string, string | undefined>, name: string): string {
  const value = source[name];
  if (value === undefined || value === "") {
    throw new Error(`missing required environment value: ${name}`);
  }
  return value;
}

const PKCS8_HEADER = "-----BEGIN PRIVATE KEY-----";
const PKCS8_FOOTER = "-----END PRIVATE KEY-----";

/**
 * Secret stores mangle PEM files in predictable ways, and the failure lands deep
 * inside the JWT signing code as an opaque decode error. Normalise what can be
 * normalised and name what cannot.
 */
export function readPrivateKey(raw: string): string {
  const key = raw.replaceAll("\\n", "\n").replaceAll("\r\n", "\n").trim();

  if (key.includes("-----BEGIN RSA PRIVATE KEY-----")) {
    throw new Error(
      "GITHUB_APP_PRIVATE_KEY is a PKCS#1 key. WebCrypto only signs with PKCS#8; convert it with " +
        "`openssl pkcs8 -topk8 -inform PEM -outform PEM -nocrypt -in key.pem -out key.pkcs8.pem`",
    );
  }
  if (key.includes("-----BEGIN OPENSSH PRIVATE KEY-----")) {
    throw new Error(
      "GITHUB_APP_PRIVATE_KEY is an OpenSSH key. Use the PKCS#8 PEM GitHub issued for the app.",
    );
  }
  if (!key.startsWith(PKCS8_HEADER) || !key.endsWith(PKCS8_FOOTER)) {
    throw new Error(
      `GITHUB_APP_PRIVATE_KEY must be a PKCS#8 PEM, starting with ${PKCS8_HEADER} and ending ` +
        `with ${PKCS8_FOOTER}`,
    );
  }
  return key;
}

const LEVELS: ReadonlySet<string> = new Set(["debug", "info", "warn", "error"]);

function seconds(raw: string | undefined, fallback: number): number {
  const value = Number(raw ?? String(fallback));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Turns a flat string map into the `Env` port. No runtime globals are read. */
export function readEnv(source: Record<string, string | undefined>): Env {
  const logLevel = source.LOG_LEVEL ?? "info";
  const appId = required(source, "GITHUB_APP_ID");

  if (!/^\d+$/.test(appId)) {
    throw new Error(
      "GITHUB_APP_ID must be the numeric app id from the app's settings page, not its slug",
    );
  }

  return {
    appId,
    privateKey: readPrivateKey(required(source, "GITHUB_APP_PRIVATE_KEY")),
    webhookSecret: required(source, "GITHUB_WEBHOOK_SECRET"),
    logLevel: LEVELS.has(logLevel) ? (logLevel as Env["logLevel"]) : "info",
    configCacheTtl: seconds(source.CONFIG_CACHE_TTL, 60),
    // A blob is cached under its own SHA, so this is a size bound rather than a
    // freshness one and can be generous.
    workflowCacheTtl: seconds(source.WORKFLOW_CACHE_TTL, 86_400),
  };
}
