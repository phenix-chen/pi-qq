import { execFile } from "node:child_process";
import { MediaFileType, type QQBot } from "@tencent-connect/qqbot-nodejs";
import { t } from "../infra/i18n";
import {
  DEFAULT_NEUTTS_SPEAKER,
  DEFAULT_NEUTTS_SPEED,
  DEFAULT_TTS_ENGINE,
  type ResolvedNeuTTSSettings,
  type TtsEngine,
} from "../infra/settings";
import type { ReplyBudget } from "../quota/reply-quota";
import { sendWithMsgSeq } from "./msg-seq-send";
import { synthesizeNeuTTS } from "./neutts";
import { markdownToPlain, sendReply, type StreamTarget } from "./reply-sender";

export interface TtsSynthesisConfig {
  engine: TtsEngine;
  neutts: ResolvedNeuTTSSettings;
}

const DEFAULT_TTS_CONFIG: TtsSynthesisConfig = {
  engine: DEFAULT_TTS_ENGINE,
  neutts: {
    speaker: DEFAULT_NEUTTS_SPEAKER,
    speed: DEFAULT_NEUTTS_SPEED,
  },
};

// Applied to the current request only, including a queued follow-up that changes mode.
export function replyGuidance(voice: boolean, engine: TtsEngine = DEFAULT_TTS_ENGINE): string {
  const base = "[pi-qq 本轮回复方式已由插件接管，优先于之前的语音偏好。不要自行合成语音、调用工具配音或另发语音附件。";
  if (!voice) {
    return base + "本轮只发文字，直接给出正常文字答复，不输出语音稿或语音标签。]";
  }
  const ttsHint =
    engine === "neutts"
      ? "口语稿由本地 NeuTTS Mini 1 朗读，不含代码、路径、网址和 Markdown。"
      : "口语稿由在线 Edge TTS 朗读，不含隐私、凭据、代码、路径、网址和 Markdown。";
  return (
    base +
    `本轮只发语音。最终答复开头写 <qq-voice>独立、自然、简短的口语回答</qq-voice>，先说结论，保留关键数字和风险。${ttsHint}标签后写供 /last 查阅的文字版，简单回答可省略文字版。]`
  );
}

export function splitReply(text: string): { spoken: string; written: string } {
  const match = /^\s*<qq-voice>([\s\S]*?)<\/qq-voice>/i.exec(text);
  const spoken = (match?.[1] ?? text).trim();
  return { spoken, written: text.slice(match?.[0].length ?? 0).trim() || spoken };
}

// Fail back to the private text reply instead of submitting code or likely secrets to online TTS.
export function speechText(input: string, engine: TtsEngine = DEFAULT_TTS_ENGINE): string | undefined {
  const text = input.trim();
  if (!text || text.length > 1200 || /```|~~~|<\/?qq-voice>|^\s*\|/im.test(text)) return;
  if (
    engine === "edge" &&
    /\b(?:bearer\s+|sk-|gh[pousr]_|AKIA)|-----BEGIN |(?:password|token|secret|api[_ -]?key|密码|密钥|验证码)\s*[:：=是]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\d{11,}|[\w-]{32,}/i.test(
      text,
    )
  ) {
    return;
  }
  const plain = markdownToPlain(text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/`[^`]+`/g, ""))
    .replace(/https?:\/\/[^\s，。！？]+/gi, "")
    .replace(/(?:^|\s|[：:])(?:~?\/|[a-z]:\\)[^\s，。！？]+/gi, " ")
    .trim();
  return /[\p{L}\p{N}]/u.test(plain) ? plain : undefined;
}

export function synthesizeEdge(text: string, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Use the pre-cached CLI. Neither the text nor the audio needs a temp file or a shell.
    const child = execFile(
      "uvx",
      [
        "--offline",
        "--no-config",
        "--from",
        "edge-tts==7.4.3",
        "edge-tts",
        "--voice",
        "zh-CN-XiaoxiaoNeural",
        "--rate=+50%",
        "--file",
        "-",
        "--write-media",
        "-",
        "--no-progress",
      ],
      { encoding: "buffer", signal, timeout: 25_000, maxBuffer: 2 * 1024 * 1024 },
      (error, audio) => {
        if (error || !audio.length) reject(new Error("Edge TTS unavailable"));
        else resolve(audio);
      },
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(text, "utf8");
  });
}

export function synthesize(
  text: string,
  signal: AbortSignal,
  tts: TtsSynthesisConfig = DEFAULT_TTS_CONFIG,
): Promise<Buffer> {
  if (tts.engine === "neutts") {
    return synthesizeNeuTTS(text, tts.neutts, signal);
  }
  return synthesizeEdge(text, signal);
}

export interface VoiceDelivery {
  bot: QQBot;
  target: StreamTarget & { arrivedAt: number };
  budget: ReplyBudget;
  signal: AbortSignal;
  isCurrent: () => boolean;
  onWarn: (message: string) => void;
  tts?: TtsSynthesisConfig;
}

export async function sendVoiceReply(
  reply: ReturnType<typeof splitReply>,
  delivery: VoiceDelivery,
  speak = synthesize,
): Promise<void> {
  const { bot, target, budget, signal, isCurrent, onWarn, tts = DEFAULT_TTS_CONFIG } = delivery;
  const cancelled = () => signal.aborted || !isCurrent();
  if (cancelled()) return;
  try {
    const text = speechText(reply.spoken, tts.engine);
    if (!text) throw new Error("No safe speech text");
    const audio = await speak(text, signal, tts);
    if (cancelled()) return;
    const user = { scope: "c2c" as const, targetId: target.openid };
    const upload = await bot.uploadMedia({
      target: user,
      buffer: audio,
      fileType: MediaFileType.VOICE,
      srvSendMsg: false,
    });
    if (cancelled()) return;
    const { msgId } = budget.acquire(Date.now(), target);
    await sendWithMsgSeq(bot, { target: { ...user, msgId }, media: { file_info: upload.file_info } });
    if (msgId) budget.commitPassive(msgId);
  } catch {
    if (cancelled()) return;
    onWarn(t("mode.fallback"));
    await sendReply(bot, `${t("mode.fallback")}\n${markdownToPlain(reply.written)}`, {
      budget,
      boundOpenid: target.openid,
      anchor: target,
      onWarn,
      isCancelled: cancelled,
    });
  }
}
