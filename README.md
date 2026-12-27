# 巫妖王的无限精选插件

<p align="center">
  <img src="public/favicon.svg" width="96" height="96" alt="巫妖王的无限精选插件 Logo" />
</p>

<p align="center">
  <strong>免设置直接下载 ZIP · 纯网页端直连管理 · Tauri 2.0 原生桌面端 · 无限服 100% 深度汉化精选库 · 免费部署于 Cloudflare Pages</strong>
</p>

<p align="center">
  <a href="https://github.com/lich-wang/wow-addon-web/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License" /></a>
  <a href="https://pages.cloudflare.com/"><img src="https://img.shields.io/badge/Deploy%20on-Cloudflare%20Pages-orange?logo=cloudflare" alt="Cloudflare Pages" /></a>
  <a href="https://vite.dev/"><img src="https://img.shields.io/badge/Built%20with-Vite%20%2B%20React%2019%20%2B%20Tailwind-646cff?logo=vite" alt="Tech Stack" /></a>
  <a href="https://v2.tauri.app/"><img src="https://img.shields.io/badge/Desktop-Tauri%202.0%20(Win%20%2F%20Mac)-24c8db?logo=tauri" alt="Tauri 2.0" /></a>
</p>

---

## 🌟 核心亮点

传统魔兽世界插件管理器（如 CurseForge 客户端）通常需要下载安装臃肿的后台常驻软件，并伴随广告、自启和资源占用。

**巫妖王的无限精选插件** 采用 **「免配置直下 + 浏览器 File System Access API + Tauri 2.0 原生桌面端」** 三位一体的轻量架构，提供开箱即用的插件获取与管理体验：

- 📦 **免设置直接下载 ZIP（零门槛即下即用）**：无需授权或配置任何本地目录，打开网站首页即可直接浏览精选插件市场，一键下载 `.zip` 插件压缩包（兼容所有桌面与移动浏览器）。
- 🌐 **纯网页端直连读写**：在 Chrome / Edge / Brave 浏览器中授权选定 `Interface\AddOns` 目录后，网页可在本地沙箱中直接扫描 `.toc` 元数据，并支持从市场流式下载并自动解压安装插件。
- 🖥️ **Windows / macOS 原生客户端与本地助手**：提供基于 **Tauri 2.0 (Rust)** 构建的跨平台客户端（Windows 单文件绿色免安装 `.exe` 与 macOS `.dmg`），彻底解除 Chromium 浏览器对 `C:\Program Files` 系统盘保护目录的拦截以及 macOS Safari 的沙箱限制，并支持**自动扫描本机魔兽目录与实时感应正在运行的游戏版本**。
- 🇨🇳 **《魔兽世界：无限服 (WoW Forever)》深度汉化市场**：内置多款针对无限服、经典旧世与正式服深度本地化的精品插件，完成 100% 简体中文翻译与货币/界面细节适配。
- 🧩 **多模块组件智能聚合**：自动识别并归组多文件夹复合插件（如 `Bagnon` 全家桶、`IceHUD` 模块套件等），在已装列表中合并为单一卡片清爽展示，并支持一键连带全部子目录彻底卸载。
- 📥 **本地 ZIP 拖入即装 & 清单分享**：支持将任意第三方下载的 `.zip` 插件包拖入网页自动解压写入，支持一键导出本地已装插件 JSON 清单。
- 🛡️ **100% 本地安全与隐私**：所有文件解析、解压与写入均在本地完成，绝不上传任何游戏账号或个人配置数据。

---

## 🛒 内置精选全汉化插件库

项目首页内置托管了以下经过深度简体中文化与适配验证的精选插件，支持**未设置目录时直接下载 `.zip`** 或**连接目录后一键自动安装**：

