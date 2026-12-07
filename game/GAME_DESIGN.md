# 可玩 Demo 设计契约（`game/`）

目标：用仓库中的真实游戏数据 + 程序化美术，做一个可在浏览器里玩的 2.5D 横版动作 demo。
不含 ROM 的图形、音频或文本。本文件是设计契约；具体哪些行为已从 C 移植、哪些是 PENDING_ROM 占位、哪些未移植，见「移植边界」。

## 范围（第一版必须做到）

- 标题画面 → 按 Enter 开始 → 可操控角色在真实房间中跑动、跳跃、攻击。
- 初始房间 `CORRIDOR_00`；走进房间左右边缘可切换到地图上相邻的真实房间。
- 已移植的敌人（Zombie / Bat / Skeleton / Winged Skeleton / Killer Doll / Zombie Officer / Merman）、蜡烛、可拾取物品与魂容器按 `castle.json` 的实体记录生成；地面/预置物的落高暂用房间底部（见「移植边界」）。其余类型跳过。击杀/拾取有反馈。
- 玩家 HP、受伤、无敌帧、死亡 → 按 Enter 在房间入口重生。
- HUD：HP/MP 条、魂计数、当前区域/房间名、小地图（整座城堡 + 当前房间高亮）。
- 暂停（Esc/P）与操作提示。
- WebAudio 合成音效：挥剑、命中、跳跃、受伤、拾取、开门、环境底噪。
- 无 console 报错；`window.__GAME_ERROR__` 记录致命错误。

## 操作

| 键 | 动作 |
|---|---|
| ← → / A D | 移动 |
| Space / W / ↑ | 跳跃 |
| J / X | 攻击 |
| K / C | 冲刺（短距离，带冷却） |
| U | 释放当前红魂（消耗 MP） |
| Esc / P | 暂停 |
| M | 切换小地图 |
| Enter | 开始 / 重生 / 关闭暂停 |

## 世界与物理约定

- 房间世界坐标：`1 世界单位 = 32 px`，原点在房间左下角，`+x` 向右、`+y` 向上。
  房间尺寸 `pixelWidth/pixelHeight` 来自数据，换算后作为房间包围盒。
- 玩家身体盒 `12 × 28 px`（`sSomaStandingBodyBox`，`somaBox`，底边在脚底上方 4 px）；移动 `1.5 px/tick`，起跳 `-0x4F400`（≈`4.95 px/tick`），重力 `0x1A00`（≈`0.102 px/tick²`）。这些是 C 的 60 Hz tick 数值，渲染时再按 `1 单位 = 32 px` 换算。
- 新游戏出生点：`Player_InitNewGameIfNeeded` 的 camera `(0x110, 0x230)` + player `(0xD0, 0x6F)`，即房间像素 `(480, 671)`；缺 tilemap 时脚底落到房间底边（PENDING_ROM）。房间切换的入口偏移数据未导出，侧边进入仍用 20 px 内缩占位。
- 地面：房间底部 `y=0`。由于缺少 BG 碰撞图，当前以房间底边作为地板（PENDING_ROM）；程序化平台允许存在，但不能阻挡出生点与门口。
- 房间切换：玩家中心 x 越过房间左/右边界时，查找 `castle.json` 中地图相邻 cell 的房间；
  进入新房间时从对应一侧边缘出生。竖直方向暂不切房间。
- 实体：`entityRecords` 的 `x/y` 是房间像素坐标，换算到世界坐标。
  `kind` 1=敌人、2=物件、3=拾取源、4/5/6=物品。敌人按 `entityId/name` 选外观与 AI。
  当前只生成已移植敌人、平台、Candle、物品和魂容器；门、拾取源、存档/传送/Boss 及其他物件记录不生成。

## 模块与接口（并行开发的硬契约）

