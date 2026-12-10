# EchoDaily — iOS 全天候后台录音 & 个人记忆 AI Agent

一款 Apple iOS 26 液态玻璃风格的个人全天候对话伴侣 App，包含：
- **全天候后台录音 + 端侧静音过滤 + 阅后即焚**
- **每 3 小时自动上传并生成云端复盘（无需手动停止录音）**
- **DeepSeek 私人记忆对话窗口（基于你的全部对话、待办与睡眠记忆问答）**
- **语音同传翻译（支持中英互译/日韩，原始音频阅后即焚）**
- **夜间睡眠记录（低功耗声学监测，自动捕捉鼾声/梦话，起床出睡眠评分）**

---

## 一、把 EchoDaily 装成独立 iPhone App（脱离 Expo Go，支持锁屏全天候后台录音）

### 第 1 步：把代码推到你的 GitHub 仓库（强烈建议设为 Private 私有仓库）
本项目已在根目录配置好 `.gitignore`，**你的 `backend/.env`（API Key）和 `backend/data/`（私人录音数据库）会被自动屏蔽，绝不会上传到 GitHub**。

在 GitHub 新建一个空白私有仓库（例如 `echo-daily`），然后在本地 `D:\Antigravity_Workspace\02_开发项目与脚本\echo-daily` 目录执行：
```powershell
git remote add origin https://github.com/你的用户名/echo-daily.git
git branch -M main
git push -u origin main
```

### 第 2 步：用 GitHub Actions 免费云端编译独立 `.ipa`（无需 Mac）
1. 打开你的 GitHub 仓库 → 点击顶部 **Actions** → 左侧选择 **Build iOS Standalone IPA (EchoDaily)** → 点 **Run workflow**。
2. 等待约 10 分钟构建完成，拉到页面底部 **Artifacts**，下载并解压 **`EchoDaily-iOS-IPA`**，得到 `EchoDaily-standalone-unsigned.ipa`。

### 第 3 步：用 Sideloadly 装到 iPhone 桌面
1. 在 Windows 安装免费的 [Sideloadly](https://sideloadly.io/)（需安装苹果官网非微软商店版 iTunes）。
2. 数据线连接 iPhone，把 `EchoDaily-standalone-unsigned.ipa` 拖进 Sideloadly，填入你的普通 Apple ID 点 **Start**。
3. 在 iPhone 上打开 **设置 → 通用 → VPN 与设备管理** 信任证书，并开启 **隐私与安全性 → 开发者模式**，桌面就会出现独立的 **EchoDaily** App！
   *(注：免费 Apple ID 证书 7 天续签一次，Sideloadly 勾选 Wi-Fi 自动续签即可；若未来开通 $99/年 Apple Developer 账号可无缝切 TestFlight 永久自用。)*

---

## 二、让独立 App 在外面 4G/5G 也能随时用（二选一）

独立 App 的后端地址随时可在 **右上角 ⚙ 设置 → 后端 API 地址** 中修改，无需重新打包 App！

### 方案 A（推荐 · 24 小时云端在线，电脑关机也能用）：部署到云服务器 / Render
* **方式 1（Render 一键免运维部署）**：
  1. 登录 [render.com](https://render.com) → **New + → Blueprint** → 关联你刚才推送的 GitHub 仓库（仓库内已写好 `render.yaml` 和 `backend/Dockerfile`）。
  2. 在环境变量填入你的 `DOMESTIC_ASR_API_KEY`（硅基流动）和 `DOMESTIC_LLM_API_KEY`（DeepSeek），部署完成后拿到 `https://你的服务名.onrender.com`。
  3. *(提示：请同时复制 Render 自动生成的 `APP_API_TOKEN`，和公网地址一起填进 App 的「设置」页，防止陌生人蹭你的接口。)*
* **方式 2（国内阿里云 / 腾讯云轻量服务器 · 4G/5G 延迟最低，推荐长期使用）**：
  ```bash
  git clone https://github.com/你的用户名/echo-daily.git
  cd echo-daily/backend
  cp .env.example .env   # 填入你的硅基流动 Key、DeepSeek Key 以及一个自定义的 APP_API_TOKEN
  docker build -t echodaily-backend .
  docker run -d --restart=always --name echodaily -p 8000:8000 --env-file .env -v $(pwd)/data:/app/data echodaily-backend
  ```
  配置 HTTPS 反向代理（Nginx/Caddy）后，把 `https://你的域名` 填进 App「设置」即可！

### 方案 B（零服务器成本 · 10 秒跑通 4G/5G）：用本机 Cloudflare Tunnel 穿透
如果你家里的 Windows 电脑平时开机，直接双击根目录的 **`start-4g-tunnel.bat`**，会自动建立一条免费公网 HTTPS 隧道，把终端输出的 `https://xxxx.trycloudflare.com` 填进 iPhone App 的「设置 → 后端 API 地址」，立刻就能切到 4G/5G 出门实测！
