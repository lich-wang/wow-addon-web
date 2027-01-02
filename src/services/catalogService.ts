import type { AddonInfo, CuratedAddon, InstallProgress } from '../types/addon';
import { installAddonFromZip } from './fsService';
import {
  downloadParts,
  downloadWithProgress,
  fetchPartsManifest,
  formatBytes,
  releaseDownloadCache,
} from './downloadService';
import bundledAddonVersions from '../generated/addon-versions.json';
import { normalizeAddonHash, withVersionQuery } from './addonCacheKey';

export { withVersionQuery } from './addonCacheKey';

type BundledVersionManifest = Record<string, { version?: string; hash?: string; source?: string } | undefined>;

/**
 * 读取打包脚本 (scripts/fetch-addons.js) 从实际分发产物 TOC 中解析出的版本号，拼接展示用后缀。
 * 版本号不再在此手工维护：每次部署/自动同步时脚本会拉取上游最新正式版并重写版本清单。
 * @param id - 精选插件 id
 * @param label - 版本后缀说明（如 "官方中文版"）
 * @returns 用于展示与更新比对的最新版本字符串
 */
function bundledVersion(id: string, label: string): string {
  const version = (bundledAddonVersions as BundledVersionManifest)[id]?.version;
  return version ? `${version} (${label})` : `未知版本 (${label})`;
}

/**
 * 读取打包清单中记录的上游下载地址（用于体积超过 Pages 单文件限制、改为直连/代理分发的插件）
 */
function bundledSource(id: string, fallback: string): string {
  return (bundledAddonVersions as BundledVersionManifest)[id]?.source || fallback;
}

/**
 * 最终分发产物的 sha256（构建期由 scripts/fetch-addons.js 写入版本清单）。
 * 用于下载 URL 的 h 缓存键：版本号不变而包内容变了时也能换到新缓存键。
 */
function bundledHash(id: string): string | undefined {
  return normalizeAddonHash((bundledAddonVersions as BundledVersionManifest)[id]?.hash);
}

