# 设置检查参数

用户需要填写引脚、电气规则、线性元件值、模型、激励、探针或验收范围时读此页。先看已有输入，分清更改工程与临时试算。命令参数中的 `<项目ID>` 和 `<整机版本>` 要替换为真实 UUID 和当前整机版本号。

| 步骤 | 命令 | 判断依据 |
| --- | --- | --- |
| 读设置 | `check_inputs` | `inputs` 是当前输入，`options` 给出枚举、默认值、数值范围和单位。无仿真任务时 `inputs.simulation` 为 null。read_project 可能带有编辑器占位参数，不能据此判定用户已设置输入 |
| 查前置条件 | `preflight` | 为具体 `target` 读取 `checks[].blockers`、`warnings`、`inputs` 和 `canRun`。缺少设计信息时先找原理图、器件手册、工艺规则或用户指标 |
| 预览修改 | `configure_checks` | 默认不保存，查看 `saved:false`、拟修改的 `inputs` 和 `warnings`。省略的字段保持原值，下文列出条件变化引起的失效规则 |
| 保存和复核 | 同一命令加 `commit:true`，再用 `run_check` | 用户已授权改动时按原版本提交一次。使用返回的新版号重新检查，不能把预览和条件就绪当作通过 |

## 读出作用域

多板项目用 `scope.boardId` 指定 PCB。已有仿真任务可直接传 `task`，系统按任务查找所属板。若同时传 `scope`，两者须一致。有多项仿真时，更新配置应明确指定 `task` 或 `scope.simulationId`。修改引脚、板规和元件会影响引用该板的所有实例和仿真任务。

```sh
wonderfeb check_inputs '{"id":"<项目ID>","scope":{"boardId":"sensor"}}'
wonderfeb check_inputs '{"id":"<项目ID>","task":"sim_b"}'
wonderfeb preflight '{"id":"<项目ID>","scope":{"boardId":"sensor"},"target":"kicad-erc","strictPins":true,"probeEngines":false}'
```

仅查询输入条件用 preflight。probeEngines:false 不探测程序，ready 只表示输入预检无缺项。run_check 会实际启动计算。

`nets` 列出已分配给焊盘的网络。`quickNets` 和 `spiceNets` 是从器件引脚初步筛出的节点。求解前还要用预检排除无效参数、短接或缺地等问题。

## “给刚放好的 R1 和 C1 完成电气设置，再跑阶跃响应”

可先用[电子设计示例](electronics.md)创建两只器件。演练前提为纯电子模板中的 `pcb` 已放置双引脚 R1、C1，尚未分配网络，也没有仿真任务。用户明确指定 10 kΩ 串联电阻、100 nF 对地电容、3.3 V 激励、5 ms 时长和示例板规。真实项目中按实际设计填写。

```sh
wonderfeb configure_checks - <<'JSON'
{
  "id":"<项目ID>","revision":<整机版本>,"scope":{"boardId":"pcb"},
  "rules":{"minWidth":0.2,"clearance":0.2,"edgeClearance":0.4},
  "pins":[
    {"ref":"R1","pin":1,"net":"IN","pinType":"passive"},
    {"ref":"R1","pin":2,"net":"OUT","pinType":"passive"},
    {"ref":"C1","pin":1,"net":"OUT","pinType":"passive"},
    {"ref":"C1","pin":2,"net":"GND","pinType":"passive"}
  ],
  "components":[{"ref":"R1","value":"10k"},{"ref":"C1","value":"100nF"}],
  "createTask":{"id":"step","name":"RC 阶跃"},
  "simulation":{"source":"IN","probe":"OUT","voltage":3.3,"durationMs":5}
}
JSON
```

检查候选后，若用户授权保存，将上面 JSON 加入顶层 `"commit":true` 再执行，随后读取新的整机版本。新建任务必须给出上述四项输入，不从空项目猜测激励或时长。例中允许输入端与地只有一个焊盘，ERC 仍可能提示，应复核实际接线。

```sh
wonderfeb run_check '{"id":"<项目ID>","revision":<整机版本>,"task":"step","target":"kicad-erc","strictPins":true}'
wonderfeb run_check '{"id":"<项目ID>","revision":<整机版本>,"task":"step","target":"quick_simulation"}'
```

检查快速仿真的 `dc` 与 `finalV`。该理想 RC 电路的时间常数为 1 ms，稳态为 3.3 V，5 ms 末约为 3.278 V。此次计算没有证明实际 PCB 已布通。要检查铜迹，分别运行 `kicad-drc` 和 `kicad-tools`。

- 引脚从 1 开始，`pinType` 取值见 `options.pinTypes`。缺失值在 KiCad 投影为 passive。只对确认的无源脚填写 passive，不能为了绕过严格预检把所有引脚批量设为无源。
- 板规使用 mm。取值范围见 `options.rulesMm`。改规则不重布已有走线。清空网络用 `net:null`，移除显式角色用 `pinType:null`。引脚网络变更后原铜迹仍在，整网重命名应使用 `edit_electronics` 的 `rename_net`。
- 快速仿真按 R、L、C 元件的种类和正数值计算，要求有效网络包含 GND，大写 M 表示兆，小写 m 表示毫。该模型不加载二极管、晶体管等器件的非线性行为。

## “用另一组输入先试算，别更改工程”

仅覆盖本轮 `options`。即使指定全部四项也不会创建任务或更新已有任务。

```sh
wonderfeb run_check '{"id":"<项目ID>","revision":<整机版本>,"task":"step","target":"quick_simulation","options":{"source":"IN","probe":"OUT","voltage":1.8,"durationMs":10}}'
```

## “设置晶体管模型，然后按指定范围验收”

以 `transistor` 模板为例。只有器件资料或用户明确给出 Q1 参数和验收目标时，才可应用下列数值。Q1 的引脚按集电极、基极、发射极排列。模型针脚顺序、SI 单位、通用默认值与支持范围均可查 `options.spice`。

```sh
wonderfeb configure_checks '{"id":"<项目ID>","revision":<整机版本>,"task":"sim","components":[{"ref":"Q1","spice":{"type":"NPN","params":{"BF":120,"VAF":80}}}],"simulation":{"source":"VIN","probe":"VOUT","voltage":3.3,"durationMs":4,"acceptance":{"minV":0,"maxV":0.4}}}'
```

同一有效模型只覆盖给出的参数，切换到不同模型会清除旧模型参数。`params.BF:null` 移除显式 BF，之后使用通用值。`spice:null` 清除元件覆盖并恢复自动映射，要明确排除器件用 `{"type":"off"}`。改变激励、探针、电压或时长会清除旧验收范围，可以在同一次提交指定新范围。单独移除验收用 `simulation.acceptance:null`。

获准保存并取得新版本后，用 `run_check` 检查 ngspice。只有与保存任务匹配的 27 °C 阶跃条件下，才按该任务的末端电压上下限判定。快速仿真仅提供计算值。测得的输出不得反推验收要求。

```sh
wonderfeb run_check '{"id":"<项目ID>","revision":<整机版本>,"task":"sim","target":"ngspice","options":{"mode":"tran","wave":"step","temperature":27}}'
```
