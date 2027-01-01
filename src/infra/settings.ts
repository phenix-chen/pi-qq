import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeLogLevel, type LogLevel } from "./file-logger";
import { DEFAULT_LANGUAGE, getLanguage, isLanguage, translate, type Language } from "./i18n";
import { DEFAULT_REPLY_TYPE, isReplyType, type ReplyType } from "./reply-type";

export const REPLY_MODES = ["auto", "text", "voice"] as const;
export type ReplyMode = (typeof REPLY_MODES)[number];

export const TTS_ENGINES = ["edge", "neutts"] as const;
export type TtsEngine = (typeof TTS_ENGINES)[number];

export const NEUTTS_SPEAKERS = ["lin", "wei", "jun"] as const;
export type NeuTTSSpeaker = (typeof NEUTTS_SPEAKERS)[number];

export const DEFAULT_TTS_ENGINE: TtsEngine = "edge";
export const DEFAULT_NEUTTS_SPEAKER: NeuTTSSpeaker = "lin";
export const DEFAULT_NEUTTS_SPEED = 1.5;
export const MIN_TTS_SPEED = 0.5;
export const MAX_TTS_SPEED = 3.0;

export interface NeuTTSSettings {
  speaker?: NeuTTSSpeaker;
  speed?: number;
  pythonPath?: string;
  modelDir?: string;
  modelRepo?: string;
}

export interface ResolvedNeuTTSSettings {
  speaker: NeuTTSSpeaker;
  speed: number;
  pythonPath?: string;
  modelDir?: string;
  modelRepo?: string;
}

export interface PiQQSettings {
  deliverAs?: "steer" | "followUp";
  replyType?: ReplyType;
  replyMode?: ReplyMode;
  ttsEngine?: TtsEngine;
  neutts?: NeuTTSSettings;
  fileMaxSize?: number;
  logLevel?: LogLevel;
  language?: Language;
  debug?: boolean;
}

export interface Credentials {
  appId: string;
  appSecret: string;
}

const CONFIG_PATH = join(homedir(), ".pi", "agent", "pi-qq.json");