export const POPULAR_ADDONS: CuratedAddon[] = [
  {
    id: 'sbf',
    name: 'Single-Button Fishing (单键钓鱼)',
    description: '无限服与经典版本钓鱼必备神器！一键完成整个钓鱼循环（自动甩竿、浮漂交互、高速拾取、换竿上饵与音频聚焦增强），内置全套简体中文与按键绑定。',
    author: 'Goblin Engineering Company',
    category: 'QoL',
    icon: 'Compass',
    defaultFolderName: 'SBF',
    latestVersion: bundledVersion('sbf', '中文版'),
    downloadUrl: '/addons/sbf.zip',
    githubRepo: 'Goblin-Engineering-Company/SBF',
    homeUrl: 'https://goblineng.co',
    gameFlavors: ['forever', 'classic', 'retail', 'vanilla'],
    isForeverRecommended: true,
  },
  {
    id: 'blackthornes-tradeskills',
    name: 'Blackthornes Tradeskills (黑石交易技能)',
    description: '《魔兽世界：无限服》专属商业利器！实时扫描拍卖行计算最高利润配方、排队批量制造、智能购物清单与防亏损一口价上架，内置 3200+ 条精校简体中文。',
    author: 'Blackthornes',
    category: 'Trade',
    icon: 'Coins',
    defaultFolderName: 'Blackthornes_TS',
    latestVersion: bundledVersion('blackthornes-tradeskills', 'Forever 中文版'),
    downloadUrl: '/addons/blackthornes-tradeskills.zip',
    githubRepo: 'Blackthornes/Blackthornes_Tradeskills',
    homeUrl: 'https://www.curseforge.com/wow/addons/blackthornes-tradeskills',
    gameFlavors: ['forever', 'classic', 'vanilla'],
    isForeverRecommended: true,
  },
  {
    id: 'icehud',
    name: 'IceHUD (弧形战斗抬头显示)',
    description: '⚠️ 安装后它的弧形施法条会默认接管暴雪原生施法条（原生条不再显示）；想两者都保留，请到「组模设定 → CastBar」勾选「显示暴雪默认施法条」后 /reload。高度可定制的弧形平视框架（HUD），把生命值、法力/能量、施法条与目标状态居中展现，补全 260+ 条缺失汉化。',
    author: 'parnic',
    category: 'UI',
    icon: 'Eye',
    defaultFolderName: 'IceHUD',
    latestVersion: bundledVersion('icehud', '全汉化版'),
    downloadUrl: '/addons/icehud.zip',
    githubRepo: 'parnic/ice-hud',
    homeUrl: 'https://www.curseforge.com/wow/addons/ice-hud',
    gameFlavors: ['forever', 'classic', 'retail', 'vanilla'],
    isForeverRecommended: true,
  },
  {
    id: 'dungeonsforever',
    name: 'Dungeonsforever (无限副本手册)',
    description: '专为经典旧世与无限服打造的内置综合地下城手册！提供全副本概览一览表、首领掉落全景表、副本任务指引与地图标记、野外专业与探索手册，作者原生全中文支持。',
    author: 'yuanyuande',
    category: 'Raid',
    icon: 'LayoutGrid',
    defaultFolderName: 'DungeonsForever',
    latestVersion: bundledVersion('dungeonsforever', '原生中文'),
    downloadUrl: '/addons/dungeonsforever.zip',
    homeUrl: 'https://www.curseforge.com/wow/addons/dungeonsforever',
    gameFlavors: ['forever', 'classic', 'retail', 'vanilla'],
    isForeverRecommended: true,
  },
  {
    id: 'bagnon',
    name: 'Bagnon (经典背包整合)',
    description: '魔兽世界最经典的全能背包整合神器！将所有背包合并为一个整洁直观的窗口，随时随地离线查看银行、公会银行与其他角色背包，支持快速搜索、高亮染色与分类过滤，内置官方简体中文。',
    author: 'Jaliborc & Tuller',
    category: 'UI',
    icon: 'Package',
    defaultFolderName: 'Bagnon',
    latestVersion: bundledVersion('bagnon', '官方中文版'),
    downloadUrl: '/addons/bagnon.zip',
    homeUrl: 'https://www.curseforge.com/wow/addons/bagnon',
    gameFlavors: ['forever', 'classic', 'retail', 'vanilla'],
    isForeverRecommended: true,
  },
  {
    id: 'lueur',
    name: 'Lueur (任务品与交互标记加强)',
    description: '基于暴雪软目标交互（Soft-Targeting）的高亮神器！接近矿脉、草药、任务拾取物、宝箱与钓鱼浮标时呈现绚丽光圈与光柱提示，支持小地图草药与矿石专属图标，并提供双采自动交替追踪助手。',
    author: 'Armytille',
    category: 'QoL',
    icon: 'Sparkles',
    defaultFolderName: 'Lueur',
    latestVersion: bundledVersion('lueur', '汉化增强版'),
    downloadUrl: '/addons/lueur.zip',
    homeUrl: 'https://www.curseforge.com/wow/addons/lueur',
    gameFlavors: ['forever', 'classic', 'vanilla'],
    isForeverRecommended: true,
  },
  {
    id: 'questie-forever',
    name: 'Questie Forever (全知地图任务雷达)',
    description: '无限服与怀旧服必装的全知任务地图雷达（已内置 QuestieDB 无限服离线数据库）！根据角色实际状态自动隐藏已完成任务与未解锁前置的任务，在大地图和小地图精准标出可接任务、怪物刷新点与掉落归属，零手动跳过。',
    author: 'Questie Team',
    category: 'QoL',
    icon: 'MapPin',
    defaultFolderName: 'Questie',
    latestVersion: bundledVersion('questie-forever', '中文版'),
    downloadUrl: '/addons/questie-forever.zip',
    githubRepo: 'Questie/Questie',
    homeUrl: 'https://www.curseforge.com/wow/addons/questie',
    gameFlavors: ['forever', 'classic', 'vanilla'],
    isForeverRecommended: true,
  },
  {
    id: 'forever-mouse-tooltip',
    name: 'Forever Mouse Tooltip (轻量鼠标提示跟随)',
    description: '专为无限服打造的零延迟鼠标提示（HUD/Tooltip）跟随插件！通过原生引擎锚点将原本固定在屏幕右下角的提示框实时跟随鼠标移动，彻底告别帧循环引起的“残影卡住1秒”与团队框体报错污染，支持自由微调方位、偏移、缩放、战斗隐藏及显示物品/法术/NPC ID。',
    author: 'Ninjaskurk',
    category: 'UI',
    icon: 'Eye',
    defaultFolderName: 'ForeverMouseTooltip',
    latestVersion: bundledVersion('forever-mouse-tooltip', '100%全汉化版'),
    downloadUrl: '/addons/forever-mouse-tooltip.zip',
    githubRepo: 'Ninjaskurk/forever-mouse-tooltip',
    homeUrl: 'https://www.curseforge.com/wow/addons/forever-mouse-tooltip',
    gameFlavors: ['forever', 'classic', 'retail', 'vanilla'],
    isForeverRecommended: true,
  },
  {
    id: 'openmap',
    name: 'OpenMap (无缝拼接世界地图)',
    description: '开源无缝世界地图插件（WoW Forever 专版）！将艾泽拉斯所有区域无缝拼接为一张连续地图，支持平滑缩放与拖拽浏览、航线与飞行点、路线导航、城镇NPC/副本/任务点标记，原生兼容暴雪地图与 Questie，内置简体中文支持。',
    author: 'OpenMap contributors',
    category: 'QoL',
    icon: 'Compass',
    defaultFolderName: 'OpenMap',
    latestVersion: bundledVersion('openmap', 'Forever 中文版'),
    // 分片清单（构建时切分，见 scripts/fetch-addons.js）；即使版本清单缺失也绝不留 GitHub 直链
    downloadUrl: bundledSource('openmap', '/addons/openmap/parts.json'),
    githubRepo: 'openmap-world/openmap',
    homeUrl: 'https://www.curseforge.com/wow/addons/openmap',
    gameFlavors: ['forever'],
    isForeverRecommended: true,
  },
  {
    id: 'spellactivationoverlay',
    name: 'SpellActivationOverlay (法术触发光效闪烁)',
    description: '专为无限服与怀旧服打造的暴雪原生风格法术触发警报！触发奥术飞弹速射、寒冰指、节能施法、热力迸发等效果时，直接在屏幕中央两侧闪烁法术光效并高亮对应技能栏，开箱即用、内置简体中文。',
    author: 'Vinny/Ennvina',
    category: 'Combat',
    icon: 'Sparkles',
    defaultFolderName: 'SpellActivationOverlay',
    latestVersion: bundledVersion('spellactivationoverlay', 'Forever 官方中文版'),
    downloadUrl: '/addons/spellactivationoverlay.zip',
    githubRepo: 'ennvina/spellactivationoverlay',
    homeUrl: 'https://www.curseforge.com/wow/addons/spellactivationoverlay',
    gameFlavors: ['forever', 'classic', 'vanilla', 'cata'],
    isForeverRecommended: true,
  },
  {
    id: 'gse',
    name: 'GSE (高级序列宏编辑器)',
    description: '魔兽世界知名的高级序列宏（Gnome Sequencer Enhanced）编辑器！支持通过可视化界面编排多技能顺序循环、按键绑定与宏字符串导入导出，手动连按单键即可按优先级依次尝试释放技能（兼容无限服 1.60.1、经典怀旧与正式服，输入 /gse 打开编辑器，内置官方简体中文）。',
    author: 'TimothyLuke',
    category: 'Combat',
    icon: 'Cpu',
    defaultFolderName: 'GSE',
    latestVersion: bundledVersion('gse', '官方中文版'),
    downloadUrl: '/addons/gse.zip',
    githubRepo: 'TimothyLuke/GSE-Advanced-Macro-Compiler',
    homeUrl: 'https://www.curseforge.com/wow/addons/gse-gnome-sequencer-enhanced-advanced-macros',
    gameFlavors: ['forever', 'classic', 'retail', 'vanilla'],
    isForeverRecommended: true,
  },
  {
    id: 'fogger',
    name: 'Fogger (去除体积雾与画质优化)',
    description: '专为《魔兽世界：无限服》打造的去除体积雾与画质清理神器！通过周期刷新自动清除烦人的体积雾（支持关/低/中/高四档强度），并集成阴影、视距、草地、泛光、法术密度、天气静音与夜间增亮模式，一个小面板（/fg 或小地图按钮）即可获得通透锐利画面与更高帧率，内置完整简体中文。',
    author: 'Weoran',
    category: 'QoL',
    icon: 'Eye',
    defaultFolderName: 'Fogger',
    latestVersion: bundledVersion('fogger', 'Forever 中文版'),
    downloadUrl: '/addons/fogger.zip',
    homeUrl: 'https://www.curseforge.com/wow/addons/fogger',
    gameFlavors: ['forever'],
    isForeverRecommended: true,
  },
  {
    id: 'layer-anarchy',
    name: 'Layer Anarchy (跨网络一键换位面)',
    description: '专为《魔兽世界：无限服》打造的开源跨网络自助换位面神器！同时打通 LayerSwap、VoidNet、AutoLayer 与 Forever Layer Hop 四大玩家互助网络，一键盲切位面、自动进组离队与代拉互助，无额外插件冷却限制，支持小地图按钮、手柄聚焦与位面刷新倒计时（/la 打开），内置完整简体中文。',
    author: 'srhinos',
    category: 'QoL',
    icon: 'Layers',
    defaultFolderName: 'LayerAnarchy',
    latestVersion: bundledVersion('layer-anarchy', 'Forever 中文版'),
    downloadUrl: '/addons/layer-anarchy.zip',
    githubRepo: 'srhinos/LayerAnarchy',
    homeUrl: 'https://www.curseforge.com/wow/addons/layer-anarchy',
    gameFlavors: ['forever'],
    isForeverRecommended: true,
  },
  {
    id: 'chatscrub',
    name: 'ChatScrub (公共频道刷屏过滤)',
    description: '开箱即用的无限服公共频道刷屏过滤：装好就已生效——默认隐藏同一玩家在同一频道 5 分钟内的重复发言，并屏蔽 1 级小号发言；内置金币/代练广告规则，并针对中文客户端附带 12 条高置信度中文广告词。还支持自定义关键词（* 通配符 / ~Lua 模式）、屏蔽玩家与自动屏蔽、关注词提醒和可搜索的拦截日志，绝不隐藏好友、公会成员与队伍聊天。输入 /scrub options 打开设置（/scrub 查看全部命令），已补全简体中文界面。',
    author: 'lonezebra',
    category: 'QoL',
    icon: 'ShieldAlert',
    defaultFolderName: 'ChatScrub',
    latestVersion: bundledVersion('chatscrub', 'Forever 中文版'),
    downloadUrl: '/addons/chatscrub.zip',
    githubRepo: 'Sharpened-Banana/ChatScrub',
    homeUrl: 'https://www.curseforge.com/wow/addons/chatscrub',
    gameFlavors: ['forever'],
    isForeverRecommended: true,
  },
  {
    id: 'forever-cleanse',
    name: 'Forever Cleanse (一键解除诅咒与驱散)',
    description: '无限服可用的解除诅咒/驱散助手！为每位队友显示一个格子，你能驱散其身上的减益时该格会按减益类型（诅咒紫、中毒绿、疾病棕、魔法蓝）亮起并显示减益图标与剩余时间，点击格子即施放对应法术（左键第一个法术，右键第二个）；同一人叠了多个可驱散减益时最多四个共用一格、按块染色，支持小队与 40 人团队、战斗内照常点击、超距变暗、忽略列表与声音提醒，法师/德鲁伊/牧师/圣骑士/萨满开箱即用（/fc 打开选项），内置完整简体中文。',
    author: 'Staliot',
    category: 'Combat',
    icon: 'Sparkles',
    defaultFolderName: 'ForeverCleanse',
    latestVersion: bundledVersion('forever-cleanse', 'Forever 中文版'),
    downloadUrl: '/addons/forever-cleanse.zip',
    githubRepo: 'Stalioot/forever-cleanse',
    homeUrl: 'https://www.curseforge.com/wow/addons/forever-cleanse',
    gameFlavors: ['forever'],
    isForeverRecommended: true,
  },
  {
    id: 'target-panel',
    name: 'TargetPanel (紧凑目标与焦点面板)',
    description: '专为《魔兽世界：无限服》打造的暴雪原版风格紧凑目标面板！无需替换默认头像，默认提供焦点、焦点目标（Focus Target）与目标的目标（ToT），还可自由添加目标、宠物与宠物目标并调整顺序；支持左键选中、右键团队标记、焦点快捷按钮与横纵布局调节（输入 /tp 或点小地图按钮打开设置），内置完整简体中文。',
    author: 'Sitttar',
    category: 'UI',
    icon: 'LayoutGrid',
    defaultFolderName: 'TargetPanel',
    latestVersion: bundledVersion('target-panel', 'Forever 中文版'),
    downloadUrl: '/addons/target-panel.zip',
    homeUrl: 'https://www.curseforge.com/wow/addons/targetpanel',
    gameFlavors: ['forever'],
    isForeverRecommended: true,
  },
  {
    id: 'tinyinspect',
    name: 'TinyInspect (装备列表与装等观察)',
    description: '专为《魔兽世界：无限服》适配的经典装备列表与装等观察插件！打开角色面板或观察他人时在侧边直观列出全身装备清单、物品等级（按品质染色）、附魔信息与套装效果状态，支持观察时同步对比自身装备、自动重排无限服角色/观察面板页签（支持黑曜/经典/职业皮肤与透明度调节），同时覆盖背包、商人、装备浮窗装等、耐久度、小队队友装等/天赋与敌方姓名板目标显示（输入 /ti 或 /tinyinspect 打开设置），作者原生简体中文。',
    author: '杨明洋 (Models)',
    category: 'UI',
    icon: 'LayoutGrid',
    defaultFolderName: 'TinyInspect',
    latestVersion: bundledVersion('tinyinspect', 'Forever 原生中文'),
    downloadUrl: '/addons/tinyinspect.zip',
    homeUrl: 'https://www.curseforge.com/wow/addons/tinyinspect-forever',
    gameFlavors: ['forever'],
    isForeverRecommended: true,
  },
  {
    id: 'tomtom',
    name: 'TomTom (坐标与路径点导航)',
    description: '经典便携坐标与路径点导航神器！支持 /way 添加路径点与悬浮导航箭头、大小地图坐标与可拖拽坐标块、死亡自动指向尸体、Ctrl+右键地图一键设点、/ttpaste 批量导入路径点（输入 /tomtom 打开设置）。已补全 120+ 条缺失简体中文并修正错译。',
    author: 'Cladhaire & Ludovicus',
    category: 'QoL',
    icon: 'Compass',
    defaultFolderName: 'TomTom',
    latestVersion: bundledVersion('tomtom', '中文增强版'),
    downloadUrl: '/addons/tomtom.zip',
    homeUrl: 'https://www.curseforge.com/wow/addons/tomtom',
    gameFlavors: ['forever', 'classic', 'retail', 'vanilla'],
    isForeverRecommended: true,
  },
  {
    id: 'bigwigs',
    name: 'BigWigs (团队副本首领警报)',
    description: '无限服官方适配的模块化首领战警报！用可自定义的计时条、技能提示与音效警报，提前预告首领技能、阶段转换与关键机制；内置官方简体中文。本包由 BigWigs 核心/选项/插件模块与官方 BigWigs_Forever 专属首领模块（海加尔峰、Barrow Deeps、奥妮克希亚等）组成，已剔除非无限服的正式服资料片模块。',
    author: 'BigWigs Team',
    category: 'Raid',
    icon: 'Clock',
    defaultFolderName: 'BigWigs',
    latestVersion: bundledVersion('bigwigs', 'Forever 中文版'),
    downloadUrl: '/addons/bigwigs.zip',
    githubRepo: 'BigWigsMods/BigWigs',
    homeUrl: 'https://www.curseforge.com/wow/addons/big-wigs',
    gameFlavors: ['forever'],
    isForeverRecommended: true,
  },
  {
    id: 'dbm',
    name: 'Deadly Boss Mods (DBM 副本警报)',
    description: '经典必备的首领警报插件！用计时条、音效与屏幕警报提示首领技能倒计时、阶段转换、施法打断与跑位机制；内置官方完整简体中文。本包由 DBM-Core、设置界面与状态条计时器，加上官方 DBM-Vanilla_Forever 的 Forever 团本（Barrow Deeps、海加尔峰）、经典旧世团本与世界首领模块组成，已剔除非无限服的正式服资料片与宠物对战模块。',
    author: 'MysticalOS & DBM Team',
    category: 'Raid',
    icon: 'Swords',
    defaultFolderName: 'DBM-Core',
    latestVersion: bundledVersion('dbm', 'Forever 中文版'),
    downloadUrl: '/addons/dbm.zip',
    githubRepo: 'DeadlyBossMods/DeadlyBossMods',
    homeUrl: 'https://www.curseforge.com/wow/addons/deadly-boss-mods',
    gameFlavors: ['forever'],
    isForeverRecommended: true,
  },
  {
    id: 'details',
    name: 'Details! Damage Meter (伤害与治疗统计)',
    description: '直观专业的战斗数据统计与复盘工具！实时记录每场战斗的伤害、治疗与承伤，按玩家、技能和目标细分，支持战斗分段与历史记录。本包为 CurseForge 官方 Forever 适配版（Details_Camelot.toc），内置官方简体中文，并附带遭遇战复盘（Encounter Breakdown）、TinyThreat 仇恨监视、团队检查（Raid Check）、Compare2、DataStorage、Streamer 与 Vanguard 等官方扩展模块。',
    author: 'Tercioo',
    category: 'Raid',
    icon: 'BarChart3',
    defaultFolderName: 'Details',
    latestVersion: bundledVersion('details', 'Forever 官方中文版'),
    downloadUrl: '/addons/details.zip',
    githubRepo: 'Tercioo/Details-Damage-Meter',
    homeUrl: 'https://www.curseforge.com/wow/addons/details',
    gameFlavors: ['forever'],
    isForeverRecommended: true,
  },
  {
    id: 'threatclassic2',
    name: 'ThreatClassic2 (仇恨与威胁监视)',
    description: '轻量可靠的仇恨监视器！实时列出当前目标附近队友的威胁值与百分比，高亮当前坦克，并预估你的每秒仇恨（TPS）与拉起仇恨所需时间；支持坦克/输出两套阈值警报、屏幕闪烁与提示音、近战/远程范围染色、脱战隐藏与 /tc2 可视化设置，内置官方简体中文。本包为官方 Forever 专用构建 v2.80。',
    author: 'Dennis-Florian Herr (dfherr)',
    category: 'Raid',
    icon: 'Activity',
    defaultFolderName: 'ThreatClassic2',
    latestVersion: bundledVersion('threatclassic2', 'Forever 官方中文版'),
    downloadUrl: '/addons/threatclassic2.zip',
    githubRepo: 'dfherr/ThreatClassic2',
    homeUrl: 'https://www.curseforge.com/wow/addons/threatclassic2',
    gameFlavors: ['forever'],
    isForeverRecommended: true,
  },
  {
    id: 'wowf',
    name: '巫妖王的无限隐藏任务',
    description: '无限服隐藏任务攻略，共 29 条：舒适的睡袋、石刻钥匙、黎明唤醒者圣剑「艾露薇托尔」等，含未解线索，分步说明，坐标可点击定位，自动显示完成进度；附镜头与姓名板距离设置。',
    author: 'lich.tech',
    category: 'QoL',
    icon: 'Wrench',
    defaultFolderName: 'WoWF',
    latestVersion: bundledVersion('wowf', 'Forever 专用'),
    downloadUrl: '/addons/wowf.zip',
    homeUrl: 'https://github.com/lich-wang/wow-addon-web',
    gameFlavors: ['forever'],
    isForeverRecommended: true,
  },
];

