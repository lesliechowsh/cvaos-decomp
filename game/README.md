# Aria of Sorrow — 可玩 three.js Demo

用仓库里反编译得到的真实游戏数据,在浏览器里跑一个 2.5D 横版动作 demo:走进城堡、砍敌人、捡魂、换房间。所有模型、贴图、音效都由代码程序化生成,不含任何 ROM 资源。这是行为移植 demo:哪些逻辑与数值来自 C、哪些是 PENDING_ROM 占位、哪些尚未移植,见「移植边界」。

## 运行

在仓库根目录:

```sh
python3 -m http.server 8001 -d game
```

浏览器打开 <http://localhost:8001/>。等价写法:`cd game && python3 -m http.server 8000`,然后打开 <http://localhost:8000/>。必须通过 HTTP 访问;`file://` 会因为 ES module 和 `fetch` 的同源限制而失败。

## 操作

| 按键 | 效果 |
|---|---|
| `←` `→` / `A` `D` | 移动 |
| `SPACE` / `W` / `↑` | 跳跃 |
| `J` / `X` | 挥剑 |
| `K` / `C` | 冲刺 |
| `U` | 释放当前红魂(消耗 MP) |
| `ESC` / `P` | 暂停 |
| `M` | 显示/隐藏小地图 |
| `Enter` | 开始游戏 / 复活 |

走到房间左右边缘会切到相邻房间;小地图右上角常驻显示已探索的 cell。杀死敌人会按 `sEnemyData` 的概率掉魂/物品/金币,拾取后计入 SOULS。

## 数据来源

`game/data/castle.json` 与 `demo/data/castle.json` 内容一致,由 `demo/tools/export_data.py` 从仓库里的 C 数据导出,额外包含:

- 每个房间的 `pixelWidth` / `pixelHeight`(房间尺寸);
- `entityRecords`:2379 条实体记录(坐标、种类、实体 ID)。引擎只为已移植敌人、蜡烛、平台、物品和魂容器建实体;门、拾取源、存档点、传送、Boss 及其他物件记录会读到但跳过(见「移植边界」);
- `gameplay`:真实玩法数值表,包括 113 个敌人模板(`sEnemyData`:HP / 攻击 / 防御 / 经验 / 魂与物品掉落)、56 个红魂(`sSomaRedSoulInfo`:MP 消耗 / 攻击力 / 弹道参数)、25 个蓝魂、38 个黄魂、59 把武器(`sWeaponInfo`:攻击力)、45 件防具(`sArmorInfo`:防御力)、32 个消耗品。

引擎直接使用这些数值:敌人血量、接触伤害、防御、魂/物品/金币/MP 掉落概率,红魂的 MP 消耗与弹道,武器攻击与防具减伤。蓝魂/黄魂容器只计数,被动未接入。

数据边界:房间内部的地形轮廓(地面高度、墙、台阶)在原作中由 ROM 的 BG 图形 tilemap 决定,反编译仓库只有资源指针,没有 tilemap 像素/碰撞数据,因此地板轮廓仍由程序化几何补全;房间尺寸、连通和实体坐标是真实的。原作普通敌人没有血条,本 demo 也不画血条,命中反馈使用受击闪白和伤害数字(伤害数值来自 C 公式)。

游戏侧只读取这份 JSON,不需要 ROM。

## 移植边界

本 demo 是行为移植:数值和判定尽量沿用 C;缺少 ROM 图形/地形资源的部分明确占位;未实现的部分直接跳过,不自行编造行为。

### 已移植(行为与数值来自 C)

