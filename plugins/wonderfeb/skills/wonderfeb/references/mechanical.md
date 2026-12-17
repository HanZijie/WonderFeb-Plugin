# 机械建模与引擎选择

先看 `read_product`，区分独立零件定义、装配实例与跟随 PCB 的结构。用 `engine_status` 确认所需程序可用。所有例子单位为 mm。下列命令里的 `$ID`、`$REV` 对应已选项目 ID 和最新整机版本号，`$JOB` 对应实际返回的任务编号。先核对板号、外壳 ID、元件位号和尺寸，再套用示例。

| 用户目标 | 首选 | 选择理由与后续核对 |
| --- | --- | --- |
| 相同结构，多组尺寸，按参数批量生成 | CadQuery · CLI 的 `cad_batch` | 一个进程重建整批，同步返回实体有效性、局部外形尺寸、体积与可编辑定义。需要复核时启用 FreeCAD |
| 完全相同的零件安装多处 | 一份定义和多条 `add_instance` | 同一零件只用建模一次。移动其中一件使用 `edit_occurrence` |
| 随板外壳、支柱、接插件开窗、草图约束、历史重建、运动姿态 | SolidCraft · `preview_changes` 或单项预览 | 可对比修改前后。多条关联改动放在同一预览内，保留表达式和后续特征，检查内核与独立复核各自的结果 |
| 复查布尔切除、孔、实体干涉和最小距离 | FreeCAD · `run_engine` 或独立件 `cad_inspect` | 从结构化参数重新计算。CadQuery 与 FreeCAD 均使用 OCCT，结果一致只说明两条计算路径在检查项上吻合 |
| 核实 KiCad 板边、钻孔和铜层与机械模型的一致性 | KiCad StepUp · `run_engine` | 从当前 PCB 生成的临时 KiCad 板文件重读。铜层按面显示，电气连通和间距另跑 KiCad 检查 |

处理外部自由曲面和实体时请使用[原生导入、曲面选点和混合建模](native-geometry.md)。

## 例一　支撑柱的三个高度

用户希望比较相同内外径、三种高度的材料体积。直接计算，无需先创建项目。

```sh
wonderfeb cad_batch '{"parts":[{"id":"post","shape":"standoff","diameter":6,"bore":3.2,"height":[6,8,10]}],"verifyFreeCAD":true}'
```

输出 `saved:false`、`parts` 和 `operations`。三件用 `post_1`、`post_2`、`post_3` 标识。8 mm 柱的理论体积为 π × (3² − 1.6²) × 8，约 161.855 mm³。将 `volumeMm3` 与 `nominalVolumeMm3` 和 `freecad.volumeMm3` 核对。只计算局部实体，不含螺钉、安装偏差和受力影响。

## 例二　同时生成平板、支架与托盘

```sh
wonderfeb cad_batch - <<'JSON'
{"parts":[
  {"id":"plate","shape":"plate","width":40,"depth":20,"height":2,"holes":[{"x":10,"y":0,"diameter":3.2}]},
  {"id":"angle","shape":"bracket","width":24,"depth":16,"wall":4,"height":4,"holes":[{"x":6,"y":-6,"diameter":2}]},
  {"id":"tray","shape":"tray","width":40,"depth":20,"height":8,"wall":2}
],"verifyFreeCAD":true}
JSON
```

平板和 L 形支架的通孔以截面外接矩形中心为原点，X 向右，Y 向下。L 形的两个臂位于上边及左边，`wall` 为臂宽。托盘外形由宽、深、总高定义，`floor` 可单独设底厚，省略则等于壁厚。该托盘体积应为 40 × 20 × 8 − 36 × 16 × 6 = 2944 mm³。单批最多展开 64 份定义，每块平板或支架最多指定 32 个互不接触的通孔。孔口与轮廓相切、板厚非法、重复 ID 或复核失败会中止整批。

## 例三　一种尺寸、两处安装

已存在装配体 `main`，需要左右各一根相同的柱。先在当前版本预览。没有 PCB 也可以执行。