// 版本号之外再挂上最终产物的内容哈希（见 addonCacheKey.ts）：同版本改动也会换缓存键。
for (const addon of POPULAR_ADDONS) {
  addon.contentHash = bundledHash(addon.id);
}

/** 下载阶段在总进度条上占用的百分比区间（解压写盘占用剩余部分） */
const DOWNLOAD_PERCENT_START = 5;
const DOWNLOAD_PERCENT_END = 60;

/** 进度回调节流间隔：大包会收到上万个 chunk，不节流会拖垮 UI */
const PROGRESS_THROTTLE_MS = 150;

/** 构建脚本切分 OpenMap 时写入的分片清单（见 scripts/fetch-addons.js 的 processOpenMap） */
function isPartsManifestUrl(url: string): boolean {
  return /\.json(\?.*)?$/i.test(url);
}

/**
 * 该插件是否走 Pages 分片分发（没有单个 zip 直链，链接应指向清单而不是让用户下载 JSON）
 */
export function isChunkedAddon(addon: CuratedAddon): boolean {
  return isPartsManifestUrl(addon.downloadUrl);
}

/** 站点自有域名：所有插件都必须从这里分发，不允许直连 GitHub / CurseForge 等外部源 */
const SITE_HOST = 'wow.lich.tech';

/**
 * 生成下载候选地址。
 * 只允许「当前站点」与「wow.lich.tech」两个来源——插件包要么是本目录下的 zip，
 * 要么是 build 期切好的分片清单，绝不回退到外部域名。
 * 来源比较用完整的 origin（含端口），因此 `https://wow.lich.tech:8443` 之类也会被拒。
 * @throws 当下载地址被配置成外部域名、协议相对地址或含路径穿越时抛错
 */
