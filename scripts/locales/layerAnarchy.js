/**
 * 为 Layer Anarchy 插件注入简体中文元数据与全界面/提示/状态/选项汉化
 * 严格保留内部设置键名、斜杠命令关键字、跨网络通信协议与统计/日志键名。
 */

/**
 * 在文本中应用精确字符串替换列表，并统计未命中项
 * @param {string} content - 原始文件内容
 * @param {Array<[string, string]>} replacements - [原文, 译文] 替换列表
 * @param {string} fileLabel - 用于告警日志的文件名
 * @returns {{ text: string, missCount: number }}
 */
function applyReplacements(content, replacements, fileLabel) {
  // 统一换行符为 LF，确保多行替换在不同平台/上游换行风格下稳定命中
  let text = content.replace(/\r\n/g, '\n');
  let missCount = 0;

  for (const [from, to] of replacements) {
    if (!text.includes(from)) {
      missCount++;
      console.warn(`[Warn] LayerAnarchy zhCN replacement missed in ${fileLabel}: ${from.slice(0, 80)}`);
      continue;
    }
    text = text.replaceAll(from, to);
  }

  return { text, missCount };
}

/**
 * 读取 zip 内必需文件并执行汉化替换后写回
 * @param {import('jszip')} zip
 * @param {string} entryPath
 * @param {Array<[string, string]>} replacements
 * @returns {Promise<number>} 未命中条数
 */
async function patchLuaFile(zip, entryPath, replacements) {
  const file = zip.file(entryPath);
  if (!file) {
    throw new Error(`LayerAnarchy ZIP 缺少 ${entryPath}`);
  }
  const orig = await file.async('string');
  const { text, missCount } = applyReplacements(orig, replacements, entryPath);
  zip.file(entryPath, text);
  return missCount;
}

const CORE_REPLACEMENTS = [
  [
    'local CONFLICT = "Layer addons running together answer the same invites and leave the same groups, undoing each other\'s swaps."',
    'local CONFLICT = "同时启用多个换位面插件会争抢同一组队邀请并互相退队，导致换位面失效。"',
  ],
  ['return shown .. "s", sec - (shown - 1)', 'return shown .. "秒", sec - (shown - 1)'],
  [
    'if sec <= minutes * MINUTE then return "~" .. minutes .. "m", sec - below end',
    'if sec <= minutes * MINUTE then return "约" .. minutes .. "分钟", sec - below end',
  ],
  ['return "~1hr", sec - below', 'return "约1小时", sec - below'],
  [
    'local REFRESH_NOTICE = { text = "", tone = "warn", buttons = { { text = "Refresh now", onClick = confirmRefresh } } }',
    'local REFRESH_NOTICE = { text = "", tone = "warn", buttons = { { text = "立即刷新位面", onClick = confirmRefresh } } }',
  ],
  ['v.swapText, v.swapEnabled = "Swap", true', 'v.swapText, v.swapEnabled = "换位面", true'],
  ['v.status, v.tone = "Reset in " .. text, "warn"', 'v.status, v.tone = "冷却重置：" .. text, "warn"'],
  [
    'v.status, v.tone, v.border, v.notice = "Refresh in " .. LA.Clock(remaining), "warn", "fail", REFRESH_NOTICE',
    'v.status, v.tone, v.border, v.notice = "位面刷新倒计时：" .. LA.Clock(remaining), "warn", "fail", REFRESH_NOTICE',
  ],
  [
    'v.status, v.tone, v.swapEnabled, v.help = "Off – " .. offBy .. " loaded", "off", false, false',
    'v.status, v.tone, v.swapEnabled, v.help = "已停用（冲突：" .. offBy .. "）", "off", false, false',
  ],
  ['LA.Flash("Moved back – try again")', 'LA.Flash("已退回原位面，请重试")'],
  [
    'return table.concat(found, ", "), #found == 1 and found[1] or (#found .. " layer addons"), found',
    'return table.concat(found, ", "), #found == 1 and found[1] or (#found .. " 个换位面插件"), found',
  ],
  [
    'print(TITLE .. " off: " .. LA.disabled .. " loaded.")',
    'print(TITLE .. " 已自动停用：检测到冲突插件 " .. LA.disabled .. "。")',
  ],
  [
    'text = "Disable " .. offBy, onClick = function() disableOthers(others) end,',
    'text = "禁用 " .. offBy, onClick = function() disableOthers(others) end,',
  ],
  ['BINDING_HEADER_LAYERANARCHY = "Layer Anarchy"', 'BINDING_HEADER_LAYERANARCHY = "Layer Anarchy (一键换位面)"'],
  ['BINDING_NAME_LAYERANARCHY_SWAP = "Swap layer"', 'BINDING_NAME_LAYERANARCHY_SWAP = "一键换位面"'],
  ['BINDING_NAME_LAYERANARCHY_TOGGLE = "Show or hide"', 'BINDING_NAME_LAYERANARCHY_TOGGLE = "显示/隐藏面板"'],
  ['BINDING_NAME_LAYERANARCHY_FOCUS = "Controller focus"', 'BINDING_NAME_LAYERANARCHY_FOCUS = "手柄聚焦面板"'],
  [
    'if LA.Setting("hidden") then LA.Print("hidden – /la to show") end',
    'if LA.Setting("hidden") then LA.Print("面板已隐藏 — 输入 /la 重新显示") end',
  ],
];