| 插件名称 | 主目录名 | 最新版本 | 适用版本 | 核心功能与汉化亮点 |
| :--- | :--- | :--- | :--- | :--- |
| **Single-Button Fishing (单键钓鱼)** | `SBF` | `2026.11.05.1 (中文版)` | 无限服 / 经典 / 正式服 | 钓鱼必备神器！一键完成甩竿、浮漂交互、高速拾取、换竿上饵与音频增强，**100% 全界面/日志/技能书/世界地图完整简体中文汉化**。 |
| **Blackthornes Tradeskills (黑石交易技能)** | `Blackthornes_TS` | `v1.35.0 (Forever 中文版)` | 无限服 / 经典怀旧 | 无限服专属商业利器！实时扫描拍卖行计算最高利润配方、排队批量制造、智能购物清单与防亏损一口价上架，**内置 3200+ 条精校简体中文及“金/银/铜”货币单位本地化**。 |
| **IceHUD (弧形战斗抬头显示)** | `IceHUD` | `v1.17.34 (全汉化版)` | 无限服 / 经典 / 正式服 | 高度可定制的弧形平视框架（HUD），将角色生命值、法力/能量、施法条与目标状态居中展现，**补全 260+ 条缺失汉化**。⚠️ 其弧形施法条默认接管暴雪原生施法条；想两者并存请在「组模设定 → CastBar」勾选**显示暴雪默认施法条**后 `/reload`。 |
| **Dungeonsforever (无限副本手册)** | `DungeonsForever` | `v2.1.31 (原生中文)` | 无限服 / 经典 / 正式服 | 专为经典旧世与无限服打造的内置综合地下城手册！提供全副本概览、首领掉落全景表、副本任务指引与野外探索手册，**原生全中文支持**。 |
| **Bagnon (经典背包整合)** | `Bagnon` | `v12.1.8 (官方中文版)` | 无限服 / 经典 / 正式服 | 经典全能背包整合神器！合并背包/银行/公会银行窗口，支持离线查看其他角色库存、快速搜索与高亮分类，**内置官方简体中文**。 |
| **Lueur (任务品与交互标记加强)** | `Lueur` | `v1.4.0 (汉化增强版)` | 无限服 / 经典怀旧 | 基于软目标交互（Soft-Targeting）的高亮神器！接近矿脉、草药、任务物、宝箱与鱼漂时呈现光圈与光柱提示，支持小地图专属图标与双采交替追踪。 |
| **Questie Forever (全知地图任务雷达)** | `Questie` | `v12.6.4 + DB v1.0.13 (中文版)` | 无限服 / 经典怀旧 | 无限服与怀旧服必装的全知任务地图雷达（内置 QuestieDB 无限服离线库），自动隐藏已完成任务与未解锁前置任务，精准标注可接任务与怪物掉落。 |
| **Forever Mouse Tooltip (轻量鼠标提示跟随)** | `ForeverMouseTooltip` | `v0.2.0 (100%全汉化版)` | 无限服 / 经典 / 正式服 | 专为无限服打造的零延迟鼠标提示（HUD/Tooltip）跟随插件！通过原生引擎锚点告别右下角固定位置与残影延迟，支持方位/偏移/缩放/战斗切换与显示 ID。 |
| **TinyTooltip Forever (全能鼠标提示美化与跟随)** | `TinyTooltip` | `v1.1.1 (Forever 全汉化版)` | 无限服 / 经典 / 正式服 | 经典全能鼠标提示增强插件的无限服专版！开箱默认开启提示框跟随鼠标右侧，支持职业染色、生命条美化、3D角色模型与 DIY 拖拽排版。 |
| **OpenMap (无缝拼接世界地图)** | `OpenMap` | `v0.8.11 (Forever 中文版)` | 无限服专属 (WoW Forever) | 开源无缝世界地图插件！将艾泽拉斯所有区域无缝拼接为一张连续地图，支持平滑缩放与拖拽浏览、航线与飞行点、路线导航、城镇NPC/副本/任务点标记，原生兼容暴雪地图与 Questie，**内置简体中文支持**。 |
| **Fogger (去除体积雾与画质优化)** | `Fogger` | `v3.3.1 (Forever 中文版)` | 无限服专属 (WoW Forever) | 无限服去体积雾与画质清理工具！通过周期刷新自动清除体积雾（关/低/中/高四档），集成阴影、视距、草地、泛光、法术密度、天气静音与夜间增亮模式，输入 `/fg` 或点击小地图按钮打开，**内置完整简体中文**。 |
| **Layer Anarchy (跨网络一键换位面)** | `LayerAnarchy` | `v0.2.4 (Forever 中文版)` | 无限服专属 (WoW Forever) | 开源跨网络自助换位面插件！同时打通 LayerSwap、VoidNet、AutoLayer 与 Forever Layer Hop 四大玩家互助网络，一键换层、自动进组离队与代拉互助，无额外插件冷却限制，支持手柄聚焦与位面刷新倒计时（`/la` 打开），**内置完整简体中文**。 |
| **ChatScrub (公共频道刷屏过滤)** | `ChatScrub` | `v1.3.2 (Forever 中文版)` | 无限服专属 (WoW Forever) | 开箱即用的公共频道刷屏过滤！**装好就已生效**：默认隐藏同一玩家在同一频道 5 分钟内的重复发言，并**屏蔽 1 级小号发言**；内置金币/代练广告规则，并针对中文客户端附带 12 条高置信度中文广告词。还支持自定义关键词（`*` 通配符 / `~` Lua 模式）、屏蔽玩家与自动屏蔽、关注词提醒、可搜索的拦截日志。输入 `/scrub options` 打开设置（`/scrub` 查看全部命令），绝不隐藏好友、公会成员与队伍聊天，**已补全简体中文界面**。 |
| **Forever Cleanse (一键解除诅咒与驱散)** | `ForeverCleanse` | `v0.4.1 (Forever 中文版)` | 无限服专属 (WoW Forever) | 解除诅咒/驱散助手！为每位队友显示一个格子，你能驱散其身上的减益时该格会按类型（诅咒/中毒/疾病/魔法）亮起并显示减益图标与剩余时间，点击格子即施放对应法术（左键第一个、右键第二个）；同一人叠多个可驱散减益时最多四个共用一格按块染色，支持小队与 40 人团队、战斗内照常点击、超距变暗、忽略列表与声音提醒（`/fc` 打开），**内置完整简体中文**。 |
| **TargetPanel (紧凑目标与焦点面板)** | `TargetPanel` | `v1.0.1-forever-beta (Forever 中文版)` | 无限服专属 (WoW Forever) | 暴雪原版风格紧凑目标面板！无需替换默认头像，默认显示**焦点、焦点目标（Focus Target）与目标的目标（ToT）**，支持自由增删/排序目标、宠物与宠物目标，提供左键选中、右键团队标记、焦点快捷按钮与横纵布局调节（`/tp` 或小地图按钮打开设置），**内置完整简体中文**。 |
| **TinyInspect (装备列表与装等观察)** | `TinyInspect` | `v1.60.1.106 (Forever 原生中文)` | 无限服专属 (WoW Forever) | 无限服专版经典装备列表与装等观察插件！打开角色面板或观察他人时在侧边直观列出全身装备清单、装等（按品质染色）、附魔信息与套装状态，支持观察对比自身装备、重排无限服角色/观察面板页签（黑曜/经典/职业皮肤与透明度调节），并覆盖背包/商人/浮窗装等、耐久度、小队队友装等/天赋与敌方姓名板目标（`/ti` 打开设置），**作者原生简体中文**。 |
| **TomTom (坐标与路径点导航)** | `TomTom` | `v4.5.0-release (中文增强版)` | 无限服 / 经典 / 正式服 | 经典便携坐标与路径点导航神器！支持 `/way` 添加路径点与悬浮导航箭头、大小地图坐标与可拖拽坐标块、死亡自动指向尸体、Ctrl+右键地图一键设点、`/ttpaste` 批量导入，并与「巫妖王的无限百科」自动联动触发导航（`/tomtom` 打开设置），**补全 120+ 条缺失简体中文并修正错译**。 |
| **BigWigs (团队副本首领警报)** | `BigWigs` | `v433 + Forever v12.1.19 (Forever 中文版)` | 无限服专属 (WoW Forever) | 无限服官方适配的模块化首领战警报！用可自定义的计时条、技能提示与音效警报，提前预告首领技能、阶段转换与关键机制；**内置官方简体中文**。本站包由 BigWigs 核心/选项/插件模块与官方 `BigWigs_Forever` 专属首领模块（海加尔峰、Barrow Deeps、奥妮克希亚等）组成，已剔除非无限服的正式服资料片模块。 |
| **Deadly Boss Mods (DBM 副本警报)** | `DBM-Core` | `v12.1.30 + Forever r847 (Forever 中文版)` | 无限服专属 (WoW Forever) | 经典必备的首领警报插件！用计时条、音效与屏幕警报提示首领技能倒计时、阶段转换、施法打断与跑位机制；**内置官方完整简体中文**。本站包由 `DBM-Core`、`DBM-GUI`、`DBM-StatusBarTimers` 与官方 `DBM-Vanilla_Forever` 的 Forever 团本（Barrow Deeps、海加尔峰）、经典旧世团本（13 个）与世界首领模块组成，已剔除非无限服的正式服资料片与宠物对战模块。 |
| **Details! Damage Meter (伤害与治疗统计)** | `Details` | `Details.20261210.15472.172 (Forever 官方中文版)` | 无限服专属 (WoW Forever) | 直观专业的战斗数据统计与复盘工具！实时记录每场战斗的伤害、治疗与承伤，按玩家、技能和目标细分，支持战斗分段与历史记录。官方 CurseForge 包内含 `Details_Camelot.toc` 与**官方简体中文**，并附带遭遇战复盘（Encounter Breakdown）、TinyThreat 仇恨监视、团队检查（Raid Check）、Compare2、DataStorage、Streamer 与 Vanguard 等官方扩展模块。 |
| **ThreatClassic2 (仇恨与威胁监视)** | `ThreatClassic2` | `v2.80 (Forever 官方中文版)` | 无限服专属 (WoW Forever) | 轻量可靠的仇恨监视器！实时列出当前目标附近队友的威胁值与百分比，高亮当前坦克，并预估你的每秒仇恨（TPS）与拉起仇恨所需时间；支持坦克/输出两套阈值警报、屏幕闪烁与提示音、近战/远程范围染色、脱战隐藏与 `/tc2` 可视化设置，**内置官方简体中文**。 |
| **巫妖王的无限百科** | `WoWF` | `以包内 TOC 为准 + DB 内置快照` | 无限服专属 (WoW Forever) | **离线运行**的游戏内智能百科（百科数据来自随仓库提交的快照，插件运行时不访问任何外部站点），并同步提供 `?tab=wiki` 网页版：在浏览器里直接运行插件本体，自选等级/种族/职业即可查看百科内容。网页版复用游戏内界面与内置数据快照，但不加载 QuestieDB，依赖游戏环境的区域任务链、任务前置与拍卖行情不会显示。根据当前角色的**等级、职业、专精、种族与阵营**自动匹配：1-60 练级路线与坐标导航、专精输出循环、10-60 逐级天赋加点、一键生成职业宏、37 大副本（含 11 个无限服新本）必接任务与掉落、露营睡袋/传承天赋/物资箱全攻略与最新热修公告。内置**「制造套利」页**：读取 EasyAuction 行情与角色专业等级，递归折算中间产物（布 → 布卷 → 装备）后筛选当前可制作且能盈利的配方，附魔角色还可比价装备分解收益；新增**「NPC 商人购入 → 拍卖行出售」**筛选通道，打开商人窗口即自动采集买入价与库存，对比拍卖行最低售价（扣手续费）筛出可直接倒买倒卖的商品，也可让制作成本优先采用已采集的商人材料价；新增「在售 ≥100」过滤，剔除挂单稀少的异常价格物品，利润统一按观测到的最低售价计算。 |

