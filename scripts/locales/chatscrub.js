/**
 * 为 ChatScrub（无限服公共频道刷屏过滤）注入简体中文界面与 TOC 元数据。
 *
 * 上游：Sharpened-Banana/ChatScrub（CurseForge 1760465，MIT）。
 * - 目录结构 `ChatScrub/`，`## Interface: 120105, 120107, 16001` 已原生适配无限服；
 * - 界面文案在 ChatScrub/Locales.lua，以英文原文为键，T.deDE / T.frFR / T.esES 覆盖；
 * - 选项页、日志窗口与菜单（共 60 条）补一份 T.zhCN；斜杠命令回复上游保持英文。
 *
 * 上游默认已开启垃圾广告规则与同一玩家同频道 5 分钟重复过滤。
 * 我们额外增加「屏蔽 1 级小号发言」（默认开启），等级取自
 * GetPlayerInfoByGUID(guid) 的第 8 个返回值（Forever 1.60.1 已返回该字段）。
 */

export const ADDON_DIR = 'ChatScrub';

export const REQUIRED_FILES = [
  `${ADDON_DIR}/${ADDON_DIR}.toc`,
  `${ADDON_DIR}/Locales.lua`,
  `${ADDON_DIR}/Core.lua`,
  `${ADDON_DIR}/Rules.lua`,
  `${ADDON_DIR}/Repeats.lua`,
  `${ADDON_DIR}/Options.lua`,
];

const LOCALES_ANCHOR = 'T.esMX = T.esES';
const CORE_ANCHOR_HEAD = '    minimap = {},';
const CORE_ANCHOR_TAIL = '-- Switches, which a character can keep its own copy of (/scrub char on).';
const CORE_MARKER = '-- zhCN default keywords (added by wow-addon-web)';

/**
 * 中文客户端首次创建存档时附带的常见中文广告词（仍可在面板里逐条移除）。
 * 都是服务器广告里才会成串出现的高置信度短语；不使用「附魔」「金币」这类会误伤正常交易的短词。
 */
export const ZH_CN_DEFAULT_KEYWORDS = [
  '代练',
  '代打',
  '带刷',
  '躺尸',
  '包毕业',
  '工作室',
  '帮开箱',
  '收各种箱',
  '人在秒收',
  '打工已满',
  '打工到位',
  '出租自己',
];

/**
 * ChatScrub/Locales.lua 的 57 条界面文案（选项页 / 日志窗口 / 菜单）。
 * 键必须是上游的英文原文；%d 等占位符的顺序必须与英文一致。
 */
