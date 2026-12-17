# WonderFeb Plugin

[English](README.en.md) · [MIT 许可证](LICENSE) · [外部工具安装与排障](plugins/wonderfeb/skills/wonderfeb/references/installation.md) · [技能与命令索引](plugins/wonderfeb/skills/wonderfeb/SKILL.md)

WonderFeb 1.0.0 是一个本地硬件设计工作台。可以在 Codex 中打开，也可以在本机浏览器中使用。**编辑原理图、布置 PCB、手动布线、查看基础 3D 外形、运行快速检查和线性仿真，均可先不安装 KiCad、FreeCAD 或其他工程软件。**

## 1. 准备插件

| 使用方式 | 必需条件 |
| --- | --- |
| 从源码构建 | [Node.js](https://nodejs.org/en/download) 22.13 或更高版本，需提供 `node:sqlite`。另需 npm 与根目录锁文件指定的依赖 |
| 在本机浏览器中使用 | 已构建的工作台、上述 Node.js 环境和现代浏览器。完整三维显示需要 WebGL。无需 Codex CLI |
| 在 Codex 中使用 | 已构建的插件、宿主可调用的 `node`、支持本地插件与 MCP Apps 的 Codex 客户端。使用下方命令安装时还需要 [Codex CLI](https://developers.openai.com/codex/cli/) |
| 独立使用 WonderFeb 命令行 | Node.js 和构建产物。在源码根目录用 `node plugins/wonderfeb/dist/cli.cjs` 即可，无需全局安装 |

在源码根目录执行命令。先确认 Node.js、SQLite 和 npm 可用。

```sh
node --version
node -e "require('node:sqlite')"
npm --version
```

**仅在新的源码副本中且需要准备依赖时**，由使用者明确执行 `npm ci --include=optional --ignore-scripts --no-audit --no-fund`。[npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci) 会替换现有 `node_modules`，可能联网获取依赖。保留 esbuild 的平台可选包。依赖已就绪时直接构建。以下命令不会代装工程软件。

```sh
npm run build
node plugins/wonderfeb/dist/cli.cjs --version
npm run doctor
```

预期版本为 `1.0.0`。诊断显示 `[--]` 时，先查下表确认自己是否需要该功能。若尚未构建，`node scripts/doctor.mjs` 也能检查运行环境和构建缺项。

### 本机浏览器

运行 `npm start`，访问 [本地工作台](http://127.0.0.1:41774/)。打开示例板，切换原理图与 PCB 布局，再查看快速检查。结束时在启动服务的终端按 Ctrl+C。默认项目库位于当前用户目录下的 `.wonderfeb-plugin/projects.sqlite`。需要独立库时同时设置 `WONDERFEB_HOME` 和未占用的 `WONDERFEB_PORT`。

### Codex 插件

先参照 [OpenAI 的本地插件说明](https://developers.openai.com/codex/plugins/build/)。保持在已构建的源码根目录，先执行前两行查看 CLI 是否支持相关子命令。确认后再执行注册与安装命令。

```sh
codex --version
codex plugin --help
codex plugin marketplace add .
codex plugin add wonderfeb@wonderfeb-plugin
codex plugin list --marketplace wonderfeb-plugin --json
codex mcp get wonderfeb --json
```

检查 `wonderfeb` 已启用，服务指向这份插件的 `dist/mcp.cjs`。若已有同名插件，先核对来源，避免同时启用冲突的入口。桌面客户端也可从插件目录选择本地来源。刷新客户端并新建对话，请 Codex “调用 `wonderfeb_workbench` 打开 WonderFeb”。命令行检查成功后，仍需单独确认宿主能显示面板。

## 2. 按功能选择外部工具

| 需要的功能 | 手动准备 | 配置与检查 |
| --- | --- | --- |
| PCB DRC、原理图 ERC | 安装 [KiCad](https://www.kicad.org/download/)，使用 [`kicad-cli`](https://docs.kicad.org/10.0/en/cli/cli.html)。适配器要求 8+，还检查子命令和报告格式 | `WONDERFEB_KICAD_CLI`，运行 `kicad-cli version` |
| 网络连通与走线长度 | 单独安装 [kicad-tools](https://pypi.org/project/kicad-tools/0.30.0/)。有铜区时还需支持回填与保存的 KiCad CLI | `WONDERFEB_KICAD_TOOLS`，运行 `kicad-tools --version` |
| SPICE 瞬态、直流、交流和验收 | 按平台准备 [ngspice](https://ngspice.sourceforge.io/download.html) 命令行程序 | `WONDERFEB_NGSPICE`，运行 `ngspice -n -v` |
| 多层自动布线 | 选用 [Freerouting 原生 CLI](https://github.com/freerouting/freerouting/releases/tag/v2.6.0) | `WONDERFEB_FREEROUTING`，运行 `freerouting-cli --help` |
| 实体重建、干涉与运动采样 | 使用 [SolidCraft CLI](https://github.com/tangency-labs/solidcraft/releases/tag/v0.65.0)。独立复核另用 FreeCAD，适用时还用 KiCad | `WONDERFEB_SOLIDCRAFT`，运行 `solidcraft-cli --version` |
| 批量建模、原生几何 | 在独立 Python 环境安装 [CadQuery](https://cadquery.readthedocs.io/en/stable/installation.html)。STEP、IGES、BREP 导入与表面操作需 OCP 绑定 | `WONDERFEB_CADQUERY_PYTHON` 指向解释器。分别检查 `cadquery` 与 `ocp` |
| 独立实体验证 | 安装 [FreeCAD](https://www.freecad.org/download/)，选择能导入 `FreeCAD` 与 `Part` 的 Python | `WONDERFEB_FREECAD_ROOT` 和 `WONDERFEB_FREECAD_PYTHON`。单有图形界面或 `FreeCADCmd` 不足以证明可用 |
| 从 PCB 重建板体、铜层 | 先配好 FreeCAD，再准备 [KiCad StepUp](https://github.com/easyw/kicadStepUpMod) 解析器 | `WONDERFEB_STEPUP_ROOT` 指向包含 `kicad_parser.py` 的目录，检查 `stepup` |
| 电路编译 | 可选的 [tscircuit](https://docs.tscircuit.com/) 适配器需要另行准备、审核的本地依赖。此源码包不提供该依赖集 | 准备好环境后检查 `tscircuit`，详见[工具指南](plugins/wonderfeb/skills/wonderfeb/references/installation.md) |

**完整八项联合复核需要 tscircuit。** 根目录 `npm ci` 不会安装它。已有兼容依赖时，在源码根目录用 `node scripts/doctor.mjs --require=tscircuit` 核对。缺少它时，CLI 的 `review_board` 和 `run_check` 的 `review` 目标在预检时返回 `blocked`，不创建整批任务。工作台和 MCP `review_project` 可提交批次，但编译项会失败，整批不能全部通过。其他可用检查仍可单独执行。

## 3. 定位 CLI 并验收

- macOS、Linux 可用 `command -v kicad-cli` 定位。Windows PowerShell 可用 `Get-Command kicad-cli.exe -CommandType Application`。如果工具不在 PATH，按安装指南指定绝对路径。Python 模块需使用实际运行插件时选用的解释器。
- 在源码根目录运行 `npm run doctor -- --require=kicad-drc,kicad-erc` 或 `npm run doctor -- --require=freecad,stepup`。只将自己需要的工具列为必需。默认检查不因可选项缺失而失败。缺少指定工具时退出码为 2。
- 环境变量需对启动 Codex 或工作台的进程可见。修改后重启相应进程，在“引擎管理”中点“重新检测”。可用 `node plugins/wonderfeb/dist/cli.cjs engine_status` 查看服务端实际结果。终端和桌面程序可能继承不同的 PATH。
- 工具缺失时，对应的单项运行按钮会禁用。`preflight` 可列出阻塞原因，`run_check` 遇到阻塞不会排队。直接提交的引擎任务仍可能记录失败，复核中未执行的项目不能算通过。请用示例设计实际运行所需功能。

**验证范围。** 开发副本曾在 macOS Apple Silicon 上使用已有工具做过本地验证。Linux、Windows、Intel Mac、全新安装和其他版本组合均待验证。详见[分平台配置、实测版本和限制](plugins/wonderfeb/skills/wonderfeb/references/installation.md)。

## 数据和许可

本机项目、历史与草稿由本地服务管理。通过 Codex 工具读取的内容及选点引用可能进入对应对话。请先确认要共享的设计和引用范围。快速检查与几何近似不能替代实物和制造复核。

WonderFeb Contributors 以 [MIT 许可证](LICENSE) 发布本项目自有代码、文档、品牌图标和界面译文。第三方组件及图标沿用各自的许可，详见[第三方声明](THIRD_PARTY.md)。分发构建产物时，请一并保留 `plugins/wonderfeb/dist/THIRD_PARTY_NOTICES.txt`。可选工程工具及单独安装的依赖需另行核对许可。

仓库公开提供源码。请在注册本地插件前完成构建。`package.json` 的 `private: true` 用于防止误发到 npm。
