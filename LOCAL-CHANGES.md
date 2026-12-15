# 本地改动

本仓库是 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（MIT）的本地分支，基于上游 `0.4.11`。下面只说相对上游多出来的东西；路径都相对 `dsh-pet/` 包根。

## 新增

| 功能         | 内容                                                                                                           | 主要文件                                                                                                                                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 看屏幕       | 定时抓一屏交给独立模式自己配的模型说一句，写进气泡；设置页「配置 → 看屏幕」可单独开关                          | `src/standalone/watch/`、`src/app/screen-capture.ts`、`src/standalone/settings-page/script/watch.ts`                                                                                                                                          |
| 图片入参     | 独立模式模型通道支持「文本 + 一张图」：OpenAI 走 `image_url`，Anthropic 走 base64                              | `src/standalone/ai-transport.ts`、`src/standalone/ai-provider/`                                                                                                                                                                               |
| 附件库       | 独立模式对话发图：图片按 sha256 存 `<DSH_HOME>/dsh-pet/attachments`，`/attachment` 取回，发给模型前转成 base64 | `src/standalone/attachments.ts`、`src/standalone/llm-facade.ts`                                                                                                                                                                               |
| 工作状态旁路 | 独立模式直接读取 `<DSH_HOME>/sessions` 下 DSH 会话日志还原工作状态，不依赖在 DSH 内安装插件                    | `src/standalone/dsh-sessions/`、`src/standalone/context.ts`、`src/app/main.ts`、`src/standalone/cli.ts`                                                                                                                                       |
| 独立模式通知 | 消费 `/state` 的 `sections.notify`，用 Electron Notification 弹完成/失败/审批/提问系统通知                     | `runtime/electron-helper/events.js`、`renderer.js`、`preload.js`、`main/ipc.js`、`main/notify.js`、`main.js`                                                                                                                                  |
| 开机自启     | 托盘开关改写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DSH-Pet`，不用 Electron 登录项                | `runtime/electron-helper/main/tray.js`                                                                                                                                                                                                        |
| 活动范围     | 右键「限制活动区域」：固定当前位置（只停自主漫游）/ 在桌面上拖框选活动范围 / 取消限制；仅桌面端，状态可持久化  | `runtime/electron-helper/sprite/activity.js`、`runtime/electron-helper/main/area-select.js`、`src/shared/activity.ts`                                                                                                                         |
| 状态记忆     | 桌面端最近落点与活动范围按宠物存到数据根 `pet-state.json`，重启/开机/重载恢复；改停靠配置重置位置              | `runtime/electron-helper/main/pet-state.js`、`runtime/electron-helper/sprite/state.js`、`runtime/electron-helper/main/ipc.js`、`runtime/electron-helper/preload.js`、`runtime/electron-helper/renderer.js`、`runtime/electron-helper/main.js` |

## 桌宠位置与活动范围记忆

- 数据落在 `$DSH_HOME/dsh-pet/pet-state.json`（独立模式跟随所选数据目录的 `DSH_PET_DATA_DIR`），按宠物 id 分开，与 `main-config.jsonc` 分离。
- 保存内容：最近落点（拖拽松手、抛掷落地、位置指令到达、自主走位停下）和右键「限制活动区域」的固定 / 框选状态。
- 恢复与重置：重启、开机、重载配置后恢复；设置页改 `pets[].position`（角落或边距）会让保存的位置失效并回到新配置角落；「回到初始位置」只清保存的位置，「取消限制」清除活动状态；位置不在当前显示器、区域装不下宠物或中心不在显示器上时丢弃对应项。
- 写盘：落点提交后约 200ms 合并写盘，临时文件 + rename 原子替换，正常退出 / 重载 / 宿主消失前 flush；网页端内嵌宠物不参与，位置仍只在当前页面内。

## 和 DSH 共存

上游的独立模式跑起来与 DSH 无关，DSH 打开后会另开一个自己的桌宠；本分支让两者共存：

- 独立模式直接读取 DSH 的会话日志（`src/standalone/dsh-sessions/`）还原工作状态，因此 profile 里没有 dsh-pet 插件也能切档。
- 碎碎念、余额、待办提醒、工作状态与系统通知都由独立模式自带；`/pet` 等会话命令不在独立模式范围内。

## 启动与自启

- 启动方式与上游相同：绿色包（Windows `dsh-pet.exe`；Linux `dsh-pet.sh` 或 `dsh-pet.desktop`），或源码 `npm run build` 后 `npm run start:app`（Electron 形态，带看屏幕）/ `npm run standalone`（Node 形态，无抓屏）。
- 开机自启在托盘右键菜单里开关，只有独立应用形态出现：Windows 写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `DSH-Pet` 项（打包版写 exe、开发态写 exe + 入口），Linux 写 XDG autostart 目录的 `dsh-pet.desktop`，macOS 用系统登录项。

## 修改

- Windows 下桌宠窗口改成 tool 窗口：不进任务栏、不进 Alt+Tab（`runtime/electron-helper/main/windows.js`）。
- `INSTALL.md` 的独立模式「能力边界」按现状重写；`AGENTS.md` 是本机开发笔记，不是上游文档。

## 参考与依赖

- 上游：[PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（MIT），本仓库的全部基础。
- 看屏幕的思路参考社区插件 [learner202699/dsh-pet-watch](https://github.com/learner202699/dsh-pet-watch)（同类还有 [Camus2001/dsh-pet-see-live](https://github.com/Camus2001/dsh-pet-see-live)）；实现是在独立模式里重写的，没有沿用它们的文件。
- 依赖沿用上游：DeepSeek Harness（`@deepseek-ai/*`）、Electron、openai、`@anthropic-ai/sdk`、zod、`@andresaya/edge-tts`、React。
