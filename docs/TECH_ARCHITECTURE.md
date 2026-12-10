# EchoDaily 技术实现与架构说明文档

本文档记录 **EchoDaily v1.0**（iOS 全天候后台录音 & 个人记忆 AI 伴侣）各功能模块的技术实现原理、所调用的 AI 模型、数据流向、隐私机制与部署架构。

---

## 1. 总体系统架构

```mermaid
flowchart LR
    subgraph iPhone["iPhone 独立 App (Expo SDK 58 / React Native)"]
        UI["iOS 26 液态玻璃 UI<br/>(expo-glass-effect + expo-blur)"]
        REC["全天候录音引擎<br/>(expo-audio + dBFS VAD)"]
        SLP["夜间睡眠监测<br/>(低功耗声学分贝监测)"]
        TR["语音/文本翻译页"]
        CHAT["DeepSeek 记忆对话页"]
    end

    subgraph Cloud["Render 云端后端 (Python FastAPI + Docker)"]
        API["REST API + WebSocket /ws<br/>(X-API-Token 门禁校验)"]
        SCH["3 小时自动复盘调度器"]
        BURN["阅后即焚处理器<br/>(try...finally 强制删音频)"]
        PG[("Render PostgreSQL 18.7<br/>(psycopg v3 + pool_pre_ping)")]
    end

    subgraph AI["可插拔 AI 模型层 (当前: domestic 模式)"]
        ASR["硅基流动 ASR<br/>FunAudioLLM/SenseVoiceSmall"]
        LLM["DeepSeek LLM<br/>deepseek-chat"]
        GEM["可选切换: Gemini 原生音频<br/>gemini-4-hydrogen (store=False)"]
    end

    iPhone -->|"HTTPS + X-API-Token<br/>(4G/5G 全球直连)"| API
    API --> BURN
    BURN --> ASR
    ASR --> LLM
    API --> PG
    SCH --> PG
    SCH --> LLM
    API -.->|"WebSocket 实时推送<br/>触发 iOS 本地通知"| iPhone
```

---

## 2. 各功能模块与使用模型总览

| 功能模块 | 前端核心文件 | 后端核心文件 | 使用的 AI 模型 / 算法 | 关键机制 |
| :--- | :--- | :--- | :--- | :--- |
| **全天候后台录音与切片** | [recorder.ts](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/mobile/src/services/recorder.ts) | [analyzer.py](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/backend/app/services/analyzer.py) | 端侧 dBFS VAD + 硅基流动 **`FunAudioLLM/SenseVoiceSmall`** (ASR) + **`deepseek-chat`** (分析) | 16kHz 单声道 AAC (24kbps, ~10.8MB/h)；每 2.5 分钟或停顿 25 秒自动切片；静音片段端侧直接丢弃；上传后双端阅后即焚 |
| **语音同传 & 文本翻译** | [TranslateScreen.tsx](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/mobile/src/screens/TranslateScreen.tsx) | [translator.py](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/backend/app/services/translator.py) | 语音输入：**`FunAudioLLM/SenseVoiceSmall`**（50+ 语种识别）→ **`deepseek-chat`**（自然意译 + 用法注释）<br/>文本输入：直连 **`deepseek-chat`** | 支持中英自动互译（`auto`）及中/英/日/韩指定翻译；JSON 结构化返回原文、译文与语气小贴士；语音文件即焚 |
| **DeepSeek 私人记忆对话** | [ChatScreen.tsx](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/mobile/src/screens/ChatScreen.tsx) | [memory_chat.py](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/backend/app/services/memory_chat.py) | **`deepseek-chat`**（多轮对话，Temperature = 0.4） | 每次提问自动从 PostgreSQL 检索近 1/7/30 天最多 25 段对话纪要与原话片段 + 20 条待办 + 最近复盘 + 最近睡眠 + 近 10 轮聊天历史注入上下文 |
| **每 3 小时自动内容复盘** | [recorder.ts](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/mobile/src/services/recorder.ts) / [InsightsScreen.tsx](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/mobile/src/screens/InsightsScreen.tsx) | [daily_report.py](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/backend/app/services/daily_report.py) / [main.py](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/backend/app/main.py) | **`deepseek-chat`**（JSON Mode 汇总全天对话） | 端侧定时切分刷新 + 后端 `asyncio` 后台调度双保障，无需手动停止录音；生成后通过 `/ws` 推送并触发 iOS 本地通知 |
| **夜间睡眠与梦话监测** | [SleepScreen.tsx](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/mobile/src/screens/SleepScreen.tsx) | [sleep_tracker.py](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/backend/app/services/sleep_tracker.py) | 端侧每秒 dBFS 声学阈值检测 + 异常声响调用 **`FunAudioLLM/SenseVoiceSmall`** 识别梦话 + 规则评分引擎 | 安静睡眠时每 60 秒本地滚动销毁零流量零费用；仅在 `>= -34 dB` 持续 ≥ 2 秒（45 秒防抖）时上传短片段识别鼾声/梦话并即焚；起床输出 0~100 评分与深睡占比 |
| **本人声纹录入** | [RecordScreen.tsx](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/mobile/src/screens/RecordScreen.tsx) | [main.py](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/backend/app/main.py) | `domestic` 模式由 LLM 结合语境推断「我/对方」；切换 `gemini` 模式时将本人 15 秒声纹音频与对话音频一并喂给 **`gemini-4-hydrogen`** 做声学比对 | 预留可插拔架构，改环境变量 `AI_PROVIDER=gemini` 即可无缝切换原生音频声纹模式 |