---

## 📖 使用指南（三种模式任选）

### 模式一：免设置直接下载插件（零配置 · 全浏览器通用）
1. 打开网页首页，下方直接展示 **「精选插件市场」**。
2. 无需连接或设置任何本地文件夹，直接点击对应插件卡片右下角的 **「直接下载 ZIP」** 按钮。
3. 将下载好的 `.zip` 压缩包手动解压到魔兽世界的 `Interface/AddOns` 目录下即可进入游戏使用。

### 模式二：浏览器直连管理（免安装客户端 · 一键自动解压）
1. 使用 **Chrome / Edge / Brave** 浏览器打开网页，点击 **「连接本地 AddOns 目录」**。
2. 选择你的魔兽世界插件目录（即使选择游戏根目录或 `_retail_` / `_classic_`，网页也会智能寻址到 `Interface/AddOns`）。
3. 授权后即可在 **「精选插件市场」** 点击 **「一键安装」** 自动下载并解压写入本地，或在 **「已装插件」** 标签页查看 `.toc` 详情、搜索过滤及一键卸载。

### 模式三：Windows / macOS 原生客户端（突破系统盘权限限制 · 自动发现游戏）
- 如果你的魔兽世界安装在 `C:\Program Files (x86)` 等受浏览器沙箱拦截的系统保护目录，或者你使用的是 **macOS (Safari)**：
  1. 在首页点击下载 **Windows 客户端（单文件绿色免安装 `.exe`）** 或 **macOS 客户端（`.dmg`）**。
  2. 运行客户端后，程序会自动扫描本机已安装的魔兽世界路径，并实时检测正在运行的游戏版本，点击 **「一键载入」** 即可畅通无阻地读写与安装插件。

