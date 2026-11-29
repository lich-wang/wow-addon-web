/**
 * 为 Fogger 插件注入简体中文元数据与全界面/提示/设置项汉化，并清理上游残留备份文件
 * @param {import('jszip')} zip - Fogger 插件压缩包
 */
export async function patchFogger(zip) {
  // 1. 清理上游包内的备份文件与分析缓存目录
  for (const entryPath of Object.keys(zip.files)) {
    if (/^Fogger\/.*\.bak/i.test(entryPath) || /^Fogger\/graphify-out(\/|$)/i.test(entryPath)) {
      zip.remove(entryPath);
    }
  }

  // 2. 为 Fogger.toc 补充 Title-zhCN 与 Notes-zhCN
  const tocFile = zip.file('Fogger/Fogger.toc');
  if (tocFile) {
    let toc = await tocFile.async('string');
    if (!toc.includes('Title-zhCN:')) {
      toc = toc
        .replace(
          /## Title:\s*(.*)/,
          '## Title: $1\n## Title-zhCN: |cff00ff00[辅助]|r Fogger (去体积雾与画质优化)'
        )
        .replace(
          /## Notes:\s*(.*)/,
          '## Notes: $1\n## Notes-zhCN: 专为无限服打造的去除体积雾与画质清理工具，一个小面板即可清除体积雾、调节阴影/视距/泛光/天气静音与夜间增亮。输入 /fg 打开。'
        );
      zip.file('Fogger/Fogger.toc', toc);
    }
  }

  // 3. 汉化 Fogger/Fogger.lua 中的用户可见文本（保留全部 CVar 名、内部枚举值与斜杠命令英文关键字）
  const luaFile = zip.file('Fogger/Fogger.lua');
  if (!luaFile) {
    throw new Error('Fogger ZIP 缺少 Fogger/Fogger.lua');
  }

  let lua = await luaFile.async('string');

  /** @type {Array<[string, string]>} */
  const replacements = [
    // 模式显示名称
    [
      'local MODE_NAME = { [0] = "Off", [4] = "Low", [2] = "Medium", [1] = "High" }',
      'local MODE_NAME = { [0] = "关闭", [4] = "低", [2] = "中", [1] = "高" }',
    ],

    // 按键绑定名称
    ['BINDING_HEADER_FOGGER = "Fogger"', 'BINDING_HEADER_FOGGER = "Fogger (去体积雾)"'],
    ['BINDING_NAME_FOGGER_TOGGLE_FOG = "Fog clearing on/off"', 'BINDING_NAME_FOGGER_TOGGLE_FOG = "开关体积雾清除"'],
    ['BINDING_NAME_FOGGER_PANEL = "Open Fogger"', 'BINDING_NAME_FOGGER_PANEL = "打开 Fogger 面板"'],

    // 主题与默认字体标签（保留内部 value）
    [
      'local THEME_NAMES = { { value = "dark", label = "Dark" }, { value = "wow", label = "WoW Classic" } }',
      'local THEME_NAMES = { { value = "dark", label = "暗黑风格" }, { value = "wow", label = "魔兽经典" } }',
    ],
    ['{ value = "game", label = "Game" },', '{ value = "game", label = "游戏默认" },'],

    // 通用开关与档位按钮标签
    [
      'local OFF_ON = { { value = false, label = "Off" }, { value = true, label = "On" } }',
      'local OFF_ON = { { value = false, label = "关闭" }, { value = true, label = "开启" } }',
    ],
    [
      'local names, out, args = { "Off", "Low", "Medium", "High" }, {}, { ... }',
      'local names, out, args = { "关闭", "低", "中", "高" }, {}, { ... }',
    ],

    // 悬停说明 TIP 表
    [
      'fog = "Clears the fog.\\n\\nHigh is the steadiest, with no flicker. Medium costs less FPS but can shimmer a little. Low gives the most FPS.\\n\\nIf the fog flickers, go one step up.\\n\\nWhen you turn the camera fast, a little fog can show at the edge of the screen for a moment. The game draws fog fresh for the part that just came into view; Fogger clears it again a frame later.",',
      'fog = "清除游戏内的体积雾。\\n\\n「高」最稳定，完全不闪烁；「中」占用帧数更低，但偶有轻微闪烁；「低」最省帧数。\\n\\n如果感觉雾气闪烁，请向上调一档。\\n\\n快速转动视角时，刚进入视野的边缘可能短暂闪过一丝雾气：这是引擎刚绘制出的新画面，Fogger 会在下一帧将其清除。",',
    ],
    [
      'shadow = "Off removes shadows completely.\\n\\nWhere the fog isn\'t being cleared, it then glows over the whole screen. Use Low there, or turn Clear fog on.",',
      'shadow = "「关闭」会彻底移除阴影。\\n\\n注意：若未同时开启「清除体积雾」，关闭阴影会导致全屏泛出过亮雾光。此时建议选「低」，或开启清除体积雾。",',
    ],
    [
      'view = "How far you can see: the land, hills and mountains in the distance. One of the settings that costs the most FPS.\\n\\nPlayers and monsters appear at a range the server decides, so this doesn\'t change that.",',
      'view = "控制远景地形与山脉的可见距离，是最影响帧数（FPS）的设置之一。\\n\\n玩家与怪物的刷新可见距离由服务器决定，不受此项影响。",',
    ],
    [
      'detail = "How many rocks, plants, trees and small props are drawn, and how far away they still show up.",',
      'detail = "控制岩石、树木、植被与小物件的绘制数量及显示距离。",',
    ],
    [
      'clutter = "Grass and small plants on the ground. Low is an easy FPS win in forests and fields.",',
      'clutter = "控制地面草丛与低矮植物的密度。在森林和野外调为「低」可轻松提升帧数。",',
    ],
    [
      'water = "Detail of water surfaces and reflections. The difference is small, but Low is lighter near seas and lakes.",',
      'water = "控制水面细节与倒影质量。整体差距较小，在海边或湖边选择「低」会更流畅。",',
    ],
    [
      'fx = "Sun shafts, glow, bloom, blur, heat haze around fire and water, the shine of sunlight on the ground and the soft shadows in corners (ambient occlusion). Also smoke and flames, the glow fires and torches throw on walls and the ground, dust and motes floating in the air, footprints, camera shake, cloud detail and the full-screen colour washes (like the grey screen when you\'re dead).\\n\\nOff gives the cleanest, sharpest picture and the most FPS. Ambient occlusion is the part that costs the most.",',
      'fx = "统一管理太阳光柱、全屏泛光、柔光、景深模糊、火焰与水面热浪扭曲、地表高光以及环境光遮蔽（角落柔和阴影）；同时涵盖烟雾火焰、火把墙壁光照、空气浮尘、脚印、镜头抖动、云层细节及全屏滤镜（如死亡灰屏）。\\n\\n选择「关闭」可获得最通透锐利的画面与最高帧数，其中环境光遮蔽开销最大。",',
    ],
    [
      'weather = "How much rain, snow and sandstorm you see.\\n\\nOff still leaves a faint trace. The game doesn\'t go any lower.",',
      'weather = "控制雨、雪与沙尘暴的强度。\\n\\n即使设为「关闭」，游戏引擎仍会保留极轻微的痕迹，已是最低限制。",',
    ],
    [
      'mute = "Silences rain, thunder, snow and sandstorm sounds. Other sounds of the zone keep playing.",',
      'mute = "静音下雨、打雷、下雪和沙尘暴音效，同时保留区域其他环境声。",',
    ],
    [
      'spell = "How many spell effects are drawn: explosions, glows and particles from your own and other players\' spells. The same as the game\'s own Spell Density.\\n\\nLow keeps only what matters. The difference shows in crowded fights, groups, raids and cities, where it clears up the screen and gives a lot of FPS.",',
      'spell = "控制自身与其他玩家法术的爆炸、光效和粒子数量（等同游戏内置法术密度）。\\n\\n「低」仅保留核心技能效果，在团本、多人混战和主城中可大幅减少遮挡并显著提升帧数。",',
    ],
    [
      'light = "How bright and colourful the world looks. The game\'s lighting quality: High gives brighter, livelier colours, Low is flatter and darker.\\n\\nUltra is the game\'s highest step. In daylight it looks the same as High; it may only show in light from fires and lamps. The FPS difference between the steps is small.",',
      'light = "控制游戏世界的光照质量与色彩鲜明度：「高」色彩更明亮通透，「低」偏平淡偏暗。\\n\\n「超高」为引擎最高档位，白天与「高」基本一致，差异主要体现在篝火与灯火光影上；各档位帧数差距很小。",',
    ],
    [
      'night = "Makes the world brighter at night so dark places stay easy to see. Costs no FPS.\\n\\nAuto: only at night, between the night hours set in Fogger\'s options (game time; 20:00 to 06:00 at first). In the daytime your own brightness and contrast come back.\\nOn: always.\\nOff: your own settings.\\n\\nYour own values also come back when you log out, so turning Fogger off never leaves the game too bright.",',
      'night = "在夜晚自动提亮画面，让昏暗区域清晰易见，且不消耗任何帧数。\\n\\n自动：仅在选项设定的夜间时段（游戏时间，默认 20:00 至 06:00）生效，白天自动恢复你的原有亮度与对比度。\\n开启：全天候生效。\\n关闭：使用游戏原有设置。\\n\\n登出游戏时会自动还原你的原有设置，禁用插件不会导致画面残留过亮。",',
    ],
    [
      'nightBright = "How bright the world is in night mode. The game\'s own Brightness setting; yours is usually 50.\\n\\nMoving it in the daytime shows the night look for a few seconds.",',
      'nightBright = "夜间模式下的画面亮度（对应游戏内置亮度，默认通常为 50）。\\n\\n在白天拖动滑块时，会短暂预览数秒夜间效果。",',
    ],
    [
      'nightContrast = "Contrast in night mode. Higher keeps dark and light parts apart, so the picture doesn\'t look washed out when it\'s brighter. The game\'s own Contrast setting; yours is usually 50.",',
      'nightContrast = "夜间模式下的画面对比度（默认通常为 50）。适度调高可防止提亮后画面发灰发白。",',
    ],
    [
      'nightFrom = "When night mode is on Auto, it turns on at this hour of game time (the clock on the minimap).",',
      'nightFrom = "夜间模式设为「自动」时，从该游戏时间整点开始生效（以小地图时钟为准）。",',
    ],
    [
      'nightTo = "When night mode is on Auto, it turns off at this hour of game time.",',
      'nightTo = "夜间模式设为「自动」时，在该游戏时间整点自动关闭。",',
    ],
    [
      'undo = "Stops all of Fogger\'s changes and gives you back your own game settings.",',
      'undo = "撤回 Fogger 所做的全部修改，立即恢复你原有的游戏画面设置。",',
    ],
    ['options = "Panel style, size and the minimap button.",', 'options = "设置面板外观样式、大小与小地图按钮显示。",'],
    [
      'minimap = "Show or hide the Fogger button on the minimap. You can always open Fogger with /fg.",',
      'minimap = "显示或隐藏小地图旁的 Fogger 按钮。任何时候都可输入 /fg 打开面板。",',
    ],
    ['scale = "Size of the Fogger panel.",', 'scale = "调整 Fogger 主面板的整体缩放比例。",'],
    [
      'theme = "How the Fogger panel looks.\\n\\nDark: a flat, modern dark panel. With EllesmereUI it takes its accent colour.\\nWoW Classic: the game\'s own window frame with red buttons and gold text.",',
      'theme = "选择 Fogger 面板的界面风格。\\n\\n暗黑风格：扁平现代深色面板（若安装了 EllesmereUI 会自动继承其主题色）。\\n魔兽经典：暴雪原生木框、红底按钮与金色文字风格。",',
    ],
    [
      'opacity = "How see-through the panel\'s background is. Lower lets more of the game show through.",',
      'opacity = "调整面板背景的不透明度，数值越低越透明。",',
    ],
    [
      'font = "The font of the Fogger panel. Game keeps the game\'s own fonts. Expressway shows up when EllesmereUI is installed.",',
      'font = "设置 Fogger 面板文字字体。「游戏默认」沿用客户端自带中文字体；安装 EllesmereUI 后额外支持 Expressway。",',
    ],
    ['textScale = "Size of the text in the Fogger panel.",', 'textScale = "调整 Fogger 面板内文字的缩放大小。",'],
    ['lock = "Stops the panel from being moved by accident when you drag on it.",', 'lock = "锁定面板位置，防止拖拽时误移动。",'],

    // 底层 CVar 详情 DETAILS 表
    [
      'fog = "volumeFogLevel flipped between 0 and 1:\\nLow every 4th frame, Medium every 2nd, High every frame",',
      'fog = "周期性切换 volumeFogLevel (0 / 1) 以清除堆积的体积雾：\\n低 = 每 4 帧一次，中 = 每 2 帧一次，高 = 每帧一次",',
    ],
    [
      'shadow = "Off: shadowMode 0\\nLow / Medium / High: graphicsShadowQuality 0 / 3 / 5",',
      'shadow = "关闭：shadowMode 0\\n低 / 中 / 高：graphicsShadowQuality 0 / 3 / 5",',
    ],
    ['view = "graphicsViewDistance: Low 1, Medium 5, High 9",', 'view = "graphicsViewDistance：低 1，中 5，高 9",'],
    ['detail = "graphicsEnvironmentDetail: Low 0, Medium 5, High 9",', 'detail = "graphicsEnvironmentDetail：低 0，中 5，高 9",'],
    ['clutter = "graphicsGroundClutter: Low 0, Medium 5, High 9",', 'clutter = "graphicsGroundClutter：低 0，中 5，高 9",'],
    [
      'water = "graphicsLiquidDetail: Low 0, Medium 2, High 3\\ngraphicsPBRLiquidDetail: Low 0, Medium 1, High 2",',
      'water = "graphicsLiquidDetail：低 0，中 2，高 3\\ngraphicsPBRLiquidDetail：低 0，中 1，高 2",',
    ],
    [
      'fx = "Off sets all of these to 0:\\nbloomUserMult, bloomEnable (bloom)\\nffxGlow (glow)\\ngraphicsDepthEffects (blur, depth of field)\\nsunShafts (sun shafts)\\nrefraction (heat haze)\\nspecular (sun shine on the ground)\\ngraphicsSSAO (ambient occlusion)\\nparticleDensity, particleMTDensity (smoke, sparks, flames)\\nmaxLightDist (firelight on walls and the ground)\\nparticulatesEnabled (dust in the air)\\nshowfootprintparticles (footprints)\\nShakeStrengthCamera, ShakeStrengthUI (camera shake)\\nSkyCloudLOD (cloud detail)\\nffxDeath, ffxNether, ffxVenari (screen colour washes)\\n\\nLow, Medium and High turn them back on step by step.",',
      'fx = "「关闭」会将以下全部变量设为 0：\\nbloomUserMult, bloomEnable（泛光）\\nffxGlow（全屏辉光）\\ngraphicsDepthEffects（景深模糊）\\nsunShafts（太阳光柱）\\nrefraction（热浪折射）\\nspecular（地面高光）\\ngraphicsSSAO（环境光遮蔽）\\nparticleDensity, particleMTDensity（烟雾/火花/火焰）\\nmaxLightDist（火光照射距离）\\nparticulatesEnabled（空气浮尘）\\nshowfootprintparticles（脚印扬尘）\\nShakeStrengthCamera, ShakeStrengthUI（镜头/界面抖动）\\nSkyCloudLOD（云层细节）\\nffxDeath, ffxNether, ffxVenari（全屏滤镜）\\n\\n「低」「中」「高」会逐级恢复这些效果。",',
    ],
    [
      'spell = "graphicsSpellDensity: Low 0, Medium 1, High 2\\n(the game sets spellClutter 1 / 2 / 4 with it)",',
      'spell = "graphicsSpellDensity：低 0，中 1，高 2\\n（引擎会同步调整 spellClutter 1 / 2 / 4）",',
    ],
    [
      'light = "graphicsLightMode: Low 0, Medium 1, High 2, Ultra 3",',
      'light = "graphicsLightMode：低 0，中 1，高 2，超高 3",',
    ],
    [
      'weather = "weatherDensity: Off 0, Low 1, Medium 2, High 3",',
      'weather = "weatherDensity：关闭 0，低 1，中 2，高 3",',
    ],
    ['night = "Brightness and Contrast (0 to 100)",', 'night = "Brightness（亮度）与 Contrast（对比度），范围 0~100",'],
    ['mute = "Mutes 40 rain, snow, sandstorm and thunder sound files",', 'mute = "静音 40 个雨、雪、沙尘暴与雷声音效文件",'],

    // 主面板控件
    ['L.Tip(gear, "Options", TIP.options)', 'L.Tip(gear, "选项", TIP.options)'],
    ['L.Section("Fog")', 'L.Section("体积雾")'],
    ['L.Row("Clear fog", TIP.fog, Levels(0, 4, 2, 1), Setter("fog"), Shown("fog"))', 'L.Row("清除体积雾", TIP.fog, Levels(0, 4, 2, 1), Setter("fog"), Shown("fog"))'],
    ['L.Section("Graphics")', 'L.Section("画面设置")'],
    ['if Has(SHADOW) then L.Row("Shadows", TIP.shadow, Levels("off", 0, 3, 5), Setter("shadow"), Shown("shadow")) end', 'if Has(SHADOW) then L.Row("阴影", TIP.shadow, Levels("off", 0, 3, 5), Setter("shadow"), Shown("shadow")) end'],
    ['if Has(VIEW) then L.Row("View distance", TIP.view, Levels(nil, 1, 5, 9), Setter("view"), Shown("view")) end', 'if Has(VIEW) then L.Row("视距", TIP.view, Levels(nil, 1, 5, 9), Setter("view"), Shown("view")) end'],
    ['if Has(DETAIL) then L.Row("Object detail", TIP.detail, Levels(nil, 0, 5, 9), Setter("detail"), Shown("detail")) end', 'if Has(DETAIL) then L.Row("环境细节", TIP.detail, Levels(nil, 0, 5, 9), Setter("detail"), Shown("detail")) end'],
    ['if Has(CLUTTER) then L.Row("Ground clutter", TIP.clutter, Levels(nil, 0, 5, 9), Setter("clutter"), Shown("clutter")) end', 'if Has(CLUTTER) then L.Row("地表景物", TIP.clutter, Levels(nil, 0, 5, 9), Setter("clutter"), Shown("clutter")) end'],
    ['if Has(LIQUID) then L.Row("Water", TIP.water, Levels(nil, 0, 2, 3), Setter("water"), Shown("water")) end', 'if Has(LIQUID) then L.Row("液体细节", TIP.water, Levels(nil, 0, 2, 3), Setter("water"), Shown("water")) end'],
    ['if Has(DEPTH) then L.Row("Screen effects", TIP.fx, Levels(0, 1, 2, 3), Setter("fx"), Shown("fx")) end', 'if Has(DEPTH) then L.Row("屏幕特效", TIP.fx, Levels(0, 1, 2, 3), Setter("fx"), Shown("fx")) end'],
    ['if Has(SPELL) then L.Row("Spell effects", TIP.spell, Levels(nil, 0, 1, 2), Setter("spell"), Shown("spell")) end', 'if Has(SPELL) then L.Row("法术密度", TIP.spell, Levels(nil, 0, 1, 2), Setter("spell"), Shown("spell")) end'],
    [
      'if Has(LIGHT_MODE) then L.Row("Lighting", TIP.light, { { value = 0, label = "Low" }, { value = 1, label = "Medium" }, { value = 2, label = "High" }, { value = 3, label = "Ultra" } }, Setter("light"), Shown("light")) end',
      'if Has(LIGHT_MODE) then L.Row("光照质量", TIP.light, { { value = 0, label = "低" }, { value = 1, label = "中" }, { value = 2, label = "高" }, { value = 3, label = "超高" } }, Setter("light"), Shown("light")) end',
    ],
    ['L.Section("Weather")', 'L.Section("天气")'],
    ['L.Row("Rain and snow", TIP.weather, Levels(0, 1, 2, 3), Setter("weather"), Shown("weather"))', 'L.Row("雨雪天气", TIP.weather, Levels(0, 1, 2, 3), Setter("weather"), Shown("weather"))'],
    ['L.Row("Mute weather", TIP.mute, OFF_ON, SetSounds, function() return db.mute end)', 'L.Row("天气静音", TIP.mute, OFF_ON, SetSounds, function() return db.mute end)'],
    ['L.Section("Night")', 'L.Section("夜间模式")'],
    [
      'L.Row("Night mode", TIP.night, { { value = "off", label = "Off" }, { value = "auto", label = "Auto" }, { value = "on", label = "On" } },',
      'L.Row("夜间模式", TIP.night, { { value = "off", label = "关闭" }, { value = "auto", label = "自动" }, { value = "on", label = "开启" } },',
    ],
    ['L.Slider("Brightness", TIP.nightBright, 0, 100, 1, function() return NM().bright end, function(v) SetNightLook("bright", v) end, P)', 'L.Slider("亮度", TIP.nightBright, 0, 100, 1, function() return NM().bright end, function(v) SetNightLook("bright", v) end, P)'],
    ['L.Slider("Contrast", TIP.nightContrast, 0, 100, 1, function() return NM().contrast end, function(v) SetNightLook("contrast", v) end, P)', 'L.Slider("对比度", TIP.nightContrast, 0, 100, 1, function() return NM().contrast end, function(v) SetNightLook("contrast", v) end, P)'],

    // 底部还原按钮与状态栏
    ['reset:SetSize(96, 22); reset:SetPoint("TOPRIGHT", -L.PAD, L.y); reset:SetText("Undo all")', 'reset:SetSize(96, 22); reset:SetPoint("TOPRIGHT", -L.PAD, L.y); reset:SetText("全部还原")'],
    ['L.Tip(reset, "Undo all", TIP.undo)', 'L.Tip(reset, "全部还原", TIP.undo)'],
    ['local flatReset = L.Flat(96, "Undo all"); flatReset:SetPoint("TOPRIGHT", -L.PAD, L.y)', 'local flatReset = L.Flat(96, "全部还原"); flatReset:SetPoint("TOPRIGHT", -L.PAD, L.y)'],
    ['L.Tip(flatReset, "Undo all", TIP.undo)', 'L.Tip(flatReset, "全部还原", TIP.undo)'],
    ['local night = NightActive() and "   |cff8fb8ffNight on|r" or ""', 'local night = NightActive() and "   |cff8fb8ff夜间已启|r" or ""'],
    ['status:SetText(("Fog %s%s   |cff%s%d FPS|r"):format(MODE_NAME[Frames()] or "?", night, col, fps))', 'status:SetText(("去雾 %s%s   |cff%s%d FPS|r"):format(MODE_NAME[Frames()] or "?", night, col, fps))'],

    // 弹窗确认
    [
      'text = "Undo everything Fogger has changed?\\n\\nYour own game settings come back.",',
      'text = "确定撤回 Fogger 的全部修改吗？\\n\\n将恢复你原有的游戏画面设置。",',
    ],
    [
      'text = "Put Fogger\'s look-and-feel options back to their defaults?\\n\\nYour fog, graphics and weather settings stay as they are.",',
      'text = "确定将 Fogger 的面板外观选项恢复为默认设置吗？\\n\\n你的去雾、画质与天气设置将保持不变。",',
    ],

    // 小地图按钮鼠标提示
    ['tt:AddLine(("Clear fog: %s"):format(MODE_NAME[Frames()] or "?"), 1, 1, 1)', 'tt:AddLine(("清除体积雾：%s"):format(MODE_NAME[Frames()] or "?"), 1, 1, 1)'],
    [
      'if db and NM().mode ~= "off" then tt:AddLine(("Night mode: %s%s"):format(NM().mode == "auto" and "Auto" or "On", NightActive() and " (on now)" or ""), 1, 1, 1) end',
      'if db and NM().mode ~= "off" then tt:AddLine(("夜间模式：%s%s"):format(NM().mode == "auto" and "自动" or "开启", NightActive() and "（当前生效）" or ""), 1, 1, 1) end',
    ],
    ['tt:AddLine("Left-click: open Fogger", 0.7, 0.7, 0.7)', 'tt:AddLine("左键点击：打开 Fogger 面板", 0.7, 0.7, 0.7)'],
    ['tt:AddLine("Right-click: fog clearing on/off", 0.7, 0.7, 0.7)', 'tt:AddLine("右键点击：开关体积雾清除", 0.7, 0.7, 0.7)'],
    ['tt:AddLine("Drag: move this button", 0.7, 0.7, 0.7)', 'tt:AddLine("拖拽：移动此按钮", 0.7, 0.7, 0.7)'],

    // GAME_SETTINGS 底层变量表
    ['{ title = "Screen effects",', '{ title = "屏幕特效",'],
    ['{ "bloomEnable", 0, 1, 1, "Bloom: the glow around bright things." },', '{ "bloomEnable", 0, 1, 1, "泛光：明亮物体周围的光晕效果。" },'],
    ['{ "bloomUserMult", 0, 1, 0.1, "How strong the bloom is." },', '{ "bloomUserMult", 0, 1, 0.1, "泛光强度倍率。" },'],
    ['{ "ffxGlow", 0, 1, 1, "Full-screen glow." },', '{ "ffxGlow", 0, 1, 1, "全屏辉光。" },'],
    ['{ "graphicsDepthEffects", 0, 3, 1, "Blur and depth of field." },', '{ "graphicsDepthEffects", 0, 3, 1, "模糊与景深效果。" },'],
    ['{ "sunShafts", 0, 2, 1, "Rays of sunlight through trees and buildings." },', '{ "sunShafts", 0, 2, 1, "穿透树冠与建筑的太阳光柱（丁达尔效应）。" },'],
    ['{ "refraction", 0, 2, 1, "Heat haze around fire, and the wavy look through water." },', '{ "refraction", 0, 2, 1, "火焰热浪与水下波纹折射。" },'],
    ['{ "specular", 0, 1, 1, "Sunlight shining on the ground and on objects." },', '{ "specular", 0, 1, 1, "地面与物体表面的阳光镜面反射。" },'],
    ['{ "graphicsSSAO", 0, 4, 1, "Ambient occlusion: soft shadows in corners and under objects. Costs a lot of FPS." },', '{ "graphicsSSAO", 0, 4, 1, "环境光遮蔽（SSAO）：角落与物体底部的柔和阴影，极耗帧数。" },'],
    ['{ "SkyCloudLOD", 0, 3, 1, "Detail of the clouds." },', '{ "SkyCloudLOD", 0, 3, 1, "天空云层细节。" },'],

    ['{ title = "Particles and light",', '{ title = "粒子与光照",'],
    ['{ "particleDensity", 0, 100, 10, "How many particles are drawn: smoke, sparks, flames." },', '{ "particleDensity", 0, 100, 10, "粒子绘制密度：烟雾、火星与火焰。" },'],
    ['{ "particleMTDensity", 0, 100, 10, "Particle density of the multi-threaded particle system." },', '{ "particleMTDensity", 0, 100, 10, "多线程粒子系统的粒子密度。" },'],
    ['{ "RAIDparticleMTDensity", 0, 100, 10, "The same, in raids." },', '{ "RAIDparticleMTDensity", 0, 100, 10, "团队副本内的多线程粒子密度。" },'],
    ['{ "particulatesEnabled", 0, 1, 1, "Dust, sparks and motes floating in the air." },', '{ "particulatesEnabled", 0, 1, 1, "空气中漂浮的微尘、火星与光斑。" },'],
    ['{ "RAIDParticulatesEnabled", 0, 1, 1, "The same, in raids." },', '{ "RAIDParticulatesEnabled", 0, 1, 1, "团队副本内的空气浮尘效果。" },'],
    ['{ "showfootprintparticles", 0, 1, 1, "Footprints and dust kicked up by feet." },', '{ "showfootprintparticles", 0, 1, 1, "脚印与脚步扬尘。" },'],
    ['{ "maxLightDist", 0, 2048, 64, "How far the light of fires, torches and lamps reaches onto walls and the ground." },', '{ "maxLightDist", 0, 2048, 64, "篝火、火把与灯火照亮墙壁和地面的最大距离。" },'],
    ['{ "graphicsLightMode", 0, 3, 1, "Lighting quality: higher is brighter and more colourful." },', '{ "graphicsLightMode", 0, 3, 1, "光照质量：数值越高世界越明亮鲜艳。" },'],
    ['{ "giQuality", 0, 3, 1, "Global illumination: light bouncing off surfaces. Lower can make the world darker." },', '{ "giQuality", 0, 3, 1, "全局光照：表面间接光反射，调低会使环境变暗。" },'],

    ['{ title = "Camera and screen",', '{ title = "镜头与画面",'],
    ['{ "ShakeStrengthCamera", 0, 1, 0.1, "Camera shake from spells and explosions." },', '{ "ShakeStrengthCamera", 0, 1, 0.1, "法术与爆炸引起的镜头抖动强度。" },'],
    ['{ "ShakeStrengthUI", 0, 1, 0.1, "Shake of the interface." },', '{ "ShakeStrengthUI", 0, 1, 0.1, "界面抖动强度。" },'],
    ['{ "ffxDeath", 0, 1, 1, "The grey screen when you\'re dead." },', '{ "ffxDeath", 0, 1, 1, "灵魂状态（死亡）全屏灰屏滤镜。" },'],
    ['{ "ffxNether", 0, 1, 1, "Full-screen colour wash of some spells and places." },', '{ "ffxNether", 0, 1, 1, "部分法术与区域触发的全屏染色滤镜。" },'],
    ['{ "ffxVenari", 0, 1, 1, "Full-screen colour wash." },', '{ "ffxVenari", 0, 1, 1, "全屏染色滤镜。" },'],
    ['{ "ffxLingeringVenari", 0, 1, 1, "Full-screen colour wash." },', '{ "ffxLingeringVenari", 0, 1, 1, "全屏持续染色滤镜。" },'],

    ['{ title = "World",', '{ title = "世界环境",'],
    ['{ "graphicsViewDistance", 1, 10, 1, "How far you can see." },', '{ "graphicsViewDistance", 1, 10, 1, "视距（最远可见距离）。" },'],
    ['{ "graphicsEnvironmentDetail", 0, 10, 1, "Rocks, plants, trees and props, and how far away they show." },', '{ "graphicsEnvironmentDetail", 0, 10, 1, "岩石、树木与摆件细节及可见距离。" },'],
    ['{ "graphicsGroundClutter", 0, 10, 1, "Grass and small plants on the ground." },', '{ "graphicsGroundClutter", 0, 10, 1, "地表草丛与低矮植物密度。" },'],
    ['{ "graphicsShadowQuality", 0, 5, 1, "Shadow quality. (The panel\'s Off switches shadowMode off.)" },', '{ "graphicsShadowQuality", 0, 5, 1, "阴影质量（主面板的「关闭」对应关闭 shadowMode）。" },'],
    ['{ "graphicsLiquidDetail", 0, 3, 1, "Water detail." },', '{ "graphicsLiquidDetail", 0, 3, 1, "水面基础细节。" },'],
    ['{ "graphicsPBRLiquidDetail", 0, 2, 1, "Water waves and reflections." },', '{ "graphicsPBRLiquidDetail", 0, 2, 1, "水面波纹与倒影。" },'],
    ['{ "graphicsSpellDensity", 0, 2, 1, "How many spell effects are drawn." },', '{ "graphicsSpellDensity", 0, 2, 1, "法术效果绘制密度。" },'],
    ['{ "weatherDensity", 0, 3, 1, "Rain, snow and sandstorms." },', '{ "weatherDensity", 0, 3, 1, "雨、雪与沙尘暴强度。" },'],
    ['{ "RAIDweatherDensity", 0, 3, 1, "The same, in raids." },', '{ "RAIDweatherDensity", 0, 3, 1, "团队副本内的天气强度。" },'],

    // 选项页 BuildOptions
    [
      'sub:SetText("How the Fogger panel looks, and every game setting it works with. The quick buttons are in the panel (/fg).")',
      'sub:SetText("自定义 Fogger 面板外观，并精细微调所有关联的游戏底层画质变量（快捷按钮请用 /fg 打开主面板）。")',
    ],
    [
      'local function Def(tip, text) return tip .. "\\n\\n|cff9aa0a8Default: " .. text .. "|r" end',
      'local function Def(tip, text) return tip .. "\\n\\n|cff9aa0a8默认：" .. text .. "|r" end',
    ],
    ['L.BoxStart("Panel")', 'L.BoxStart("面板外观")'],
    [
      'L.Row("Panel style", Def(TIP.theme, "Dark"), THEME_NAMES, function(v) db.theme = v; Restyle() end, function() return db.theme or "dark" end)',
      'L.Row("面板风格", Def(TIP.theme, "暗黑风格"), THEME_NAMES, function(v) db.theme = v; Restyle() end, function() return db.theme or "dark" end)',
    ],
    [
      'L.Slider("Panel size", Def(TIP.scale, "100%"), 60, 150, 5, function() return math.floor((db.scale or 1) * 100 + 0.5) end,',
      'L.Slider("面板缩放", Def(TIP.scale, "100%"), 60, 150, 5, function() return math.floor((db.scale or 1) * 100 + 0.5) end,',
    ],
    [
      'L.Slider("Opacity", Def(TIP.opacity, "100%"), 20, 100, 5, function() return math.floor((db.opacity or 1) * 100 + 0.5) end,',
      'L.Slider("不透明度", Def(TIP.opacity, "100%"), 20, 100, 5, function() return math.floor((db.opacity or 1) * 100 + 0.5) end,',
    ],
    [
      'L.Check("Lock the panel in place", Def(TIP.lock, "off"), function() return db.lockPanel end, function(v) db.lockPanel = v end, 1)',
      'L.Check("锁定面板位置", Def(TIP.lock, "关闭"), function() return db.lockPanel end, function(v) db.lockPanel = v end, 1)',
    ],
    [
      'L.Check("Show the minimap button", Def(TIP.minimap, "on"), function() return db.showMinimap ~= false end,',
      'L.Check("显示小地图按钮", Def(TIP.minimap, "开启"), function() return db.showMinimap ~= false end,',
    ],
    ['L.BoxStart("Text")', 'L.BoxStart("文字样式")'],
    [
      'L.Row("Font", Def(TIP.font, "Game"), fonts, function(v) db.font = v; ApplyText(); Refresh() end, function() return db.font or "game" end)',
      'L.Row("字体", Def(TIP.font, "游戏默认"), fonts, function(v) db.font = v; ApplyText(); Refresh() end, function() return db.font or "game" end)',
    ],
    [
      'L.Slider("Text size", Def(TIP.textScale, "100%"), 80, 130, 5, function() return math.floor((db.textScale or 1) * 100 + 0.5) end,',
      'L.Slider("文字大小", Def(TIP.textScale, "100%"), 80, 130, 5, function() return math.floor((db.textScale or 1) * 100 + 0.5) end,',
    ],
    ['L.BoxStart("Night mode")', 'L.BoxStart("夜间模式")'],
    [
      'L.Slider("Night from", Def(TIP.nightFrom, "20:00"), 0, 23, 1, function() return NM().from end, function(v) SetNight("from", v) end, H)',
      'L.Slider("夜间开始时间", Def(TIP.nightFrom, "20:00"), 0, 23, 1, function() return NM().from end, function(v) SetNight("from", v) end, H)',
    ],
    [
      'L.Slider("Night until", Def(TIP.nightTo, "06:00"), 0, 23, 1, function() return NM().to end, function(v) SetNight("to", v) end, H)',
      'L.Slider("夜间结束时间", Def(TIP.nightTo, "06:00"), 0, 23, 1, function() return NM().to end, function(v) SetNight("to", v) end, H)',
    ],

    // 选项页按钮与提示
    ['open:SetSize(150, 24); open:SetPoint("TOPLEFT", L.PAD, L.y); open:SetText("Open Fogger")', 'open:SetSize(150, 24); open:SetPoint("TOPLEFT", L.PAD, L.y); open:SetText("打开 Fogger")'],
    [
      'L.Tip(open, "Open Fogger", "Opens the panel with the fog, graphics and weather settings. You can also type /fg.")',
      'L.Tip(open, "打开 Fogger", "打开包含体积雾、画质与天气设置的主面板（也可直接输入 /fg）。")',
    ],
    ['center:SetSize(150, 24); center:SetPoint("LEFT", open, "RIGHT", 8, 0); center:SetText("Center the panel")', 'center:SetSize(150, 24); center:SetPoint("LEFT", open, "RIGHT", 8, 0); center:SetText("居中面板")'],
    [
      'L.Tip(center, "Center the panel", "Puts the Fogger panel back in the middle of the screen, in case it ended up somewhere hard to reach.")',
      'L.Tip(center, "居中面板", "将 Fogger 面板重置到屏幕中央，防止面板被拖出可视区域。")',
    ],
    ['restore:SetSize(150, 24); restore:SetPoint("LEFT", center, "RIGHT", 8, 0); restore:SetText("Restore defaults")', 'restore:SetSize(150, 24); restore:SetPoint("LEFT", center, "RIGHT", 8, 0); restore:SetText("恢复默认外观")'],
    [
      'L.Tip(restore, "Restore defaults", "Puts the look of the panel (style, size, opacity, lock, minimap button, font and text size) back to how it was when Fogger was installed. Your fog, graphics and weather settings are not touched.")',
      'L.Tip(restore, "恢复默认外观", "将面板风格、缩放、透明度、锁定、小地图按钮、字体与文字大小恢复为初始默认；不会改动你的去雾、画质与天气设置。")',
    ],

    // 底层变量区说明
    ['G.BoxStart("Game settings")', 'G.BoxStart("游戏底层设置")'],
    [
      'note:SetText("Every game setting Fogger works with, one by one. A setting you move here turns gold and stays as you set it, whatever the panel\'s buttons say. Right-click it to hand it back to the panel. Undo all and logging out give back your own values.")',
      'note:SetText("此处逐项列出 Fogger 管理的所有游戏 CVar 变量。手动拖动过的项目会变为金色并锁定为你的指定值（优先于主面板预设）；右键点击可交还主面板统一控制。点击「全部还原」或登出游戏均会恢复原值。")',
    ],
    ['local ONOFF = function(v) return v >= 1 and "On" or "Off" end', 'local ONOFF = function(v) return v >= 1 and "开启" or "关闭" end'],
    [
      'local tip = what .. "\\n\\n|cff9aa0a8Right-click: hand it back to the panel.|r"',
      'local tip = what .. "\\n\\n|cff9aa0a8右键点击：交还面板统一控制。|r"',
    ],
    [
      'help:SetText("Chat commands: /fg opens the panel, /fg toggle turns fog clearing on or off,\\n/fg off, /fg low, /fg medium, /fg high set fog clearing, /fg help lists everything.\\nKey bindings: Game Menu > Options > Keybindings > AddOns > Fogger.")',
      'help:SetText("聊天命令：/fg 打开面板，/fg toggle 开关去雾，/fg off | low | medium | high 设置去雾档位，/fg help 查看全部命令。\\n按键绑定：游戏菜单 > 选项 > 按键绑定 > 插件 > Fogger (去体积雾)。")',
    ],
    [
      'if InCombatLockdown() then return print("|cffffc040Fogger|r: the options can\'t open during combat.") end',
      'if InCombatLockdown() then return print("|cffffc040Fogger|r: 战斗中无法打开设置界面。") end',
    ],

    // 登录与命令行提示
    [
      'print(("|cffffc040Fogger|r updated to %s. Type /fg to open it."):format(ver))',
      'print(("|cffffc040Fogger|r 已更新至 %s。输入 /fg 打开面板。"):format(ver))',
    ],
    [
      'print(("|cffffc040Fogger|r %s is ready. Type /fg to open it, or /fg help for all commands."):format(ver))',
      'print(("|cffffc040Fogger|r %s 已就绪。输入 /fg 打开面板，或输入 /fg help 查看全部命令。"):format(ver))',
    ],
    ['"/fg - open or close the Fogger panel",', '"/fg - 打开或关闭 Fogger 面板",'],
    ['"/fg toggle - turn fog clearing on or off",', '"/fg toggle - 开关体积雾清除",'],
    ['"/fg off | low | medium | high - set fog clearing",', '"/fg off | low | medium | high - 设置体积雾清除强度",'],
    ['"/fg night off | auto | on - night mode",', '"/fg night off | auto | on - 设置夜间模式",'],
    ['"/fg options - open Fogger\'s options",', '"/fg options - 打开 Fogger 选项页",'],
    ['"/fg status - show the game settings Fogger looks after",', '"/fg status - 显示当前各项受管 CVar 状态",'],
    ['return print("Fogger: " .. n .. " settings")', 'return print("Fogger: 共找到 " .. n .. " 项设置")'],
    ['if not real or C_CVar.GetCVar(real) == nil then return print("Fogger: no setting called " .. setName) end', 'if not real or C_CVar.GetCVar(real) == nil then return print("Fogger: 未找到名为 " .. setName .. " 的设置") end'],
    ['print("Fogger: fog " .. (MODE_NAME[Frames()] or "?") .. ", " .. table.concat(out, ", "))', 'print("Fogger: 去雾 " .. (MODE_NAME[Frames()] or "?") .. ", " .. table.concat(out, ", "))'],
    [
      'return Say(("night mode %s%s, game time %02d:%02d"):format(NM().mode, NightActive() and " (on now)" or "", h or 0, m or 0))',
      'return Say(("夜间模式 %s%s，游戏时间 %02d:%02d"):format(NM().mode, NightActive() and "（当前生效）" or "", h or 0, m or 0))',
    ],
    ['elseif msg == "toggle" then ToggleFog(); Say("fog clearing " .. (MODE_NAME[Frames()] or "?"))', 'elseif msg == "toggle" then ToggleFog(); Say("体积雾清除：" .. (MODE_NAME[Frames()] or "?"))'],
    ['elseif WORDS[msg] then Put("fog", WORDS[msg]); Say("fog clearing " .. MODE_NAME[WORDS[msg]])', 'elseif WORDS[msg] then Put("fog", WORDS[msg]); Say("体积雾清除：" .. MODE_NAME[WORDS[msg]])'],
  ];

  let missCount = 0;
  for (const [from, to] of replacements) {
    if (!lua.includes(from)) {
      missCount++;
      console.warn(`[Warn] Fogger zhCN replacement missed: ${from.slice(0, 80)}`);
      continue;
    }
    lua = lua.replaceAll(from, to);
  }
  if (missCount > 0) {
    console.warn(`[Warn] Fogger zhCN patch finished with ${missCount} missed replacement(s).`);
  }

  zip.file('Fogger/Fogger.lua', lua);
}