| 模块 | 已移植内容 | C 来源 |
|---|---|---|
| Soma | 地面/空中 1.5 px/tick;跳跃 -0x4F400;重力 0x1A00;预落漂移与下落加速;松开跳跃截断上升;受击反应;后撤步(能力 0);二段跳(能力 2);攻击输入;升级曲线;新游戏出生点 `(0x110+0xD0, 0x230+0x6F)` | `src/player/player_soma.c`、`player_core.c`、`player_level.c`、`include/player_physics.h` |
| 伤害/掉落 | `Player_CalculateAttackPower`、`Player_ApplyContactDamage`、`Hit_ResolveDamage`(含武器 `attackAttributes & 0x1000` 减半、红魂 `attackAttributes`)、`Enemy_DropRewards` 的魂/物品/金币/MP 判定;经验曲线 | `src/player/player_core.c`、`src/engine/enemy_common.c`(`Hit_ResolveDamage` 定义;`entity_common.c` 命中流程调用)、`src/engine/obj_palette.c` |
| 敌人 AI | Zombie(含 spawner 子生成)、Bat、Skeleton(行为在 `skeleton.c`;`EnemySkeletonCreate` 在 `ghost_dancer.c`)、Winged Skeleton(含 spawner 与三帧循环骨弹盒)、Killer Doll(含死亡部件等待)、Zombie Officer、Merman(含 spawner、水花与弹丸);受击闪白期间 `Enemy_IsStunned` 暂停 AI | `src/enemy/zombie.c`、`bat.c`、`skeleton.c`、`ghost_dancer.c`、`winged_skeleton.c`、`killer_doll.c`、`zombie_officer.c`、`merman.c`、`src/engine/enemy_common.c` |
| 房间实体 | kind 分发、敌人模板、武器/防具/消耗品记录、魂容器(武器击碎 + 追踪魂珠)、蜡烛 `HITBOX(-6,-8,12,8)` 与 `Pickup_TrySpawnOnHit` 掉落、按 C 盒尺寸的接触拾取 | `src/engine/room_entities.c`、`soul_pickup.c`、`pickup.c`、`effects.c`、`src/object/breakables.c` |
| RNG | 与 ROM 相同的 32 位递推 | `src/engine/core.c` |
| HUD/伤害数字 | HP/MP、魂数、房间名、小地图;命中与受击伤害数字;普通敌人不画血条(忠于原作) | `src/engine/damage_numbers.c`(伤害数字);HUD 数值来自 `gameplay`/`entityRecords`,UI 为 demo 代码 |

### PENDING_ROM(缺 ROM 图形/地形,当前为占位)

- 房间 tilemap 与地形碰撞:没有 BG 碰撞图,房间底边被当作地板;地面敌人、物品与魂容器放在房间底部。C 侧:`src/engine/bg_and_collision.c`、`enemy_common.c`(`Entity_SnapToGround`)。
- 武器动画帧与逐帧 hitbox:`soma.js` 只有一个短剑方框常量(reach 26 px、height 40 px;windup 4 / active 8 / total 18 tick)。C 侧:`src/player/player_core.c`、`src/data/weapon_attack_funcs.c`、`weapon_attack_end_times.c`。
- 动画帧长:受击动作按 16 tick 占位,而 50 tick 是 C 的真实受击无敌窗口(`SetHitTimer(entity, 8, 50)`),两者不能混为一谈;Zombie 出土/下沉、Skeleton 投掷、Winged Skeleton / Killer Doll / Zombie Officer / Merman 的动画步长也是占位。C 侧:`src/enemy/*.c`、`include/player_physics.h`。
- Killer Doll 死亡部件:部件本体属于 ROM 的 effect 槽,其寿命来自未导出的 `sKillerDollPartOffsets`;当前每个部件按 120 tick 后归还 `deathPartCount`,让玩偶状态机正常走完。C 侧:`src/enemy/killer_doll.c`(`KillerDollPart_Update`)。
- 平台宽度:统一按 64 px 宽生成(`PLATFORM_HALF_WIDTH_PX = 32`)。C 侧:`src/object/platforms.c`、`breakables.c`。
- 敌人落地位置:非 Bat 地面敌人直接放在房间底边,而不是碰撞探测结果。C 侧:`src/engine/enemy_common.c`、`src/enemy/*.c`。
- 魂/物品落点:房间内预置的魂容器在 C 中会吸附碰撞图(`SoulPickup`),物品使用记录 y;当前两者都放在房间底部。

### 未移植(明确跳过,不编造)

