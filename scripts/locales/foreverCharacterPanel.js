/**
 * 为 ForeverCharacterPanel（无限服角色面板与装备属性增强）注入简体中文元数据、
 * 全量界面语言包、233 条无限服附魔中文库与 CJK 字体兼容修复。
 *
 * 上游情况（Asmo / MIT，内附 Apache-2.0 Roboto Condensed 字体，CurseForge 1824304）：
 * - 单目录结构 `ForeverCharacterPanel/`，包含 LICENSE 与 Media/LICENSE-RobotoCondensed.txt；
 * - Locales.lua 仅有 enUS 基准与 frFR 翻译，缺少 zhCN；
 * - Data/Enchants.lua 含 233 条无限服永久附魔（仅英/法四元组），Core.lua 仅有 ns.FR 分支；
 * - Fonts.lua 的 CanRender 仅在 isRoboto 为真时回退游戏原生中文字体，切换到内置 Friz Quadrata
 *   或 Arial Narrow 时中文会显示方块；
 * - ForeverCharacterPanel.toc 缺少 Title-zhCN 与 Notes-zhCN。
 *
 * 本模块全部变换均严格幂等，可对已打补丁的包重复执行：
 * 1) 校验必需文件存在；
 * 2) 注入 Locales.lua 的 zhCN 分支（校验缺键与 %s/%d/%% 占位符一致性）；
 * 3) 在 Data/Enchants.lua 末尾注入 ns.EnchantsZH 附魔中文表（新增未收录 ID 仅告警不阻断）；
 * 4) 在 Core.lua 注入 ns.ZH 及 EnchantText 中文查表 + TooltipEnchant 国服实时回退；
 * 5) 修复 Fonts.lua 内置拉丁字体的 CJK 回退判定；
 * 6) 为 ForeverCharacterPanel.toc 补齐 Title-zhCN / Notes-zhCN 并复检 TOC 引用脚本均在包内。
 */

/** 插件在游戏内的目录名（同时是压缩包内的根目录） */
export const ADDON_DIR = 'ForeverCharacterPanel';

/** 打补丁与校验都依赖的文件清单 */
export const FOREVER_CHARACTER_PANEL_REQUIRED_FILES = [
  `${ADDON_DIR}/${ADDON_DIR}.toc`,
  `${ADDON_DIR}/Locales.lua`,
  `${ADDON_DIR}/Core.lua`,
  `${ADDON_DIR}/Fonts.lua`,
  `${ADDON_DIR}/Data/Enchants.lua`,
];

/**
 * 简体中文 UI 词条（与 Locales.lua 的 `local L = { ... }` 基准键一一对应）。
 *
 * 注意：含 `%s`、`%d`、`%%` 的词条必须与英文基准保持完全一致的占位符数量与顺序。
 */
