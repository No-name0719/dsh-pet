# 本地改动

本仓库是 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（MIT）的本地分支，基于上游 `0.4.11`。下面只说相对上游多出来的东西；路径都相对 `dsh-pet/` 包根。

## 新增

| 功能       | 内容                                                                                                           | 主要文件                                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 看屏幕     | 定时抓一屏交给独立模式自己配的模型说一句，写进气泡；设置页「配置 → 看屏幕」可单独开关                          | `src/standalone/watch/`、`src/app/screen-capture.ts`、`src/standalone/settings-page/script/watch.ts`                  |
| 图片入参   | 独立模式模型通道支持「文本 + 一张图」：OpenAI 走 `image_url`，Anthropic 走 base64                              | `src/standalone/ai-transport.ts`、`src/standalone/ai-provider/`                                                       |
| 附件库     | 独立模式对话发图：图片按 sha256 存 `<DSH_HOME>/dsh-pet/attachments`，`/attachment` 取回，发给模型前转成 base64 | `src/standalone/attachments.ts`、`src/standalone/llm-facade.ts`                                                       |
| 无窗口转发 | DSH 侧插件不再自己开窗，只把工作状态转发给独立桌宠                                                             | `src/host/plugin/forward.ts`、`work-status-bridge.ts`、`src/host/index.ts`                                            |
| 开机自启   | 托盘开关改写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DSH-Pet`，不用 Electron 登录项                | `runtime/electron-helper/main/tray.js`                                                                                |
| 活动范围   | 右键「限制活动区域」：固定当前位置（只停自主漫游）/ 在桌面上拖框选活动范围 / 取消限制；仅桌面端、仅本次会话    | `runtime/electron-helper/sprite/activity.js`、`runtime/electron-helper/main/area-select.js`、`src/shared/activity.ts` |

## 和 DSH 共存

上游的独立模式跑起来与 DSH 无关，DSH 打开后会另开一个自己的桌宠；本分支让两者共存：

- 独立进程把端口与令牌写进 `$DSH_HOME/dsh-pet/standalone-runtime.json`。DSH 侧插件读到它就不再拉桌面 Helper，只把会话工作状态 `POST` / 空闲 `DELETE` 到 `/dsh-pet-7340/work-status`，动画照常切档。
- 碎碎念、余额、待办提醒与 `/pet` `/chat` `/balance` 命令留在独立进程，DSH 侧跳过，避免双份碎碎念与重复查询；系统通知仍由 DSH 页面弹出。
- `DSH_PET_FORWARD=0` 可强制 DSH 回到自己开窗的旧行为。

## 启动与自启

- 启动方式与上游相同：绿色包（Windows `dsh-pet.exe`；Linux `dsh-pet.sh` 或 `dsh-pet.desktop`），或源码 `npm run build` 后 `npm run start:app`（Electron 形态，带看屏幕）/ `npm run standalone`（Node 形态，无抓屏）。
- 开机自启在托盘右键菜单里开关，只有独立应用形态出现：Windows 写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `DSH-Pet` 项（打包版写 exe、开发态写 exe + 入口），Linux 写 XDG autostart 目录的 `dsh-pet.desktop`，macOS 用系统登录项。

## 修改

- Windows 下桌宠窗口改成 tool 窗口：不进任务栏、不进 Alt+Tab（`runtime/electron-helper/main/windows.js`）。
- `INSTALL.md` 的独立模式「能力边界」按现状重写；`AGENTS.md` 是本机开发笔记，不是上游文档。

## 未恢复

转发模式下仍缺一项：命令转发（DSH 的 `/balance` `/chat` `/pet` 到不了独立进程）。碎碎念、对话、余额与对话发图都由独立模式自带，不在此列。

## 参考与依赖

- 上游：[PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（MIT），本仓库的全部基础。
- 看屏幕的思路参考社区插件 [learner202699/dsh-pet-watch](https://github.com/learner202699/dsh-pet-watch)（同类还有 [Camus2001/dsh-pet-see-live](https://github.com/Camus2001/dsh-pet-see-live)）；实现是在独立模式里重写的，没有沿用它们的文件。
- 依赖沿用上游：DeepSeek Harness（`@deepseek-ai/*`）、Electron、openai、`@anthropic-ai/sdk`、zod、`@andresaya/edge-tts`、React。
