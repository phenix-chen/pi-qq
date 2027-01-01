import { beforeEach, describe, expect, it, vi } from "vitest";
import { configureI18n } from "../../src/infra/i18n";
import {
  DEFAULT_NEUTTS_SPEAKER,
  DEFAULT_NEUTTS_SPEED,
  DEFAULT_TTS_ENGINE,
  getSettings,
  parseConfig,
  type ResolvedSettings,
} from "../../src/infra/settings";
import { handleInboundCommand } from "../../src/qq/inbound-command";
import { buildAtempoFilter, expandHome, resolveNeuTTSPaths } from "../../src/qq/neutts";
import { formatStatusReport } from "../../src/qq/status-report";
import { formatTtsSummary, handleTtsCommand } from "../../src/qq/tts-command";
import {
  replyGuidance,
  sendVoiceReply,
  speechText,
  splitReply,
  type TtsSynthesisConfig,
} from "../../src/qq/voice-reply";
import { ReplyBudget } from "../../src/quota/reply-quota";

beforeEach(() => configureI18n("zh-cn"));

describe("TTS settings parsing and defaults", () => {
  it("defaults to edge engine and neutts lin at 1.5x", () => {
    const settings = getSettings({});
    expect(settings.ttsEngine).toBe(DEFAULT_TTS_ENGINE);
    expect(settings.neutts).toEqual({
      speaker: DEFAULT_NEUTTS_SPEAKER,
      speed: DEFAULT_NEUTTS_SPEED,
    });
  });

  it("parses valid ttsEngine and neutts fields", () => {
    const raw = {
      ttsEngine: "neutts",
      neutts: {
        speaker: "wei",
        speed: 1.25,
        pythonPath: "~/venv/bin/python",
        modelDir: "~/models",
        modelRepo: "example/repo",
      },
    };
    const { config, error } = parseConfig(raw);
    expect(error).toBeUndefined();
    expect(config).toEqual(raw);
    expect(getSettings(config).neutts).toEqual(raw.neutts);
  });

  it("rejects invalid ttsEngine and neutts fields while preserving valid ones", () => {
    configureI18n("en-us");
    const { config, error } = parseConfig({
      ttsEngine: "bogus",
      neutts: {
        speaker: "unknown",
        speed: 5,
        pythonPath: "   ",
        modelDir: "/valid/models",
      },
    });
    expect(config).toEqual({ neutts: { modelDir: "/valid/models" } });
    expect(error).toContain("ttsEngine");
    expect(error).toContain("neutts.speaker");
    expect(error).toContain("neutts.speed");
    expect(error).toContain("neutts.pythonPath");
  });
});

describe("NeuTTS helpers", () => {
  it("builds valid ffmpeg atempo filter chains", () => {
    expect(buildAtempoFilter(1)).toBe("");
    expect(buildAtempoFilter(1.5)).toBe("atempo=1.5");
    expect(buildAtempoFilter(0.75)).toBe("atempo=0.75");
    expect(buildAtempoFilter(2.5)).toBe("atempo=2,atempo=1.25");
    expect(buildAtempoFilter(3)).toBe("atempo=2,atempo=1.5");
  });

  it("expands ~ in custom paths", () => {
    expect(expandHome("~/foo/bar")).not.toContain("~/");
    const paths = resolveNeuTTSPaths({ pythonPath: "~/py", modelDir: "~/models" });
    expect(paths.pythonPath.endsWith("/py")).toBe(true);
    expect(paths.modelDir.endsWith("/models")).toBe(true);
  });
});

describe("handleTtsCommand", () => {
  function makeDeps(initial?: Partial<ResolvedSettings>, installed = true) {
    let settings: ResolvedSettings = {
      ...getSettings({}),
      ...initial,
    };
    const saves: Array<Record<string, unknown>> = [];
    const deps = {
      getSettings: () => settings,
      saveSettings: (update: {
        ttsEngine?: ResolvedSettings["ttsEngine"];
        neutts?: Partial<ResolvedSettings["neutts"]>;
      }) => {
        saves.push(update);
        settings = {
          ...settings,
          ...(update.ttsEngine ? { ttsEngine: update.ttsEngine } : {}),
          ...(update.neutts ? { neutts: { ...settings.neutts, ...update.neutts } } : {}),
        };
      },
      reloadSettings: vi.fn(),
      checkInstalled: () => ({
        ready: installed,
        pythonPath: "/opt/neutts/python",
        modelDir: "/opt/neutts/models",
        missingPython: !installed,
        missingModels: installed ? [] : ["config.json"],
      }),
    };
    return { deps, saves, getCurrent: () => settings };
  }

  it("shows status and usage with no args", () => {
    const { deps } = makeDeps({}, false);
    const out = handleTtsCommand("", deps);
    expect(out).toContain("在线 Edge TTS");
    expect(out).toContain("/qq-tts setup");
  });

  it("blocks switching to neutts when not installed", () => {
    const { deps, saves } = makeDeps({}, false);
    const out = handleTtsCommand("neutts", deps);
    expect(out).toContain("/qq-tts setup");
    expect(saves).toEqual([]);
  });

  it("switches to neutts with speaker and speed", () => {
    const { deps, getCurrent } = makeDeps({}, true);
    const out = handleTtsCommand("neutts wei 1.8x", deps);
    expect(out).toContain("本地 NeuTTS（wei，1.8x）");
    expect(getCurrent().ttsEngine).toBe("neutts");
    expect(getCurrent().neutts.speaker).toBe("wei");
    expect(getCurrent().neutts.speed).toBe(1.8);
  });

  it("updates speed and speaker independently", () => {
    const { deps, getCurrent } = makeDeps({ ttsEngine: "neutts" }, true);
    expect(handleTtsCommand("speed 1.25", deps)).toContain("1.25x");
    expect(getCurrent().neutts.speed).toBe(1.25);

    expect(handleTtsCommand("speaker jun", deps)).toContain("jun");
    expect(getCurrent().neutts.speaker).toBe("jun");
  });

  it("rejects out-of-range speed and unknown speaker", () => {
    const { deps, saves } = makeDeps({}, true);
    expect(handleTtsCommand("speed 4.0", deps)).toContain("0.5");
    expect(handleTtsCommand("speaker alice", deps)).toContain("lin");
    expect(saves).toEqual([]);
  });

  it("tells QQ users to run setup from pi terminal", () => {
    const { deps } = makeDeps({}, false);
    expect(handleTtsCommand("setup", deps)).toContain("/qq-tts setup");
  });
});