function buildDownloadCandidates(addon: CuratedAddon): string[] {
  const pageOrigin =
    typeof location !== 'undefined' && /^https?:$/.test(location.protocol) ? location.origin : null;
  const allowedOrigins = new Set<string>([`https://${SITE_HOST}`]);
  if (pageOrigin) allowedOrigins.add(pageOrigin);

  if (/^https?:\/\//i.test(addon.downloadUrl)) {
    let parsed: URL;
    try {
      parsed = new URL(addon.downloadUrl);
    } catch {
      throw new Error(`插件 ${addon.name} 的下载地址无法解析：${addon.downloadUrl}`);
    }
    if (!allowedOrigins.has(parsed.origin)) {
      throw new Error(`插件 ${addon.name} 的下载源不在本站（${parsed.origin}），已拒绝外部下载`);
    }
    return [withVersionQuery(parsed.href, addon.latestVersion, addon.contentHash)];
  }

  if (addon.downloadUrl.startsWith('//')) {
    throw new Error(`插件 ${addon.name} 使用了协议相对下载地址，已拒绝：${addon.downloadUrl}`);
  }
  if (!addon.downloadUrl.startsWith('/') || addon.downloadUrl.includes('..')) {
    throw new Error(`插件 ${addon.name} 的下载地址必须是本站绝对路径：${addon.downloadUrl}`);
  }

  const candidates: string[] = [];
  const seenResolved = new Set<string>();
  const addCandidate = (candidateUrl: string) => {
    const resolved = pageOrigin ? new URL(candidateUrl, pageOrigin).href : candidateUrl;
    if (seenResolved.has(resolved)) return;
    seenResolved.add(resolved);
    candidates.push(candidateUrl);
  };
  if (pageOrigin) {
    addCandidate(withVersionQuery(addon.downloadUrl, addon.latestVersion, addon.contentHash));
  }
  addCandidate(
    withVersionQuery(`https://${SITE_HOST}${addon.downloadUrl}`, addon.latestVersion, addon.contentHash)
  );
  return candidates;
}

