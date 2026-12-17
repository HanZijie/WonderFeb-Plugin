# WonderFeb 外部工具安装与验证

[English](installation.en.md) · [返回技能说明](../SKILL.md)

先选任务，再准备相应工具。**打开工作台、编辑原理图和 PCB、内置快速检查、线性仿真及基础 3D 显示无需外部工程引擎。** 本页的安装命令供使用者自行选择，可能联网或写入指定目录。检测命令不会自动安装软件。

## 1. 区分三个命令入口

| 入口 | 用途 | 最小检查 |
| --- | --- | --- |
| `node` | 运行工作台、MCP 服务和插件 CLI | `node --version` 应为 22.13 或更高，`node -e "require('node:sqlite')"` 应成功退出 |
| `codex` | 注册本地插件、查看 MCP 配置。旧会话桥接也使用它的 app-server | `codex --version`、`codex plugin marketplace add --help`、`codex plugin add --help`。旧会话桥接另查 `codex app-server --stdio --help` |
| `wonderfeb` | 读取设计、检查输入和调度引擎的快捷命令。可直接用以下 Node 入口替代 | `wonderfeb --version`、`wonderfeb doctor`、`wonderfeb engine_status` |

从源码使用时，先在源码根目录按 README 构建。下列命令在**插件根目录**执行，即源码中的 `plugins/wonderfeb/` 或安装后的插件目录。每个示例里的 `node dist/cli.cjs` 都可替换为可用的 `wonderfeb`。

```sh
node dist/cli.cjs --version
node dist/cli.cjs doctor --help
node dist/cli.cjs doctor
node dist/cli.cjs engine_status
```