---

## 🩺 常见问题：QuestieDB 加载失败 / WoWF 跟着起不来

`Logs\FrameXML.log` 里出现下面两行，几乎都是 **QuestieDB 目录里残留了旧版同名清单**：

```
AddOn [QuestieDB] failure to load: missing
AddOn [WoWF] Failed to load missing dependency [QuestieDB]
```

原因：安装器只「覆盖写入」、不删除旧文件（清理逻辑见 issue #222）。如果 `Interface\AddOns\QuestieDB\`
下留着一份**旧版**的 `QuestieDB.toc`，而新包又没带同名清单，这份残留就永远不会被顶掉。

**本站安装包已保证 `QuestieDB.toc` / `QuestieDB_Forever.toc` / `QuestieDB_Camelot.toc` 三份内容
完全一致**，正常更新一次即可自动修复。若仍报错，请手动删掉整个 `Interface\AddOns\QuestieDB`
文件夹后重新安装一次（不要只覆盖），并在更新前完全退出游戏客户端。

> 自查：三个 `.toc` 的文件大小应**完全相同**。若 `QuestieDB.toc` 明显比另外两个大，
> 说明它是旧版残留，正是本节描述的故障。

---

## 🛠️ 技术栈与项目结构

- **前端框架**：React 19 + TypeScript + Vite 6
- **样式与图标**：Tailwind CSS v4 + Lucide Icons
- **浏览器端文件与存储**：
  - W3C File System Access API (`window.showDirectoryPicker`, `FileSystemDirectoryHandle`)
  - IndexedDB (`idb-keyval` 持久化保存目录授权句柄)
  - `JSZip`（浏览器内存流式解压缩与多目录识别写入）