export const ZH_CN_TRANSLATIONS = {
  '%d-%d of %d, newest first. Scroll for more.': '%d-%d / 共 %d 条，最新在前。滚动查看更多。',
  '(hidden line)': '（已隐藏消息）',
  '(off)': '（关）',
  'A line is hidden when it matches any of these:': '消息命中以下任意规则时会被隐藏：',
  'After %d spam hits from the same player, everything they say is hidden until you log out. Change the number with /scrub autoblock <hits>.':
    '同一玩家累计命中 %d 次垃圾广告规则后，其所有发言都会被隐藏，直到退出登录。可用 /scrub autoblock <次数> 修改次数。',
  Allow: '允许',
  'Also catches look-alike spellings like g0ld, c4rry and g o l d.':
    '也能识别 g0ld、c4rry、g o l d 这类形近写法。',
  'Auto-block repeat spammers for the session': '本次登录期间自动屏蔽反复刷屏者',
  'Block (hide everything they say)': '屏蔽（隐藏其所有发言）',
  'Blocked players (everything they say is hidden):': '已屏蔽玩家（其所有发言都会被隐藏）：',
  "Blocked so far: %d   Repeats hidden: %d   Blocked players' lines: %d":
    '已隐藏：%d   重复消息隐藏：%d   已屏蔽玩家消息：%d',
  'Built-in spam rules': '内置垃圾广告规则',
  'Change the time with /scrub repeats <minutes>.': '可用 /scrub repeats <分钟> 调整时间。',
  'Chat bubbles': '聊天气泡',
  'ChatScrub: hidden lines': 'ChatScrub：已隐藏消息',
  'Clear log': '清空日志',
  Close: '关闭',
  'Covers channels, say, yell and emotes, not whispers. Repeats are counted but not added to the log.':
    '适用于频道、说话、大喊与表情，不含密语。重复消息只计数，不记入日志。',
  'Each built-in rule can be turned on or off. The number is how many lines it has hidden. Guild recruitment is off unless you turn it on.':
    '每条内置规则都可单独开关，数字表示它已隐藏的消息数。公会招募规则默认关闭，需手动开启。',
  'Export lists': '导出名单',
  Extras: '其他',
  'Filter chat': '过滤聊天',
  'Give this character its own switches': '此角色使用独立开关',
  "Hide other players' loot messages": '隐藏其他玩家的拾取消息',
  'Hide repeated lines': '隐藏重复消息',
  'Hide level 1 characters': '屏蔽 1 级小号发言',
  "Hides messages from characters whose level is 1. The level is read from the client's player info for the sender's GUID; a sender whose level cannot be read is shown unchanged.":
    '隐藏等级为 1 的角色的发言。等级取自客户端按发送者 GUID 返回的玩家信息；读不到等级时原样显示。',
  'Hide the chat bubbles of hidden say/yell lines': '隐藏已屏蔽的说话/大喊气泡',
  'Hides a line when the same player already said the same thing in the same channel within the last %d minutes. They show again once that time has passed.':
    '同一玩家在 %d 分钟内在同一频道重复发送相同内容时只显示第一条；超过时限后会再次显示。',
  'Hides public chat (channels, say, yell, whispers, emotes) that matches your keywords or looks like gold/boost spam. Friends, guildmates and group chat are never hidden.':
    '隐藏命中你的关键词或看似金币/代打广告的聊天（频道、说话、大喊、密语、表情）。好友、公会成员和队伍聊天绝不会被隐藏。',
  'Import lists': '导入名单',
  Import: '导入',
  'Keywords, one per line (not case-sensitive; matches anywhere in the line; * is a wildcard):':
    '关键词，每行一个（不区分大小写；匹配整行任意位置；* 为通配符）：',
  'Never hide lines containing:': '永不隐藏包含以下文本的消息：',
  'Never hide these players:': '永不隐藏这些玩家：',
  'Never hide this player': '永不隐藏此玩家',
  'Nothing in the log.': '日志为空。',
  'One entry per line. A name without a realm matches that name on any realm. Notes and end dates are set with /scrub block and /scrub allow, and kept when you edit here.':
    '每行一项。不带服务器后缀的名字会匹配所有服务器的同名玩家。备注与到期时间请用 /scrub block 和 /scrub allow 设置，在此编辑时会保留。',
  'Open blocked log': '打开拦截日志',
  'Paste a ChatScrub export with Ctrl+V, then click Import. Entries are added to your lists; nothing is removed.':
    '按 Ctrl+V 粘贴 ChatScrub 导出的内容，然后点「导入」。条目只会添加到名单，不会删除已有内容。',
  'Play a sound for watch words': '关注词出现时播放声音',
  'Players and phrases': '玩家与短语',
  Players: '玩家',
  'Press Ctrl+C to copy. Keywords, watch words, allowed phrases and player lists are included.':
    '按 Ctrl+C 复制，包含关键词、关注词、允许短语和玩家名单。',
  'Remove raid target icons from public chat': '移除公共聊天中的团队标记图标',
  Rules: '规则',
  Save: '保存',
  'Search by player, channel, text or rule': '按玩家、频道、文本或规则搜索',
  'Show prints the line in chat. Allow stops hiding this player.':
    '「显示」会将该消息重新输出到聊天框；「允许」会停止隐藏此玩家。',
  Show: '显示',
  'Smaller clean-ups for public chat.': '公共聊天的其他小型清理。',
  'The checkboxes on these pages apply to this character only. Keywords and player lists stay shared across the account.':
    '这些页面上的复选框仅对当前角色生效；关键词和玩家名单仍为账号共享。',
  'Turn single rules on or off on the Rules page. Check a line with /scrub test <text>.':
    '在「规则」页单独开关每条规则。可用 /scrub test <文本> 测试一条消息。',
  Unblock: '取消屏蔽',
  'Undo edits': '撤销修改',
  'Use built-in gold/boost spam rules': '使用内置金币/代练广告规则',
  'Watch words (highlight the line and play a sound):': '关注词（高亮消息并播放声音）：',
  "Works in the open world. Inside dungeons and raids the game doesn't let addons touch chat bubbles.":
    '仅在野外生效。在地下城和团队副本中，游戏不允许插件改动聊天气泡。',
  'level 1 character': '1 级角色',
  'saved.': '已保存。',
};

function luaString(value) {
  // JSON 字符串字面量与 Lua 5.1 的短字符串语法兼容（保留中文原文，转义引号/换行）。
  return JSON.stringify(value);
}

function buildZhCnTable() {
  const lines = ['T.zhCN = {'];
  for (const [source, translated] of Object.entries(ZH_CN_TRANSLATIONS)) {
    lines.push(`    [${luaString(source)}] = ${luaString(translated)},`);
  }
  lines.push('}', '');
  return lines.join('\n');
}