### `game/js/data.js`
```js
export async function loadGameData(url = '../data/castle.json')
```
返回 `{ meta, areas, cells, rooms, breakableWalls, byKey, cellsAt }`。
`byKey: Map<string, room>`；`cellsAt: Map<"x,y", cell>`；房间按 `key` 索引。
必须容忍 `area === -1` 的特殊房间（不进入地图索引）。
加载后设置 `window.__GAME_DATA_READY__ = true`。

### `game/js/engine.js`
纯逻辑，不 import three，不碰 DOM。可被 Node 单测。
```js
export function createEngine(data, { startRoom = 'CORRIDOR_00' } = {})
// 返回 { state, update(dt, input), start(), restart(), setRoom(key, side), events }
```
- `input: { left, right, jump, attack, dash }`（布尔）。
- `state`：
  ```js
  {
    phase: 'title' | 'playing' | 'paused' | 'dead',
    roomKey, room,                       // 当前房间数据
    player: { x, y, vx, vy, hp, maxHp, mp, maxMp, facing, onGround,
              attackTimer, attackCooldown, invuln, dashTimer, souls },
    enemies: [{ uid, kind, name, x, y, vx, vy, hp, maxHp, state, facing, hitFlash }],
    pickups: [{ uid, type, name, x, y, taken }],
    props:   [{ uid, kind, name, x, y, broken }],   // 目前只有蜡烛
    platforms: [{ uid, kind, name, x, y, halfWidth }],
    unsupportedEnemies: ['Alura Une', ...],         // PORTED_ENEMIES 之外,未生成
    camera: { x, y },
    stats: { kills, souls, roomsVisited, elapsed }
  }
  ```
- 每帧 `update` 把一次性事件追加到 `events`，格式 `{ type, ... }`：
  `attack`, `hit`, `kill`, `pickup`, `playerHurt`, `playerDeath`, `roomChange`, `respawn`。
  调用方消费后清空。
- 攻击：当前使用 `soma.js` 的占位方框（reach 26 px、height 40 px；windup 4 / active 8 / total 18 tick，冷却 6 tick）；真实武器动画帧与逐帧 hitbox 为 PENDING_ROM。
- 敌人 AI：Zombie / Bat / Skeleton / Winged Skeleton / Killer Doll / Zombie Officer / Merman 有行为；其他类型记入 `state.unsupportedEnemies` 并跳过。接触与弹丸造成伤害；敌人受击闪白 8 tick 期间 `Enemy_IsStunned` 暂停 AI，并按同一攻击类型免疫 9 tick，没有击退（`OnHit` 无位移）。
- 物品拾取：盒碰撞而非半径——Mana 的 attack 盒 `8 × 8`，Gold/Item/魂珠 `16 × 16`，对玩家身体盒；魂容器带 `HIT_NO_ATTACK`，只能用武器攻击盒打碎，释放的魂珠追踪玩家后再按接触拾取。蜡烛 body 盒 `12 × 8`，打碎后按 `Pickup_TrySpawnOnHit` 掉落 mana/gold/consumable。
- 单测：`node --test game/tools/*.test.mjs`，覆盖初始属性、1.5 px/tick 行走、跳跃落地、
  伤害公式、魂/物品掉落、RNG 递推、攻击命中与经验、接触伤害、死亡与重生、
  房间切换、能力魂解锁、蜡烛受击、未移植敌人跳过，以及 Soma 物理与
  Zombie / Bat / Skeleton / Winged Skeleton / Killer Doll / Zombie Officer / Merman 的状态机。

### `game/js/world.js`
```js
export function createWorld(THREE, scene, data, opts)
// 返回 { loadRoom(room, area), update(dt, time, state), setVisible(bool), dispose() }
```
负责：房间几何（地板/墙/柱子/窗/吊灯）、视差背景、雾、灯光、氛围粒子、区域配色。
不依赖 engine 内部，只读 `state.camera`、`state.player`、`state.roomKey`。

