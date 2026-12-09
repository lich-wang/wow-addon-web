export async function patchQuestie(zip) {
  const tocFiles = [
    'Questie/Questie.toc',
    'Questie/Questie_Forever.toc',
    'Questie/Questie_Camelot.toc',
    'Questie/Questie_Vanilla.toc',
    'Questie/Questie_TBC.toc',
    'Questie/Questie_Wrath.toc',
    'Questie/Questie_Mists.toc',
  ];

  // 从上游 Forever TOC 读取真实版本号，避免在 Questie.toc 中手工写死版本
  let upstreamVersion = '';
  const foreverToc = zip.file('Questie/Questie_Forever.toc');
  if (foreverToc) {
    const m = (await foreverToc.async('string')).match(/^##\s*Version:\s*(.+?)\s*$/m);
    if (m) upstreamVersion = m[1].startsWith('v') ? m[1] : `v${m[1]}`;
  }

  for (const tocPath of tocFiles) {
    const f = zip.file(tocPath);
    if (!f) continue;
    let toc = await f.async('string');

    if (tocPath === 'Questie/Questie.toc') {
      // Make fallback Questie.toc friendly for addon scanners while keeping Forever/Classic metadata clean
      const titleVersion = upstreamVersion ? ` ${upstreamVersion}` : '';
      const versionLine = upstreamVersion ? `\n## Version: ${upstreamVersion} (Forever 专版)` : '';
      toc = toc
        .replace('## Interface: 00000', '## Interface: 16001')
        .replace(
          '## Title: Questie|cFFFF0000 game client not supported|r',
          `## Title: Questie|cFF00FF00${titleVersion}|r\n## Title-zhCN: |cff00ff00[任务]|r Questie Forever (全知地图任务雷达)${versionLine}\n## Author: Questie Team`
        )
        .replace('## Notes: Questie only supports Classic official servers.', '## Notes: A standalone Classic & Forever QuestHelper\n## Notes-zhCN: 魔兽世界无限服与怀旧服全知任务雷达！自动读取角色已完成任务并隐藏，智能过滤前置未解锁任务，在大地图与小地图精准标注可接任务、怪物刷新点与掉落归属。');
    } else if (!toc.includes('Title-zhCN')) {
      toc = toc
        .replace(/## Title: (.*)/, '## Title: $1\n## Title-zhCN: |cff00ff00[任务]|r Questie Forever (全知地图任务雷达)')
        .replace(/## Notes-zhCN: (.*)/, '## Notes-zhCN: 魔兽世界无限服与怀旧服全知任务雷达！自动读取角色已完成任务并隐藏，智能过滤前置未解锁任务，精准标注可接任务与怪物掉落。');
    }
    zip.file(tocPath, toc);
  }
}

/**
 * QuestieDB 打包时保留的本地化语言。
 *
 * 上游 baked 模式把 9 种语言的实体翻译全部内嵌进 `QuestieDB_Forever.toc` 的
 * `## X-l10n-<locale>-<Type>` 元数据键里，压缩后 7.66 MiB。桌面端旧版走 4 MiB 单批的
 * JSON IPC 分批安装，单个 `.toc` 超过 4 MiB 就只能整块作为「不可再拆的单条目批次」发送，
 * 既慢又会在日志里留告警。本站只服务中文用户，因此只保留 zhCN。
 *
 * 安全前提（已核对 `QuestieDB/src/l10n/overlay.lua`）：
 * - `loadLocaleBlocks()` 对 `overlay.localeIndex[locale]` 为 nil 的语言直接返回空表，
 *   不回退去找块，所以被砍掉的语言不会触发 `missing localization block` 报错；
 * - 但 `overlay.available` 由 `X-l10n-Version` 决定，且 `availableTypes` 里的每种实体
 *   都会强制要求对应语言的块存在。因此**必须同时把 `config.locales` 收窄**，否则
 *   被砍语言的客户端仍会走到 error 分支。
 */
export const QUESTIE_DB_KEPT_LOCALES = ['zhCN'];

/** TOC 里本地化元数据键的形状：`## X-l10n-<locale>-<Type>[-<chunk>]: ...` */
const L10N_KEY_RE = /^##\s*X-l10n-([A-Za-z]{4})-([A-Za-z]+)(?:-(\d+))?\s*:/;

/**
 * 从 QuestieDB 的 TOC 中删掉未保留语言的 `X-l10n-*` 元数据块，并同步收窄
 * `QuestieDB/src/config.lua` 的 `config.locales`。
 *
 * @param {import('jszip')} zip 已合并 QuestieDB 的插件包
 * @param {string[]} [keepLocales] 保留的语言，默认只留 zhCN
 * @returns {Promise<{ removedKeys: number, keptLocales: string[], droppedLocales: string[] }>}
 */
export async function pruneQuestieDBLocales(zip, keepLocales = QUESTIE_DB_KEPT_LOCALES) {
  const keep = new Set(keepLocales);
  const tocPaths = ['QuestieDB/QuestieDB_Forever.toc', 'QuestieDB/QuestieDB_Camelot.toc'];
  const present = new Map(); // 每个 TOC 路径 -> 该 TOC 里出现的语言集合

  for (const tocPath of tocPaths) {
    const file = zip.file(tocPath);
    if (!file) continue;
    const text = await file.async('string');
    const locales = new Set();
    for (const line of text.split(/\r?\n/)) {
      const m = L10N_KEY_RE.exec(line);
      if (m) locales.add(m[1]);
    }
    present.set(tocPath, locales);
  }

  if (present.size === 0) {
    return { removedKeys: 0, keptLocales: [], droppedLocales: [] };
  }

  // 上游若改了 TOC 格式（例如换掉 X-l10n- 前缀），这里必须炸出来，
  // 而不是静默跳过、留下一个体积翻倍的包。
  const allLocales = new Set();
  for (const locales of present.values()) for (const l of locales) allLocales.add(l);
  if (allLocales.size === 0) {
    throw new Error(
      '[QuestieDB] QuestieDB TOC 中未找到任何 ## X-l10n-<locale>-<Type> 元数据块，' +
        '上游格式可能已变更；请先核对 QuestieDB/src/config.lua 与 overlay.lua 再更新裁剪逻辑。'
    );
  }

  const dropped = [...allLocales].filter((l) => !keep.has(l));
  for (const locale of keep) {
    if (!allLocales.has(locale)) {
      throw new Error(
        `[QuestieDB] 要求保留的本地化语言 ${locale} 在上游 TOC 中不存在（实际有：${[...allLocales].join(', ')}）`
      );
    }
  }

  // ---- config.locales 校验与收窄 ----
  // 先校验再改写：无论是否需要裁剪 TOC，配置都必须与保留语言严格一致。
  // 只跳过 TOC 改写、不跳过配置处理——否则「TOC 已只剩 zhCN、config 仍声明 9 种」这种
  // 半同步状态会被静默放过，客户端照样触发 missing localization block。
  const cfgPath = 'QuestieDB/src/config.lua';
  const cfgFile = zip.file(cfgPath);
  if (!cfgFile) {
    throw new Error(
      `[QuestieDB] 未找到 ${cfgPath}，无法收窄 config.locales；` +
        '缺少这一步会让被裁剪语言的客户端触发 "missing localization block" 报错。'
    );
  }
  const cfg = await cfgFile.async('string');
  const cfgMatch = /config\.locales\s*=\s*\{([^}]*)\}/.exec(cfg);
  if (!cfgMatch) {
    throw new Error(`[QuestieDB] ${cfgPath} 中未找到 config.locales 定义，上游格式可能已变更`);
  }
  const declared = [...cfgMatch[1].matchAll(/"([A-Za-z]{4})"/g)].map((m) => m[1]);
  if (declared.length === 0) {
    throw new Error(`[QuestieDB] ${cfgPath} 的 config.locales 为空，拒绝继续裁剪`);
  }
  // 逐项校验每个保留语言都真的声明在 config.locales 里。只检查 nextDeclared 非空是不够的：
  // keep=[zhCN,zhTW] 而 config 只有 zhCN 时，nextDeclared 非空会放行，zhTW 被静默丢弃。
  const missingInConfig = [...keep].filter((l) => !declared.includes(l));
  if (missingInConfig.length > 0) {
    throw new Error(
      `[QuestieDB] 要求保留的本地化语言 ${missingInConfig.join(', ')} 不在 ${cfgPath} 的 config.locales 中` +
        `（声明为：${declared.join(', ')}）`
    );
  }
  const nextDeclared = declared.filter((l) => keep.has(l));

  // ---- TOC 改写（仅在确有语言需要删除时执行） ----
  const removedKeyNames = new Set();
  if (dropped.length > 0) {
    const dropRe = new RegExp(`^##\\s*X-l10n-(${dropped.join('|')})-`);
    // 按「元数据键」去重计数：Forever / Camelot 两份副本内容一致，同一条键会出现两次，
    // 日志里报 2× 会让人误判裁剪效果。
    const rewritten = new Map();

    for (const tocPath of present.keys()) {
      const text = await zip.file(tocPath).async('string');
      const keptLines = text.split(/\r?\n/).filter((line) => {
        if (!dropRe.test(line)) return true;
        removedKeyNames.add(line.slice(0, line.indexOf(':')).trim());
        return false;
      });
      rewritten.set(tocPath, keptLines.join('\n'));
    }

    for (const [tocPath, text] of rewritten) {
      zip.file(tocPath, text);
    }

    // Forever 与 Camelot 必须保持字节一致（客户端优先加载 Camelot，不一致会半更新报错）
    if (rewritten.size === 2) {
      const [a, b] = [...rewritten.values()];
      if (a !== b) {
        throw new Error(
          '[QuestieDB] 裁剪后 QuestieDB_Forever.toc 与 QuestieDB_Camelot.toc 内容不一致'
        );
      }
    }
  }

  // 收窄 config.locales：保留语言按上游原有顺序，避免打乱生成的块顺序
  const nextCfg = cfg.replace(
    cfgMatch[0],
    `config.locales = { ${nextDeclared.map((l) => `"${l}"`).join(', ')} }`
  );
  if (nextCfg !== cfg) zip.file(cfgPath, nextCfg);

  return { removedKeys: removedKeyNames.size, keptLocales: nextDeclared, droppedLocales: dropped };
}

export async function patchQuestieDB(zip) {
  const dbTocs = ['QuestieDB/QuestieDB_Forever.toc', 'QuestieDB/QuestieDB_Camelot.toc'];
  for (const tocPath of dbTocs) {
    const f = zip.file(tocPath);
    if (!f) continue;
    let toc = await f.async('string');
    if (!toc.includes('Title-zhCN')) {
      toc = toc
        .replace(/## Title: (.*)/, '## Title: $1\n## Title-zhCN: |cff00ff00[任务]|r QuestieDB (无限服任务数据库)')
        .replace(/## Notes: (.*)/, '## Notes: $1\n## Notes-zhCN: Questie 无限服专属离线任务、NPC、物体与全量中文数据库模块。');
      zip.file(tocPath, toc);
    }
  }
  // 不再额外生成 QuestieDB/QuestieDB.toc 副本：这份 TOC 内嵌了 18 MB 的 Base64+CBOR 元数据，
  // 每多一份副本就要多压 ~8 MB，三份会把 zip 顶到 Cloudflare Pages 的 25 MiB 单文件上限
  // （实测 25.6 MiB 直接部署失败）。客户端按 flavor 选 Forever / Camelot，仓库内也没有读取
  // QuestieDB.toc 的代码，保留 Forever + Camelot 两份即可。
  const foreverToc = zip.file('QuestieDB/QuestieDB_Forever.toc');
  if (foreverToc) {
    const content = await foreverToc.async('string');
    // 将 QuestieDB 版本同步写入 Questie/Questie.toc 的 ## Version，确保本地扫描与版本清单一致
    const dbMatch = content.match(/^##\s*Version:\s*(.+?)\s*$/m);
    if (dbMatch) {
      const rawDbVer = dbMatch[1].replace(/-forever$/i, '').trim();
      const dbVer = rawDbVer.startsWith('v') ? rawDbVer : `v${rawDbVer}`;
      const mainTocFile = zip.file('Questie/Questie.toc');
      if (mainTocFile) {
        let mainToc = await mainTocFile.async('string');
        if (!/\bDB\s*v?\d+/i.test(mainToc)) {
          mainToc = mainToc.replace(
            /^(##\s*Version:\s*[^\r\n]+?)(\s*\(Forever 专版\))?\s*$/m,
            (_, prefix, suffix = '') => `${prefix} + DB ${dbVer}${suffix}`
          );
          zip.file('Questie/Questie.toc', mainToc);
        }
      }
    }
  }
}