/**
 * 下载精选插件压缩包。
 */
export async function fetchCuratedAddonZip(
  addon: CuratedAddon,
  onProgress?: (p: InstallProgress) => void
): Promise<ArrayBuffer> {
  onProgress?.({
    status: 'downloading',
    addonName: addon.name,
    percent: DOWNLOAD_PERCENT_START,
    message: `正在连接下载源：${addon.name}...`,
  });

  const candidates = buildDownloadCandidates(addon);
  const isChunked = isPartsManifestUrl(addon.downloadUrl);

  let lastEmit = 0;
  let lastPercent = -1;
  let progressFloor = DOWNLOAD_PERCENT_START;
  const report = (loaded: number, total: number) => {
    const ratio = total > 0 ? Math.min(1, loaded / total) : 0;
    const rawPercent = DOWNLOAD_PERCENT_START + Math.floor(ratio * (DOWNLOAD_PERCENT_END - DOWNLOAD_PERCENT_START));
    const percent = Math.min(DOWNLOAD_PERCENT_END, Math.max(progressFloor, rawPercent));
    const now = Date.now();
    // 已知总长度时按百分比变化节流；未知时按时间节流（否则百分比永远不变，进度条不会动）
    if (now - lastEmit < (total > 0 ? PROGRESS_THROTTLE_MS : 500)) return;
    if (total > 0 && percent === lastPercent) return;
    lastEmit = now;
    lastPercent = percent;
    onProgress?.({
      status: 'downloading',
      addonName: addon.name,
      percent,
      message:
        total > 0
          ? `正在下载 ${addon.name}：${formatBytes(loaded)} / ${formatBytes(total)}（${Math.floor(ratio * 100)}%）`
          : `正在下载 ${addon.name}：已接收 ${formatBytes(loaded)}`,
    });
  };

  let lastError: unknown = null;

  if (isChunked) {
    // Pages 分块路线：先取清单，再按内容寻址下载各块并拼接。
    // 块 URL 只由内容决定，所以升级到新版本时只有真正变化的块会重新下载。
    const partsDownloadOptions = {
      onChunk: report,
      onCacheHit: (cached: number, total: number) => {
        const cachedPercent = Math.min(
          DOWNLOAD_PERCENT_END,
          DOWNLOAD_PERCENT_START +
            Math.floor((cached / Math.max(1, total)) * (DOWNLOAD_PERCENT_END - DOWNLOAD_PERCENT_START))
        );
        progressFloor = Math.max(progressFloor, cachedPercent);
        lastPercent = Math.max(lastPercent, progressFloor);
        onProgress?.({
          status: 'downloading',
          addonName: addon.name,
          percent: progressFloor,
          message: `复用本地缓存：已有 ${cached}/${total} 个分块命中，只需下载变化的 ${total - cached} 块`,
        });
      },
    };

    const baseOrigin =
      typeof location !== 'undefined' && /^https?:$/.test(location.protocol)
        ? location.origin
        : `https://${SITE_HOST}`;

    for (const url of candidates) {
      progressFloor = DOWNLOAD_PERCENT_START;
      lastPercent = -1;
      lastEmit = 0;
      try {
        const manifest = await fetchPartsManifest(url);
        let buffer: ArrayBuffer;
        try {
          buffer = await downloadParts(url, manifest, partsDownloadOptions);
        } catch (partsError) {
          const message = partsError instanceof Error ? partsError.message : String(partsError);
          if (!/HTTP 404|收到 HTML 页面/.test(message)) throw partsError;
          // CDN 缓存了旧清单时可能指向已替换的分块（Cloudflare Pages SPA 模式对缺失分块返回 200 HTML），
          // 绕过缓存重拉一次清单再试
          progressFloor = DOWNLOAD_PERCENT_START;
          lastPercent = -1;
          lastEmit = 0;
          const parsed = new URL(url, baseOrigin);
          parsed.searchParams.set('_t', String(Date.now()));
          const bustUrl = url.startsWith('/') ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.href;
          const freshManifest = await fetchPartsManifest(bustUrl);
          buffer = await downloadParts(bustUrl, freshManifest, partsDownloadOptions);
        }
        if (buffer.byteLength > 200) return buffer;
        lastError = new Error('分块拼接结果为空');
      } catch (error) {
        lastError = error;
      }
    }
    // 注意：这里绝不回退到清单里的 source（GitHub 直链）。本站分块不可用时宁可报错，
    // 也不要让用户的下载绕到外部源——这正是「所有插件都由本站 Pages 分发」的要求。
  } else {
    for (const url of candidates) {
      try {
        const arrayBuffer = await downloadWithProgress(url, { onChunk: report });
        if (arrayBuffer.byteLength > 200) {
          return arrayBuffer;
        }
        lastError = new Error('下载内容过小，可能不是有效的插件压缩包');
      } catch (error) {
        lastError = error;
      }
    }
  }

  const reason = lastError instanceof Error ? lastError.message : 'Network Error';
  throw new Error(`下载失败：${reason}`);
}

