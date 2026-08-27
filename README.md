# 团队 Agent 工作台面板

桌面客户端：一个窗口用三个 Agent 引擎（Codex / Claude Code / Kimi Code），共享同一个团队数据库、同一套口径。

- 左栏：会话历史（按引擎分池，点击恢复续聊）
- 中间：聊天（流式回复、Markdown 渲染、工具调用展示、审批卡片、模型/推理力度切换）
- 右栏：数据库（供应链库浏览）· 任务 · 成果
- 三栏可拖宽、可折叠；布局本地记忆

## 同事安装（不需要装 Node）

1. 到 [Releases](../../releases) 下载：Windows 下 `团队Agent工作台 Setup x.x.x.exe`，Mac 下 `.dmg`（Mac 首次打开：右键 → 打开）；
2. 装好打开 → 右上角"设置"：粘贴管理员发你的个人 token，保存；
3. 引擎要用哪个，本机就得装哪个的 CLI 并登录（面板是壳，跑的是你自己的账号）：
   - Codex：`npm i -g @openai/codex` 后 `codex login`（用 ChatGPT 账号）
   - Claude Code：装好后 `claude` 登录一次
   - Kimi Code：`pip install kimi-cli` 后 `kimi login`
4. 入网（访问团队数据库需要）：装 Tailscale，用管理员发的预授权密钥登录。

设置里可选"默认引擎"——你常用哪个就设哪个。

## 开发

```bash
npm install          # 国内先设 ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
npm start            # 开发运行
npm run dist:win     # Windows 安装包（在 Windows 上跑）
npm run dist:mac     # Mac dmg（必须在 Mac 上跑，见 MAC打包说明.md）
```

主进程 `main.js`（三引擎桥 + MCP 桥），渲染层 `renderer/`（无框架 vanilla JS）。