const LAYERS_REPLACEMENTS = [
  ['local NO_LAYER = "Layer –"', 'local NO_LAYER = "位面 –"'],
  ['if sec < MINUTE then return math.floor(sec + 0.5) .. "s" end', 'if sec < MINUTE then return math.floor(sec + 0.5) .. "秒" end'],
  ['if sec < HOUR then return math.floor(sec / MINUTE + 0.5) .. "m" end', 'if sec < HOUR then return math.floor(sec / MINUTE + 0.5) .. "分" end'],
  ['return math.floor(sec / HOUR + 0.5) .. "h"', 'return math.floor(sec / HOUR + 0.5) .. "时"'],
  [
    'local function labelOf(rec) return "Layer " .. rec.letter .. (rec.provisional and "?" or "") end',
    'local function labelOf(rec) return "位面 " .. rec.letter .. (rec.provisional and "?" or "") end',
  ],
  [
    'return labelOf(rec), back and ("· back after " .. span(back)) or nil',
    'return labelOf(rec), back and ("· " .. span(back) .. "后返回") or nil',
  ],
  [
    'row.when = row.here and "now" or (span(now - rec.leftAt) .. " ago")',
    'row.when = row.here and "当前" or (span(now - rec.leftAt) .. "前")',
  ],
  ['row.hosts = "you are here"', 'row.hosts = "当前所在位面"'],
  ['row.hosts = "no hosts known"', 'row.hosts = "暂无已知代拉"'],
  ['row.hosts = hosts .. (hosts == 1 and " host · " or " hosts · ")', 'row.hosts = hosts .. " 名代拉 · "'],
  [
    'row.state, row.ready = wait > 0 and LA.Clock(wait) or "ready", wait <= 0',
    'row.state, row.ready = wait > 0 and LA.Clock(wait) or "就绪", wait <= 0',
  ],
];

