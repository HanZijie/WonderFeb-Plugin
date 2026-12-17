# Third-party notices and provenance

[简体中文说明](README.md) · [English guide](README.en.md)

The source tree lists dependencies in [package-lock.json](package-lock.json). The browser workbench, CLI, local server and MCP application are built locally. When redistributing a build, include `plugins/wonderfeb/dist/THIRD_PARTY_NOTICES.txt` alongside the artifacts. Each dependency retains its own license. The [MIT license](LICENSE) applies only to the project's own contributions.

## Polygon clipping

[clipper-lib 6.4.2](https://github.com/junmer/clipper-lib/tree/6.4.2) is used by [the copper pour implementation](plugins/wonderfeb/src/pours.mjs). The [upstream source](https://github.com/junmer/clipper-lib/blob/6.4.2/clipper.js) identifies the Clipper algorithm implementation as version 6.4.2 and the JavaScript port as version 6.4.2.2. The npm version is 6.4.2.

- [Original credits](scripts/licenses/Clipper-credits.txt) retain Angus Johnson's 2010–2017 copyright, the JavaScript translation by Timo, the cited algorithm references and Tom Wu's JSBN notices for 2005 and 2005–2009. The second JSBN block is inside the file, past the initial header.
- [Boost Software License 1.0](scripts/licenses/BSL-1.0.txt) is the [license identified by the upstream README](https://github.com/junmer/clipper-lib/blob/6.4.2/README.md#license). Compare with the [Boost text](https://www.boost.org/LICENSE_1_0.txt).
- [JSBN copyright, permission, conditions and disclaimer](scripts/licenses/JSBN.txt) reproduce the complete legal notice from [this pinned JSBN license copy](https://github.com/andyperlitch/jsbn/blob/57257b2763b4179e20196fca6714cb5dbc20806d/LICENSE), including the 2003–2005 copyright in that notice. The same terms are reproduced for both `jsbn` and `jsbn2` in [the jsrsasign distribution](https://github.com/kjur/jsrsasign/blob/master/LICENSE.txt). Clipper's original Stanford license link was unavailable when checked. Both copyright ranges in the Clipper source are preserved separately above.

## Interface icons

[Lucide React 1.92.0](https://github.com/lucide-icons/lucide/tree/1.92.0) supplies interface icons. Its [full license](scripts/licenses/Lucide-Feather.txt) includes the Lucide ISC notice, the list of icons derived from Feather and Cole Bemis's MIT notice. Keep both sections together. See the [matching upstream license](https://github.com/lucide-icons/lucide/blob/1.92.0/LICENSE).

[The WonderFeb logo](plugins/wonderfeb/web/icon.svg) is a separate SVG used for the plugin and composer icons. The Lucide and Feather notices cover their respective interface assets.

## Language files

The interface uses Simplified Chinese source messages and [eight translation dictionaries](plugins/wonderfeb/web/locales/). Language preparation included machine-assisted drafts, script conversion and manual terminology corrections. The repository does not ship translation models or require an online translation service. Please report terminology errors with the feature name and the message key.

## Build behavior

[The build script](build.mjs) verifies the pinned Clipper credits and Lucide license against the installed packages. It keeps the Clipper and JSBN notices in the JavaScript bundles and includes both icon licenses in the application, the MCP bundle and its embedded HTML. The separate build notice file also collects the licenses of the other bundled modules. Review the notices when updating any dependency.

Optional engineering applications, Python interpreters and separately provisioned tscircuit modules are not distributed here. Their providers set the applicable license terms.