- 其余敌人:`game/js/port/enemies.js` 的 `PORTED_ENEMIES` 之外的模板(走廊切片之外的城堡敌人)不生成,只在 HUD 提示「未移植敌人」,不自行编造 AI。
- 门与拾取源:`Gate`(object entityId 0)不生成;`PickupSource`(kind 3)整类跳过。蜡烛本体已按 `CandleCreate`/`CandleUpdate` 接入掉落。C 侧:`src/object/doors.c`、`src/engine/pickup.c`、`effects.c`、`room_entities.c`。
- 蓝魂/黄魂被动与状态异常:容器可拾取并计数,但蓝魂持续消耗/被动、黄魂被动、状态异常均未实现。C 侧:`src/soul/blue_souls.c`、`src/player/player_core.c`。
- 存档点、传送、Boss:Save Point、Warp Room、Boss Door/Spawner 记录不生成,也没有存档/传送/Boss 逻辑。C 侧:`src/object/save_point.c`、`warp_room.c`、`src/enemy/` 的 Boss 文件。
- 其他 object:只有平台与 Candle 生成;Breakable Prop、Room Effect、Room Decoration 等直接忽略。
- 平台运动:6 类平台都按静态板处理,移动/摇摆/崩塌/旋转行为未移植。C 侧:`src/object/platforms.c`、`breakables.c`。
- 红魂逐技能 AI:MP 消耗、攻击力与弹道初速来自数据,追踪/穿墙等逐技能行为未移植,统一为受 `accelY` 影响的直线弹道。

## 结构

| 文件 | 作用 |
|---|---|
| `js/engine.js` | 纯逻辑引擎:玩家、敌人、房间切换、战斗、拾取 |
| `js/port/*.js` | 行为移植层:Soma/敌人分发/伤害掉落/RNG,与 C 源对应 |
| `js/port/enemies/*.js` | Winged Skeleton、Killer Doll、Zombie Officer、Merman 的状态机模块 |
| `js/world.js` | 场景与房间几何:砖墙、窗、吊灯、雾、视差城堡、区域配色 |
| `js/actors.js` | 程序化角色:玩家(Soma)、骷髅、僵尸、蝙蝠等 |
| `js/fx.js` | 粒子与刀光 |
| `js/ui.js` | HUD、血条/蓝条、小地图、标题/死亡/暂停界面 |
| `js/audio.js` | WebAudio 合成音效与环境声 |
| `js/main.js` | 渲染器、相机、输入、主循环 |
| `tools/verify.mjs` | 零依赖集成验证:静态服务器 + 无头 Chrome + 真实按键 |

## 验证

```sh
node --test game/tools/*.test.mjs        # 引擎、Soma 物理与敌人 AI 单元测试
node game/tools/verify.mjs               # 浏览器集成验证,输出 JSON;需要本机 Chrome
# 或在 game/ 下执行:node tools/verify.mjs
```

`engine.test.mjs` 覆盖:初始属性与装备、1.5 px/tick 行走、跳跃与落地、三条伤害公式、魂/物品/金币/MP 掉落、RNG 递推、攻击命中与击杀经验、接触伤害、死亡/重生、房间切换、能力魂解锁、蜡烛受击、未移植敌人跳过。`soma.test.mjs` 覆盖跳跃/下落/后撤步/受伤/死亡与升级;`enemies.test.mjs`、`enemy-winged.test.mjs`、`enemy-officer.test.mjs` 覆盖七种已移植敌人的状态机、弹丸与掉落。

`verify.mjs` 会启动 headless Chrome,检查标题、开始、移动、换房、跳跃、攻击、敌人伤害数字、红魂 MP/弹道、平台生成、HUD、draw call 与控制台错误,并生成 `screenshot-title.png`、`screenshot-explore.png`、`screenshot-combat.png`、`screenshot-enemies.png`、`screenshot-hit.png`、`screenshot-platforms.png`、`screenshot.png`。默认使用 macOS 的 Google Chrome,可用 `CHROME` 环境变量指定可执行文件。

## 声明

非商业粉丝 demo。场景、实体和地图数据来自本仓库的反编译结果;所有网格、贴图与声音均由代码生成。Castlevania 是 Konami 的商标,本项目与 Konami 无关。