export const ZH_CN_STRINGS = {
  NO_ENCHANT: '未附魔',
  ENCHANTED: '已附魔',
  ITEM_LEVEL: '物品等级',
  ILVL: '装等',
  HINT_ENCHANTER: '附魔师可以为这件装备附魔。',
  HINT_NECK: '无限服新增：附魔师可以为项链附魔（附魔 210）。',
  HINT_HOLDABLE: '在无限服中，附魔师可以为副手物品附魔（附魔 300）。',
  HINT_ARCANUM: '头部和腿部可使用秘药：阿塔莱流放者（辛特兰）或博学者莱德罗斯（厄运之槌）。',
  HINT_KIT: '腿部也可以使用制皮护甲片。',
  HINT_SCOPE: '工程学瞄准镜可用于弓、枪械和弩。',
  INSPECT_AVERAGE: '当前已装备物品的平均物品等级',
  GS: 'GS',
  GS_NAME: '装备评分',
  GS_TIP:
    '综合评估你全身装备的数值：每件装备按物品等级、品质和部位权重计分（猎人以远程武器权重最高）。随着评分提升，颜色会依次变为灰、白、绿、蓝、紫、橙。',
  TALENTS_OPEN: '点击查看 %s 的天赋。',
  TALENTS_HIDE: '点击隐藏 %s 的天赋。',
  TALENTS_WAIT: '对方的天赋信息尚未加载完成。如果一直未显示，请走近后重新观察。',
  TALENTS_COMBAT: '战斗中无法读取天赋，将在战斗结束后显示。',
  TALENTS_NONE: '没有可显示的天赋。',
  ATTRIBUTES: '基础属性',
  ENHANCEMENTS: '强化属性',
  STATS_ALL: '全部属性',
  STATS_SUMMARY: '核心摘要',
  STATS_ALL_TIP: '显示角色面板的全部属性：武器伤害、防御、抗性等…',
  STATS_SUMMARY_TIP: '切回与你当前职业和装备相关的核心属性。',
  STATS_STALE: '战斗结束后更新。',
  STATS_PENDING: '战斗结束后显示摘要。',
  OPT_GEAR_TIP: '设置：附魔、字体、配色主题。',
  OPT_SECTION_ITEMS: '装备栏旁显示',
  OPT_SECTION_WINDOW: '窗口外观',
  OPT_SECTION_PREVIEW: '实时预览',
  OPT_PREVIEW_TIP:
    '装备栏效果示例：调整下方任意设置时都会实时呈现变化。打开角色面板即可查看你自己的装备效果。',
  OPT_PREVIEW_TIP_KEY:
    '装备栏效果示例：调整下方任意设置时都会实时呈现变化。打开角色面板（%s）即可查看你自己的装备效果。',
  OPT_ITEM_LEVEL: '物品等级',
  OPT_ITEM_LEVEL_TIP:
    '在角色面板和观察窗口的每件装备旁按品质颜色显示物品等级。取消勾选后，附魔文字会上移填补空位；平均装等仍会保留。',
  OPT_ENCHANTS: '附魔效果',
  OPT_ENCHANTS_TIP:
    '在角色面板和观察窗口的每件装备旁以绿色显示附魔简称（如“+9耐”、“十字军”），鼠标悬停可查看完整名称。',
  OPT_MISSING: '60级显示“未附魔”',
  OPT_MISSING_TIP:
    '满级 60 级时，在可附魔但尚未附魔的装备旁以红色提示（在无限服中也包含项链与副手物品）。鼠标悬停可查看附魔获取来源。',
  OPT_FONT: '字体',
  OPT_FONT_TIP:
    '用于装备装等、附魔以及观察界面的平均装等。每种字体都会自动缩放至与默认字体（Roboto Condensed）相近的占位宽度，防止文字重叠。',
  OPT_COLORS: '界面配色',
  OPT_COLORS_TIP:
    '冷钢：类似正式服角色面板的深色质感。青铜：保留相同布局但采用无限服经典配色。同时应用于角色面板、观察窗口和天赋面板。',
  OPT_RESISTANCES: '抗性分区',
  OPT_RESISTANCES_TIP:
    '在属性栏的“强化属性”下方单独分出火焰、自然、冰霜、暗影与奥术抗性分区，仅显示大于 0 的抗性。',
  RESISTANCES: '抗性',
  MANA_REGEN_TIP: '未施法时：每 5 秒恢复 %s 点法力值。\n施法时：每 5 秒恢复 %s 点法力值。\n（消耗法力后的 5 秒内）',
  OPT_GS: '面板显示 GS',
  OPT_GS_TIP: '在角色面板与观察窗口的平均装等旁显示装备评分（GS）。取消勾选后仅显示物品等级。',
  OPT_GS_TOOLTIP: '鼠标提示显示 GS',
  OPT_GS_TOOLTIP_TIP: '在鼠标悬停其他玩家时的提示框中显示其装备评分（GS）。',
  OPT_ILVL_TOOLTIP: '鼠标提示显示装等',
  OPT_ILVL_TOOLTIP_TIP:
    '在鼠标悬停其他玩家时的提示框中显示其平均物品等级。将此项与上一项同时取消勾选后，悬停玩家时不会添加任何信息也不会触发自动观察。',
  THEME_RETAIL: '冷钢',
  THEME_FOREVER: '青铜',
  DURA_PCT: '%d%%',
  DURA_TIP: '当前穿戴装备的平均耐久度。耐久度降为 0 的破损装备在修复前不会提供任何属性加成。',
  DURA_FULL: '无需修理。',
};

/**
 * 无限服永久附魔中文对照表（233 条，与 Data/Enchants.lua 的 ID 一一对应）。
 * 格式：`[enchantId]: [简称（装备栏旁绿色短文，多属性以 " +" 分隔以兼容断行）, 完整名称（悬停提示）]`
 */