const SWAP_REPLACEMENTS = [
  ['local ASK_BUTTON = { text = "Ask AutoLayer", onClick = askAutoLayer }', 'local ASK_BUTTON = { text = "向 AutoLayer 求助", onClick = askAutoLayer }'],
  ['local SEARCH_BUTTON = { text = "Search more", onClick = searchMore }', 'local SEARCH_BUTTON = { text = "继续搜索更多代拉", onClick = searchMore }'],
  [
    'finish("skipped", "Skipped by " .. s.skipped .. " – ready in " .. LA.Clock(wait))',
    'finish("skipped", "被 " .. s.skipped .. " 人跳过，冷却 " .. LA.Clock(wait))',
  ],
  [
    'noAnswer = target and ("No Layer " .. target.letter .. " host answered") or "No hosts found",',
    'noAnswer = target and ("位面 " .. target.letter .. " 暂无代拉响应") or "未找到可用代拉",',
  ],
  [
    'local why = (IsInInstance() and "In an instance") or (IsInGroup() and not LA.Host.Release() and "In a group")',
    'local why = (IsInInstance() and "副本内无法换位面") or (IsInGroup() and not LA.Host.Release() and "组队中无法换位面")',
  ],
  [
    'v.status = "Asking Layer " .. s.target.letter .. " – " .. asked .. "/" .. s.target.count',
    'v.status = "正在请求位面 " .. s.target.letter .. " (" .. asked .. "/" .. s.target.count .. ")"',
  ],
  [
    'v.status, v.tone, v.border = "Press " .. LA.UI.SendKey() .. " to send", "warn", "fail"',
    'v.status, v.tone, v.border = "按 " .. LA.UI.SendKey() .. " 发送求助", "warn", "fail"',
  ],
  ['v.status = "Searching (" .. s.found .. " found)"', 'v.status = "正在搜索（已找到 " .. s.found .. " 人）"'],
  [
    'v.status = "Asking " .. asked .. "/" .. queued .. " – " .. s.found .. " found"',
    'v.status = "请求中 " .. asked .. "/" .. queued .. "（找到 " .. s.found .. " 人）"',
  ],
  ['if not (LA.Setting("auto") and s.leaveAt) then return "Moved" end', 'if not (LA.Setting("auto") and s.leaveAt) then return "已切换位面" end'],
  ['return "Moved – leaving in " .. shown .. "s"', 'return "已换层，" .. shown .. "秒后离队"'],
  ['v.tone, v.border, v.swapText = "swap", "swap", "Stop"', 'v.tone, v.border, v.swapText = "swap", "swap", "停止"'],
  ['v.status = "Invite from " .. s.host', 'v.status = "收到邀请：" .. s.host'],
  ['v.status = "Joining " .. s.host', 'v.status = "正在加入 " .. s.host'],
  ['v.status, v.swapText = "In " .. s.host .. "\'s group", "Leave"', 'v.status, v.swapText = "已进入 " .. s.host .. " 的队伍", "离队"'],
  ['v.status, v.swapText = movedStatus(s), "Leave"', 'v.status, v.swapText = movedStatus(s), "离队"'],
  [
    'if hostZone and hostZone ~= LA.ZoneMapID() then return retry("zone", "Other zone – retrying") end',
    'if hostZone and hostZone ~= LA.ZoneMapID() then return retry("zone", "对方不在同区域，重试中") end',
  ],
  [
    'return finish("refused", "Refused – " .. n .. " this hour", "Reset in " .. LA.Countdown(LA.Limit.Left() or HOUR))',
    'return finish("refused", "切层受限（本小时已换 " .. n .. " 次）", "预计重置：" .. LA.Countdown(LA.Limit.Left() or HOUR))',
  ],
  ['if apart then return retry("ended", "Not moved – retrying") end', 'if apart then return retry("ended", "未成功换层，重试中") end'],
  ['retry("same", "Same layer – retrying")', 'retry("same", "处于相同位面，重试中")'],
  ['retry("removed", "Removed by " .. s.host .. " – retrying")', 'retry("removed", "被 " .. s.host .. " 移出队伍，重试中")'],
  ['retry("ended", "Group ended – retrying")', 'retry("ended", "队伍已解散，重试中")'],
];