function patchLocales(source) {
  if (source.includes('T.zhCN')) return source;
  if (!source.includes(LOCALES_ANCHOR)) {
    throw new Error('ChatScrub Locales.lua 缺少 T.esMX 锚点，无法安全注入 zhCN 文案');
  }
  return source.replace(LOCALES_ANCHOR, `${LOCALES_ANCHOR}\n\n${buildZhCnTable()}`);
}

function patchCore(source) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  let out = source.replace(/\r\n/g, '\n');

  if (!out.includes(CORE_MARKER)) {
    const anchor = `${CORE_ANCHOR_HEAD}\n}\n\n${CORE_ANCHOR_TAIL}`;
    if (!out.includes(anchor)) {
      throw new Error('ChatScrub Core.lua 缺少 DEFAULTS 锚点，无法注入中文默认关键词');
    }
    const words = ZH_CN_DEFAULT_KEYWORDS.map(word => `"${word}"`).join(', ');
    const block = [
      CORE_MARKER,
      '-- Only Chinese clients get these; every entry can be removed in the options window.',
      'do',
      '    local locale = type(GetLocale) == "function" and GetLocale() or nil',
      '    if locale == "zhCN" or locale == "zhTW" then',
      '        local list = DEFAULTS.keywords',
      `        for _, word in ipairs({ ${words} }) do`,
      '            list[#list + 1] = word',
      '        end',
      '    end',
      'end',
    ].join('\n');
    out = out.replace(anchor, `${CORE_ANCHOR_HEAD}\n}\n\n${block}\n\n${CORE_ANCHOR_TAIL}`);
  }

  // --- 「屏蔽 1 级小号发言」（wow-addon-web 新增功能） ---
  if (!out.includes('    hideLevelOne = true,')) {
    const anchor = '    enabled = true,\n    spamRules = true,\n    rules = {},';
    if (!out.includes(anchor)) {
      throw new Error('ChatScrub Core.lua 缺少 SETTINGS 锚点，无法加入 hideLevelOne 开关');
    }
    out = out.replace(
      anchor,
      '    enabled = true,\n    spamRules = true,\n    hideLevelOne = true,\n    rules = {},'
    );
  }

  if (!out.includes('local function isLevelOne(guid)')) {
    const decideAnchor = 'local function decide(event, msg, author, channelName, guid)\n';
    if (!out.includes(decideAnchor)) {
      throw new Error('ChatScrub Core.lua 缺少 decide 锚点，无法接入 1 级小号过滤');
    }
    const helper = [
      '-- 1级小号发言过滤（wow-addon-web 新增）。Forever 1.60.1 的',
      '-- GetPlayerInfoByGUID 第 8 个返回值是角色等级；查不到就放行。',
      'local function isLevelOne(guid)',
      '    if type(guid) ~= "string" or guid == "" or type(GetPlayerInfoByGUID) ~= "function" then',
      '        return false',
      '    end',
      '    local ok, level = pcall(function()',
      '        local _, _, _, _, _, _, _, value = GetPlayerInfoByGUID(guid)',
      '        return value',
      '    end)',
      '    if not ok or type(level) ~= "number" or level ~= level then',
      '        return false',
      '    end',
      '    if issecretvalue and issecretvalue(level) then',
      '        return false',
      '    end',
      '    return level == 1',
      'end',
      '',
      '',
    ].join('\n');
    out = out.replace(decideAnchor, helper + decideAnchor);
  }

  if (!out.includes('if s.hideLevelOne and isLevelOne(guid) then')) {
    const anchor =
      '    if not allowed then\n        local where = event == "CHAT_MSG_CHANNEL" and channelName or event\n';
    if (!out.includes(anchor)) {
      throw new Error('ChatScrub Core.lua 缺少 decide 白名单分支锚点，无法接入 1 级小号过滤');
    }
    out = out.replace(
      anchor,
      [
        '    if not allowed then',
        '        if s.hideLevelOne and isLevelOne(guid) then',
        '            db.blocked = db.blocked + 1',
        '            db.levelOneHidden = (db.levelOneHidden or 0) + 1',
        '            addToLog(event, author, channelName, msg, ns.L["level 1 character"])',
        '            return true',
        '        end',
        '        local where = event == "CHAT_MSG_CHANNEL" and channelName or event',
        '',
      ].join('\n')
    );
  }

  if (!out.includes('commands.lowlevel =')) {
    const helpAnchor = '    "/scrub spam on|off, /scrub on|off, /scrub repeats on|off|<minutes>",\n';
    const commandAnchor = 'commands.spam = function(rest) toggle("spamRules", rest, "spam rules") end\n';
    if (!out.includes(helpAnchor) || !out.includes(commandAnchor)) {
      throw new Error('ChatScrub Core.lua 缺少 HELP / commands 锚点，无法加入 /scrub lowlevel 开关');
    }
    out = out.replace(
      helpAnchor,
      helpAnchor + '    "/scrub lowlevel on|off - hide messages from level 1 characters",\n'
    );
    out = out.replace(
      commandAnchor,
      commandAnchor +
        'commands.lowlevel = function(rest) toggle("hideLevelOne", rest, "level 1 character filter") end\n'
    );
  }

  return eol === '\r\n' ? out.replace(/\n/g, '\r\n') : out;
}