interface ReadConfigResult {
  config: PiQQSettings;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLogLevel(value: unknown): value is LogLevel {
  return value === "silent" || value === "error" || value === "warn" || value === "info" || value === "debug";
}

function isPositiveSize(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isTtsEngine(value: unknown): value is TtsEngine {
  return typeof value === "string" && (TTS_ENGINES as readonly string[]).includes(value);
}

export function isNeuTTSSpeaker(value: unknown): value is NeuTTSSpeaker {
  return typeof value === "string" && (NEUTTS_SPEAKERS as readonly string[]).includes(value);
}

export function isTtsSpeed(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= MIN_TTS_SPEED && value <= MAX_TTS_SPEED;
}

export function parseConfig(raw: unknown): ReadConfigResult {
  if (!isRecord(raw)) {
    return {
      config: {},
      error: translate(getLanguage(), "settings.invalidRoot", { path: CONFIG_PATH }),
    };
  }

  const language = isLanguage(raw.language) ? raw.language : getLanguage();
  const config: PiQQSettings = {};
  const errors: string[] = [];

  if (raw.language !== undefined) {
    if (isLanguage(raw.language)) config.language = raw.language;
    else errors.push(translate(language, "settings.language"));
  }
  if (raw.deliverAs !== undefined) {
    if (raw.deliverAs === "steer" || raw.deliverAs === "followUp") config.deliverAs = raw.deliverAs;
    else errors.push(translate(language, "settings.deliverAs"));
  }
  if (raw.replyType !== undefined) {
    if (isReplyType(raw.replyType)) config.replyType = raw.replyType;
    else errors.push(translate(language, "settings.replyType"));
  }
  if (raw.replyMode !== undefined) {
    const mode = REPLY_MODES.find((value) => value === raw.replyMode);
    if (mode) config.replyMode = mode;
    else errors.push(translate(language, "settings.replyMode"));
  }
  if (raw.ttsEngine !== undefined) {
    if (isTtsEngine(raw.ttsEngine)) config.ttsEngine = raw.ttsEngine;
    else errors.push(translate(language, "settings.ttsEngine"));
  }
  if (raw.neutts !== undefined) {
    if (!isRecord(raw.neutts)) {
      errors.push(translate(language, "settings.neutts"));
    } else {
      const neutts: NeuTTSSettings = {};
      if (raw.neutts.speaker !== undefined) {
        if (isNeuTTSSpeaker(raw.neutts.speaker)) neutts.speaker = raw.neutts.speaker;
        else errors.push(translate(language, "settings.neuttsSpeaker"));
      }
      if (raw.neutts.speed !== undefined) {
        if (isTtsSpeed(raw.neutts.speed)) neutts.speed = raw.neutts.speed;
        else errors.push(translate(language, "settings.neuttsSpeed"));
      }
      if (raw.neutts.pythonPath !== undefined) {
        if (isNonEmptyString(raw.neutts.pythonPath)) neutts.pythonPath = raw.neutts.pythonPath.trim();
        else errors.push(translate(language, "settings.neuttsPythonPath"));
      }
      if (raw.neutts.modelDir !== undefined) {
        if (isNonEmptyString(raw.neutts.modelDir)) neutts.modelDir = raw.neutts.modelDir.trim();
        else errors.push(translate(language, "settings.neuttsModelDir"));
      }
      if (raw.neutts.modelRepo !== undefined) {
        if (isNonEmptyString(raw.neutts.modelRepo)) neutts.modelRepo = raw.neutts.modelRepo.trim();
        else errors.push(translate(language, "settings.neuttsModelRepo"));
      }
      if (Object.keys(neutts).length > 0) config.neutts = neutts;
    }
  }
  if (raw.fileMaxSize !== undefined) {
    if (isPositiveSize(raw.fileMaxSize)) config.fileMaxSize = raw.fileMaxSize;
    else errors.push(translate(language, "settings.fileMaxSize"));
  }
  if (raw.logLevel !== undefined) {
    if (isLogLevel(raw.logLevel)) config.logLevel = raw.logLevel;
    else errors.push(translate(language, "settings.logLevel"));
  }
  if (raw.debug !== undefined) {
    if (typeof raw.debug === "boolean") config.debug = raw.debug;
    else errors.push(translate(language, "settings.debug"));
  }

  return errors.length > 0
    ? {
        config,
        error: translate(language, "settings.invalidFields", {
          path: CONFIG_PATH,
          errors: errors.join("; "),
        }),
      }
    : { config };
}

export function readConfig(): ReadConfigResult {
  let raw: string;
  try {
    raw = readFileSync(CONFIG_PATH, "utf8");
  } catch {
    return { config: {} };
  }
  try {
    return parseConfig(JSON.parse(raw));
  } catch (e) {
    return {
      config: {},
      error: translate(getLanguage(), "settings.parseFailed", {
        path: CONFIG_PATH,
        message: (e as Error).message,
      }),
    };
  }
}

// Keep unrecognised settings and never replace a broken config or a symlink.
function updateConfig(patch: (raw: Record<string, unknown>) => Record<string, unknown>): void {
  const info = lstatSync(CONFIG_PATH, { throwIfNoEntry: false });
  if (info && !info.isFile()) throw new Error("Expected a regular config file");
  const raw: unknown = info ? JSON.parse(readFileSync(CONFIG_PATH, "utf8")) : {};
  if (!isRecord(raw)) throw new Error("Expected a JSON object");
  const next = patch(raw);
  const tmp = `${CONFIG_PATH}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(tmp, CONFIG_PATH);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* Nothing written. */
    }
    throw err;
  }
}

export function saveReplyMode(mode: ReplyMode): void {
  updateConfig((raw) => ({ ...raw, replyMode: mode }));
}

export function saveTtsSettings(update: { ttsEngine?: TtsEngine; neutts?: Partial<NeuTTSSettings> }): void {
  updateConfig((raw) => {
    const next: Record<string, unknown> = { ...raw };
    if (update.ttsEngine !== undefined) next.ttsEngine = update.ttsEngine;
    if (update.neutts !== undefined) {
      const prev = isRecord(raw.neutts) ? raw.neutts : {};
      next.neutts = { ...prev, ...update.neutts };
    }
    return next;
  });
}

export interface ResolvedSettings {
  deliverAs: "steer" | "followUp";
  replyType: ReplyType;
  replyMode: ReplyMode;
  ttsEngine: TtsEngine;
  neutts: ResolvedNeuTTSSettings;
  fileMaxSize: number;
  logLevel: LogLevel;
  language: Language;
}

export function getSettings(config: PiQQSettings): ResolvedSettings {
  const logLevel = normalizeLogLevel(config.logLevel ?? (config.debug ? "debug" : undefined));
  const neutts: ResolvedNeuTTSSettings = {
    speaker: config.neutts?.speaker ?? DEFAULT_NEUTTS_SPEAKER,
    speed: config.neutts?.speed ?? DEFAULT_NEUTTS_SPEED,
    ...(config.neutts?.pythonPath ? { pythonPath: config.neutts.pythonPath } : {}),
    ...(config.neutts?.modelDir ? { modelDir: config.neutts.modelDir } : {}),
    ...(config.neutts?.modelRepo ? { modelRepo: config.neutts.modelRepo } : {}),
  };
  return {
    deliverAs: config.deliverAs ?? "steer",
    replyType: config.replyType ?? DEFAULT_REPLY_TYPE,
    replyMode: config.replyMode ?? "text",
    ttsEngine: config.ttsEngine ?? DEFAULT_TTS_ENGINE,
    neutts,
    fileMaxSize: config.fileMaxSize ?? 50 * 1024 * 1024,
    logLevel,
    language: config.language ?? DEFAULT_LANGUAGE,
  };
}