const HOST_REPLACEMENTS = [
  [
    `function Host.View(v)
  local why, liftsAt = blocked()
  if why == "off" then
    v.status, v.tone = "Host off", "off"
    return
  end
  for _, g in pairs(Host.guests) do
    if not g.movedAt then
      v.status, v.tone, v.border = "Inviting " .. g.name, "host", "host"
      return
    end
  end
  if liftsAt then LA.WakeIn(liftsAt - time()) end
  if why then
    v.status, v.tone = "Paused (" .. why .. ")", "warn"
  else
    v.status = "Hosting"
  end
end`,
    `local PAUSE_LABEL = {
  instance = "副本中",
  queued = "排队中",
  closing = "位面即将刷新",
  flying = "飞行中",
  swapping = "换位面中",
  ["in group"] = "队伍中",
  ["invite limit"] = "邀请达上限",
}

function Host.View(v)
  local why, liftsAt = blocked()
  if why == "off" then
    v.status, v.tone = "代拉已关闭", "off"
    return
  end
  for _, g in pairs(Host.guests) do
    if not g.movedAt then
      v.status, v.tone, v.border = "正在邀请 " .. g.name, "host", "host"
      return
    end
  end
  if liftsAt then LA.WakeIn(liftsAt - time()) end
  if why then
    v.status, v.tone = "已暂停（" .. (PAUSE_LABEL[why] or why) .. "）", "warn"
  else
    v.status = "代拉就绪"
  end
end`,
  ],
];

const UI_REPLACEMENTS = [
  ['{ "Host for others", "help" },', '{ "为他人提供代拉", "help" },'],
  ['{ "Host while flying", "hostWhileFlying" },', '{ "飞行时继续代拉", "hostWhileFlying" },'],
  ['{ "Host while queued", "hostWhileQueued" },', '{ "排本/战场时继续代拉", "hostWhileQueued" },'],
  ['{ "Accept and leave automatically", "auto" },', '{ "自动进组并自动离队", "auto" },'],
  ['{ "Sound when moved", "sound" },', '{ "换位面成功播放提示音", "sound" },'],
  ['{ "Ask AutoLayer hosts too", "askAutoLayer" },', '{ "同时求助 AutoLayer 代拉", "askAutoLayer" },'],
  ['{ "Lock position", "locked" },', '{ "锁定面板位置", "locked" },'],
  ['{ "Minimap button", "minimap" },', '{ "显示小地图图标", "minimap" },'],
  ['local COLUMNS = { "Seen", "Talking", "Hosts" }', 'local COLUMNS = { "发现", "活跃", "代拉" }'],
  [
    'local WINDOWS = { { "1h", "hour", 22 }, { "Session", "session", 44 } }',
    'local WINDOWS = { { "1时", "hour", 28 }, { "本次登录", "session", 48 } }',
  ],
  ['setText(r.pill.label, on and "On" or "Off")', 'setText(r.pill.label, on and "开" or "关")'],
  ['local d = drawer("LayerAnarchyOptions", "Options", drawerHidden)', 'local d = drawer("LayerAnarchyOptions", "选项设置", drawerHidden)'],
  ['sliderRow(list, #OPTIONS + 1, "Invites per hour", "invitesPerHour", 0, MAX_INVITES, 1, invitesText,', 'sliderRow(list, #OPTIONS + 1, "每小时邀请上限", "invitesPerHour", 0, MAX_INVITES, 1, invitesText,'],
  [
    '"As host. Players report silences for invite spam; threshold unknown.")',
    '"作为代拉时的每小时最大邀请次数。频繁发送组队邀请可能触发系统禁言，设为 ∞ 表示不限制。")',
  ],
  [
    'sliderRow(list, #OPTIONS + 2, "Scale", "scale", SCALE_MIN, SCALE_MAX, SCALE_STEP, scaleText)',
    'sliderRow(list, #OPTIONS + 2, "界面缩放", "scale", SCALE_MIN, SCALE_MAX, SCALE_STEP, scaleText)',
  ],
  ['("%.1fs"):format(sec)', '("%.1f秒"):format(sec)'],
  ['{ head = { "Count", "Avg", "Best", "Hour" } },', '{ head = { "次数", "平均", "最快", "本小时" } },'],
  ['{ "Swaps", drawSwaps },', '{ "换层", drawSwaps },'],
  ['{ head = { "Taken", "Same", "Late" } },', '{ head = { "接受", "同层", "超时" } },'],
  ['{ "Invites", drawInvites },', '{ "邀请", drawInvites },'],
  ['{ head = { "Asked", "Invited", "Moved", "Failed" } },', '{ head = { "请求", "邀请", "成功", "失败" } },'],
  ['{ "Ground", drawHosting("ground") },', '{ "地面", drawHosting("ground") },'],
  ['{ "Flying", drawHosting("flying") },', '{ "飞行", drawHosting("flying") },'],
  ['header(body, 0, COLUMNS, #COLUMNS, "Network")', 'header(body, 0, COLUMNS, #COLUMNS, "互助网络")'],
  ['local d = drawer("LayerAnarchyNetwork", "Network", drawerHidden)', 'local d = drawer("LayerAnarchyNetwork", "网络与统计", drawerHidden)'],
  ['y = section(d.body, y, "YOUR SWAPS", SWAPS)', 'y = section(d.body, y, "我的换位面记录", SWAPS)'],
  ['fitDrawer(d, section(d.body, y, "HOSTING", HOSTING))', 'fitDrawer(d, section(d.body, y, "代拉互助统计", HOSTING))'],
  ['local p = drawer(LIST.NAME, "Layers here", layers.Hidden)', 'local p = drawer(LIST.NAME, "本区域位面列表", layers.Hidden)'],
  ['setText(box.help.label, v.help and "Host: On" or "Host: Off")', 'setText(box.help.label, v.help and "代拉: 开" or "代拉: 关")'],
  ['if not InputUtil.IsGamepadUIEnabled() then return "Enter" end', 'if not InputUtil.IsGamepadUIEnabled() then return "回车" end'],
];

