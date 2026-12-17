# WonderFeb Plugin

[简体中文](README.md) · [MIT license](LICENSE) · [Tool setup and troubleshooting](plugins/wonderfeb/skills/wonderfeb/references/installation.en.md) · [Skill and command index](plugins/wonderfeb/skills/wonderfeb/SKILL.md)

WonderFeb 1.0.0 is a local hardware design workbench for Codex and the browser. **Start without KiCad, FreeCAD or any other engineering suite.** You can edit schematics, place components, route PCBs manually, view basic 3D shapes, run quick checks and simulate linear circuits.

## 1. Prepare the plugin

| How you want to use it | What you need |
| --- | --- |
| Build from source | [Node.js](https://nodejs.org/en/download) 22.13 or newer with `node:sqlite`, npm and the dependencies in the root lockfile |
| Use the browser | The built workbench, the Node runtime above and a modern browser. Full 3D rendering needs WebGL. The Codex CLI is optional |
| Use Codex | The built plugin, `node` available to the host, and a Codex client supporting local plugins and MCP Apps. The terminal installation steps below also require the [Codex CLI](https://developers.openai.com/codex/cli/) |
| Use WonderFeb commands | Node and the build output. Run `node plugins/wonderfeb/dist/cli.cjs` from the source root. No global installation is required |

From the source root, check the runtime first.

```sh
node --version
node -e "require('node:sqlite')"
npm --version
```

**Only in a fresh source copy that needs dependencies**, explicitly run `npm ci --include=optional --ignore-scripts --no-audit --no-fund`. [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci) replaces any existing `node_modules` and may download packages. Keep the optional esbuild binary for your platform. If the dependencies are ready, go straight to the build. These steps do not install engineering tools.

```sh
npm run build
node plugins/wonderfeb/dist/cli.cjs --version
npm run doctor
```

Expect version `1.0.0`. Check the feature table below before acting on an `[--]` result. Before building, `node scripts/doctor.mjs` can also identify missing runtime or build files.

### Browser

Run `npm start` and open [the local workbench](http://127.0.0.1:41774/). Open the sample board, switch between **Schematic** and **PCB layout**, then try **Quick check**. Stop the server with Ctrl+C in the terminal that started it. The default project library is `.wonderfeb-plugin/projects.sqlite` under your home directory. For an isolated library, set both `WONDERFEB_HOME` and an unused `WONDERFEB_PORT`.

### Codex

Review [OpenAI’s local plugin guide](https://developers.openai.com/codex/plugins/build/). In the built source root, run the first two commands to check the CLI. Continue with the registration and installation steps only if you want to install this plugin.

```sh
codex --version
codex plugin --help
codex plugin marketplace add .
codex plugin add wonderfeb@wonderfeb-plugin
codex plugin list --marketplace wonderfeb-plugin --json
codex mcp get wonderfeb --json
```

Check that `wonderfeb` is enabled and points to this plugin’s `dist/mcp.cjs`. If a plugin with that name already exists, check its source before enabling a second entry. Desktop clients can also use the local source in the plugin directory. Refresh the client, start a new chat and ask it to open WonderFeb using `wonderfeb_workbench`. Verify that the host displays the panel separately from the CLI checks.

## 2. Add tools by feature

| Feature | Install manually when needed | Configure and check |
| --- | --- | --- |
| PCB DRC and schematic ERC | Install [KiCad](https://www.kicad.org/download/) with [`kicad-cli`](https://docs.kicad.org/10.0/en/cli/cli.html). The adapter requires 8+ and checks subcommands and output formats | `WONDERFEB_KICAD_CLI`, run `kicad-cli version` |
| Net connectivity and track lengths | Install [kicad-tools](https://pypi.org/project/kicad-tools/0.30.0/) separately. Copper zones also require KiCad refill and save support | `WONDERFEB_KICAD_TOOLS`, run `kicad-tools --version` |
| SPICE transient, DC, AC and acceptance checks | Use the [ngspice](https://ngspice.sourceforge.io/download.html) executable for your platform | `WONDERFEB_NGSPICE`, run `ngspice -n -v` |
| Multilayer autorouting | Choose the [native Freerouting CLI](https://github.com/freerouting/freerouting/releases/tag/v2.6.0) | `WONDERFEB_FREEROUTING`, run `freerouting-cli --help` |
| Solid rebuilds, interference checks and sampled motion | Use the [SolidCraft CLI](https://github.com/tangency-labs/solidcraft/releases/tag/v0.65.0). Independent checks also use FreeCAD and, where applicable, KiCad | `WONDERFEB_SOLIDCRAFT`, run `solidcraft-cli --version` |
| Batch modeling and native geometry | Install [CadQuery](https://cadquery.readthedocs.io/en/stable/installation.html) in a separate Python environment. STEP, IGES and BREP import and surface operations require OCP bindings | Set `WONDERFEB_CADQUERY_PYTHON` to the interpreter. Check `cadquery` and `ocp` separately |
| Independent solid verification | Install [FreeCAD](https://www.freecad.org/download/) and select a Python interpreter that imports `FreeCAD` and `Part` | `WONDERFEB_FREECAD_ROOT` and `WONDERFEB_FREECAD_PYTHON`. Finding the GUI or `FreeCADCmd` alone is insufficient |
| Rebuild a board and copper from PCB data | Configure FreeCAD first, then the [KiCad StepUp](https://github.com/easyw/kicadStepUpMod) parser | Set `WONDERFEB_STEPUP_ROOT` to the directory containing `kicad_parser.py`. Check `stepup` |
| Circuit compilation | The optional [tscircuit](https://docs.tscircuit.com/) adapter needs separately reviewed local packages. This source package omits that dependency set | Check `tscircuit` after setup. See the [tool guide](plugins/wonderfeb/skills/wonderfeb/references/installation.en.md) |

**The full eight-check review requires tscircuit.** The root `npm ci` does not install it. Check your separate setup with `node scripts/doctor.mjs --require=tscircuit` from the source root. If missing, CLI `review_board` and `run_check` targeting `review` return `blocked` without queuing the batch. The workbench and MCP `review_project` can queue a batch, but compilation fails and the full review cannot pass. Available checks still run individually.

## 3. Locate executables and verify

- On macOS or Linux use `command -v kicad-cli`. In Windows PowerShell use `Get-Command kicad-cli.exe -CommandType Application`. If the command is off PATH, set an absolute path as shown in the guide. Verify Python imports with the interpreter the plugin will use.
- From the source root, try `npm run doctor -- --require=kicad-drc,kicad-erc` or `npm run doctor -- --require=freecad,stepup`. Require only what you need. Missing optional tools do not fail the default check. A missing required tool returns exit code 2.
- Restart the process that launches Codex or the workbench after changing its environment, then select **Engines → Check again**. Use `node plugins/wonderfeb/dist/cli.cjs engine_status` to inspect the service environment. Desktop apps can inherit a different PATH from your shell.
- An unavailable engine disables its individual Run button. `preflight` lists blockers and `run_check` avoids queuing a blocked job. Direct engine requests can still record a failed run. A missing check never counts as a pass. Run the feature on a sample project to verify it.

**Verification scope.** Checks on the development copy used existing installations on Apple Silicon macOS. Linux, Windows, Intel Macs, fresh installs and other version combinations remain unverified. See [platform setup, observed versions and limits](plugins/wonderfeb/skills/wonderfeb/references/installation.en.md).

## Data and licensing

The local service manages projects, drafts and history. Design data read through Codex tools and selected references may enter the corresponding conversation. Review the selected design data and references before sharing. Verify dimensions and manufacturing outputs independently before fabrication.

WonderFeb Contributors release the project’s own code, documentation, logo artwork and interface translations under the [MIT license](LICENSE). Third-party components and icons retain their [own license terms](THIRD_PARTY.md). Include `plugins/wonderfeb/dist/THIRD_PARTY_NOTICES.txt` when redistributing builds. Review optional tools and separately installed dependencies individually before redistribution.

This repository distributes source. Build it before registering the local plugin. The `private: true` setting in `package.json` prevents accidental publication to npm.
