# WonderFeb 1.0 多层 PCB

先读 `inspect_stackup`。核对产品版本、`scope.boardId`、物理层序、现有过孔和约束。这里用 mm、Ω、相对介电常数和无量纲损耗角正切。层名用于显示，脚本传稳定 ID。十层板依次是 F、In1 至 In8、B。界面和 KiCad 显示 .Cu 后缀。旧双层板自动解释为 F、B，打开不写入新版本。

## 读写和作用域

`$ID` 是产品 UUID，`$REV` 是当前产品版本号，示例的 pcb 替换为实际板 ID。写命令默认预览，检查 `issues`、`unrouted`、`changes` 和候选后，在同一版本上加 `commit:true`。写入后更新 REV。需要整板无错误再提交时加 `requireClean:true`。工程中间态可以有未接通、悬空等问题。新手操作可在 PCB 布局 → 图层 → 叠层与约束中预览，3D 外形 → 叠层透视中按层查看铜箔。

```sh
wonderfeb inspect_stackup "{\"id\":\"$ID\",\"scope\":{\"boardId\":\"pcb\"}}"
wonderfeb inspect_layer "{\"id\":\"$ID\",\"scope\":{\"boardId\":\"pcb\"},\"layer\":\"In4\"}"
```

`set_stackup` 提供两种方式。

- 给 `layers` 指定 2 至 32 的偶数。可给 `thickness` 和 `copperThickness`，例如 1.6 和 0.035。新建叠层用等分介质，默认 FR4、εr 4.3、tanδ 0.02。保持层数时按比例调整介质，改变层数会重新分配介质。先核对差异，特别是已有定制叠层。删层前必须处理走线、铜区、过孔、参考层和允许层对该层的引用。
- 精确叠层从 `inspect_stackup` 取 `stackup` 对象，修改后作为整体传回。不要同时传层数或统一铜厚。每个 copper 项填 id、name、type、material、thickness，type 取 signal、power、mixed 或 jumper。每个 dielectrics 项填 from、to、type、material、thickness、epsilonR、lossTangent，type 取 core 或 prepreg。可用 additional 数组附加同一间隙的其他材料片，子项不带 from、to。总板厚由铜和介质求和。

## 例一 · 从空板到十层、跨层连通

下面是可执行的独立练习。仅在需要新建测试项目时运行。末尾的两条检查分别核对叠层规则和连通性。

```sh
node --input-type=module <<'JS'
import {execFileSync} from 'node:child_process'
const wf=(cmd,args)=>JSON.parse(execFileSync('wonderfeb',[cmd,JSON.stringify(args)],{encoding:'utf8'}))
const {id}=wf('create_project',{name:'十层互连练习',template:'electronic'})
const base={id,revision:1,scope:{boardId:'pcb'}}
const operations=[
 {op:'stackup',layers:10,thickness:1.6,copperThickness:.035,
  netClasses:[{name:'Digital',nets:['CLK'],width:.3,clearance:.22,allowedLayers:['In2','In5']}],
  netConstraints:[{net:'CLK',maxVias:1,maxLength:53}],viaRules:{minDrill:.2,minAnnular:.1,maxAspectRatio:8}},
 {op:'add',index:9,x:6,y:12,nets:['CLK']},
 {op:'add',index:9,x:58,y:12,nets:['CLK']},
 {op:'via',point:[24,12],net:'CLK',from:'In2',to:'In5',type:'buried',diameter:.7,drill:.3},
 {op:'route',id:'CLK1',net:'CLK',layer:'In2',width:.3,points:[[6,12],[24,12]]},
 {op:'route',id:'CLK2',net:'CLK',layer:'In5',width:.3,points:[[24,12],[58,12]]}
]
const preview=wf('edit_electronics',{...base,operations})
if(preview.issues.length||preview.unrouted.length)throw Error(JSON.stringify(preview.issues))
const saved=wf('edit_electronics',{...base,operations,commit:true,requireClean:true})
base.revision=saved.revision
console.log(id,wf('check_stackup',base).state,wf('check_connectivity',base))
JS
```

该例预计 52 mm 平面走线、一颗埋孔、零飞线。测试点使用库编号 9，先通过 `library` 核对。单项命令与上述批处理共用同一电路编辑入口。下表省略 id、revision 和 scope。