function patchOptions(source) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  let out = source.replace(/\r\n/g, '\n');

  if (!out.includes('s().hideLevelOne')) {
    const anchor =
      '    ns.Widgets.spamBox, ns.Widgets.repeatBox = spamBox, repeatBox\n\n    local keywords = listBox(panel,';
    const keywordsAnchor =
      '    keywords:SetPoint("TOPLEFT", repeatBox, "BOTTOMLEFT", 0, -14)\n';
    if (!out.includes(anchor) || !out.includes(keywordsAnchor)) {
      throw new Error('ChatScrub Options.lua 缺少主页面锚点，无法加入「屏蔽 1 级小号发言」开关');
    }
    out = out.replace(
      anchor,
      [
        '    ns.Widgets.spamBox, ns.Widgets.repeatBox = spamBox, repeatBox',
        '',
        '    local levelOneBox = checkbox(panel, L["Hide level 1 characters"], repeatBox,',
        '        function() return s().hideLevelOne end, function(v) s().hideLevelOne = v end,',
        '        simpleTooltip(L["Hide level 1 characters"],',
        '            L["Hides messages from characters whose level is 1. The level is read from the client\'s player info for the sender\'s GUID; a sender whose level cannot be read is shown unchanged."]))',
        '    ns.Widgets.levelOneBox = levelOneBox',
        '',
        '    local keywords = listBox(panel,',
      ].join('\n')
    );
    out = out.replace(
      keywordsAnchor,
      '    keywords:SetPoint("TOPLEFT", levelOneBox, "BOTTOMLEFT", 0, -14)\n'
    );
  }

  return eol === '\r\n' ? out.replace(/\n/g, '\r\n') : out;
}

const TOC_ZHCN_TITLE = '|cff00ff00[聊天]|r ChatScrub (聊天刷屏过滤)';
const TOC_ZHCN_NOTES =
  '开箱即用的公共频道防刷屏插件：默认过滤同一玩家同频道的重复发言、屏蔽 1 级小号发言，并内置金币/代练广告规则（中文客户端另附 12 条常见中文广告词），支持自定义关键词、白名单和拦截日志（/scrub 查看命令，/scrub options 打开设置）。';

function patchToc(toc) {
  if (!/^##\s*Interface:.*\b16001\b/m.test(toc)) {
    throw new Error('ChatScrub.toc 的 Interface 未包含无限服的 16001');
  }
  if (!/^##\s*X-License:\s*MIT\s*$/m.test(toc)) {
    throw new Error('ChatScrub.toc 缺少 X-License: MIT');
  }
  const eol = toc.includes('\r\n') ? '\r\n' : '\n';
  if (!/^##\s*Title-zhCN:/m.test(toc)) {
    toc = toc.replace(/^(##\s*Title:.*)$/m, `$1${eol}## Title-zhCN: ${TOC_ZHCN_TITLE}`);
  }
  if (!/^##\s*Notes-zhCN:/m.test(toc)) {
    toc = toc.replace(/^(##\s*Notes:.*)$/m, `$1${eol}## Notes-zhCN: ${TOC_ZHCN_NOTES}`);
  }
  return toc;
}

/**
 * 给 ChatScrub 的发行 ZIP 注入简体中文。幂等：重复调用不会重复插入文案。
 * @param {import('jszip')} zip
 */
export async function patchChatScrub(zip) {
  for (const path of REQUIRED_FILES) {
    if (!zip.file(path)) {
      throw new Error(`ChatScrub ZIP 缺少 ${path}`);
    }
  }

  const tocPath = `${ADDON_DIR}/${ADDON_DIR}.toc`;
  const localesPath = `${ADDON_DIR}/Locales.lua`;
  const corePath = `${ADDON_DIR}/Core.lua`;
  const optionsPath = `${ADDON_DIR}/Options.lua`;
  const toc = await zip.file(tocPath).async('string');
  const locales = await zip.file(localesPath).async('string');
  const core = await zip.file(corePath).async('string');
  const options = await zip.file(optionsPath).async('string');

  zip.file(tocPath, patchToc(toc));
  zip.file(localesPath, patchLocales(locales));
  zip.file(corePath, patchCore(core));
  zip.file(optionsPath, patchOptions(options));
}