describe("voice-reply TTS integration", () => {
  it("mentions local NeuTTS in guidance when neutts is selected", () => {
    expect(replyGuidance(true, "edge")).toContain("Edge TTS");
    expect(replyGuidance(true, "neutts")).toContain("NeuTTS Mini 1");
  });

  it("allows digits/emails on local neutts while still blocking code blocks", () => {
    expect(speechText("电话 13800138000", "edge")).toBeUndefined();
    expect(speechText("电话 13800138000", "neutts")).toBe("电话 13800138000");
    expect(speechText("```ts\nconst x = 1\n```", "neutts")).toBeUndefined();
  });

  it("passes tts config to the synthesizer when sending voice replies", async () => {
    const spoken: Array<{ text: string; tts?: TtsSynthesisConfig }> = [];
    const uploaded: Buffer[] = [];
    const sent: unknown[] = [];
    const bot = {
      async uploadMedia(opts: { buffer: Buffer }) {
        uploaded.push(opts.buffer);
        return { file_info: "voice-file-info" };
      },
      async send(opts: unknown) {
        sent.push(opts);
        return {};
      },
    };
    const budget = new ReplyBudget();
    budget.observeInbound("openid-u", "msg-1");
    const tts: TtsSynthesisConfig = {
      engine: "neutts",
      neutts: { speaker: "lin", speed: 1.5 },
    };

    await sendVoiceReply(
      splitReply("<qq-voice>测试语音。</qq-voice>文字版"),
      {
        bot: bot as never,
        target: { openid: "openid-u", msgId: "msg-1", arrivedAt: Date.now() },
        budget,
        signal: new AbortController().signal,
        isCurrent: () => true,
        onWarn: () => {},
        tts,
      },
      async (text, _signal, cfg) => {
        spoken.push({ text, tts: cfg });
        return Buffer.from("fake-mp3");
      },
    );

    expect(spoken).toEqual([{ text: "测试语音。", tts }]);
    expect(uploaded).toEqual([Buffer.from("fake-mp3")]);
    expect(sent).toHaveLength(1);
  });
});

describe("status report and inbound /tts routing", () => {
  it("renders TTS line in status report", () => {
    const settings = getSettings({ ttsEngine: "neutts", neutts: { speaker: "lin", speed: 1.5 } });
    expect(formatTtsSummary(settings)).toBe("本地 NeuTTS（lin，1.5x）");
    const lines = formatStatusReport({
      connection: { state: "connected" },
      agent: { running: false, qq: false },
      tts: { ttsEngine: settings.ttsEngine, neutts: settings.neutts },
    });
    expect(lines).toContain("🔊 语音合成：本地 NeuTTS（lin，1.5x）");
  });

  it("routes /tts and includes /tts in /help", async () => {
    const replies: string[] = [];
    const deps = {
      pi: { sendUserMessage: vi.fn() },
      ctx: {
        cwd: "/tmp",
        isIdle: () => true,
        abort: vi.fn(),
        compact: vi.fn(),
        sessionManager: { getSessionId: () => "s1" },
      },
      getStatusLines: () => [],
      replyModeCommand: () => "mode",
      ttsCommand: (args: string) => `tts:${args}`,
    };

    await handleInboundCommand(
      "/tts neutts lin 1.5",
      async (msg) => {
        replies.push(msg);
      },
      deps,
    );
    await handleInboundCommand(
      "/help",
      async (msg) => {
        replies.push(msg);
      },
      deps,
    );

    expect(replies[0]).toBe("tts:neutts lin 1.5");
    expect(replies[1]).toContain("/tts");
  });
});
