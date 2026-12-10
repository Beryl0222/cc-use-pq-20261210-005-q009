# 社区影展排映核验台

影展收到共同权利人交来的版本授权和临时停用通知。工作台按指定收件时点复算排期。输出能解释一场为何采用某个候选场次、被谁暂停、用了哪些授权，以及同一节目单在不同收件时点为何不同。示例和测试只使用合成资料。

## 准备和验收

需要 Node.js 22，以及锁定的 TypeScript 开发依赖。依赖准备好后执行 `npm run build`、`npm test` 和 `npm run acceptance`。验收使用临时目录生成两期独立档案，逐字节准备第一期的输入，随后用不同读取尺寸复算两期，查看停用撤回、候选位交换及证据回查。`npm run acceptance:access` 跑无障碍联映场景：分路组合因辅助轨许可只覆盖后半段而失败、改用内嵌备用版、设备确认与证据回查，以及随后节目复用未被选中组合的设备。

执行 `npm run desk -- --help` 可查看命令。所有命令仅处理本地文件。`examples/accessibility/` 是一份可直接运行的合成无障碍联映样例（先 `npm run build`，再 `node scripts/generate-access-example.mjs` 重建交接摘要）。

| 命令 | 用途 |
| --- | --- |
| preview | 读取当期输入，输出完整排映判断 |
| issue | 生成独立 JSON 档案，已存在的路径会报错 |
| verify | 使用签发时的输入和时点重新计算全部决定 |
| compare | 查看同一影展两次签发间的排映、使用量和收件变化 |
| evidence | 查一场涉及的原始记录，输出字节区间和文本 |
| intake | 按共同权利人和收件编号查看材料状态、版本处理和受影响候选位 |

## 输入

- 目录 JSON 的顶层有 `festival`、`partners`、`rooms`、`films`。场地含 `id`、`district`、`capacity`、`tracks`。片目含 `id`、`title`、`holders`、`editions`。每个版本登记 `id`、整数分钟 `runtime` 和支持的 `tracks`。目录可选 `devices`（或 `deviceGroups`/`equipment`）登记设备组目录，每项含 `group`（或 `id`）、可选 `room`、`outputs`（或 `tracks`，数组或 `main|caption` 形式的字符串）；设备组的实际输出轨以交接流确认记录为准，目录登记不能替代确认。
- 排期 JSON 包含 `requests` 和已确认的 `bookings`。请求含 `id`、`film`、`edition`、`track`、`use`、`seats`、`received`、`priority`、`earliest`、`latest` 和 `choices`。用途取 `lesson` 或 `public`，优先级 1 到 5，越大越先。候选位按提供顺序尝试，每项包含 `id`、`room`、`start`。确认场次登记 `id`、`room`、`begin`、`end`，并可选 `device` 或 `devices`（设备组编号数组）表示该已确认场次借用/占用的设备。时段使用左闭右开整数分钟。
- 清单 JSON 包含 `sources`。每项包含 `label`、相对 `file`，可选独立 `handover`。交接单格式版本 `screening-handover/1`，还要登记 `file` 标签、`deliveryCount`、`issuedAt` 和 `receipts`。每项收件声明包含 `partner`、`delivery`、`received`、`digest`、`records`。交接单指出实收与声明差异。授权可用性由原始封册和登记规则决定。
- 交接 CSV 使用 UTF-8。字段内逗号、引号和换行使用双引号包住，引号加倍。记录以 LF 或 CRLF 结束。可以任意切分读取，包括切在一个 UTF-8 字符内部。
- `OPEN,1,机构,交接号,收件分` 开册，`CLOSE,正文行数,摘要` 结册。册正文摘要是每行原始字节 SHA-256 的 32 字节摘要顺序拼接后再做 SHA-256。册字节指纹额外包括开册和结册。偏移从 0 开始，结束偏移不含在原文内，原文包含换行符。
- 正文授权含行类型 `GRANT`、材料编号、修订序号、片目、版本、地区、音轨、用途、起止、座位上限、许可场次数和备注。停用行 `HOLD` 从片目开始登记片目、版本、地区、用途、起止和备注。撤回行 `CANCEL` 在修订序号后登记 `grant` 或 `hold` 及原因，使用同一出具方的材料编号。
- 设备确认走同一条封册交接流（可放在清单的另一个 `sources` 项里，同样要求完整 `OPEN/CLOSE` 封册与可选交接单）。`DEVICE,<材料编号>,<修订序号>,<设备组>,<所在场地>,<实际输出轨>,<备注>` 确认设备组已在登记场地、且实际输出所列音轨（多轨用 `|`、`;` 或逗号分隔，如 `main|caption`）；也接受六/五字段的省略形状及 `EQUIP`、`GEAR`、`DEVICE_GROUP` 等同义行类型。`LOAN,<材料编号>,<修订序号>,<设备组>,<开始分>,<结束分>,<借出场次>,<备注>` 登记设备借给相邻场次造成的占用区间（同义 `LEND`、`DEVICE_LOAN` 等）。`CANCEL,<编号>,<修订>,device|loan,<原因>` 撤回对应设备确认或借用。设备行与授权行一样只在封册校验通过后进入登记，因此读取尺寸或分块位置不可能让程序在只读到主轨时先行获准。

