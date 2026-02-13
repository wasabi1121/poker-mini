# Hold'em Mini

轻量多人德州扑克，基于 Express + Socket.IO 实时对战，开箱即用。

## 预览

| 主页 | 游戏中 |
|:---:|:---:|
| ![主页](screenshots/homepage.png) | ![游戏中](screenshots/gameplay.png) |

## 功能

- **房间系统** — 创建 / 加入房间，最多 6 人同桌
- **标准德扑流程** — 翻牌前 → 翻牌 → 转牌 → 河牌 → 摊牌，自动发牌、下盲注、比牌
- **自定义带入** — 每位玩家可自由设定 100 ~ 100,000 筹码
- **四色牌面** — ♠ 白 ♥ 红 ♦ 蓝 ♣ 绿，一眼区分花色
- **明暗主题** — 一键切换 Dark / Light 模式，偏好自动保存
- **房间列表** — 主页实时展示所有活跃牌桌，可一键加入
- **牌型参考表** — 迷你卡牌图示，从皇家同花顺到高牌
- **全屏游戏视图** — 进入房间后锁定视口，禁止滚动，操作更流畅
- **实时行动提示** — 玩家操作以柔和淡入淡出标签显示在座位内

## 技术栈

| 层面 | 技术 |
|------|------|
| 后端 | Node.js + Express |
| 实时通信 | Socket.IO |
| 前端 | 原生 JavaScript（单 HTML 文件，零构建） |

## 快速开始

```bash
# 克隆仓库
git clone https://github.com/wasabi1121/poker-mini.git
cd poker-mini

# 安装依赖
npm install

# 启动服务
npm start
```

浏览器打开 http://localhost:4173 即可游戏。

多人测试：同一局域网下，其他设备访问 `http://<你的IP>:4173`。

## 项目结构

```
poker-mini/
├── server.js            # 后端：房间管理、游戏逻辑、牌面评估
├── public/
│   └── index.html       # 前端：UI、渲染、交互（单文件）
├── package.json
└── .gitignore
```

## 游戏参数

| 参数 | 默认值 |
|------|--------|
| 小盲 / 大盲 | 1 / 2 |
| 默认带入 | 2,000 |
| 最大座位 | 6 |

## License

MIT
