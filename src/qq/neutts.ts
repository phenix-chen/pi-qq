import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ResolvedNeuTTSSettings } from "../infra/settings";

export const NEUTTS_PACKAGE_SPEC = "neutts==2.1.0";
export const DEFAULT_NEUTTS_MODEL_REPO = "sivasub987/nekospeak-neutts-mini-1";
export const NEUTTS_OFFICIAL_MODEL_REPO = "neuphonic/neutts-mini-1";

export const NEUTTS_MODEL_FILES = [
  {
    name: "config.json",
    sha256: "ec547e9ac8d964987062919bbc89c9d5145ca7190f8dd7f517041ec6805ee574",
  },
  {
    name: "neutts-backbone-q8_0.gguf",
    sha256: "03385d49ed39ff33cb560cb996b4d687c2bd504d9f9cc4bc1e829ee6deb7c119",
  },
  {
    name: "neutts-decoder-q8_0.gguf",
    sha256: "3d08dd4dc9ba827b15aa14dc6e3f84bf5fee78d72f4e70ceb204090025bdc72d",
  },
] as const;

export interface NeuTTSPaths {
  pythonPath: string;
  modelDir: string;
  modelRepo: string;
}

export interface NeuTTSInstallStatus {
  ready: boolean;
  pythonPath: string;
  modelDir: string;
  missingPython: boolean;
  missingModels: string[];
}

export interface NeuTTSSetupResult {
  pythonPath: string;
  modelDir: string;
  installedPackages: boolean;
  downloadedModels: string[];
}

export function expandHome(filePath: string): string {
  if (filePath === "~") return homedir();
  if (filePath.startsWith("~/")) return join(homedir(), filePath.slice(2));
  return filePath;
}

export function defaultNeuTTSRoot(): string {
  return join(homedir(), ".cache", "pi-qq", "neutts");
}

export function defaultNeuTTSVenvDir(): string {
  return join(defaultNeuTTSRoot(), "venv");
}

export function defaultNeuTTSPython(venvDir = defaultNeuTTSVenvDir()): string {
  return process.platform === "win32" ? join(venvDir, "Scripts", "python.exe") : join(venvDir, "bin", "python");
}

export function defaultNeuTTSModelDir(): string {
  return join(defaultNeuTTSRoot(), "models");
}

export function resolveNeuTTSPaths(settings?: Partial<ResolvedNeuTTSSettings>): NeuTTSPaths {
  const pythonPath = settings?.pythonPath?.trim() ? expandHome(settings.pythonPath.trim()) : defaultNeuTTSPython();
  const modelDir = settings?.modelDir?.trim() ? expandHome(settings.modelDir.trim()) : defaultNeuTTSModelDir();
  const modelRepo =
    settings?.modelRepo?.trim() || (process.env.HF_TOKEN ? NEUTTS_OFFICIAL_MODEL_REPO : DEFAULT_NEUTTS_MODEL_REPO);
  return { pythonPath, modelDir, modelRepo };
}

export function checkNeuTTSInstalled(settings?: Partial<ResolvedNeuTTSSettings>): NeuTTSInstallStatus {
  const { pythonPath, modelDir } = resolveNeuTTSPaths(settings);
  const missingPython = !existsSync(pythonPath);
  const missingModels = NEUTTS_MODEL_FILES.filter((file) => !existsSync(join(modelDir, file.name))).map(
    (file) => file.name,
  );
  return {
    ready: !missingPython && missingModels.length === 0,
    pythonPath,
    modelDir,
    missingPython,
    missingModels,
  };
}

export function buildAtempoFilter(speed: number): string {
  if (!Number.isFinite(speed) || Math.abs(speed - 1) < 0.01) return "";
  const filters: string[] = [];
  let remaining = speed;
  while (remaining > 2.0) {
    filters.push("atempo=2");
    remaining /= 2.0;
  }
  while (remaining < 0.5) {
    filters.push("atempo=0.5");
    remaining /= 0.5;
  }
  const rounded = Math.round(remaining * 1000) / 1000;
  if (Math.abs(rounded - 1) >= 0.001) {
    filters.push(`atempo=${rounded}`);
  }
  return filters.join(",");
}