### 无障碍联映候选与组合

普通单轨请求（没有下面的 `access` 计划）完全按原规则处理，报告形状不变。需要同时输出主语种和辅助内容的请求可带 `access`（同义 `accessibility`/`joint`）：

```json
{
  "id": "AccessJoint", "film": "Reeds", "edition": "Full", "track": "main",
  "use": "public", "seats": 30, "received": 70, "priority": 5,
  "earliest": 100, "latest": 200,
  "choices": [{ "id": "Morning", "room": "Gallery", "start": 110 }],
  "access": {
    "required": ["main", "caption"],
    "combos": [
      { "id": "SplitDual", "mode": "split", "edition": "Full",
        "tracks": ["main", "caption"], "group": "DG-Split-01" },
      { "id": "EmbeddedBackup", "mode": "embedded", "edition": "Embedded",
        "tracks": ["main"], "embedded": ["caption"] }
    ]
  }
}
```

每个候选位（`choices` 项）按顺序尝试计划中的组合：`split` 表示用已确认的分路设备组分别输出 `tracks` 里的每条轨；`embedded` 表示改用带内嵌辅助内容的备用版本（`edition` 可与请求主版本不同，`embedded` 仅作内容说明，授权按组合实际 `tracks` 核对）；`single` 为普通单轨。组合也可直接放在请求顶层 `combos`，或写在单个候选位的 `combos`/`access` 中，候选位自身的 `edition`/`mode`/`tracks`/`group` 会合成一个组合。

单个组合依次核对：版本与场地目录、场地与版本是否登记所需音轨、座位、时间窗、场地重叠；若指定 `group`，还要有交接流（或目录）确认的设备组、确认场地一致、确认的实际输出轨覆盖组合所需轨、设备借用/占用区间不重叠；随后对组合的每条输出轨核对每个共同权利人在同一 `片目/版本/地区/用途` 范围、覆盖整场时段、座位与许可场次余额的有效授权，并检查同范围停用。任一环节失败给出稳定码：`edition_unknown`、`room_unknown`、`track_unavailable`、`room_capacity`、`outside_window`、`room_busy`、`device_required`、`device_unconfirmed`、`device_room`、`device_outputs`、`device_busy`、`held`、`rights_missing`、`available`。同一档两种（或全部）组合都失败才放弃该候选位，候选位级码取最靠前的阻断阶段。

只有中选组合会提交许可计数、登记场地占用和设备组占用；未选中的组合只做检查，不锁器材、不吃许可。中选内嵌备用版时，其首选分路组合引用的设备组不会被本场占用，紧随其后的节目可正常使用该设备组。分配仍按请求优先级、收件时间、编号排序；本期重算只使用本期结果。