/**
 * Fetch and install addon by download URL with progress tracking
 */
export async function downloadAndInstallAddon(
  addon: CuratedAddon,
  targetDirHandle: FileSystemDirectoryHandle,
  onProgress: (p: InstallProgress) => void
): Promise<{ installedFolders: string[] }> {
  onProgress({
    status: 'downloading',
    addonName: addon.name,
    percent: DOWNLOAD_PERCENT_START,
    message: `正在下载 ${addon.name}...`,
  });

  const arrayBuffer = await fetchCuratedAddonZip(addon, onProgress);

  await installAddonFromZip(
    targetDirHandle,
    arrayBuffer,
    (progress) => {
      onProgress({
        ...progress,
        addonName: addon.name,
      });
    },
    { percentRange: [DOWNLOAD_PERCENT_END, 97] }
  );

  // 装完才整理缓存：解压/写盘失败时保留，重试不必重下 198 MB。
  // 注意这里不再按插件清空——分块按内容寻址，旧版本的块就是新版本的块，
  // 清掉等于把下次升级重新变回全量下载；只在超出预算时淘汰最久未用的。
  await releaseDownloadCache();

  return { installedFolders: [addon.defaultFolderName] };
}

/**
 * Generate a JSON export of installed addons for sharing or syncing
 */
export function generateShareManifest(
  installedAddons: { name: string; folderName: string; version: string; interfaceVersion: string }[]
): string {
  const data = {
    app: '巫妖王的无限精选插件',
    createdAt: new Date().toISOString(),
    total: installedAddons.length,
    addons: installedAddons.map((a) => ({
      name: a.name,
      folder: a.folderName,
      version: a.version,
      interfaceVersion: a.interfaceVersion,
    })),
  };
  return JSON.stringify(data, null, 2);
}