- `doctor` 在当前终端环境探测工具，不打开设计数据库。`engine_status` 通过 MCP 检查工作台服务使用的环境，可能按需启动本地服务。若两者不同，先核对可执行文件、环境变量和服务启动时间。
- 源码根目录的 `npm run doctor` 提供易读摘要。`node scripts/doctor.mjs --json` 输出机器可读结果。默认返回成功时仍要查看 `missing`。`node scripts/doctor.mjs --require=freecad,stepup` 将两项设为必需，缺项返回 2，运行环境或参数错误返回 1。
- 本源码包使用项目内 CLI，不提供全局安装脚本。下文和技能示例中的 `wonderfeb` 是命令简写。未配置快捷命令时，直接在插件根目录用 `node dist/cli.cjs` 执行。
- 如果缺少 Codex CLI，请按 [OpenAI CLI 安装说明](https://developers.openai.com/codex/cli/)操作。应用商店、终端和桌面宿主使用的版本可能不同。能打印版本只说明程序能启动。还要确认命令帮助、`codex mcp get wonderfeb --json` 和宿主内的 `wonderfeb_workbench` 面板。

## 2. 程序查找规则和分平台配置

默认工具根目录为当前用户目录下的 `.wonderfeb-plugin/engines`，可通过 `WONDERFEB_ENGINES` 指定另一处**绝对目录**。下文用 `E` 表示该目录。程序路径变量填写可执行文件，目录变量填写目录。不要把参数或引号作为变量值的一部分。

对命令行程序，优先采用显式设置，然后检查插件约定位置和部分 macOS 应用路径，最后尝试 PATH。显式设置失效时不会悄悄改用其他版本。Python 工具使用指定的解释器或下表默认解释器，不自动选择系统 `python`。

| 工具 | 显式设置 | 未显式设置时的主要入口 |
| --- | --- | --- |
| Codex | `WONDERFEB_CODEX` | 用户目录 `.local/bin/codex`，然后 PATH。此设置用于插件调用，手动敲 `codex` 仍依赖终端 PATH |
| KiCad | `WONDERFEB_KICAD_CLI` | `E/kicad/bin/kicad-cli`，macOS 另查 KiCad 应用包，再尝试 PATH |
| kicad-tools | `WONDERFEB_KICAD_TOOLS` | `E/kicad-tools/bin/kicad-tools`，Windows 为 `Scripts/kicad-tools.exe`，然后 PATH |
| ngspice | `WONDERFEB_NGSPICE` | `E/ngspice/bin/ngspice`，macOS 另查常用包管理器位置，再尝试 PATH |
| Freerouting | `WONDERFEB_FREEROUTING` | `E/freerouting/freerouting-cli`，然后 PATH |
| SolidCraft | `WONDERFEB_SOLIDCRAFT` | `E/solidcraft/solidcraft-cli`，macOS 另查应用包，再尝试 PATH |
| CadQuery 与 OCP | `WONDERFEB_CADQUERY_PYTHON` | `E/cadquery/bin/python`，Windows 为 `E/cadquery/Scripts/python.exe` |
| FreeCAD | `WONDERFEB_FREECAD_ROOT`、`WONDERFEB_FREECAD_PYTHON` | macOS 应用资源目录，其他平台为 `E/freecad`。默认解释器在根目录的 `bin/python` 或 `bin/python.exe`，工作进程将根目录的 `lib` 加入 Python 搜索路径 |
| KiCad StepUp | `WONDERFEB_STEPUP_ROOT` | `E/stepup`，沿用 FreeCAD 解释器 |
| tscircuit | `WONDERFEB_ENGINES` | `E/tscircuit/node_modules`，由当前 Node 加载 |

### macOS 与 Linux

用 `command -v` 查找已有命令。仅对已确认存在的工具设置变量。以下是当前终端的示例，使用其他位置时请替换。若 PATH 已能解析所需版本，通常不需要重复配置。

```sh
command -v node
command -v codex
command -v kicad-cli
command -v ngspice
export WONDERFEB_ENGINES="$HOME/.wonderfeb-plugin/engines"
```

macOS 的常见应用包布局如下。请先确认文件存在，再使用对应行。

```sh
export WONDERFEB_KICAD_CLI="/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli"
export WONDERFEB_FREECAD_ROOT="/Applications/FreeCAD.app/Contents/Resources"
export WONDERFEB_FREECAD_PYTHON="$WONDERFEB_FREECAD_ROOT/bin/python"
```

Linux 发行版可能将 Python 和 FreeCAD 模块拆包。选择能导入这两个模块的解释器，按实际安装位置设置根目录。下例中的路径只作示意。

```sh
export WONDERFEB_KICAD_CLI="/actual/bin/kicad-cli"
export WONDERFEB_FREECAD_ROOT="/actual/freecad"
export WONDERFEB_FREECAD_PYTHON="/actual/bin/python3"
```

### Windows PowerShell

优先选择原生 `.exe`。快捷方式、PowerShell 别名、`.cmd` 包装脚本和 GUI 启动器不能保证能被插件无 shell 启动。以下示例中的路径需替换为实际值。

```powershell
Get-Command node.exe, codex.exe, kicad-cli.exe -CommandType Application
$env:WONDERFEB_ENGINES = Join-Path $HOME '.wonderfeb-plugin\engines'
$env:WONDERFEB_KICAD_CLI = 'C:\Tools\KiCad\bin\kicad-cli.exe'
$env:WONDERFEB_FREECAD_ROOT = 'C:\Tools\FreeCAD'
$env:WONDERFEB_FREECAD_PYTHON = 'C:\Tools\FreeCAD\bin\python.exe'
& $env:WONDERFEB_KICAD_CLI version
```

这些设置只影响当前终端及之后从它启动的子进程。桌面宿主可能使用独立的进程环境。不要把个人路径、登录信息或令牌写入共享的插件清单。将设置传给实际启动进程，重启服务后在“引擎管理”中点“重新检测”。默认状态会短暂缓存，手动重新检测可刷新。

## 3. 按任务安装与验收

### 电气检查与布线

1. **KiCad DRC / ERC**。在 [KiCad 官方下载页](https://www.kicad.org/download/)选系统版本，安装带 CLI 的发行包。检查 `kicad-cli version`、`kicad-cli pcb drc --help`、`kicad-cli sch erc --help` 和 `kicad-cli sch export netlist --help`。适配器要求主版本至少为 8，检查 JSON 报告，ERC 还要能导出 `kicadxml`。带铜区的 DRC 需要 `--refill-zones`。参见 [KiCad CLI 手册](https://docs.kicad.org/10.0/en/cli/cli.html)。
2. **铜层连通与线长**。在独立 Python 环境中按 [kicad-tools 项目页](https://pypi.org/project/kicad-tools/0.30.0/)安装，可用该环境的 `python -m pip install kicad-tools==0.30.0`。将 `WONDERFEB_KICAD_TOOLS` 指向生成的可执行文件。检查 `kicad-tools --version`、`kicad-tools net-status --help` 和 `kicad-tools analyze trace-lengths --help`。项目有铜区时还需要 KiCad 支持 `--refill-zones` 和 `--save-board`，插件在临时副本上处理。
3. **多层自动布线**。在 [Freerouting 发行页](https://github.com/freerouting/freerouting/releases/tag/v2.6.0)选匹配系统和架构的原生 CLI，解压后指向 `freerouting-cli`，检查 `freerouting-cli --help`。此适配器不直接运行 JAR 或桌面程序。缺失时仍可手动布线或使用内置单层 PathFinder。

### 仿真与编译

- **ngspice**。按 [官方平台说明](https://ngspice.sourceforge.io/download.html)选择 Windows 发行包、Linux 发行版软件包或 macOS 的可用软件包。确认 `ngspice -n -v` 返回版本。先运行示例的瞬态仿真，再根据设计目标设置验收上下限。算出波形但没有验收范围时，结果可能为 `unrated`。
### tscircuit 与八项联合复核

**tscircuit 是独立的可选工具，八项联合复核需要它。** 根目录的 `npm ci` 不会准备这组模块。仓库不提供这组依赖的锁文件、自动安装器或一键安装命令。请沿用经审核的 [tscircuit 环境](https://docs.tscircuit.com/)，按工作进程需要准备兼容的模块及其运行依赖。全局 `tsci` 命令不能替代这些模块。

1. 将 `WONDERFEB_ENGINES` 设为工具根目录 `E`，也可使用默认的 `.wonderfeb-plugin/engines`。工作进程从 `E/tscircuit/node_modules/` 加载 `@tscircuit/core/dist/index.js`、`react/index.js` 和 `circuit-to-svg/dist/index.js`。
2. 从源码根目录运行 `node scripts/doctor.mjs --require=tscircuit`。若只有已安装的插件目录，运行 `node dist/cli.cjs doctor`，查看 `tools` 中 `tscircuit` 的 `available`。设置变更后重启服务，在“引擎管理”中点“重新检测”。
3. 若探测失败，电路编译、引脚与网络映射及对应的增量候选不可用。内置快速检查、线性仿真和其他满足条件的单项引擎仍可使用。

八项包括 KiCad ERC、KiCad DRC、kicad-tools、tscircuit、ngspice、CadQuery、FreeCAD 和 StepUp。缺少 tscircuit 时，CLI 的 `review_board` 及以 `review` 为目标的 `run_check` 在预检时返回 `blocked`，整批不入队。工作台或 MCP 的 `review_project` 可以提交批次，但编译任务会失败，整批不能判为通过。请用 `run_check` 单独执行具备条件的项目。七项通过也不能替代完整八项复核。

### 机械建模与原生几何

- **CadQuery 和 OCP**。按 [CadQuery 安装指南](https://cadquery.readthedocs.io/en/stable/installation.html)建立单独环境。以下为可选的 macOS/Linux 示例。请先确认 `WONDERFEB_ENGINES` 已按上文设置，且目标目录尚未使用。Windows 可用 `py -3.12 -m venv` 创建环境，并选择该环境的 `Scripts\python.exe`。

```sh
python3.12 -m venv "$WONDERFEB_ENGINES/cadquery"
export WONDERFEB_CADQUERY_PYTHON="$WONDERFEB_ENGINES/cadquery/bin/python"
"$WONDERFEB_CADQUERY_PYTHON" -m pip install cadquery==2.8.0
"$WONDERFEB_CADQUERY_PYTHON" -I -B -c "import cadquery, OCP; print(cadquery.__version__)"
```

批量实体用 CadQuery，原生文件导入、几何重建和表面点投影使用 OCP。两者分别探测，`ocp` 检查会加载原生几何工作进程所用的具体绑定。OCP 是导入名，不要仅凭这个名字选择同名软件包。

- **FreeCAD**。从 [FreeCAD 官方页面](https://www.freecad.org/download/)安装后设置根目录与匹配的 Python。用 `"$WONDERFEB_FREECAD_PYTHON" -I -B -c "import sys; sys.path.insert(0,sys.argv[1]); import FreeCAD, Part; print(FreeCAD.Version()[:3])" "$WONDERFEB_FREECAD_ROOT/lib"` 核对导入。Windows 可直接运行 `node scripts/doctor.mjs --require=freecad`。如果 GUI 能启动但导入失败，检查 Python 版本、架构和模块目录。批量建模只有请求 `verifyFreeCAD` 时才追加 FreeCAD 复核。
- **KiCad StepUp**。准备 [上游模块](https://github.com/easyw/kicadStepUpMod)，指向同时包含 `kicad_parser.py` 和 `fcad_parser/sexp_parser/sexp_parser.py` 的目录。在源码根目录运行 `node scripts/doctor.mjs --require=freecad,stepup`。插件通过 FreeCAD Python 导入解析器，单独安装 KiCad CLI 不能替代它。
- **SolidCraft**。从 [发行页](https://github.com/tangency-labs/solidcraft/releases/tag/v0.65.0)选择能提供 `solidcraft-cli` 的包，检查 `solidcraft-cli --version`。实体重建和离散运动采样依赖该 CLI。默认还会尝试 FreeCAD 和适用的 KiCad DRC 复核，缺失的附加复核可能记录为 `NOT_CHECKED`，不可当作通过。

## 4. 验证一次完整流程

在插件根目录运行 `node dist/cli.cjs doctor`。关注 `available`、`version`、`via`、`settings`、`reason`。`not_found` 表示程序或必需文件缺失，`not_executable` 表示权限不足，`invalid_path` 表示显式路径格式错误，`probe_failed` 需进一步核对导入、子命令和版本。CLI 不会代为登录或安装。

以下为 POSIX shell 示例。先用 `list_projects` 和 `read_product` 查到示例工程 ID、版本及板 ID，再替换占位符。也可将 JSON 单独保存在用户控制的参数文件中，通过 `@文件名` 传入，避免 Windows 命令行引号差异。

```sh
node dist/cli.cjs list_projects
node dist/cli.cjs read_product '{"id":"<project-id>"}'
node dist/cli.cjs preflight '{"id":"<project-id>","scope":{"boardId":"<board-id>"},"target":"kicad-drc"}'
node dist/cli.cjs run_check '{"id":"<project-id>","revision":1,"scope":{"boardId":"<board-id>"},"target":"kicad-drc"}'
```

请将示例中的 `1` 替换为当前版本。`blocked` 表示尚未启动，先看 `blockers`。`not_probed` 表示跳过了工具探测。任务完成后仍要核对 `verdict`、错误、警告及未覆盖项。没有 KiCad 时可以先改用 `quick`。内置线性仿真目标为 `quick_simulation`。

## 5. 验证边界

以下为开发副本在 macOS Apple Silicon 上使用已有环境的验证记录，精简发行版未做全新安装验证。已检查 Node.js 26.0.0、npm 11.17.0、Codex CLI 0.177.4、KiCad CLI 10.0.8、kicad-tools 0.30.0、ngspice 47、Freerouting CLI 2.6.0、SolidCraft CLI 0.65.0、CadQuery 2.8.0、OCP 7.9.3.1、FreeCAD 1.1.4、StepUp 11.09.6（解析器 2.3.6）和 tscircuit core 0.0.2533。浏览器验证使用现有 Chrome 159。版本号是实测记录，不是完整兼容范围。

Linux、Windows 和 Intel Mac 的示例只作配置参考。尚未验证全新安装、其他工具版本、所有安装布局、真实账号登录及所有桌面宿主版本。诊断通过后仍需用目标设计复核。