## 排映和回查

未来收件在历史时点不可见。只有完整封册进入登记。同一机构的同一交接号若出现内容分歧，该收件号进入争议；字节相同的副本只登记一次。修订应连续，停用和授权按登记材料分别撤回，地域、用途和版本范围保持原登记约定。独立交接单有自己的出具时点。保留旧期所用的原始输入，可以重新验证当时的决定。

按优先级、收件时间和编号安排场次。候选位需满足目录、时段、场地能力、无重叠占用、无有效停用及每个共同权利人都有有效授权。未选的候选位不占场地或配额。多个许可同时可用时，优先使用最早到期的合法许可。一期重新计算只使用本期分配结果。调整程序输入后签发新档，再比较差异。档案摘要用来核对内容，独立证据查回同时检查原件完整摘要和所引用的准确字节。

无障碍联映在上述规则上增加组合层：一场的 `screenings[].attempts[]` 仍是候选位，联映请求的候选位带 `combos[]`，逐项给出组合编号、输出方式 `mode`、实际版本 `edition`、输出轨 `tracks`、设备组 `group`、阻断码，以及每轨各权利人的 `holders` 授权候选/中选资料和设备确认/冲突的原始 `origin`。中选后请求与候选位上记录 `selectedCombo`、`selectedMode`、`usedEdition`、`selectedTracks`、`selectedGroup`，可直接回答“用了哪个版本与设备组合、每种输出靠哪条资料获准、为何改用备用”。报告顶层新增 `equipment`（交接流确认的设备组与借用区间及登记决定，别名 `devices`）和 `deviceUsage`（本期被中选组合占用的设备组、场次分钟与请求），`summary.modes` 统计 `single/split/embedded`。`evidence --request ID` 会把失败组合所引用的授权、停用和设备行一并按字节区间查回；`intake --partner P --delivery D` 会列出该交接材料影响到的每个组合及其审查/中选/设备引用；`compare` 对组合或版本变化返回 `combo`/`material` 变更并给出 `deviceUsage` 差异。

### 无障碍样例走查

`examples/accessibility/` 还原题目场景：首选分路组合 `SplitDual` 使用已由 `AccessTech/DeviceConfirm` 封册确认、在 `Gallery` 且实际输出 `main|caption` 的设备组 `DG-Split-01`；主轨授权覆盖整场，而 `CaptionHalf` 辅助轨授权只覆盖 `[125,140)`，即候选时段 `[110,140)` 的后半段，因此分路组合以 `rights_missing`（caption 两权利人皆为 `window`）失败；备用组合 `EmbeddedBackup` 改用 `Reeds/Embedded`（辅助内容内嵌）并凭双方完整授权中选。随后 `NextJoint` 在 `[145,175)` 继续使用 `DG-Split-01`，证明未选中组合不锁设备。

```sh
npm run build
node scripts/generate-access-example.mjs
npm run desk -- preview --policy examples/accessibility/policy.json \
  --programme examples/accessibility/programme.json \
  --manifest examples/accessibility/manifest.json --cutoff 100 --width 1
npm run desk -- issue --policy examples/accessibility/policy.json \
  --programme examples/accessibility/programme.json \
  --manifest examples/accessibility/manifest.json --cutoff 100 \
  --output examples/accessibility/access-report.json --width 1
npm run desk -- evidence --report examples/accessibility/access-report.json \
  --manifest examples/accessibility/manifest.json --request AccessJoint
npm run desk -- intake --report examples/accessibility/access-report.json \
  --partner AccessTech --delivery DeviceConfirm
npm run acceptance:access
```

用 `ACCESS_EXAMPLE_LOAN=1 node scripts/generate-access-example.mjs` 重新生成带设备借用的样例（封册与交接摘要会一并重建），可看到分路组合改以 `device_busy` 失败——设备借给了 `EastHall` 的相邻场次，`Gallery` 房间本身为空——备用版仍中选；去掉环境变量再跑一次即恢复主场景。
