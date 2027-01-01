import { t } from "../infra/i18n";
import {
  isNeuTTSSpeaker,
  isTtsSpeed,
  type NeuTTSSpeaker,
  type NeuTTSSettings,
  type ResolvedSettings,
  type TtsEngine,
} from "../infra/settings";
import { checkNeuTTSInstalled, type NeuTTSInstallStatus } from "./neutts";

export interface TtsCommandDeps {
  getSettings: () => ResolvedSettings;
  saveSettings: (update: { ttsEngine?: TtsEngine; neutts?: Partial<NeuTTSSettings> }) => void;
  reloadSettings: () => void;
  checkInstalled?: (settings: ResolvedSettings["neutts"]) => NeuTTSInstallStatus;
}

export function formatTtsSummary(settings: Pick<ResolvedSettings, "ttsEngine" | "neutts">): string {
  if (settings.ttsEngine === "neutts") {
    return t("tts.engine.neutts", {
      speaker: settings.neutts.speaker,
      speed: settings.neutts.speed,
    });
  }
  return t("tts.engine.edge");
}

function parseSpeedToken(raw: string): number | undefined {
  const cleaned = raw.trim().toLowerCase().replace(/x$/, "");
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return undefined;
  const value = Number(cleaned);
  return isTtsSpeed(value) ? value : undefined;
}

export function handleTtsCommand(args: string, deps: TtsCommandDeps): string {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  const check = deps.checkInstalled ?? checkNeuTTSInstalled;

  if (tokens.length === 0) {
    const settings = deps.getSettings();
    const status = check(settings.neutts);
    const state = status.ready ? t("tts.ready") : t("tts.notInstalled");
    return [
      `${t("status.tts")}${t("status.separator")}${formatTtsSummary(settings)}`,
      t("tts.statusLine", { state }),
      t("tts.usage"),
    ].join("\n");
  }

  const head = tokens[0].toLowerCase();

  if (head === "setup") {
    return t("tts.setupTerminalOnly");
  }

  if (head === "edge" || head === "1") {
    try {
      deps.saveSettings({ ttsEngine: "edge" });
      deps.reloadSettings();
      return t("tts.saved", { summary: formatTtsSummary(deps.getSettings()) });
    } catch {
      return t("tts.failed");
    }
  }

  if (head === "neutts" || head === "mini" || head === "2") {
    let speaker: NeuTTSSpeaker | undefined;
    let speed: number | undefined;
    for (const raw of tokens.slice(1)) {
      const lower = raw.toLowerCase();
      if (isNeuTTSSpeaker(lower)) {
        speaker = lower;
        continue;
      }
      const parsedSpeed = parseSpeedToken(lower);
      if (parsedSpeed !== undefined) {
        speed = parsedSpeed;
        continue;
      }
      if (/^\d/.test(lower)) return t("tts.invalidSpeed");
      return t("tts.usage");
    }

    const current = deps.getSettings();
    const status = check(current.neutts);
    if (!status.ready) {
      return t("tts.setupRequired");
    }

    const neuttsPatch: Partial<NeuTTSSettings> = {};
    if (speaker !== undefined) neuttsPatch.speaker = speaker;
    if (speed !== undefined) neuttsPatch.speed = speed;

    try {
      deps.saveSettings({
        ttsEngine: "neutts",
        ...(Object.keys(neuttsPatch).length > 0 ? { neutts: neuttsPatch } : {}),
      });
      deps.reloadSettings();
      return t("tts.saved", { summary: formatTtsSummary(deps.getSettings()) });
    } catch {
      return t("tts.failed");
    }
  }

  if (head === "speaker" || head === "voice") {
    const raw = tokens[1]?.toLowerCase();
    if (!raw || !isNeuTTSSpeaker(raw)) return t("tts.invalidSpeaker");
    try {
      deps.saveSettings({ neutts: { speaker: raw } });
      deps.reloadSettings();
      const updated = deps.getSettings();
      return t("tts.saved", {
        summary: t("tts.engine.neutts", { speaker: updated.neutts.speaker, speed: updated.neutts.speed }),
      });
    } catch {
      return t("tts.failed");
    }
  }

  if (head === "speed" || head === "rate") {
    const raw = tokens[1];
    const parsed = raw ? parseSpeedToken(raw) : undefined;
    if (parsed === undefined) return t("tts.invalidSpeed");
    try {
      deps.saveSettings({ neutts: { speed: parsed } });
      deps.reloadSettings();
      const updated = deps.getSettings();
      return t("tts.saved", {
        summary: t("tts.engine.neutts", { speaker: updated.neutts.speaker, speed: updated.neutts.speed }),
      });
    } catch {
      return t("tts.failed");
    }
  }

  return t("tts.usage");
}