| 命令 | 传入字段示例 |
| --- | --- |
| `route_on_layer` | `{"net":"CLK","layer":"In2","points":[[6,12],[24,12]],"width":0.3,"traceId":"CLK1"}` |
| `create_via` | `{"net":"CLK","point":[24,12],"from":"In2","to":"In5","type":"buried","diameter":0.7,"drill":0.3}` |
| `create_copper_zone` | `{"zone":{"id":"plane","layer":"In1","net":"GND","points":[[0,0],[64,0],[64,40],[0,40]],"priority":1,"clearance":0.25,"minThickness":0.2}}` |

过孔默认贯通 F–B。指定 from、to 可推断 through、blind 或 buried。micro 必须显式指定且仅跨相邻铜层。过孔只连接所跨层的实际接触铜箔。同坐标的两段过孔需要同网、首尾相接，叠孔工艺须另行核对。已有过孔用 `edit_electronics` 的 `via_span` 操作加 ref、from、to、type。更新铜区用 `zone` 操作加完整 zone，删除用 `remove_zone` 加 id。实心铺铜先裁切板边、槽孔与异网铜箔，再按岛计算连通。层用途设为 power 后仍须创建铜区并关联实际电源网络。

## 例二 · 差分布线和等长调整

先核实正负极、焊盘中心和参考层。在目标板上用 `set_stackup` 设置以下规则，再使用更新过的产品版本。规则数组按字段整体替换，未传字段保留。已有其他网络规则时先读取并合并数组。

```json
{
  "diffPairs":[{"positive":"D_P","negative":"D_N","width":0.25,"gap":0.3,"maxSkew":0.15,"impedance":90,"tolerancePct":10}],
  "lengthGroups":[{"name":"Bus","nets":["DATA0","DATA1"],"maxSkew":0.3}],
  "netConstraints":[{"net":"D_P","maxVias":2,"allowedLayers":["F","In3"],"referenceLayer":"In2"}]
}
```

- `route_diff_pair` 的 `{"positive":"D_P","negative":"D_N","layer":"In3","points":[[10,15],[40,15]]}` 按中心线法向偏移，结果在 y=15.275 和 14.725 mm。端点必须落在对应铜箔上。折线路径须检查内外侧总长差，不自动绕障或逃线。
- `match_length` 的 `{"traceId":"T1","segment":0,"targetLength":38,"teeth":2,"side":1}` 将一条 30 mm 的走线延长到 38 mm，在第 0 段插入两次矩形折返。反向用 side=-1。目标是这一条迹线的总长。检查相邻线、铜区和实际等长组后再应用。
- `estimate_impedance` 的 `{"layer":"In3","width":0.25,"gap":0.3,"referenceLayer":"In2"}` 估算单端和差分阻抗。采用相邻介质的微带线或对称带状线近似，假定参考面连续。缺少实际参考面、复合介质或几何超出范围时查看 assumedReference 或 reason。参见 [TI 的传输线近似](https://www.ti.com/lit/ds/symlink/dp83816.pdf#page=104) 和 [差分阻抗公式](https://www.ti.com/lit/an/slla311/slla311.pdf)。估算不覆盖参考面开槽、铜粗糙度、过孔残桩、损耗或时域信号完整性。
- 同网所有平面线段合计用于长度约束，竖向长度按跨度两端铜层中心距另列。分支网络和过孔所跨层不能直接换算为端到端延迟。差分 gap 参与最小净距检查，未验证全程耦合与回流路径。

## 验证与工程边界

先核对 `check_stackup` 与 `check_connectivity` 的 state、issues 和 unrouted。未接通、有警告或检查条件欠缺要分开报告。再按[检查配置](check-setup.md)运行 KiCad DRC 和 kicad-tools，按同一产品版本及 PCB 核实结果。后者在临时副本上把每个铜层按信号层分析，存在铜区时先用 KiCad 回填。自动布线参考[算法示例](pcb-algorithms.md)。内层 PathFinder 候选用 `edit_electronics` 的 operations 预览和提交。Freerouting 可跨层生成贯通孔，保留局部跨度过孔，回读要再检查。

KiCad 导入沿用单矩形板框、直线段、顶面圆形贴片、圆通孔子集，新增标准内层、物理叠层、圆形过孔与单轮廓实心铺铜。热焊盘会提示改为实心连接。禁布区、网格填充、复杂焊盘堆叠等不能无损转换。第三方软件存盘可能丢弃 WonderFeb 的附加规则，保留原生产品快照。生产文件未扩展。