export const ZH_CN_ENCHANTS = {
  15: ['+1耐 +8护甲', '耐力 +1，护甲 +8'],
  24: ['+2智', '智力 +2'],
  30: ['+1伤害', '瞄准镜（+1 伤害）'],
  32: ['+2伤害', '瞄准镜（+2 伤害）'],
  33: ['+3伤害', '瞄准镜（+3 伤害）'],
  34: ['平衡锤', '平衡锤（攻击速度 +3%）'],
  36: ['烈焰之光', '附魔：烈焰之光'],
  37: ['武器链', '武器链 - 免疫缴械'],
  41: ['+2耐', '耐力 +2'],
  43: ['铁刺', '铁质盾刺（8-12）'],
  44: ['初级吸收', '初级吸收'],
  63: ['次级吸收', '次级吸收'],
  65: ['+2全抗', '所有抗性 +2'],
  66: ['+3耐', '耐力 +3'],
  241: ['+2伤害', '武器伤害 +2'],
  242: ['+3耐', '耐力 +3'],
  243: ['+3精', '精神 +3'],
  246: ['+3智', '智力 +3'],
  247: ['+3敏', '敏捷 +3'],
  248: ['+3力', '力量 +3'],
  249: ['+2野兽', '屠兽 +2'],
  250: ['+1伤害', '武器伤害 +1'],
  254: ['+4耐', '耐力 +4'],
  255: ['+3精', '精神 +3'],
  256: ['+10火抗', '火焰抗性 +10'],
  463: ['秘银刺', '秘银盾刺（16-20）'],
  464: ['秘银马刺', '秘银马刺'],
  663: ['+5伤害', '瞄准镜（+5 伤害）'],
  664: ['+7伤害', '瞄准镜（+7 伤害）'],
  723: ['+5智', '智力 +5'],
  744: ['+20护甲', '护甲 +20'],
  783: ['+10护甲', '护甲 +10'],
  803: ['烈焰武器', '烈焰武器'],
  804: ['+10暗抗', '暗影抗性 +10'],
  805: ['+4伤害', '武器伤害 +4'],
  823: ['+4力', '力量 +4'],
  843: ['+4智', '智力 +4'],
  844: ['+2采矿', '采矿 +2'],
  845: ['+2草药', '草药学 +2'],
  846: ['+2钓鱼', '钓鱼 +2'],
  847: ['+1全属性', '所有属性 +1'],
  848: ['+30护甲', '护甲 +30'],
  849: ['+3敏', '敏捷 +3'],
  850: ['+6耐', '耐力 +6'],
  851: ['+5精', '精神 +5'],
  852: ['+5耐', '耐力 +5'],
  853: ['+6野兽', '屠兽 +6'],
  854: ['+6元素', '元素杀手 +6'],
  856: ['+5力', '力量 +5'],
  857: ['+6智', '智力 +6'],
  863: ['+2%格挡', '格挡 +2%'],
  865: ['+5剥皮', '剥皮 +5'],
  866: ['+2全属性', '所有属性 +2'],
  884: ['+60护甲', '护甲 +60'],
  903: ['+3全抗', '所有抗性 +3'],
  904: ['+5敏', '敏捷 +5'],
  905: ['+5智', '智力 +5'],
  906: ['+5采矿', '采矿 +5'],
  907: ['+7精', '精神 +7'],
  908: ['+8耐', '耐力 +8'],
  909: ['+5草药', '草药学 +5'],
  910: ['+5潜行', '潜行 +5'],
  911: ['初级速度', '初级速度'],
  912: ['屠魔', '屠魔'],
  913: ['+8智', '智力 +8'],
  923: ['+7防御', '防御 +7'],
  924: ['+3防御', '防御 +3'],
  925: ['+5防御', '防御 +5'],
  926: ['+8冰抗', '冰霜抗性 +8'],
  927: ['+7力', '力量 +7'],
  928: ['+3全属性', '所有属性 +3'],
  929: ['+7耐', '耐力 +7'],
  930: ['坐骑加速', '初级骑乘加速'],
  931: ['+1%急速', '急速 +1%'],
  943: ['+3伤害', '武器伤害 +3'],
  963: ['+7伤害', '武器伤害 +7'],
  1483: ['+150法力', '法力值 +150'],
  1503: ['+100生命', '生命值 +100'],
  1504: ['+125护甲', '护甲 +125'],
  1505: ['+20火抗', '火焰抗性 +20'],
  1506: ['+8力', '力量 +8'],
  1507: ['+8耐', '耐力 +8'],
  1508: ['+8敏', '敏捷 +8'],
  1509: ['+8智', '智力 +8'],
  1510: ['+8精', '精神 +8'],
  1523: ['+85法力 +14火抗', '法力值 +85 / 火焰抗性 +14'],
  1524: ['+75生命 +14火抗', '生命值 +75 / 火焰抗性 +14'],
  1525: ['+110护甲 +14火抗', '护甲 +110 / 火焰抗性 +14'],
  1526: ['+10力 +14火抗', '力量 +10 / 火焰抗性 +14'],
  1527: ['+10耐 +14火抗', '耐力 +10 / 火焰抗性 +14'],
  1528: ['+10敏 +14火抗', '敏捷 +10 / 火焰抗性 +14'],
  1529: ['+10智 +14火抗', '智力 +10 / 火焰抗性 +14'],
  1530: ['+10精 +14火抗', '精神 +10 / 火焰抗性 +14'],
  1532: ['+10力 +10耐 +110护甲 +15火抗', '力量 +10 / 耐力 +10 / 护甲 +110 / 火焰抗性 +15'],
  1543: ['+10智 +10精 +100法力 +15火抗', '智力 +10 / 精神 +10 / 法力值 +100 / 火焰抗性 +15'],
  1704: ['瑟银刺', '瑟银盾刺（20-30）'],
  1883: ['+7智', '智力 +7'],
  1884: ['+9精', '精神 +9'],
  1885: ['+9力', '力量 +9'],
  1886: ['+9耐', '耐力 +9'],
  1887: ['+7敏', '敏捷 +7'],
  1888: ['+5全抗', '所有抗性 +5'],
  1889: ['+70护甲', '护甲 +70'],
  1890: ['+9精', '精神 +9'],
  1891: ['+4全属性', '所有属性 +4'],
  1892: ['+10耐', '耐力 +10'],
  1893: ['+10智', '智力 +10'],
  1894: ['冰寒武器', '冰寒武器'],
  1896: ['+9伤害', '武器伤害 +9'],
  1897: ['+5伤害', '武器伤害 +5'],
  1898: ['生命偷取', '生命偷取'],
  1899: ['邪恶武器', '邪恶武器'],
  1900: ['十字军', '十字军'],
  1901: ['+9智', '智力 +9'],
  1903: ['+9精', '精神 +9'],
  1904: ['+9智', '智力 +9'],
  2443: ['+15冰伤', '冰霜法术伤害 +15'],
  2463: ['+12火抗', '火焰抗性 +12'],
  2483: ['+5火抗', '火焰抗性 +5'],
  2484: ['+5冰抗', '冰霜抗性 +5'],
  2485: ['+5奥抗', '奥术抗性 +5'],
  2486: ['+5自然抗', '自然抗性 +5'],
  2487: ['+5暗抗', '暗影抗性 +5'],
  2488: ['+5全抗', '所有抗性 +5'],
  2503: ['+3防御', '防御 +3'],
  2504: ['+30法伤', '法术能量 +30'],
  2505: ['+55治疗', '治疗法术 +55'],
  2523: ['+3%命中', '命中 +3%'],
  2543: ['+1%急速', '攻击速度 +1%'],
  2544: ['+8法伤', '治疗和法术伤害 +8'],
  2545: ['+1%躲闪', '躲闪 +1%'],
  2563: ['+15力', '力量 +15'],
  2564: ['+15敏', '敏捷 +15'],
  2565: ['+4回蓝', '每5秒恢复4点法力'],
  2566: ['+24治疗', '治疗法术 +24'],
  2567: ['+22精', '精神 +22'],
  2568: ['+22智', '智力 +22'],
  2583: ['+7防御 +10耐 +15格挡', '防御 +7 / 耐力 +10 / 格挡值 +15'],
  2584: ['+7防御 +10耐 +24治疗', '防御 +7 / 耐力 +10 / 治疗法术 +24'],
  2585: ['+28攻强 +1%躲闪', '攻击强度 +28 / 躲闪 +1%'],
  2586: ['+24远程攻强 +10耐 +1%命中', '远程攻击强度 +24 / 耐力 +10 / 命中 +1%'],
  2587: ['+13法伤 +15智', '治疗和法术伤害 +13 / 智力 +15'],
  2588: ['+18法伤 +1%法术命中', '治疗和法术伤害 +18 / 法术命中 +1%'],
  2589: ['+18法伤 +10耐', '治疗和法术伤害 +18 / 耐力 +10'],
  2590: ['+4回蓝 +10耐 +24治疗', '每5秒恢复法力 +4 / 耐力 +10 / 治疗法术 +24'],
  2591: ['+10智 +10耐 +24治疗', '智力 +10 / 耐力 +10 / 治疗法术 +24'],
  2603: ['恒金渔线', '恒金鱼线'],
  2604: ['+33治疗', '治疗法术 +33'],
  2605: ['+18法伤', '法术伤害和治疗 +18'],
  2606: ['+30攻强', '攻击强度 +30'],
  2613: ['+2%威胁', '威胁值 +2%'],
  2614: ['+20暗伤', '暗影伤害 +20'],
  2615: ['+20冰伤', '冰霜伤害 +20'],
  2616: ['+20火伤', '火焰伤害 +20'],
  2617: ['+35治疗', '治疗法术 +35 / 伤害法术 +12'],
  2618: ['+15敏', '敏捷 +15'],
  2619: ['+15火抗', '火焰抗性 +15'],
  2620: ['+15自然抗', '自然抗性 +15'],
  2621: ['狡诈', '狡诈（威胁值 -2%）'],
  2622: ['+1%躲闪', '躲闪 +1%'],
  2646: ['+25敏', '敏捷 +25'],
  2681: ['+10自然抗', '自然抗性 +10'],
  2682: ['+10冰抗', '冰霜抗性 +10'],
  2683: ['+10暗抗', '暗影抗性 +10'],
  2715: ['+31治疗 +5回蓝', '治疗 +31，每5秒恢复5点法力'],
  2716: ['+16耐 +100护甲', '耐力 +16，护甲 +100'],
  2717: ['+26攻强 +1%暴击', '攻击强度 +26，爆击 +1%'],
  2721: ['+15法伤 +1%法爆', '法术伤害 +15，法术爆击 +1%'],
  7124: ['狼头之赏', '狼头战利品'],
  7210: ['拆解', '拆解'],
  7223: ['惩戒电刑', '惩戒处决者'],
  7603: ['自然法则', '自然法则'],
  7645: ['活性属性', '活性属性'],
  7646: ['+20神圣伤', '神圣伤害 +20'],
  7647: ['+20奥伤', '奥术伤害 +20'],
  7655: ['+12法伤', '法术强度 +12'],
  7656: ['+9敏', '敏捷 +9'],
  7659: ['+9智', '智力 +9'],
  7660: ['+12精', '精神 +12'],
  7661: ['+6智 +5精', '智力 +6，精神 +5'],
  7662: ['+65法伤', '法术强度 +65'],
  7663: ['+12耐', '耐力 +12'],
  7664: ['+1%暴击', '爆击几率 +1%'],
  7665: ['+16法伤', '法术强度 +16'],
  7667: ['+5敏', '敏捷 +5'],
  7919: ['传送器', '传送器'],
  7920: ['硝化甘油推进器', '硝化甘油推进器'],
  7921: ['磁力位移', '磁力位移'],
  7940: ['大十字军', '大十字军'],
  7941: ['大奥术师', '大奥术师'],
  7942: ['大巫师', '大巫师'],
  7943: ['大审判官', '大审判官'],
  8203: ['+4精', '精神 +4'],
  8204: ['+4敏', '敏捷 +4'],
  8205: ['+6伤害', '武器伤害 +6'],
  8206: ['+10敏', '敏捷 +10'],
  8207: ['+10力', '力量 +10'],
  8208: ['+8治疗', '治疗法术 +8，伤害法术 +3'],
  8209: ['+16治疗', '治疗法术 +16，伤害法术 +6'],
  8210: ['+10剥皮', '剥皮 +10'],
  8211: ['+55法伤', '法术强度 +55'],
  8212: ['+100治疗', '治疗法术 +100，伤害法术 +34'],
  8213: ['+20自然伤', '自然伤害 +20'],
  8214: ['+9防御', '防御 +9'],
  8215: ['+25力', '力量 +25'],
  8216: ['洞察', '洞察'],
  8217: ['启示', '启示'],
  8218: ['+6法伤', '法术强度 +6'],
  8219: ['+11治疗', '治疗法术 +11，伤害法术 +4'],
  8220: ['吸收', '吸收'],
  8481: ['+2耐 +16护甲', '耐力 +2，护甲 +16'],
  8482: ['+2法伤 +16护甲', '法术强度 +2，护甲 +16'],
  8483: ['+4攻强 +16护甲', '攻击强度 +4，护甲 +16'],
  8484: ['+3耐 +24护甲', '耐力 +3，护甲 +24'],
  8485: ['+4法伤 +24护甲', '法术强度 +4，护甲 +24'],
  8486: ['+6攻强 +24护甲', '攻击强度 +6，护甲 +24'],
  8487: ['+4耐 +32护甲', '耐力 +4，护甲 +32'],
  8488: ['+8攻强 +32护甲', '攻击强度 +8，护甲 +32'],
  8489: ['+5法伤 +32护甲', '法术强度 +5，护甲 +32'],
  8490: ['+5耐 +40护甲', '耐力 +5，护甲 +40'],
  8491: ['+10攻强 +40护甲', '攻击强度 +10，护甲 +40'],
  8492: ['+6法伤 +40护甲', '法术强度 +6，护甲 +40'],
  8691: ['+60攻强', '攻击强度 +60'],
  8692: ['+35法伤', '法术强度 +35'],
  8693: ['+30耐', '耐力 +30'],
  8694: ['+66治疗 +22法伤', '治疗效果 +66，法术伤害 +22'],
  8695: ['莲花之爪', '莲花之爪'],
  8719: ['+4防御 +10耐', '防御 +4，耐力 +10'],
  8720: ['+2%暴击', '爆击 +2%'],
  8721: ['复苏', '复苏'],
  8726: ['光辉之缚', '鲁米纳里安之缚'],
  8734: ['+3智', '智力 +3'],
  8737: ['速度提升', '速度提升'],
};

