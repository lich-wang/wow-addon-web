/**
 * 为 Forever ChatGuard 插件注入简体中文元数据与全量 zhCN 本地化文件
 * @param {import('jszip')} zip - Forever ChatGuard 插件压缩包
 */
export async function patchForeverChatGuard(zip) {
  const tocPath = 'ForeverChatGuard/ForeverChatGuard.toc';
  const enUsPath = 'ForeverChatGuard/Locale/enUS.lua';

  const tocFile = zip.file(tocPath);
  if (!tocFile) {
    throw new Error(`ForeverChatGuard ZIP 缺少 ${tocPath}`);
  }
  if (!zip.file(enUsPath)) {
    throw new Error(`ForeverChatGuard ZIP 缺少 ${enUsPath}`);
  }

  // 1. 注入 Locale/zhCN.lua（UTF-8 无 BOM），结构与上游 Locale/itIT.lua 保持一致，
  //    并严格保留与 enUS.lua 相同的 %s / %d 占位符顺序（标准 Lua 5.1 string.format 不支持 %1$s）。
  const zhCnLua = `-- Simplified Chinese overrides. Missing keys fall back to English (Locale/enUS.lua).
local _, ns = ...

local locale = type(GetLocale) == "function" and GetLocale() or ns.forceLocale
if locale ~= "zhCN" and locale ~= "zhTW" then
  return
end

local base = ns.LocaleBase
local T = {
  ADDON_TITLE = "Forever ChatGuard (公共频道防刷屏)",
  ON = "开启",
  OFF = "关闭",
  YES = "是",
  NO = "否",
  NONE = "无",

  MODE_OBSERVE = "观察",
  MODE_FILTER = "过滤",
  MODE_OBSERVE_HELP = "观察模式：不隐藏任何消息，仅将命中规则的消息记录到会话隔离区。",
  MODE_FILTER_HELP = "过滤模式：隐藏命中规则的消息，并保留在当前会话隔离区中以供回溯。",

  REASON_PASS = "未命中任何规则",
  REASON_DISABLED = "ChatGuard 已停用",
  REASON_OUT_OF_SCOPE = "未勾选该频道或事件",
  REASON_SELF = "你自己的消息",
  REASON_ALLOWLIST = "发送者在你的白名单中",
  REASON_BLOCKLIST = "发送者在你的本地黑名单中",
  REASON_CUSTOM_TERM = "匹配自定义关键词 \\"%s\\"",
  REASON_DUPLICATE = "同一作者在 %d 秒内于当前频道重复发送相同内容",
  REASON_DUPLICATE_CHANNELS = "同一作者在 %d 秒内于受监控频道中重复发送相同内容",
  REASON_FLOOD = "作者在当前频道发送超过 %d 条消息（%d 秒内）",
  REASON_INVALID_INPUT = "消息无法解析，已原样显示",
  REASON_ENGINE_ERROR = "内部处理异常，消息已原样显示",

  STATUS_HEADER = "当前状态",
  STATUS_LINE = "启用：%s - 模式：%s - 兼容性：%s",
  STATUS_CHANNELS = "已选频道：%s",
  STATUS_COUNTERS = "已检测 %d - 已放行 %d - 已隐藏 %d - 拟隐藏 %d",
  STATUS_DIAGNOSTICS = "超长 %d - 不可读 %d - 引擎异常 %d - 命中缓存 %d",
  STATUS_STATEFUL_OFF = "重复与连发规则不可用：当前客户端未提供有效的消息 ID。",
  STATUS_BREAKER = "检测到连续内部异常，已暂停过滤。输入 /fcg on 恢复。",
  STATUS_FUTURE_SCHEMA = "检测到由更新版本 ChatGuard 保存的配置，插件已保持停用以免覆盖配置。",
  STATUS_CORRUPT = "部分已保存的配置无效，已重置为安全默认值。",
  STATUS_NO_FILTER_API = "当前客户端未提供受支持的聊天过滤接口，聊天保持原样且已停用过滤。",
  STATUS_FILTER_NEEDS_CAPABILITY = "过滤模式需要当前客户端已验证的聊天过滤能力；暂保持在观察模式。",
  STATUS_NO_CHANNELS = "尚未选择任何频道：ChatGuard 暂不分析消息。请使用 /fcg channel list 选择频道。",
  STATUS_CONFLICT = "%s 同时存在于白名单与黑名单中，白名单优先生效。请移除其中一条以消除冲突。",

  COMPAT_VERIFIED = "已验证",
  COMPAT_UNVERIFIED = "集成未验证",
  COMPAT_UNAVAILABLE = "不可用",

  HELP_HEADER = "命令列表：",
  HELP_LINES = {
    "/fcg status - 查看状态、模式与兼容性",
    "/fcg on / off - 立即启用或停用插件",
    "/fcg observe / filter - 切换观察或过滤模式",
    "/fcg config - 打开设置面板",
    "/fcg quarantine - 列出已拦截或观察到的消息",
    "/fcg show <n> - 查看隔离区第 n 条消息的完整文本",
    "/fcg allowentry <n> - 将隔离区第 n 条消息的作者加入白名单",
    "/fcg clear - 清空隔离区",
    "/fcg channel list / add <编号或名称> / remove <编号或名称> - 选择受监控频道",
    "/fcg term add/remove/preview/on/off <文本> - 管理自定义关键词",
    "/fcg allow/block/unallow/unblock <角色名-服务器> - 管理作者白/黑名单",
    "/fcg dup on/off/<5-120>  /fcg flood on/off/<秒数> <条数>",
    "/fcg dup channels on/off - 跨所有受监控频道检测重复刷屏",
    "/fcg reset - 恢复默认设置（需二次确认）",
  },
  TERM_NOTE = "关键词按字面匹配，英文字母不区分大小写；较短的词也会匹配更长单词中的片段。",
  TERM_ADDED = "已添加关键词：%s",
  TERMS_INACTIVE = "自定义关键词尚未启用；预览确认后可输入 /fcg term on 开启。",
  TERM_REMOVED = "已移除关键词：%s",
  TERM_PREVIEW = "关键词 \\"%s\\" 预览：将命中 %d / %d 条最近隔离或观察记录。",
  TERMS_ON = "已开启自定义关键词过滤。",
  TERMS_OFF = "已关闭自定义关键词过滤。",
  LIST_ADDED = "已将 %s 加入%s。",
  LIST_REMOVED = "已将 %s 移出%s。",
  LIST_ALLOW = "白名单",
  LIST_BLOCK = "黑名单",
  CHANNEL_LIST_HEADER = "本次会话已见频道（编号：名称 [已选]）：",
  CHANNEL_NONE_SEEN = "暂未监测到公共频道消息。请加入频道或等待发言后再试。",
  CHANNEL_SELECTED = "已勾选频道：%s",
  CHANNEL_UNSELECTED = "已取消频道：%s",
  CHANNEL_SAY = "说",
  CHANNEL_YELL = "大喊",
  ENABLED_MSG = "ChatGuard 已启用（%s模式）。",
  DISABLED_MSG = "ChatGuard 已停用：所有新消息将原样显示。",
  MODE_MSG = "当前模式：%s。",
  DUP_MSG = "重复刷屏过滤：%s，时间窗口 %d 秒。",
  DUP_CHANNELS_ON = "已开启跨频道重复检测：首次发言正常显示，随后粘贴到其他受监控频道的相同内容也会被拦截。",
  DUP_CHANNELS_OFF = "重复检测仅在各自频道内独立计算（默认）。",
  FLOOD_MSG = "连发限制：%s，超过 %d 条消息（%d 秒内）。",
  QUARANTINE_EMPTY = "隔离区为空。",
  QUARANTINE_HEADER = "隔离区记录（最新优先）：",
  QUARANTINE_HIDDEN = "已隐藏",
  QUARANTINE_WOULD = "拟隐藏",
  QUARANTINE_CLEARED = "隔离区已清空。",
  QUARANTINE_ENTRY_MISSING = "未找到编号为 %s 的隔离记录。",
  RESET_CONFIRM = "该操作将清除所有偏好设置、关键词与作者名单。输入 /fcg reset confirm 确认重置。",
  RESET_DONE = "已恢复默认设置（观察模式，未勾选任何频道）。",
  INVALID_VALUE = "无效参数：%s",
  UNKNOWN_COMMAND = "未知命令。输入 /fcg help 查看帮助",

  ERR_TERM_EMPTY = "关键词不能为空",
  ERR_TERM_TOO_LONG = "关键词长度不能超过 %d 字节",
  ERR_TERM_LIMIT = "已达到 %d 条规则上限",
  ERR_TERM_DUPLICATE = "该关键词已存在",
  ERR_NAME_INVALID = "请输入 角色名 或 角色名-服务器",
  ERR_RANGE = "允许范围为 %d-%d",

  TESTSELF_ON = "测试模式已开启：你自己的发言也将参与规则判定（仅限本次会话）。输入 /fcg testself off 退出。",
  TESTSELF_OFF = "测试模式已关闭：你自己的发言将始终放行。",
  PANEL_RULES = "过滤规则",
  PANEL_MY_TERMS = "自定义关键词",
  PANEL_CHANNELS = "监控频道",
  PANEL_CHANNELS_EMPTY = "暂未监测到公共频道。当前会话收到该频道第一条消息后将自动显示在此处。",
  PANEL_AUTHORS_LINE = "始终显示：%s · 始终隐藏：%s。可通过 /fcg allow 与 /fcg block 编辑。",
  QUARANTINE_PAGE = "第 %d-%d 条 / 共 %d 条",
  QUARANTINE_SUBTITLE = "本次会话共 %d 条记录 · 所有消息均不会重发",
  QUARANTINE_TAG_HIDDEN = "已隐藏",
  QUARANTINE_TAG_WOULD = "拟隐藏",
  PANEL_STATE_OFF = "已停用：所有消息原样显示",
  PANEL_STATE_NO_CHANNELS = "未选择频道：暂不检测任何消息",
  PANEL_STATE_FILTER = "正在过滤 %d 个频道",
  PANEL_STATE_FILTER_ONE = "正在过滤 1 个频道",
  PANEL_STATE_OBSERVE = "正在观察 %d 个频道：暂不隐藏消息",
  PANEL_STATE_OBSERVE_ONE = "正在观察 1 个频道：暂不隐藏消息",
  PANEL_SESSION_HIDDEN = "本次会话：已检测 %d 条，已隐藏 %d 条。",
  PANEL_SESSION_WOULD = "本次会话：已检测 %d 条，拟隐藏 %d 条。",
  PANEL_COMPAT = "兼容性：%s",
  PANEL_ENABLED = "启用 ChatGuard",
  PANEL_ENABLED_HELP = "关闭后，所有新消息都会原样通过。",
  PANEL_FILTER = "隐藏匹配消息",
  PANEL_FILTER_HELP = "关闭时仅作观察：不隐藏消息，仅将命中记录放入隔离区。",
  PANEL_DUP = "隐藏重复刷屏",
  PANEL_DUP_HELP = "同一作者在短时间内发送相同文本。",
  PANEL_FLOOD = "限制高频连发",
  PANEL_FLOOD_HELP = "单个作者在某频道内短时间发送过多消息。",
  PANEL_TERMS = "启用自定义关键词",
  PANEL_TERMS_HELP = "隐藏包含下方关键词的消息，无内置屏蔽词表。",
  PANEL_TERMS_EMPTY = "暂无关键词。",
  PANEL_TERM_ADD = "添加",
  PANEL_TERM_PLACEHOLDER = "输入关键词或短语，按回车添加",
  PANEL_TERM_REMOVE = "移除 \\"%s\\"",
  PANEL_QUARANTINE = "隔离区",
  PANEL_QUARANTINE_COUNT = "隔离区 (%d)",
  PANEL_CLOSE = "关闭",
  PANEL_SHOW_TEXT = "查看全文",
  PANEL_ALLOW_AUTHOR = "始终显示此人",
  PANEL_PREV = "上一页",
  PANEL_NEXT = "下一页",
}

for key, value in pairs(T) do
  if base[key] ~= nil then
    base[key] = value
  end
end
`;

  zip.file('ForeverChatGuard/Locale/zhCN.lua', zhCnLua);

  // 2. 更新 ForeverChatGuard.toc（幂等追加 Title-zhCN、Notes-zhCN 并加载 Locale/zhCN.lua）
  let toc = await tocFile.async('string');
  const eol = toc.includes('\r\n') ? '\r\n' : '\n';

  if (!/^##\s*Title-zhCN:/m.test(toc)) {
    toc = toc.replace(
      /^(##\s*Title:\s*.*)$/m,
      `$1${eol}## Title-zhCN: |cff00ff00[聊天]|r Forever ChatGuard (公共频道防刷屏)`
    );
  }
  if (!/^##\s*Notes-zhCN:/m.test(toc)) {
    toc = toc.replace(
      /^(##\s*Notes:\s*.*)$/m,
      `$1${eol}## Notes-zhCN: 专为无限服打造的本地公共频道防刷屏过滤插件！支持屏蔽重复喊话、跨频道刷屏、高频连发与自定义卖货/广告关键词，内置可回溯隔离区窗口（输入 /fcg config 打开）。`
    );
  }
  if (!/^\s*Locale[\\/]zhCN\.lua\s*$/m.test(toc)) {
    if (/^\s*Locale[\\/]itIT\.lua\s*$/m.test(toc)) {
      toc = toc.replace(/^(\s*Locale[\\/]itIT\.lua\s*)$/m, `$1${eol}Locale/zhCN.lua`);
    } else if (/^\s*Locale[\\/]enUS\.lua\s*$/m.test(toc)) {
      toc = toc.replace(/^(\s*Locale[\\/]enUS\.lua\s*)$/m, `$1${eol}Locale/zhCN.lua`);
    } else {
      throw new Error(`ForeverChatGuard.toc 缺少 Locale 加载条目，无法插入 Locale/zhCN.lua`);
    }
  }

  zip.file(tocPath, toc);
}
