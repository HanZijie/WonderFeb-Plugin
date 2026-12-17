# 装配、约束和整机复核

打开装配、处理实例、查询引用、接线、对比方案或分析运动时读本页。这里的九个装配便捷命令只由 CLI 提供。已有的 `read_product`、`edit_product`、`check_system` 等既可直接调 MCP，也可用同名 CLI 命令。

## 先定位作用范围

1. 用户指向画布时读取 `workbench_context`。核对 `lastSeen`、项目 `id`、整机 `revision`、`selection.assemblyId`、`instancePath` 和 `definitionId`。草稿可能尚未保存，命令默认读取已保存快照。
2. 用 `read_product` 的 `summary:true` 查询可用定义。实例路径相对当前装配，以斜线分段。如 `main` 下的 `upper/left` 和 `lower/left` 可以引用同一个传感器板。修改包含它们的子装配定义会影响多处。要只改一个实例，从整机装配指定完整路径。
3. 查询用 `assembly_tree`，修改前用 `design_impact`。返回的 `direct` 包括有文档级直接引用的对象，`count` 是展开根装配后的引用数，前 256 条见 `placements`。备选方案在 `variants` 单列，避免二次计数。具体 CAD 表达式和特征依赖还应检查零件定义和 `part_tree`。
4. 下文示例均基于新建的 `product-demo` **各自独立地在整机 v1 运行**。替换 `<项目ID>` 为真实 UUID，操作现有产品时应使用实际的定义、实例和当前整机版本。也可以用 `wonderfeb 命令 --help` 查询字段。

```sh
wonderfeb assembly_tree '{"id":"<项目ID>","assemblyId":"main","path":"upper/left"}'
wonderfeb design_impact '{"id":"<项目ID>","designId":"sensor"}'
wonderfeb compare_variants '{"id":"<项目ID>","left":"full","right":"compact"}'
```

首条给出 `ownerId:pair`、局部位置 (−36, 0, 0) 和整机位置 (−36, 25, 5)。省略 `path` 可查看全部位置和当前层线束。示例中 `sensor` 有四处整机引用。对比命令可混用方案和装配编号，`definitionDelta` 是右侧实例数减左侧实例数，精简方案少两块传感器板、一块显示板和一套外壳。

## 提交约定

- `position_instance`、`resize_instance`、`assembly_array`、`group_instances`、`wire_assembly` 都要求整机 `revision`，默认仅返回 `saved:false`、`operations`、`before` 和 `after`。前后报告仅覆盖指定的装配。复用子装配时，应另查受影响的上层装配。
- 在获准保存后，可对同一命令和同一版本传 `"commit":true`。也可以把返回的 `operations` 原样交给 `edit_product`，二选一。存在初筛问题仍可保存，需说明风险。版本冲突时重新读取和预览。输入 `revision` 是整机版本，`definitionRevision` 是单份设计版本。
- `edit_product` 默认直接写入，预览时显式传 `dryRun:true`。已锁定的实例和设计分别控制放置和原定义。解锁要单独提交，不自动解除用户锁定。历史恢复使用 `design_history`、`restore_design` 或 `restore_project`。

## “只把左上那块板向整机右侧移动 5 mm”

```sh
wonderfeb position_instance '{"id":"<项目ID>","revision":1,"assemblyId":"main","path":"upper/left","frame":"world","delta":{"x":5}}'
```

预期整机 X 从 −36 变成 −31。检查 `from`、`to` 和 `after.metrics.overlaps`。共享分支按需复制，原板定义和其他板位置保持。随所选实例定位的从属件会一起移动。正 X 指装配坐标轴，视角旋转时屏幕右方可能不同。

## “把显示板固定到机壳，先保持位置，再对齐”

```sh
wonderfeb position_instance '{"id":"<项目ID>","revision":1,"assemblyId":"main","path":"screen","relativeTo":"case"}'
wonderfeb position_instance '{"id":"<项目ID>","revision":1,"assemblyId":"main","path":"screen","relativeTo":"case","pose":{"x":0,"y":0,"z":20,"rx":0,"ry":0,"rz":90}}'
```

- 只换 `relativeTo` 时保持世界位姿，选第二条可直接在新基准上定位。解除时传 `"relativeTo":null`。基准必须是同一层的实例编号，不能为后代或形成循环。跨层定位需先选择公共父级或调整分组。
- 默认 `frame:"local"`。位置以父装配或同层基准为原点，单位 mm。PCB 原点在板顶面中心，外壳在内底面中心，零件在底面中心。旋转用 XYZ 欧拉角，单位度。局部 Z 是相对基准轴。使用 `frame:"world"` 时坐标相对指定根装配。只传 `pose` 或 `delta` 之一，未指定分量沿用当前值，角增量逐分量相加。
- `relativeTo` 表达刚性定位。部件本身的孔同心、铰链或滑轨可用单板机械命令 `align_part_to_pcb`、`bind_part` 和 `motion_study`。见[机械建模](mechanical.md)。整机定位不提供任意曲面的自动配合求解。

## “只把这一块加宽，还是四块一起改？”