const BEGIN_ZHCN_LOCALE = '    -- BEGIN_ZHCN_LOCALE';
const END_ZHCN_LOCALE = '    -- END_ZHCN_LOCALE';

const BEGIN_ZHCN_ENCHANTS = '-- BEGIN_ZHCN_ENCHANTS';
const END_ZHCN_ENCHANTS = '-- END_ZHCN_ENCHANTS';

const BEGIN_ZHCN_LOCALE_FLAG = '-- BEGIN_ZHCN_LOCALE_FLAG';
const END_ZHCN_LOCALE_FLAG = '-- END_ZHCN_LOCALE_FLAG';

const BEGIN_ZHCN_ENCHANT_HOOK = '    -- BEGIN_ZHCN_ENCHANT_HOOK';
const END_ZHCN_ENCHANT_HOOK = '    -- END_ZHCN_ENCHANT_HOOK';

const BEGIN_ZHCN_FONT_FIX = '    -- BEGIN_ZHCN_FONT_FIX';
const END_ZHCN_FONT_FIX = '    -- END_ZHCN_FONT_FIX';

/**
 * 在 Lua 源码里定位一段按大括号配对的块（`prefix { ... }`）。
 * @param {string} source
 * @param {RegExp} markerRe
 * @returns {{ start: number, end: number } | null}
 */