- **原生桌面端与本地桥接**：
  - `src-tauri/`：Tauri 2.0 跨平台桌面端（内嵌原生 Rust IPC 指令：目录扫描、ZIP 解压安装、系统对话框、进程检测）
  - `agent/`：基于 Rust (`axum`) 的轻量本地桥接助手服务（监听 `127.0.0.1:24642`）
- **边缘部署**：Cloudflare Pages + Pages Functions (`functions/api/proxy.ts`)

---

## 🚀 本地开发与构建

### 环境要求
- Node.js 18+ 或 20+
- Rust 工具链（仅在需要本地编译 Tauri 桌面端或 `agent` 时需要）

### 启动 Web 前端开发
```bash
# 1. 克隆仓库
git clone https://github.com/lich-wang/wow-addon-web.git
cd wow-addon-web

# 2. 安装依赖
npm install

# 3. 启动本地开发服务器
npm run dev
```
打开浏览器访问 `http://localhost:5173`。

### 构建生产环境静态包
```bash
npm run build
```
构建产物将输出至 `dist/` 目录（包含 `public/addons/` 下的所有精选插件 `.zip` 包）。

### 构建 Tauri 原生桌面客户端（可选）
```bash
npm run tauri build
```

---

## ☁️ 部署到 Cloudflare Pages

本项目可免费部署于 Cloudflare Pages，享受全球 CDN 加速与免费 HTTPS：

