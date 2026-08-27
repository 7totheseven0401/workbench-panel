# Mac 安装包构建说明

> macOS 的 .dmg 只能在 Mac 上构建（符号链接与签名机制所限）。本目录已含全部打包配置，Mac 上一条命令出包。

## 最省事：把下面整段粘给 Mac 上的 Claude Code

```text
帮我构建"团队Agent工作台"面板的 Mac 安装包。源码 zip 在 ~/Downloads/workbench-panel-源码.zip（若不在，停下来问我位置）。步骤：
1. 解压到 ~/workbench-panel，进入该目录；
2. 确认 node ≥ 20（没有就 brew install node）；
3. export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ 和 ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/，然后 npm install（如果 electron 的 postinstall 被拦，跑 npm approve-scripts electron 后 npm rebuild electron）；
4. npx electron-builder --mac dmg zip（配置里 identity 已设 null，不签名）；
5. 产物在 dist/ 下（.dmg 和 .zip），告诉我完整路径和大小；
6. 如果本机有 gh 且已登录（gh auth status 确认），把 dmg 传到发布页：gh release upload v0.1.0 "dist/团队Agent工作台-0.1.0.dmg" --repo 7totheseven0401/workbench-panel ——没有 gh 就告诉我去 https://github.com/7totheseven0401/workbench-panel/releases/tag/v0.1.0 页面 Edit 后把 dmg 拖进去；
7. 提醒：未签名应用首次打开要右键→打开（或 xattr -cr /Applications/团队Agent工作台.app），这句写进给我的总结里。
```

> 也可以不传 zip：直接 `git clone https://github.com/7totheseven0401/workbench-panel.git`，源码已开源。

## 手动步骤（同上，人话版）

1. 源码 zip 传到 Mac（微信/AirDrop），解压；
2. 终端进入目录：`npm install`（国内先设上面两个 MIRROR 环境变量）；
3. `npx electron-builder --mac dmg zip`；
4. `dist/团队Agent工作台-0.1.0.dmg` 即安装包。

## 注意

- **未签名**：首次打开被 Gatekeeper 拦是正常的——右键 → 打开，或 `xattr -cr` 清隔离属性。团队内部分发够用；要正经签名得有 Apple 开发者账号（$99/年），以后真要对外再说；
- Mac 上面板的依赖：跑 Codex 引擎需本机装 codex CLI 并登录，Claude 引擎需 claude，Kimi 引擎需 kimi——面板只是壳，引擎用本机的；
- 默认工作目录在 Mac 上是用户主目录，进设置改成你的方案目录即可。