function findBraceRange(source, markerRe) {
  const m = markerRe.exec(source);
  if (!m) return null;
  const start = source.indexOf('{', m.index);
  if (start < 0) return null;

  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') i += 1;
        i += 1;
      }
      continue;
    }
    if (ch === '-' && source[i + 1] === '-') {
      const lineEnd = source.indexOf('\n', i);
      if (lineEnd < 0) break;
      i = lineEnd;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return { start, end: i + 1 };
    }
  }
  return null;
}

/**
 * 把文本转成单行合法 Lua 字符串字面量（正确转义反斜杠、换行与引号）。
 * @param {string} value
 * @returns {string}
 */
function toLuaStringLiteral(value) {
  const escaped = String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
  if (!escaped.includes("'")) return `'${escaped}'`;
  return `"${escaped.replace(/"/g, '\\"')}"`;
}

/**
 * 提取格式化占位符序列（`%s`、`%d`、`%%`）以便逐位校对。
 * @param {string} text
 * @returns {string[]}
 */
function extractPlaceholders(text) {
  return text.match(/%(?:s|d|%)/g) || [];
}

/**
 * 解析 Locales.lua 中 `local L = { ... }` 的纯字符串字面量词条（跳过 `TALENTS = TALENTS or ...`）。
 * @param {string} localesText
 * @returns {Record<string, string>}
 */