export function transcodeWavToMp3(wav: Buffer, speed: number, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const filter = buildAtempoFilter(speed);
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "wav",
      "-i",
      "pipe:0",
      ...(filter ? ["-filter:a", filter] : []),
      "-codec:a",
      "libmp3lame",
      "-b:a",
      "64k",
      "-f",
      "mp3",
      "pipe:1",
    ];
    const child = spawn("ffmpeg", args, { signal, stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const maxBytes = 10 * 1024 * 1024;
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    child.stdout.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        child.kill();
        finish(() => reject(new Error("ffmpeg output exceeded 10 MB")));
        return;
      }
      chunks.push(chunk);
    });
    child.on("error", (err) => finish(() => reject(err)));
    child.stdin.on("error", () => {
      /* Handled by child close/error. */
    });
    child.on("close", (code) => {
      const output = Buffer.concat(chunks);
      if (code === 0 && output.length > 0) finish(() => resolve(output));
      else finish(() => reject(new Error(`ffmpeg exited with code ${code ?? "unknown"}`)));
    });
    child.stdin.end(wav);
  });
}

// Redirect fd 1 to /dev/null while loading/inferring so stdout only receives raw WAV bytes.
const NEUTTS_SYNTH_SCRIPT = `
import io, os, re, sys
orig_fd = os.dup(1)
devnull = os.open(os.devnull, os.O_WRONLY)
os.dup2(devnull, 1)
os.close(devnull)
sys.stdout = sys.stderr

import numpy as np
import soundfile as sf
from neutts import NeuTTSMini

def split_sentences(text: str, max_len: int = 110) -> list[str]:
    parts: list[str] = []
    for para in re.split(r"\\n+", text.strip()):
        para = para.strip()
        if not para:
            continue
        raw = [s.strip() for s in re.split(r"(?<=[。！？!?；;])", para) if s.strip()]
        for seg in raw:
            if len(seg) <= max_len:
                if parts and len(parts[-1]) + len(seg) <= 36:
                    parts[-1] += seg
                else:
                    parts.append(seg)
            else:
                sub = [c.strip() for c in re.split(r"(?<=[，,、：:])", seg) if c.strip()]
                buf = ""
                for c in sub:
                    if len(buf) + len(c) <= max_len:
                        buf += c
                    else:
                        if buf:
                            parts.append(buf)
                        while len(c) > max_len:
                            parts.append(c[:max_len])
                            c = c[max_len:]
                        buf = c
                if buf:
                    parts.append(buf)
    return parts

model_dir = sys.argv[1]
speaker = sys.argv[2]
text = sys.stdin.read().strip()
if not text:
    sys.exit(2)

model = NeuTTSMini(model_dir, language="zh", telemetry=False)
sr = getattr(model, "sample_rate", 24000)
gap = np.zeros(int(0.25 * sr), dtype=np.float32)
segments = split_sentences(text)
chunks = []
for idx, seg in enumerate(segments):
    wav = np.asarray(model.infer(seg, speaker=speaker), dtype=np.float32).reshape(-1)
    if wav.size > 0:
        chunks.append(wav)
        if idx + 1 < len(segments):
            chunks.append(gap)

if not chunks:
    sys.exit(3)

audio = np.concatenate(chunks)
buf = io.BytesIO()
sf.write(buf, audio, sr, format="WAV", subtype="PCM_16")
with os.fdopen(orig_fd, "wb") as out:
    out.write(buf.getvalue())
    out.flush()
`;

export async function synthesizeNeuTTS(
  text: string,
  settings: ResolvedNeuTTSSettings,
  signal: AbortSignal,
): Promise<Buffer> {
  const status = checkNeuTTSInstalled(settings);
  if (!status.ready) {
    throw new Error("NeuTTS Mini 1 is not installed; run /qq-tts setup first");
  }

  const wav = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      status.pythonPath,
      ["-c", NEUTTS_SYNTH_SCRIPT, status.modelDir, settings.speaker],
      { encoding: "buffer", signal, timeout: 45_000, maxBuffer: 20 * 1024 * 1024 },
      (error, audio) => {
        if (error || !audio.length) reject(new Error("NeuTTS synthesis failed"));
        else resolve(audio);
      },
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(text, "utf8");
  });

  try {
    return await transcodeWavToMp3(wav, settings.speed, signal);
  } catch {
    if (signal.aborted) throw new Error("NeuTTS synthesis aborted");
    // Fall back to raw 24kHz WAV when ffmpeg is unavailable.
    return wav;
  }
}

