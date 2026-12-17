# WonderFeb tool setup and verification

[简体中文](installation.md) · [Skill index](../SKILL.md)

Choose the task first. **Opening the workbench, editing schematics and boards, quick checks, linear simulation and basic 3D display need no external engineering suite.** Optional installation steps can download files or write to the selected directory. Diagnostic commands do not install anything.

## 1. Identify the command you need

| Entry point | Role | First check |
| --- | --- | --- |
| `node` | Runs the workbench, MCP server and WonderFeb CLI | `node --version` should be 22.13 or newer. `node -e "require('node:sqlite')"` should exit successfully |
| `codex` | Manages local plugins and MCP registration. The legacy chat bridge also uses its app-server | `codex --version`, `codex plugin marketplace add --help` and `codex plugin add --help`. For the legacy bridge also check `codex app-server --stdio --help` |
| `wonderfeb` | Optional shortcut for inspecting designs, checking inputs and running engines | `wonderfeb --version`, `wonderfeb doctor` and `wonderfeb engine_status` |

For a source copy, build from the source root as described in the README. Run the commands below from the **plugin root**, the `plugins/wonderfeb/` directory in the source tree or the installed plugin directory. Substitute `wonderfeb` for `node dist/cli.cjs` if you have the shortcut.

```sh
node dist/cli.cjs --version
node dist/cli.cjs doctor --help
node dist/cli.cjs doctor
node dist/cli.cjs engine_status
```