export function parseEnglishTable(localesText) {
  const range = findBraceRange(localesText, /\blocal\s+L\s*=\s*\{/);
  if (!range) {
    throw new Error('ForeverCharacterPanel/Locales.lua 里找不到 local L 基准词条表，上游结构可能已变更');
  }
  const block = localesText.slice(range.start, range.end);
  const table = {};
  const re = /^\s*([A-Z0-9_]+)\s*=\s*"((?:[^"\\]|\\.)*)"\s*,/gm;
  let m = re.exec(block);
  while (m) {
    table[m[1]] = m[2];
    m = re.exec(block);
  }
  return table;
}

/**
 * 为 Locales.lua 幂等注入 `if locale == "zhCN" then ... end` 分支，
 * 并严格校验 `enTable` 覆盖度与 `%s`/`%d`/`%%` 占位符一致性。
 * @param {string} localesText
 * @param {Record<string, string>} enTable
 * @returns {string}
 */
export function applyZhCnLocale(localesText, enTable) {
  const keys = Object.keys(enTable);
  if (keys.length === 0) {
    throw new Error('ForeverCharacterPanel/Locales.lua 的基准词条表为空，无法校验简中覆盖度');
  }

  const missing = keys.filter((key) => !(key in ZH_CN_STRINGS));
  if (missing.length > 0) {
    throw new Error(`ForeverCharacterPanel zhCN 词条缺少以下键：${missing.join(', ')}`);
  }

  for (const key of keys) {
    const expected = extractPlaceholders(enTable[key]);
    const actual = extractPlaceholders(ZH_CN_STRINGS[key]);
    if (expected.length !== actual.length || expected.some((tok, idx) => tok !== actual[idx])) {
      throw new Error(
        `zhCN 词条 ${key} 的占位符与原版不一致（原文 ${expected.join(', ') || '无'}，译文 ${actual.join(', ') || '无'}）`
      );
    }
  }

  const eol = localesText.includes('\r\n') ? '\r\n' : '\n';
  const lines = [
    BEGIN_ZHCN_LOCALE,
    '    if locale == "zhCN" then',
    '        L.TALENTS = TALENTS or "天赋"',
    ...Object.entries(ZH_CN_STRINGS).map(
      ([key, value]) => `        L.${key} = ${toLuaStringLiteral(value)}`
    ),
    '    end',
    END_ZHCN_LOCALE,
  ];
  const block = lines.join(eol);

  const markerRe = /[ \t]*-- BEGIN_ZHCN_LOCALE[\s\S]*?-- END_ZHCN_LOCALE/;
  if (markerRe.test(localesText)) {
    return localesText.replace(markerRe, block);
  }

  const applyAnchor = /\r?\nend\r?\n\r?\nns\.ApplyLocale\(GetLocale\(\)\)/;
  if (!applyAnchor.test(localesText)) {
    throw new Error('ForeverCharacterPanel/Locales.lua 里找不到 ns.ApplyLocale 结束锚点，上游结构可能已变更');
  }

  return localesText.replace(applyAnchor, (match) => `${eol}${block}${match}`);
}

/**
 * 解析 Data/Enchants.lua 上游表中的全部数字附魔 ID。
 * @param {string} enchantsText
 * @returns {number[]}
 */