### `game/js/actors.js`
```js
export function createActors(THREE, scene, data)
// 返回 { sync(state, dt, time), clear(), pickRay?() }
```
负责：玩家与敌人/物品/蜡烛的可视网格与动画（跑、跳、挥剑、受击闪白、死亡）。
只根据传入的 `state` 同步位置/朝向/动画，不修改 `state`。

### `game/js/fx.js`
```js
export function createFX(THREE, scene)
// 返回 { burst(kind, position, color), update(dt, time), dispose() }
```
粒子：攻击火花、命中、魂光点、尘埃、蜡烛火焰、雨（按区域）。

### `game/js/ui.js`
```js
export function createUI(data)
// 返回 { update(state), showTitle(), hideTitle(), showDeath(), hideDeath(),
//        showPause(bool), toggleMap(), toast(text), resize() }
```
操作 `index.html` 中约定的 DOM id（见下）；小地图绘制到 `#minimap` canvas。

### `game/js/audio.js`
```js
export function createAudio()
// 返回 { play(name), setAmbience(areaId), resume(), toggle(), muted }
```
纯 WebAudio 合成，无外部音频文件。`play` 名称：
`sword`, `hit`, `jump`, `hurt`, `pickup`, `door`, `death`, `select`。

### `game/js/main.js`（集成方编写，不属并行 worker）
创建 renderer/scene/camera，加载数据，实例化 engine/world/actors/fx/ui/audio，
绑定输入与 resize，驱动循环；暴露：
- `window.__GAME_READY__ = true`（首帧后）
- `window.__GAME_ERROR__ = String(err)`（致命错误）
- `window.__game = { engine, world, actors, ui, audio, step(dt), get state() }`（供验证脚本用）

### `game/index.html`（集成方编写）
约定 DOM id：
`#game-canvas`, `#title-screen`, `#death-screen`, `#pause-screen`,
`#hud`, `#hp-fill`, `#mp-fill`, `#soul-count`, `#room-name`, `#minimap`,
`#toast`, `#hint`, `#loading`, `#error-screen`。

## 数据扩展（`game/data/castle.json`）

在现有 `demo/data/castle.json` 基础上增加字段（旧字段不变）：

```json
"rooms": [{
  "pixelWidth": 512,
  "pixelHeight": 768,
  "entityRecords": [
    { "x": 456, "y": 144, "kind": 2, "kindName": "object",
      "entityId": 15, "name": "Candle" },
    { "x": 384, "y": 184, "kind": 4, "kindName": "item",
      "entityId": 3, "name": "Lucky Charm" }
  ]
}]
```

- `pixelWidth/pixelHeight`：该房间 BG 层的最大像素尺寸；缺失时用
  `widthCells * 256` / `heightCells * 256`。
- `entityRecords`：按源码顺序，跳过列表结束标记；`name` 用常量名转可读形式，
  敌人/物品优先用房间注释中的名称。
- 顶层 `meta` 增加 `gameDataVersion: 2`。

### `gameplay`：真实玩法数值表

`gameplay` 直接从 ROM 数据表导出，引擎不再自行编造数值：

| 字段 | 来源 | 内容 |
|---|---|---|
| `enemyTemplates` | `sEnemyData[]` | 113 个敌人模板：`hp/mp/exp/attack/defense/soulRate/soulType/soulIndex/dropItem*/dropRate*/resist/weak` |
| `redSouls` | `sSomaRedSoulInfo[]` | 56 个红魂：`mpCost/activeEntityLimit/baseAttack/attackAttributes/param` |
| `redShots` | `sRedSoulShotInfo[]` | 8 组 16.16 定点弹道：`velX/velY/accelY` |
| `blueSouls` | `sBlueSoulInfo[]` | 25 个蓝魂：`mpPerSecond/activationFlags/effectParam/effectValue` |
| `yellowSouls` | `sYellowSoulInfo[]` | 38 个黄魂：`effectParam/effectValue` |
| `weapons` | `sWeaponInfo[]` | 59 把武器：`attack/defense/attackAttributes` |
| `armor` | `sArmorInfo[]` | 45 件防具：`defense/type` |
| `consumables` | `sConsumableInfo[]` | 32 个消耗品：`effect/value` |
| `platformObjects` | `OBJECT_ID_*` | 6 类可站立平台对象 id |
| `playerDefaults` | 初始装备 | `BASELARD` + `CASUAL_CLOTHES` |