```sh
wonderfeb resize_instance '{"id":"<项目ID>","revision":1,"assemblyId":"main","path":"upper/left","fields":{"width":66},"newId":"sensor_wide","name":"左上传感器板"}'
wonderfeb resize_instance '{"id":"<项目ID>","revision":1,"assemblyId":"main","path":"upper/left","fields":{"width":67},"shared":true}'
```

第一条默认先独立化，再改尺寸，`original.count` 为 4，`updated.count` 为 1。第二条修改当前路径引用的原定义，在 v1 影响四块板。二者不能互换。板尺寸变更后查看 `boardIssues`，保存后按新版本运行电气和装配复核。调整板宽不会自动移动全部元件或重新布线。

只调整原来由数值定义的尺寸。PCB 支持 width、depth、thickness，普通外壳支持 width、depth、height、wall、standoff、margin，随板外壳支持 gap、topGap、wall、standoff。零件支持矩形宽深、圆直径和适用的首特征高度。表达式驱动的字段应追溯参数或草图。新定义的 CAD 依赖会按模型规则复制，仍应检查适配外壳列表。

## 复用、分组与连接

```sh
wonderfeb assembly_array '{"id":"<项目ID>","revision":1,"assemblyId":"main","definitionId":"sensor","prefix":"spare","count":2,"origin":{"x":160,"z":5},"step":{"x":72}}'
wonderfeb group_instances '{"id":"<项目ID>","revision":1,"assemblyId":"pair","instanceIds":["left","right"],"instanceId":"block","newId":"sensor_block","name":"传感模组","origin":{"y":8}}'
wonderfeb wire_assembly '{"id":"<项目ID>","revision":1,"assemblyId":"main","action":"add","wireId":"ground2","from":{"path":"upper/left","ref":"J1","pin":2},"to":{"path":"lower/right","ref":"J1","pin":2}}'
```

- 阵列复用同一定义。示例将两块备件移到壳外供比较，编号为 spare1、spare2。可传 start、name、relativeTo，以及 origin、step 的位置与角度。放置一个时用 `count:1`，也可直接用 `edit_product` 的 `add_instance`。无碰撞不代表所有零件都在壳内。
- 分组选择同层实例，保持整机位姿。内部连线迁入新组，穿越边界和祖先层的连接路径同步更新。示例修改共享的 `pair`，上下两组和精简方案都会变化。分组后原 `upper/left` 变成 `upper/block/left`。相对定位跨越新组边界时命令会拒绝，先一并选择或显式解除约束。
- 跨板线束使用相对路径、位号和从 1 开始的引脚号。同名网络不会自动跨板相连。修改时用 `action:"update"` 和待替换的一个或两个端点，删除时用 `action:"remove"` 和 wireId。它们只针对指定层的连接定义。检查有效连接数、未声明类型、潜在驱动冲突和电源名称提示。线束长度和电压兼容性需另行核实。

## 工作台动作与命令

以下操作均可放进 `edit_product.operations`。针对某一处的操作用根装配的 assemblyId 和完整 path。针对一份子装配的修改会影响该子装配的所有引用。

| 动作 | 结构化操作 |
| --- | --- |
| 新建装配体或方案 | `create`，kind 取 assembly 或 variant，方案指定 assemblyId |
| 整体复用子装配 | `add_instance`，instance.definitionId 取已有装配体编号 |
| 插入实例或换件 | `add_instance`，或 `edit_occurrence` 的 patch.definitionId |
| 复制实例 | `copy_occurrence` 与 newId，可用 patch 改位置。默认副本原位重叠 |
| 独立化 | `detach_occurrence` 与 newId。保留实例路径和线束 |
| 重命名、锁定或解锁 | `edit_occurrence` 的 patch.name 或 patch.locked，修改定义则用 `update` |
| 移除指定实例 | `remove_occurrence`。会剪除对应线束，保留原定义 |
| 复制或删除定义 | `copy_design` 或 `delete`。先用 `design_impact` 查看引用 |
| 定位到整机画布 | `open_workbench` 或 `wonderfeb_workbench` 传 doc、path、view 为 scene |
| 查原始设计 | `assembly_tree` 找到 definitionId，再用 `read_product` 的 designId |

```sh
wonderfeb edit_product '{"id":"<项目ID>","revision":1,"dryRun":true,"operations":[{"op":"copy_occurrence","assemblyId":"main","path":"upper/left","newId":"backup","patch":{"x":-120}}]}'
```

## “显示板下移 18 mm，沿途会碰吗？”

```sh
wonderfeb sample_motion '{"id":"<项目ID>","assemblyId":"main","path":"screen","axis":"z","amount":-18,"samples":11}'
wonderfeb check_system '{"id":"<项目ID>","assemblyId":"main"}'
```

`sample_motion` 从原位沿一个局部轴作等步距采样，含起点和终点，默认 11 点，范围 2 至 51。示例中第一个有重叠的样本在 −9 mm，11 点中有 6 点检出重叠。只能据此说明潜在干涉，无法断言首次接触位置。检查 `uncertainSamples` 和 `limitations`。整机计算按旋转包围盒初筛，孔槽、倒角、间隙公差和采样点之间的运动仍需复核。

采样不写入项目。要采用某个姿态，复核该位置后，按获准范围用 `position_instance` 或将 `endOperations` 传给 `edit_product`。组装后的完整单板规则仍应从 `check_system.boards`、KiCad 或相应实体引擎获取。
