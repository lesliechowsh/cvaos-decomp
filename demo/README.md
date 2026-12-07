# Aria of Sorrow 城堡 3D 地图 Demo

用仓库中反编译得到的游戏数据,在浏览器里以 three.js 渲染《Castlevania: Aria of Sorrow》整座城堡的 3D 地图。地图由 932 个 cell 组成,按 12 个区域着色;每个 cell 对应游戏中的一屏房间。点击任意房间可以查看它的实体、物品和房间转换信息。

页面只依赖 `demo/data/castle.json`,不需要 ROM,也不需要任何图片、音频或文本资源;所有材质都由 canvas 程序化生成。

## 数据来源

| 数据 | 来源文件 |
|---|---|
| 64 × 47 的城堡 cell 网格 | `src/data/castle_map.c` |
| 房间归属、存档/传送标记、cell 边(open / door / breakable / wall) | `src/data/castle_map.c` |
| 可破坏墙位置与对应 flag | `src/data/castle_map.c` |
| 368 个 `RoomDefinition`(区域、房间号、地图坐标、尺寸、实体、转换) | `src/data/rooms_*.c` |
| 12 个区域名称 | `include/constants/areas.h` |
| cell 编码与索引宏 | `include/constants/castle_map.h` |

`demo/data/castle.json` 由导出脚本从上述 C 数据生成,**不要手写**:

```sh
python3 -I demo/tools/export_data.py
```

导出脚本会按 `demo/DATA_SCHEMA.md` 中的数据契约输出 JSON,并自检 932 个非空 cell、20 个存档 cell、8 个传送 cell、343 个地图内房间、368 个房间定义、12 个区域和 13 面可破坏墙。

## 运行

在仓库根目录执行:

```sh
python3 -m http.server 8000 -d demo
```

然后用浏览器打开:

```
http://localhost:8000/
```

必须通过 HTTP 访问。直接双击 `index.html` 或用 `file://` 打开时,浏览器会因 ES module 与 `fetch` 的同源限制而无法加载数据和模块。

首次运行前确认 `demo/data/castle.json` 已生成(见上一节)。

## 交互

| 操作 | 效果 |
|---|---|
| 左键拖拽 | 旋转视角(orbit) |
| 滚轮 | 缩放 |
| 右键拖拽 | 平移 |
| 鼠标悬停 | 显示所在区域与房间的工具提示 |
| 点击房间 | 选中房间,右侧面板显示区域、坐标、存档/传送、实体统计、敌人/物品与房间转换 |
| 点击区域图例 | 隔离该区域(再次点击取消) |
| 点击空白处 | 取消选中房间 |
| `R` | 重置视角 |
| `空格` | 开关自动旋转 |
| `Esc` | 清除区域隔离与房间选中 |

左上方显示 cell 数、房间数、存档点与传送点统计;底部提示栏显示当前帧的 draw call 数。

## 目录结构

```
demo/
├── index.html              # 页面骨架、样式与 UI
├── js/
│   ├── main.js             # three.js 场景、相机、交互
│   ├── castle.js           # 用 InstancedMesh 构建城堡几何
│   ├── ui.js               # KPI、区域图例、详情面板与提示
│   ├── data.js             # 加载并校验 castle.json
│   ├── palette.js          # 12 个区域的配色
│   └── textures.js         # canvas 程序化贴图
├── vendor/
│   ├── three.module.js     # three.js
│   └── addons/controls/    # OrbitControls
├── data/
│   └── castle.json         # 由 export_data.py 生成
├── tools/
│   ├── export_data.py      # 从 C 数据导出 castle.json
│   └── verify.mjs          # 无头浏览器验证脚本
├── DATA_SCHEMA.md          # castle.json 数据契约
├── screenshot.png          # 验证产物(运行 verify.mjs 后生成)
└── README.md
```

## 验证

```sh
node demo/tools/verify.mjs
```

脚本不需要安装任何 npm 依赖:它使用 Node.js(22.4+,已在 26 上验证)内置的 `fetch`/`WebSocket`,通过 DevTools Protocol 驱动系统 Chrome(`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,可用 `CHROME_PATH` 或 `--chrome` 覆盖)。

验证流程:

1. 在 `127.0.0.1:8123` 启动静态 server,服务 `demo/` 目录(不复用 8000 端口);
2. 无头 Chrome 打开页面,等待 `window.__DEMO_READY__ === true`,超时 20 秒;
3. 收集 console error、未捕获异常(pageerror)与失败的请求;
4. 保存 1600 × 1000 截图到 `demo/screenshot.png`;
5. 读取 canvas 像素,要求非背景像素占比 > 5%,且至少有 6 种主要区域色(每种占比 ≥ 0.2%,按 4 bit/通道量化);
6. 检查 `window.__demoStats` 中的 `cells`、`rooms`、`drawCalls`。

结果以单个 JSON 对象输出到 stdout(进度信息在 stderr)。全部通过时退出码为 0,否则为 1;无论成败都会关闭 server 和浏览器进程并删除临时 Chrome 配置。

常用参数:

```sh
node demo/tools/verify.mjs --timeout 30000
node demo/tools/verify.mjs --port 8123 --out demo/screenshot.png
node demo/tools/verify.mjs --chrome "/Applications/Chromium.app/Contents/MacOS/Chromium"
```

## 声明

- 本项目**不包含 ROM 的图形、音频或文本**;demo 只使用仓库中反编译得到的游戏数据(房间布局、实体元数据、区域划分)。
- Castlevania 及 Aria of Sorrow 的商标与著作权属于 Konami。
- 本项目是非官方 fan 作品,仅用于技术研究与学习,与 Konami 无关。