引擎实际使用的真实数值：敌人 HP / 接触伤害 / 防御 / 经验、击杀后的魂 / 物品 /
金币 / MP 掉落、红魂的 MP 消耗 / 基础攻击 / 弹道、武器攻击力与防具防御力、平台实体坐标。
蓝魂/黄魂容器会被拾取并计数，但被动效果未接入；红魂逐技能 AI 只保留 MP / 攻击力 /
弹道初速，追踪 / 穿墙等未移植。

### 移植边界（已移植 / PENDING_ROM / 未移植）

| 状态 | 内容 | C 依据 |
|---|---|---|
| 已移植 | Soma：地面/空中 1.5 px/tick、跳跃 -0x4F400、重力 0x1A00、下落加速、松开跳跃截断、二段跳（能力 2）、后撤步（能力 0）、攻击输入、受击反应、升级曲线 | `src/player/player_soma.c`、`player_core.c`、`player_level.c`、`include/player_physics.h` |
| 已移植 | 伤害与掉落：`Player_CalculateAttackPower`、`Player_ApplyContactDamage`、`Hit_ResolveDamage`、`Enemy_DropRewards` 的魂/物品/金币/MP 判定、经验曲线 | `src/player/player_core.c`、`src/engine/enemy_common.c`（`Hit_ResolveDamage` 定义；`entity_common.c` 命中流程调用）、`src/engine/obj_palette.c` |
| 已移植 | 敌人 AI：Zombie（含 spawner 子生成）、Bat、Skeleton（行为在 `skeleton.c`；`EnemySkeletonCreate` 在 `ghost_dancer.c`）、Winged Skeleton（含 spawner）、Killer Doll（含死亡部件等待）、Zombie Officer、Merman（含 spawner、水花与弹丸） | `src/enemy/zombie.c`、`bat.c`、`skeleton.c`、`ghost_dancer.c`、`winged_skeleton.c`、`killer_doll.c`、`zombie_officer.c`、`merman.c` |
| 已移植 | 房间实体：kind 分发、敌人模板、物品记录、红/蓝/黄/能力魂容器（容器需武器击碎，魂珠追踪）、蜡烛 body 盒与 `Pickup_TrySpawnOnHit` 掉落、拾取 attack 盒碰撞、新游戏出生点 | `src/engine/room_entities.c`、`soul_pickup.c`、`pickup.c`、`effects.c`、`src/object/breakables.c` |
| 已移植 | RNG：32 位递推；HUD 数据与伤害数字（普通敌人无血条，忠于原作） | `src/engine/core.c`、`damage_numbers.c`；HUD 数值来自数据，UI 为 demo 代码 |
| PENDING_ROM | 房间 tilemap/地形碰撞（当前房间底边即地板）；武器动画帧与逐帧 hitbox（当前单一方框）；受击/敌人动画帧长（受击动作 16 tick 占位;50 tick 是 C 的受击无敌窗口,不是动作长度）；Killer Doll 死亡部件寿命（120 tick 占位,等 `deathPartCount` 归零）；平台 64 px 宽；地面敌人落点；Winged Skeleton 骨弹的落地 60 帧闪烁（缺地形碰撞） | `src/engine/bg_and_collision.c`、`enemy_common.c`、`src/player/player_core.c`、`src/enemy/killer_doll.c`、`winged_skeleton.c`、`src/object/platforms.c`、`breakables.c` |
| 未移植 | 走廊切片之外的其余敌人：`game/js/port/enemies.js` 的 `PORTED_ENEMIES` 之外的模板不生成，只在 HUD 提示 | `src/enemy/*.c` |
| 未移植 | 门（Gate，object entityId 0）、PickupSource（kind 3）、存档点、传送、Boss；其他 object 物件；平台运动 | `src/object/doors.c`、`save_point.c`、`warp_room.c`、`src/engine/pickup.c` |
| 未移植 | 蓝魂/黄魂被动、状态异常；红魂逐技能 AI（当前统一为直线弹道） | `src/soul/blue_souls.c`、`src/player/player_core.c` |

