# demo 数据契约（`demo/data/castle.json`）

本文件是数据导出（export_data.py）与 three.js 应用之间的唯一契约。
JSON 由 `demo/tools/export_data.py` 从仓库中的 C 数据生成，**不得手写**。

## 顶层结构

```json
{
  "meta": {
    "mapWidth": 64,
    "mapHeight": 47,
    "cellCount": 932,
    "roomCountInMap": 343,
    "roomDefinitionCount": 368,
    "saveCellCount": 20,
    "warpCellCount": 8,
    "areaCount": 12,
    "breakableWallCount": 13,
    "sourceFiles": ["src/data/castle_map.c", "src/data/rooms_corridor.c", "..."]
  },
  "areas": [],
  "cells": [],
  "rooms": [],
  "breakableWalls": []
}
```

## areas

`areas` 固定 12 项，按 `id` 升序。

```json
{
  "id": 0,
  "name": "Castle Corridor",
  "short": "Corridor",
  "cellCount": 125,
  "roomCount": 43
}
```

- `name`：来自 `include/constants/areas.h` 注释中的全名（如 `Castle Corridor`）。
- `short`：宏名去掉 `AREA_` 后转成首字母大写词组（`DANCE_HALL` → `Dance Hall`）。
- `cellCount`：地图中属于该区域的非空 cell 数。
- `roomCount`：地图中属于该区域的 unique room 数。

## cells

只包含非空 cell，按 `y` 升序、同 `y` 按 `x` 升序。

```json
{
  "x": 19,
  "y": 0,
  "area": 5,
  "room": 5,
  "save": false,
  "warp": false,
  "edges": { "top": "open", "left": "wall" }
}
```

- `x`/`y`：0-based，原点在地图左上角。
- `area`：`AREAS_*` 索引（0..11）。
- `room`：该区域房间列表中的编号（`MAP_CELL_ROOM`）。
- `edges.top` / `edges.left`：`"open" | "breakable" | "door" | "wall"`，来自 `sMapCellEdges` 对应 nibble。

## rooms

包含全部 368 个 RoomDefinition，按 `area` 升序、同区域按 `room` 升序；不在主地图中的特殊房间排在最后，按 `key` 字典序。

```json
{
  "key": "GARDEN_05",
  "area": 5,
  "areaName": "Floating Garden",
  "room": 5,
  "mapX": 19,
  "mapY": 0,
  "widthCells": 3,
  "heightCells": 2,
  "cells": 6,
  "save": false,
  "warp": false,
  "inMap": true,
  "entities": {
    "total": 8,
    "byKind": {
      "enemy": 3,
      "object": 3,
      "pickupSource": 0,
      "item": 2,
      "hardModeItem": 0,
      "completionItem": 0
    },
    "enemies": [{ "id": 4, "name": "Winged Skeleton" }],
    "items": [{ "name": "Lucky Charm" }]
  },
  "transitions": [
    { "destination": "CORRIDOR_03", "cellX": 2, "cellY": 2 }
  ]
}
```

- `key`：`<区域宏名去掉 AREA_>_<两位房间号>`，如 `GARDEN_05`、`CORRIDOR_43`。
  特殊房间（`rooms_extra.c` 等没有数字编号的定义）使用定义名去掉 `s` 前缀，
  如 `ChronomageDestinationRoom`。
- `mapX` / `mapY`：该房间在地图中 cell 的左上角，由 cells 计算；
  与定义里的 `.mapX` / `.mapY` 交叉校验。不在主地图时用定义值或 0。
- `widthCells` / `heightCells`：优先取房间上方生成注释 `W x H screens`；
  注释缺失时用 cells 的 bounding box。
- `cells`：该房间在地图中的非空 cell 数（`inMap === false` 时为 0）。
- `save` / `warp`：该房间在地图中是否有对应标记 cell。
- `inMap`：是否出现在 `sMapCellRoomInfo` 中。
- `entities.total`：实体记录条数（不含 `ROOM_ENTITY_LIST_END`）。
- `entities.byKind`：固定包含全部 6 个键，缺失补 0。
- `enemies[].name`：房间注释中的英文名；注释缺失时由 `ENEMY_ID_*` 常量名转成可读形式。
- `items[].name`：房间注释中的英文名；注释缺失时由 `ITEM_ID_*` / `SOUL_TYPE_*` 常量名转成可读形式。
- `transitions[].destination`：目标房间的 `key`；无法解析时用定义名。

## breakableWalls

```json
{
  "x": 27,
  "y": 9,
  "side": "left",
  "flag": "FLAG_BROKEN_WALL_TOP_FLOOR_05_06"
}
```

- `MAP_BREAKABLE_WALL_TOP(x, y)` → `side: "top"`。
- `MAP_BREAKABLE_WALL_LEFT(x, y)` → `side: "left"`，`y` 保持源码中的正数。
- 跳过 `{ -1, -1 }` 终止项。共 13 条。

## 自检基准（解析必须对得上）

| 指标 | 期望值 |
|---|---|
| 赋值的 cell 总数 | 3008 |
| 非空 cell | 932 |
| 存档 cell | 20 |
| 传送 cell | 8 |
| 地图中 unique (area, room) | 343 |
| RoomDefinition 定义 | 368 |
| 区域 | 12 |
| 可破坏墙 | 13 |

各区域非空 cell 数：

| 区域 | cells |
|---|---|
| RESERVOIR | 179 |
| CORRIDOR | 125 |
| GARDEN | 87 |
| REALM | 84 |
| TOP_FLOOR | 67 |
| CHAPEL | 67 |
| QUARTERS | 64 |
| DANCE_HALL | 60 |
| ARENA | 58 |
| CLOCK_TOWER | 57 |
| STUDY | 50 |
| FORBIDDEN | 34 |

数字对不上时先检查解析逻辑，不要改期望值；确实需要调整时在报告中解释。
