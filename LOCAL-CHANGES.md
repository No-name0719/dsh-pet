# 本地改动

本仓库是 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（MIT）的本地分支，基于上游 `0.4.11`。下面只说相对上游多出来的东西；路径都相对 `dsh-pet/` 包根。

## 新增

| 功能       | 内容                                                                                            | 主要文件                                                                                             |
| ---------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 看屏幕     | 定时抓一屏交给独立模式自己配的模型说一句，写进气泡；设置页「配置 → 看屏幕」可单独开关           | `src/standalone/watch/`、`src/app/screen-capture.ts`、`src/standalone/settings-page/script/watch.ts` |
| 图片入参   | 独立模式模型通道支持「文本 + 一张图」：OpenAI 走 `image_url`，Anthropic 走 base64               | `src/standalone/ai-transport.ts`、`src/standalone/ai-provider/`                                      |
| 无窗口转发 | DSH 侧插件不再自己开窗，只把工作状态转发给独立桌宠                                              | `src/host/plugin/forward.ts`、`work-status-bridge.ts`、`src/host/index.ts`                           |
| 开机自启   | 托盘开关改写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DSH-Pet`，不用 Electron 登录项 | `runtime/electron-helper/main/tray.js`                                                               |

## 修改

- Windows 下桌宠窗口改成 tool 窗口：不进任务栏、不进 Alt+Tab（`runtime/electron-helper/main/windows.js`）。
- `INSTALL.md` 的独立模式「能力边界」按现状重写；`AGENTS.md` 是本机开发笔记，不是上游文档。

## 未恢复

转发模式下 DSH 侧不提供：模型碎碎念/对话代理、余额、命令转发、附件库。

## 参考与依赖

- 上游：[PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（MIT），本仓库的全部基础。
- 看屏幕的思路参考社区插件 [learner202699/dsh-pet-watch](https://github.com/learner202699/dsh-pet-watch)（同类还有 [Camus2001/dsh-pet-see-live](https://github.com/Camus2001/dsh-pet-see-live)）；实现是在独立模式里重写的，没有沿用它们的文件。
- 依赖沿用上游：DeepSeek Harness（`@deepseek-ai/*`）、Electron、openai、`@anthropic-ai/sdk`、zod、`@andresaya/edge-tts`、React。