### 已知数据边界（仓库里确实没有，不是自由发挥）

- 房间内部的地形轮廓（地面高度、墙、台阶）在原作中由 ROM 的 BG 图形
  tilemap 决定；反编译仓库只有图形资源指针，没有 tilemap 像素或碰撞数据。
  房间尺寸、连通、实体（敌人 / 门 / 平台 / 蜡烛 / 存档点）坐标是真实的，
  但地板轮廓只能程序化补全；当前用房间底边与 64 px 宽静态平台占位（PENDING_ROM）。
- 原作普通敌人没有血条（只有 Boss 有）。本 demo 同样不给普通敌人画血条，
  只用受击闪白与伤害数字反馈；HP 数值来自 `sEnemyData`。
- 红魂技能行为：MP 消耗、攻击力、弹道初速度来自数据；追踪、穿墙等逐技能
  AI 没有完全移植，统一为受 `accelY` 影响的直线弹道。

## 视觉方向

- 哥特夜色、体积雾、月光 + 暖色烛光；区域色调沿用地图 demo 的 12 色，但压暗、去饱和。
- 2.5D：透视相机侧视、轻微景深错觉；前景剪影 + 中景房间 + 远景视差。
- 角色与敌人用几何体 + 程序化纹理拼装，强调剪影和辉光，不追求写实。
- 后期：暗角、颗粒、轻微 bloom（可用 emissive + CSS 光晕近似，避免重依赖）。

### 参考仓库使用规则

- `/tmp/cvaos-refs/` 下已下载的参考代码：
  - `canopy`、`shiomi`、`room` 是 MIT：可以学习并复用代码片段，
    但必须在复用的文件头注明来源仓库与 MIT 许可。
  - `loong`、`saltline` 没有许可证：**只可参考思路，不得复制代码**。
- 主要可借鉴点：程序化材质/噪声（room-at-dawn）、雾气与植被（canopy-passage）、
  雨/湿地反光/WebAudio（shiomi-pier）、自适应分辨率与粒子（crimson-loong 思路）。
- 不要引入参考仓库的 npm 依赖；保持零构建、原生 ES modules。

## 性能与验证

- 目标：1600×1000、DPR≤2 下 60fps；draw calls < 200。
- 单元测试：`node --test game/tools/*.test.mjs`（覆盖移动、跳跃落地、伤害公式、
  掉落、RNG、攻击命中、接触伤害、死亡重生、房间切换、能力魂、蜡烛、未移植敌人跳过，
  以及七种已移植敌人的状态机与弹丸）。
- 自动验证：`node game/tools/verify.mjs`（或在 `game/` 下 `node tools/verify.mjs`；
  需要本机 Chrome，可用 `CHROME` 环境变量指定可执行文件）
  - 等 `__GAME_READY__`；无 console/pageerror。
  - 标题截图 → 按 Enter → 模拟 → 断言 `player.x` 变化、跳跃后 `y` 升高、
    攻击产生事件；截图游戏画面。
  - canvas 非空白（>5% 非背景像素）；输出 PASS/FAIL JSON，失败退出码 1。
- 手动验收：能从标题进入，跑跳攻击，杀死至少一个敌人，走进相邻房间，死亡后重生。
