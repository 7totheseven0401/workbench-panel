# Mac 安装包构建说明

> macOS 的 .dmg 只能在 macOS 上构建（符号链接与签名机制所限）。
> **2026-08-28 起 Mac 包由 GitHub Actions 云构建自动产出，正常情况下无需任何人碰 Mac。**

## 主路线：云构建（全自动，已验证）

`.github/workflows/build-mac.yml`：**推 `v*` 标签即自动触发**——macOS 云机器 `npm ci` → 构建 dmg + zip（arm64 与 x64 双架构，未签名）→ 自动挂到同名 Release。也可在仓库 Actions 页手动指定 tag 补跑。

发版全流程（Windows 本机）：

```
# 1. 改版本号、commit
# 2. 本机打 Windows 包并建 Release
npm run dist:win
gh release create vX.Y.Z "dist/团队Agent工作台 Setup X.Y.Z.exe" --title ... --notes ...
# 3. 推代码和标签，Mac 包云上自动补齐
git push origin main
git tag vX.Y.Z && git push origin vX.Y.Z
```

已知坑：electron-builder 在 CI 检测到 tag 会自作主张要"发布"，命令里必须带 `--publish never`（workflow 已带）。

## 备用路线：Mac 上的 Claude Code 从 GitHub 拉源码构建

云构建抽风（配额/网络）时用。整段粘给 Mac 上的 Claude Code（把两处 vX.Y.Z 换成目标版本）：

```text
帮我给团队 Agent 工作台面板补 Mac 安装包并挂上 GitHub Release。仓库是公开库，clone 不需要密钥；上传需要 gh 已登录 7totheseven0401。

第 0 步先查有没有必要做：gh release view vX.Y.Z --repo 7totheseven0401/workbench-panel 看资产列表，已有 .dmg 就直接告诉我"云构建已就位"并结束。

前置：node -v（没有就 brew install node）；gh auth status（没装 brew install gh，没登录 gh auth login 时提示我操作）。

构建与上传：
1. git clone https://github.com/7totheseven0401/workbench-panel.git ~/workbench-panel && cd ~/workbench-panel
2. npm_config_registry=https://registry.npmmirror.com ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
3. npm run dist:mac（identity 已设 null，不签名）
4. 打开 dist/ 里的 dmg，把 app 拖出来右键→打开跑一次，确认窗口正常、版本徽章对
5. gh release upload vX.Y.Z dist/*.dmg dist/*.zip --clobber
6. 把 Release 资产列表贴给我确认

纪律：只做以上事项，不改源码、不 push、不动其它 Release 资产；构建失败贴报错原文，不自行改代码绕。
```

## 注意

- **未签名**：首次打开被 Gatekeeper 拦是正常的——右键 → 打开（或系统设置 → 隐私与安全性 → 仍要打开，或 `xattr -cr`）。团队内部分发够用；要正经签名得有 Apple 开发者账号（$99/年），以后真要对外再说；
- **GitHub 会清洗中文文件名**：Release 资产显示为 `Agent.-X.Y.Z-arm64.dmg` 这样的前缀，纯显示问题——arm64 给 Apple 芯片（M 系列），不带 arm64 的给 Intel；
- Mac 上面板的依赖：跑 Codex 引擎需本机装 codex CLI 并登录，Claude 引擎需 claude，Kimi 引擎需 kimi——面板只是壳，引擎用本机的；
- 默认工作目录在 Mac 上是用户主目录，进设置改成方案目录即可。
