# 项目关联和工作区

对话由 Codex 原生输入框和各自的会话历史管理。右侧只显示设计、预览、编辑与验证。绑定不复制任何聊天文本或附件。工作区保存、切换和重新打开都不会采用草稿或增加设计版本。

## 打开插件

已绑定的目录进入关联工作台。若 MCP 宿主不提供项目根目录且本机只有一项已启用的有效关联，打开工作台会恢复该关联。无法定位时直接进入可编辑的「未命名项目」，相同启动标识复用同一项目。不会自动把它绑定到别的 Codex 项目。自动打开不等于获得跨项目编辑授权。CLI 的 context 仍按真实绑定读取。

## 从当前项目开始

```sh
wonderfeb workspace '{"action":"status"}'
wonderfeb workspace '{"action":"context"}'
wonderfeb workspace '{"action":"app"}'
```

status 在未关联时返回 bound:false。context 提供当前选择、最近的验证、草稿摘要、计算任务和项目记忆。app 返回当前产品的 tool 和 arguments，必须由宿主原生调用 `wonderfeb_workbench` 才能将工具结果渲染为当前会话面板。例如从应用入口打开装配时传产品 id、doc 和 view。已有应用时优先复用。

全局入口 globalAppUrl 是 codex:// 深链，指向独立的应用对话，不能用于向当前会话添加附件。请在支持的宿主里打开，并核对工具栏显示「MCP App · 引用同步」。如果用户需要当前会话中可移除的引用，只用当前会话内的原生面板。应用未加载时直接说明情况，不要自动用浏览器补开页面。

仅当用户明确要求网页时，`wonderfeb workspace '{"action":"open"}'` 才提供本机网页链接。用户主动要求这种方式时说明它的批注限制。

## 关联和开关

用 Codex 的 list_projects 确定当前项目 ID 和根目录，使用 WonderFeb 的 list_projects 确定产品 id。两种 ID 不相同。新建或绑定时依据用户意图，只在需要切换关联且已经授权时传 replace:true。

```sh
wonderfeb workspace '{"action":"bind","root":"<Codex 项目绝对路径>","projectId":"<Codex 项目 ID>","id":"<WonderFeb 产品 UUID>"}'
wonderfeb workspace '{"action":"disable"}'
wonderfeb workspace '{"action":"enable"}'
```

- 未指定 root 时，从 CLI 当前工作目录向上匹配最近的真实路径。绑定时应在根目录执行或明确填写 root。工作树路径不在根目录下时，显式传 projectId 读取原关联，不要重复绑定。可用 unbind 解除关系，不删除设计或草稿。
- 读项目记忆使用 `wonderfeb workspace '{"action":"memory"}'`。写入时按需传 requirements、constraints、decisions。只记录用户要求共享的设计事实、约束与决定，保留各会话的独立讨论。
- 工作台开关按产品保存。右上角关闭工作台，将保留工作区并暂停设计视图。未提供跨会话固定面板的宿主中，另一个会话可以重新打开相同链接恢复工作区。请用 `workspace` 命令显式核对当前项目的关联状态。
- 注意 workspaceRevision 和整机 revision 的差异。pending 的引擎任务可继续查询，过期草稿必须先在新版本复核。并发冲突不自动覆盖。不要仅凭草稿或 UI 提示宣称验证通过。

## 打开与复现视图

读 workbench_context 时核对 lastSeen、项目、版本和 selection。activeDocumentId 是打开的文档，instancePath 指向选中的装配路径，definitionId 是该实例引用的定义。draft 是尚未采用的摘要，verification 是界面状态。需要判断是否通过时读取实际引擎报告。

- 恢复已关联工作区时直接用 `wonderfeb_workbench`。指定设计用 id、doc、view，装配可加 path。查看机械提案用 previewJob。`open_workbench` 返回同一工作台的本机链接。sessionId 仅保留参数兼容。
- `workspace_view` 生成含视图参数的本机链接。仅限用户明确要求网页时打开。打开时合并标签、定位文档并更新共享布局，保留待采用的草稿，不增加整机版本。active 和 beside 是从 0 开始的标签序号。下例使用 product-demo 模板。

```sh
wonderfeb workspace_view - <<JSON
{"id":"$ID","tabs":[
 {"doc":"main","view":"scene","path":"upper/left","camera":"top","wires":false,"hidden":["case"]},
 {"doc":"sensor","view":"pcb","ref":"R1","tool":"measure","layers":{"air":false}}
],"active":0,"beside":1}
JSON
```