1. 将代码推送到 GitHub 仓库。
2. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers 与 Pages** → **创建应用程序** → **Pages** → **连接到 Git**。
3. 配置构建参数：
   - **框架预设 (Framework preset)**：`Vite`
   - **构建命令 (Build command)**：`npm run build`
   - **构建输出目录 (Build output directory)**：`dist`
4. 点击 **保存并部署** 即可上线。

> [!NOTE]
> 本仓库的线上站点由 GitHub Actions 工作流 `.github/workflows/deploy.yml` 自动部署：推送到 `main` 或 `master` 分支时触发；桌面端工作流「Release Tauri Desktop App」**成功**完成后也会触发（失败或取消时不会部署）；也可在 Actions 页面手动运行（`workflow_dispatch`）。无论由哪种方式触发，均发布到 Cloudflare Pages 的 `main` 分支。该流程会先执行 `scripts/fetch-addons.js` 与 `scripts/fetch-client.js` 打包插件与客户端，再构建并发布。所需凭据通过仓库 Secrets `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` 配置。

---

## 📤 自动发布到 CurseForge（WoWF）

巫妖王的无限百科（`WoWF`）支持通过 GitHub Actions 自动发布到 CurseForge：

- **触发时机**：推送 `v*` tag，且自上一个 tag 以来 `addons/WoWF`、`scripts/locales/wowf.js` 或 `scripts/locales/wowf-dataset.json` 有变更；无变更时自动跳过，不影响其它 tag 流程。也可在 Actions 页面手动运行 `Publish WoWF to CurseForge`，勾选 `force` 强制发布。
- **版本号**：取自打包产物内 `WoWF/WoWF.toc` 的 `## Version`（由 `scripts/locales/wowf.js` 按提交数自动生成，如 `v1.2.51`）。
- **变更说明**：自动取上一个 tag 到当前 tag 的 git 提交，生成 Markdown。
- **游戏版本**：按 toc 的 `## Interface: 16001` 推导为 Forever `1.60.1` 并从 CurseForge 版本列表自动匹配；匹配不到时用 `CF_GAME_VERSION` 指定。

### 首次配置（一次性）

CurseForge 的 API 只能上传文件、不能创建项目，因此需要先手工建项目：

1. 在 [CurseForge](https://www.curseforge.com/wow) 创建 WoW 项目（游戏选《魔兽世界：无限服 / Forever》），记下项目页 URL 中的数字 ID。
2. 在 [API Tokens](https://authors.curseforge.com/#/settings/api-tokens) 生成 token。
3. 仓库 **Settings → Secrets and variables → Actions** 配置：

| 名称 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `CF_API_TOKEN` | Secret | 是 | CurseForge API Token（`X-Api-Token`） |
| `CF_PROJECT_ID` | Secret | 是 | CurseForge 项目数字 ID |
| `CF_GAME_VERSION` | Variable | 否 | 游戏版本 ID 或精确名称；默认按 `## Interface` 推导（16001 → 1.60.1），匹配不到会报错 |
| `CF_RELATIONS_JSON` | Secret | 否 | 默认声明 QuestieDB 为必需依赖；自定义 JSON 覆盖，设为 `off` 关闭 |
| `CF_PROJECT_SLUG` | Secret | 否 | 项目 slug，仅用于日志里拼出文件链接 |

未配置 `CF_API_TOKEN` / `CF_PROJECT_ID` 时工作流只给出 warning 并跳过，不会阻塞发布。

### 本地预演与手工上传

```bash
# 1. 打包当前 WoWF（纯离线：百科数据来自仓库内置快照 scripts/locales/wowf-dataset.json；QuestieDB 只读本地缓存，存在则用于补全副本任务，缺失则回退快照内的区域索引，不发起任何下载）
node scripts/fetch-addons.js --only=wowf

# 2. 预演：只打印将上传的 metadata，不发写请求
CF_API_TOKEN=... CF_PROJECT_ID=... npm run publish:curseforge -- --dry-run

# 3. 正式上传
CF_API_TOKEN=... CF_PROJECT_ID=... npm run publish:curseforge -- --changelog "本次更新说明"
```

---

## 🤝 开源协议

本项目基于 [MIT License](LICENSE) 开源，欢迎提交 Issue 和 Pull Request！
