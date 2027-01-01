# pi-qq

[English](./README.md) | 简体中文

将 [pi](https://github.com/earendil-works/pi) 接入 QQ 私聊。在 QQ 上发送文字、语音、图片或文件，pi 在你的电脑上工作，并把结果发回 QQ。

## 环境要求

- Node.js 22.19 或更高版本，与 pi 保持一致。
- 已启用 C2C 私聊能力的 QQ 机器人应用。
- 可用的 pi 环境。

## 安装

```bash
pi install npm:@chen_hu_hu/pi-qq
```

本地开发：

```bash
pi --extension /path/to/pi-qq
```

## 登录

1. 启动 pi。
2. 执行 `/qq-login`。
3. 用手机 QQ 扫描二维码。

登录凭据不会写入 `pi-qq.json`。扫码成功后凭据会保存到 `~/.pi/agent/pi-qq-credentials.json`（仅所有者可读写，0600），重启 pi 后自动重连，无需重新扫码。`/qq-logout` 会停止机器人并删除已保存的凭据，之后需重新扫码。

## 使用

给机器人发送 QQ 私聊消息即可开始任务。

- **文字**：普通聊天消息。
- **语音**：QQ 内置 ASR 转写文本（`asr_refer_text`）会作为普通用户文本交给 pi；音频不会下载或保存，也不会使用外部语音识别服务。如果 ASR 没有返回文本，机器人会提示你重发或改用文字。通常语音和文字是两条独立的 QQ 消息，需要时按顺序发送。
- **图片和文件**：保存到 `.pi/pi-qq/<sessionId>/uploads/`。如果消息中没有指令，pi 会等待你的下一条文字或语音消息。

QQ 客户端对混合消息的支持不同。手机 QQ 通常一次只发一种类型，桌面版 QQ 可以发送“文字 + 图片”。当客户端把文字/语音和附件放在同一条消息里时，pi-qq 会把它们合并到同一个提示词中处理。

### 附件

**只发送附件不会启动 pi。** 文件和图片会先保存，pi 等待下一条文字或语音指令后再处理。

- 先上传一个或多个文件或图片，再发送文字或语音说明要做什么。
- 下一条指令会包含保存后的附件路径。
- 指令到达前上传的多个附件会合并到同一个提示词中。
- 图片通过 pi 的 `read` 工具查看，因此当前模型必须支持图片输入才能看到内容。
- `/new` 会清空等待指令的附件。
- 附件按当前 pi 会话隔离。相同文件名且内容相同会复用已有文件；相同文件名但内容不同会保存为 `name-1.ext`；不同文件名但内容相同会分别保存。
- 如有需要，请把 `.pi/` 加入你自己的项目 `.gitignore`。

pi 看到的提示词示例：

```text
# Attachments:
- .pi/pi-qq/<sessionId>/uploads/report.pdf

# User message:
Summarize this file.
```

### 回传媒体到 QQ

`qq_send_media` 在启动时注册但未激活；QQ 登录成功后激活，`/qq-logout` 后停用。断线重连不会停用。

明确告诉 pi，例如“把截图发给我”“回传刚才的图片”。模型根据工具描述判断是否调用；请求模糊时应先追问。没有关键词匹配，也没有额外确认步骤。

- 图片：`.jpg`、`.jpeg`、`.png`、`.gif`、`.webp`、`.bmp`，最大 30 MB。
- 视频：`.mp4`、`.mov`、`.avi`、`.mkv`、`.webm`、`.flv`、`.wmv`，最大 100 MB。
- 原生语音条（本机补丁）：明确要求语音回复时，调用 `qq_send_media`，传入 `{"kind":"voice","path":"reply.mp3"}`。支持 `.mp3`、`.wav`、`.silk`、`.slk`、`.amr`，最大 20 MB。工具按原格式上传，不负责合成或转码。
- 其他文件：最大 100 MB。`auto` 和 `file` 仍将音频作为普通附件发送。
- 允许任意可读的普通文件；符号链接、目录、设备会被拒绝。
- 每条媒体消息消耗一次被动回复；超过限制后自动降级为主动消息。
- 工具气泡与其它工具一致：`## 📤 qq_send_media`。

测试本机补丁：在 Pi 终端执行 `/reload`，再从 QQ 发“请用 QQ 原生语音回复”。生成晓晓 1.5 倍速样本的命令如下（Edge TTS 会将朗读文字提交给微软在线服务）：

```bash
uvx --from edge-tts edge-tts --voice zh-CN-XiaoxiaoNeural --rate=+50% --text '你好，这是语音测试。' --write-media reply.mp3
```

### 回复格式

`replyType: "full"` 模式下，QQ 会收到这些块类型：

- **思考**：独立气泡，纯文本，首行是本地化的 `## 💭 <标签>`（`Thinking` 或 `思考`）。长思考可能续到新气泡，并重复标题。
- **工具**：每次调用独立气泡，首行 `## <图标> <工具名>`；`bash` 命令使用 `bash` 代码块，其他参数使用行内代码；结果按工具/文件类型使用 `text`、`markdown`、`python`、`json` 等代码块。
- **普通消息**：原文，不加标题。
- **工具图标**：💻 bash、📖 read、📝 write、✏️ edit、🔎 grep、🔍 search、🗂️ find、📁 ls、📋 list、🌐 web、📡 fetch、🗑️ delete、❌ remove、✅ todo、🧪 test；未配置工具使用 🔧。

每个块都是一条独立的 QQ 消息，长 run 可能推送几十个气泡；需要更少的消息时使用 `replyType: "simple"`。

模型错误后 60 秒内自动恢复的 run 会继续推送到原 QQ 会话；`/stop` 会等待当前工具和流收尾后再回复。

## 命令

在 pi 终端执行：

| 命令                                            | 说明                                                             |
| ----------------------------------------------- | ---------------------------------------------------------------- |
| `/qq-login`                                     | 扫码登录并绑定扫码的 QQ 用户                                     |
| `/qq-status`                                    | 显示登录、连接、模型、上下文、电量和绑定用户                     |
| `/qq-logout`                                    | 停止连接，清除内存凭据并删除已保存的凭据                         |
| `/qq-mode [1\|2\|3]`                            | 查看或设置回复模式（跟随输入 / 只回文字 / 只回语音）             |
| `/qq-tts [edge\|neutts\|speaker\|speed\|setup]` | 查看或切换语音合成引擎、音色、语速，或一键安装本地 NeuTTS Mini 1 |
| `/qq-new`                                       | 重置当前会话（由 QQ 侧 `/new` 调用）                             |

QQ 侧命令：

| 命令                                  | 说明                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------- |
| `/new`                                | 开始新的 pi 会话                                                       |
| `/stop`                               | 中止当前运行                                                           |
| `/compact`                            | 压缩当前上下文                                                         |
| `/status`                             | 显示会话和上下文状态                                                   |
| `/last`                               | 运行中重推当前输出；空闲时重推最近完成的回复                           |
| `/mode [1\|2\|3]`                     | 查看或设置回复模式：`1` 跟随输入、`2` 只回文字、`3` 只回语音           |
| `/tts [edge\|neutts\|speaker\|speed]` | 查看或切换语音合成引擎、音色（`lin`/`wei`/`jun`）与语速（`0.5`–`3.0`） |
| `/help`                               | 显示命令帮助                                                           |

### 诊断

以下终端命令用于排查问题：

| 命令                 | 说明                                    |
| -------------------- | --------------------------------------- |
| `/qq-test-budget`    | 显示被动回复额度和流式气泡诊断信息      |
| `/qq-test-md [text]` | 发送 Markdown 测试消息                  |
| `/qq-test-stream`    | 运行流式时间线诊断（`resume` 验证续写） |

## 设置

创建 `~/.pi/agent/pi-qq.json` 覆盖默认值。该文件只保存设置；凭据不会写入其中。

```json
{
  "replyType": "full",
  "replyMode": "auto",
  "ttsEngine": "neutts",
  "neutts": {
    "speaker": "lin",
    "speed": 1.5
  },
  "deliverAs": "steer",
  "fileMaxSize": 52428800,
  "language": "zh-cn",
  "logLevel": "silent"
}
```

| 配置项        | 默认值                          | 说明                                                                                                           |
| ------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `replyType`   | `"full"`                        | 推送到 QQ 的内容粒度：`full` 或 `simple`                                                                       |
| `replyMode`   | `"text"`                        | 回复形式：`auto`（跟随输入）、`text`（只回文字）、`voice`（只回语音）                                          |
| `ttsEngine`   | `"edge"`                        | 语音合成引擎：`edge`（在线 Edge TTS）或 `neutts`（本地 NeuTTS Mini 1）                                         |
| `neutts`      | `{"speaker":"lin","speed":1.5}` | 本地 NeuTTS 配置：音色（`lin`/`wei`/`jun`）、语速（`0.5`–`3.0`）及可选 `pythonPath` / `modelDir` / `modelRepo` |
| `deliverAs`   | `"steer"`                       | 忙碌时新消息的排队方式：`steer` 或 `followUp`                                                                  |
| `fileMaxSize` | `52428800`                      | QQ 附件下载上限（字节，50MB）                                                                                  |
| `language`    | `"zh-cn"`                       | UI 语言：`zh-cn` 或 `en-us`；日志始终为英文                                                                    |
| `logLevel`    | `"silent"`                      | 日志阈值：`silent`、`error`、`warn`、`info` 或 `debug`                                                         |

配置在扩展加载时读取，并在每条来自已绑定用户的 QQ 消息处理前重新读取。修改后下一条消息即生效，无需重启 pi 或重新登录。未知配置项会被忽略，无效值会回退到默认值并给出提示。

### `replyMode`

最终回复的发送形式，与 `replyType`（控制过程推送粒度）相互独立。

| 取值    | 行为                           |
| ------- | ------------------------------ |
| `auto`  | 语音消息回语音，文字消息回文字 |
| `text`  | 始终只回文字（默认）           |
| `voice` | 始终回原生 QQ 语音条           |

- 用 QQ 侧 `/mode 1|2|3`（或终端 `/qq-mode`）切换，选择会保存到 `pi-qq.json`，从下一条消息起生效。
- 语音合成引擎支持 `edge`（默认，在线 Edge TTS，晓晓 `zh-CN-XiaoxiaoNeural`，1.5 倍速）和 `neutts`（本地离线 NeuTTS Mini 1，默认音色 `lin`，默认 `1.5` 倍速，语速可在 `0.5`–`3.0` 间配置）。
- 新电脑启用本地 NeuTTS：在 pi 终端执行 `/qq-tts setup` 自动用 `uv` 安装依赖并下载校验约 75 MB 模型到 `~/.cache/pi-qq/neutts/`，之后执行 `/qq-tts neutts` 或 `/tts neutts` 即可切换；如本机已有环境与模型，可在 `pi-qq.json` 中配置 `neutts.pythonPath` 与 `neutts.modelDir`。
- 合成或上传失败、或回复被取消时，改发普通文字兜底。
- `voice` 模式下，上一条回复的文字版仍可通过 `/last` 获取。

### `replyType`

一次 run 中哪些内容会被推送到 QQ。

| 模式     | QQ 收到的内容                                                 |
| -------- | ------------------------------------------------------------- |
| `full`   | 思考块、工具调用、工具结果，以及每一条 assistant 消息（默认） |
| `simple` | 只推 assistant 消息，每条一个气泡                             |

- `full` 是默认值，保持 pi-qq 1.5.x 的行为；该模式固定回传思考。
- `simple` 会实时流出每一条 assistant 消息，一条消息一个气泡。
- 无论哪种模式，模型错误消息都会立即以普通消息发出。
- `simple` 不回传工具输出，但 `qq_send_media` 发送的文件仍然会送达。
- 任务运行中执行 `/last` 时，`full` 模式会推送当前思考、工具和文本快照；`simple` 模式只推送当前文本。

### `deliverAs`

任务正在运行时，QQ 消息如何进入 pi。

- `steer`（默认）：在下一个安全点注入当前任务。
- `followUp`：排队，等当前任务结束后再处理。

### `fileMaxSize`

入站附件的大小上限，单位为字节（默认 `52428800`，即 50MB）。超过上限的附件会被拒绝并提示，不会下载，避免占满本地磁盘和下载额度。

### `language`

UI 提示与回复的语言。日志文件始终使用英文，不受该配置影响。

- `zh-cn`（默认）：简体中文。
- `en-us`：英文。

### `logLevel`

日志阈值。只有登录后 QQ 触发的 run 处于活动状态时才会写记录，路径为 `<cwd>/.pi/pi-qq/logs/pi-qq-YYYY-MM-DD.log`；可用 `PI_QQ_LOG_DIR` 覆盖目录。`scope: "media"` 记录媒体工具在这些 run 中的步骤。

- `silent`（默认）：完全不写日志文件。
- `error`：只记录失败。
- `warn`：记录失败与可恢复的问题。
- `info`：额外记录 run 元信息——消息 id、内容长度、agent 开始与结束。
- `debug`：记录全部内容，包括工具参数与结果、附件元数据、提示词和语音转写原文。

## 开发

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run format:check
```

扩展入口是 `index.ts`。源码按职责分组：

| 目录               | 职责                                  |
| ------------------ | ------------------------------------- |
| `src/qq/`          | QQ bot 生命周期、登录、入站处理和回复 |
| `src/relay/`       | 思考/工具/文本的流式回传              |
| `src/attachments/` | 附件下载、存储和语音转写              |
| `src/quota/`       | 被动回复额度                          |
| `src/infra/`       | 配置、日志和显示格式化                |

## 说明

- 仅支持 C2C（QQ 私聊）。
- QQ 入站消息触发的任务会回传 QQ；直接在 pi 中启动的无关任务不会推送。
- QQ 对每条入站消息的被动回复次数有限制。`/qq-test-budget` 会显示文本回复的剩余额度和保守估计；流式气泡单独计数，本地不设上限。
- 读取 `SKILL.md` 时，QQ 显示 `## 🧩 技能` 和 skill 名称，不转发文件内容。

## 许可证

MIT