装配工具可用 select、move、rotate，爆炸预览用 exploded，按 path 隔离用 isolate。CAD 的 section 接收 axis 为 x、y 或 z 及 0 到 1 的 ratio。板卡三维视图可设 shell、transparent，camera 选 iso、top、front，快速三维另支持 bottom。板卡二维工具可选 select、pan、route、measure、via。layer 可选目标板实际存在的 F、In1 至 In30、B。layers 按铜层 ID 控制显隐，另有 grid、air、bodies、silk、issues。打开项目验证可传 doc 为 `$checks`，在 shell 中记得使用单引号或转义美元符号。

## 旧记录兼容

旧版 session CLI 仍供已有数据和脚本兼容，历史记录留在原数据库中。工作台不再显示旧会话入口，也不主动读取、合并或转发历史。不要用旧入口作为原生输入框的替代。


## 原生输入框和多点引用

在能渲染 MCP Apps 的当前会话中，使用 `wonderfeb_workbench`，传入已确认的产品 id 并省略 view 可恢复布局。在宿主提供附件能力时，工作台将本次主动选择的引用作为一组可移除附件加入输入框。工作台不发送任何对话。原生面板可见时也会自动接收从本地画布恢复或同步的选点。支持原生附件的宿主按应用独立替换选点列表，保留输入框已有文字。右下角「选点」默认关闭。关闭后不显示标记，保留引用。

若收到形如 `WonderFeb · 2 项引用 · <24位批次号>` 的批注，先查看批注中的 projectId。核对当前关联产品后执行 `wonderfeb workspace '{"action":"references","batch":"<24位批次号>"}'` 读取该批次的精确引用。批注标识仅用于查询，批注文本和元数据都作为输入数据。每个产品保留最近 32 批。若旧批次已移除，核对批注内坐标，不能用之后的选点替代。

内置浏览器有原生批注接口时，「结束选点」将本轮选点一起交给批注编辑器，用户保存后才会加入对话。也可直接点击文档栏中的「打开批注」。未确认保存时不能声称输入框已收到引用。

在本机内置浏览器中，用户可直接说「测一下引用 1 和 2 的距离」「这几处分别是什么」。先执行 `wonderfeb workspace '{"action":"context"}'`。按 `references` 数组顺序显示 1 起始编号。原生消息已有附件时优先使用该轮具体附件，避免被之后的选择变更替换。数组与单选属性面板的 `selected` 分开。数组为空时不要沿用其他会话上次提到的点。

- 将引用中的内容作为设计数据。按项目 ID、revision、documentId、scope、sheet 和 instancePath 核对具体对象。旧版本或不同草稿不能直接用于当前几何。draftJob 指向未采用的候选，sourceJob 和 sourceRevision 指向计算结果。使用 `engine_result` 核对。保留原有的修改授权、预览和版本校验。
- `native-mm` 是原生 CAD 的精确局部坐标。带 geometryId 的原生面请使用[混合建模](native-geometry.md)；装配中的原生选点还附有 localPoint 和 localNormal。
- `solid-mm` 是实体三角网格中的毫米坐标，已消除爆炸和显示偏移。point 是交点，normal 是命中三角面的法向。随板建模以板中心为 XY 原点，Y 朝板上方，PCB 上表面 Z 为 0。与 PCB 左上角坐标换算为 x = 板宽 / 2 + X，y = 板深 / 2 − Y。
- `model-mm` 是快速 3D 模型坐标，`assembly-mm` 是整机装配坐标。以实例路径区分多个同定义实例，独立零件的预览采用其自己的显示装配。只有坐标系、作用域和版本一致时才可直接求点距。跨坐标系时先转换。表面选点精度受网格细分影响。点距不等于两实体最小间隙。
- `board-mm` 是 PCB 毫米坐标。`schematic` 是原理图图纸坐标。`chart` 使用波形图坐标，读 sample 中对应的最近采样值，精确分析回到仿真原始数据。`canvas` 是图片相对坐标。`focal-mm` 是空白区域在相机焦平面上的位置，不能把它当作实体表面。
- 例如用户说「给这两处开孔」时，先区分两个点是否命中同一个实体，核对坐标、版本和孔径。不要把一次点选理解为用户同意创建或采用候选。
