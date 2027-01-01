import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { log } from "./file-logger";
import type { Credentials } from "./settings";

// Saved once by /qq-login so restarts reconnect without a new QR scan.
const CREDENTIALS_PATH = join(homedir(), ".pi", "agent", "pi-qq-credentials.json");

export interface StoredLogin {
  credentials: Credentials;
  allowedOpenid: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function loadStoredLogin(): StoredLogin | undefined {
  try {
    const info = lstatSync(CREDENTIALS_PATH, { throwIfNoEntry: false });
    if (!info || !info.isFile()) return undefined;
    const raw: unknown = JSON.parse(readFileSync(CREDENTIALS_PATH, "utf8"));
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
    const { appId, appSecret, openid } = raw as Record<string, unknown>;
    if (!isNonEmptyString(appId) || !isNonEmptyString(appSecret) || !isNonEmptyString(openid)) return undefined;
    return { credentials: { appId, appSecret }, allowedOpenid: openid };
  } catch (err) {
    log.warn("credentials", "ignoring unreadable saved login", { err: String(err) });
    return undefined;
  }
}

export function saveStoredLogin(login: StoredLogin): void {
  const info = lstatSync(CREDENTIALS_PATH, { throwIfNoEntry: false });
  if (info && !info.isFile()) throw new Error("Expected a regular credentials file");
  const tmp = `${CREDENTIALS_PATH}.${randomUUID()}.tmp`;
  try {
    writeFileSync(
      tmp,
      JSON.stringify(
        { appId: login.credentials.appId, appSecret: login.credentials.appSecret, openid: login.allowedOpenid },
        null,
        2,
      ) + "\n",
      { flag: "wx", mode: 0o600 },
    );
    renameSync(tmp, CREDENTIALS_PATH);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* Nothing written. */ }
    throw err;
  }
}

export function deleteStoredLogin(): void {
  try { unlinkSync(CREDENTIALS_PATH); } catch { /* Already gone. */ }
}
