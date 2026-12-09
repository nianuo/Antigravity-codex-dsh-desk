# Antigravity-codex-dsh-desk

> **Antigravity Codex DSH Desk** is an Antigravity plugin that lets you control ChatGPT Codex and DeepSeek Harness sub-agents from one panel — adjust model, reasoning effort, permissions and timeouts, and check Codex 5-hour/weekly quota plus DeepSeek balance and daily usage at a glance. Install with `npx -y github:nianuo/Antigravity-codex-dsh-desk` (Node.js 22+). Full documentation below is in Chinese.

子代理控制台的插件 ID 为 `antigravity-codex-dsh-desk`。[GitHub 仓库](https://github.com/nianuo/Antigravity-codex-dsh-desk)

## 效果预览

| Codex (GPT) 面板 | DeepSeek Harness 面板 |
| :---: | :---: |
| ![Codex (GPT) 面板预览](docs/preview-codex.png) | ![DeepSeek Harness 面板预览](docs/preview-dsh.png) |

## 安装与更新

准备 Node.js 22 或以上版本及支持 MCP Apps 的 Antigravity。运行任务需要对应的 Codex CLI 或 DeepSeek Harness。macOS 使用系统 zsh 和插件已有的 Node.js，Windows 使用 PowerShell。

Windows 上的 Codex 实时额度刷新兼容 Microsoft Store 版 `codex.exe` 和 `npm i -g @openai/codex` 安装的 CLI。控制台会自动识别 npm 生成的 `codex.cmd`，无需手动指定 `.exe`。

### 方式一：npx 一键安装 / 无损升级（推荐）

```sh
npx -y github:nianuo/Antigravity-codex-dsh-desk
```

命令默认安装到 `~/.gemini/config/plugins/antigravity-codex-dsh-desk`，自动安装依赖并构建界面。更新时重复执行同一命令，原有 `data/` 里的个人设置、自定义壁纸和构图坐标会完整保留。

从旧版升级时，如果默认安装位置下的新目录还没有 `data/`，安装器会复制同级 `codex-sol-desk/data/` 的全部内容。`--dry-run` 可预览迁移计划。确认新控制台中的设置和壁纸后，可以手动移除旧目录 `codex-sol-desk`，避免侧边栏显示重复入口。

| 参数 | 作用 |
| --- | --- |
| `--dir <path>` | 指定目标目录，优先于 `ANTIGRAVITY_PLUGIN_DIR`。含空格的路径请加引号。 |
| `--dry-run` | 预览文件和操作步骤。 |
| `--skip-npm` | 仅复制插件文件，跳过依赖安装和 UI 构建。 |
| `--uninstall` | 移除插件代码和构建产物，保留 `data/`。 |
| `--uninstall --purge-data` | 连同 `data/` 一起删除安装目录。 |
| `--help` 或 `-h` | 查看命令行帮助。 |

```sh
npx -y github:nianuo/Antigravity-codex-dsh-desk --dry-run --dir "./插件目录"
npx -y github:nianuo/Antigravity-codex-dsh-desk --uninstall
```

PowerShell 如果拦截 `npx.ps1`，可使用 `npx.cmd` 执行相同参数。

### 方式二：手动 Git 克隆安装

```powershell
$checkout = Join-Path $HOME '.gemini/config/plugins/antigravity-codex-dsh-desk'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $checkout) | Out-Null
git clone https://github.com/nianuo/Antigravity-codex-dsh-desk.git $checkout
Set-Location $checkout
npm.cmd install --include=dev --no-audit --no-fund
node scripts/build-ui.mjs
```

在 Mac 的终端中可用：

```sh
git clone https://github.com/nianuo/Antigravity-codex-dsh-desk.git
node Antigravity-codex-dsh-desk/bin/install.mjs
```

安装后，在 Antigravity 中启用插件，从侧栏打开「子代理控制台」，也可以调用 `open_agent_desk`。如果 Antigravity 已开启，重启应用或在 MCP Servers 设置中刷新 `antigravity-codex-dsh-desk_desk`。MCP 入口定义见 [mcp_config.json](mcp_config.json)。

## 核心特性

在面板里管理 Codex 和 DSH（DeepSeek Harness）子代理，并查看 Codex 5 小时与一周额度、DeepSeek 余额和当日用量。

- **单代理自动探测**在打开控制台时检测本机 CLI。首次打开且仅安装其中一个 CLI 时，控制台会启用已安装的代理并保存开关设置，缺失的 CLI 会在对应页签显示提示。仅安装 DSH 时，控制台默认打开 DSH 页签。已有设置文件时沿用保存的开关。
- **双代理控制**可独立启停 Codex 与 DeepSeek Harness，分别设置模型、推理强度、权限和超时。
- **DSH 推理档位**默认使用 `off`（关闭思考）。在 Codex 额度不足、需要 DSH 替补且任务需要推理时，推荐使用 `low`。DeepSeek 官方渠道支持 `off` / `low` / `high` / `max`。Qwen、GLM 等第三方兼容渠道按 DSH 桌面版 `cordis.patch.yml` 中的 `reasoningEfforts` 声明启用对应档位，未声明时禁用档位选择。
- **三套主题**包括「风绫 / 花月 / 墨月」。风绫默认横幅是原创 SVG 插画，也可以上传自己的图片，拖动调整构图、微调缩放并保存。
- **Codex 极速推理**为支持的模型启用 `service_tier="priority"`，适用模型的速度约为 1.5× 或 2×，具体取决于模型。面板也可将模型、推理强度和速度档位同步到 Codex 全局 `config.toml`。
- **双保险超时**同时监控无输出时长与任务总时长。关闭代理时启动脚本返回 `42`，触发超时后终止进程树并返回 `124`。
- **DSH 单轮思考超时熔断**默认阈值为 60 秒。单轮持续思考达到阈值时终止进程树并返回退出码 `125`，可通过 `maxThinkingSec` 调整，设为 `0` 可关闭熔断。
- **DeepSeek 实时余额与峰谷价**可手动刷新余额，失败后回退到本地账本。面板按北京时间显示 DeepSeek 官方渠道下一次峰谷价切换的倒计时，内置 2026–2027 年国务院官方节假日表，2028 年及以后按农历和节气规则离线推算。周末（含调休补班）均按全天谷价计算。可在 `data/holidays.json` 中覆盖指定年份的放假安排，例如 `{"2028":[["2028-01-01","2028-01-03"],"2028-06-09"]}`。日期区间包含起止两天，只有包含有效条目的年份才会覆盖内置或推算安排。

## 常用命令

### Windows 上运行任务

在插件目录下使用 PowerShell 运行子代理。两个脚本均默认读取 `data/settings.json`，并接受 `-WorkDir` 和 `-PromptFile`。

```powershell
.\scripts\run-codex-sol.ps1 -Prompt '检查当前目录的项目结构' -Mode read-only
.\scripts\run-dsh-agent.ps1 -Prompt '总结当前目录的 README' -Mode read-only
```

### macOS 上运行任务

Mac 使用系统自带的 `/bin/zsh` 启动任务，复用插件已有的 Node.js 22+。安装器在 Mac 上复制原生启动器，直接调用 Codex 或 DSH。Finder 启动的 Antigravity 若提示找不到 Node，可将已安装插件 `mcp_config.json` 的 `command` 改为 `command -v node` 输出的完整路径，再刷新 MCP 服务。

```sh
run="$HOME/.gemini/config/plugins/antigravity-codex-dsh-desk/scripts/run-agent-macos"
"$run" codex --cwd "$PWD" --mode read-only --prompt '概述当前项目'
"$run" dsh --cwd "$PWD" --mode read-only --prompt-file task.md --output-file summary.md
```

入口读取面板保存的模型、渠道、推理强度和超时设置。单次调用可传 `--model`、`--effort`、`--timeout`、`--total-timeout`、`--session-id`、`--json`；DSH 还接受 `--provider` 和 `--max-thinking-sec`。Mac 依次检查显式 CLI 路径、用户及系统 Applications 内的桌面 App、PATH。装有 ChatGPT 时默认使用其自带的 Codex。使用 `deepseek-account` 时，每次任务都需要用户在本机交互式终端确认，非交互调用以退出码 77 返回。

## 环境变量

请在启动 Antigravity 或调用脚本之前设置需要覆盖的变量。通常只需要填写未被自动发现的目录或程序路径。

| 变量 | 用途 | 默认行为 |
| --- | --- | --- |
| `ANTIGRAVITY_PLUGIN_DIR` | 一键安装、升级或卸载的目标目录 | 使用 `~/.gemini/config/plugins/antigravity-codex-dsh-desk` |
| `AGENT_DESK_DATA_DIR` | MCP 服务的数据目录，`--data-dir` 优先 | 使用插件内的 `data/` |
| `AGENT_DESK_APP_HTML` | MCP 服务加载的界面文件 | 使用插件内的 `dist/app.html` |
| `CODEX_HOME` | Codex 配置、模型缓存与会话目录 | 使用 `~/.codex` |
| `CODEX_BIN` | Codex CLI 的路径。Windows 上的控制台支持原生程序、批处理 shim 和可自动补全后缀的路径 | macOS 优先检测桌面 App，再查 PATH。Windows 检查 PATH、应用包和 npm 全局目录 |
| `DSH_HOME` | DSH 桌面配置、账本与凭据目录 | 使用 `~/.dsh` |
| `DSH_CLI_PATH` | DSH CLI 的完整路径 | macOS 优先检测 DeepSeek Harness.app，再查 PATH。Windows 检查 PATH、卸载注册表和常见安装目录 |

Windows 脚本可通过 `-CodexPath` 或 `-DshPath` 指定本次调用使用的 CLI，也可通过 `-SettingsPath` 指定面板设置文件。

## 安全与隐私

面板、MCP 服务和设置文件均在本地运行，默认从磁盘读取额度与余额，后台零网络轮询。峰谷价倒计时在面板内更新。

插件不上传或打印密钥和凭据。手动查询实时额度或余额时，Codex 或 DeepSeek 使用现有登录态或 API 凭据完成相应服务的认证。代理任务由相应 CLI 与所选服务通信。个人设置、自定义横幅与构图保存在 `data/`，该目录默认由 Git 忽略。

## 本地开发与测试

```sh
npm run build:ui
npm test
```

构建产物位于 `dist/app.html`。安装依赖后，可离线运行测试。后端测试使用临时目录模拟 Codex 会话、模型缓存、DSH 渠道和账本，模拟实时余额接口，并启动本地 MCP stdio 进程验证工具与 UI 资源。安装器测试覆盖预览、全新安装、保留个人配置的升级和卸载。

## 更新日志

### v1.4.2 (2026-12-09)

- 修复单窗口周额度误归入 5 小时窗口的问题：当账号仅有周额度、无 5 小时窗口时，自动归入周额度并隐藏空的 5 小时卡片，单列满宽直接展示「一周（7 天）余额」；兼容秒级窗口时长字段及按重置时间推断。
- 新增 macOS 原生支持（PR #2，感谢 `@ShiinaWong`）：在 Mac 上通过系统 `/bin/zsh` 与 Node.js 直接运行 Codex 和 DeepSeek Harness，自动识别桌面端 App 内置 CLI，支持 POSIX 进程组超时回收与 `deepseek-account` 终端逐次确认。

### v1.4.1 (2026-12-01)

- DeepSeek 峰谷价新增 2027 年国务院官方放假表，2028 年及以后按农历和节气规则离线推算。支持通过 `data/holidays.json` 覆盖指定年份的放假安排。
- README 新增更新日志。

### v1.4.0

- 修复 Windows 上通过 `npm i -g @openai/codex` 安装时的实时额度刷新。跳过无后缀 POSIX shim，优先通过当前 Node 直接启动 `codex.js`，缺失时回退到 `cmd.exe` 包装。
- DSH 推理档位默认设为 `off`，支持全渠道可控档位。新增 DSH 单轮思考超时熔断，默认 60 秒，退出码 `125`。

### v1.3.0

- 插件更名为 `antigravity-codex-dsh-desk`，支持单代理自动探测，并自动迁移旧目录 `codex-sol-desk/data/`。
- DSH 面板更名为 DeepSeek Harness，新增推理强度配置。

### v1.2.0

- 新增 `npx -y github:nianuo/Antigravity-codex-dsh-desk` 一键安装和无损升级，提供卸载器，并补齐离线单元测试。

### v1.1.0

- 首发双子代理控制台（Codex + DSH），提供风绫、花月、墨月三套主题及可拖拽横幅。
- 支持 Codex 极速推理与实时额度刷新、DeepSeek 实时余额与峰谷价倒计时，以及双保险超时控制。

## 许可证

项目采用 [MIT 许可证](LICENSE)。