const MINIMAP_REPLACEMENTS = [
  ['label = "Layer Anarchy",', 'label = "Layer Anarchy (一键换位面)",'],
  ['tip:AddLine("Layer Anarchy")', 'tip:AddLine("Layer Anarchy (跨网络一键换位面)")'],
];

/**
 * 为 Layer Anarchy 压缩包注入简体中文 TOC 元数据与全界面本地化补丁
 * @param {import('jszip')} zip - Layer Anarchy 插件压缩包
 */
export async function patchLayerAnarchy(zip) {
  const tocPath = 'LayerAnarchy/LayerAnarchy.toc';
  const tocFile = zip.file(tocPath);
  if (!tocFile) {
    throw new Error(`LayerAnarchy ZIP 缺少 ${tocPath}`);
  }
  let toc = (await tocFile.async('string')).replace(/\r\n/g, '\n');
  if (!toc.includes('Title-zhCN:')) {
    toc = toc
      .replace(
        /## Title:\s*(.*)/,
        '## Title: $1\n## Title-zhCN: |cff00ff00[辅助]|r Layer Anarchy (跨网络一键换位面)'
      )
      .replace(
        /## Notes:\s*(.*)/,
        '## Notes: $1\n## Notes-zhCN: 专为无限服打造的跨网络自助换位面插件！同时接入 LayerSwap、VoidNet、AutoLayer 与 Forever Layer Hop 四大互助网络，一键换层、自动进组离队与代拉互助，输入 /la 打开。'
      );
    zip.file(tocPath, toc);
  }

  let missCount = 0;
  missCount += await patchLuaFile(zip, 'LayerAnarchy/Core.lua', CORE_REPLACEMENTS);
  missCount += await patchLuaFile(zip, 'LayerAnarchy/Layers.lua', LAYERS_REPLACEMENTS);
  missCount += await patchLuaFile(zip, 'LayerAnarchy/Swap.lua', SWAP_REPLACEMENTS);
  missCount += await patchLuaFile(zip, 'LayerAnarchy/Host.lua', HOST_REPLACEMENTS);
  missCount += await patchLuaFile(zip, 'LayerAnarchy/UI.lua', UI_REPLACEMENTS);
  missCount += await patchLuaFile(zip, 'LayerAnarchy/Minimap.lua', MINIMAP_REPLACEMENTS);

  if (missCount > 0) {
    console.warn(`[Warn] LayerAnarchy zhCN patch finished with ${missCount} missed replacement(s).`);
  }
}
