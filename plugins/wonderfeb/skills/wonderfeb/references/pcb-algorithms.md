# PCB 布局与布线的决策示例

先用 `read_project` 读取目标 PCB、真实焊盘与布线规则，核对机械基准、已有铜迹和锁定状态。多板产品要传 `scope.boardId`。多层板先运行 [inspect_stackup](multilayer.md)，PathFinder 可指定实际存在的任一铜层，内层候选用 edit_electronics 保存。两个算法都是 **CLI 预览**，不改数据库。结果的 `revision` 是整机版本，候选绑定这一版的 `scope`。

| 需求 | 首选操作 | 看什么 |
| --- | --- | --- |
| 元件还未布线，想缩短互连 | `place_anneal` | 同一目标函数下的代价、固定器件、移动清单 |
| 指定少量网络，想知道它们如何竞争通道 | `route_pathfinder` | 每轮拥塞格点、剩余飞线、内置规则增量 |
| 跨层、自动过孔、整板重布或单层协商失败 | `run_engine` 的 `freerouting` | 保留手布铜迹，核对网络分类、线宽、过孔与 KiCad 复核 |
| 对高速、阻抗、回流或载流有要求 | 先确认板层、器件手册、目标与工艺 | 下列几何代价均无法直接证明电气性能 |

## 在隔离工程复现实例

在同一个 shell 中顺序运行以下代码块。该函数仅把示例命令指向临时库，真实项目路径不变。所有示例从同一块未布线的显示模块板 v1 出发，彼此独立。

```sh
WF_PCB_DEMO="$(mktemp -d)"
wonderfeb_pcb_demo() { WONDERFEB_HOME="$WF_PCB_DEMO" wonderfeb "$@"; }
WF_PCB_ID="$(wonderfeb_pcb_demo create_project '{"name":"算法演练","template":"display"}' | node -pe 'JSON.parse(require("node:fs").readFileSync(0,"utf8")).id')"
wonderfeb_pcb_demo read_project "{\"id\":\"$WF_PCB_ID\",\"contacts\":true}"
```

### 场景 A · 接口固定，优化未布线器件

用户说“显示屏、USB、按键和安装孔都别动，看看其它元件能不能排得更紧凑。”

采用[模拟退火的概率接受思路](https://pubmed.ncbi.nlm.nih.gov/17813860/)。每步在网格上平移一个允许移动的器件。代价降低时接受，代价升高时用 `exp(-Δ/T)` 决定是否接受。温度逐步降低，最终返回搜索中找到的最低代价布局。代价按各网络焊盘包围盒的宽加高求和，即 HPWL，可另加权重。它只估计布线需求。

```sh
wonderfeb_pcb_demo place_anneal "{\"id\":\"$WF_PCB_ID\",\"revision\":1,\"seed\":42,\"iterations\":2500,\"grid\":0.5}"
```

此模板实测加权代价从 282.97 降到 243.35，移动 6 个器件。回复用户时列出实际移动的位号和前后代价，说明尚未重新布线。固定项见 `kept`。算法自动固定安装孔、过孔、排针、USB、按键、显示屏、已锁元件、全部随板外壳的开孔基准与零件锚点，以及焊盘网络上已有走线的元件。自定义接口和其它机械基准应加入 `fixed`。仅在用户要求下改变这些基准。

### 场景 B · 指定元件对优先靠近

用户说“U1 不动，只移动 C1 和 C2，让它们靠近 U1。”

```sh
wonderfeb_pcb_demo place_anneal - <<JSON
{"id":"$WF_PCB_ID","revision":1,"refs":["C1","C2"],"fixed":["U1"],"seed":42,
 "pairs":[{"a":"C1","b":"U1","weight":6},{"a":"C2","b":"U1","weight":6}]}
JSON
```

附加项为器件中心曼哈顿距离乘以权重。此例代价从 414.97 降到 320.875，U1 保持原位。含附加项的数值不能直接与场景 A 横向比较。如果用户关注特定信号而非器件距离，可以改用 `"weights":{"SDA":3,"SCL":3,"GND":0.25}`。权重只是优化偏好。确认去耦效果还需检查电源脚和回流路径，不能根据中心距离直接下结论。

### 场景 C · 两个网络争用一条通道

用户说“先只走顶层 SDA 和 SCL，看看会不会互相堵住。”

[PathFinder 原始研究](https://janders.eecg.utoronto.ca/1387_2015/readings/pathfinder.pdf)面向 FPGA。这里借用拥塞协商方法，在 PCB 单层正交网格上运行 A*，按需从最近的物理铜岛之间连线。首轮允许新网络共享资源，随后每个网络撤下上一轮自己的候选，按当前占用与历史冲突重新寻路。原板铜迹保持固定。焊盘中心到格点可有短斜段，板框、孔槽和其它网络铜迹设为硬障碍。

```sh
wonderfeb_pcb_demo route_pathfinder - --out "$WF_PCB_DEMO/path.json" <<JSON
{"id":"$WF_PCB_ID","revision":1,"nets":["SDA","SCL"],"layer":"F","grid":0.25,"width":0.2,"iterations":12}
JSON
node -p 'JSON.stringify(require(process.argv[1]),null,2)' "$WF_PCB_DEMO/path.json"
```

此例 `metrics.conflicts` 为 `[145,5,0]`，全板飞线从 21 条减少到 19 条。两条目标网络已连通，其余网络仍待布线。拥塞格点数不等于短路数量。该算法没有自动换层、差分耦合、等长或时序优化。B 层需要可在底层接入的通孔端点。

### 场景 D · 资源不足，保留原板

用户说“最多试一轮，没走通就别写入。”

```sh
wonderfeb_pcb_demo route_pathfinder - <<JSON
{"id":"$WF_PCB_ID","revision":1,"nets":["SDA","SCL"],"iterations":1}
JSON
```

此例 `status` 为 `blocked`，`operations` 为空。若固定障碍把通道切断，增加轮次也无法打通。可减小 `grid` 再试，或用 Freerouting 试跨层。不要为消除冲突擅自放宽板规。网格最多 24 万格，一次最多选 48 个网络、128 条飞线，工作量超出预算会报错。

## 候选复核与落库

`candidate` 表示已生成候选，`unchanged` 表示没有必要或无法改善，`blocked` 表示本次规划未通过。对于参数错误、锁定冲突或过期版本，CLI 返回非零退出码。仅使用 `candidate` 的原始操作和原始作用域。以下代码把场景 C 的输出传回已有 MCP 工具做一次只读预演。

```sh
node -e '
const {id,revision,scope,status,operations}=require(process.argv[1])
if(status!=="candidate"||!operations.length) throw Error("无可预演的候选")
console.log(JSON.stringify({id,revision,scope,operations,dryRun:true,note:"预演 SDA 与 SCL 顶层布线"}))
' "$WF_PCB_DEMO/path.json" | wonderfeb_pcb_demo edit_project -
```

真实项目中先核对 `checks.newIssues`、剩余未连接和受影响的机械关系。用户授权实际修改后，才把同一版参数中的 `dryRun` 改为 `false`。若版本已变化，在新版本重新搜索。保存后用新版本运行 KiCad ERC、DRC、kicad-tools，涉及外壳时再核查装配。内置增量检查不会清除无关的既有错误。