export interface ParsedVersion {
  mainParts: number[];
  preRelease: string | null;
  dbParts: number[] | null;
}

/**
 * 解析版本字符串，分离主版本号、语义化预发布标识（如 -beta.1）与数据库 (DB) 版本号段
 * 自动剥离括号中的说明文字（如 100%全汉化版），防止非版本数字干扰比对
 * @param versionStr - 原始版本字符串（如 "v12.6.4 + DB v1.0.14 (中文版)" 或 "v1.17.29-beta.1"）
 * @returns 解析得到的结构化版本对象，无法解析有效版本时返回 null
 */
export function parseVersionParts(versionStr: string): ParsedVersion | null {
  if (!versionStr || versionStr.includes('未知')) return null;

  // 1. 提取 DB 版本 (如 "DB v1.0.14" -> [1, 0, 14])
  let dbParts: number[] | null = null;
  const dbMatch = versionStr.match(/DB\s*v?(\d+(?:\.\d+)*)/i);
  if (dbMatch) {
    dbParts = dbMatch[1].split('.').map((s) => parseInt(s, 10));
  }

  // 2. 提取主版本与预发布标识：去除 DB 部分以及括号文字说明后匹配版本序列
  const withoutDb = versionStr.replace(/DB\s*v?\d+(?:\.\d+)*/gi, '');
  const cleanStr = withoutDb.replace(/\(.*?\)/g, '').replace(/（.*?）/g, '').trim();
  const mainMatch = cleanStr.match(/v?(\d+(?:\.\d+)*)(?:-([a-zA-Z0-9.-]+))?/);

  if (!mainMatch) return null;

  const mainParts = mainMatch[1].split('.').map((s) => parseInt(s, 10));
  const preRelease = mainMatch[2] ? mainMatch[2].toLowerCase() : null;
  return { mainParts, preRelease, dbParts };
}

/**
 * 从版本字符串中提取主版本数字分段数组
 * @param versionStr - 原始版本字符串
 * @returns 解析得到的主版本数字数组，若无法解析则返回 null
 */
export function extractVersionNumbers(versionStr: string): number[] | null {
  const parsed = parseVersionParts(versionStr);
  return parsed ? parsed.mainParts : null;
}

/**
 * 比较两组版本数字序列
 * @returns 1 表示 remote 更新，-1 表示 local 更新，0 表示相等
 */
function compareNumberParts(local: number[], remote: number[]): number {
  const maxLen = Math.max(local.length, remote.length);
  for (let i = 0; i < maxLen; i++) {
    const l = local[i] ?? 0;
    const r = remote[i] ?? 0;
    if (r > l) return 1;
    if (r < l) return -1;
  }
  return 0;
}

/**
 * 剥离尾随的环境渠道标识 (例如 -classic, -forever, -vanilla, -retail, -era, -tbc, -release 等)，
 * 完整保留多段预发布数字序列 (例如 rc.1.1, rc.1.2, beta1.3, alpha-2)，避免渠道字母序干扰更新判定
 */
function extractCorePreRelease(tag: string | null): string | null {
  if (!tag) return null;
  const stripped = tag.trim().replace(/(?:[-_](?:forever|classic|vanilla|retail|era|tbc|wotlk|titan|release))+$/i, '');
  return stripped ? stripped.toLowerCase() : null;
}

/**
 * 校验版本标识是否属于严格语义化预发布标签 (如 alpha, beta, rc.1.1, rc.1.2, preview, dev, test, b1 等)
 * - 针对以 b 开头的简写形式，严格要求至少携带一个后续数字 (b\d+)，避免将 burning-crusade 等魔兽资料片环境标识误判
 * - 针对标准关键字设置标签边界，仅允许其后紧跟数字序列或连接符，完整保留 rc.1.1 与 rc.1.2 的区分能力
 * - 避免将魔兽世界插件生态中的渠道/运行环境变体标识 (如 forever, classic, vanilla, retail, release 等) 误判为预发布
 */
function isTruePreRelease(tag: string | null): boolean {
  if (!tag) return false;
  const core = extractCorePreRelease(tag);
  if (!core) return false;
  return /^(?:alpha|beta|rc|preview|dev|test)(?:[.-]?\d+(?:\.\d+)*)?$|^b\d+/i.test(core);
}

/**
 * 比较主版本数字分段与预发布标识
 * 严格语义版本标准：
 * 1. 若版本数字序列不同，直接以数字大小为准
 * 2. 若版本数字序列相同，仅当一方为真正预发布标识 (alpha/beta/rc等) 时，正式版或变体版高于预发布版
 * 3. 若双方均为真正预发布版，提取核心预发布段 (如 beta1 vs beta2) 进行比对，渠道后缀不参与递增比较
 * 4. 若双方标签均为渠道变体标识 (如 forever/classic) 或均非测试版，主版本相同时视为等价，避免无限提示更新
 * @returns 1 表示 remote 更新，-1 表示 local 更新，0 表示相等
 */
function compareMainVersion(local: ParsedVersion, remote: ParsedVersion): number {
  const numDiff = compareNumberParts(local.mainParts, remote.mainParts);
  if (numDiff !== 0) return numDiff;

  const localTag = local.preRelease;
  const remoteTag = remote.preRelease;

  // 变体或预发布标签完全一致时视为相等
  if (localTag === remoteTag) return 0;

  const localIsPre = isTruePreRelease(localTag);
  const remoteIsPre = isTruePreRelease(remoteTag);

  // 1. 本地是真正预发布版，远端是正式版或变体版 -> 远端更新
  if (localIsPre && !remoteIsPre) return 1;
  // 2. 远端是真正预发布版，本地是正式版或变体版 -> 本地更新
  if (!localIsPre && remoteIsPre) return -1;
  // 3. 两者均为真正预发布版时，提取核心预发布段比较，忽略尾随的渠道名称差异
  if (localIsPre && remoteIsPre) {
    const localCore = extractCorePreRelease(localTag) ?? (localTag ?? '').toLowerCase();
    const remoteCore = extractCorePreRelease(remoteTag) ?? (remoteTag ?? '').toLowerCase();
    if (localCore === remoteCore) {
      return 0;
    }
    return remoteCore.localeCompare(localCore, undefined, {
      numeric: true,
    });
  }

  // 4. 两者均非真正预发布版（例如一侧为渠道变体 forever/classic，另一侧无标签或同为变体），主版本数字相同时视为等价
  return 0;
}

