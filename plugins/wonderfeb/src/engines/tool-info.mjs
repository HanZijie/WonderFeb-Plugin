// Safe to include in the UI. These are setting names, never their values.
export const toolInfo = {
  codex: {
    settings: ['WONDERFEB_CODEX'],
    check: 'codex plugin --help',
    purpose: 'Codex CLI plugin management',
    hint: 'Use the native Codex CLI with plugin support. The browser workbench can run independently.',
  },
  'kicad-drc': {
    settings: ['WONDERFEB_KICAD_CLI'],
    check: 'kicad-cli pcb drc --help',
    purpose: 'PCB design rules',
    hint: 'Select kicad-cli 8+ with JSON output. Refill and save support is checked separately.',
  },
  'kicad-erc': {
    settings: ['WONDERFEB_KICAD_CLI'],
    check: 'kicad-cli sch erc --help',
    purpose: 'Schematic electrical rules',
    hint: 'Select kicad-cli 8+ with JSON ERC and schematic netlist export.',
  },
  'kicad-tools': {
    settings: ['WONDERFEB_KICAD_TOOLS'],
    check: 'kicad-tools --version',
    purpose: 'Net connectivity and track lengths',
    hint: 'Use the separate kicad-tools executable. Boards with zones also need KiCad DRC with refill and save.',
  },
  ngspice: {
    settings: ['WONDERFEB_NGSPICE'],
    check: 'ngspice -n -v',
    purpose: 'SPICE analysis',
    hint: 'Select the ngspice executable. Quick linear simulation works without it.',
  },
  freerouting: {
    settings: ['WONDERFEB_FREEROUTING'],
    check: 'freerouting-cli --help',
    purpose: 'Multilayer autorouting',
    hint: 'Use the native Freerouting CLI, not a GUI launcher or JAR.',
  },
  solidcraft: {
    settings: ['WONDERFEB_SOLIDCRAFT'],
    check: 'solidcraft-cli --version',
    purpose: 'Model rebuilds, solid checks and sampled motion',
    hint: 'Select the SolidCraft CLI. FreeCAD and KiCad provide additional independent checks.',
  },
  cadquery: {
    settings: ['WONDERFEB_CADQUERY_PYTHON'],
    check: 'Python import cadquery',
    purpose: 'CadQuery solids and batch modeling',
    hint: 'Select a Python interpreter with an importable CadQuery package.',
  },
  ocp: {
    settings: ['WONDERFEB_CADQUERY_PYTHON'],
    check: 'Python import OCP and the native geometry worker',
    purpose: 'STEP, IGES, BREP import and surface operations',
    hint: 'Use a Python environment that provides the required OCP bindings.',
  },
  freecad: {
    settings: ['WONDERFEB_FREECAD_ROOT', 'WONDERFEB_FREECAD_PYTHON'],
    check: 'Python import FreeCAD, Part',
    purpose: 'Independent solid verification',
    hint: 'Select a compatible Python interpreter and FreeCAD module root. A GUI or FreeCADCmd alone is insufficient.',
  },
  stepup: {
    settings: ['WONDERFEB_STEPUP_ROOT', 'WONDERFEB_FREECAD_ROOT', 'WONDERFEB_FREECAD_PYTHON'],
    check: 'FreeCAD Python import kicad_parser',
    purpose: 'KiCad board and copper reconstruction',
    hint: 'Set the StepUp folder containing kicad_parser.py and fcad_parser. FreeCAD and Part are required.',
  },
  tscircuit: {
    settings: ['WONDERFEB_ENGINES'],
    check: 'Source root: node scripts/doctor.mjs --require=tscircuit | Installed plugin: node dist/cli.cjs doctor',
    purpose: 'Circuit compilation and pin mapping in the eight-check review',
    hint: 'Provide compatible @tscircuit/core, react and circuit-to-svg in the separate tscircuit/node_modules directory under WONDERFEB_ENGINES. Without them the full review cannot pass. Run other checks individually.',
  },
}