---

## 3. 关键工程实现细节

### 3.1 iOS 26 原生液态玻璃 UI（[LiquidGlass.tsx](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/mobile/src/components/LiquidGlass.tsx)）
* 运行在 iOS 26 设备上时，自动检测 `isLiquidGlassAvailable()` 并渲染 Expo SDK 58 官方原生 **`expo-glass-effect` (`GlassView`)**，底层调用苹果系统 `UIGlassEffect` 实现真实折射与高光融合。
* 在旧版 iOS 或非支持环境下，自动降级为 `expo-blur`（`systemChromeMaterialLight`）+ 顶部白色高光描边 + 柔光阴影。
* 底部采用双层悬浮玻璃 Dock（[FloatingDock.tsx](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/mobile/src/components/FloatingDock.tsx)）：上层为全局迷你录音控制条，下层为 5 Tab 悬浮玻璃胶囊导航。

### 3.2 iOS 后台全天候录音与上传防抖（[recorder.ts](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/mobile/src/services/recorder.ts)）
* **权限与后台保活**：在 [app.json](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/mobile/app.json) 注入 `UIBackgroundModes: ["audio"]` 与 `expo-audio` 的 `enableBackgroundRecording: true`。
* **音频编码**：16kHz、单声道、AAC 24kbps（`.m4a`），1 小时连续人声仅约 10.8 MB。
* **可靠性加固**：
  * `isTransitioning` 状态切换锁防止连点冲突；
  * `stop()` 后等待 `350ms` 让 iOS `AVAudioRecorder` 完成 `.m4a` MOOV 文件头落盘，并校验体积 `> 200 bytes`；
  * 使用 Expo SDK 58 标准 `expo-file-system` `new File(uri)` 组装 `FormData`；
  * 端侧上传失败自动进行 **3 次指数退避重试**，后端调用硅基流动与 DeepSeek 接口同样内置 **3 次重试** 及 JSON 字段清洗容错（[domestic_provider.py](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/backend/app/services/providers/domestic_provider.py)）。

### 3.3 隐私与数据安全
* **双端阅后即焚**：手机端上传完毕在 `finally` 中调用 `File.delete()` 删除本地切片；后端在 `process_audio_chunk` / `run_audio_translation` / `record_sleep_sound_event` 的 `finally` 中无条件 `unlink()` 删除临时音频，数据库仅保存脱敏后的文字、摘要与指标。
* **一键隐私控制**：支持「一键隐私暂停」（立即丢弃当前未上传片段）与「撤回最近 5 分钟」（`POST /api/privacy/undo-recent`，级联删除近 5 分钟内全部对话与待办）。
* **接口鉴权**：除 `/api/health` 外，全部 REST 接口均通过 `X-API-Token` 请求头校验，密钥保存在 Render 环境变量中，代码仓库 `.gitignore` 严格屏蔽 `.env` 与本地数据库。

---

## 4. 数据库表结构（PostgreSQL 18.7）

定义于 [database.py](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/backend/app/database.py)，通过 SQLAlchemy 2.0 + `psycopg[binary]` v3 + `pool_pre_ping=True` 连接云端 PostgreSQL：

* `voiceprints`：本人声纹元信息
* `conversation_segments`：对话片段（时间、摘要、说话人逐字 JSON、情绪标签/分值、我的发言占比、话题、沟通建议、`raw_audio_deleted` 标记）
* `todo_items`：自动提取的待办与承诺（关联 `segment_id`、责任人、截止提示、优先级、完成状态）
* `daily_reports`：每日复盘汇总（全天总结、关键决策、高频话题、平均情绪与发言占比、沟通亮点与改进建议）
* `translation_records`：语音/文本翻译历史（源语、目标语、原文、译文、用法注释）
* `sleep_sessions`：睡眠记录（起止时间、时长、鼾声/梦话次数、夜间声响事件 JSON、睡眠评分、深睡占比、AI 睡眠总结与建议）
* `chat_messages`：DeepSeek 私人记忆多轮对话记录

---

## 5. 编译打包与云端部署流水线

* **云端编译独立 `.ipa`**：[build-ios-ipa.yml](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/.github/workflows/build-ios-ipa.yml) 运行在 GitHub Actions `macos-15`（`Xcode 26.3`），通过 [patch-ios-xcode26.py](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/mobile/scripts/patch-ios-xcode26.py) 修复 `ExpoModulesJSI` 在 Swift 6 严格并发下的编译问题，自动产出未签名 `EchoDaily-standalone-unsigned.ipa`。
* **Windows 侧载与续签**：通过 `D:\Sideloadly\sideloadly.exe` 安装到 iPhone，并已将 `D:\Sideloadly\sideloadlydaemon.exe` 设为 Windows 开机自启，配合 iTunes Wi-Fi 同步实现每 7 天隔空自动续签。
* **云端托管**：
  * Web 服务：Render Docker（`https://echodaily-backend.onrender.com`），配置文件 [render.yaml](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/render.yaml) & [Dockerfile](file:///D:/Antigravity_Workspace/02_开发项目与脚本/echo-daily/backend/Dockerfile)
  * 数据库：Render 同机房 PostgreSQL 18.7（`echodaily-db`），通过内网 `DATABASE_URL` 连接。