function runCommand(
  cmd: string,
  args: string[],
  opts: { timeout?: number; signal?: AbortSignal } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { encoding: "utf8", timeout: opts.timeout ?? 300_000, signal: opts.signal, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim() || error.message;
          reject(new Error(`${cmd} ${args[0] ?? ""} failed: ${detail}`));
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

function sha256File(filePath: string): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

const NEUTTS_DOWNLOAD_SCRIPT = `
import shutil, sys
from huggingface_hub import hf_hub_download

repo_id, filename, dest_path = sys.argv[1], sys.argv[2], sys.argv[3]
cached = hf_hub_download(repo_id=repo_id, filename=filename)
shutil.copyfile(cached, dest_path)
`;

export async function setupNeuTTS(
  settings?: Partial<ResolvedNeuTTSSettings>,
  onProgress?: (message: string) => void,
  signal?: AbortSignal,
): Promise<NeuTTSSetupResult> {
  const { pythonPath, modelDir, modelRepo } = resolveNeuTTSPaths(settings);
  const usingDefaultPython = !settings?.pythonPath?.trim();

  if (!existsSync(pythonPath)) {
    if (!usingDefaultPython) {
      throw new Error(`Configured neutts.pythonPath not found: ${pythonPath}`);
    }
    try {
      await runCommand("uv", ["--version"], { timeout: 10_000, signal });
    } catch {
      throw new Error("uv is required to install NeuTTS automatically. Install uv first or set neutts.pythonPath.");
    }
    const venvDir = defaultNeuTTSVenvDir();
    await mkdir(dirname(venvDir), { recursive: true });
    onProgress?.(`Creating Python environment at ${venvDir}…`);
    try {
      await runCommand("uv", ["venv", "--python", "3.12", venvDir], { timeout: 120_000, signal });
    } catch {
      await runCommand("uv", ["venv", venvDir], { timeout: 120_000, signal });
    }
  }

  let installedPackages = false;
  try {
    await runCommand(pythonPath, ["-c", "import neutts, soundfile, numpy, huggingface_hub"], {
      timeout: 20_000,
      signal,
    });
  } catch {
    try {
      await runCommand("uv", ["--version"], { timeout: 10_000, signal });
    } catch {
      throw new Error("uv is required to install neutts packages.");
    }
    onProgress?.(`Installing ${NEUTTS_PACKAGE_SPEC}, soundfile, numpy…`);
    await runCommand("uv", ["pip", "install", "--python", pythonPath, NEUTTS_PACKAGE_SPEC, "soundfile", "numpy"], {
      timeout: 300_000,
      signal,
    });
    installedPackages = true;
  }

  await mkdir(modelDir, { recursive: true });
  const downloadedModels: string[] = [];

  for (const file of NEUTTS_MODEL_FILES) {
    const dest = join(modelDir, file.name);
    if (existsSync(dest) && sha256File(dest) === file.sha256) {
      continue;
    }
    const tmp = `${dest}.download`;
    onProgress?.(`Downloading ${file.name} from ${modelRepo}…`);
    try {
      await runCommand(pythonPath, ["-c", NEUTTS_DOWNLOAD_SCRIPT, modelRepo, file.name, tmp], {
        timeout: 300_000,
        signal,
      });
      const actual = sha256File(tmp);
      if (actual !== file.sha256) {
        await rm(tmp, { force: true });
        throw new Error(`SHA256 mismatch for ${file.name}: expected ${file.sha256}, got ${actual}`);
      }
      await rename(tmp, dest);
      downloadedModels.push(file.name);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }

  return {
    pythonPath,
    modelDir,
    installedPackages,
    downloadedModels,
  };
}