/**
 * 检查两个版本字符串是否均包含可比较的数字序列
 * 若本地或远端版本无法解析出版本号，或者远端包含 DB 版本而本地缺少 DB 版本且主版本相同，则视为不可确认最新
 * @param localVersion - 本地插件版本号
 * @param remoteVersion - 远端市场版本号
 * @returns true 表示两者均能提取出有效版本且可以完整判定是否已是最新
 */
export function canCompareVersions(localVersion: string, remoteVersion: string): boolean {
  if (!localVersion || localVersion === '未知' || localVersion === '未知版本') {
    return false;
  }
  const localParsed = parseVersionParts(localVersion);
  const remoteParsed = parseVersionParts(remoteVersion);
  if (!localParsed || !remoteParsed) {
    return false;
  }
  // 若远端要求特定的 DB 数据库版本，而本地没有解析出 DB 版本信息，且主版本号相同，无法确定是否已是最新
  if (remoteParsed.dbParts && !localParsed.dbParts) {
    const mainDiff = compareMainVersion(localParsed, remoteParsed);
    if (mainDiff === 0) {
      return false;
    }
  }
  return true;
}

/**
 * 校验本地已安装版本与远端精选市场最新版本是否存在可用更新
 * 独立按主版本 -> DB 版本顺序比对，保留版本边界，避免多段复合版本错位
 * 当本地版本未知或无法确认落后时，保守返回 false，避免误报更新
 * @param localVersion - 本地插件 TOC 解析出的版本号
 * @param remoteVersion - 市场最新版本号
 * @returns true 表示存在新版本可用，false 表示已是最新、无需更新或版本未知
 */
export function isUpdateAvailable(localVersion: string, remoteVersion: string): boolean {
  if (!localVersion || localVersion === '未知' || localVersion === '未知版本') {
    return false;
  }
  const localParsed = parseVersionParts(localVersion);
  const remoteParsed = parseVersionParts(remoteVersion);

  if (!localParsed || !remoteParsed) {
    return false;
  }

  // 1. 先独立比较主版本号及预发布标签
  const mainDiff = compareMainVersion(localParsed, remoteParsed);
  if (mainDiff > 0) return true;
  if (mainDiff < 0) return false;

  // 2. 主版本相等时，若两端均有 DB 数据库版本，比较 DB 版本号
  if (localParsed.dbParts && remoteParsed.dbParts) {
    const dbDiff = compareNumberParts(localParsed.dbParts, remoteParsed.dbParts);
    if (dbDiff > 0) return true;
    if (dbDiff < 0) return false;
  }

  return false;
}

/**
 * 在精选插件库中查找与本地已装插件相匹配的项目
 * 严格按照文件夹标识及精确名称/别名匹配，避免因通用子字符串误匹配无关插件
 * @param addon - 本地已扫描插件信息
 * @param curatedList - 待匹配的精选插件列表（默认使用 POPULAR_ADDONS）
 * @returns 匹配到的精选插件对象，未匹配时返回 undefined
 */
export function findMatchingCuratedAddon(
  addon: { folderName: string; name: string; subFolders?: string[] },
  curatedList: CuratedAddon[] = POPULAR_ADDONS
): CuratedAddon | undefined {
  const folder = addon.folderName.toLowerCase();
  const subFolders = addon.subFolders?.map((f) => f.toLowerCase()) || [];
  const name = addon.name.toLowerCase().trim();

  return curatedList.find((c) => {
    const defaultFolder = c.defaultFolderName.toLowerCase();
    const id = c.id.toLowerCase();
    const cName = c.name.toLowerCase().trim();

    // 1. 文件夹名或子文件夹名与精选 defaultFolderName 严格匹配
    if (folder === defaultFolder || subFolders.includes(defaultFolder)) return true;
    // 2. 文件夹名与精选 id 严格匹配
    if (folder === id || subFolders.includes(id)) return true;
    // 3. 插件名称全等，或去除括号说明后全等
    if (name === cName) return true;
    const cleanAddonName = name.replace(/\(.*?\)/g, '').replace(/（.*?）/g, '').trim();
    const cleanCuratedName = cName.replace(/\(.*?\)/g, '').replace(/（.*?）/g, '').trim();
    if (cleanAddonName.length >= 3 && cleanAddonName === cleanCuratedName) return true;

    return false;
  });
}

/**
 * 为已扫描插件列表注入市场比对状态（标记 update-available 或 up-to-date）
 * @param addons - 扫描得到的插件列表
 * @param curatedList - 市场精选插件列表
 * @returns 附带最新状态与下载链接的插件列表
 */
export function enrichAddonsWithUpdateStatus(
  addons: AddonInfo[],
  curatedList: CuratedAddon[] = POPULAR_ADDONS
): AddonInfo[] {
  return addons.map((addon) => {
    const matched = findMatchingCuratedAddon(addon, curatedList);
    if (!matched) {
      return addon;
    }
    const hasUpdate = isUpdateAvailable(addon.version, matched.latestVersion);
    const isComparable = canCompareVersions(addon.version, matched.latestVersion);
    return {
      ...addon,
      status: hasUpdate ? 'update-available' : isComparable ? 'up-to-date' : 'unknown',
      latestVersion: matched.latestVersion,
      downloadUrl: matched.downloadUrl,
    };
  });
}
