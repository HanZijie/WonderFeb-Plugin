# 原生几何与混合建模

适用于 STEP、STP、IGES、IGS 和 Open CASCADE 文本或二进制 BREP 文件。用本机 CadQuery 环境中的 OCCT 读取精确边界几何。原文件经无损压缩保存在产品快照中，显示网格可以删除重建。导入不会推断原始 CAD 软件中的草图、参数、配合或特征历史。一个文件对应一个独立零件定义，可以在多个装配体重复使用。

## 导入与检查

启动参数 `id` 是 WonderFeb 产品 UUID，`doc` 是该产品下的零件文档编号。所有距离用 mm，面积用 mm²，体积用 mm³。BREP 坐标按 mm 解释。源文件上限 64 MB，含压缩源文件的整个产品快照上限 16 MB。输入文件由本机路径提供，HTTP 和 MCP Apps 界面只能提交上传的文件数据。

```sh
wonderfeb workspace '{"action":"context"}'
wonderfeb import_geometry '{"file":"/absolute/path/panel.step","id":"<产品ID>","revision":2,"doc":"skin","name":"仪表台曲面"}'
```

默认预览。已有产品同时传 id、revision。两者都省略时，提交会创建独立的新产品。核对返回的文件摘要、边界框、面数、单位和警告。明确采用时重复原参数并带上预览返回的 geometryId 和 commit。下面示范同时装入现有 main 装配的原点。

```sh
wonderfeb import_geometry '{"file":"/absolute/path/panel.step","id":"<产品ID>","revision":2,"doc":"skin","name":"仪表台曲面","assemblyId":"main","instanceId":"skin_front","geometryId":"<预览几何ID>","commit":true}'
wonderfeb inspect_geometry '{"id":"<产品ID>","doc":"skin","start":0,"limit":40}'
# 展示零件时由宿主调用 MCP 工具 wonderfeb_workbench，参数为 {"id":"<产品ID>","doc":"skin","view":"cad"}
```

`import_design` 也识别这些扩展名。需要指定 doc、材料、网格公差 tolerance 或实例时用 `import_geometry`。公差为 0.001 至 5 mm，默认 0.05，仅影响显示网格。面数很多时按 start 和 limit 分页查看。stats.solids 为 0 时没有可用的封闭实体。可先用 sew 缝合，再按需要用 thicken 加厚。多个实体按一个文件整体导入，通孔可能切穿轴线经过的多个实体。混合了独立面和实体时应先在源 CAD 中拆分。装配碰撞用旋转包围盒初筛。

## 从用户选择的位置继续

在「3D 建模」右下开启「选点」，单击曲面即可选中。画布只定位候选三角形，OCCT 在实际裁剪面上计算精确位置、UV 参数和有向单位法向。面上不同位置可以分别引用。检查 `workspace context` 中的 references，或按[批次号](workspace.md)读取会话中的引用。用数组里稳定的 id（推荐），也可用从 1 起的显示序号。面编号 faceIndex 从 0 起，界面上的「面 1」对应 0。

```sh
wonderfeb surface_pick '{"id":"<产品ID>","doc":"skin","revision":3,"reference":1}'
wonderfeb surface_pick '{"id":"<产品ID>","doc":"skin","revision":3,"reference":"<引用ID>","batch":"<批次号>"}'
wonderfeb surface_pick '{"id":"<产品ID>","doc":"skin","revision":3,"faceIndex":0,"point":[12.58,9.95,-0.729]}'
```

第三种方式将任意近似坐标投影到指定面，返回 distance。靠近切边或孔时可能落到边界，使用前核对偏差和位置。返回的 anchor 可以直接作为后续特征参数。法向由原始面的方向决定，开放曲面没有天然的内外。curvature 可用时主曲率单位为 1/mm。不要将三角网格法向当成精确结果。

独立视图引用的 space 为 native-mm。装配引用用 assembly-mm、instancePath 和 ref 指向实例和定义，localPoint、localNormal 为定义坐标。两者均可用于 reference。修改共享定义会更新所有引用实例。仅修改某个实例时须先将其另存为独立设计，然后在新定义上选点。整机 revision 或几何标识变化后，先重新核实并选点。

## 示例一　自由曲面偏移 1 mm，加厚 2 mm，再在两个选点钻通孔

```sh
wonderfeb hybrid_model - <<'JSON'
{"id":"<产品ID>","doc":"skin","revision":3,"features":[
  {"id":"wall","kind":"thicken","offset":1,"thickness":2},
  {"id":"h1","kind":"hole","diameter":3.2,"anchor":{"reference":1}},
  {"id":"h2","kind":"hole","diameter":3.2,"anchor":{"reference":2}}
]}
JSON
```

先确认用户想要的间隙方向。offset 和 thickness 都有正负号。单片曲面或单一开放壳才能加厚。检查 warnings、stats.valid、solids、volume 和孔位，不能把开放面体积 0 当成检查通过。偏移超过局部曲率允许范围时可能自交，失败不产生设计版本。使用明确的原参数、原 revision 及预览返回的 geometryId 和 `commit:true` 提交。若用编号引用，期间重新排序会改变候选，几何 ID 校验会阻止提交错位。用户未批准时保留预览。

## 示例二　在实体上沿法向添加凸台

```sh
wonderfeb hybrid_model '{"id":"<产品ID>","revision":4,"doc":"skin","features":[{"id":"post","kind":"boss","anchor":{"reference":"<新引用ID>"},"diameter":6,"height":4}]}'
```

| 特征 | 输入与行为 |
| --- | --- |
| sew | tolerance 为缝合公差，默认 0.001 mm，范围 0.0000001 至 1。可在导入时作为第一项 features 提供。闭壳在验证后可生成实体 |
| thicken | offset 默认为 0，thickness 必须非零 |
| hole | anchor 和 diameter。through 默认为 true。盲孔传 through:false 和 depth，沿法向反方向切入 |
| boss | anchor、diameter、height，沿法向融合圆柱 |
| cut | anchor、width、depth 和 height。前两项为矩形边长，height 为沿法向反方向的切深 |

## 编辑、删除与恢复

`hybrid_model` 默认 append。修改已有特征时先用 `inspect_geometry` 获取 features，保留原顺序、编号和未改动的 anchor，修改尺寸后传 `mode:"replace"` 和完整 features。删除则从该列表移除，空列表可恢复导入几何。每次均从原始文件重放，已保存的锚点固定在零件局部坐标中。改变早期特征后务必重新检查后续定位。每个定义最多 128 条特征。

```sh
wonderfeb design_history '{"id":"<产品ID>","designId":"skin"}'
wonderfeb restore_design --help
```

单独恢复设计、撤销、重新导入完整 WonderFeb JSON 备份都保留原始源文件。避免把压缩源文件送入对话，列出产品用 read_product 的 summary:true，查看几何与历史用 inspect_geometry。
