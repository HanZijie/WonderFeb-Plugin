# 仿真、扫描与验收

优先确定用户希望得到工作点、阶跃波形、交流响应还是直流传输关系。先用 [check_inputs 与 configure_checks](check-setup.md) 确定器件、网络和目标。在电气模型具备求解条件时直接发起计算，避免让用户代为点击。

## “先看一眼滤波效果，再用 ngspice 核对”

本例用 filter 模板的任务 sim。替换项目 `$ID` 和已保存整机版本 `$REV`。在 product-demo 中用 sim 或 sim_b 对应两个通道。没有已保存任务时，先查输入并创建任务，或指定 scope 和本轮全部电气参数。不要把单板编辑视图的临时默认值当成设计要求。

```sh
wonderfeb check_inputs "{\"id\":\"$ID\",\"task\":\"sim\"}"
wonderfeb run_check - <<JSON
{"id":"$ID","revision":$REV,"task":"sim","target":"quick_simulation"}
JSON
wonderfeb run_simulation - <<JSON
{"id":"$ID","revision":$REV,"task":"sim","options":{"mode":"tran","wave":"step","temperature":27}}
JSON
```

- 前者用理想 RLC 线性模型，读取 dc、finalV、atMs 及 warnings。激励和探针须接入有效模型，参考地为 GND。快速仿真忽略的器件及收敛问题要说明。需要完整线性采样时加 `full:true`。
- 后者使用真实 ngspice，返回 job、运行状态、警告、验收和波形摘要。默认等待 60 秒。waitMs 为 0 时只提交，超时时用 `wait_job` 查现有任务。不要因界面未刷新重复提交。
- 快速模型的稳态 dc 与指定时刻 finalV 含义不同。对照 ngspice 前先统一时间、激励、模型、测点和单位。上例滤波板 OUT_A 在 12 ms 约为 2.511 V，稳态约为 2.514 V。
- 仅使用 MCP 时可调 simulate_project 获取内置线性解，或 run_engine 指定 ngspice 后用 engine_result 等待 job。多板必须传 scope。先查清前置条件，旧入口未强制执行新版预检。

## “观察两个节点的频响”

以 filter 模板为例。AC 分析采用 1 V 小信号激励。主输出 probe 和附加 probes 去重后合计最多六个。核对增益 dB、相位与参考频点，确认电路确有适用的幅频特性再解释截止频率。

```sh
wonderfeb run_simulation - <<JSON
{"id":"$ID","revision":$REV,"task":"sim","options":{"mode":"ac","source":"IN_A","probe":"OUT_A","probes":["RC_A"],"startHz":1,"endHz":100000}}
JSON
```

## “扫温度，保留每次结果”

```sh
wonderfeb sweep_simulation - <<JSON
{"id":"$ID","revision":$REV,"task":"sim","parameter":"temperature","values":[0,27,60],"options":{"mode":"tran","wave":"step"}}
JSON
```

同一版本串行运行 1 至 24 个点。每点返回 job。检查 complete、remaining 和每行的 state，遇失败或超时会停止提交余下点。可扫描 voltage、temperature、frequency、durationMs。只有瞬态正弦或脉冲才用 frequency 分点。瞬态 duty 按百分比，时长为 ms，最多 150 个周期。直流扫描用 `mode:"dc"` 与 startV、endV，如 transistor 模板的 0 到 3.3 V。工作点用 `mode:"op"`。没有温度参数的模型不一定体现实际热漂移。

## 保存波形、比较历史或停止

```sh
wonderfeb wait_job "{\"id\":\"$ID\",\"job\":\"$JOB\",\"waitMs\":90000}"
wonderfeb simulation_data "{\"id\":\"$ID\",\"job\":\"$JOB\",\"format\":\"csv\"}" --out waveform.csv
wonderfeb compare_simulations "{\"id\":\"$ID\",\"jobs\":[\"$JOB\",\"$OTHER_JOB\"]}"
```

simulation_data 还支持 json 和 netlist。CSV 保存所有采样点。比较限定同一板、同一任务，输出保留各自工况和版本。要求停止时调用 cancel_engine 并传 id 与 job，随后核对实际状态。历史记录按项目保留最近 80 项。

## 判定

验收范围只来自用户或明确的设计要求，用 configure_checks 设置 simulation.acceptance。27 °C 下与任务条件相符的阶跃仿真才对指定时刻的主测点电压按闭区间判定。无范围、临时改变工况、扫描和采样不完整均不能作为验收通过。查看 acceptance.status、message、实际值和 warnings。若模型为通用近似，要说明结论仅适用于该模型。
