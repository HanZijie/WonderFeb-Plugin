# WonderFeb 参数化零件与装配

产品可仅含独立零件。产品快照将零件定义放在 `parts[].part`。单板画布在 `mechanical` 下组合关联零件、外壳参数和节点。`part_tree` 返回原始定义及当前求解后的尺寸。修改前先读取项目版本，预览后再决定是否采用。项目更新后，旧预览无法覆盖新版本。

## 用一组命令建立壳体与零件

下面的示例适用于「显示模块板」模板。右上角的安装孔 H3 随缺口重新定位，J1 和 DS1 的开孔由元件位置推导。可将此数组粘贴到工作台的「结构化命令」中，也可将数组作为 `preview_changes` 的 `operations`，同时传入项目 `id` 和当前整机 `revision`。多板项目还要指定 `scope.boardId`。它会新建外壳，如要编辑现有外壳，在选定 `scope.enclosureId` 后用 `update_enclosure` 替换 `create_enclosure`。

```json
[
  {"op":"set_parameter","name":"wallSize","value":2},
  {"op":"set_outline","outline":{"radius":2,"notchWidth":6,"notchDepth":5,"slots":[]}},
  {"op":"create_enclosure","gap":1.5,"wall":"wallSize","topGap":2,"standoff":3,"followBoard":true},
  {"op":"create_mounting_structure","ref":"H3","x":51,"y":6,"standoff":4},
  {"op":"create_connector_cutout","ref":"J1","side":"left","clearance":0.5},
  {"op":"create_connector_cutout","ref":"DS1","side":"lid","clearance":0.25},
  {"op":"create_part","id":"Rib_A","preset":"rib","x":17,"y":5,"z":1.5,"width":"4*wallSize","height":2}
]
```

预览返回任务编号后检查结果中的支柱、开孔、零件数和未连接项。此例的加强筋只演示参数化几何，没有定义真实固定方式。

## 坐标、尺寸和依赖

- 默认长度单位为 mm。PCB 左上角是原点，X 向右，Y 向下。板顶面 Z 为 0，向上为正。零件 X、Y 表示局部原点的位置，Z 表示基准平面的高度。局部矩形和圆在零件原点居中，多边形顶点相对于该原点测量。旋转角按顺时针度数填写。
- 参数名和零件标识使用英文字母、数字或下划线，首位不能为数字。可用数字、表达式、括号及四则运算。长度支持 `mm`、`cm`、`in`，角度支持 `deg` 或 `°`。解析器仅执行标量运算，不做量纲分析。不能执行脚本。
- 可引用 `board.width`、`enclosure.wall`、`components.J1.x`、`parts.P1.height`、`parameters.wallSize` 或 `wallSize`。元件的 `w` 和 `d` 表示原始尺寸，`width` 和 `depth` 表示旋转后的尺寸。独立零件的宽深取自初始草图，不能据此推断阵列和布尔操作后的最小包围盒。实际形状以实体重建为准。
- 全局参数和独立零件分别最多 100 个，每个零件最多 80 项特征，依赖链最多 32 层。未定义的参数、除以零、循环依赖和失效的约束会阻止提交。删除被引用的零件前，应先解除它的依赖。
- `create_enclosure` 新建一套联动外壳。`update_enclosure` 修改选中外壳的围板关系。内宽和内深等于板尺寸加两倍 `gap`，内高为支撑高度、板厚、最高电子元件高度与 `topGap` 之和。自定义零件需另做干涉检查。生成的尺寸跟随板框与电子元件，不能以外壳自身尺寸或独立零件反向驱动围板关系。
- `create_mounting_structure` 沿用安装孔坐标。没有安装孔时，根据 `inset` 和 `diameter` 建立四个角孔。异形板角孔可能落入裁切区域，须复核并调整孔位。
- `create_connector_cutout` 接受 left、right、front、back 或 lid。省略 `side` 时，显示模块选上盖，其余按最近边选择一侧。选定后固定该面，开孔随元件尺寸、旋转、板框和位置更新。`clearance` 是单侧余量，`offset` 和 `dz` 可调整中心。也可明确指定 `width` 和 `height`。需要解除关联时用相同命令传开孔 `id` 和 `remove:true`。

## 零件树与特征历史

内置节点有 `board`、`base`、`lid`、安装孔与元件位号。独立零件分成 enclosure、internal、mount、custom 四组。可选模板有 `frame`、`seal`、`support`、`rib`、`tray`、`channel`、`heatsink`、`bracket`、`hinge`、`clip` 和 `custom`。每个模板生成可单独编辑的草图和特征。模板默认位于板中心，放置后需调整位置。

