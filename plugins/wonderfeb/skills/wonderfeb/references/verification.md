# 检查顺序与证据

[输入设置](check-setup.md) 用于选择和修改检查参数。[仿真](simulation.md) 给出 RLC、ngspice 和验收例子。

## 发起前

```sh
wonderfeb preflight - <<JSON
{"id":"$ID","revision":$REV,"scope":{"boardId":"pcb"},"target":"kicad-erc","strictPins":true}
JSON
```

按需指定目标。省略 target 或指定 all 可查看所有内置与引擎条件。review 检查联合复核所需的八项。缺少 tscircuit 时，CLI 的整批预检会阻止启动，工作台和 MCP 发起的批次也无法全部通过。可以对已就绪的引擎逐项执行。详见[配置与复核范围](installation.md)。单个目标可加 options 试算运行参数。默认调用 engine_status 探测本机程序，`probeEngines:false` 只核对输入，结果为 not_probed 时不能声称引擎可用。

| 返回 | 处理 |
| --- | --- |
| blocked | 存在阻断。按 blockers 的 refs、field 和 method 定位。先配置或向用户询问确实缺失的指标，再预检 |
| limited | 可运行，必须说明 warnings 中的检测盲区、近似模型或未设置验收范围 |
| ready | 已检查的输入具备发起条件。仍可能发生数值失败或检出设计问题 |

原有 MCP 接口保留原行为。通过 CLI 的 run_check 或 run_analysis 发起时会先预检，缺少条件将返回 started:false、state:blocked、preflight，不添加任务。严格引脚要求通过 run_check 的 strictPins 传入，普通 ERC 可用默认角色继续，但检测覆盖受限。

## “刚布完线，检查结果”

```sh
for target in quick kicad-erc kicad-drc kicad-tools
do
  wonderfeb run_check - <<JSON
{"id":"$ID","revision":$REV,"scope":{"boardId":"pcb"},"target":"$target"}
JSON
done
```

| 目标 | 输入与检查范围 |
| --- | --- |
| quick | 当前板内置 ERC、DRC 和外壳粗检。新建空板没有有效检查对象 |
| kicad-erc | 核对引脚类型、驱动和电源。未赋类型的引脚按无源处理。图形符号与真实芯片映射仍需核验 |
| kicad-drc | 板框、线宽、铜间距、连接和丝印。未完成布线可运行 DRC 发现问题 |
| kicad-tools | 至少一条有网络名的连接。按铜迹几何复核连通与长度，单焊盘网络不能证明信号已接到负载 |
| tscircuit | 编译网络映射。options.add 接收含 index、x、y、nets 的数组，可指定 ref、value、rotation、sx、sy。指定完整引脚列表。增量设计返回候选 |
| freerouting | 至少有两个引脚同网。options 可设 passes、width、viaDiameter、viaDrill、netWidths、reroute。默认保留旧铜迹。仅在用户要求重布时置 reroute:true |
| quick_simulation、ngspice | [按模型和任务选择](simulation.md)，铜迹尚未完成也能按电气网络求解 |
| solidcraft、cadquery、freecad、stepup | [按建模场景选择](mechanical.md)，clearance 指要求的机械间隙，单位 mm。关闭外壳时无法复核外壳间隙 |

## 联合复核及单项结果

- `wonderfeb review_board "{\"id\":\"$ID\",\"revision\":$REV,\"scope\":{\"boardId\":\"pcb\"}}"` 先核对所需条件，再启动八项联合复核，默认等待 150 秒。条件不齐时对可运行的项目单独发起 run_check。原 MCP 的 review_project 返回批次，verification_status 查询同范围的最近复核结论。
- `wonderfeb verify_product "{\"id\":\"$ID\"}"` 汇总已有引擎证据、各板内置规则和各装配初筛，不能代替一次联合复核。按 scope、revision、batch 区分证据。engine_runs 查任务列表，engine_result 提供摘要。需要全部问题、网格或候选时用 `wonderfeb analysis_data "{\"id\":\"$ID\",\"job\":\"$JOB\"}" --out report.json`。
- run_analysis 传 engine，run_check 传 target。waitMs 范围 0 至 300000。任务仍在执行时对同一 job 使用 wait_job。发现进程失败时保留错误摘要、条件与版本。运行完成后核对 verdict 与错误数。多项独立记录不能拼成同一批次的通过结论。
- Freerouting 与 tscircuit 增量方案先检查候选及缺失连线。用户授权采用时用 apply_engine 传 id、job 和对应 revision，保存后针对新版本重新复核。机械变更按 preview_changes 和 apply_changes 路径处理。