```sh
wonderfeb cad_batch - <<JSON
{"id":"$ID","revision":$REV,
 "parts":[{"id":"post","shape":"standoff","diameter":6,"bore":3.2,"height":8}],
 "instances":[
   {"assemblyId":"main","id":"left","definitionId":"post","x":-21},
   {"assemblyId":"main","id":"right","definitionId":"post","x":21}
 ],"verifyFreeCAD":true}
JSON
```

预览中仅生成一份 `post` 定义。确认用户希望应用该方案后，保持相同输入与整机版本，在顶层加入 `"commit":true` 重新执行。计算通过后追加一个版本，回读新版本再用下面命令复核。不要再重复提交返回的 operations。

```sh
wonderfeb cad_inspect - <<JSON
{"id":"$ID","revision":$REV,"designIds":["post"],"verifyFreeCAD":true}
JSON
wonderfeb check_system - <<JSON
{"id":"$ID","revision":$REV,"assemblyId":"main"}
JSON
```

`cad_inspect` 读取指定版本的设计定义 ID，按已求值的草图和特征在原点重建。仅处理单个连续实体，阵列、镜像、跨件布尔、螺纹和 SolidCraft 专用命令应改用对应引擎复核。独立零件的形状检查与装配层的实例碰撞检查要分开报告。

## 例四　随板外壳和 USB 开孔

显示板 `pcb` 上的 J1 要保留单侧 0.5 mm 开孔余量。创建新外壳用 `create_enclosure`，修改已有的 `shell` 时明确指定 `scope.enclosureId` 并使用 `update_enclosure`。

```sh
wonderfeb preview_changes - <<JSON
{"id":"$ID","revision":$REV,"scope":{"boardId":"pcb","enclosureId":"shell"},
 "operations":[
   {"op":"set_parameter","name":"wallSize","value":2},
   {"op":"update_enclosure","wall":"wallSize","gap":1.5,"standoff":3,"topGap":2},
   {"op":"create_connector_cutout","ref":"J1","side":"left","clearance":0.5}
 ]}
JSON
wonderfeb engine_result - <<JSON
{"id":"$ID","job":"$JOB","waitMs":30000}
JSON
```

`preview_changes` 异步返回 job。先取实际 job 再查询。若仍排队或运行中，继续查同一任务，避免重复提交。核对孔位、内腔、板边、未覆盖的特征、FreeCAD 和 KiCad 的复核报告。由宿主调用 `wonderfeb_workbench` 传项目 ID 与 `previewJob` 可查看前后对比。用户确认该候选且原版本仍有效时，调用 `apply_changes` 并传原 id、revision、job。版本冲突要重新计算预览。

同类单项入口包括 `create_part`、`edit_sketch`、`modify_feature`、`set_parameter`、`create_mounting_structure`、`align_part_to_pcb`、`create_connector_cutout`、`set_outline`。独立调用时将操作字段放入 `args`，项目 ID 放在外层。使用 `part_tree` 查板级局部编号和已解析几何。约束、特征、历史编辑、表达式及模板见[零件命令](parts.md)。

## 例五　复核当前版本

用户要求检查指定板与外壳的 0.3 mm 设计间隙。先核对两者确实关联，再分别启动对应计算。

```sh
for engine in freecad stepup
do
  wonderfeb run_engine - <<JSON
{"id":"$ID","revision":$REV,"scope":{"boardId":"pcb","enclosureId":"shell"},"engine":"$engine","options":{"clearance":0.3}}
JSON
done
```

分别按 job 读取 `engine_result`，检查 `issues`、`warnings`、实际计算的实体范围和最小间隙。需要 SolidCraft 重建时使用 `check_assembly`，`clearance` 直接放在外层。滑轨或铰链用 `motion_study` 指定已绑定的局部 `partId`、`samples` 和间隙，报告离散采样覆盖。板上电子元件按封装本体近似，缺少的插头、引脚、线缆、配合公差与采样点之间的运动不能评为已通过。
