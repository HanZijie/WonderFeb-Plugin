# 产品项目与版本

项目是数据容器。每份设计有独立 id、name、revision。PCB 可以没有外壳，纯机械产品无需虚构电路板。同一设计可在多个装配中引用。

## 新建或发现

```sh
wonderfeb list_projects
wonderfeb create_project '{"name":"显示仪表","template":"empty"}'
```

创建后取返回的 id 和 revision。模板可选 empty 空产品、electronic 纯电子、mechanical 独立支架、product-demo 多板装配、blank 旧版空板、filter 已布线滤波板、display 显示模块布局、transistor NPN 反相器。复制项目用 create_project 的 name 和 copyFrom。归档或取消归档用 archive_project 的 id 和 archived 布尔值。

## “一个主控、一块电源、两块相同传感器板”

在新建的空产品里使用三份 PCB 定义，放置四个实例。下面使用名为 `$ID` 的项目 UUID，`$REV` 为数值整机版本。

```sh
wonderfeb preview_product - <<JSON
{"id":"$ID","revision":$REV,"operations":[
 {"op":"create","kind":"board","id":"cpu","name":"主控板"},
 {"op":"create","kind":"board","id":"power","name":"电源板"},
 {"op":"create","kind":"board","id":"sensor","name":"传感器板"},
 {"op":"create","kind":"schematic","id":"root","boardId":"cpu","name":"总图"},
 {"op":"create","kind":"schematic","id":"io","boardId":"cpu","parentId":"root","name":"接口","refs":[]},
 {"op":"create","kind":"assembly","id":"main","name":"整机","instances":[
   {"id":"ctrl","definitionId":"cpu"},{"id":"supply","definitionId":"power","x":75},
   {"id":"left","definitionId":"sensor","y":50},{"id":"right","definitionId":"sensor","x":75,"y":50}
 ]},
 {"op":"create","kind":"variant","id":"v1","name":"四板版","assemblyId":"main"},
 {"op":"create","kind":"asset","id":"notes","name":"设计说明","text":"板间连接待定义"}
]}
JSON
```

初筛会提示连线未定义。需要保存时，核对相同输入再使用 `edit_product`，它默认提交。批次内的操作要完整，通过验证才增加一个整机版本。修改文档用 update(id,patch)，重命名整个产品用 rename(name)。copy_design(id,newId,name) 复制文档。删除用 delete(id)，仍被引用时需先处理依赖。原理图分页引用所属 PCB 的位号集合 refs。修改数组会整体替换，先读取完整旧值。

## 范围、历史和导入

```sh
wonderfeb read_product "{\"id\":\"$ID\",\"summary\":true}"
wonderfeb read_product "{\"id\":\"$ID\",\"designId\":\"main\"}"
wonderfeb project_history "{\"id\":\"$ID\"}"
wonderfeb design_history "{\"id\":\"$ID\",\"designId\":\"sensor\"}"
wonderfeb compare_revisions "{\"id\":\"$ID\",\"from\":1,\"to\":$REV}"
```

- `restore_design` 传 id、revision、designId、restore。restore 为该设计的独立历史版本。恢复整机使用 `restore_project`，restore 为整机旧版号。两者均新建一个版本。锁定或失效引用可能阻止恢复。不要绕开锁定直接改数据库。
- `wonderfeb export_project "{\"id\":\"$ID\",\"format\":\"json\"}" --out backup.wonderfeb.json` 备份当前设计快照，不含会话与全部历史。其他已有格式为 kicad、spice、bom、positions、issues，需指向单板。KiCad 简化导出对异形板有约束。
- `wonderfeb import_design '{"file":"backup.wonderfeb.json"}'` 预览导入为新项目。可传 name。传已有项目 id 和 revision 时合并至该项目，自动重映射冲突编号。支持 .kicad_pcb、WonderFeb JSON，以及 [STEP、IGES、BREP 原生几何](native-geometry.md)。检查转换警告和文档列表，授权保存时加 commit:true。
