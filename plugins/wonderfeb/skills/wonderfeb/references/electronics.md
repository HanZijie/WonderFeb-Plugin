# 原理图、PCB 与编辑命令

先读 `read_product` 的简表，确定目标 PCB 和图纸。读取 `read_project` 时加 `contacts:true` 取得绝对焊盘坐标。多板项目外层加 `"scope":{"boardId":"真实板号"}`。板原点位于左上，X 向右，Y 向下，单位 mm，元件顺时针旋转 90° 的整数倍。原理图坐标 sx、sy 独立。引脚从 1 开始，库索引、走线节点序号从 0 开始。

## 从两只元件开始

用户要求在空白电子项目搭 10 kΩ、100 nF 的 RC 低通，并以 3.3 V 阶跃测输出。新建前确认是演练还是已有项目。以下第一条命令创建独立练习项目，后续在同一 shell 中执行。

```sh
ID="$(wonderfeb create_project '{"name":"RC 练习","template":"electronic"}' | node -pe 'JSON.parse(require("node:fs").readFileSync(0,"utf8")).id')"
wonderfeb library
wonderfeb edit_electronics - <<JSON
{"id":"$ID","revision":1,"scope":{"boardId":"pcb"},"sheetId":"sheet","operations":[
 {"op":"add","index":0,"ref":"R1","x":16,"y":20,"value":"10k"},
 {"op":"add","index":1,"ref":"C1","x":32,"y":20,"value":"100nF"}
],"commit":true}
JSON
```

先核对本机 `library` 确认 0、1 仍是电阻、电容。上例是明确要求创建并保存练习电路时的操作。将返回的新版本和 ID 交给[检查输入与 RC 例子](check-setup.md)，按电路指定引脚角色、IN、OUT、GND 和仿真任务。逻辑网络接通即可做线性仿真。仍需独立检查铜迹和实物连接。

## 具体操作

`edit_electronics` 接收 id、revision、scope、operations、可选 sheetId。默认预览。加 `full:true` 查看候选。加 `requireClean:true` 会在内置检查有错误时拒绝本次操作，设计中途仍有飞线时可能不适用。仅在要求保存时加 `commit:true`。原有 MCP `edit_project` 需 note，使用 `dryRun:true` 预览。

| 操作 | 语义和常用字段 |
| --- | --- |
| add、remove | add 传库 index、x、y、可选 ref、value 和按引脚顺序排列的 nets。remove 传 id，删除器件后核对残留铜迹 |
| component、pads | component 传 ref、values，可改 x、y、rotation、w、d、h、sx、sy、value。pads 替换完整焊盘列表，保留各项的 x、y、diameter、drill、pinType、net |
| net、pin_type、model | 指定引脚的逻辑网络或角色，器件模型用 type 和 params。批量配置和清空字段优先 configure_checks |
| settings、acceptance | board 可调 width、depth、thickness 和规则。改变仿真激励优先用 configure_checks 联动验收范围。异形板用 set_outline 和机械预览 |
| route | id、net、layer、width、points。折线点为绝对坐标，F 为顶层，B 为底层，内层使用 In1 至 In30。跨层须接触通孔或相应过孔。内层走线使用 [多层 CLI](multilayer.md) |
| CLI 扩展 rename_ref、rename_net | 位号传 ref 与 newRef。改网络传 from 和 to，更新铜迹与所属任务的同名网络。合并已命名网络需明确指定 merge:true |
| CLI 扩展 duplicate、rotate、align | 复制传 ref、newRef、x、y，可选 sx、sy，默认不带旧网络。rotate 传 ref 和 turns。align 传 refs、axis 及目标 at，或 distribute:true 等距排列，axis 为 x、y、sx、sy |
| CLI 扩展 connect | from、to 是 `{"ref":"R1","pin":2}`。默认只接逻辑网络，加 route 后生成直线与 45° 拐角。viaPoints 是路径经过点，不会钻孔 |
| CLI 扩展 via、trace、bend | via 传 point、net，可传 ref、diameter、drill。trace 改指定 id 的 values，可设点列、层、网络、宽度。bend 用 id、index、point 调内部拐点，insert:true 插入，point:null 删除 |

## “R1.2 和 C1.1 已接 OUT，把它们走在顶层”

以 RC 例子完成设置后的版本为 `$REV`。先量距离，再预览。若两端属于不同已命名网络，先说明合并将影响的范围。

```sh
wonderfeb inspect_board - <<JSON
{"id":"$ID","net":"OUT"}
JSON
wonderfeb measure_board - <<JSON
{"id":"$ID","from":{"ref":"R1","pin":2},"to":{"ref":"C1","pin":1}}
JSON
wonderfeb edit_electronics - <<JSON
{"id":"$ID","revision":$REV,"full":true,"operations":[
 {"op":"connect","from":{"ref":"R1","pin":2},"to":{"ref":"C1","pin":1},"route":{"layer":"F","width":0.3}}
]}
JSON
```

## “换层后改线宽，并移动内部折点”

本例独立于上一段预览。没有先提交上一段时，过孔和底层线可能与焊盘孤立。示例假设已核对 OUT 网络、位置和板规。预览后核对剩余飞线、端点、过孔环宽及铜间距。实际坐标用 inspect_board 返回的数值。

```sh
wonderfeb edit_electronics - <<JSON
{"id":"$ID","revision":$REV,"operations":[
 {"op":"via","ref":"VIA1","point":[24,20],"net":"OUT","diameter":0.8,"drill":0.4},
 {"op":"route","id":"back1","net":"OUT","layer":"B","width":0.25,"points":[[24,20],[26,22],[30,22]]},
 {"op":"bend","id":"back1","index":1,"point":[27,22]},
 {"op":"trace","id":"back1","values":{"width":0.3}}
]}
JSON
```

这条演示线路末端仍悬空，不应判定已布通。逻辑图按位号和同名网络关联，多页原理图仍共享板内网络。跨板同名网络需显式接线。布局、布线搜索与失败处理读 [PCB 算法](pcb-algorithms.md)。电气检查和仿真输入见[检查参数](check-setup.md)。