export function parseEnchantIds(enchantsText) {
  const upstreamPart = enchantsText.split(BEGIN_ZHCN_ENCHANTS)[0];
  const range = findBraceRange(upstreamPart, /\bns\.Enchants\s*=\s*\{/);
  if (!range) {
    throw new Error('ForeverCharacterPanel/Data/Enchants.lua 里找不到 ns.Enchants 表，上游结构可能已变更');
  }
  const block = upstreamPart.slice(range.start, range.end);
  const ids = [];
  const re = /^\s*\[(\d+)\]\s*=\s*\{/gm;
  let m = re.exec(block);
  while (m) {
    ids.push(Number(m[1]));
    m = re.exec(block);
  }
  return ids;
}

/**
 * 在 Data/Enchants.lua 末尾幂等注入 `ns.EnchantsZH` 中文附魔表。
 * 若上游新增了尚未收录的附魔 ID，仅打印警告不阻断构建（运行时会走 TooltipEnchant 国服客户端提示）。
 * @param {string} enchantsText
 * @returns {{ text: string, enchantCount: number, missingEnchants: number[] }}
 */
export function patchEnchants(enchantsText) {
  const upstreamIds = parseEnchantIds(enchantsText);
  if (upstreamIds.length === 0) {
    throw new Error('ForeverCharacterPanel/Data/Enchants.lua 的 ns.Enchants 为空');
  }

  const missingEnchants = upstreamIds.filter((id) => !(id in ZH_CN_ENCHANTS));
  if (missingEnchants.length > 0) {
    console.warn(
      `[Warn] ForeverCharacterPanel Data/Enchants.lua 存在 ${missingEnchants.length} 个未收录附魔 ID（将回退国服客户端实时提示）：${missingEnchants.join(', ')}`
    );
  }

  const eol = enchantsText.includes('\r\n') ? '\r\n' : '\n';
  const base = enchantsText
    .replace(new RegExp(`(?:\\r?\\n)*${BEGIN_ZHCN_ENCHANTS}[\\s\\S]*?${END_ZHCN_ENCHANTS}\\s*$`), '')
    .replace(/\s+$/, '');

  const entries = Object.keys(ZH_CN_ENCHANTS)
    .map(Number)
    .sort((a, b) => a - b)
    .map((id) => {
      const [shortZh, fullZh] = ZH_CN_ENCHANTS[id];
      return `    [${id}] = { ${toLuaStringLiteral(shortZh)}, ${toLuaStringLiteral(fullZh)} },`;
    });

  const block = [
    BEGIN_ZHCN_ENCHANTS,
    'ns.EnchantsZH = {',
    ...entries,
    '}',
    END_ZHCN_ENCHANTS,
  ].join(eol);

  return {
    text: `${base}${eol}${eol}${block}${eol}`,
    enchantCount: upstreamIds.length,
    missingEnchants,
  };
}

/**
 * 为 Core.lua 幂等注入 `ns.ZH` 与 `ns.EnchantText` 中文优先查表（未命中时回退 TooltipEnchant）。
 * @param {string} coreText
 * @returns {string}
 */
export function patchCore(coreText) {
  const eol = coreText.includes('\r\n') ? '\r\n' : '\n';
  let out = coreText;

  const flagBlock = [BEGIN_ZHCN_LOCALE_FLAG, 'ns.ZH = GetLocale() == "zhCN"', END_ZHCN_LOCALE_FLAG].join(eol);
  const flagMarkerRe = new RegExp(`${BEGIN_ZHCN_LOCALE_FLAG}[\\s\\S]*?${END_ZHCN_LOCALE_FLAG}`);
  if (flagMarkerRe.test(out)) {
    out = out.replace(flagMarkerRe, flagBlock);
  } else {
    const frLineRe = /^ns\.FR\s*=\s*GetLocale\(\)\s*==\s*"frFR"[^\r\n]*/m;
    if (!frLineRe.test(out)) {
      throw new Error('ForeverCharacterPanel/Core.lua 里找不到 ns.FR 锚点，上游结构可能已变更');
    }
    out = out.replace(frLineRe, (line) => `${line}${eol}${flagBlock}`);
  }

  const hookBlock = [
    BEGIN_ZHCN_ENCHANT_HOOK,
    '    if ns.ZH then',
    '        local zh = ns.EnchantsZH and ns.EnchantsZH[id]',
    '        if zh then return zh[1], zh[2] end',
    '        local text = TooltipEnchant(unit, slot, link)',
    '        if text then return text, text end',
    '    end',
    END_ZHCN_ENCHANT_HOOK,
  ].join(eol);

  const hookMarkerRe = new RegExp(`[ \\t]*${BEGIN_ZHCN_ENCHANT_HOOK.trim()}[\\s\\S]*?${END_ZHCN_ENCHANT_HOOK.trim()}`);
  if (hookMarkerRe.test(out)) {
    out = out.replace(hookMarkerRe, hookBlock);
  } else {
    const fnAnchorRe = /(function\s+ns\.EnchantText\s*\(\s*id\s*,\s*unit\s*,\s*slot\s*,\s*link\s*\)\r?\n)/;
    if (!fnAnchorRe.test(out)) {
      throw new Error('ForeverCharacterPanel/Core.lua 里找不到 ns.EnchantText 锚点，上游结构可能已变更');
    }
    out = out.replace(fnAnchorRe, `$1${hookBlock}${eol}`);
  }

  return out;
}

/**
 * 修复 Fonts.lua：把游戏自带的拉丁字体 Friz Quadrata 与 Arial Narrow 一并标记为仅支持拉丁字符，
 * 让中文客户端玩家无论在设置里切换哪种内置字体都能自动回退至 `STANDARD_TEXT_FONT`。
 * @param {string} fontsText
 * @returns {string}
 */
export function patchFonts(fontsText) {
  const eol = fontsText.includes('\r\n') ? '\r\n' : '\n';
  const fixBlock = [
    BEGIN_ZHCN_FONT_FIX,
    '    return path, path == regular or path == bold or path == "Fonts\\\\FRIZQT__.TTF" or path == "Fonts\\\\ARIALN.TTF"',
    END_ZHCN_FONT_FIX,
  ].join(eol);

  const markerRe = new RegExp(`[ \\t]*${BEGIN_ZHCN_FONT_FIX.trim()}[\\s\\S]*?${END_ZHCN_FONT_FIX.trim()}`);
  if (markerRe.test(fontsText)) {
    return fontsText.replace(markerRe, fixBlock);
  }

  const returnRe = /[ \t]*return path, path == regular or path == bold[^\r\n]*/;
  if (!returnRe.test(fontsText)) {
    throw new Error('ForeverCharacterPanel/Fonts.lua 里找不到 ns.ResolveFont 返回语句，上游结构可能已变更');
  }
  return fontsText.replace(returnRe, fixBlock);
}

/** TOC 里要补写的中文元数据 */
const TOC_ZHCN_TITLE = '|cffe6cc80[界面]|r ForeverCharacterPanel (角色面板与装备属性增强)';
const TOC_ZHCN_NOTES =
  '正式服风格角色面板与观察增强：按职业精选属性汇总与抗性分区、装备栏旁显示装等/附魔及60级缺附魔红字提醒（适配无限服项链/副手附魔规则）、装分(GS)与鼠标提示预览、观察他人天赋树（/fcp 打开设置）。';

/**
 * 为 ForeverCharacterPanel.toc 幂等补齐 `Title-zhCN` / `Notes-zhCN`（保留原有换行风格）。
 * @param {string} tocText
 * @returns {string}
 */
export function patchToc(tocText) {
  const eol = tocText.includes('\r\n') ? '\r\n' : '\n';
  const lines = tocText.split(/\r?\n/);

  const hasTitleZh = lines.some((l) => /^##\s*Title-zhCN\s*:/i.test(l));
  const hasNotesZh = lines.some((l) => /^##\s*Notes-zhCN\s*:/i.test(l));
  let titleWritten = false;
  let notesWritten = false;

  const out = [];
  for (const line of lines) {
    const isTitleZh = /^##\s*Title-zhCN\s*:/i.test(line);
    const isNotesZh = /^##\s*Notes-zhCN\s*:/i.test(line);

    if (isTitleZh || isNotesZh) {
      if (isTitleZh && !titleWritten) {
        out.push(`## Title-zhCN: ${TOC_ZHCN_TITLE}`);
        titleWritten = true;
      }
      if (isNotesZh && !notesWritten) {
        out.push(`## Notes-zhCN: ${TOC_ZHCN_NOTES}`);
        notesWritten = true;
      }
      continue;
    }

    out.push(line);
    if (/^##\s*Title\s*:/i.test(line) && !hasTitleZh && !titleWritten) {
      out.push(`## Title-zhCN: ${TOC_ZHCN_TITLE}`);
      titleWritten = true;
    }
    if (/^##\s*Notes\s*:/i.test(line) && !hasNotesZh && !notesWritten) {
      out.push(`## Notes-zhCN: ${TOC_ZHCN_NOTES}`);
      notesWritten = true;
    }
  }

  return out.join(eol);
}

/**
 * 对 ForeverCharacterPanel 压缩包注入完整简体中文与兼容性修复。
 * @param {import('jszip')} zip
 * @returns {Promise<{ tocVersion: string | null, localeKeys: number, enchantCount: number, missingEnchants: number[] }>}
 */
export async function patchForeverCharacterPanel(zip) {
  for (const required of FOREVER_CHARACTER_PANEL_REQUIRED_FILES) {
    if (!zip.file(required)) {
      throw new Error(`ForeverCharacterPanel 压缩包缺少 ${required}`);
    }
  }

  const localesPath = `${ADDON_DIR}/Locales.lua`;
  const localesText = await zip.file(localesPath).async('string');
  const enTable = parseEnglishTable(localesText);
  const localeKeys = Object.keys(enTable).length;
  console.log(`Injecting full zhCN localization for ForeverCharacterPanel (${localeKeys} UI keys)...`);
  zip.file(localesPath, applyZhCnLocale(localesText, enTable));

  const enchantsPath = `${ADDON_DIR}/Data/Enchants.lua`;
  const enchantsResult = patchEnchants(await zip.file(enchantsPath).async('string'));
  zip.file(enchantsPath, enchantsResult.text);

  const corePath = `${ADDON_DIR}/Core.lua`;
  zip.file(corePath, patchCore(await zip.file(corePath).async('string')));

  const fontsPath = `${ADDON_DIR}/Fonts.lua`;
  zip.file(fontsPath, patchFonts(await zip.file(fontsPath).async('string')));

  const tocPath = `${ADDON_DIR}/${ADDON_DIR}.toc`;
  const patchedToc = patchToc(await zip.file(tocPath).async('string'));
  zip.file(tocPath, patchedToc);

  // 确认 TOC 引用的全部 .lua 文件都存在于包内（注意把 Windows 反斜杠转换为 POSIX 正斜杠）
  for (const line of patchedToc.split(/\r?\n/)) {
    const rel = line.trim();
    if (!rel || rel.startsWith('#') || !/\.lua$/i.test(rel)) continue;
    const resolved = `${ADDON_DIR}/${rel.replace(/\\/g, '/')}`;
    if (!zip.file(resolved)) {
      throw new Error(`${tocPath} 引用了包内不存在的文件：${rel}`);
    }
  }

  const versionMatch = patchedToc.match(/^##\s*Version:\s*(.+?)\s*$/m);
  return {
    tocVersion: versionMatch ? versionMatch[1] : null,
    localeKeys,
    enchantCount: enchantsResult.enchantCount,
    missingEnchants: enchantsResult.missingEnchants,
  };
}