| 操作 | 输入与结果 |
| --- | --- |
| create_part | 指定 preset，按需提供 id、name、group、material、color、x、y、z、rotation、sketch、features。可直接提供与模板相符的尺寸。 |
| add_constraint / remove_constraint | 传零件 id 和 constraint 追加约束。删除时按当前草图约束数组传从 0 开始的 index。 |
| update_part | 传 id 和 values。可切换 hidden、locked、material 与十六进制 color。独立零件可改名、分组、移动或设置 anchor。 |
| edit_sketch | 用 sketch 替换该零件的初始截面，保留后续特征。 |
| modify_feature | 指定 featureId 和 values 修改参数。用 action 为 add 与 feature 追加。用 action 为 remove 删除。用 suppressed 暂时停用。 |
| rollback_feature | 指定 id 与 featureId，舍弃该特征之后的步骤，原始历史版本仍可恢复。 |
| restore_part | 指定 id 与历史版本内对应的原始 part。使用当前全局参数重新求解。还原时不允许改变零件标识。 |
| remove_part | 删除指定独立零件，依赖它的关联或布尔特征需先处理。 |
| set_parameter | 指定 name 与 value。传 null 删除未被引用的参数。 |

隐藏只控制视图，干涉检查继续考虑该实体。锁定后允许切换可见性，修改几何或依赖导致几何变化前需单独解锁。材料名称和颜色用于记录与显示，未用于强度、热或变形计算。

## 草图与实体

`rect` 需要 width、depth，可选 radius。`circle` 需要 diameter。`polygon` 使用 `points:[[x,y],...]`，轮廓自动闭合，末尾不要重复起始点。矩形和圆可用尺寸约束。多边形使用有方向的约束，从 0 开始编号，a 驱动 b，必要时 c、d 提供参考线。支持 fixed、horizontal、vertical、coincident、dx、dy、distance、angle、parallel、perpendicular、equal。求解结束后核对残差，若无法收敛或轮廓自相交则拒绝提交。这是有限的平面定向约束，不提供通用自由度诊断。

```json
{
  "op":"edit_sketch",
  "id":"Rib_A",
  "sketch":{
    "kind":"polygon",
    "points":[[-4,-1],[4,-1],[4,1],[-4,1]],
    "constraints":[
      {"kind":"fixed","a":0},
      {"kind":"dx","a":0,"b":1,"value":"4*wallSize"},
      {"kind":"vertical","a":1,"b":2},
      {"kind":"horizontal","a":2,"b":3}
    ]
  }
}
```

先建立拉伸、旋转、放样或扫掠实体，再做切除、打孔、垂直棱边圆角和倒角、抽壳、拔模、螺纹等局部操作。布尔运算和阵列或镜像在完成局部加工后执行。本插件只允许已实现的结构化子集，实际可用性还取决于当前拓扑和内核。失败或未能检查的结果不能作为通过依据。

## 装配关系和运动

`align_part_to_pcb` 和 `bind_part` 将零件原点关联到板中心、元件、安装孔、上盖、底壳或另一个零件。固定偏移、重合和同心按局部原点与 Z 方向计算，默认跟随目标绕 Z 轴旋转。可用 `followRotation:false` 固定世界方向。用 `hinge` 绕 Z 轴旋转或 `slider` 沿参考坐标的 X、Y、Z 轴滑动。`set_motion` 只接受范围内的单一位置。每次检查针对一个静态姿态，未验证整个运动路径、关节动力学或实际装配公差。

```json
[
  {"op":"bind_part","id":"Rib_A","kind":"slider","ref":"board","axis":"x","dx":-15,"dy":-15,"dz":1.5,"min":0,"max":10,"value":0},
  {"op":"set_motion","id":"Rib_A","value":5}
]
```


## 特征字段速查

每个特征保留唯一 `id`，可用 `suppressed:true` 暂停某步。执行 `modify_feature` 时修改字段放在 `values`。追加新步骤用 `action:"add"` 和 `feature`，删除用 `action:"remove"` 和 `featureId`。尺寸可引用参数，先确认引用定义、锁与后续步骤能否继续求值。

| kind | 主要字段 | 使用边界 |
| --- | --- | --- |
| extrude | height | 按初始草图拉伸 |
| revolve | angle、height、diameter | 局部 Z 轴，截面半径非负 |
| loft | sketch、height、x、y | 第二截面及其偏移 |
| sweep | path | 由三维点组成，跨引擎复核时从原点沿正 Z 起步 |
| cut / hole | sketch 或 diameter，x、y、height | 从顶面切除，省略深度时按贯通处理，检查是否真正接触材料 |
| fillet / chamfer | radius 或 distance | 直角截面竖直棱边，不能假定任意边均可选 |
| shell / draft | thickness 或 angle | 顶面抽壳或直角矩形拉伸后的拔模 |
| thread | diameter、pitch、height | 螺纹外径匹配柱径，长度不超过柱高 |
| boolean | mode、target | union、subtract、intersect 引用另一零件，工具实体会被消耗 |
| array / mirror | count、dx、dy、dz 或 axis | 在局部加工完成后执行，阵列和镜像限一组 |
| solidcraft | commands | 仅接收结构化 solid.box 和 solid.cylinder，首个实体用 new，后续用 cut、join 或 intersect |

装配体中要独立选取和移动的重复件应使用多个实例。阵列特征适合同一几何定义内的重复形体。涉及外壳与开孔、批量建模和实体复核时参阅[机械工作流](mechanical.md)。