- `doctor` uses the current shell environment and does not open a design database. `engine_status` checks the workbench service through MCP and can start the local service. If the results differ, check the executables, environment variables and when the service started.
- At the **source root**, `npm run doctor` prints a readable summary. `node scripts/doctor.mjs --json` reports structured results. Check `missing` even on success. `node scripts/doctor.mjs --require=freecad,stepup` makes those two tools mandatory. Missing required tools return 2. A failed runtime check or invalid arguments return 1.
- This source package uses the local CLI and includes no global installer. The skill examples abbreviate the command to `wonderfeb`. From the plugin root, replace it with `node dist/cli.cjs` if needed.
- For a missing Codex CLI, follow the [OpenAI CLI guide](https://developers.openai.com/codex/cli/). A version string only confirms that the executable launches. Check the help commands, `codex mcp get wonderfeb --json` and the actual `wonderfeb_workbench` panel in the host.

## 2. Locate the executable for each platform

The default engine directory is `.wonderfeb-plugin/engines` under your home directory. Set `WONDERFEB_ENGINES` to an absolute directory to override it. The table uses `E` for that directory. Set executable variables to files and root variables to directories. Do not include options or literal quotation marks in the values.

For command-line tools an explicit override wins, followed by known locations including some macOS app bundles, then PATH. An invalid override does not silently select another version. Python workers use the specified interpreter or their configured default without guessing a system Python.

| Tool | Explicit setting | Main fallback locations |
| --- | --- | --- |
| Codex | `WONDERFEB_CODEX` | `.local/bin/codex` under your home directory, then PATH. The setting affects plugin calls. Typing `codex` in your terminal still uses the shell's PATH |
| KiCad | `WONDERFEB_KICAD_CLI` | `E/kicad/bin/kicad-cli`, KiCad app bundles on macOS, then PATH |
| kicad-tools | `WONDERFEB_KICAD_TOOLS` | `E/kicad-tools/bin/kicad-tools` or `Scripts/kicad-tools.exe` on Windows, then PATH |
| ngspice | `WONDERFEB_NGSPICE` | `E/ngspice/bin/ngspice`, common macOS package locations, then PATH |
| Freerouting | `WONDERFEB_FREEROUTING` | `E/freerouting/freerouting-cli`, then PATH |
| SolidCraft | `WONDERFEB_SOLIDCRAFT` | `E/solidcraft/solidcraft-cli`, app bundles on macOS, then PATH |
| CadQuery and OCP | `WONDERFEB_CADQUERY_PYTHON` | `E/cadquery/bin/python` or `E/cadquery/Scripts/python.exe` on Windows |
| FreeCAD | `WONDERFEB_FREECAD_ROOT`, `WONDERFEB_FREECAD_PYTHON` | The app resources directory on macOS or `E/freecad` elsewhere. The default interpreter is `bin/python` or `bin/python.exe` under that root. The worker adds the root’s `lib` directory to the Python search path |
| KiCad StepUp | `WONDERFEB_STEPUP_ROOT` | `E/stepup`, using the FreeCAD interpreter |
| tscircuit | `WONDERFEB_ENGINES` | `E/tscircuit/node_modules` loaded by the current Node executable |

### macOS and Linux

Locate existing commands with `command -v`. Set overrides only for tools you have installed. If the desired executable is on PATH and no higher-priority location takes precedence, no override is needed.

```sh
command -v node
command -v codex
command -v kicad-cli
command -v ngspice
export WONDERFEB_ENGINES="$HOME/.wonderfeb-plugin/engines"
```

Common macOS bundle paths follow. Confirm each path exists before using it.

```sh
export WONDERFEB_KICAD_CLI="/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli"
export WONDERFEB_FREECAD_ROOT="/Applications/FreeCAD.app/Contents/Resources"
export WONDERFEB_FREECAD_PYTHON="$WONDERFEB_FREECAD_ROOT/bin/python"
```

Linux distributions can package Python and FreeCAD modules separately. Select a compatible interpreter and replace these illustrative paths with the actual installation.

```sh
export WONDERFEB_KICAD_CLI="/actual/bin/kicad-cli"
export WONDERFEB_FREECAD_ROOT="/actual/freecad"
export WONDERFEB_FREECAD_PYTHON="/actual/bin/python3"
```

### Windows PowerShell

Prefer native `.exe` files. Shortcuts, aliases, `.cmd` wrappers and GUI launchers may fail because the plugin launches programs without a shell. Replace the example paths before use.

```powershell
Get-Command node.exe, codex.exe, kicad-cli.exe -CommandType Application
$env:WONDERFEB_ENGINES = Join-Path $HOME '.wonderfeb-plugin\engines'
$env:WONDERFEB_KICAD_CLI = 'C:\Tools\KiCad\bin\kicad-cli.exe'
$env:WONDERFEB_FREECAD_ROOT = 'C:\Tools\FreeCAD'
$env:WONDERFEB_FREECAD_PYTHON = 'C:\Tools\FreeCAD\bin\python.exe'
& $env:WONDERFEB_KICAD_CLI version
```

These settings affect this terminal and subsequently launched children. A desktop host can have its own environment. Keep personal paths and credentials out of shared manifests. Configure the actual launcher, restart the workbench service, then choose **Engines → Check again** to refresh cached results.

## 3. Install and verify by task

### Electrical checks and routing

1. **KiCad DRC and ERC.** Choose the package for your system on the [official download page](https://www.kicad.org/download/). Check `kicad-cli version`, `kicad-cli pcb drc --help`, `kicad-cli sch erc --help` and `kicad-cli sch export netlist --help`. The adapter requires major version 8 or later and JSON reports. ERC also needs `kicadxml` export. DRC on copper zones uses `--refill-zones`. See the [KiCad CLI manual](https://docs.kicad.org/10.0/en/cli/cli.html).
2. **Connectivity and track lengths.** Follow the [kicad-tools package guide](https://pypi.org/project/kicad-tools/0.30.0/) in a dedicated Python environment. For the observed version use that environment’s `python -m pip install kicad-tools==0.30.0`. Point `WONDERFEB_KICAD_TOOLS` at the installed executable. Check `kicad-tools --version`, `kicad-tools net-status --help` and `kicad-tools analyze trace-lengths --help`. Boards with zones also need KiCad CLI support for `--refill-zones` and `--save-board`. The plugin refills a temporary copy.
3. **Multilayer autorouting.** Select an appropriate native CLI package from the [Freerouting releases](https://github.com/freerouting/freerouting/releases/tag/v2.6.0), extract it and point the setting at `freerouting-cli`. Check `freerouting-cli --help`. This adapter cannot launch a JAR or desktop GUI directly. Manual routing and the built-in single-layer PathFinder remain available.

### Simulation and compilation

- **ngspice.** Use the [upstream installation guidance](https://ngspice.sourceforge.io/download.html) to choose a Windows build, Linux distribution package or macOS package. Check `ngspice -n -v`. Run a sample transient simulation, then set acceptance limits based on the design requirements. A waveform without acceptance limits can be `unrated`.
### tscircuit and the eight-check review

**tscircuit is optional for the editor and required for the full eight-check review.** The root `npm ci` does not provision these modules. This repository ships no separate lockfile or installer for them. Use a reviewed [tscircuit environment](https://docs.tscircuit.com/) with compatible modules and their runtime dependencies. A global `tsci` executable cannot supply these modules.

1. Set `WONDERFEB_ENGINES` to the engine root `E` or use the default `.wonderfeb-plugin/engines`. The worker loads `@tscircuit/core/dist/index.js`, `react/index.js` and `circuit-to-svg/dist/index.js` under `E/tscircuit/node_modules/`.
2. Run `node scripts/doctor.mjs --require=tscircuit` at the source root. If you have only the installed plugin directory, run `node dist/cli.cjs doctor` there and check the `available` field for `tscircuit` in `tools`. Restart the service after configuration changes and select **Engines → Check again**.
3. A failed probe makes compilation, pin-to-net mapping and incremental circuit candidates unavailable. Built-in quick checks, linear simulation and other available individual engines still work.

The eight checks use KiCad ERC, KiCad DRC, kicad-tools, tscircuit, ngspice, CadQuery, FreeCAD and StepUp. Without tscircuit, CLI `review_board` and `run_check` targeting `review` return `blocked` before queuing the batch. The workbench and MCP `review_project` can still queue a batch, but the compilation job fails and the full review cannot pass. Use `run_check` for individual checks. Seven passing checks do not constitute a successful eight-check review.

### Modeling and native geometry

- **CadQuery and OCP.** Follow the [CadQuery installation guide](https://cadquery.readthedocs.io/en/stable/installation.html) in a separate environment. The following optional macOS/Linux example assumes `WONDERFEB_ENGINES` is set as above and the target directory is unused. On Windows use `py -3.12 -m venv` with a new environment path, then select its `Scripts\python.exe`.

```sh
python3.12 -m venv "$WONDERFEB_ENGINES/cadquery"
export WONDERFEB_CADQUERY_PYTHON="$WONDERFEB_ENGINES/cadquery/bin/python"
"$WONDERFEB_CADQUERY_PYTHON" -m pip install cadquery==2.8.0
"$WONDERFEB_CADQUERY_PYTHON" -I -B -c "import cadquery, OCP; print(cadquery.__version__)"
```

Batch solids use CadQuery. Native imports, rebuilds and surface projections use OCP. The `ocp` probe loads the individual bindings required by the geometry worker. OCP is the Python import name. Use the bindings supplied for CadQuery.

- **FreeCAD.** Use the [official download page](https://www.freecad.org/download/), then set the root and matching interpreter. In a POSIX shell check `"$WONDERFEB_FREECAD_PYTHON" -I -B -c "import sys; sys.path.insert(0,sys.argv[1]); import FreeCAD, Part; print(FreeCAD.Version()[:3])" "$WONDERFEB_FREECAD_ROOT/lib"`. On Windows use `node scripts/doctor.mjs --require=freecad` at the source root. If the GUI opens but imports fail, check the Python version, architecture and module directory. Batch modeling adds FreeCAD verification only when `verifyFreeCAD` is requested.
- **KiCad StepUp.** Prepare the [upstream module](https://github.com/easyw/kicadStepUpMod). Set the root to the folder containing both `kicad_parser.py` and `fcad_parser/sexp_parser/sexp_parser.py`. Run `node scripts/doctor.mjs --require=freecad,stepup` at the source root. The parser runs inside FreeCAD Python. KiCad CLI alone cannot provide this capability.
- **SolidCraft.** Choose a package containing `solidcraft-cli` from the [release page](https://github.com/tangency-labs/solidcraft/releases/tag/v0.65.0). Verify `solidcraft-cli --version`. Rebuilds and sampled motion depend on it. The default workflow also attempts FreeCAD verification and applicable KiCad DRC. Missing independent checks may be reported as `NOT_CHECKED` and must not count as a pass.

## 4. Verify an end-to-end workflow

Run `node dist/cli.cjs doctor` in the plugin root. Look at `available`, `version`, `via`, `settings` and `reason`. A `not_found` result means an executable or required file is absent. For `not_executable` check permissions. For `invalid_path` check the override. For `probe_failed` check imports, command capabilities and version. Diagnostics never log in or install tools on your behalf.

In a POSIX shell, use `list_projects` and `read_product` to obtain your sample project ID, current revision and board ID. Replace the placeholders below. Alternatively put the JSON in a parameter file you control and pass `@filename` to avoid shell quoting issues on Windows.

```sh
node dist/cli.cjs list_projects
node dist/cli.cjs read_product '{"id":"<project-id>"}'
node dist/cli.cjs preflight '{"id":"<project-id>","scope":{"boardId":"<board-id>"},"target":"kicad-drc"}'
node dist/cli.cjs run_check '{"id":"<project-id>","revision":1,"scope":{"boardId":"<board-id>"},"target":"kicad-drc"}'
```

Replace `1` with the current revision. A `blocked` result means the job has not started. Read `blockers` before retrying. `not_probed` means discovery was skipped. For completed jobs inspect `verdict`, errors, warnings and coverage. Try `quick` without KiCad or `quick_simulation` for built-in linear simulation.

## 5. Verification boundaries

These results come from the development copy. A fresh installation of the source distribution remains unverified. Local Apple Silicon macOS checks used existing installations of Node.js 26.0.0, npm 11.17.0, Codex CLI 0.177.4, KiCad CLI 10.0.8, kicad-tools 0.30.0, ngspice 47, Freerouting CLI 2.6.0, SolidCraft CLI 0.65.0, CadQuery 2.8.0, OCP 7.9.3.1, FreeCAD 1.1.4, StepUp 11.09.6 (parser 2.3.6) and tscircuit core 0.0.2533. Browser checks used an existing Chrome 159 installation. These are the versions used during local checks. Compatibility with other versions remains unverified.

Linux, Windows and Intel Mac examples are configuration guidance. Fresh installs, other versions, all possible installation layouts, real account sign-in and all desktop host versions remain unverified. Always verify the actual project after checking tool availability.
