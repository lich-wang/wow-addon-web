import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { WoWSimulatorRuntime } from './runtime.js';
import { SAMPLE_WOWF_DATA_LUA } from './sample-data.js';
import { stripWoWFormatting } from './text-measure.js';
import { generateHtmlReport } from './html-report.js';
import { buildWoWFDataset, normalizeWowfDatasetText, generateWoWFDataLua } from '../locales/wowf.js';

// 坐标数值：兼容整点/多位小数、半角/全角逗号，用于校验可见文案中不得残留坐标
const COORD_TEXT_PATTERN = /\b\d{1,3}(?:\.\d+)?\s*[,，]\s*\d{1,3}(?:\.\d+)?\b/;

// 声望/金币等千位分组（3,000 / 9,000）不是坐标：先去掉分组逗号再检测，
// 避免把「还差 5,750」这类数值误判成裸坐标；`47, 56` 与 `47.8,56.3` 仍会命中。
const stripThousandSeparators = (text) => String(text ?? '').replace(/(\d)[,，](?=\d{3}(?!\d))/g, '$1');
const hasBareCoord = (text) => COORD_TEXT_PATTERN.test(stripThousandSeparators(text));

// 数据文件判定：兼容 Data.lua、Data/Data.lua 子目录以及 `Data.lua (source)` 合成文件名
const isDataLuaFile = (f) => /^data\.lua/i.test(path.basename(f.filename)) || /^data\.lua/i.test(f.filename);

function parseArgs(argv) {
  const opts = {
    addonDir: path.resolve('addons/WoWF'),
    wowDir: '',
    level: 25,
    classKey: 'MAGE',
    faction: 'Alliance',
    slash: ['/wowf', '/wowf route', '/wowf dungeon', '/wowf bis', '/wowf class', '/wowf macro', '/wowf news', '/wowf cmd', '/wowf arb'],
    html: path.resolve('.cache/wow-ui-sim-report.html'),
    assert: false,
    strictData: false,
  };
  let customSlash = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--addon-dir' && argv[i + 1]) opts.addonDir = path.resolve(argv[++i]);
    else if (a === '--wow-dir' && argv[i + 1]) opts.wowDir = path.resolve(argv[++i]);
    else if (a === '--level' && argv[i + 1]) opts.level = Number(argv[++i]) || 25;
    else if (a === '--class' && argv[i + 1]) opts.classKey = String(argv[++i]).toUpperCase();
    else if (a === '--faction' && argv[i + 1]) opts.faction = argv[++i];
    else if (a === '--slash' && argv[i + 1]) customSlash.push(argv[++i]);
    else if (a === '--html' && argv[i + 1]) opts.html = path.resolve(argv[++i]);
    else if (a === '--no-html') opts.html = '';
    else if (a === '--assert') opts.assert = true;
    else if (a === '--strict-data') opts.strictData = true;
  }
  if (customSlash.length > 0) opts.slash = customSlash;
  return opts;
}

function parseTocLuaOrder(tocContent) {
  const files = [];
  for (const rawLine of tocContent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.toLowerCase().endsWith('.lua')) files.push(line.replace(/\\/g, '/'));
  }
  return files;
}

async function resolveAddonFiles(opts) {
  let targetDir = opts.addonDir;
  if (opts.wowDir) {
    const candidate = path.join(opts.wowDir, 'Interface', 'AddOns', 'WoWF');
    if (fs.existsSync(candidate)) targetDir = candidate;
  }

  const addonName = path.basename(targetDir);
  const files = [];
  const tocPath = fs.readdirSync(targetDir).find((f) => f.toLowerCase().endsWith('.toc'));

  if (tocPath) {
    const tocText = fs.readFileSync(path.join(targetDir, tocPath), 'utf8');
    for (const rel of parseTocLuaOrder(tocText)) {
      const full = path.join(targetDir, rel);
      if (!fs.existsSync(full)) {
        if (path.basename(rel).toLowerCase() === 'data.lua' && !opts.strictData) continue;
        throw new Error(`TOC 中声明的文件不存在：${rel}`);
      }
      files.push({ filename: rel, content: fs.readFileSync(full, 'utf8') });
    }
  } else {
    for (const f of fs.readdirSync(targetDir)) {
      if (f.toLowerCase().endsWith('.lua')) {
        files.push({ filename: f, content: fs.readFileSync(path.join(targetDir, f), 'utf8') });
      }
    }
  }

  // 默认仓库源码目录在非严格模式下始终由当前提交快照在内存中生成 Data.lua（跳过本机 QuestieDB 缓存），让 HTML 预览与回归共用同一份最新数据
  const isDefaultRepoAddon = !opts.wowDir && opts.addonDir === path.resolve('addons/WoWF');
  const hasDataLua = files.some((f) => path.basename(f.filename).toLowerCase() === 'data.lua');
  if (!hasDataLua && addonName.toLowerCase() === 'wowf') {
    let dataLua = '';
    let source = '';
    if (isDefaultRepoAddon && !opts.strictData) {
      const dataset = await buildWoWFDataset(path.resolve('.cache'), () => ({}), { useSnapshotOnly: true });
      normalizeWowfDatasetText(dataset);
      dataLua = generateWoWFDataLua(dataset);
      source = 'in-memory';
    } else {
      const zipPath = path.resolve('public/addons/wowf.zip');
      if (fs.existsSync(zipPath)) {
        const zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
        const entry = zip.file('WoWF/Data.lua');
        if (entry) {
          dataLua = await entry.async('string');
          source = 'public/addons/wowf.zip';
        }
      }
      if (!dataLua) {
        if (opts.strictData) {
          throw new Error(`--strict-data 模式下缺少真实的 WoWF/Data.lua（未在 ${zipPath} 中找到）`);
        }
        dataLua = SAMPLE_WOWF_DATA_LUA;
        source = '内置演示 Data.lua';
      }
    }
    files.unshift({ filename: `Data.lua (${source})`, content: dataLua });
  }

  return { addonName, targetDir, files };
}

function isFrameTreeShown(frame, frames) {
  let cur = frame;
  while (cur) {
    if (!cur.shown) return false;
    cur = cur.parentId ? frames[cur.parentId] : null;
  }
  return true;
}

function summarizeCards(snapshot) {
  const cards = [];
  for (const f of Object.values(snapshot.frames)) {
    if (!isFrameTreeShown(f, snapshot.frames) || f.frameType !== 'Frame' || !f.backdrop) continue;
    if (f.name === 'WoWFMainFrame') continue;
    const texts = f.fontStrings
      .map((id) => snapshot.fontStrings[id])
      .filter((fs) => fs && fs.shown && fs.text)
      .map((fs) => stripWoWFormatting(fs.text));
    if (texts.length > 0) {
      cards.push({ title: texts[0], body: texts.slice(1).join('\n') });
    }
  }
  return cards;
}

// 职业任务链标签：旧版路线里程碑卡「Lv.N …·法师职业任务]」与阶段卡「★Lv.N 法师专属职业任务链]」。
// 现在链只在「职业与天赋」页展示，路线页不应再出现；解析器同时识别新版任务链卡片标题与步数格式，
// 避免只换一种展示格式就绕过回归。
const CHAIN_TAG_RE = /\[★?Lv\.(\d+) ([^\]\n]*?)(?:专属职业任务链|专属任务链|职业任务)\]/g;

// 新版「职业与天赋」页任务链卡片：标题含「职业任务链与坐标指引」，正文为「Lv.30–40 职业任务链 (5 步)」
const CLASS_CHAIN_CARD_TITLE = '职业任务链与坐标指引';
const CLASS_CHAIN_RANGE_RE = /Lv\.(\d+)[–-](\d+) 职业任务链 \((\d+) 步\)/g;

// 旧版路线页同一任务链在里程碑卡与阶段卡里的标签前缀不同（「天裔 (联盟)·法师」vs「法师」），
// 因此链身份用「等级 + 归一化职业名」：取标签最后一个「·」后的部分，忽略种族/路线前缀。
function normalizeChainOwner(label) {
  const parts = String(label || '').split('·');
  return parts[parts.length - 1].replace(/专属$/, '').trim();
}

function collectChainKeys(cards) {
  // key = 链身份，value = 出现过的卡片下标集合
  const chainKeys = new Map();
  const record = (key, idx) => {
    if (!chainKeys.has(key)) chainKeys.set(key, new Set());
    chainKeys.get(key).add(idx);
  };
  cards.forEach((c, idx) => {
    const title = String(c.title || '');
    const body = String(c.body || '');
    for (const m of body.matchAll(CHAIN_TAG_RE)) {
      record(`${m[1]}|${normalizeChainOwner(m[2])}`, idx);
    }
    if (title.includes(CLASS_CHAIN_CARD_TITLE)) {
      record(`card|${CLASS_CHAIN_CARD_TITLE}`, idx);
    }
    for (const m of body.matchAll(CLASS_CHAIN_RANGE_RE)) {
      record(`range|${m[1]}|${m[2]}`, idx);
    }
  });
  return chainKeys;
}

function analyzeRouteDedupe(cards) {
  const chainKeys = collectChainKeys(cards);
  return {
    chainKeys,
    dupChains: [...chainKeys.entries()].filter(([, set]) => set.size > 1),
    zoneBlockCards: cards.filter((c) => String(c.body || '').includes('本阶段适龄练级区域')),
  };
}

// 自检：确保「重复链 → 报错」「同等级但不同职业 → 不报错」两个方向都被覆盖
// 自检：千位分组（声望/金币）不应被当成裸坐标，坐标格式仍要能命中
function selfTestBareCoord() {
  const cases = [
    ['47, 56', true],
    ['47.8,56.3', true],
    ['47,56', true],
    ['还差 5,750', false],
    ['需友善 3,000 后交付', false],
    ['9,000', false],
    ['3,000,000', false],
  ];
  for (const [text, expected] of cases) {
    if (hasBareCoord(text) !== expected) {
      return `裸坐标检测自检失败：${text}（期望 ${expected ? '命中' : '不命中'}）`;
    }
  }
  return null;
}

// 自检：确保「重复链 → 判定重复」「同等级但不同职业 → 不误报」「新版卡片/步数格式 → 能识别」
function selfTestRouteDedupe() {
  const cases = [
    {
      name: '旧版同一任务链跨卡重复',
      cards: [{ body: '[Lv.20 人类·法师职业任务]' }, { body: '[★Lv.20 法师专属职业任务链]' }],
      expectDetected: true,
      expectDup: true,
    },
    {
      name: '同等级但不同职业的两条链',
      cards: [{ body: '[Lv.20 人类·法师职业任务]' }, { body: '[Lv.20 人类·战士职业任务]' }],
      expectDetected: true,
      expectDup: false,
    },
    {
      name: '新版职业任务链卡片出现在路线页',
      cards: [{ title: '[任务链] 法师·奥术 职业任务链与坐标指引', body: 'Lv.30–40 职业任务链 (5 步)' }],
      expectDetected: true,
      expectDup: false,
    },
    {
      name: '仅正文步数格式也能识别',
      cards: [{ title: 'Lv.30–40 升级路线阶段', body: 'Lv.35–40 职业任务链 (6 步)' }],
      expectDetected: true,
      expectDup: false,
    },
    {
      name: '普通职业关键任务不误报',
      cards: [{ title: 'Lv.30 阶段', body: '[★法师职业任务] [奥达曼的能量源]' }],
      expectDetected: false,
      expectDup: false,
    },
  ];
  for (const c of cases) {
    const result = analyzeRouteDedupe(c.cards);
    const detected = result.chainKeys.size > 0;
    const dup = result.dupChains.length > 0;
    if (detected !== c.expectDetected || dup !== c.expectDup) {
      return `去重自检失败：${c.name}（期望 detected=${c.expectDetected} / dup=${c.expectDup}，实际 detected=${detected} / dup=${dup}）`;
    }
  }
  return null;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { addonName, targetDir, files } = await resolveAddonFiles(opts);

  console.log(`[WoW UI Simulator] Addon: ${addonName} (${targetDir})`);
  console.log(`[WoW UI Simulator] Character: Lv.${opts.level} ${opts.faction} ${opts.classKey}`);
  console.log(`[WoW UI Simulator] Loading ${files.length} Lua files...`);

  const rt = new WoWSimulatorRuntime({
    level: opts.level,
    classKey: opts.classKey,
    faction: opts.faction,
  });
  rt.loadAddon(addonName, files);

  const captures = [];
  let assertionFailed = false;
  for (const cmd of opts.slash) {
    rt.runSlashCommand(cmd);
    const snap = rt.getSnapshot();
    captures.push({ label: cmd, snapshot: snap });
    const cards = summarizeCards(snap);
    console.log(`\n=== ${cmd} (Cards: ${cards.length}, Lua Errors: ${snap.luaErrors.length}) ===`);
    if (opts.assert && cards.length === 0) {
      console.error(`[Assert Failed] ${cmd} rendered 0 cards!`);
      assertionFailed = true;
    }
    // 坐标只允许存在于链接载荷与悬停 Tooltip 中；卡片标题/正文不得出现裸坐标数值
    if (opts.assert) {
      for (const c of cards) {
        const leaked = [c.title, c.body].find((t) => hasBareCoord(t));
        if (leaked) {
          console.error(`[Assert Failed] ${cmd} 仍渲染出裸坐标: ${String(leaked).slice(0, 160)}`);
          assertionFailed = true;
          break;
        }
      }
      for (const m of snap.chatMessages) {
        const plain = stripWoWFormatting(m.text);
        if (hasBareCoord(plain)) {
          console.error(`[Assert Failed] ${cmd} 聊天框仍输出裸坐标: ${plain.slice(0, 160)}`);
          assertionFailed = true;
          break;
        }
      }
    }
    if (opts.assert && cmd === '/wowf route') {
      // 职业任务链只在「职业与天赋」页展示：升级路线页不得再渲染同一批链。
      // 同时识别旧版「Lv.N …职业任务]」标签、新版「职业任务链与坐标指引」卡片标题
      // 与「Lv.30–40 职业任务链 (5 步)」步数格式，避免换一种展示方式就绕过回归。
      const { chainKeys, dupChains, zoneBlockCards } = analyzeRouteDedupe(cards);
      if (chainKeys.size > 0 || dupChains.length > 0) {
        console.error(
          `[Assert Failed] /wowf route 仍渲染职业任务链：${[...chainKeys.keys()].join('、')}（应只在「职业与天赋」页出现）`
        );
        assertionFailed = true;
      }
      // 阶段卡里也不能再出现「[★法师职业任务]」这类职业专属任务标签
      const classQuestTagCards = cards.filter((c) => /\[★[^\]]*职业任务\]/.test(c.body));
      if (classQuestTagCards.length > 0) {
        console.error(
          `[Assert Failed] /wowf route 阶段卡仍渲染职业专属任务：${classQuestTagCards.map((c) => c.title).join('、')}`
        );
        assertionFailed = true;
      }
      // 本阶段适龄练级区域详细清单只给当前阶段一张卡，避免每张阶段卡重复同一批区域
      if (zoneBlockCards.length > 1) {
        console.error(
          `[Assert Failed] /wowf route 「本阶段适龄练级区域」出现在 ${zoneBlockCards.length} 张卡片里（应仅当前阶段卡）`
        );
        assertionFailed = true;
      }
    }
    if (opts.assert && cmd === '/wowf dungeon') {
      const dungeonCards = cards.filter((c) => c.body.includes('副本入口位置'));
      if (dungeonCards.length === 0) {
        console.error('[Assert Failed] /wowf dungeon rendered 0 dungeon cards!');
        assertionFailed = true;
      }
      const withQuestSection = dungeonCards.filter((c) => c.body.includes('必接副本任务 ('));
      if (withQuestSection.length === 0) {
        console.error('[Assert Failed] /wowf dungeon rendered 0 cards with 必接副本任务!');
        assertionFailed = true;
      }
    }
    if (opts.assert && cmd === '/wowf news') {
      // 普通数据只要求公告卡片存在；坐标链接化由下方已知含坐标的 coordMockLua 回归专门验证
      if (!cards.some((c) => c.title.includes('公告'))) {
        console.error('[Assert Failed] /wowf news 未渲染出公告卡片（检查样例/真实 Data.lua）!');
        assertionFailed = true;
      }
    }
    if (opts.assert && cmd === '/wowf bis') {
      // 只认「真的渲染出配装方案」：`[BiS配装] 暂无匹配数据` 这类占位卡既有前缀又不含「数据或引擎未加载」，
      // 光凭这两点会放过空报告。正常总览一定会带「当前方案:」，即使没有待提升装备也能通过。
      const hasPlaceholder = cards.some((c) => c.title.includes('数据或引擎未加载') || c.title.includes('暂无匹配数据'));
      const hasOverview = cards.some(
        (c) => c.title.includes('[BiS配装]') && `${c.title}\n${c.body}`.includes('当前方案:')
      );
      if (hasPlaceholder || !hasOverview) {
        console.error('[Assert Failed] /wowf bis 主预览未能加载当前源码对应 BiS 数据（缺少「当前方案:」总览卡）!');
        assertionFailed = true;
      }
    }
    if (opts.assert && cmd === '/wowf cmd') {
      // 速查页必须真的渲染出命令卡片，且不得回退到通用斜杠命令或旧版 1.12 命令
      const withCommand = cards.filter((c) => c.body.includes('命令:'));
      if (withCommand.length === 0) {
        console.error('[Assert Failed] /wowf cmd 未渲染出任何命令卡片!');
        assertionFailed = true;
      }
      const banned = cards.find((c) => /\/afk|\/dnd|\/clearChat|旧版镜头|1\.12/.test(`${c.title}\n${c.body}`));
      if (banned) {
        console.error(`[Assert Failed] /wowf cmd 仍包含通用/旧版内容: ${banned.title.slice(0, 80)}`);
        assertionFailed = true;
      }
    }
    for (const c of cards.slice(0, 6)) {
      console.log(`  [Card] ${c.title.split('\n')[0]}`);
      const previewLines = c.body.split('\n').filter(Boolean).slice(0, 4);
      for (const l of previewLines) {
        console.log(`         ${l.slice(0, 100)}`);
      }
    }
  }

  const finalSnap = rt.getSnapshot();
  if (finalSnap.luaErrors.length > 0) {
    console.error('\n[Lua Errors Detected]');
    for (const e of finalSnap.luaErrors) {
      console.error(`  - [${e.source}] ${e.message}`);
    }
  } else {
    console.log('\n[✓] 0 Lua errors across all commands.');
  }

  if (opts.html) {
    fs.mkdirSync(path.dirname(opts.html), { recursive: true });
    fs.writeFileSync(opts.html, generateHtmlReport(captures), 'utf8');
    console.log(`[✓] Visual HTML report written to: ${opts.html}`);
  }

  rt.destroy();

  // Regression check: also verify Horde dungeon quests rendering
  if (opts.assert && addonName.toLowerCase() === 'wowf') {
    const hordeRt = new WoWSimulatorRuntime({
      level: opts.level,
      classKey: opts.classKey,
      raceKey: '兽人',
      faction: 'Horde',
    });
    hordeRt.loadAddon(addonName, files);
    hordeRt.runSlashCommand('/wowf dungeon');
    const hordeSnap = hordeRt.getSnapshot();
    const hordeCards = summarizeCards(hordeSnap).filter((c) => c.body.includes('副本入口位置'));
    const hordeWithQuests = hordeCards.filter((c) => c.body.includes('必接副本任务 ('));
    if (hordeSnap.luaErrors.length > 0 || hordeCards.length === 0 || hordeWithQuests.length === 0) {
      console.error(
        `[Assert Failed] Horde /wowf dungeon regression failed (errors=${hordeSnap.luaErrors.length}, cards=${hordeCards.length}, withQuests=${hordeWithQuests.length})`
      );
      assertionFailed = true;
    } else {
      console.log(`[✓] Horde regression check passed (${hordeWithQuests.length}/${hordeCards.length} dungeon cards with quests).`);
    }
    hordeRt.destroy();
  }

  // Sample-data dedupe regression: 用固定的样例角色验证「职业任务链只在「职业与天赋」页渲染」
  // 与「本阶段适龄练级区域只在当前阶段卡渲染一次」（内置演示数据含 classRunsByClass 与 altZones）。
  // 放在独立回归里，避免 --level / --faction 等自定义参数下（样例数据可能没有对应内容）误报。
  if (opts.assert && addonName.toLowerCase() === 'wowf') {
    const selfTestErr = selfTestRouteDedupe();
    if (selfTestErr) {
      console.error(`[Assert Failed] ${selfTestErr}`);
      assertionFailed = true;
    }
    const coordTestErr = selfTestBareCoord();
    if (coordTestErr) {
      console.error(`[Assert Failed] ${coordTestErr}`);
      assertionFailed = true;
    }
    const sampleFiles = [
      { filename: 'Data.lua (sample)', content: SAMPLE_WOWF_DATA_LUA },
      ...files.filter((f) => !isDataLuaFile(f)),
    ];
    const sampleCases = [
      { label: '人类/联盟/法师', level: 25, classKey: 'MAGE', raceKey: '人类', faction: 'Alliance' },
      { label: '兽人/部落/法师', level: 25, classKey: 'MAGE', raceKey: '兽人', faction: 'Horde' },
    ];
    let sampleFail = false;
    for (const c of sampleCases) {
      const srt = new WoWSimulatorRuntime({
        level: c.level,
        classKey: c.classKey,
        raceKey: c.raceKey,
        faction: c.faction,
      });
      srt.loadAddon(addonName, sampleFiles);
      srt.runSlashCommand('/wowf route');
      const snap = srt.getSnapshot();
      const cards = summarizeCards(snap);
      const { chainKeys, dupChains, zoneBlockCards } = analyzeRouteDedupe(cards);
      // 路线页不再渲染职业任务链；链只能在「职业与天赋」页出现
      srt.runSlashCommand('/wowf class');
      const classSnap = srt.getSnapshot();
      const classCards = summarizeCards(classSnap);
      const classChainCard = classCards.find((card) => card.title.includes('职业任务链与坐标指引'));
      if (
        snap.luaErrors.length > 0 ||
        classSnap.luaErrors.length > 0 ||
        chainKeys.size !== 0 ||
        dupChains.length > 0 ||
        zoneBlockCards.length !== 1 ||
        !classChainCard
      ) {
        sampleFail = true;
        console.error(
          `[Assert Failed] 样例去重回归 (${c.label}) failed (errors=${snap.luaErrors.length + classSnap.luaErrors.length}, routeChains=${chainKeys.size}, dup=${dupChains.length}, zoneBlocks=${zoneBlockCards.length}, classChainCard=${Boolean(classChainCard)})`
        );
      }
      srt.destroy();
    }
    if (sampleFail) assertionFailed = true;
    else console.log('[✓] 样例数据去重回归通过（职业任务链只在「职业与天赋」页、区域块只在当前阶段卡）。');
  }

  // Strict-data regression check: verify Lv.40 Alliance Mage sees Scarlet Monastery quests in real Data.lua
  if (opts.assert && opts.strictData && addonName.toLowerCase() === 'wowf') {
    const lv40Rt = new WoWSimulatorRuntime({
      level: 40,
      classKey: 'MAGE',
      raceKey: '人类',
      faction: 'Alliance',
    });
    lv40Rt.loadAddon(addonName, files);
    lv40Rt.runSlashCommand('/wowf dungeon');
    const lv40Snap = lv40Rt.getSnapshot();
    const smCards = summarizeCards(lv40Snap).filter((c) => c.title.includes('血色修道院'));
    const smWithQuests = smCards.filter((c) => c.body.includes('必接副本任务 ('));
    if (lv40Snap.luaErrors.length > 0 || smCards.length === 0 || smWithQuests.length === 0) {
      console.error(
        `[Assert Failed] Lv.40 Alliance Scarlet Monastery regression failed (errors=${lv40Snap.luaErrors.length}, smCards=${smCards.length}, smWithQuests=${smWithQuests.length})`
      );
      assertionFailed = true;
    } else {
      console.log(`[✓] Lv.40 Alliance Scarlet Monastery check passed (${smWithQuests.length}/${smCards.length} wings with quests).`);
    }
    lv40Rt.destroy();
  }

  // QuestieDB-only runtime test: verify WoWF.lua resolves quest names, NPCs, zones, and prereqs purely from _G.QuestDB / _G.NpcDB
  if (opts.assert && addonName.toLowerCase() === 'wowf') {
    const qdbRt = new WoWSimulatorRuntime({
      level: 40,
      classKey: 'MAGE',
      raceKey: '人类',
      faction: 'Alliance',
    });
    const questieMockLua = `
      NpcDB = {
        name = function(id)
          local t = { [3979] = "图书馆员麦伊·苍尘", [3980] = "虔诚的莱雷恩" }
          return t[id]
        end,
        zoneID = function(id)
          local t = { [3979] = 1537, [3980] = 267 }
          return t[id]
        end,
        spawns = function(id)
          local t = { [3979] = { [1537] = { { 74.6, 12.6 } } }, [3980] = { [267] = { { 51.5, 58.2 } } } }
          return t[id]
        end,
      }
      QuestDB = {
        name = function(id)
          local t = { [1050] = "泰坦神话", [1052] = "血色十字军之路", [1053] = "以圣光之名" }
          return t[id]
        end,
        questLevel = function(id)
          local t = { [1050] = 38, [1052] = 34, [1053] = 40 }
          return t[id]
        end,
        requiredLevel = function(id)
          local t = { [1050] = 28, [1052] = 34, [1053] = 34 }
          return t[id]
        end,
        startedBy = function(id)
          local t = { [1050] = { { 3979 } }, [1052] = { { 3980 } }, [1053] = { { 3980 } } }
          return t[id]
        end,
        finishedBy = function(id)
          local t = { [1050] = { { 3979 } }, [1052] = { { 3980 } }, [1053] = { { 3980 } } }
          return t[id]
        end,
        preQuestSingle = function(id)
          if id == 1053 then return { 1052 } end
          return nil
        end,
      }
      WoWF_Data = {
        meta = { version = "questiedb-only-test" },
        dungeons = {
          {
            id = "scarlet-monastery-library",
            name = "血色修道院图书馆",
            zone = "提瑞斯法林地",
            entranceZone = "提瑞斯法林地",
            entranceX = 85.2,
            entranceY = 32.1,
            minLevel = 34,
            maxLevel = 37,
            visit = 37,
            quests = {
              { id = 1050, faction = "alliance" },
              { id = 1053, faction = "alliance" },
            },
          },
        },
        routes = {},
        classes = { MAGE = { name = "法师", specs = { { key = "frost", name = "冰霜专精" } } } },
        macros = {},
        professions = {},
      }
    `;
    const coreFiles = files.filter((f) => !isDataLuaFile(f));
    qdbRt.loadAddon(addonName, [{ filename: 'QuestieDBMock.lua', content: questieMockLua }, ...coreFiles]);
    qdbRt.runSlashCommand('/wowf dungeon');
    const qdbSnap = qdbRt.getSnapshot();
    const smCard = summarizeCards(qdbSnap).find((c) => c.title.includes('血色修道院图书馆'));
    const hasQ1050 = smCard && smCard.body.includes('泰坦神话') && smCard.body.includes('图书馆员麦伊·苍尘');
    const hasQ1053 = smCard && smCard.body.includes('以圣光之名') && smCard.body.includes('血色十字军之路') && smCard.body.includes('虔诚的莱雷恩');
    if (qdbSnap.luaErrors.length > 0 || !hasQ1050 || !hasQ1053) {
      console.error(
        `[Assert Failed] QuestieDB-only runtime test failed (errors=${qdbSnap.luaErrors.length}, hasQ1050=${Boolean(hasQ1050)}, hasQ1053=${Boolean(hasQ1053)})`
      );
      assertionFailed = true;
    } else {
      console.log('[✓] QuestieDB-only runtime resolution test passed (1050 + 1053 chain resolved from QuestDB/NpcDB).');
    }
    qdbRt.destroy();
  }

  // Exclusive duplicate quest regression: 1203「加尔的剑」与无限服替换任务 81570「Jarl Needs a Blade」
  // 同时出现在尘泥沼泽区域任务链索引里，中文客户端只能取到 1203 的本地化名称，81570 会回落到英文名。
  if (opts.assert && addonName.toLowerCase() === 'wowf') {
    const dupRt = new WoWSimulatorRuntime({
      level: 40,
      classKey: 'MAGE',
      raceKey: '人类',
      faction: 'Alliance',
      zone: '尘泥沼泽',
      completedQuests: [1218],
    });
    const dupMockLua = `
      NpcDB = {
        name = function(id) local t = { [4792] = '"沼泽之眼"加尔' } return t[id] end,
        zoneID = function(id) local t = { [4792] = 15 } return t[id] end,
        spawns = function(id) local t = { [4792] = { [15] = { { 46.0, 60.0 } } } } return t[id] end,
      }
      QuestDB = {
        name = function(id)
          local t = { [1218] = "安抚香料", [1206] = "加尔和蜘蛛眼", [1203] = "加尔的剑", [81570] = "Jarl Needs a Blade" }
          return t[id]
        end,
        questLevel = function(id)
          local t = { [1218] = 35, [1206] = 35, [1203] = 35, [81570] = 35 }
          return t[id]
        end,
        requiredLevel = function(id)
          local t = { [1218] = 30, [1206] = 30, [1203] = 30, [81570] = 30 }
          return t[id]
        end,
        startedBy = function(id)
          local t = { [1218] = { { 4792 } }, [1206] = { { 4792 } }, [1203] = { { 4792 } }, [81570] = { { 4792 } } }
          return t[id]
        end,
        finishedBy = function(id) return { { 4792 } } end,
        preQuestSingle = function(id)
          local t = { [1206] = { 1218 }, [1203] = { 1206 } }
          return t[id]
        end,
        nextQuestInChain = function(id)
          local t = { [1218] = 1206, [1206] = 1203 }
          return t[id]
        end,
        exclusiveTo = function(id)
          local t = { [1203] = { 81570 }, [81570] = { 1203 } }
          return t[id]
        end,
      }
      WoWF_Data = {
        meta = { version = "exclusive-duplicate-test" },
        routes = {
          human = {
            name = "人类",
            faction = "alliance",
            bands = {
              { from = 35, to = 42, zone = "尘泥沼泽", hub = { name = "塞拉摩", x = 66.1, y = 51.5 }, quests = {} },
            },
          },
        },
        classes = { MAGE = { name = "法师", specs = { { key = "frost", name = "冰霜专精", recommendedProfs = "", phases = {}, musts = {} } } } },
        dungeons = {},
        macros = {},
        professions = {},
        zoneQuests = {
          ["尘泥沼泽"] = {
            { id = 1203, f = "b", min = 30, lv = 35, maxLv = 35 },
            { id = 81570, f = "b", min = 30, lv = 35, maxLv = 35 },
          },
        },
        zoneAreaIds = { ["尘泥沼泽"] = { 15 } },
      }
    `;
    const dupCoreFiles = files.filter((f) => !isDataLuaFile(f));
    dupRt.loadAddon(addonName, [{ filename: 'ExclusiveDuplicateMock.lua', content: dupMockLua }, ...dupCoreFiles]);
    dupRt.runSlashCommand('/wowf route');
    const dupSnap = dupRt.getSnapshot();
    const zoneCard = summarizeCards(dupSnap).find((c) => c.title.includes('区域任务链') && c.title.includes('尘泥沼泽'));
    const zoneBody = zoneCard ? zoneCard.body : '';
    const hasLocalizedChain = zoneBody.includes('[加尔的剑]') && zoneBody.includes('加尔和蜘蛛眼');
    const hasEnglishDuplicate = zoneBody.includes('Jarl Needs a Blade');
    if (dupSnap.luaErrors.length > 0 || !zoneCard || !hasLocalizedChain || hasEnglishDuplicate) {
      console.error(
        `[Assert Failed] Exclusive duplicate quest pruning failed (errors=${dupSnap.luaErrors.length}, card=${Boolean(zoneCard)}, chain=${hasLocalizedChain}, englishDup=${hasEnglishDuplicate})`
      );
      assertionFailed = true;
    } else {
      console.log('[✓] Exclusive duplicate quest pruning passed (1203「加尔的剑」kept, 81570 English duplicate hidden).');
    }
    dupRt.destroy();
  }

  // Coordinate link regression: mock data with普通坐标 / 箭头多坐标 / 全角括号 / 专业训练师 / 公告
  if (opts.assert && addonName.toLowerCase() === 'wowf') {
    const coordRt = new WoWSimulatorRuntime({
      level: 25,
      classKey: 'MAGE',
      raceKey: '人类',
      faction: 'Alliance',
    });
    const coordMockLua = `
      WoWF_Data = {
        meta = { version = "coord-link-test", updatedAt = "2026-01-01", deployId = "coord-test" },
        routes = {},
        classes = {
          MAGE = {
            name = "法师",
            specs = {
              { key = "frost", name = "冰霜专精", recommendedProfs = "", musts = {}, phases = {}, steps = {} },
            },
            classRuns = {},
            macros = {},
          },
        },
        dungeons = {},
        professions = {
          {
            id = "alchemy",
            name = "炼金",
            type = "crafting",
            brackets = "1-300",
            makes = {},
            pairs = {},
            trainers = "初级：暴风城训练师 (52.9, 74.5) / 幽暗城训练师 (62.5, 61.8)",
            foreverNote = "在藏宝海湾 (26.9, 77.2) 可购买配方。",
          },
        },
        foreverSystems = {
          {
            id = "sleeping-bag",
            category = "露营",
            minLevel = 14,
            title = "坐标测试：舒适的睡袋",
            summary = "在西部荒野 (37.6, 50.7) 接取任务。",
            steps = {
              {
                step = 1,
                questId = 79191,
                questName = "摸石过河 (一)",
                questLevel = 14,
                zone = "西部荒野",
                coord = { x = 37.6, y = 50.7 },
                altCoord = { zone = "贫瘠之地", x = 49.1, y = 56.3 },
                title = "第一步：西部荒野焦痕残骸 (37.6, 50.7) / 或贫瘠之地 (49.1, 56.3)",
                detail = "联盟从西部荒野 (37.6, 50.7) 接取；部落从贫瘠之地 (49.1, 56.3) 接取。",
              },
              {
                step = 2,
                zone = "石爪山脉",
                coord = { x = 39.7, y = 50.0 },
                altCoord = { zone = "石爪山脉", x = 50.8, y = 52.7 },
                title = "第二步：石爪山脉背包 (39.7, 50.0 → 50.8, 52.7)",
                detail = "先到 (39.7, 50.0) 接取，再前往 (50.8, 52.7) 点击背包；艾尔文森林（营地 47, 56）、艾尔文森林（47.8，56.3）与艾尔文森林（营地 47.85, 56.35）也要覆盖。艾尔文森林 (47.8, 56.3)，营地 48, 57 需要沿用区域上下文。艾尔文森林 |Hquest:123:1|h[西部荒野的人民]|h，营地 49, 58 不能误判。",
              },
            },
          },
        },
        news = {
          { date = "2026-01-01", title = "坐标测试公告", summary = "在藏宝海湾 (26.9, 77.2) 修复了若干问题。" },
        },
      }
    `;
    const coordCoreFiles = files.filter((f) => !isDataLuaFile(f));
    coordRt.loadAddon(addonName, [{ filename: 'CoordLinkMockData.lua', content: coordMockLua }, ...coordCoreFiles]);
    coordRt.runSlashCommand('/wowf news');
    const coordSnap = coordRt.getSnapshot();
    const coordCards = summarizeCards(coordSnap);
    const coordText = coordCards.map((c) => `${c.title}\n${c.body}`).join('\n');
    const coordRawText = Object.values(coordSnap.fontStrings).map((fs) => fs.text || '').join('\n');
    const coordNewsCard = coordCards.find((c) => c.title.includes('公告'));
    const coordNewsOk = Boolean(coordNewsCard) &&
      coordNewsCard.body.includes('藏宝海湾') &&
      coordNewsCard.body.includes('[定位]');
    // 链接后的 “营地 48, 57” 应沿用前文“艾尔文森林”的地图 ID(1429)，而不是回退到默认的石爪山脉(1442)
    const crossContextOk =
      coordRawText.includes('|Hwowfmap:1429:47.8:56.3') &&
      coordRawText.includes('|Hwowfmap:1429:48.0:57.0') &&
      coordRawText.includes('|Hwowfmap:1429:49.0:58.0');
    const passed =
      coordSnap.luaErrors.length === 0 &&
      coordCards.length > 0 &&
      !COORD_TEXT_PATTERN.test(coordText) &&
      coordText.includes('[定位]') &&
      coordText.includes('石爪山脉') &&
      coordText.includes('摸石过河') &&
      coordNewsOk &&
      crossContextOk;
    if (!passed) {
      console.error(
        `[Assert Failed] Coordinate link regression failed (errors=${coordSnap.luaErrors.length}, cards=${coordCards.length}, hasRaw=${COORD_TEXT_PATTERN.test(coordText)}, hasLink=${coordText.includes('[定位]')}, news=${coordNewsOk}, context=${crossContextOk})`
      );
      assertionFailed = true;
    } else {
      console.log('[✓] Coordinate link regression passed (raw coords hidden, [定位] links generated).');
    }
    coordRt.destroy();
  }

  // Riding reminder regression: 角色已学会骑术后隐藏「攒钱学骑术」提醒，
  // 但不得误伤圣骑士的「召唤军马」职业任务。
  if (opts.assert && addonName.toLowerCase() === 'wowf') {
    const ridingMockLua = `
      WoWF_Data = {
        meta = { version = "riding-filter-test" },
        routes = {
          human = {
            name = "人类",
            faction = "alliance",
            bands = {
              { from = 38, to = 42, zone = "尘泥沼泽", hub = { name = "塞拉摩", x = 66.1, y = 51.5 }, quests = {} },
              { from = 58, to = 60, zone = "西瘟疫之地", hub = { name = "冰风营地", x = 43.0, y = 84.0 }, quests = {} },
            },
            classRunsByClass = {},
          },
        },
        classes = {
          MAGE = {
            name = "法师",
            specs = {
              {
                key = "frost", name = "冰霜专精", recommendedProfs = "", phases = {}, steps = {},
                musts = {
                  { level = 40, text = "提前攒好100金币学习初级骑术，本种族坐骑会免费赠送。" },
                  { level = 40, text = "40级记得去训练师学习新技能。" },
                },
              },
            },
            classRuns = {}, macros = {},
          },
          PALADIN = {
            name = "圣骑士",
            specs = {
              {
                key = "holy", name = "神圣专精", recommendedProfs = "", phases = {}, steps = {},
                musts = {
                  { level = 40, text = "通过职业任务学会|cff71d5ff[召唤军马]|r。" },
                  { level = 40, text = "40级记得去训练师学习新技能。" },
                  { level = 60, text = "60级记得去训练师学习新技能。" },
                },
              },
            },
            classRuns = {
              {
                id = 7647, faction = "alliance", level = 60, to = 60,
                name = "审判和救赎", teaches = "召唤战马",
                steps = {
                  { id = 7647, name = "审判和救赎", level = 60, zone = "西瘟疫之地", npc = "格雷森·沙东布瑞克公爵", x = 48.4, y = 50.2 },
                },
              },
            },
            macros = {},
          },
          WARLOCK = {
            name = "术士",
            specs = {
              {
                key = "affliction", name = "痛苦", recommendedProfs = "", phases = {}, steps = {},
                musts = {
                  { level = 40, text = "通过职业任务学会|cff71d5ff[召唤地狱战马]|r。" },
                  { level = 40, text = "40级记得去训练师学习新技能。" },
                },
              },
            },
            classRuns = {}, macros = {},
          },
        },
        dungeons = {}, macros = {}, professions = {},
      }
    `;
    const ridingCoreFiles = files.filter((f) => !isDataLuaFile(f));
    const readRidingCards = (rt, command) => {
      rt.runSlashCommand(command);
      const snap = rt.getSnapshot();
      const cards = summarizeCards(snap);
      return {
        snap,
        text: cards.map((c) => `${c.title}\n${c.body}`).join('\n'),
      };
    };

    const ridingCases = [
      { label: '未学骑术', options: {}, expectRiding: true },
      { label: '已学骑术（法术 ID）', options: { knownSpells: [33388] }, expectRiding: false },
      {
        label: '已学骑术（技能行）',
        options: { skills: [{ name: '骑术', rank: 75, maxRank: 75 }] },
        expectRiding: false,
      },
    ];
    let ridingFail = false;
    for (const c of ridingCases) {
      const rt = new WoWSimulatorRuntime({
        level: 40,
        classKey: 'MAGE',
        raceKey: '人类',
        faction: 'Alliance',
        ...c.options,
      });
      rt.loadAddon(addonName, [
        { filename: 'RidingFilterMockData.lua', content: ridingMockLua },
        ...ridingCoreFiles,
      ]);
      const smart = readRidingCards(rt, '/wowf');
      const route = readRidingCards(rt, '/wowf route');
      const smartHasRiding = smart.text.includes('骑术');
      const routeHasRiding = route.text.includes('骑术');
      const keepsOtherMust = smart.text.includes('训练师学习新技能') && route.text.includes('训练师学习新技能');
      const errors = smart.snap.luaErrors.length + route.snap.luaErrors.length;
      if (
        errors > 0 ||
        smartHasRiding !== c.expectRiding ||
        routeHasRiding !== c.expectRiding ||
        !keepsOtherMust
      ) {
        ridingFail = true;
        console.error(
          `[Assert Failed] 骑术提醒过滤回归 (${c.label}) failed (errors=${errors}, smartRiding=${smartHasRiding}, routeRiding=${routeHasRiding}, keepsOther=${keepsOtherMust})`
        );
      }
      rt.destroy();
    }

    // 职业坐骑提醒：对应坐骑/任务完成后隐藏；未完成时保留
    const classMountCases = [
      {
        label: '圣骑士未完成军马任务',
        classKey: 'PALADIN',
        marker: '召唤军马',
        options: { knownSpells: [33388] },
        expectMount: true,
      },
      {
        label: '圣骑士已学召唤军马',
        classKey: 'PALADIN',
        marker: '召唤军马',
        options: { knownSpells: [33388, 13819] },
        expectMount: false,
      },
      {
        label: '圣骑士已完成军马任务',
        classKey: 'PALADIN',
        marker: '召唤军马',
        options: { knownSpells: [33388], completedQuests: [1661] },
        expectMount: false,
      },
      {
        label: '圣骑士已学召唤战马',
        classKey: 'PALADIN',
        marker: '召唤军马',
        options: { knownSpells: [33388, 23214] },
        expectMount: false,
      },
      {
        label: '术士已学地狱战马',
        classKey: 'WARLOCK',
        marker: '召唤地狱战马',
        options: { knownSpells: [5784] },
        expectMount: false,
      },
    ];
    for (const c of classMountCases) {
      const rt = new WoWSimulatorRuntime({
        level: c.level || 40,
        classKey: c.classKey,
        raceKey: '人类',
        faction: 'Alliance',
        ...c.options,
      });
      rt.loadAddon(addonName, [
        { filename: 'RidingFilterMockData.lua', content: ridingMockLua },
        ...ridingCoreFiles,
      ]);
      const smart = readRidingCards(rt, '/wowf');
      const route = readRidingCards(rt, '/wowf route');
      const smartHasMount = smart.text.includes(c.marker);
      const routeHasMount = route.text.includes(c.marker);
      const keepsOtherMust =
        smart.text.includes('训练师学习新技能') && route.text.includes('训练师学习新技能');
      const errors = smart.snap.luaErrors.length + route.snap.luaErrors.length;
      if (
        errors > 0 ||
        smartHasMount !== c.expectMount ||
        routeHasMount !== c.expectMount ||
        !keepsOtherMust
      ) {
        ridingFail = true;
        console.error(
          `[Assert Failed] 职业坐骑提醒过滤回归 (${c.label}) failed (errors=${errors}, smartMount=${smartHasMount}, routeMount=${routeHasMount}, keepsOther=${keepsOtherMust})`
        );
      }
      rt.destroy();
    }

    // 职业坐骑任务链只在「职业与天赋」页展示：未完成时保留，学会/完成后隐藏；路线页不再重复
    const mountChainCases = [
      { label: '圣骑士未完成战马任务', options: { knownSpells: [33388] }, expectChain: true },
      { label: '圣骑士已完成战马任务', options: { knownSpells: [33388, 23214] }, expectChain: false },
      { label: '圣骑士仅完成战马任务', options: { knownSpells: [33388], completedQuests: [7647] }, expectChain: false },
    ];
    for (const c of mountChainCases) {
      const rt = new WoWSimulatorRuntime({
        level: 60,
        classKey: 'PALADIN',
        raceKey: '人类',
        faction: 'Alliance',
        ...c.options,
      });
      rt.loadAddon(addonName, [
        { filename: 'RidingFilterMockData.lua', content: ridingMockLua },
        ...ridingCoreFiles,
      ]);
      const classPage = readRidingCards(rt, '/wowf class');
      const route = readRidingCards(rt, '/wowf route');
      const classHasChain = classPage.text.includes('审判和救赎');
      const routeHasChain = route.text.includes('审判和救赎');
      const errors = classPage.snap.luaErrors.length + route.snap.luaErrors.length;
      if (errors > 0 || classHasChain !== c.expectChain || routeHasChain) {
        ridingFail = true;
        console.error(
          `[Assert Failed] 职业坐骑任务链回归 (${c.label}) failed (errors=${errors}, classChain=${classHasChain}, routeChain=${routeHasChain})`
        );
      }
      rt.destroy();
    }

    // 智能匹配页职业任务入口必须与「职业与天赋」页当前筛选下的实际可见链一致：
    // MATCH 模式按等级/坐骑完成状态过滤，ALL 模式展示全部链；入口不得指向空列表。
    const hasClassEntry = (snap) => {
      for (const f of Object.values(snap.frames)) {
        if (!isFrameTreeShown(f, snap.frames) || f.frameType !== 'Frame' || !f.backdrop) continue;
        if (f.name === 'WoWFMainFrame') continue;
        for (const id of f.fontStrings) {
          const fs = snap.fontStrings[id];
          if (fs && fs.shown && String(fs.text || '').includes('|Hwowftab:3')) return true;
        }
      }
      return false;
    };
    const classShowsChainCard = (snap) =>
      summarizeCards(snap).some((c) => c.title.includes('职业任务链与坐标指引'));
    const findVisibleButton = (snap, predicate) => {
      for (const f of Object.values(snap.frames)) {
        if (f.frameType !== 'Button' || !isFrameTreeShown(f, snap.frames)) continue;
        if (predicate(stripWoWFormatting(f.text).trim())) return f;
      }
      return null;
    };
    const entryCases = [
      { label: '未学战马', options: { knownSpells: [33388] }, match: true, all: true },
      { label: '已学战马', options: { knownSpells: [33388, 23214] }, match: false, all: true },
      { label: '仅完成战马任务', options: { knownSpells: [33388], completedQuests: [7647] }, match: false, all: true },
    ];
    for (const c of entryCases) {
      const rt = new WoWSimulatorRuntime({
        level: 60,
        classKey: 'PALADIN',
        raceKey: '人类',
        faction: 'Alliance',
        ...c.options,
      });
      rt.loadAddon(addonName, [
        { filename: 'RidingFilterMockData.lua', content: ridingMockLua },
        ...ridingCoreFiles,
      ]);
      rt.runSlashCommand('/wowf');
      const smartMatchSnap = rt.getSnapshot();
      const entryMatch = hasClassEntry(smartMatchSnap);
      rt.runSlashCommand('/wowf class');
      const classMatchSnap = rt.getSnapshot();
      const chainMatch = classShowsChainCard(classMatchSnap);
      let ok = entryMatch === chainMatch && entryMatch === c.match;
      const allToggleBtn = findVisibleButton(classMatchSnap, (label) => label.includes('查看 1-60 全程'));
      if (allToggleBtn) {
        rt.triggerFrameScript(allToggleBtn.id, 'OnClick', 'LeftButton');
      }
      const classAllSnap = rt.getSnapshot();
      const chainAll = classShowsChainCard(classAllSnap);
      rt.runSlashCommand('/wowf');
      const smartAllSnap = rt.getSnapshot();
      const entryAll = hasClassEntry(smartAllSnap);
      ok = ok && Boolean(allToggleBtn) && entryAll === chainAll && entryAll === c.all;
      const errors = smartMatchSnap.luaErrors.length + classMatchSnap.luaErrors.length
        + classAllSnap.luaErrors.length + smartAllSnap.luaErrors.length;
      if (!ok || errors > 0) {
        ridingFail = true;
        console.error(
          `[Assert Failed] 职业任务入口可见性回归 (${c.label}) failed (errors=${errors}, entryMatch=${entryMatch}, chainMatch=${chainMatch}, entryAll=${entryAll}, chainAll=${chainAll}, allToggle=${Boolean(allToggleBtn)})`
        );
      }
      rt.destroy();
    }

    const autoRefreshCases = [
      { command: '/wowf', event: 'SPELLS_CHANGED' },
      { command: '/wowf', event: 'LEARNED_SPELL_IN_TAB' },
      { command: '/wowf route', event: 'SPELLS_CHANGED' },
      { command: '/wowf route', event: 'LEARNED_SPELL_IN_TAB' },
    ];
    const waitForRefresh = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    for (const c of autoRefreshCases) {
      const rt = new WoWSimulatorRuntime({
        level: 40,
        classKey: 'MAGE',
        raceKey: '人类',
        faction: 'Alliance',
      });
      rt.loadAddon(addonName, [
        { filename: 'RidingFilterMockData.lua', content: ridingMockLua },
        ...ridingCoreFiles,
      ]);
      const before = readRidingCards(rt, c.command);
      if (!before.text.includes('骑术')) {
        ridingFail = true;
        console.error(`[Assert Failed] 骑术自动刷新回归 (${c.command}/${c.event}) 初始未显示骑术提醒`);
        rt.destroy();
        continue;
      }
      rt.charState.knownSpells.push(33388);
      rt.callLuaGlobal('__WOW_DISPATCH_EVENT__', c.event);
      await waitForRefresh(600);
      const afterSnap = rt.getSnapshot();
      const afterText = summarizeCards(afterSnap)
        .map((card) => `${card.title}\n${card.body}`)
        .join('\n');
      if (
        afterSnap.luaErrors.length > 0 ||
        afterText.includes('骑术') ||
        !afterText.includes('训练师学习新技能')
      ) {
        ridingFail = true;
        console.error(
          `[Assert Failed] 骑术自动刷新回归 (${c.command}/${c.event}) failed (errors=${afterSnap.luaErrors.length}, riding=${afterText.includes('骑术')}, keepsOther=${afterText.includes('训练师学习新技能')})`
        );
      }
      rt.destroy();
    }

    // 职业坐骑任务完成事件：窗口开着时完成任务，提醒自动消失
    const mountRefreshRt = new WoWSimulatorRuntime({
      level: 40,
      classKey: 'PALADIN',
      raceKey: '人类',
      faction: 'Alliance',
      knownSpells: [33388],
    });
    mountRefreshRt.loadAddon(addonName, [
      { filename: 'RidingFilterMockData.lua', content: ridingMockLua },
      ...ridingCoreFiles,
    ]);
    const beforeMount = readRidingCards(mountRefreshRt, '/wowf');
    mountRefreshRt.charState.completedQuests.push(1661);
    mountRefreshRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'QUEST_TURNED_IN');
    await waitForRefresh(600);
    const mountAfterSnap = mountRefreshRt.getSnapshot();
    const mountAfterText = summarizeCards(mountAfterSnap)
      .map((card) => `${card.title}\n${card.body}`)
      .join('\n');
    if (
      beforeMount.snap.luaErrors.length > 0 ||
      !beforeMount.text.includes('召唤军马') ||
      mountAfterSnap.luaErrors.length > 0 ||
      mountAfterText.includes('召唤军马') ||
      !mountAfterText.includes('训练师学习新技能')
    ) {
      ridingFail = true;
      console.error(
        `[Assert Failed] 职业坐骑任务自动刷新回归 failed (before=${beforeMount.text.includes('召唤军马')}, after=${mountAfterText.includes('召唤军马')}, keepsOther=${mountAfterText.includes('训练师学习新技能')})`
      );
    }
    mountRefreshRt.destroy();

    if (ridingFail) assertionFailed = true;
    else console.log('[✓] 骑术/职业坐骑提醒过滤回归通过（完成状态隐藏、事件刷新生效、其他里程碑保留）。');
  }

  // 凄凉之地半人马阵营任务卡：按声望只展开倾向部族、交物品/可重复标注、门槛与已完成折叠
  if (opts.assert && addonName.toLowerCase() === 'wowf') {
    const centaurCoreFiles = files.filter((f) => !isDataLuaFile(f));
    const buildCentaurMockLua = (rep92, rep93) => `
      function GetFactionInfoByID(id)
        local rep = { [92] = ${rep92}, [93] = ${rep93} }
        local value = rep[id]
        if value == nil then return nil end
        return "faction", "", 4, 0, 0, value
      end
      local function q(id, name, lv, extra)
        local t = { id = id, name = name, level = lv }
        for k, v in pairs(extra or {}) do t[k] = v end
        return t
      end
      local function it(id, name, n) return { id = id, name = name, count = n } end
      WoWF_Data = {
        meta = { version = "centaur-faction-test" },
        routes = {
          human = { name = "人类", faction = "alliance", bands = { { from = 38, to = 41, zone = "荒芜之地", hub = { name = "埃格蒙德的营地", x = 42.0, y = 31.0 }, quests = {} } } },
          orc = { name = "兽人", faction = "horde", bands = { { from = 38, to = 41, zone = "荒芜之地", hub = { name = "埃格蒙德的营地", x = 42.0, y = 31.0 }, quests = {} } } },
        },
        classes = { MAGE = { name = "法师", specs = { { key = "frost", name = "冰霜专精", recommendedProfs = "", phases = {}, musts = {} } } } },
        dungeons = {}, macros = {}, professions = {},
        factionQuests = {
          {
            id = "desolace-centaur", zone = "凄凉之地", title = "凄凉之地 · 半人马阵营",
            minLevel = 30, maxLevel = 45, summary = "两族二选一。",
            shared = {
              q(93224, "雕刻半人马图腾", 40, { faction = "alliance", items = { it(254432, "雕刻半人马图腾", 5) } }),
              q(96222, "赫鲁萨可汗", 42, { items = { it(6077, "玛洛迪钥匙碎片", 1) } }),
            },
            groups = {
              {
                factionId = 92, name = "吉尔吉斯", where = "吉尔吉斯村",
                entry = {
                  q(1368, "吉尔吉斯部族", 33, { faction = "horde", rep = 250, minRep = 3000, showWhenLocked = true }),
                  q(93227, "收买友谊：吉尔吉斯", 45, { faction = "alliance", neutralOnly = true, rep = 3000, otherRep = -15000, items = { it(257685, "图腾手提包", 1) } }),
                  q(94873, "收买友谊：吉尔吉斯", 45, { faction = "horde", neutralOnly = true, rep = 3000, otherRep = -15000, items = { it(257685, "图腾手提包", 1) } }),
                },
                friendly = {
                  q(1370, "偷取物资", 35, { rep = 500, items = { it(6069, "粗制干肉", 6) } }),
                  q(92755, "玄秘之术", 35, { profession = "附魔", rep = 1000, items = { it(11135, "强效秘法精华", 3) } }),
                },
                honored = {
                  q(93034, "白骨之谷", 38, { rep = 125 }),
                  q(93035, "肆虐的劫掠者", 38, { rep = 500 }),
                },
                repeatable = {
                  q(92812, "经济战", 60, { repeatable = true, rep = 750, otherRep = -3750, items = { it(254432, "雕刻半人马图腾", 5) }, requires = { 93227, 94873 }, note = "可反复交，直到崇拜。" }),
                },
              },
              {
                factionId = 93, name = "玛格拉姆", where = "玛格拉姆村",
                entry = {
                  q(1367, "玛格拉姆部族", 33, { faction = "horde", rep = 250, minRep = 3000, showWhenLocked = true }),
                  q(1385, "野蛮外交", 35, { faction = "alliance", rep = 250, minRep = 3000, showWhenLocked = true }),
                  q(93226, "收买友谊：玛格拉姆", 45, { faction = "alliance", neutralOnly = true, rep = 3000, otherRep = -15000, items = { it(257685, "图腾手提包", 1) } }),
                  q(94872, "收买友谊：玛格拉姆", 45, { faction = "horde", neutralOnly = true, rep = 3000, otherRep = -15000, items = { it(257685, "图腾手提包", 1) } }),
                },
                friendly = {
                  q(1386, "突袭科卡尔部族", 32, { faction = "alliance", rep = 500 }),
                  q(1369, "破碎之泪", 33, { rep = 500, items = { it(6083, "破碎之泪", 3) } }),
                },
                honored = {
                  q(92841, "白骨之谷", 40, { rep = 125 }),
                  q(92844, "白骨之山", 42, { rep = 500, items = { it(254663, "被轻微诅咒的骨头", 426) } }),
                },
                repeatable = {
                  q(92811, "经济战", 60, { repeatable = true, rep = 750, otherRep = -3750, items = { it(254432, "雕刻半人马图腾", 5) }, requires = { 93226, 94872 }, note = "可反复交，直到崇拜。" }),
                },
              },
            },
          },
        },
      }
    `;

    const centaurCases = [
      {
        label: '吉尔吉斯友善：只展开当前部族并过滤已完成',
        level: 40,
        raceKey: '人类',
        faction: 'Alliance',
        rep92: 3250,
        rep93: -12500,
        completedQuests: [1370],
        present: [
          '当前倾向',
          '吉尔吉斯 友善 (3,250)',
          '玛格拉姆：仇恨 (-12,500) · 已折叠',
          '收买友谊：吉尔吉斯',
          '经济战',
          '可重复',
          '需先完成「收买友谊：吉尔吉斯」',
          '尊敬阶段',
          '还差 5,750',
          '✓ 已完成 1 步',
          '雕刻半人马图腾',
          '赫鲁萨可汗',
          '另有 1 个专业配方任务需对应专业',
        ],
        absent: ['偷取物资', '破碎之泪', '白骨之谷', '白骨之山', '玛格拉姆部族', '奇怪的联盟'],
      },
      {
        label: '双方中立：并列提示二选一并隐藏未达门槛步骤',
        level: 35,
        raceKey: '兽人',
        faction: 'Horde',
        rep92: 0,
        rep93: 0,
        completedQuests: [],
        activeQuests: [1368],
        present: [
          '尚未选边',
          '吉尔吉斯部族',
          '玛格拉姆部族',
          '需友善 3,000 后交付',
          '收买友谊：吉尔吉斯',
          '收买友谊：玛格拉姆',
          '未解锁：需 友善 3,000',
        ],
        absent: ['奇怪的联盟', '野蛮外交', '偷取物资', '破碎之泪'],
      },
      {
        label: '玛格拉姆尊敬：展开尊敬链并折叠敌对部族',
        level: 44,
        raceKey: '兽人',
        faction: 'Horde',
        rep92: -20000,
        rep93: 9500,
        completedQuests: [1369, 92841],
        present: ['当前倾向', '白骨之山', '经济战', '吉尔吉斯：仇恨 (-20,000) · 已折叠', '✓ 已完成 2 步'],
        absent: ['肆虐的劫掠者', '偷取物资', '吉尔吉斯部族'],
      },
      {
        label: '满级 Lv.60：声望页仍正常展示半人马阵营（不再受 Lv.30-45 限制）',
        level: 60,
        raceKey: '人类',
        faction: 'Alliance',
        rep92: 3250,
        rep93: -12500,
        completedQuests: [1370],
        present: ['当前倾向', '吉尔吉斯 友善 (3,250)', '经济战', '尊敬阶段', '还差 5,750'],
        absent: ['偷取物资', '破碎之泪'],
      },
      {
        label: '低等级 Lv.20：保留半人马阵营卡片但按 minLevel 过滤未解锁任务并提示等级需求',
        level: 20,
        raceKey: '人类',
        faction: 'Alliance',
        rep92: 3250,
        rep93: -12500,
        completedQuests: [],
        present: ['当前倾向', '吉尔吉斯 友善 (3,250)', '需更高等级（Lv.30+）'],
        absent: ['收买友谊：吉尔吉斯', '经济战', '偷取物资', '雕刻半人马图腾', '赫鲁萨可汗'],
      },
    ];

    let centaurFailed = false;
    for (const tc of centaurCases) {
      const rt = new WoWSimulatorRuntime({
        level: tc.level,
        classKey: 'MAGE',
        raceKey: tc.raceKey,
        faction: tc.faction,
        completedQuests: tc.completedQuests,
        activeQuests: tc.activeQuests ?? [],
      });
      rt.loadAddon(addonName, [
        { filename: 'CentaurFactionMock.lua', content: buildCentaurMockLua(tc.rep92, tc.rep93) },
        ...centaurCoreFiles,
      ]);
      rt.runSlashCommand('/wowf route');
      const routeSnap = rt.getSnapshot();
      const routeHasCentaur = summarizeCards(routeSnap).some((c) => c.title.includes('凄凉之地 · 半人马阵营'));
      if (routeSnap.luaErrors.length > 0 || routeHasCentaur) {
        centaurFailed = true;
        console.error(
          `[Assert Failed] 半人马阵营不应再出现在升级路线页（${tc.label}）errors=${routeSnap.luaErrors.length}, routeHasCentaur=${routeHasCentaur}`
        );
      }

      rt.runSlashCommand('/wowf rep');
      const snap = rt.getSnapshot();
      const card = summarizeCards(snap).find((c) => c.title.includes('凄凉之地 · 半人马阵营'));
      const body = card ? `${card.title}\n${card.body}` : '';
      const missing = tc.present.filter((text) => !body.includes(text));
      const unexpected = tc.absent.filter((text) => body.includes(text));
      if (snap.luaErrors.length > 0 || !card || missing.length > 0 || unexpected.length > 0) {
        centaurFailed = true;
        console.error(
          `[Assert Failed] 半人马阵营任务卡（${tc.label}）errors=${snap.luaErrors.length}, card=${Boolean(card)}, missing=${missing.join('|')}, unexpected=${unexpected.join('|')}`
        );
      }
      rt.destroy();
    }
    if (centaurFailed) assertionFailed = true;
    else console.log('[✓] 半人马阵营任务卡回归通过（已迁入声望页、全等级可见、声望过滤、门槛与已完成折叠）。');
  }

  // 声望页：16 个新增第三方声望 + 半人马阵营的任务卡（单选/多选筛选、声望过滤、已完成折叠、跨阵营去重）
  if (opts.assert && addonName.toLowerCase() === 'wowf') {
    const repCoreFiles = files.filter((f) => !isDataLuaFile(f));
    const reputationMockLua = `
      local REP = { [2586] = 3250, [2740] = 9000, [2826] = 0, [2587] = 0, [92] = 3250, [93] = -12500 }
      function GetFactionInfoByID(id)
        local value = REP[id]
        if value == nil then return nil end
        return "faction", "", 4, 0, 0, value
      end
      local function q(id, name, lv, minLv, zone, extra)
        local t = { id = id, name = name, level = lv, minLevel = minLv, zone = zone, items = {}, otherRep = {} }
        for k, v in pairs(extra or {}) do t[k] = v end
        return t
      end
      WoWF_Data = {
        meta = { version = "reputation-test" },
        routes = {
          human = { name = "人类", faction = "alliance", bands = { { from = 38, to = 41, zone = "荒芜之地", hub = { name = "埃格蒙德的营地", x = 42.0, y = 31.0 }, quests = {} } } },
        },
        classes = { MAGE = { name = "法师", specs = { { key = "frost", name = "冰霜专精" } } } },
        dungeons = {}, macros = {}, professions = {},
        factionQuests = {
          {
            id = "desolace-centaur", zone = "凄凉之地", title = "凄凉之地 · 半人马阵营",
            minLevel = 30, maxLevel = 45, summary = "两族二选一。",
            shared = { q(96222, "赫鲁萨可汗", 42, 30, "凄凉之地") },
            groups = {
              {
                factionId = 92, name = "吉尔吉斯", where = "吉尔吉斯村",
                entry = { q(93227, "收买友谊：吉尔吉斯", 45, 30, "凄凉之地", { faction = "alliance", neutralOnly = true, rep = 3000 }) },
                friendly = { q(1370, "偷取物资", 35, 30, "凄凉之地", { rep = 500 }) },
                honored = {}, repeatable = {},
              },
              {
                factionId = 93, name = "玛格拉姆", where = "玛格拉姆村",
                entry = {}, friendly = {}, honored = {}, repeatable = {},
              },
            },
          },
        },
        reputationGuides = {
          factions = {
            {
              id = 2586, name = "艾泽拉斯贸易局", side = "alliance", max = 42999,
              summary = "联盟侧贸易声望。", sources = { "上交遭劫的板条箱" },
              rewards = { { standing = "友善", items = { { id = 1, name = "补给包" } }, total = 1 } },
              quests = {
                q(94004, "工匠文书：测试药水", 60, 1, "制造区", { rep = 75, repeatable = true, kind = "writ", items = { { id = 2, name = "测试药水", count = 1 } } }),
                q(99901, "联盟贸易任务", 38, 36, "赤脊山", { rep = 100, side = "alliance" }),
              },
            },
            {
              id = 2587, name = "杜隆塔尔补给后勤部", side = "horde", max = 42999,
              summary = "部落侧贸易声望。", sources = {}, rewards = {},
              quests = { q(99902, "部落贸易任务", 38, 36, "杜隆塔尔", { rep = 100, side = "horde" }) },
            },
            {
              id = 2740, name = "肯瑞托", side = "alliance", max = 42999,
              summary = "达拉然法师声望。", sources = {}, rewards = {},
              quests = {
                q(93963, "联盟之旅", 13, 7, "暴风城", { rep = 100, side = "alliance" }),
                q(90001, "共同任务", 40, 38, "达拉然", { rep = 250, otherRep = { { id = 2826, n = 150 } } }),
              },
            },
            {
              id = 2826, name = "铁马兄弟会", side = "alliance", max = 42999,
              summary = "联盟新阵营。", sources = {}, rewards = {},
              quests = {
                q(90001, "共同任务", 40, 38, "达拉然", { rep = 150, otherRep = { { id = 2740, n = 250 } } }),
                q(90002, "高等级任务", 55, 53, "河林", { rep = 100 }),
              },
            },
          },
        },
      }
    `;
    const findVisibleButton = (snap, predicate) => {
      for (const f of Object.values(snap.frames)) {
        if (f.frameType !== 'Button' || !isFrameTreeShown(f, snap.frames)) continue;
        const label = stripWoWFormatting(f.text).trim();
        if (predicate(label)) return f;
      }
      return null;
    };
    const clickRepBtn = (rt, labelMatcher, stepName) => {
      const snap = rt.getSnapshot();
      const btn = findVisibleButton(snap, labelMatcher);
      if (!btn) {
        throw new Error(`未找到声望页按钮：${stepName}`);
      }
      rt.triggerFrameScript(btn.id, 'OnClick', 'LeftButton');
      return rt.getSnapshot();
    };

    const repRt = new WoWSimulatorRuntime({
      level: 40,
      classKey: 'MAGE',
      raceKey: '人类',
      faction: 'Alliance',
      completedQuests: [93963, 94004],
    });
    repRt.loadAddon(addonName, [
      { filename: 'ReputationMock.lua', content: reputationMockLua },
      ...repCoreFiles,
    ]);
    repRt.runSlashCommand('/wowf rep');
    const repSnap = repRt.getSnapshot();
    const repCards = summarizeCards(repSnap);
    const repAll = repCards.map((c) => `${c.title}\n${c.body}`).join('\n');
    const repTitles = repCards.map((c) => c.title);
    const overviewCard = repCards.find((c) => c.title.includes('新增第三方声望'));
    const sharedCount = (repAll.match(/共同任务/g) || []).length;
    const repChecks = [
      ['声望总览卡', Boolean(overviewCard)],
      ['包含半人马详情卡', repTitles.some((t) => t.includes('凄凉之地 · 半人马阵营'))],
      ['总览含半人马声望', Boolean(overviewCard && overviewCard.body.includes('吉尔吉斯 友善 (3,250)'))],
      ['贸易局声望', repAll.includes('友善 (3,250)')],
      ['工匠文书分组', repTitles.some((t) => t.includes('工匠文书 +75'))],
      ['可重复文书未被完成过滤', repAll.includes('工匠文书：测试药水')],
      ['已完成任务折叠', repAll.includes('已完成 1 条声望任务') && !repAll.includes('联盟之旅')],
      ['共同任务只列一次', sharedCount === 1],
      ['去重提示', repAll.includes('已列在对应阵营卡')],
      ['高等级任务折叠', !repAll.includes('高等级任务') && repAll.includes('需更高等级')],
      ['对立阵营详情隐藏', !repTitles.some((t) => t.includes('杜隆塔尔补给后勤部'))],
      ['存在声望下拉按钮', Boolean(findVisibleButton(repSnap, (l) => l.startsWith('声望筛选: 全部')))],
      ['存在多选模式按钮', Boolean(findVisibleButton(repSnap, (l) => l.includes('筛选模式: 多选')))],
      ['存在清空筛选按钮', Boolean(findVisibleButton(repSnap, (l) => l.includes('全部声望')))],
      ['筛选工具栏已收起为单行', (() => {
        const dropBtn = findVisibleButton(repSnap, (l) => l.startsWith('声望筛选:'));
        const bar = dropBtn ? repSnap.frames[dropBtn.parentId] : null;
        return Boolean(bar && bar.height && bar.height <= 40);
      })()],
      ['不再平铺单阵营网格按钮', !findVisibleButton(repSnap, (l) => l.replace(/^✓\s*/, '') === '肯瑞托')],
    ];

    const openRepDropdown = (rt, stepName) => {
      const snap = clickRepBtn(rt, (l) => l.startsWith('声望筛选:'), stepName);
      if (!snap.dropdown.open) {
        throw new Error(`点击声望下拉按钮后菜单未打开：${stepName}`);
      }
      return snap;
    };
    const clickDropdownByText = (rt, matcher, stepName) => {
      const snap = rt.getSnapshot();
      const item = snap.dropdown.items.find((it) => matcher(stripWoWFormatting(it.text).trim()));
      if (!item) {
        throw new Error(`声望下拉菜单缺少选项（${stepName}）：${snap.dropdown.items.map((it) => it.text).join(' | ')}`);
      }
      rt.clickDropdownItem(item.index);
      return rt.getSnapshot();
    };

    // 交互验证：下拉菜单多选 -> 清空恢复 -> 切单选 -> 跨阵营共享任务 -> 多选切单选自动收束 -> 切页关闭下拉与筛选栏
    const assertDetailTitles = (snap, expected, forbidden, stepName) => {
      const detailTitles = summarizeCards(snap).slice(1).map((c) => c.title);
      const allText = summarizeCards(snap).map((c) => `${c.title}\n${c.body}`).join('\n');
      for (const name of expected) {
        if (!detailTitles.some((t) => t.includes(name))) {
          repChecks.push([`${stepName} 包含 ${name}`, false]);
        }
      }
      for (const name of forbidden) {
        if (detailTitles.some((t) => t.includes(name))) {
          repChecks.push([`${stepName} 隐藏 ${name}`, false]);
        }
      }
      return { detailTitles, allText };
    };

    try {
      // 1) 打开下拉框校验列表（含当前阵营、不含对立阵营）
      let snap = openRepDropdown(repRt, '打开声望下拉');
      const menuLabels = snap.dropdown.items.map((it) => stripWoWFormatting(it.text).trim());
      repChecks.push(['下拉含全部声望项', menuLabels.some((t) => t.includes('全部声望（清空筛选）'))]);
      repChecks.push(['下拉含半人马', menuLabels.some((t) => t.includes('凄凉之地·半人马'))]);
      repChecks.push(['下拉隐藏对立阵营', !menuLabels.some((t) => t.includes('杜隆塔尔补给后勤部'))]);

      // 2) 多选：先选「肯瑞托」，菜单应保持打开且已勾选
      snap = clickDropdownByText(repRt, (t) => t.startsWith('肯瑞托'), '多选点击肯瑞托');
      repChecks.push(['多选后下拉保持打开', snap.dropdown.open === true]);
      repChecks.push(['多选肯瑞托已勾选', Boolean(snap.dropdown.items.find((it) => it.text.startsWith('肯瑞托'))?.checked)]);
      repChecks.push(['按钮显示已选肯瑞托', Boolean(findVisibleButton(snap, (l) => l === '声望筛选: 肯瑞托'))]);
      assertDetailTitles(snap, ['肯瑞托'], ['艾泽拉斯贸易局', '铁马兄弟会', '凄凉之地 · 半人马阵营'], '多选-仅肯瑞托');

      // 3) 多选：继续追加「凄凉之地·半人马」
      snap = clickDropdownByText(repRt, (t) => t.startsWith('凄凉之地·半人马'), '多选点击凄凉之地·半人马');
      repChecks.push(['按钮显示已选2项', Boolean(findVisibleButton(snap, (l) => l === '声望筛选: 已选 2 项'))]);
      assertDetailTitles(snap, ['肯瑞托', '凄凉之地 · 半人马阵营'], ['艾泽拉斯贸易局', '铁马兄弟会'], '多选-肯瑞托+半人马');

      // 4) 多选：取消「肯瑞托」
      snap = clickDropdownByText(repRt, (t) => t.startsWith('肯瑞托'), '多选取消肯瑞托');
      assertDetailTitles(snap, ['凄凉之地 · 半人马阵营'], ['肯瑞托', '艾泽拉斯贸易局', '铁马兄弟会'], '多选-仅剩半人马');

      // 5) 点击下拉第 1 项「全部声望（清空筛选）」恢复全部并关闭下拉
      snap = clickDropdownByText(repRt, (t) => t.includes('全部声望（清空筛选）'), '下拉点击全部声望');
      repChecks.push(['点全部声望关闭下拉', snap.dropdown.open === false]);
      assertDetailTitles(snap, ['艾泽拉斯贸易局', '肯瑞托', '铁马兄弟会', '凄凉之地 · 半人马阵营'], ['杜隆塔尔补给后勤部'], '全部声望恢复');

      // 6) 切换到「单选」模式
      snap = clickRepBtn(repRt, (l) => l.includes('筛选模式:'), '切到单选模式');
      repChecks.push(['已切换单选模式按钮', Boolean(findVisibleButton(snap, (l) => l.includes('筛选模式: 单选')))]);

      // 7) 单选：打开下拉点「肯瑞托」（自动关闭下拉）
      openRepDropdown(repRt, '单选打开下拉选肯瑞托');
      snap = clickDropdownByText(repRt, (t) => t.startsWith('肯瑞托'), '单选点击肯瑞托');
      repChecks.push(['单选点选后自动关闭下拉', snap.dropdown.open === false]);
      assertDetailTitles(snap, ['肯瑞托'], ['艾泽拉斯贸易局', '铁马兄弟会', '凄凉之地 · 半人马阵营'], '单选-肯瑞托');

      // 8) 单选：点「铁马兄弟会」替换选中项，且共同任务在其卡上正常显示
      openRepDropdown(repRt, '单选打开下拉选铁马');
      snap = clickDropdownByText(repRt, (t) => t.startsWith('铁马兄弟会'), '单选点击铁马兄弟会');
      const ironRes = assertDetailTitles(snap, ['铁马兄弟会'], ['肯瑞托', '艾泽拉斯贸易局', '凄凉之地 · 半人马阵营'], '单选-铁马兄弟会');
      repChecks.push(['单选铁马显示共同任务', ironRes.allText.includes('共同任务')]);

      // 9) 单选：再次点击已选项「铁马兄弟会」恢复全部
      openRepDropdown(repRt, '单选打开下拉取消铁马');
      snap = clickDropdownByText(repRt, (t) => t.startsWith('铁马兄弟会'), '单选取消铁马兄弟会');
      assertDetailTitles(snap, ['艾泽拉斯贸易局', '肯瑞托', '铁马兄弟会', '凄凉之地 · 半人马阵营'], ['杜隆塔尔补给后勤部'], '单选-再次点击恢复全部');

      // 10) 多选切回单选自动收束为 1 项，并通过「清空筛选」恢复全部
      snap = clickRepBtn(repRt, (l) => l.includes('筛选模式:'), '切回多选模式');
      openRepDropdown(repRt, '多选打开下拉');
      clickDropdownByText(repRt, (t) => t.startsWith('肯瑞托'), '多选选肯瑞托');
      snap = clickDropdownByText(repRt, (t) => t.startsWith('铁马兄弟会'), '多选加铁马兄弟会');
      assertDetailTitles(snap, ['肯瑞托', '铁马兄弟会'], ['艾泽拉斯贸易局', '凄凉之地 · 半人马阵营'], '多选2项');
      snap = clickRepBtn(repRt, (l) => l.includes('筛选模式:'), '多选2项切单选收束');
      repChecks.push(['切模式关闭下拉', snap.dropdown.open === false]);
      assertDetailTitles(snap, ['肯瑞托'], ['铁马兄弟会', '艾泽拉斯贸易局', '凄凉之地 · 半人马阵营'], '切单选自动收束');
      snap = clickRepBtn(repRt, (l) => l.includes('清空筛选'), '点击清空筛选按钮');
      assertDetailTitles(snap, ['艾泽拉斯贸易局', '肯瑞托', '铁马兄弟会', '凄凉之地 · 半人马阵营'], ['杜隆塔尔补给后勤部'], '清空按钮恢复全部');

      // 11) 打开下拉状态下切出声望页：隐藏筛选栏并关闭下拉菜单；关闭后陈旧点击不得改写筛选状态
      openRepDropdown(repRt, '切页前打开下拉');
      repRt.runSlashCommand('/wowf route');
      const routeSnap = repRt.getSnapshot();
      repChecks.push(['切出声望页隐藏筛选栏', !findVisibleButton(routeSnap, (l) => l.includes('筛选模式:'))]);
      repChecks.push(['切出声望页关闭下拉菜单', routeSnap.dropdown.open === false && routeSnap.dropdown.items.length === 0]);

      repRt.clickDropdownItem(2);
      repRt.runSlashCommand('/wowf rep');
      const afterStaleClickSnap = repRt.getSnapshot();
      repChecks.push(['下拉关闭后陈旧点击无效', Boolean(findVisibleButton(afterStaleClickSnap, (l) => l.startsWith('声望筛选: 全部')))]);
      repRt.runSlashCommand('/wowf route');
      const routeSnap2 = repRt.getSnapshot();

      // 验证在其他页签打开职业下拉菜单时，HideUnusedCards 不会误关闭它
      const classBtn = findVisibleButton(routeSnap2, (l) => l.startsWith('职业:'));
      if (classBtn) {
        repRt.triggerFrameScript(classBtn.id, 'OnClick', 'LeftButton');
        const classOpenSnap = repRt.getSnapshot();
        const mageItem = classOpenSnap.dropdown.items.find((it) => stripWoWFormatting(it.text).trim() === '法师');
        repChecks.push(['非声望页打开职业下拉', classOpenSnap.dropdown.open === true && Boolean(mageItem)]);
        // 再切一次筛选刷新也不会因为 repFilterBar 隐藏而关闭外部下拉（多选或切换前）
        const toggleModeBtn = findVisibleButton(classOpenSnap, (l) => l.includes('查看 1-60'));
        if (toggleModeBtn) {
          repRt.triggerFrameScript(toggleModeBtn.id, 'OnClick', 'LeftButton');
          const afterRefreshSnap = repRt.getSnapshot();
          repChecks.push(['非声望页刷新不误关已开下拉', afterRefreshSnap.dropdown.open === true]);
        }
      }
    } catch (err) {
      repChecks.push([err.message, false]);
    }

    const repFailed = repChecks.filter(([, ok]) => !ok);
    const repFinalSnap = repRt.getSnapshot();
    if (repFinalSnap.luaErrors.length > 0 || repFailed.length > 0) {
      assertionFailed = true;
      console.error(
        `[Assert Failed] 声望页回归 errors=${repFinalSnap.luaErrors.length}, failed=${repFailed.map(([name]) => name).join('|')}`
      );
      if (repFinalSnap.luaErrors.length > 0) {
        console.error(repFinalSnap.luaErrors);
      }
    } else {
      console.log('[✓] 声望页回归通过（单行下拉筛选、单选/多选交互、半人马阵营、声望过滤、已完成折叠、跨阵营去重）。');
    }
    repRt.destroy();
  }

  // 顶部页签栏几何布局（含宽窗单行与超长标签自动换行兜底）+ 真实数据集与模拟回归
  if (opts.assert && addonName.toLowerCase() === 'wowf') {
    const layoutAndMageChecks = [];
    const mainFrame = Object.values(finalSnap.frames).find((f) => f.name === 'WoWFMainFrame');
    const scroll = Object.values(finalSnap.frames).find((f) => f.name === 'WoWFMainScrollFrame');
    const mainW = mainFrame?.width || 0;
    // 与 WoWF.lua 的 TAB_DEFS 严格同序同数（含「BiS配装」）：只有把新页签也纳入几何断言，
    // 单个按钮与相邻按钮重叠才会被常规/宽字形两种布局检查发现。
    const expectedTabs = ['智能匹配', '升级路线', '职业与天赋', '一键宏库', '地下城百科', 'BiS配装', '专业&无限特色', '声望', '无限服速查', '制造套利'];
    const inspectTabGeometry = (snap) => {
      const mf = Object.values(snap.frames).find((f) => f.name === 'WoWFMainFrame');
      const sf = Object.values(snap.frames).find((f) => f.name === 'WoWFMainScrollFrame');
      const mfW = mf?.width || 0;
      const rects = [];
      for (const label of expectedTabs) {
        const btn = Object.values(snap.frames).find(
          (f) => f.frameType === 'Button' && isFrameTreeShown(f, snap.frames) && stripWoWFormatting(f.text).trim() === label
        );
        if (btn && btn.parentId === mf?.id) {
          const pt = btn.points.find((p) => p.point === 'TOPLEFT') || { x: 0, y: 0 };
          rects.push({ label, x: pt.x || 0, y: -(pt.y || 0), w: btn.width || 0, h: btn.height || 0 });
        }
      }
      const sfPt = sf?.points.find((p) => p.point === 'TOPLEFT') || { y: -112 };
      const sfTop = -(sfPt.y || -112);
      const inBounds = mfW >= 920 && rects.length === expectedTabs.length
        && rects.every((r) => r.x >= 0 && r.x + r.w <= mfW && r.y + r.h <= sfTop);
      let overlaps = false;
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i], b = rects[j];
          if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) overlaps = true;
        }
      }
      return { mfW, sfTop, rects, inBounds, overlaps, rows: new Set(rects.map((r) => r.y)).size };
    };

    const normalGeo = inspectTabGeometry(finalSnap);
    layoutAndMageChecks.push(['主窗口加宽>=920', mainW >= 920 && Boolean(scroll)]);
    layoutAndMageChecks.push(['10个页签全部在主窗边界内且不遮挡滚动区', normalGeo.inBounds]);
    layoutAndMageChecks.push(['10个页签彼此不重叠', !normalGeo.overlaps]);
    layoutAndMageChecks.push(['常规宽度下10个页签单行显示', normalGeo.rows === 1]);

    // 极端超宽页签字体下验证自动换行与滚动区避让兜底
    const wrapHookLua = `
      local origCreateFrame = CreateFrame
      function CreateFrame(frameType, name, parent, template)
        local f = origCreateFrame(frameType, name, parent, template)
        if frameType == "Button" and template == "UIPanelButtonTemplate" and type(parent) == "table" and parent.GetName and parent:GetName() == "WoWFMainFrame" then
          f.GetTextWidth = function() return 180 end
        end
        return f
      end
    `;
    const wrapRt = new WoWSimulatorRuntime({ level: 25, classKey: 'MAGE', faction: 'Alliance' });
    wrapRt.loadAddon(addonName, [
      { filename: 'WrapHookMock.lua', content: wrapHookLua },
      ...files,
    ]);
    wrapRt.runSlashCommand('/wowf');
    const wrapSnap = wrapRt.getSnapshot();
    const wrapGeo = inspectTabGeometry(wrapSnap);
    layoutAndMageChecks.push(['超宽页签自动换行(>=2行)', wrapGeo.rows >= 2]);
    layoutAndMageChecks.push(['超宽换行后全部页签仍在主窗内且不遮挡滚动区', wrapGeo.inBounds]);
    layoutAndMageChecks.push(['超宽换行后页签互不重叠', !wrapGeo.overlaps]);
    wrapRt.destroy();

    // 校验真实快照 scripts/locales/wowf-dataset.json 中祖尔法拉克 #2861 已拆分为 alliance/horde
    const datasetPath = path.resolve('scripts/locales/wowf-dataset.json');
    if (fs.existsSync(datasetPath)) {
      const ds = JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
      const zfDs = (ds.dungeons || []).find((d) => d.id === 'zul-farrak');
      const q2861List = (zfDs?.quests || []).filter((q) => q.id === 2861);
      const hasAllianceBink = q2861List.some((q) => q.faction === 'alliance' && q.npc === '彬克');
      const hasHordeAnastasia = q2861List.some((q) => q.faction === 'horde' && String(q.npc || '').includes('安娜斯塔西娅'));
      const hasBoth = q2861List.some((q) => q.faction === 'both');
      layoutAndMageChecks.push(['真实快照祖尔法拉克#2861已按阵营拆分', q2861List.length === 2 && hasAllianceBink && hasHordeAnastasia && !hasBoth]);
    }

    // 自包含模拟：真实风格 Mage 职业任务链 + 祖尔法拉克 #2861 + _G.QuestDB 覆盖陷阱（不依赖外部 wowf.zip）
    const mageDataAndQdbMockLua = `
      local Q = {
        [1919] = { name = "向詹妮亚报告", minLv = 15, lv = 15, nextQ = 1920 },
        [1920] = { name = "调查蓝色隐士", minLv = 15, lv = 16, preS = { 1919 } },
        [1947] = { name = "沼泽之旅", minLv = 30, lv = 38 },
        [1948] = { name = "能量物品", minLv = 30, lv = 40, preS = { 1947 } },
        [1949] = { name = "隐藏的秘密", minLv = 30, lv = 38, nextQ = 1950, preS = { 1947 } },
        [1950] = { name = "解封咒语", minLv = 30, lv = 30, nextQ = 1951, preS = { 1949 } },
        [1951] = { name = "能量仪祭", minLv = 30, lv = 40, preS = { 1950 } },
        [1952] = { name = "法师的魔杖", minLv = 30, lv = 40, preG = { 1948, 1951 } },
        [1953] = { name = "返回沼泽", minLv = 35, lv = 40, nextQ = 1954 },
        [1954] = { name = "地狱火宝珠", minLv = 35, lv = 40, nextQ = 1955, preS = { 1953 } },
        [1955] = { name = "驱除魔鬼", minLv = 35, lv = 40, nextQ = 1956, preS = { 1954 } },
        [1956] = { name = "奥达曼的能量源", minLv = 35, lv = 40, nextQ = 1957, preS = { 1955 } },
        [1957] = { name = "法力怒灵", minLv = 35, lv = 40, nextQ = 1958, preS = { 1956 } },
        [1958] = { name = "苍穹之力", minLv = 35, lv = 40, preS = { 1957 } },
      }
      _G.QuestDB = {
        name = function(id) return Q[id] and Q[id].name end,
        questLevel = function(id) return Q[id] and Q[id].lv end,
        requiredLevel = function(id) return Q[id] and Q[id].minLv end,
        nextQuestInChain = function(id) return Q[id] and Q[id].nextQ end,
        preQuestSingle = function(id) return Q[id] and Q[id].preS end,
        preQuestGroup = function(id) return Q[id] and Q[id].preG end,
      }
      local mageRuns = {
        {
          id = 1860, faction = "alliance", raceId = "human", raceName = "人类", level = 10, to = 10, name = "明镜湖",
          steps = {
            { id = 1860, name = "和詹妮亚交谈", level = 10, zone = "艾尔文森林", npc = "扎尔迪玛·维夫希尔特", x = 43.2, y = 66.2 },
            { id = 1861, name = "明镜湖", level = 10, zone = "暴风城", npc = "詹妮亚·坎农", x = 49.6, y = 85.8 },
          },
        },
        {
          id = 1919, faction = "alliance", raceId = "human", raceName = "人类", level = 15, to = 16, name = "法纹长袍",
          steps = {
            { id = 1919, name = "向詹妮亚报告", level = 15, zone = "艾尔文森林", npc = "扎尔迪玛·维夫希尔特", x = 43.2, y = 66.2 },
            { id = 1920, name = "调查蓝色隐士", level = 16, zone = "暴风城", npc = "詹妮亚·坎农", x = 49.6, y = 85.8 },
            { id = 1921, name = "收集原料", level = 15, zone = "暴风城", npc = "詹妮亚·坎农", x = 49.6, y = 85.8, preId = 1920 },
            { id = 1941, name = "法纹长袍", level = 15, zone = "暴风城", npc = "维恩·拉尔森", x = 51.8, y = 83.5, preId = 1921 },
          },
        },
        {
          id = 1939, faction = "alliance", raceId = "human", raceName = "人类", level = 26, to = 28, name = "星结之衣",
          steps = {
            { id = 1939, name = "高阶巫师安多玛斯", level = 26, zone = "暴风城", npc = "詹妮亚·坎农", x = 49.6, y = 85.8 },
            { id = 1938, name = "乌尔的暗影魔法研究论文", level = 28, zone = "暴风城", npc = "高阶巫师安多玛斯", x = 48.7, y = 87.6 },
            { id = 1940, name = "新鲜的蜘蛛丝", level = 26, zone = "暴风城", npc = "高阶巫师安多玛斯", x = 48.7, y = 87.6, preId = 1938 },
            { id = 1942, name = "星结之衣", level = 26, zone = "暴风城", npc = "维恩·拉尔森", x = 51.8, y = 83.5, preId = 1940 },
          },
        },
        {
          id = 1947, faction = "alliance", raceId = "human", raceName = "人类", level = 30, to = 40, name = "法师的魔杖",
          steps = {
            { id = 1947, name = "沼泽之旅", level = 38, zone = "暴风城", npc = "詹妮亚·坎农", x = 49.6, y = 85.8 },
            { id = 1949, name = "隐藏的秘密", level = 38, zone = "尘泥沼泽", npc = "塔贝萨", x = 46.1, y = 57.1, preId = 1947 },
            { id = 1950, name = "解封咒语", level = 30, zone = "千针石林", npc = "大法师提尔斯", x = 78.3, y = 75.7, preId = 1949 },
            { id = 1951, name = "能量仪祭", level = 40, zone = "千针石林", npc = "大法师提尔斯", x = 78.3, y = 75.7, preId = 1950 },
            { id = 1952, name = "法师的魔杖", level = 40, zone = "尘泥沼泽", npc = "塔贝萨", x = 46.1, y = 57.1, preId = 1951 },
          },
        },
        {
          id = 1953, faction = "alliance", raceId = "human", raceName = "人类", level = 35, to = 40, name = "苍穹之力",
          steps = {
            { id = 1953, name = "返回沼泽", level = 40, zone = "铁炉堡", npc = "彬克", x = 27.2, y = 8.3 },
            { id = 1954, name = "地狱火宝珠", level = 40, zone = "尘泥沼泽", npc = "塔贝萨", x = 46.1, y = 57.1 },
            { id = 1955, name = "驱除魔鬼", level = 40, zone = "尘泥沼泽", npc = "塔贝萨", x = 46.1, y = 57.1, preId = 1954 },
            { id = 1956, name = "奥达曼的能量源", level = 40, zone = "尘泥沼泽", npc = "塔贝萨", x = 46.1, y = 57.1, preId = 1955 },
            { id = 1957, name = "法力怒灵", level = 40, zone = "尘泥沼泽", npc = "塔贝萨", x = 46.1, y = 57.1, preId = 1956 },
            { id = 1958, name = "苍穹之力", level = 40, zone = "尘泥沼泽", npc = "塔贝萨", x = 46.1, y = 57.1, preId = 1957 },
          },
        },
      }
      WoWF_Data = {
        meta = { version = "mage-qdb-test" },
        routes = {
          ["skyborne-alliance"] = {
            name = "天裔 (联盟)", faction = "alliance",
            classRunsByClass = { MAGE = mageRuns },
            bands = {
              {
                from = 38, to = 47, zone = "荒芜之地",
                hub = { name = "埃格蒙德的营地", x = 42.0, y = 31.0 },
                questsByClass = {
                  MAGE = {
                    { id = 90001, name = "法师专属阶段任务", level = 40, kind = "class", zone = "荒芜之地", npc = "法师训练师", x = 42.0, y = 31.0 },
                    { id = 90002, name = "荒芜之地关键任务", level = 40, zone = "荒芜之地", npc = "营地NPC", x = 43.0, y = 32.0 },
                  },
                },
              },
            },
          },
        },
        classes = {
          MAGE = {
            name = "法师",
            specs = { { key = "arcane", name = "奥术", recommendedProfs = "", phases = {}, steps = {}, musts = {} } },
            classRuns = mageRuns,
            macros = {},
          },
        },
        dungeons = {
          {
            id = "zul-farrak", name = "祖尔法拉克", minLevel = 45, maxLevel = 48, visit = 45, zone = "塔纳利斯",
            entranceZone = "塔纳利斯", entranceX = 39.1, entranceY = 19.9,
            quests = {
              { id = 2861, name = "塔贝萨的任务", level = 46, minLevel = 40, faction = "alliance", npc = "彬克", zone = "铁炉堡", x = 27.0, y = 8.2 },
              { id = 2861, name = "塔贝萨的任务", level = 46, minLevel = 40, faction = "alliance", npc = "彬克", zone = "铁炉堡", x = 27.0, y = 8.2 },
              { id = 2861, name = "塔贝萨的任务", level = 46, minLevel = 40, faction = "horde", npc = "安娜斯塔西娅·哈特威尔", zone = "幽暗城", x = 85.0, y = 10.2 },
              { id = 99981, name = "职业区分副本任务", level = 46, minLevel = 40, faction = "alliance", classes = { "MAGE" }, npc = "法系NPC", zone = "塔纳利斯", x = 51.0, y = 28.0 },
              { id = 99981, name = "职业区分副本任务", level = 46, minLevel = 40, faction = "alliance", classes = { "WARLOCK" }, npc = "术士NPC", zone = "塔纳利斯", x = 52.0, y = 29.0 },
              { id = 99982, name = "多NPC拾取任务", level = 46, minLevel = 40, faction = "alliance", npc = "拾取NPC甲", zone = "塔纳利斯", x = 53.0, y = 30.0 },
              { id = 99982, name = "多NPC拾取任务", level = 46, minLevel = 40, faction = "alliance", npc = "拾取NPC乙", zone = "塔纳利斯", x = 54.0, y = 31.0 },
            },
          },
        },
        macros = {}, professions = {},
      }
    `;
    const coreOnlyFiles = files.filter((f) => !isDataLuaFile(f));
    const mageRt = new WoWSimulatorRuntime({
      level: 41,
      classKey: 'MAGE',
      raceKey: '天裔 (联盟)',
      faction: 'Alliance',
      completedQuests: [1947, 1949],
    });
    mageRt.loadAddon(addonName, [
      { filename: 'MageDataAndQdbMock.lua', content: mageDataAndQdbMockLua },
      ...coreOnlyFiles,
    ]);

    // 1) /wowf class（MATCH 与 ALL 模式）
    mageRt.runSlashCommand('/wowf class');
    let mageSnap = mageRt.getSnapshot();
    const getChainCardBody = (snap) => {
      const card = summarizeCards(snap).find((c) => c.title.includes('职业任务链与坐标指引'));
      return card ? card.body : '';
    };
    const matchChainBody = getChainCardBody(mageSnap);
    const countOccurrences = (text, needle) => (text.match(new RegExp(needle, 'g')) || []).length;

    const findVisibleBtn = (snap, predicate) => {
      for (const f of Object.values(snap.frames)) {
        if (f.frameType !== 'Button' || !isFrameTreeShown(f, snap.frames)) continue;
        const label = stripWoWFormatting(f.text).trim();
        if (predicate(label)) return f;
      }
      return null;
    };
    const allToggleBtn = findVisibleBtn(mageSnap, (l) => l.includes('查看 1-60 全程'));
    if (allToggleBtn) mageRt.triggerFrameScript(allToggleBtn.id, 'OnClick', 'LeftButton');
    mageSnap = mageRt.getSnapshot();
    const allChainBody = getChainCardBody(mageSnap);

    // 验证 QuestieDB 存在时每条法师职业任务名在「职业与天赋」页只出现 1 次、等级/步数未被覆写、天裔标签正确
    for (const qName of ['明镜湖', '法纹长袍', '星结之衣', '沼泽之旅', '法师的魔杖', '返回沼泽', '苍穹之力']) {
      layoutAndMageChecks.push([`职业页ALL-${qName}仅1次`, countOccurrences(allChainBody, qName) === 1]);
    }
    for (const qName of ['沼泽之旅', '法师的魔杖', '返回沼泽', '苍穹之力']) {
      layoutAndMageChecks.push([`职业页MATCH-${qName}仅1次`, countOccurrences(matchChainBody, qName) === 1]);
    }
    layoutAndMageChecks.push(['职业页Lv.30–40未被QuestieDB覆写为38', allChainBody.includes('Lv.30–40') && !allChainBody.includes('Lv.38')]);
    layoutAndMageChecks.push(['职业页Lv.35–40未被QuestieDB覆写为40', allChainBody.includes('Lv.35–40')]);
    layoutAndMageChecks.push(['1919保留4步未被截断', allChainBody.includes('收集原料') && allChainBody.includes('法纹长袍')]);
    layoutAndMageChecks.push(['天裔路线不误标人类', allChainBody.includes('[天裔 (联盟)]') && !allChainBody.includes('[人类]')]);

    // 2) /wowf route 不再重复职业任务链，只保留练级手法与专精里程碑
    mageRt.runSlashCommand('/wowf route');
    const mageRouteSnap = mageRt.getSnapshot();
    const mageRouteCards = summarizeCards(mageRouteSnap);
    const mageRouteText = mageRouteCards.map((c) => c.title + '\n' + c.body).join('\n');
    const mageQuestNames = ['沼泽之旅', '隐藏的秘密', '解封咒语', '能量仪祭', '法师的魔杖', '返回沼泽', '地狱火宝珠', '驱除魔鬼', '奥达曼的能量源', '法力怒灵', '苍穹之力'];
    layoutAndMageChecks.push([
      '路线页不再出现职业任务链',
      mageQuestNames.every((name) => !mageRouteText.includes(name)),
    ]);
    layoutAndMageChecks.push(['路线页仍渲染升级路线主卡', mageRouteCards.some((c) => c.title.includes('专属升级路线'))]);
    layoutAndMageChecks.push([
      '路线页阶段卡过滤职业专属任务但保留关键任务',
      mageRouteText.includes('荒芜之地关键任务') && !mageRouteText.includes('法师专属阶段任务'),
    ]);
    layoutAndMageChecks.push(['路线页不出现职业专属任务标签', !/\[★[^\]]*职业任务\]/.test(mageRouteText)]);

    // 2.1) 智能匹配页只保留「职业任务」入口，不再铺开任务链
    mageRt.runSlashCommand('/wowf');
    const mageSmartSnap = mageRt.getSnapshot();
    const mageSmartText = summarizeCards(mageSmartSnap).map((c) => c.title + '\n' + c.body).join('\n');
    const mageSmartRaw = Object.values(mageSmartSnap.fontStrings).map((fs) => fs.text || '').join('\n');
    layoutAndMageChecks.push([
      '智能匹配页不再重复职业任务链',
      mageQuestNames.every((name) => !mageSmartText.includes(name)) && mageSmartText.includes('职业与天赋'),
    ]);
    const entryLinkMatch = mageSmartRaw.match(/\|H(wowftab:[^|]*)\|h/);
    const entryLink = entryLinkMatch ? entryLinkMatch[1] : '';
    const entryTab = Number((entryLink.match(/^wowftab:(\d+)/) || [])[1]);
    layoutAndMageChecks.push(['智能匹配页职业任务入口为可点击链接', Boolean(entryLinkMatch)]);
    layoutAndMageChecks.push(['智能匹配页职业任务入口指向职业页(3)', entryTab === 3]);
    const smartEntryCard = Object.values(mageSmartSnap.frames).find((f) => {
      if (f.frameType !== 'Frame' || !f.backdrop) return false;
      return f.fontStrings.some((fid) => String(mageSmartSnap.fontStrings[fid]?.text || '').includes('|Hwowftab:'));
    });
    layoutAndMageChecks.push(['智能匹配页职业任务入口所在卡片存在', Boolean(smartEntryCard)]);
    if (smartEntryCard && entryLink !== '') {
      mageRt.triggerFrameScript(smartEntryCard.id, 'OnHyperlinkClick', entryLink, '「职业与天赋」页', 'LeftButton');
      const smartAfterClick = mageRt.getSnapshot();
      const smartAfterText = summarizeCards(smartAfterClick).map((c) => c.title + '\n' + c.body).join('\n');
      layoutAndMageChecks.push([
        '点击职业任务入口切换到职业与天赋页',
        smartAfterClick.luaErrors.length === 0 && smartAfterText.includes('战斗循环、天赋与职业任务'),
      ]);
    }

    // 3) 祖尔法拉克 #2861 联盟视角仅 1 条且为铁炉堡彬克；不同拾取 NPC 与「显示全部副本」不同职业同 ID 任务不被误删
    mageRt.charState.level = 46;
    mageRt.runSlashCommand('/wowf dungeon');
    const zfSnap = mageRt.getSnapshot();
    const zfCard = summarizeCards(zfSnap).find((c) => c.title.includes('祖尔法拉克'));
    const zfBody = zfCard ? zfCard.body : '';
    layoutAndMageChecks.push(['祖尔法拉克卡片存在', Boolean(zfCard)]);
    layoutAndMageChecks.push(['祖尔法拉克#2861仅出现1次', countOccurrences(zfBody, '塔贝萨的任务') === 1]);
    layoutAndMageChecks.push(['祖尔法拉克#2861联盟显示彬克', zfBody.includes('彬克') && !zfBody.includes('安娜斯塔西娅')]);
    layoutAndMageChecks.push(['MATCH模式保留不同拾取NPC同ID任务', zfBody.includes('拾取NPC甲') && zfBody.includes('拾取NPC乙')]);
    layoutAndMageChecks.push(['MATCH模式仅保留法师职业任务', zfBody.includes('法系NPC') && !zfBody.includes('术士NPC')]);
    const showAllDungeonBtn = findVisibleBtn(zfSnap, (l) => l.includes('看无限服新本'));
    layoutAndMageChecks.push(['副本筛选按钮-看无限服新本存在', Boolean(showAllDungeonBtn)]);
    if (showAllDungeonBtn) mageRt.triggerFrameScript(showAllDungeonBtn.id, 'OnClick', 'LeftButton');
    const zfNewSnap = mageRt.getSnapshot();
    const showAllDungeonBtn2 = findVisibleBtn(zfNewSnap, (l) => l.includes('显示全部副本'));
    layoutAndMageChecks.push(['副本筛选按钮-显示全部副本存在', Boolean(showAllDungeonBtn2)]);
    if (showAllDungeonBtn2) mageRt.triggerFrameScript(showAllDungeonBtn2.id, 'OnClick', 'LeftButton');
    const zfAllSnap = mageRt.getSnapshot();
    const zfAllCards = summarizeCards(zfAllSnap);
    layoutAndMageChecks.push(['已切换到全部副本模式', zfAllCards.some((c) => c.title.includes('当前筛选: 全部'))]);
    const zfAllCard = zfAllCards.find((c) => c.title.includes('祖尔法拉克'));
    const zfAllBody = zfAllCard ? zfAllCard.body : '';
    layoutAndMageChecks.push(['全部副本模式保留同ID不同职业记录', zfAllBody.includes('法系NPC') && zfAllBody.includes('术士NPC')]);
    layoutAndMageChecks.push(['全部副本模式#2861保留双阵营但不重复同阵营', countOccurrences(zfAllBody, '塔贝萨的任务') === 2]);

    // 4) 单步职业任务与回退重复 classRuns 不重复渲染，同时保留末步相同但起始步骤不同的种族链
    const dupFallbackMockLua = `
      WoWF_Data = {
        meta = { version = "dup-test" },
        routes = {
          dwarf = { name = "矮人", faction = "alliance", bands = { { from = 1, to = 60, zone = "丹莫罗", hub = { name = "卡拉诺斯", x = 47.0, y = 52.0 }, quests = {} } } },
          troll = { name = "巨魔", faction = "horde", bands = { { from = 1, to = 60, zone = "杜隆塔尔", hub = { name = "森金村", x = 55.0, y = 74.0 }, quests = {} } } },
        },
        classes = {
          MAGE = {
            name = "法师",
            specs = { { key = "arcane", name = "奥术", recommendedProfs = "", phases = {}, steps = {}, musts = {} } },
            classRuns = {
              { id = 99910, faction = "alliance", raceId = "human", raceName = "人类", level = 40, to = 40, name = "单步职业任务", steps = { { id = 99910, name = "单步职业任务", level = 40, zone = "暴风城", npc = "詹妮亚", x = 49.6, y = 85.8 } } },
              { id = 99910, faction = "alliance", raceId = "gnome", raceName = "侏儒", level = 40, to = 40, name = "单步职业任务", steps = { { id = 99910, name = "单步职业任务", level = 40, zone = "暴风城", npc = "詹妮亚", x = 49.6, y = 85.8 } } },
            },
            macros = {},
          },
          SHAMAN = {
            name = "萨满祭司",
            specs = { { key = "ele", name = "元素", recommendedProfs = "", phases = {}, steps = {}, musts = {} } },
            classRuns = {
              {
                id = 2983, faction = "horde", raceId = "orc", raceName = "兽人", level = 10, to = 13, name = "火焰的召唤",
                steps = {
                  { id = 2983, name = "火焰的召唤(兽人)", level = 10, zone = "杜隆塔尔", npc = "斯瓦特", x = 54.4, y = 42.6 },
                  { id = 1527, name = "火焰的召唤(终步)", level = 13, zone = "杜隆塔尔", npc = "塔尔努", x = 38.5, y = 58.9 },
                },
              },
              {
                id = 2984, faction = "horde", raceId = "tauren", raceName = "牛头人", level = 10, to = 13, name = "火焰的召唤",
                steps = {
                  { id = 2984, name = "火焰的召唤(牛头人)", level = 10, zone = "莫高雷", npc = "纳姆·逐星", x = 48.3, y = 59.1 },
                  { id = 1527, name = "火焰的召唤(终步)", level = 13, zone = "杜隆塔尔", npc = "塔尔努", x = 38.5, y = 58.9 },
                },
              },
            },
            macros = {},
          },
        },
        dungeons = {}, macros = {}, professions = {},
      }
    `;
    const dupFallbackRt = new WoWSimulatorRuntime({
      level: 40,
      classKey: 'MAGE',
      raceKey: '矮人',
      faction: 'Alliance',
    });
    dupFallbackRt.loadAddon(addonName, [
      { filename: 'DupFallbackMock.lua', content: dupFallbackMockLua },
      ...coreOnlyFiles,
    ]);
    dupFallbackRt.runSlashCommand('/wowf class');
    const dupFallbackBody = getChainCardBody(dupFallbackRt.getSnapshot());
    layoutAndMageChecks.push(['单步及重复回退任务链仅显示1次', countOccurrences(dupFallbackBody, '单步职业任务') === 1]);

    const shamanFallbackRt = new WoWSimulatorRuntime({
      level: 10,
      classKey: 'SHAMAN',
      raceKey: '巨魔',
      faction: 'Horde',
    });
    shamanFallbackRt.loadAddon(addonName, [
      { filename: 'ShamanFallbackMock.lua', content: dupFallbackMockLua },
      ...coreOnlyFiles,
    ]);
    shamanFallbackRt.runSlashCommand('/wowf class');
    const shamanFallbackBody = getChainCardBody(shamanFallbackRt.getSnapshot());
    layoutAndMageChecks.push(['回退保留末步相同但起始不同的种族链', shamanFallbackBody.includes('火焰的召唤(兽人)') && shamanFallbackBody.includes('火焰的召唤(牛头人)')]);

    const layoutMageFailed = layoutAndMageChecks.filter(([, ok]) => !ok);
    const mageFinalSnap = mageRt.getSnapshot();
    const dupFbSnap = dupFallbackRt.getSnapshot();
    const shamanFbSnap = shamanFallbackRt.getSnapshot();
    if (wrapSnap.luaErrors.length > 0 || mageFinalSnap.luaErrors.length > 0 || dupFbSnap.luaErrors.length > 0 || shamanFbSnap.luaErrors.length > 0 || layoutMageFailed.length > 0) {
      assertionFailed = true;
      console.error(
        `[Assert Failed] 布局/法师职业任务回归 errors=${wrapSnap.luaErrors.length + mageFinalSnap.luaErrors.length + dupFbSnap.luaErrors.length + shamanFbSnap.luaErrors.length}, failed=${layoutMageFailed.map(([n]) => n).join('|')}`
      );
      if (wrapSnap.luaErrors.length > 0) console.error(wrapSnap.luaErrors);
      if (mageFinalSnap.luaErrors.length > 0) console.error(mageFinalSnap.luaErrors);
      if (dupFbSnap.luaErrors.length > 0) console.error(dupFbSnap.luaErrors);
      if (shamanFbSnap.luaErrors.length > 0) console.error(shamanFbSnap.luaErrors);
    } else {
      console.log('[✓] 宽窗页签布局（含自动换行兜底）与法师职业任务去重回归通过。');
    }
    mageRt.destroy();
    dupFallbackRt.destroy();
    shamanFallbackRt.destroy();

    // 黑石交易技能在无限服 1.60.1（GetRealmName() 返回空串）下的行情与在售数量回归
    const btChecks = [];
    const btRt = new WoWSimulatorRuntime({ level: 40, classKey: 'MAGE', faction: 'Alliance' });
    btRt.loadAddon(addonName, [...coreOnlyFiles]);
    btRt.execLua(`
      function GetRealmName() return "" end
      _G.BlackthornesTSDB = {
        prices = {
          ["Forever-Alliance"] = {
            [4496] = { market = 26849, min = 29000, rivalMin = 29000, quantity = 77, seen = 1795580000 },
          },
          ["Forever-Horde"] = {
            [4496] = { market = 99999, min = 99000, rivalMin = 99000, quantity = 99, seen = 1795580000 },
          },
        },
        lastFullScanByRealm = { ["Forever-Alliance"] = 1795580000 },
      }
      local runtimePrices = {
        [4496] = { market = 26849, min = 25000, rivalMin = 25000, quantity = 13, seen = 1795581100 },
      }
      _G.BlackthornesTS = {
        Config = {
          GetRealmKey = function() return "Forever-Alliance" end,
        },
        Prices = {
          changes = 1,
          GetTable = function() return runtimePrices end,
          GetLastScan = function() return 1795581100 end,
        },
      }
      _G.BlackthornesTS_API = {
        version = 1,
        GetPrice = function(item)
          if item == 4496 then return 26849 end
          return nil
        end,
      }
      WoWFDB = WoWFDB or {}
      WoWFDB.vendorCache = {
        ["查瑞迪·米普斯"] = {
          zone = "尘泥沼泽",
          at = 1795581000,
          [4496] = { id = 4496, price = 20000, stock = -1, stack = 1, zone = "尘泥沼泽", at = 1795581000 },
        },
      }
      WoWF_CraftArb.Reset()

      local supply, supplySource = WoWF_CraftArb.ListedSupply(4496)
      local quote, _, quoteSource = WoWF_CraftArb.SellQuote(4496)
      local rows, meta = WoWF_CraftArb.Analyse({ source = "vendor", onlyProfitable = false })
      local row4496
      for _, r in ipairs(rows) do
        if r.outputID == 4496 then row4496 = r; break end
      end
      __WOW_BRIDGE__:emitString(table.concat({
        "runtime",
        tostring(supply),
        tostring(supplySource),
        tostring(quote),
        tostring(quoteSource),
        tostring(meta and meta.market and meta.market.updatedAt),
        tostring(row4496 and row4496.listedSupply),
        tostring(row4496 and row4496.price),
      }, "|"))
    `, 'BtRuntimeTest.lua');

    const [runtimeOut] = btRt.takeEmittedStrings();
    const rtParts = String(runtimeOut || '').split('|');
    btChecks.push(['运行时-ListedSupply返回13/quantity', rtParts[1] === '13' && rtParts[2] === 'quantity']);
    btChecks.push(['运行时-SellQuote优先min而非API均值', rtParts[3] === '25000' && rtParts[4] === 'min']);
    btChecks.push(['运行时-Analyse返回updatedAt/supply/price', rtParts[5] === '1795581100' && rtParts[6] === '13' && rtParts[7] === '25000']);

    btRt.runSlashCommand('/wowf arb');
    let btArbSnap = btRt.getSnapshot();
    const switchSourceBtn = Object.values(btArbSnap.frames).find(
      (f) => f.frameType === 'Button' && isFrameTreeShown(f, btArbSnap.frames) && stripWoWFormatting(f.text).includes('来源: 制作')
    );
    btChecks.push(['UI-套利页存在来源切换按钮', Boolean(switchSourceBtn)]);
    if (switchSourceBtn) {
      btRt.triggerFrameScript(switchSourceBtn.id, 'OnClick', 'LeftButton');
      btArbSnap = btRt.getSnapshot();
    }
    const btVendorText = summarizeCards(btArbSnap).map((c) => `${c.title}\n${c.body}`).join('\n');
    btChecks.push(['UI-商人套利卡显示13件(偏少)', btVendorText.includes('13 件(偏少)')]);
    btChecks.push(['UI-商人套利卡不再显示未知(行情未扫描)', !btVendorText.includes('未知(行情未扫描)')]);
    btChecks.push(['UI-商人套利卡不再退回行情接口报价', !btVendorText.includes('行情接口报价')]);

    // 仅存档回退（无 _G.BlackthornesTS，GetRealmName() == ""）与标准服名校验
    btRt.execLua(`
      _G.BlackthornesTS = nil
      _G.BlackthornesTS_API = nil
      function GetRealmName() return "" end

      -- 场景 A：BlackthornesTSCharDB 记住服名，在 Forever-Alliance / Forever-Horde 并存时命中联盟表
      _G.BlackthornesTSCharDB = { realmName = "Forever" }
      _G.BlackthornesTSDB = {
        prices = {
          ["Forever-Alliance"] = { [4496] = { market = 26849, min = 25000, quantity = 13, seen = 1795581100 } },
          ["Forever-Horde"] = { [4496] = { market = 99999, min = 99000, quantity = 99, seen = 1795581100 } },
        },
      }
      WoWF_CraftArb.Reset()
      local sA = WoWF_CraftArb.ListedSupply(4496)

      -- 场景 B：无 BlackthornesTSCharDB，仅存在 UnknownRealm-Alliance / UnknownRealm-Horde
      _G.BlackthornesTSCharDB = nil
      _G.BlackthornesTSDB = {
        prices = {
          ["UnknownRealm-Alliance"] = { [4496] = { market = 26849, min = 25000, quantity = 13, seen = 1795581100 } },
          ["UnknownRealm-Horde"] = { [4496] = { market = 99999, min = 99000, quantity = 99, seen = 1795581100 } },
        },
      }
      WoWF_CraftArb.Reset()
      local sB = WoWF_CraftArb.ListedSupply(4496)

      -- 场景 C：跨阵营隔离（部落角色在只有 Forever-Alliance 时不得串读）
      local origFaction = UnitFactionGroup
      function UnitFactionGroup() return "Horde", "部落" end
      _G.BlackthornesTSDB = {
        prices = {
          ["Forever-Alliance"] = { [4496] = { market = 26849, min = 25000, quantity = 13, seen = 1795581100 } },
        },
      }
      WoWF_CraftArb.Reset()
      local sC = WoWF_CraftArb.ListedSupply(4496)
      UnitFactionGroup = origFaction

      -- 标准服名：SomeRealm-Alliance 命中且 min=0 时回退 rivalMin
      function GetRealmName() return "SomeRealm" end
      _G.BlackthornesTSDB = {
        prices = {
          ["SomeRealm-Alliance"] = { [4496] = { market = 26849, min = 0, rivalMin = 24000, quantity = 13, seen = 1795581100 } },
        },
      }
      WoWF_CraftArb.Reset()
      local sD = WoWF_CraftArb.ListedSupply(4496)
      local qD, _, qSrcD = WoWF_CraftArb.SellQuote(4496)

      -- 场景 E：GetRealmName() 返回 "95"（与桶键 CN1 Realm 2 PvE-Alliance 不一致且命空桶），回退命中非空联盟桶
      function GetRealmName() return "95" end
      _G.BlackthornesTSCharDB = nil
      _G.BlackthornesTSDB = {
        prices = {
          ["CN1 Realm 2 PvE-Alliance"] = {
            [4497] = { market = 25241, min = 22700, rivalMin = 22700, quantity = 17, seen = 1795589810 },
          },
        },
        realmPrices = {
          ["CN1 Realm 2 PvE-Alliance"] = {
            [3108] = { "sender", 1795589814, 13662, 13662 },
          },
        },
      }
      WoWF_CraftArb.Reset()
      local sE = WoWF_CraftArb.ListedSupply(4497)
      local sShared, sSharedSrc = WoWF_CraftArb.ListedSupply(3108)

      __WOW_BRIDGE__:emitString(table.concat({
        tostring(sA), tostring(sB), tostring(sC), tostring(sD), tostring(qD), tostring(qSrcD),
        tostring(sE), tostring(sShared), tostring(sSharedSrc)
      }, "|"))
    `, 'BtFallbackTest.lua');

    const [fallbackOut] = btRt.takeEmittedStrings();
    const fbParts = String(fallbackOut || '').split('|');
    btChecks.push(['存档回退A-CharDB记住服名命中Forever-Alliance(13)', fbParts[0] === '13']);
    btChecks.push(['存档回退B-UnknownRealm-Alliance命中(13)', fbParts[1] === '13']);
    btChecks.push(['存档回退C-部落不串读Forever-Alliance(nil)', fbParts[2] === 'nil']);
    btChecks.push(['标准服名-SomeRealm-Alliance命中(13)', fbParts[3] === '13']);
    btChecks.push(['标准服名-min=0时SellQuote回退rivalMin(24000)', fbParts[4] === '24000' && fbParts[5] === 'rivalMin']);
    btChecks.push(['空桶回退E-服名95命空桶回退CN1联盟桶(17)', fbParts[6] === '17']);
    btChecks.push(['共享价标记-仅在realmPrices存在时返回nil/shared', fbParts[7] === 'nil' && fbParts[8] === 'shared']);

    // 校验仅存在于 realmPrices 的商品在商人→拍卖 UI 中显示「未知(共享价无件数)」
    btRt.execLua(`
      _G.BlackthornesTS_API = {
        version = 1,
        GetPrice = function(item)
          if item == 3108 then return 13662 end
          return nil
        end,
      }
      WoWFDB.vendorCache = {
        ["查瑞迪·米普斯"] = {
          zone = "尘泥沼泽",
          at = 1795581000,
          [3108] = { id = 3108, price = 7593, stock = -1, stack = 1, zone = "尘泥沼泽", at = 1795581000 },
        },
      }
      WoWF_CraftArb.Reset()
    `, 'BtSharedUiTest.lua');
    btRt.runSlashCommand('/wowf arb');
    const btSharedSnap = btRt.getSnapshot();
    const btSharedText = summarizeCards(btSharedSnap).map((c) => `${c.title}\n${c.body}`).join('\n');
    btChecks.push(['UI-共享价条目显示未知(共享价无件数)', btSharedText.includes('未知(共享价无件数)')]);
    btRt.runSlashCommand('/wowf arbdebug 3108');
    const dbgSnap = btRt.getSnapshot();
    const dbgMsgJoined = dbgSnap.chatMessages.map((m) => m.text).join('\n');
    btChecks.push(['诊断命令-/wowf arbdebug输出物品诊断行', dbgMsgJoined.includes('[WoWF 套利诊断]') && dbgMsgJoined.includes('item=3108')]);

    // 场景 F：完整全量扫描（lastFullScanByRealm）存在时，不在 prices 里的共享价物品判定为 0 件；
    // 仅有截断扫描（lastCappedScanByRealm）时仍保留未知(共享价无件数)
    btRt.execLua(`
      _G.BlackthornesTSDB.lastCappedScanByRealm = { ["CN1 Realm 2 PvE-Alliance"] = 1795590600 }
      WoWF_CraftArb.Reset()
      local sCapped, srcCapped = WoWF_CraftArb.ListedSupply(3108)

      _G.BlackthornesTSDB.lastFullScanByRealm = { ["CN1 Realm 2 PvE-Alliance"] = 1795590711 }
      WoWF_CraftArb.Reset()
      local sFull, srcFull = WoWF_CraftArb.ListedSupply(3108)
      local filteredRows = WoWF_CraftArb.VendorArbitrage({ minSupply = 100, onlyProfitable = false })
      local has3108InFiltered = false
      for _, r in ipairs(filteredRows) do
        if r.outputID == 3108 then has3108InFiltered = true end
      end

      __WOW_BRIDGE__:emitString(table.concat({
        tostring(sCapped), tostring(srcCapped), tostring(sFull), tostring(srcFull), tostring(has3108InFiltered)
      }, "|"))
    `, 'BtFullScanZeroTest.lua');
    const [fullZeroOut] = btRt.takeEmittedStrings();
    const fzParts = String(fullZeroOut || '').split('|');
    btChecks.push(['截断扫描不误判0件-返回nil/shared', fzParts[0] === 'nil' && fzParts[1] === 'shared']);
    btChecks.push(['全量扫描缺失项判定0件-返回0/fullscan', fzParts[2] === '0' && fzParts[3] === 'fullscan']);
    btChecks.push(['在售过滤>=100过滤掉fullscan 0件条目', fzParts[4] === 'false']);

    // 关闭过滤刷新 /wowf arb 应显示「0 件(当前无挂单)」
    btRt.execLua(`WoWFDB.uiState.craftMinSupply = false`, 'BtFullScanUiPrep.lua');
    btRt.runSlashCommand('/wowf arb');
    let fullZeroSnap = btRt.getSnapshot();
    if (!summarizeCards(fullZeroSnap).some((c) => c.title.includes('重型飞刀') || c.body.includes('0 件(当前无挂单)'))) {
      btRt.runSlashCommand('/wowf arb');
      fullZeroSnap = btRt.getSnapshot();
    }
    const fullZeroText = summarizeCards(fullZeroSnap).map((c) => `${c.title}\n${c.body}`).join('\n');
    btChecks.push(['UI-全量扫描0件显示0件(当前无挂单)', fullZeroText.includes('0 件(当前无挂单)')]);

    // 场景 G：黑石交易技能购物清单写入（商人套利点击按钮两次复用清单 + 制造套利 + 无运行时回退写存档）
    btRt.execLua(`
      local slLists = {}
      local slNextId = 1
      local sl = { version = 0 }
      function sl:All() return slLists end
      function sl:Get(idx) return slLists[idx] end
      function sl:Make(name)
        slLists[#slLists + 1] = { id = slNextId, name = name, items = {} }
        slNextId = slNextId + 1
        sl.version = sl.version + 1
        return #slLists
      end
      function sl:Add(idx, itemID, want)
        local list = slLists[idx]
        if not list then return nil, "missing" end
        for _, it in ipairs(list.items) do
          if it.id == itemID then
            it.want = it.want + want
            sl.version = sl.version + 1
            return true
          end
        end
        list.items[#list.items + 1] = { id = itemID, want = want }
        sl.version = sl.version + 1
        return true
      end
      function sl:SetMaxPay(idx, itemID, copper)
        local list = slLists[idx]
        if not list then return false end
        for _, it in ipairs(list.items) do
          if it.id == itemID then
            if it.maxPay ~= copper then
              it.maxPay = copper
              sl.version = sl.version + 1
            end
            return true
          end
        end
        return false
      end
      _G.BlackthornesTS = { ShoppingLists = sl }
    `, 'BtShoppingListMock.lua');

    const addVendorListBtn = Object.values(fullZeroSnap.frames).find(
      (f) => f.frameType === 'Button' && isFrameTreeShown(f, fullZeroSnap.frames) && stripWoWFormatting(f.text).includes('加入购物清单')
    );
    btChecks.push(['UI-商人套利卡存在加入购物清单按钮', Boolean(addVendorListBtn)]);
    if (addVendorListBtn) {
      btRt.triggerFrameScript(addVendorListBtn.id, 'OnClick', 'LeftButton');
      btRt.triggerFrameScript(addVendorListBtn.id, 'OnClick', 'LeftButton');
    }
    const afterVendorListSnap = btRt.getSnapshot();
    const vendorListChat = afterVendorListSnap.chatMessages.map((m) => m.text).join('\n');
    btChecks.push(['UI-商人加入购物清单无EasyAuction报错', !vendorListChat.includes('EasyAuction')]);
    btChecks.push(['UI-商人加入购物清单提示写入成功', vendorListChat.includes('已写入黑石购物清单')]);

    btRt.execLua(`
      local sl = _G.BlackthornesTS.ShoppingLists
      local all = sl:All()
      local first = all[1]
      local firstItem = first and first.items and first.items[1]
      local craftOk, craftListId = WoWF_CraftArb.AddToShoppingList({
        leaves = { { itemID = 2593, quantity = 3, unit = 160 } },
      }, "测试成品")
      local craftList = all[2]
      local craftItem = craftList and craftList.items and craftList.items[1]

      -- 无 ShoppingLists 运行时时回退写入 BlackthornesTSDB.shoppingLists
      _G.BlackthornesTS = nil
      _G.BlackthornesTSDB.shoppingLists = {}
      _G.BlackthornesTSDB.shoppingListNextId = 10
      local fbOk1, fbId1 = WoWF_CraftArb.AddVendorToShoppingList(4497, 2, 20000)
      local fbOk2 = WoWF_CraftArb.AddVendorToShoppingList(4497, 3, 20000)
      local fbList = _G.BlackthornesTSDB.shoppingLists[1]
      local fbItem = fbList and fbList.items and fbList.items[1]

      __WOW_BRIDGE__:emitString(table.concat({
        tostring(#all),
        tostring(first and first.name),
        tostring(firstItem and firstItem.id),
        tostring(firstItem and firstItem.want),
        tostring(firstItem and firstItem.maxPay),
        tostring(sl.version),
        tostring(craftOk),
        tostring(craftListId),
        tostring(craftItem and craftItem.id),
        tostring(craftItem and craftItem.want),
        tostring(craftItem and craftItem.maxPay),
        tostring(fbOk1 and fbOk2),
        tostring(#_G.BlackthornesTSDB.shoppingLists),
        tostring(fbId1),
        tostring(fbItem and fbItem.want),
        tostring(fbItem and fbItem.maxPay),
      }, "|"))
    `, 'BtShoppingListVerify.lua');
    const [slOut] = btRt.takeEmittedStrings();
    const slParts = String(slOut || '').split('|');
    btChecks.push(['购物清单-商人连点两次复用同一清单并累加(want=2,maxPay=7593)',
      slParts[0] === '2' && slParts[1] === 'WoWF 商人套利' && slParts[2] === '3108' && slParts[3] === '2' && slParts[4] === '7593' && Number(slParts[5]) >= 3]);
    btChecks.push(['购物清单-制造套利AddToShoppingList写入黑石清单',
      slParts[6] === 'true' && slParts[7] === '2' && slParts[8] === '2593' && slParts[9] === '3' && slParts[10] === '168']);
    btChecks.push(['购物清单-无运行时回退写BlackthornesTSDB并累加',
      slParts[11] === 'true' && slParts[12] === '1' && slParts[13] === '10' && slParts[14] === '5' && slParts[15] === '20000']);

    // 场景 H：拍卖→商人套利（低于 NPC 商人收购价的挂单，0% 手续费，充能/自己/过期过滤 + 梯子汇总 + 清单写入）
    btRt.execLua(`
      local slLists, slNextId = {}, 1
      local sl = { version = 0 }
      function sl:All() return slLists end
      function sl:Get(idx) return slLists[idx] end
      function sl:Make(name)
        slLists[#slLists + 1] = { id = slNextId, name = name, items = {} }
        slNextId = slNextId + 1
        sl.version = sl.version + 1
        return #slLists
      end
      function sl:Add(idx, itemID, want)
        local list = slLists[idx]
        if not list then return nil, "missing" end
        for _, it in ipairs(list.items) do
          if it.id == itemID then
            it.want = it.want + want
            sl.version = sl.version + 1
            return true
          end
        end
        list.items[#list.items + 1] = { id = itemID, want = want }
        sl.version = sl.version + 1
        return true
      end
      function sl:SetMaxPay(idx, itemID, copper)
        local list = slLists[idx]
        if not list then return false end
        for _, it in ipairs(list.items) do
          if it.id == itemID then
            it.maxPay = copper
            sl.version = sl.version + 1
            return true
          end
        end
        return false
      end
      _G.BlackthornesTS = { ShoppingLists = sl }
      _G.C_TooltipInfo = {
        GetItemByID = function(id)
          if id == 2970 then
            return { lines = { { type = 0, leftText = "法师短裤" }, { type = 11, price = 500 } } }
          elseif id == 95099 then
            return { lines = { { type = 0, leftText = "无卖价假装备" }, { type = 0, leftText = "不可出售给商人" } } }
          elseif id == 95005 then
            return { lines = { { type = 0, leftText = "有卖价杂物" }, { type = 11, price = 250 } } }
          end
          return nil
        end,
      }
      _G.BlackthornesTSDB = {
        lastFullScanByRealm = { ["CN1 Realm 2 PvE-Alliance"] = 1795592401 },
        prices = {
          ["CN1 Realm 2 PvE-Alliance"] = {
            [2970] = { rivalMin = 300, min = 300, market = 600, quantity = 15, seen = 1795592401, ladder = { 300, 2, 350, 3, 450, 2, 600, 10 } },
            [5530] = { rivalMin = 99, min = 99, market = 120, quantity = 1000, seen = 1795592401 },
            [9327] = { rivalMin = 600, min = 600, market = 620, quantity = 40, seen = 1795592401 },
            [95099] = { rivalMin = 100, min = 100, market = 400, quantity = 2, seen = 1795592401 },
            [95005] = { rivalMin = 100, min = 100, market = 200, quantity = 5, seen = 1795592401 },
            [20745] = { rivalMin = 100, min = 100, market = 200, quantity = 2, seen = 1795592401 },
            [20744] = { rivalMin = 80, min = 80, market = 120, quantity = 4, seen = 1795592401 },
            [90001] = { ownMin = 100, min = 100, quantity = 1, seen = 1795592401 },
            [90002] = { rivalMin = 100, min = 100, quantity = 3, seen = 1795500000 },
            [90003] = { rivalMin = 350, min = 350, quantity = 5, seen = 1795592401 },
          },
        },
        itemFacts = {
          [2970] = { n = "法师短裤", q = 1, c = 4, v = 500 },
          [5530] = { n = "致盲粉", q = 1, c = 15, v = 125 },
          [9327] = { n = "秘密数据存取卡", q = 1, c = 12, v = 625 },
          [95099] = { n = "无卖价假装备", q = 1, c = 4, v = 500 },
          [95005] = { n = "有卖价杂物", q = 1, c = 15, v = 250 },
          [20745] = { n = "充能油测试", q = 1, c = 0, v = 500, ch = 5 },
          [20744] = { n = "初级巫师之油", q = 1, c = 0, v = 500, ch = 5 },
          [90001] = { n = "自己挂单测试", q = 1, c = 4, v = 500 },
          [90002] = { n = "过期挂单测试", q = 1, c = 4, v = 500 },
          [90003] = { n = "无利可图测试", q = 1, c = 4, v = 300 },
        },
        vendorPaid = {
          [20744] = { pay = 100, at = 1795592000 },
        },
      }
      WoWF_CraftArb.Reset()
      local flipRowsGear, flipMeta = WoWF_CraftArb.Analyse({ source = "flip", onlyProfitable = true, flipGearOnly = true })
      local flipRowsAll = WoWF_CraftArb.Analyse({ source = "flip", onlyProfitable = true, flipGearOnly = false })
      local bothRows = WoWF_CraftArb.Analyse({ source = "both", onlyProfitable = true, flipGearOnly = true })
      local r1 = flipRowsGear[1] or {}
      local r2 = flipRowsGear[2] or {}
      local hasFlipInBoth, has5530, has9327, has95099 = false, false, false, false
      for _, r in ipairs(bothRows) do
        if r.kind == "flip" and r.outputID == 2970 then hasFlipInBoth = true end
      end
      for _, r in ipairs(flipRowsAll) do
        if r.outputID == 5530 then has5530 = true end
        if r.outputID == 9327 then has9327 = true end
        if r.outputID == 95099 then has95099 = true end
      end
      local blacklisted95099 = type(WoWFDB.unsellableItems) == "table" and WoWFDB.unsellableItems[95099] == true
      __WOW_BRIDGE__:emitString(table.concat({
        tostring(#flipRowsGear), tostring(#flipRowsAll),
        tostring(r1.outputID), tostring(r1.profit), tostring(r1.cut), tostring(r1.buyableQty), tostring(r1.totalProfit), tostring(r1.vendorSellSource),
        tostring(r2.outputID), tostring(r2.profit), tostring(r2.vendorSellSource),
        tostring(hasFlipInBoth), tostring(flipMeta.flipChecked),
        tostring(has5530), tostring(has9327), tostring(has95099), tostring(blacklisted95099),
      }, "|"))
    `, 'BtVendorFlipTest.lua');
    const [flipOut] = btRt.takeEmittedStrings();
    const flParts = String(flipOut || '').split('|');
    btChecks.push(['拍卖→商人-仅扫装备命中2970(tooltip)与20744(sold)共2条，关闭仅扫装备含3条',
      flParts[0] === '2' && flParts[1] === '3'
      && flParts[2] === '2970' && flParts[3] === '200' && flParts[4] === '0'
      && flParts[5] === '5' && flParts[6] === '850' && flParts[7] === 'tooltip']);
    btChecks.push(['拍卖→商人-实测vendorPaid覆盖充能物品(20744,profit=20,sold)',
      flParts[8] === '20744' && flParts[9] === '20' && flParts[10] === 'sold']);
    btChecks.push(['拍卖→商人-排除致盲粉(5530)、任务品(9327)和Tooltip无卖价品(95099并拉黑)',
      flParts[11] === 'true' && Number(flParts[12]) >= 4
      && flParts[13] === 'false' && flParts[14] === 'false' && flParts[15] === 'false' && flParts[16] === 'true']);

    btRt.runSlashCommand('/wowf arb');
    let flipUiSnap = btRt.getSnapshot();
    for (let clicks = 0; clicks < 4; clicks += 1) {
      const srcBtn = Object.values(flipUiSnap.frames).find(
        (f) => f.frameType === 'Button' && isFrameTreeShown(f, flipUiSnap.frames) && stripWoWFormatting(f.text).startsWith('来源:')
      );
      if (!srcBtn || stripWoWFormatting(srcBtn.text).includes('拍卖→商人')) break;
      btRt.triggerFrameScript(srcBtn.id, 'OnClick', 'LeftButton');
      flipUiSnap = btRt.getSnapshot();
    }
    const flipUiText = summarizeCards(flipUiSnap).map((c) => `${c.title}\n${c.body}`).join('\n');
    btChecks.push(['UI-拍卖→商人卡片展示0%手续费与可扫件数',
      flipUiText.includes('[拍卖→商人]') && flipUiText.includes('法师短裤')
      && flipUiText.includes('0铜（卖给商人）') && flipUiText.includes('低于卖店价可扫')]);
    const addFlipBtn = Object.values(flipUiSnap.frames).find(
      (f) => f.frameType === 'Button' && isFrameTreeShown(f, flipUiSnap.frames) && stripWoWFormatting(f.text).includes('加入购物清单')
    );
    btChecks.push(['UI-拍卖→商人卡存在加入购物清单按钮', Boolean(addFlipBtn)]);
    if (addFlipBtn) {
      btRt.triggerFrameScript(addFlipBtn.id, 'OnClick', 'LeftButton');
    }
    btRt.execLua(`
      local all = _G.BlackthornesTS.ShoppingLists:All()
      local flipList = all[1]
      local flipItem = flipList and flipList.items and flipList.items[1]
      __WOW_BRIDGE__:emitString(table.concat({
        tostring(#all),
        tostring(flipList and flipList.name),
        tostring(flipItem and flipItem.id),
        tostring(flipItem and flipItem.want),
        tostring(flipItem and flipItem.maxPay),
      }, "|"))
    `, 'BtFlipShoppingVerify.lua');
    const [flipSlOut] = btRt.takeEmittedStrings();
    const flSlParts = String(flipSlOut || '').split('|');
    btChecks.push(['购物清单-拍卖→商人写入WoWF拍卖→商人清单(id=2970,want=5,maxPay=400)',
      flSlParts[0] === '1' && flSlParts[1] === 'WoWF 拍卖→商人' && flSlParts[2] === '2970' && flSlParts[3] === '5' && flSlParts[4] === '400']);

    // 场景 I：拍卖→商人连续扫货 / 滚轮连买（含自己挂单过滤、单件连买、堆叠两段锁价、高价二次确认与涨价拦截）
    btRt.execLua(`
      local money = 500000
      function GetMoney() return money end
      local tClock = 100
      function GetTime() return tClock end
      local overrideCalls, clearCalls, calls = 0, 0, {}
      function SetOverrideBindingClick(owner, isPriority, key, btn, mouseBtn)
        overrideCalls = overrideCalls + 1
        _G.__WOWF_TEST_BOUND = { key = key, btn = btn, mouseBtn = mouseBtn }
      end
      function ClearOverrideBindings()
        clearCalls = clearCalls + 1
        _G.__WOWF_TEST_BOUND = nil
      end
      _G.C_AuctionHouse = {
        MakeItemKey = function(id) return { itemID = id } end,
        SendSearchQuery = function(key) calls[#calls + 1] = "search:" .. tostring(key.itemID) return true end,
        GetNumItemSearchResults = function(key)
          if key.itemID == 2970 then return 4 end
          if key.itemID == 95001 then return 1 end
          return 0
        end,
        GetItemSearchResultInfo = function(key, i)
          if key.itemID == 2970 then
            local rows = {
              { auctionID = 101, buyoutAmount = 200, quantity = 1, containsOwnerItem = true },
              { auctionID = 102, buyoutAmount = 300, quantity = 1, containsOwnerItem = false },
              { auctionID = 103, buyoutAmount = 310, quantity = 1, containsOwnerItem = false },
              { auctionID = 104, buyoutAmount = 450, quantity = 1, containsOwnerItem = false },
            }
            return rows[i]
          end
          if key.itemID == 95001 then
            return { auctionID = 201, buyoutAmount = 120000, quantity = 1, containsOwnerItem = false }
          end
          return nil
        end,
        PlaceBid = function(aid, copper) calls[#calls + 1] = "bid:" .. tostring(aid) .. ":" .. tostring(copper) return true end,
        GetNumCommoditySearchResults = function(id) return (id == 20744 or id == 95002) and 2 or 0 end,
        GetCommoditySearchResultInfo = function(id, i)
          if id == 20744 then
            local rows = {
              { unitPrice = 80, quantity = 5, numOwnerItems = 1 },
              { unitPrice = 120, quantity = 5, numOwnerItems = 0 },
            }
            return rows[i]
          end
          if id == 95002 then
            local rows = {
              { unitPrice = 90, quantity = 2, numOwnerItems = 0 },
              { unitPrice = 150, quantity = 3, numOwnerItems = 0 },
            }
            return rows[i]
          end
          return nil
        end,
        StartCommoditiesPurchase = function(id, count) calls[#calls + 1] = "start:" .. tostring(id) .. ":" .. tostring(count) return true end,
        ConfirmCommoditiesPurchase = function(id, count) calls[#calls + 1] = "confirm:" .. tostring(id) .. ":" .. tostring(count) return true end,
        CancelCommoditiesPurchase = function() calls[#calls + 1] = "cancel" end,
      }
      _G.__WOWF_TEST_CALLS = calls
      _G.__WOWF_TEST_GET_COUNTS = function() return overrideCalls, clearCalls end
      _G.__WOWF_TEST_ADVANCE_TIME = function(sec) tClock = tClock + sec end
      _G.__WOWF_TEST_SPEND = function(copper) money = math.max(0, money - (tonumber(copper) or 0)) end
    `, 'BtFlipBuyerMock.lua');

    btRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'AUCTION_HOUSE_SHOW');
    const barSnap0 = btRt.getSnapshot();
    const startFlipBtn = Object.values(barSnap0.frames).find(
      (f) => f.frameType === 'Button' && isFrameTreeShown(f, barSnap0.frames) && stripWoWFormatting(f.text).includes('开始连续扫货')
    );
    const gearToggleBtn = Object.values(barSnap0.frames).find(
      (f) => f.frameType === 'Button' && isFrameTreeShown(f, barSnap0.frames) && stripWoWFormatting(f.text).includes('仅扫装备')
    );
    const wheelToggleBtn = Object.values(barSnap0.frames).find(
      (f) => f.frameType === 'Button' && isFrameTreeShown(f, barSnap0.frames) && stripWoWFormatting(f.text).includes('滚轮连买')
    );
    btChecks.push(['UI-拍卖→商人快速扫货栏含开始、仅扫装备与滚轮按钮',
      Boolean(startFlipBtn) && Boolean(gearToggleBtn) && Boolean(wheelToggleBtn)]);

    if (wheelToggleBtn) btRt.triggerFrameScript(wheelToggleBtn.id, 'OnClick', 'LeftButton');
    if (startFlipBtn) btRt.triggerFrameScript(startFlipBtn.id, 'OnClick', 'LeftButton');
    btRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'ITEM_SEARCH_RESULTS_UPDATED', { itemID: 2970 });
    const afterSearch1 = btRt.getSnapshot();
    const buyNextBtn = Object.values(afterSearch1.frames).find(
      (f) => f.frameType === 'Button' && isFrameTreeShown(f, afterSearch1.frames) && stripWoWFormatting(f.text).includes('买入下一件')
    );
    btRt.execLua(`__WOW_BRIDGE__:emitString(tostring(_G.__WOWF_TEST_BOUND and _G.__WOWF_TEST_BOUND.key or ""))`, 'BtFlipBoundCheck.lua');
    const [boundKeyDuring] = btRt.takeEmittedStrings();
    const wheelFrame = Object.values(afterSearch1.frames).find((f) => f.name === 'WoWFFlipBuyWheelBtn');
    btChecks.push(['扫货UI-搜到实时一口价后按钮切为买入下一件且已绑滚轮',
      Boolean(buyNextBtn) && Boolean(wheelFrame) && boundKeyDuring === 'MOUSEWHEELUP']);
    if (buyNextBtn) btRt.triggerFrameScript(buyNextBtn.id, 'OnClick', 'LeftButton');
    btRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'AUCTION_HOUSE_PURCHASE_COMPLETED', 102);

    btRt.execLua(`__WOWF_TEST_ADVANCE_TIME(1)`, 'BtFlipWheelStep.lua');
    if (wheelFrame) btRt.triggerFrameScript(wheelFrame.id, 'OnClick', 'LeftButton');
    // 无关金额掉落（实际扣减 >= 310 铜）与错误 auctionID 的回执不得提前结算当前买单
    btRt.execLua(`
      local beforeBad = WoWF_CraftArb.FlipBuyer.Status()
      __WOWF_TEST_SPEND(350)
      __WOW_DISPATCH_EVENT__("PLAYER_MONEY")
      local afterMoney = WoWF_CraftArb.FlipBuyer.Status()
      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_PURCHASE_COMPLETED", 999999)
      local afterBad = WoWF_CraftArb.FlipBuyer.Status()
      _G.__WOWF_TEST_PREMATURE_SETTLE = (beforeBad.stats.boughtCount ~= afterMoney.stats.boughtCount)
        or (afterMoney.phase ~= "buying")
        or (beforeBad.stats.boughtCount ~= afterBad.stats.boughtCount)
        or (afterBad.phase ~= "buying")
    `, 'BtFlipMismatchedReceipt.lua');
    btRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'AUCTION_HOUSE_PURCHASE_COMPLETED', 103);
    await new Promise((resolve) => setTimeout(resolve, 350));
    btRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'COMMODITY_SEARCH_RESULTS_UPDATED', 20744);
    btRt.execLua(`WoWF_CraftArb.FlipBuyer.Step()`, 'BtFlipCommodityQuote.lua');
    btRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'COMMODITY_PRICE_UPDATED', 80, 320);
    btRt.execLua(`WoWF_CraftArb.FlipBuyer.Step()`, 'BtFlipCommodityConfirm.lua');
    btRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'COMMODITY_PURCHASE_SUCCEEDED');

    btRt.execLua(`
      _G.__WOWF_TEST_FB_SNAPSHOT = WoWF_CraftArb.FlipBuyer.Status()
      -- 测试买前 Tooltip 二次核对：95098 无卖价必须被拦截并永久拉黑；同时测 10 金二次确认 + 堆叠涨价拦截
      _G.C_TooltipInfo = {
        GetItemByID = function(id)
          if id == 95098 then
            return { lines = { { type = 0, leftText = "未缓存不可卖粉" }, { type = 0, leftText = "无法出售给商人" } } }
          elseif id == 95001 then
            return { lines = { { type = 0, leftText = "高价测试甲" }, { type = 11, price = 150000 } } }
          elseif id == 95002 then
            return { lines = { { type = 0, leftText = "涨价测试油" }, { type = 11, price = 100 } } }
          end
          return nil
        end,
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 95098, name = "假卖价粉", vendorSell = 200, profit = 100 },
        { kind = "flip", outputID = 95001, name = "高价测试甲", vendorSell = 150000, profit = 30000 },
        { kind = "flip", outputID = 95002, name = "涨价测试油", vendorSell = 100, profit = 10 },
      })
      __WOW_DISPATCH_EVENT__("COMMODITY_SEARCH_RESULTS_UPDATED", 95098)
    `, 'BtFlipSafetyStep1.lua');
    await new Promise((resolve) => setTimeout(resolve, 350));
    btRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'ITEM_SEARCH_RESULTS_UPDATED', { itemID: 95001 });
    btRt.execLua(`
      _G.__WOWF_TEST_CALLS_BEFORE_HIGH1 = #_G.__WOWF_TEST_CALLS
      _G.__WOWF_TEST_RHIGH1 = WoWF_CraftArb.FlipBuyer.Step()
      _G.__WOWF_TEST_CALLS_AFTER_HIGH1 = #_G.__WOWF_TEST_CALLS
      _G.__WOWF_TEST_RHIGH2 = WoWF_CraftArb.FlipBuyer.Step()
      _G.__WOWF_TEST_CALLS_AFTER_HIGH2 = #_G.__WOWF_TEST_CALLS
      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_PURCHASE_COMPLETED", 201)
    `, 'BtFlipSafetyStep2.lua');
    await new Promise((resolve) => setTimeout(resolve, 350));
    btRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'COMMODITY_SEARCH_RESULTS_UPDATED', 95002);
    btRt.execLua(`
      WoWF_CraftArb.FlipBuyer.Step()
      _G.__WOWF_TEST_CALLS_BEFORE_JUMP = #_G.__WOWF_TEST_CALLS
      -- 实时总价跳到 220 >= 100*2，必须拒绝并取消
      __WOW_DISPATCH_EVENT__("COMMODITY_PRICE_UPDATED", 110, 220)
      local st = _G.__WOWF_TEST_FB_SNAPSHOT
      local stJump = WoWF_CraftArb.FlipBuyer.Status()
      local unsellableBlacklisted = type(WoWFDB.unsellableItems) == "table" and WoWFDB.unsellableItems[95098] == true
      local boundKey = _G.__WOWF_TEST_BOUND and _G.__WOWF_TEST_BOUND.key or ""
      local high1Calls, high2Calls, jumpCalls = {}, {}, {}
      for i = (_G.__WOWF_TEST_CALLS_BEFORE_HIGH1 or 0) + 1, (_G.__WOWF_TEST_CALLS_AFTER_HIGH1 or 0) do
        high1Calls[#high1Calls + 1] = _G.__WOWF_TEST_CALLS[i]
      end
      for i = (_G.__WOWF_TEST_CALLS_AFTER_HIGH1 or 0) + 1, (_G.__WOWF_TEST_CALLS_AFTER_HIGH2 or 0) do
        high2Calls[#high2Calls + 1] = _G.__WOWF_TEST_CALLS[i]
      end
      for i = (_G.__WOWF_TEST_CALLS_BEFORE_JUMP or 0) + 1, #_G.__WOWF_TEST_CALLS do
        jumpCalls[#jumpCalls + 1] = _G.__WOWF_TEST_CALLS[i]
      end
      __WOW_BRIDGE__:emitString(table.concat({
        tostring(st.phase), tostring(st.stats.boughtCount), tostring(st.stats.boughtUnits), tostring(st.stats.estProfit),
        tostring(_G.__WOWF_TEST_RHIGH1), table.concat(high1Calls, ","),
        tostring(_G.__WOWF_TEST_RHIGH2), table.concat(high2Calls, ","),
        tostring(stJump.phase), tostring(boundKey), tostring(unsellableBlacklisted),
        table.concat(jumpCalls, ","), table.concat(_G.__WOWF_TEST_CALLS, ","),
        tostring(_G.__WOWF_TEST_PREMATURE_SETTLE)
      }, "|"))
    `, 'BtFlipSafetyVerify.lua');
    const [fbOut] = btRt.takeEmittedStrings();
    const fbTestParts = String(fbOut || '').split('|');
    btChecks.push(['连续扫货-单件连买与堆叠两段锁价全流程成交(3笔6件,预计净赚470铜)',
      fbTestParts[0] === 'done' && Number(fbTestParts[1]) === 3 && Number(fbTestParts[2]) === 6 && Number(fbTestParts[3]) === 470 && fbTestParts[13] === 'false']);
    btChecks.push(['连续扫货-买前Tooltip无卖价拦截95098并自动拉黑',
      fbTestParts[10] === 'true' && !String(fbTestParts[12] || '').includes('start:95098')]);
    btChecks.push(['连续扫货-超10金首点不PlaceBid仅返回confirm，二点恰提交bid:201:120000一次',
      fbTestParts[4] === 'confirm' && fbTestParts[5] === '' && fbTestParts[6] === 'true' && fbTestParts[7] === 'bid:201:120000']);
    btChecks.push(['连续扫货-堆叠锁价涨价事件触发cancel且无付款调用并解绑滚轮',
      fbTestParts[8] === 'done' && fbTestParts[9] === ''
      && String(fbTestParts[11] || '').split(',').includes('cancel') && !String(fbTestParts[11] || '').includes('confirm:')]);
    // 队列仍在进行时关闭拍卖行，也必须立刻停止并解绑滚轮
    btRt.execLua(`
      WoWF_CraftArb.FlipBuyer.Start({ { kind = "flip", outputID = 2970, name = "法师短裤", vendorSell = 500, profit = 200 } })
      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_CLOSED")
      local stClosed = WoWF_CraftArb.FlipBuyer.Status()
      __WOW_BRIDGE__:emitString(tostring(stClosed.active) .. "|" .. tostring(_G.__WOWF_TEST_BOUND))
    `, 'BtFlipClosedVerify.lua');
    const [closedOut] = btRt.takeEmittedStrings();
    btChecks.push(['连续扫货-关闭拍卖行自动停止并解绑滚轮', closedOut === 'false|nil']);

    // 场景 J：商人窗口「一键全卖」按钮（紧邻一键卖垃圾，二次点击确认 + 右键切换范围 + 保护致盲粉/任务/锁定）
    btRt.execLua(`
      local mf = CreateFrame("Frame", "MerchantFrame", UIParent)
      mf:Show()
      _G.MerchantFrame = mf
      local junk = CreateFrame("Button", "MerchantSellAllJunkButton", mf)
      junk:Show()
      function junk:GetRight() return 100 end
      _G.MerchantSellAllJunkButton = junk
      local bb = CreateFrame("Button", "MerchantBuyBackItem", mf)
      bb:Show()
      function bb:GetLeft() return 200 end
      _G.MerchantBuyBackItem = bb

      local bags = {
        [0] = {
          [1] = { itemID = 96001, stackCount = 1, quality = 0, isBound = false, isLocked = false, hasNoValue = false },
          [2] = { itemID = 96002, stackCount = 1, quality = 2, isBound = false, isLocked = false, hasNoValue = false },
          [3] = { itemID = 96003, stackCount = 1, quality = 3, isBound = true,  isLocked = false, hasNoValue = false },
          [4] = { itemID = 5530,  stackCount = 5, quality = 1, isBound = false, isLocked = false, hasNoValue = false },
          [5] = { itemID = 9327,  stackCount = 1, quality = 1, isBound = false, isLocked = false, hasNoValue = false },
          [6] = { itemID = 96004, stackCount = 1, quality = 1, isBound = false, isLocked = true,  hasNoValue = false },
        },
      }
      local itemMeta = {
        [96001] = { name = "破烂灰石", quality = 0, sellPrice = 50, classID = 7 },
        [96002] = { name = "未绑定绿剑", quality = 2, sellPrice = 1200, classID = 2 },
        [96003] = { name = "已绑定蓝甲", quality = 3, sellPrice = 5000, classID = 4 },
        [5530]  = { name = "致盲粉", quality = 1, sellPrice = 125, classID = 15 },
        [9327]  = { name = "任务测试卡", quality = 1, sellPrice = 300, classID = 12 },
        [96004] = { name = "锁定白甲", quality = 1, sellPrice = 500, classID = 4 },
      }
      local origGetItemInfo = GetItemInfo
      function GetItemInfo(id)
        local m = itemMeta[tonumber(id)]
        if m then
          return m.name, "|Hitem:" .. id .. "|h[" .. m.name .. "]|h", m.quality, 20, 1, m.classID, 0, 1, "", 0, m.sellPrice
        end
        if origGetItemInfo then return origGetItemInfo(id) end
      end
      _G.C_Item = _G.C_Item or {}
      _G.C_Item.GetItemInfo = GetItemInfo
      _G.C_TooltipInfo = {
        GetItemByID = function(id)
          local m = itemMeta[tonumber(id)]
          if not m or tonumber(id) == 5530 then return nil end
          return { lines = { { type = 0, leftText = m.name }, { type = 11, price = m.sellPrice } } }
        end,
      }
      local soldCalls = {}
      _G.C_Container = {
        GetContainerNumSlots = function(b) return b == 0 and 6 or 0 end,
        GetContainerItemInfo = function(b, s) return bags[b] and bags[b][s] or nil end,
        GetContainerItemID = function(b, s) return bags[b] and bags[b][s] and bags[b][s].itemID or nil end,
        UseContainerItem = function(b, s)
          local slot = bags[b] and bags[b][s]
          if slot then
            soldCalls[#soldCalls + 1] = tostring(b) .. ":" .. tostring(s) .. ":" .. tostring(slot.itemID)
            bags[b][s] = nil
          end
        end,
      }
      _G.__WOWF_SOLD_CALLS = soldCalls
    `, 'BtMerchantSellMock.lua');

    btRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'MERCHANT_SHOW');
    const mercSnap0 = btRt.getSnapshot();
    const mercSellBtn = Object.values(mercSnap0.frames).find((f) => f.name === 'WoWFMercSellAllButton');
    btChecks.push(['商人一键全卖-打开商人创建并展示WoWFMercSellAllButton',
      Boolean(mercSellBtn) && mercSellBtn.shown && stripWoWFormatting(mercSellBtn.text) === '一键全卖']);
    if (mercSellBtn) {
      btRt.triggerFrameScript(mercSellBtn.id, 'OnClick', 'LeftButton');
    }
    const mercSnapArmed = btRt.getSnapshot();
    const mercBtnArmed = Object.values(mercSnapArmed.frames).find((f) => f.name === 'WoWFMercSellAllButton');
    btRt.execLua(`__WOW_BRIDGE__:emitString(tostring(#_G.__WOWF_SOLD_CALLS))`, 'BtMercArmCount.lua');
    const [soldAfterArm] = btRt.takeEmittedStrings();
    btChecks.push(['商人一键全卖-首次左键只预览确认不卖(确认卖,sold=0)',
      soldAfterArm === '0' && Boolean(mercBtnArmed) && stripWoWFormatting(mercBtnArmed.text).includes('确认卖')]);
    if (mercSellBtn) {
      btRt.triggerFrameScript(mercSellBtn.id, 'OnClick', 'LeftButton');
    }
    await new Promise((resolve) => setTimeout(resolve, 450));
    btRt.execLua(`__WOW_BRIDGE__:emitString(table.concat(_G.__WOWF_SOLD_CALLS, ","))`, 'BtMercSafeSold.lua');
    const [safeSoldOut] = btRt.takeEmittedStrings();
    btChecks.push(['商人一键全卖-安全模式仅售灰品与未绑绿装并保护蓝装/致盲粉/任务/锁定',
      safeSoldOut === '0:1:96001,0:2:96002']);

    // 右键切换两次 -> unbound -> all，两次左键后售出已绑定蓝甲 96003，仍保护 5530/9327/96004
    if (mercSellBtn) {
      btRt.triggerFrameScript(mercSellBtn.id, 'OnClick', 'RightButton');
      btRt.triggerFrameScript(mercSellBtn.id, 'OnClick', 'RightButton');
      btRt.triggerFrameScript(mercSellBtn.id, 'OnClick', 'LeftButton');
      btRt.triggerFrameScript(mercSellBtn.id, 'OnClick', 'LeftButton');
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    btRt.execLua(`if MerchantFrame then MerchantFrame:Hide() end`, 'BtMercHide.lua');
    btRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'MERCHANT_CLOSED');
    const mercClosedSnap = btRt.getSnapshot();
    const mercBtnClosed = Object.values(mercClosedSnap.frames).find((f) => f.name === 'WoWFMercSellAllButton');
    btRt.execLua(`
      __WOW_BRIDGE__:emitString(table.concat({
        WoWF_CraftArb.MerchantSeller.GetMode(),
        tostring(WoWF_CraftArb.MerchantSeller.IsMerchantOpen()),
        table.concat(_G.__WOWF_SOLD_CALLS, ",")
      }, "|"))
    `, 'BtMercAllSold.lua');
    const [allSoldOut] = btRt.takeEmittedStrings();
    btChecks.push(['商人一键全卖-右键切全部模式卖出蓝装96003且关窗自动隐藏',
      allSoldOut === 'all|false|0:1:96001,0:2:96002,0:3:96003'
      && (!mercBtnClosed || !mercBtnClosed.shown)]);

    // 紧邻空间不足时（gap=20 < 44），自动避让停靠到 MerchantFrame BOTTOMRIGHT
    btRt.execLua(`
      if MerchantFrame then MerchantFrame:Show() end
      if MerchantBuyBackItem then
        function MerchantBuyBackItem:GetLeft() return 120 end
      end
      __WOW_DISPATCH_EVENT__("MERCHANT_SHOW")
    `, 'BtMercTightLayout.lua');
    const tightSnap = btRt.getSnapshot();
    const tightBtn = Object.values(tightSnap.frames).find((f) => f.name === 'WoWFMercSellAllButton');
    const tightPt = tightBtn && tightBtn.points && tightBtn.points[0];
    const tightRel = tightPt && tightPt.relativeToId != null ? tightSnap.frames[tightPt.relativeToId] : null;
    btChecks.push(['商人一键全卖-默认按钮紧邻空间不足时自动避让到底部右侧',
      Boolean(tightPt) && tightPt.point === 'TOPRIGHT'
      && tightRel && tightRel.name === 'MerchantFrame' && tightPt.relativePoint === 'BOTTOMRIGHT']);

    // 场景 K：CodeRabbit 审查边界回归（已绑灰品保护、确认后背包变动重预览、缺 Tooltip 禁买 facts、SetMaxPay 失败不报全成功）
    btRt.execLua(`
      local cBags = {
        [0] = {
          [1] = { itemID = 96001, stackCount = 1, quality = 0, isBound = true, isLocked = false, hasNoValue = false },
        },
      }
      _G.C_Container.GetContainerNumSlots = function(b) return b == 0 and 2 or 0 end
      _G.C_Container.GetContainerItemInfo = function(b, s) return cBags[b] and cBags[b][s] or nil end
      _G.C_Container.GetContainerItemID = function(b, s) return cBags[b] and cBags[b][s] and cBags[b][s].itemID or nil end
      local cSold = {}
      _G.C_Container.UseContainerItem = function(b, s)
        local slot = cBags[b] and cBags[b][s]
        if slot then cSold[#cSold + 1] = slot.itemID; cBags[b][s] = nil end
      end

      WoWF_CraftArb.MerchantSeller.SetMode("safe")
      local safeBoundItems = WoWF_CraftArb.MerchantSeller.Scan("safe")
      WoWF_CraftArb.MerchantSeller.SetMode("unbound")
      local unboundBoundItems = WoWF_CraftArb.MerchantSeller.Scan("unbound")

      WoWF_CraftArb.MerchantSeller.SetMode("all")
      local st1 = WoWF_CraftArb.MerchantSeller.Click()
      cBags[0][2] = { itemID = 96002, stackCount = 1, quality = 2, isBound = false, isLocked = false, hasNoValue = false }
      local st2 = WoWF_CraftArb.MerchantSeller.Click()
      local soldAfterBagChange = #cSold

      _G.C_TooltipInfo = nil
      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_SHOW")
      local okNoTip, errNoTip = WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 2970, name = "未核验装备", vendorSell = 500, vendorSellSource = "facts", profit = 200 },
      })
      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_CLOSED")

      local origSetMaxPay = _G.BlackthornesTS.ShoppingLists.SetMaxPay
      _G.BlackthornesTS.ShoppingLists.SetMaxPay = function() return false end
      local okCapFail, reasonCapFail, metaCapFail = WoWF_CraftArb.AddFlipToShoppingList(2970, 2, 299)
      _G.BlackthornesTS.ShoppingLists.SetMaxPay = origSetMaxPay
      local failWant, failCap = 0, 0
      if type(metaCapFail) == "table" and metaCapFail.listId then
        local lFail = _G.BlackthornesTS.ShoppingLists:Get(metaCapFail.listId)
        for _, it in ipairs((lFail and lFail.items) or {}) do
          if it.id == 2970 then failWant, failCap = it.want, it.maxPay or 0 end
        end
      end
      local okRetryCap = false
      local retryWant, retryCap = 0, 0
      if not okCapFail and type(metaCapFail) == "table" and metaCapFail.partial and metaCapFail.listId then
        okRetryCap = WoWF_CraftArb.UpdateShoppingListMaxPay(metaCapFail.listId, 2970, 299)
        local l = _G.BlackthornesTS.ShoppingLists:Get(metaCapFail.listId)
        for _, it in ipairs((l and l.items) or {}) do
          if it.id == 2970 then retryWant, retryCap = it.want, it.maxPay or 0 end
        end
      end

      __WOW_BRIDGE__:emitString(table.concat({
        tostring(#safeBoundItems), tostring(#unboundBoundItems),
        tostring(st1), tostring(st2), tostring(soldAfterBagChange),
        tostring(okNoTip), tostring(errNoTip or ""),
        tostring(okCapFail), tostring(metaCapFail and metaCapFail.partial == true),
        tostring(failWant), tostring(failCap),
        tostring(okRetryCap), tostring(retryWant), tostring(retryCap),
      }, "|"))
    `, 'BtEdgeRegressionVerify.lua');
    const [edgeOut] = btRt.takeEmittedStrings();
    const edgeParts = String(edgeOut || '').split('|');
    btChecks.push(['边界回归-已绑灰品在safe/unbound模式下受保护不出售',
      edgeParts[0] === '0' && edgeParts[1] === '0']);
    btChecks.push(['边界回归-确认预览后背包变化强制重新确认且不误卖新增物品',
      edgeParts[2] === 'confirm' && edgeParts[3] === 'confirm' && edgeParts[4] === '0']);
    btChecks.push(['边界回归-缺少Tooltip接口时禁止基于facts缓存价启动扫货',
      edgeParts[5] === 'false' && String(edgeParts[6] || '').includes('Tooltip')]);
    btChecks.push(['边界回归-SetMaxPay失败保留旧限价且支持仅补写新限价不重复加数量',
      edgeParts[7] === 'false' && edgeParts[8] === 'true'
      && edgeParts[9] === '7' && edgeParts[10] === '400'
      && edgeParts[11] === 'true' && edgeParts[12] === '7' && edgeParts[13] === '299']);

    // 场景 L：连续扫货高价拦截回归（防买到超过卖店价的商品）
    btRt.execLua(`
      local moneyL = 500000
      function GetMoney() return moneyL end
      local clockL = 1000
      function GetTime() return clockL end
      local callsL = {}
      local function sliceCalls(fromIdx, toIdx)
        local out = {}
        for idx = fromIdx + 1, toIdx do
          out[#out + 1] = callsL[idx]
        end
        return table.concat(out, ",")
      end
      local searchItemsL = {}
      local commRowsL = {}
      _G.C_TooltipInfo = {
        GetItemByID = function(id)
          if id == 97001 or id == 97002 or id == 97003 or id == 97008 or id == 97009 or id == 97010 or id == 97011 then
            return { lines = { { type = 0, leftText = "装备" }, { type = 11, price = 500 } } }
          elseif id == 97004 or id == 97005 or id == 97006 or id == 97007 then
            return { lines = { { type = 0, leftText = "材料" }, { type = 11, price = 100 } } }
          elseif id == 20744 then
            return { lines = { { type = 0, leftText = "初级巫师之油" }, { type = 11, price = 500 } } }
          end
          return nil
        end,
        GetHyperlink = function(link)
          if type(link) == "string" and link:find("97003:1", 1, true) then
            return { lines = { { type = 0, leftText = "低卖价变体" }, { type = 11, price = 200 } } }
          end
          return nil
        end,
      }
      _G.C_AuctionHouse = {
        MakeItemKey = function(id) return { itemID = id } end,
        SendSearchQuery = function(key)
          callsL[#callsL + 1] = "search:" .. tostring(key.itemID)
          return true
        end,
        GetNumItemSearchResults = function(key)
          local list = searchItemsL[key.itemID]
          return type(list) == "table" and #list or 0
        end,
        GetItemSearchResultInfo = function(key, i)
          local list = searchItemsL[key.itemID]
          return type(list) == "table" and list[i] or nil
        end,
        PlaceBid = function(aid, copper)
          callsL[#callsL + 1] = "bid:" .. tostring(aid) .. ":" .. tostring(copper)
          if aid == 9013 then return false end
          return true
        end,
        GetNumCommoditySearchResults = function(id)
          local list = commRowsL[id]
          return type(list) == "table" and #list or 0
        end,
        GetCommoditySearchResultInfo = function(id, i)
          local list = commRowsL[id]
          return type(list) == "table" and list[i] or nil
        end,
        StartCommoditiesPurchase = function(id, count)
          callsL[#callsL + 1] = "start:" .. tostring(id) .. ":" .. tostring(count)
          return true
        end,
        ConfirmCommoditiesPurchase = function(id, count)
          callsL[#callsL + 1] = "confirm:" .. tostring(id) .. ":" .. tostring(count)
          return true
        end,
        CancelCommoditiesPurchase = function()
          callsL[#callsL + 1] = "cancel"
        end,
      }

      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_SHOW")

      -- 1) 非堆叠物品 quantity=5 但 buyoutAmount=600 >= vendorSell(500)，不得误按 600 < 500*5 下单
      searchItemsL[97001] = {
        { auctionID = 9001, buyoutAmount = 600, quantity = 5, containsOwnerItem = false },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 97001, name = "虚高分组包", vendorSell = 500, vendorSellSource = "tooltip", profit = 200 },
      })
      __WOW_DISPATCH_EVENT__("ITEM_SEARCH_RESULTS_UPDATED", { itemID = 97001 })
      local st1 = WoWF_CraftArb.FlipBuyer.Status()

      -- 2) 非堆叠物品 quantity=5 且 buyoutAmount=300 < vendorSell(500)，每次仅按 1 件计费与计利
      searchItemsL[97002] = {
        { auctionID = 9002, buyoutAmount = 300, quantity = 5, containsOwnerItem = false },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 97002, name = "分组低价包", vendorSell = 500, vendorSellSource = "tooltip", profit = 200 },
      })
      __WOW_DISPATCH_EVENT__("ITEM_SEARCH_RESULTS_UPDATED", { itemID = 97002 })
      WoWF_CraftArb.FlipBuyer.Step()
      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_PURCHASE_COMPLETED", 9002)
      local st2 = WoWF_CraftArb.FlipBuyer.Status()
      WoWF_CraftArb.FlipBuyer.Stop()

      -- 3) itemLink 提示卖价低于基础 itemID 卖价（200 < 500），一口价 250 必须拦截
      searchItemsL[97003] = {
        { auctionID = 9003, buyoutAmount = 250, quantity = 1, containsOwnerItem = false, itemLink = "|Hitem:97003:1|h[低卖价变体]|h" },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 97003, name = "变体装备", vendorSell = 500, vendorSellSource = "tooltip", profit = 250 },
      })
      __WOW_DISPATCH_EVENT__("ITEM_SEARCH_RESULTS_UPDATED", { itemID = 97003 })
      local st3 = WoWF_CraftArb.FlipBuyer.Status()

      -- 4) 堆叠锁价总价虽低于预期但 updatedUnitPrice >= vendorSell（150 >= 100），必须放弃并取消
      commRowsL[97004] = {
        { unitPrice = 80, quantity = 10, numOwnerItems = 0 },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 97004, name = "混档材料", vendorSell = 100, vendorSellSource = "tooltip", profit = 20 },
      })
      __WOW_DISPATCH_EVENT__("COMMODITY_SEARCH_RESULTS_UPDATED", 97004)
      WoWF_CraftArb.FlipBuyer.Step()
      local c4Before = #callsL
      __WOW_DISPATCH_EVENT__("COMMODITY_PRICE_UPDATED", 150, 650)
      local c4Win = sliceCalls(c4Before, #callsL)
      local st4 = WoWF_CraftArb.FlipBuyer.Status()

      -- 5) ready_commodity 期间再次收到涨价 COMMODITY_PRICE_UPDATED，必须立即取消且后续 Step 不付款
      commRowsL[97005] = {
        { unitPrice = 80, quantity = 4, numOwnerItems = 0 },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 97005, name = "二次涨价材料", vendorSell = 100, vendorSellSource = "tooltip", profit = 20 },
      })
      __WOW_DISPATCH_EVENT__("COMMODITY_SEARCH_RESULTS_UPDATED", 97005)
      WoWF_CraftArb.FlipBuyer.Step()
      __WOW_DISPATCH_EVENT__("COMMODITY_PRICE_UPDATED", 80, 320)
      local c5Before = #callsL
      __WOW_DISPATCH_EVENT__("COMMODITY_PRICE_UPDATED", 120, 480)
      local r5After = WoWF_CraftArb.FlipBuyer.Step()
      local c5Win = sliceCalls(c5Before, #callsL)
      local st5 = WoWF_CraftArb.FlipBuyer.Status()

      -- 6) containsOwnerItem=true 且 numOwnerItems=nil 时全部视作自己挂单
      commRowsL[97006] = {
        { unitPrice = 50, quantity = 10, numOwnerItems = nil, containsOwnerItem = true },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 97006, name = "自己堆叠", vendorSell = 100, vendorSellSource = "tooltip", profit = 50 },
      })
      __WOW_DISPATCH_EVENT__("COMMODITY_SEARCH_RESULTS_UPDATED", 97006)
      local st6 = WoWF_CraftArb.FlipBuyer.Status()

      -- 7) 无限服 reported 修正价（20744 => 100 铜）不得被较高 Tooltip（500 铜）抬高，200 铜挂单必须被跳过
      commRowsL[20744] = {
        { unitPrice = 200, quantity = 3, numOwnerItems = 0 },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 20744, name = "初级巫师之油", vendorSell = 100, vendorSellSource = "reported", profit = 20 },
      })
      __WOW_DISPATCH_EVENT__("COMMODITY_SEARCH_RESULTS_UPDATED", 20744)
      local st7 = WoWF_CraftArb.FlipBuyer.Status()

      -- 8) 锁价超过 FLIP_QUOTE_TTL（推进 20 秒）再点 Step() 必须取消旧锁价并重新检索，不得 Confirm
      commRowsL[97007] = {
        { unitPrice = 80, quantity = 3, numOwnerItems = 0 },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 97007, name = "过期锁价材料", vendorSell = 100, vendorSellSource = "tooltip", profit = 20 },
      })
      __WOW_DISPATCH_EVENT__("COMMODITY_SEARCH_RESULTS_UPDATED", 97007)
      WoWF_CraftArb.FlipBuyer.Step()
      __WOW_DISPATCH_EVENT__("COMMODITY_PRICE_UPDATED", 80, 240)
      local c8Before = #callsL
      clockL = clockL + 20
      local r8 = WoWF_CraftArb.FlipBuyer.Step()
      local c8Win = sliceCalls(c8Before, #callsL)
      local st8 = WoWF_CraftArb.FlipBuyer.Status()
      WoWF_CraftArb.FlipBuyer.Stop()

      -- 9) info.itemKey.itemID 与当前队列物品不匹配时必须忽略，不得误买
      searchItemsL[97008] = {
        { auctionID = 9008, buyoutAmount = 100, quantity = 1, containsOwnerItem = false, itemKey = { itemID = 99999 } },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 97008, name = "跨物品防串台", vendorSell = 500, vendorSellSource = "tooltip", profit = 400 },
      })
      __WOW_DISPATCH_EVENT__("ITEM_SEARCH_RESULTS_UPDATED", { itemID = 97008 })
      local st9 = WoWF_CraftArb.FlipBuyer.Status()

      -- 10) 变体 itemLink 的 Tooltip 未能读取时（GetHyperlink 返回 nil），必须拦截该挂单不得按基础价买入
      searchItemsL[97009] = {
        { auctionID = 9009, buyoutAmount = 250, quantity = 1, containsOwnerItem = false, itemLink = "|Hitem:97009:2|h[未就绪变体]|h" },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 97009, name = "未就绪变体装备", vendorSell = 500, vendorSellSource = "tooltip", profit = 250 },
      })
      __WOW_DISPATCH_EVENT__("ITEM_SEARCH_RESULTS_UPDATED", { itemID = 97009 })
      local st10 = WoWF_CraftArb.FlipBuyer.Status()

      -- 11) 混合列表中 groupQty=3 在 groupQty=1 之前，两件买完后仍应保留重检标记触发复查
      searchItemsL[97010] = {
        { auctionID = 9010, buyoutAmount = 250, quantity = 3, containsOwnerItem = false },
        { auctionID = 9011, buyoutAmount = 300, quantity = 1, containsOwnerItem = false },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 97010, name = "混合分组装备", vendorSell = 500, vendorSellSource = "tooltip", profit = 250 },
      })
      __WOW_DISPATCH_EVENT__("ITEM_SEARCH_RESULTS_UPDATED", { itemID = 97010 })
      WoWF_CraftArb.FlipBuyer.Step()
      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_PURCHASE_COMPLETED", 9010)
      WoWF_CraftArb.FlipBuyer.Step()
      local c11Before = #callsL
      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_PURCHASE_COMPLETED", 9011)
      local c11Win = sliceCalls(c11Before, #callsL)
      local st11 = WoWF_CraftArb.FlipBuyer.Status()
      WoWF_CraftArb.FlipBuyer.Stop()

      -- 12) 混合列表中先买 groupQty=3，随后最后一笔单挂 PlaceBid 立即失败，仍应复查同价分组
      searchItemsL[97011] = {
        { auctionID = 9012, buyoutAmount = 250, quantity = 3, containsOwnerItem = false },
        { auctionID = 9013, buyoutAmount = 300, quantity = 1, containsOwnerItem = false },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 97011, name = "尾单失败混合分组", vendorSell = 500, vendorSellSource = "tooltip", profit = 250 },
      })
      __WOW_DISPATCH_EVENT__("ITEM_SEARCH_RESULTS_UPDATED", { itemID = 97011 })
      WoWF_CraftArb.FlipBuyer.Step()
      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_PURCHASE_COMPLETED", 9012)
      local c12Before = #callsL
      local r12 = WoWF_CraftArb.FlipBuyer.Step()
      local c12Win = sliceCalls(c12Before, #callsL)
      local st12 = WoWF_CraftArb.FlipBuyer.Status()
      WoWF_CraftArb.FlipBuyer.Stop()

      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_CLOSED")
      local callsJoined = table.concat(callsL, ",")
      __WOW_BRIDGE__:emitString(table.concat({
        tostring(st1.phase), tostring(st1.stats.skipped),
        tostring(st2.stats.boughtCount), tostring(st2.stats.boughtUnits), tostring(st2.stats.estProfit),
        tostring(st3.phase), tostring(st3.stats.skipped),
        tostring(st4.phase), tostring(st4.stats.skipped),
        tostring(r5After), tostring(st5.phase),
        tostring(st6.phase), tostring(st6.stats.skipped),
        tostring(st7.phase), tostring(st7.stats.skipped),
        tostring(r8), tostring(st8.phase),
        tostring(st9.phase), tostring(st9.stats.skipped),
        callsJoined,
        c4Win, c5Win, c8Win,
        tostring(st10.phase), tostring(st10.stats.skipped),
        c11Win, tostring(st11.phase),
        tostring(r12), c12Win, tostring(st12.phase),
      }, "|"))
    `, 'BtFlipOverpricedGuardVerify.lua');
    const [ovOut] = btRt.takeEmittedStrings();
    const ovParts = String(ovOut || '').split('|');
    const ovCalls = String(ovParts[19] || '');
    const c4Win = String(ovParts[20] || '');
    const c5Win = String(ovParts[21] || '');
    const c8Win = String(ovParts[22] || '');
    const c11Win = String(ovParts[25] || '');
    const c12Win = String(ovParts[28] || '');
    btChecks.push(['高价拦截-非堆叠quantity>1且buyout>=vendorSell不被误判购买',
      ovParts[0] === 'done' && ovParts[1] === '1' && !ovCalls.includes('bid:9001')]);
    btChecks.push(['高价拦截-非堆叠quantity>1低价挂单仅按1件下单与计利',
      ovParts[2] === '1' && ovParts[3] === '1' && ovParts[4] === '200' && ovCalls.includes('bid:9002:300')]);
    btChecks.push(['高价拦截-itemLink变体卖价低于基础itemID卖价时拦截超价挂单',
      ovParts[5] === 'done' && ovParts[6] === '1' && !ovCalls.includes('bid:9003')]);
    btChecks.push(['高价拦截-堆叠锁价updatedUnitPrice>=vendorSell即使总价较低也取消',
      ovParts[7] === 'done' && ovParts[8] === '1' && c4Win === 'cancel' && !c4Win.includes('confirm:')]);
    btChecks.push(['高价拦截-ready_commodity期间再次涨价立即取消且不确认付款',
      ovParts[9] === 'false' && ovParts[10] === 'done' && c5Win === 'cancel' && !c5Win.includes('confirm:')]);
    btChecks.push(['高价拦截-堆叠containsOwnerItem无numOwnerItems时全部跳过',
      ovParts[11] === 'done' && ovParts[12] === '1' && !ovCalls.includes('start:97006')]);
    btChecks.push(['高价拦截-无限服reported修正价不被较高Tooltip抬高而买入高价油',
      ovParts[13] === 'done' && ovParts[14] === '1' && !ovCalls.includes('start:20744')]);
    btChecks.push(['高价拦截-堆叠锁价超时TTL后强制取消并重新检索不直接Confirm',
      ovParts[15] === 'searching' && ovParts[16] === 'searching' && c8Win === 'cancel,search:97007' && !c8Win.includes('confirm:97007')]);
    btChecks.push(['高价拦截-跨物品itemKey不匹配挂单被忽略不下单',
      ovParts[17] === 'done' && ovParts[18] === '1' && !ovCalls.includes('bid:9008')]);
    btChecks.push(['高价拦截-变体itemLink未读取到Tooltip时直接拦截不回退基础卖价',
      ovParts[23] === 'done' && ovParts[24] === '1' && !ovCalls.includes('bid:9009')]);
    btChecks.push(['高价拦截-混合列表groupQty>1后买单挂单仍保留同价分组复查',
      c11Win === 'search:97010' && ovParts[26] === 'searching']);
    btChecks.push(['高价拦截-混合列表尾单PlaceBid失败耗尽时仍保留同价分组复查',
      ovParts[27] === 'false' && c12Win === 'bid:9013:300,search:97011' && ovParts[29] === 'searching']);

    // 场景 M：过滤利润少于 1 银（100 铜）的单件物品（列表分析、入队、实时一口价/变体及堆叠豁免）
    btRt.execLua(`
      local moneyM = 500000
      function GetMoney() return moneyM end
      local clockM = 2000
      function GetTime() return clockM end
      local callsM = {}
      local searchItemsM = {}
      local commRowsM = {}

      _G.C_TooltipInfo = {
        GetItemByID = function(id)
          if id == 98001 or id == 98002 or id == 98010 or id == 98011 or id == 98012 then
            return { lines = { { type = 0, leftText = "单件装备" }, { type = 11, price = 500 } } }
          elseif id == 98003 then
            return { lines = { { type = 0, leftText = "非装备单件" }, { type = 11, price = 300 } } }
          elseif id == 98004 or id == 98013 then
            return { lines = { { type = 0, leftText = "堆叠商品" }, { type = 11, price = 100 } } }
          end
          return nil
        end,
        GetHyperlink = function(link)
          if type(link) == "string" and link:find("98012:1", 1, true) then
            return { lines = { { type = 0, leftText = "差一铜变体" }, { type = 11, price = 399 } } }
          end
          return nil
        end,
      }
      _G.BlackthornesTSDB = {
        lastFullScanByRealm = { ["CN1 Realm 2 PvE-Alliance"] = 1795592500 },
        commodity = {
          [98003] = false,
          [98004] = true,
        },
        prices = {
          ["CN1 Realm 2 PvE-Alliance"] = {
            [98001] = { rivalMin = 401, min = 401, market = 600, quantity = 1, seen = 1795592500 },
            [98002] = { rivalMin = 400, min = 400, market = 600, quantity = 3, seen = 1795592500, ladder = { 400, 1, 450, 2 } },
            [98003] = { rivalMin = 201, min = 201, market = 400, quantity = 1, seen = 1795592500 },
            [98004] = { rivalMin = 80, min = 80, market = 120, quantity = 5, seen = 1795592500, ladder = { 80, 5 } },
          },
        },
        itemFacts = {
          [98001] = { n = "差一铜单件甲", q = 2, c = 4, v = 500 },
          [98002] = { n = "满一银单件甲", q = 2, c = 4, v = 500 },
          [98003] = { n = "非装备单件杂物", q = 1, c = 15, v = 300 },
          [98004] = { n = "薄利堆叠布", q = 1, c = 7, v = 100 },
        },
      }
      WoWF_CraftArb.Reset()
      local rowsM1 = WoWF_CraftArb.Analyse({ source = "flip", onlyProfitable = true, flipGearOnly = false })
      local mapM1 = {}
      for _, row in ipairs(rowsM1) do
        mapM1[row.outputID] = row
      end

      _G.C_AuctionHouse = {
        MakeItemKey = function(id) return { itemID = id } end,
        SendSearchQuery = function(key)
          callsM[#callsM + 1] = "search:" .. tostring(key.itemID)
          return true
        end,
        GetNumItemSearchResults = function(key)
          local list = searchItemsM[key.itemID]
          return type(list) == "table" and #list or 0
        end,
        GetItemSearchResultInfo = function(key, i)
          local list = searchItemsM[key.itemID]
          return type(list) == "table" and list[i] or nil
        end,
        PlaceBid = function(aid, copper)
          callsM[#callsM + 1] = "bid:" .. tostring(aid) .. ":" .. tostring(copper)
          return true
        end,
        GetNumCommoditySearchResults = function(id)
          local list = commRowsM[id]
          return type(list) == "table" and #list or 0
        end,
        GetCommoditySearchResultInfo = function(id, i)
          local list = commRowsM[id]
          return type(list) == "table" and list[i] or nil
        end,
        StartCommoditiesPurchase = function(id, count)
          callsM[#callsM + 1] = "start:" .. tostring(id) .. ":" .. tostring(count)
          return true
        end,
        ConfirmCommoditiesPurchase = function(id, count)
          callsM[#callsM + 1] = "confirm:" .. tostring(id) .. ":" .. tostring(count)
          return true
        end,
        CancelCommoditiesPurchase = function()
          callsM[#callsM + 1] = "cancel"
        end,
      }

      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_SHOW")

      -- M2: Start 入队过滤
      local okStartLow, msgStartLow = WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 98001, name = "差一铜单件甲", classID = 4, vendorSell = 500, vendorSellSource = "tooltip", profit = 99 },
      })
      local okStartEdge = WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 98002, name = "满一银单件甲", classID = 4, vendorSell = 500, vendorSellSource = "tooltip", profit = 100 },
      })
      WoWF_CraftArb.FlipBuyer.Stop()

      -- M3a: 实时单件 401/500 (利润99) -> 跳过不下单
      searchItemsM[98010] = {
        { auctionID = 98101, buyoutAmount = 401, quantity = 1, containsOwnerItem = false },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 98010, name = "实时差一铜单件", classID = 4, vendorSell = 500, vendorSellSource = "tooltip", profit = 200 },
      })
      __WOW_DISPATCH_EVENT__("ITEM_SEARCH_RESULTS_UPDATED", { itemID = 98010 })
      local stM3a = WoWF_CraftArb.FlipBuyer.Status()

      -- M3b: 实时混合两口：400(利润100) + 450(利润50) -> 仅买400，不买450
      searchItemsM[98011] = {
        { auctionID = 98111, buyoutAmount = 400, quantity = 1, containsOwnerItem = false },
        { auctionID = 98112, buyoutAmount = 450, quantity = 1, containsOwnerItem = false },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 98011, name = "边界放行单件", classID = 4, vendorSell = 500, vendorSellSource = "tooltip", profit = 100 },
      })
      __WOW_DISPATCH_EVENT__("ITEM_SEARCH_RESULTS_UPDATED", { itemID = 98011 })
      WoWF_CraftArb.FlipBuyer.Step()
      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_PURCHASE_COMPLETED", 98111)
      local stM3b = WoWF_CraftArb.FlipBuyer.Status()

      -- M3c: itemLink 变体实际卖价 399，挂单 300（实际利润 99 < 100）-> 拦截
      searchItemsM[98012] = {
        { auctionID = 98121, buyoutAmount = 300, quantity = 1, containsOwnerItem = false, itemLink = "|Hitem:98012:1|h[差一铜变体]|h" },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 98012, name = "变体差一铜", classID = 4, vendorSell = 500, vendorSellSource = "tooltip", profit = 200 },
      })
      __WOW_DISPATCH_EVENT__("ITEM_SEARCH_RESULTS_UPDATED", { itemID = 98012 })
      local stM3c = WoWF_CraftArb.FlipBuyer.Status()

      -- M4: 堆叠商品单件利润 20 铜 (<100) 不受单件门槛限制，正常锁定并买入 5 件
      commRowsM[98013] = {
        { unitPrice = 80, quantity = 5, numOwnerItems = 0 },
      }
      WoWF_CraftArb.FlipBuyer.Start({
        { kind = "flip", outputID = 98013, name = "薄利堆叠测试", classID = 7, vendorSell = 100, vendorSellSource = "tooltip", profit = 20 },
      })
      __WOW_DISPATCH_EVENT__("COMMODITY_SEARCH_RESULTS_UPDATED", 98013)
      WoWF_CraftArb.FlipBuyer.Step()
      __WOW_DISPATCH_EVENT__("COMMODITY_PRICE_UPDATED", 80, 400)
      WoWF_CraftArb.FlipBuyer.Step()
      __WOW_DISPATCH_EVENT__("COMMODITY_PURCHASE_SUCCEEDED")
      local stM4 = WoWF_CraftArb.FlipBuyer.Status()

      __WOW_DISPATCH_EVENT__("AUCTION_HOUSE_CLOSED")
      __WOW_BRIDGE__:emitString(table.concat({
        tostring(mapM1[98001] ~= nil),
        tostring(mapM1[98002] ~= nil),
        tostring(mapM1[98002] and mapM1[98002].buyableQty or 0),
        tostring(mapM1[98002] and mapM1[98002].totalProfit or 0),
        tostring(mapM1[98002] and mapM1[98002].maxBuyPrice or 0),
        tostring(mapM1[98003] ~= nil),
        tostring(mapM1[98004] ~= nil),
        tostring(mapM1[98004] and mapM1[98004].maxBuyPrice or 0),
        tostring(okStartLow),
        tostring(type(msgStartLow) == "string" and msgStartLow:find("1银", 1, true) ~= nil),
        tostring(okStartEdge),
        tostring(stM3a.phase), tostring(stM3a.stats.skipped),
        tostring(stM3b.phase), tostring(stM3b.stats.boughtCount), tostring(stM3b.stats.estProfit),
        tostring(stM3c.phase), tostring(stM3c.stats.skipped),
        tostring(stM4.phase), tostring(stM4.stats.boughtCount), tostring(stM4.stats.boughtUnits), tostring(stM4.stats.estProfit),
        table.concat(callsM, ","),
      }, "|"))
    `, 'BtFlipMinSingleProfitVerify.lua');
    const [mOut] = btRt.takeEmittedStrings();
    const mParts = String(mOut || '').split('|');
    const callsM = String(mParts[22] || '');
    btChecks.push(['低利单件过滤-列表剔除99铜护甲单件与commodity=false非装备单件，保留100铜单件(maxPay=400)与薄利堆叠品',
      mParts[0] === 'false' && mParts[1] === 'true'
      && mParts[2] === '1' && mParts[3] === '100' && mParts[4] === '400'
      && mParts[5] === 'false' && mParts[6] === 'true' && mParts[7] === '99']);
    btChecks.push(['低利单件过滤-FlipBuyer.Start拒绝99铜单件入队并放行100铜单件',
      mParts[8] === 'false' && mParts[9] === 'true' && mParts[10] === 'true']);
    btChecks.push(['低利单件过滤-实时一口价拦截99铜与50铜挂单并成交100铜边界挂单',
      mParts[11] === 'done' && mParts[12] === '1' && !callsM.includes('bid:98101')
      && mParts[13] === 'done' && mParts[14] === '1' && mParts[15] === '100'
      && callsM.includes('bid:98111:400') && !callsM.includes('bid:98112')]);
    btChecks.push(['低利单件过滤-变体itemLink实际利润99铜被拦截且堆叠品单件20铜正常成交5件',
      mParts[16] === 'done' && mParts[17] === '1' && !callsM.includes('bid:98121')
      && mParts[18] === 'done' && mParts[19] === '1' && mParts[20] === '5' && mParts[21] === '100'
      && callsM.includes('confirm:98013:5')]);

    const btFailed = btChecks.filter(([, ok]) => !ok);
    const btSnapFinal = btRt.getSnapshot();
    if (btSnapFinal.luaErrors.length > 0 || btFailed.length > 0) {
      assertionFailed = true;
      console.error(
        `[Assert Failed] 黑石空服名在售数量回归 errors=${btSnapFinal.luaErrors.length}, failed=${btFailed.map(([n]) => n).join('|')}`
      );
      if (btSnapFinal.luaErrors.length > 0) console.error(btSnapFinal.luaErrors);
    } else {
      console.log('[✓] 黑石交易技能空服名（无限服 1.60.1）在售数量与报价回归通过。');
    }
    btRt.destroy();
  }

  // 升级路线多个平行区域时优先展示用户当前区域回归（含 7 区域截断保活、别名、非匹配/空区域、重叠阶段、切换区域自动刷新）
  if (opts.assert && addonName.toLowerCase() === 'wowf') {
    const coreOnlyFiles = files.filter((f) => !isDataLuaFile(f));
    const zonePriorityMockLua = `
      QuestDB = {
        name = function(id)
          local t = {
            [9101] = "凄凉测试任务",
            [9102] = "荆棘谷测试任务",
            [9103] = "千针石林测试任务",
            [9104] = "阿拉希测试任务",
            [9105] = "河林测试任务",
            [9106] = "尘泥沼泽测试任务",
            [9107] = "悲伤沼泽测试任务",
            [9108] = "黑海岸测试任务",
            [9109] = "泽风岛测试任务",
            [9110] = "西部荒野测试任务",
          }
          return t[id]
        end,
        questLevel = function() return 35 end,
        requiredLevel = function() return 30 end,
      }
      WoWF_Data = {
        meta = { version = "zone-priority-test" },
        routes = {
          human = {
            name = "人类",
            faction = "alliance",
            classes = { "MAGE" },
            bands = {
              {
                from = 32, to = 37, zone = "凄凉之地",
                hub = { name = "尼耶尔前哨站", x = 66.2, y = 7.0 },
                altZones = {
                  { zone = "荆棘谷", hub = "反抗军营地", from = 30, to = 38, x = 38.2, y = 4.0 },
                  { zone = "千针石林", hub = "乱风岗", from = 30, to = 37, x = 45.1, y = 50.3 },
                  { zone = "阿拉希高地", hub = "避难谷地", from = 30, to = 39, x = 45.8, y = 47.6 },
                  { zone = "河林", hub = "河林营地", from = 32, to = 45, x = 50.0, y = 50.0 },
                  { zone = "尘泥沼泽", hub = "塞拉摩", from = 35, to = 42, x = 66.1, y = 51.5 },
                  { zone = "悲伤沼泽", hub = "斯通纳德", from = 32, to = 43, x = 45.0, y = 55.0 },
                },
                quests = {},
              },
            },
          },
          ["skyborne-alliance"] = {
            name = "天裔 (联盟)",
            faction = "alliance",
            classes = { "MAGE" },
            bands = {
              {
                from = 1, to = 12, zone = "泽风岛 (Zephras Isle)",
                hub = { name = "泽风庇护所", x = 48.0, y = 52.0 },
                quests = {},
              },
              {
                from = 12, to = 19, zone = "西部荒野",
                hub = { name = "哨兵岭", x = 56.3, y = 47.5 },
                altZones = {
                  { zone = "黑海岸", hub = "奥伯丁", from = 11, to = 20, x = 37.5, y = 43.8 },
                },
                quests = {},
              },
            },
          },
          dwarf = {
            name = "矮人",
            faction = "alliance",
            classes = { "MAGE" },
            bands = {
              {
                from = 32, to = 37, zone = "凄凉之地",
                hub = { name = "尼耶尔前哨站", x = 66.2, y = 7.0 },
                altZones = {
                  { zone = "荆棘谷", hub = "反抗军营地", from = 30, to = 38, x = 38.2, y = 4.0 },
                  { zone = "千针石林", hub = "乱风岗", from = 30, to = 37, x = 45.1, y = 50.3 },
                  { zone = "阿拉希高地", hub = "避难谷地", from = 30, to = 39, x = 45.8, y = 47.6 },
                  { zone = "河林", hub = "河林营地", from = 32, to = 45, x = 50.0, y = 50.0 },
                  { zone = "尘泥沼泽", hub = "塞拉摩", from = 35, to = 42, x = 66.1, y = 51.5 },
                },
                quests = {},
              },
              {
                from = 34, to = 40, zone = "悲伤沼泽",
                hub = { name = "斯通纳德", x = 45.0, y = 55.0 },
                quests = {},
              },
            },
          },
          gnome = {
            name = "侏儒",
            faction = "alliance",
            classes = { "MAGE" },
            bands = {
              {
                from = 32, to = 37, zone = "凄凉之地",
                hub = { name = "尼耶尔前哨站", x = 66.2, y = 7.0 },
                altZones = {
                  { zone = "湿地", hub = "米奈希尔港", from = 20, to = 36 },
                },
                quests = {},
              },
            },
          },
        },
        classes = {
          MAGE = { name = "法师", specs = { { key = "frost", name = "冰霜专精", recommendedProfs = "", phases = {}, steps = {}, musts = {} } } },
        },
        dungeons = {},
        macros = {},
        professions = {},
        zoneQuests = {
          ["凄凉之地"] = { { id = 9101, f = "b", min = 30, lv = 35, maxLv = 37 } },
          ["荆棘谷"] = { { id = 9102, f = "b", min = 30, lv = 35, maxLv = 38 } },
          ["千针石林"] = { { id = 9103, f = "b", min = 30, lv = 35, maxLv = 37 } },
          ["阿拉希高地"] = { { id = 9104, f = "b", min = 30, lv = 35, maxLv = 39 } },
          ["河林"] = { { id = 9105, f = "b", min = 32, lv = 35, maxLv = 45 } },
          ["尘泥沼泽"] = { { id = 9106, f = "b", min = 32, lv = 35, maxLv = 42 } },
          ["悲伤沼泽"] = { { id = 9107, f = "b", min = 32, lv = 35, maxLv = 43 } },
          ["黑海岸"] = { { id = 9108, f = "b", min = 10, lv = 12, maxLv = 20 } },
          ["泽风岛"] = { { id = 9109, f = "b", min = 1, lv = 12, maxLv = 12 } },
          ["西部荒野"] = { { id = 9110, f = "b", min = 10, lv = 12, maxLv = 19 } },
        },
      }
    `;

    const zpChecks = [];
    const runZoneScenario = (charOpts, zone) => {
      const rt = new WoWSimulatorRuntime({
        level: charOpts.level ?? 35,
        classKey: 'MAGE',
        raceKey: charOpts.raceKey ?? '人类',
        faction: 'Alliance',
        zone,
      });
      rt.loadAddon(addonName, [{ filename: 'ZonePriorityMock.lua', content: zonePriorityMockLua }, ...coreOnlyFiles]);
      rt.runSlashCommand('/wowf route');
      const routeSnap = rt.getSnapshot();
      const routeCards = summarizeCards(routeSnap);
      rt.runSlashCommand('/wowf');
      const smartSnap = rt.getSnapshot();
      const smartCards = summarizeCards(smartSnap);
      const tag = `Lv.${charOpts.level ?? 35}/${charOpts.raceKey ?? '人类'}/${zone || '空区域'}`;
      zpChecks.push([`零Lua错误(${tag})`, routeSnap.luaErrors.length === 0 && smartSnap.luaErrors.length === 0]);
      return { rt, routeSnap, routeCards, smartSnap, smartCards };
    };

    // 1. 当前区域位于第 7 个平行区域（悲伤沼泽）：必须置顶且不被 6 卡上限截断，剩余区域保持原相对顺序
    const s1 = runZoneScenario({ level: 35 }, '悲伤沼泽');
    const s1Stage = s1.routeCards.find((c) => c.title.includes('[当前角色所在阶段]'));
    const s1ZoneCards = s1.routeCards.filter((c) => c.title.includes('[区域任务链]'));
    const s1BlockLines = (s1Stage?.body || '').split('\n');
    const s1SorrowIdx = s1BlockLines.findIndex((l) => l.includes('悲伤沼泽'));
    const s1DesolaceIdx = s1BlockLines.findIndex((l) => l.includes('凄凉之地'));
    const s1StvIdx = s1BlockLines.findIndex((l) => l.includes('荆棘谷'));
    const s1NeedleIdx = s1BlockLines.findIndex((l) => l.includes('千针石林'));
    const s1SmartNav = s1.smartCards.find((c) => c.title.includes('当前角色升级导航'));
    const s1SmartZonesLine = (s1SmartNav?.body || '').split('\n').find((l) => l.includes('适龄练级区域:')) || '';
    const s1SmartHubLine = (s1SmartNav?.body || '').split('\n').find((l) => l.includes('当前营地/据点:')) || '';
    zpChecks.push(['7区域置顶-阶段区域清单悲伤沼泽排最前且带[当前]',
      s1SorrowIdx > 0 && s1SorrowIdx < s1DesolaceIdx && s1BlockLines[s1SorrowIdx].includes('[当前]')]);
    zpChecks.push(['7区域置顶-其余区域保持原相对顺序',
      s1DesolaceIdx < s1StvIdx && s1StvIdx < s1NeedleIdx]);
    zpChecks.push(['7区域置顶-第7区域任务链卡置顶且总数为6张',
      s1ZoneCards.length === 6 && s1ZoneCards[0].title.includes('悲伤沼泽') && s1ZoneCards[0].title.includes('[当前区域]')]);
    zpChecks.push(['7区域置顶-智能匹配页适龄区域首项为悲伤沼泽且营地为斯通纳德',
      s1SmartZonesLine.indexOf('悲伤沼泽') < s1SmartZonesLine.indexOf('凄凉之地') && s1SmartHubLine.includes('斯通纳德')]);
    s1.rt.destroy();

    // 2. 区域别名命中（河林地 -> 河林）
    const s2 = runZoneScenario({ level: 35 }, '河林地');
    const s2Stage = s2.routeCards.find((c) => c.title.includes('[当前角色所在阶段]'));
    const s2ZoneCards = s2.routeCards.filter((c) => c.title.includes('[区域任务链]'));
    const s2BlockLines = (s2Stage?.body || '').split('\n');
    const s2RiverIdx = s2BlockLines.findIndex((l) => l.includes('河林'));
    const s2DesolaceIdx = s2BlockLines.findIndex((l) => l.includes('凄凉之地'));
    zpChecks.push(['别名匹配-河林地置顶河林',
      s2RiverIdx > 0 && s2RiverIdx < s2DesolaceIdx && s2ZoneCards[0]?.title.includes('河林')]);
    s2.rt.destroy();

    // 3. 非匹配区域（暴风城）与空区域（""）保持原序且无[当前]标注
    for (const [label, z] of [['非匹配区域-暴风城', '暴风城'], ['空区域', '']]) {
      const s3 = runZoneScenario({ level: 35 }, z);
      const s3Stage = s3.routeCards.find((c) => c.title.includes('[当前角色所在阶段]'));
      const s3ZoneCards = s3.routeCards.filter((c) => c.title.includes('[区域任务链]'));
      const s3BlockLines = (s3Stage?.body || '').split('\n');
      const dIdx = s3BlockLines.findIndex((l) => l.includes('凄凉之地'));
      const stvIdx = s3BlockLines.findIndex((l) => l.includes('荆棘谷'));
      zpChecks.push([`${label}-保持凄凉之地最前且无当前标记`,
        dIdx > 0 && dIdx < stvIdx && !s3Stage.body.includes('[当前]') && s3ZoneCards[0]?.title.includes('凄凉之地') && !s3ZoneCards[0]?.title.includes('[当前区域]')]);
      s3.rt.destroy();
    }

    // 4. 重叠阶段（Lv.12 天裔联盟在黑海岸）：Lv.12-19 阶段优先于 Lv.1-12 且黑海岸置顶
    const s4 = runZoneScenario({ level: 12, raceKey: '天裔' }, '黑海岸');
    const s4StageCards = s4.routeCards.filter((c) => c.title.includes('[当前角色所在阶段]'));
    const s4BlockLines = (s4StageCards[0]?.body || '').split('\n');
    const s4DarkshoreIdx = s4BlockLines.findIndex((l) => l.includes('黑海岸'));
    const s4WestfallIdx = s4BlockLines.findIndex((l) => l.includes('西部荒野'));
    zpChecks.push(['重叠阶段-Lv12-19含黑海岸排在Lv1-12前且黑海岸置顶',
      s4StageCards.length === 2 && s4StageCards[0].title.includes('Lv.12') && s4DarkshoreIdx > 0 && s4DarkshoreIdx < s4WestfallIdx]);
    s4.rt.destroy();

    // 5. 切换区域事件自动刷新（悲伤沼泽 -> 尘泥沼泽）
    const s5 = runZoneScenario({ level: 35 }, '悲伤沼泽');
    s5.rt.runSlashCommand('/wowf route');
    s5.rt.charState.zone = '尘泥沼泽';
    s5.rt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'ZONE_CHANGED_NEW_AREA');
    await new Promise((resolve) => setTimeout(resolve, 600));
    const s5AfterSnap = s5.rt.getSnapshot();
    const s5AfterCards = summarizeCards(s5AfterSnap);
    const s5AfterZoneCards = s5AfterCards.filter((c) => c.title.includes('[区域任务链]'));
    const s5AfterStage = s5AfterCards.find((c) => c.title.includes('[当前角色所在阶段]'));
    zpChecks.push(['切换区域刷新-ZONE_CHANGED_NEW_AREA后尘泥沼泽置顶',
      s5AfterSnap.luaErrors.length === 0
      && s5AfterZoneCards[0]?.title.includes('尘泥沼泽')
      && (s5AfterStage?.body || '').split('\n').some((l) => l.includes('[当前]') && l.includes('尘泥沼泽'))]);
    s5.rt.destroy();

    // 6. ALL 模式（查看 1-60 全程）跨重叠阶段共享 6 张上限：保留阶段原序，同时先为后阶段中的当前区域保留名额
    const s6 = runZoneScenario({ level: 35, raceKey: '矮人' }, '悲伤沼泽');
    s6.rt.runSlashCommand('/wowf route');
    const s6BeforeSnap = s6.rt.getSnapshot();
    const allModeBtn = Object.values(s6BeforeSnap.frames).find(
      (f) => f.frameType === 'Button' && isFrameTreeShown(f, s6BeforeSnap.frames) && stripWoWFormatting(f.text).includes('查看 1-60 全程')
    );
    let s6AllCards = [];
    let s6AllSnap = s6BeforeSnap;
    if (allModeBtn) {
      s6.rt.triggerFrameScript(allModeBtn.id, 'OnClick', 'LeftButton');
      s6AllSnap = s6.rt.getSnapshot();
      s6AllCards = summarizeCards(s6AllSnap);
    }
    const s6StageCards = s6AllCards.filter((c) => c.title.includes('[当前角色所在阶段]'));
    const s6ZoneCards = s6AllCards.filter((c) => c.title.includes('[区域任务链]'));
    zpChecks.push(['ALL模式-保持阶段原序且后阶段当前区域保留名额不被前6张非当前区域挤掉',
      Boolean(allModeBtn)
      && s6AllSnap.luaErrors.length === 0
      && s6StageCards.length === 2
      && s6StageCards[0].title.includes('Lv.32')
      && s6StageCards[1].title.includes('Lv.34')
      && s6ZoneCards.length === 6
      && s6ZoneCards.some((c) => c.title.includes('悲伤沼泽') && c.title.includes('[当前区域]'))]);
    s6.rt.destroy();

    // 7. 当前备用区域缺少坐标时，仪表盘保留主据点（尼耶尔前哨站）的可点击地图定位入口
    const s7 = runZoneScenario({ level: 35, raceKey: '侏儒' }, '湿地');
    const s7SmartNav = s7.smartCards.find((c) => c.title.includes('当前角色升级导航'));
    const s7SmartZonesLine = (s7SmartNav?.body || '').split('\n').find((l) => l.includes('适龄练级区域:')) || '';
    const s7SmartHubLine = (s7SmartNav?.body || '').split('\n').find((l) => l.includes('当前营地/据点:')) || '';
    const s7RawText = Object.values(s7.smartSnap.fontStrings).map((fs) => fs.text || '').join('\n');
    zpChecks.push(['无坐标备用区回退-湿地置顶且仪表盘保留主据点定位链接',
      s7SmartZonesLine.indexOf('湿地') < s7SmartZonesLine.indexOf('凄凉之地')
      && s7SmartHubLine.includes('尼耶尔前哨站')
      && /\|Hwowfmap:[^|]*:尼耶尔前哨站\|h/.test(s7RawText)]);
    s7.rt.destroy();

    const zpFailed = zpChecks.filter(([, ok]) => !ok);
    if (zpFailed.length > 0) {
      assertionFailed = true;
      console.error(`[Assert Failed] 升级路线平行区域置顶回归 failed=${zpFailed.map(([n]) => n).join('|')}`);
    } else {
      console.log(`[✓] 升级路线平行区域置顶回归通过（${zpChecks.length} 项断言全部通过）。`);
    }
  }

  // BiS 配装指导回归：复用当前已选定的源码/严格数据，验证 Mage 60、武器 DPS 标识、跨职业隔离、平替套装/排序、命中重算、QuestDB 保留链、SmartMatch 与网页覆盖
  if (opts.assert && addonName.toLowerCase() === 'wowf') {
    const bisChecks = [];
    const bisFiles = files;

    // 1. 法师 60 级：已穿戴头(226935)、武器(13964)、互换双戒(20682/272406)，背包用对象写法验证 object bagItems 与快照深拷贝隔离
    const mageRt = new WoWSimulatorRuntime({
      level: 60,
      classKey: 'MAGE',
      raceKey: '人类',
      faction: 'Alliance',
      skills: [
        { name: '技能', rank: 1, maxRank: 1 },
        { name: '裁缝', rank: 300, maxRank: 300 },
        { name: '附魔', rank: 300, maxRank: 300 },
      ],
      equipped: {
        1: 226935,  // Head: 巫师头冠
        16: 13964,  // Weapon: 女巫之刃
        11: 20682,  // Finger1: 互换位置
        12: 272406, // Finger2: 互换位置
      },
      bagItems: {
        0: { 1: 18316, _numSlots: 16 }, // OffHand: 亚奎门塔斯之魂（对象背包形态 + _numSlots）
      },
      itemStats: {
        990001: { ITEM_MOD_SPELL_POWER_SHORT: 120, ITEM_MOD_HIT_RATING_SHORT: 10 },
        990002: { ITEM_MOD_SPELL_POWER_SHORT: 30, ITEM_MOD_HIT_RATING_SHORT: 4 },
        990003: { ITEM_MOD_SPELL_POWER_SHORT: 30 },
        990004: { ITEM_MOD_SPELL_POWER_SHORT: 999, ITEM_MOD_INTELLECT_SHORT: 99 },
        990008: { ITEM_MOD_SPELL_POWER_SHORT: 10, ITEM_MOD_HIT_RATING_SHORT: 3 },
        990009: { ITEM_MOD_SPELL_POWER_SHORT: 10, ITEM_MOD_HIT_RATING_SHORT: 2 },
      },
    });
    const mageLoaded = mageRt.loadAddon(addonName, bisFiles);
    mageRt.runSlashCommand('/wowf bis');
    const mageSnap = mageRt.getSnapshot();
    const mageCards = summarizeCards(mageSnap);
    const overviewCard = mageCards.find((c) => c.title.includes('[BiS配装]'));
    const hasBareInBis = mageCards.some((c) => hasBareCoord(c.title) || hasBareCoord(c.body));
    bisChecks.push(['Mage60加载与零Lua错误', mageLoaded && mageSnap.luaErrors.length === 0]);
    bisChecks.push(['Mage60无裸坐标泄漏', !hasBareInBis]);
    bisChecks.push(['Mage60总览含属性权重与4件已毕业',
      Boolean(overviewCard)
      && overviewCard.body.includes('命中')
      && overviewCard.body.includes('已装备 BiS 4/')
      && overviewCard.body.includes('背包/银行已有 1')]);

    // 验证快照深拷贝隔离：修改运行期 charState.bagItems / itemStats 不应污染已导出的 mageSnap
    mageRt.charState.bagItems[0][2] = 999999;
    mageRt.charState.itemStats[990001].ITEM_MOD_SPELL_POWER_SHORT = 1;
    bisChecks.push(['快照bagItems与itemStats深拷贝隔离',
      mageSnap.charState.bagItems[0][2] === undefined
      && mageSnap.charState.itemStats[990001].ITEM_MOD_SPELL_POWER_SHORT === 120]);
    delete mageRt.charState.bagItems[0][2];
    mageRt.charState.itemStats[990001].ITEM_MOD_SPELL_POWER_SHORT = 120;

    // 副手已在背包中应置顶推荐且标注背包已有（并验证 object bagItems 槽位扫描生效）
    const firstRecCard = mageCards.find((c) => c.title.startsWith('#1 '));
    bisChecks.push(['对象形态背包物品扫描且副手置顶',
      Boolean(firstRecCard)
      && firstRecCard.title.includes('[副手]')
      && firstRecCard.title.includes('背包已有')
      && !mageCards.some((c) => /^#\d+ \[头部\]/.test(c.title))
      && !mageCards.some((c) => /^#\d+ \[戒指/.test(c.title))]);

    // 切换智能匹配首页检查 BiS 摘要卡
    mageRt.runSlashCommand('/wowf');
    const smartBisSnap = mageRt.getSnapshot();
    const smartBisCard = summarizeCards(smartBisSnap).find((c) => c.title.includes('BiS 配装与下一步推荐'));
    bisChecks.push(['智能匹配首页包含BiS摘要卡',
      smartBisSnap.luaErrors.length === 0 && Boolean(smartBisCard) && smartBisCard.body.includes('已毕业 4/')]);

    // 验证 Lua 侧各专精、双手武器、命中上限、负提升排除与银行缓存保护
    mageRt.execLua(`
      local bis = WoWF_BisGuide
      local arcaneRes = bis.Analyse({ classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 60, gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} } })
      local fireRes = bis.Analyse({ classKey = "MAGE", specObj = "火焰", faction = "alliance", level = 60, gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} } })
      local frostRes = bis.Analyse({ classKey = "MAGE", specObj = "冰霜", faction = "alliance", level = 60, gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} } })
      local mage2hRes = bis.Analyse({
        classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Head = 226935, Weapon = 19102 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local armsRes = bis.Analyse({
        classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Weapon = 18538 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local armsHasOffHand = false
      for _, e in ipairs(armsRes and armsRes.bySlot or {}) do
        if e.slotKey == "OffHand" then armsHasOffHand = true end
      end

      -- 命中上限：冰法 Lv60 PvE cap=16；显式传 talentHit=6 + 10%装备触发「命中已达上限」；未传或 talentHit=0 时不误报上限，未传时标注未读取实际天赋命中
      local frostData = WoWF_Data.bisGuides.classes.MAGE.specs.frost
      local frostHitCap = bis.ResolveHitCap(frostData, 60, "60")
      local frostCappedRes = bis.Analyse({
        classKey = "MAGE", specObj = "冰霜", faction = "alliance", level = 60, talentHit = 6,
        gearOverride = { hasGearData = true, equipped = { Chest = 990001 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local frostNoTalentRes = bis.Analyse({
        classKey = "MAGE", specObj = "冰霜", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Chest = 990001 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local frostZeroTalentRes = bis.Analyse({
        classKey = "MAGE", specObj = "冰霜", faction = "alliance", level = 60, talentHit = 0,
        gearOverride = { hasGearData = true, equipped = { Chest = 990001 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local function countReason(res, needle)
        local n = 0
        for _, e in ipairs(res and res.bySlot or {}) do
          for _, r in ipairs(e.reasons or {}) do
            if string.find(r, needle, 1, true) then n = n + 1 end
          end
        end
        return n
      end
      local frostHitCappedReasons = countReason(frostCappedRes, "命中已达上限")
      local frostOmittedCap = countReason(frostNoTalentRes, "命中已达上限")
      local frostOmittedEst = countReason(frostNoTalentRes, "未读取到角色实际天赋命中")
      local frostZeroCap = countReason(frostZeroTalentRes, "命中已达上限")
      -- 当身上有未缓存属性装备(999888)时，含命中升级项应标注未计上限估算
      local frostUncachedRes = bis.Analyse({
        classKey = "MAGE", specObj = "冰霜", faction = "alliance", level = 60, talentHit = 6,
        gearOverride = { hasGearData = true, equipped = { Wrist = 999888, Chest = 990003 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local uncappedEstCount = countReason(frostUncachedRes, "未计上限估算")

      -- 负提升/无需换装：给胸部装上远高于20级目标的高分未知/已知装(990004)，验证不进入 recommendations 且 noUpgradeCount >= 1
      local noUpgRes = bis.Analyse({
        classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 20, band = "20",
        gearOverride = { hasGearData = true, equipped = { Chest = 990004 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local chestInRec = false
      local hasBadSignFmt = false
      for _, r in ipairs(noUpgRes and noUpgRes.recommendations or {}) do
        if r.slotKey == "Chest" then chestInRec = true end
      end
      for _, e in ipairs(noUpgRes and noUpgRes.bySlot or {}) do
        for _, txt in ipairs(e.reasons or {}) do
          if string.find(txt, "+-", 1, true) then hasBadSignFmt = true end
        end
      end

      -- 仅限制作者的结构化专业限制：联盟 40 级神圣骑士未学附魔时应从目标与备选排除 249397，学附魔/all 模式保留
      local hpalNoEnch = bis.Analyse({ classKey = "PALADIN", specObj = "神圣", faction = "alliance", level = 40, band = "40", profMode = "auto", playerProfs = {}, gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} } })
      local hpalEnch = bis.Analyse({ classKey = "PALADIN", specObj = "神圣", faction = "alliance", level = 40, band = "40", profMode = "auto", playerProfs = { "附魔" }, gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} } })
      local hpalAll = bis.Analyse({ classKey = "PALADIN", specObj = "神圣", faction = "alliance", level = 40, band = "40", profMode = "all", playerProfs = {}, gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} } })
      local noEnchHas249397 = (hpalNoEnch and hpalNoEnch.build.bisSlots.Ranged == 249397)
      for _, aid in ipairs(hpalNoEnch and hpalNoEnch.build.altsBySlot.Ranged or {}) do
        if aid == 249397 then noEnchHas249397 = true end
      end
      local enchHas249397 = (hpalEnch and hpalEnch.build.bisSlots.Ranged == 249397)
      local allHas249397 = (hpalAll and hpalAll.build.bisSlots.Ranged == 249397)

      -- 单/双手武器备选命中基线：毁灭术 50 级（单手目标 11784, 含双手备选 20536）；cap=4，Wrist(2命中)+OH(3命中)=5：
      -- 1H 备选(11784) 保留 OH 基线=5 >= cap(4) -> 命中增量 0；2H 备选(20536) 卸下 OH 基线=2 < cap(4) -> 命中增量 > 0
      local lockCapExact = bis.Analyse({
        classKey = "WARLOCK", specObj = "毁灭", faction = "alliance", level = 50, band = "50", talentHit = 0,
        gearOverride = { hasGearData = true, equipped = { Wrist = 990009, OffHand = 990008 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local alt1hExact, alt2hExact, alt2hNetDiff
      for _, e in ipairs(lockCapExact and lockCapExact.bySlot or {}) do
        if e.slotKey == "Weapon" then
          for _, alt in ipairs(e.alts or {}) do
            if alt.id == 11784 then alt1hExact = alt.score end
            if alt.id == 20536 then alt2hExact = alt.score; alt2hNetDiff = alt.deltaFromTarget end
          end
        end
      end
      local _, _, _, _, base1hExact = bis.ScoreItem(11784, nil, WoWF_Data.bisGuides.classes.WARLOCK.specs.destruction)
      local _, _, _, _, alt20536Base = bis.ScoreItem(20536, nil, WoWF_Data.bisGuides.classes.WARLOCK.specs.destruction)
      local hitDiff1h = alt1hExact and (alt1hExact - base1hExact) or -1
      local hitDiff2h = alt2hExact and (alt2hExact - alt20536Base) or -1

      -- 双手武器估算比较：固定主手(64紫=75.52)与目标(18538=74.34)，分别配弱副手(20绿=18.40)与强副手(60紫=70.80)，验证副手实际分参与比较且不加倍双手目标分；未知装等标记 cannotCompare
      local origGetItemInfo = _G.GetItemInfo
      _G.GetItemInfo = function(item)
        local sid = tostring(item or "")
        if string.find(sid, "990005", 1, true) then
          return "主手64紫", "|cffa335ee|Hitem:990005:0:0:0:0:0:0:0|h[主手64紫]|h|r", 4, 64, 60, "武器", "单手", 1, "", 134400, 100
        elseif string.find(sid, "990006", 1, true) then
          return "弱副手20绿", "|cff1eff00|Hitem:990006:0:0:0:0:0:0:0|h[弱副手20绿]|h|r", 2, 20, 1, "护甲", "副手", 1, "", 134400, 100
        elseif string.find(sid, "990010", 1, true) then
          return "强副手60紫", "|cffa335ee|Hitem:990010:0:0:0:0:0:0:0|h[强副手60紫]|h|r", 4, 60, 60, "护甲", "副手", 1, "", 134400, 100
        elseif string.find(sid, "990011", 1, true) then
          return "披风62紫", "|cffa335ee|Hitem:990011:0:0:0:0:0:0:0|h[披风62紫]|h|r", 4, 62, 60, "护甲", "披风", 1, "", 134400, 100
        elseif string.find(sid, "990012", 1, true) then
          return "项链64蓝", "|cff0070dd|Hitem:990012:0:0:0:0:0:0:0|h[项链64蓝]|h|r", 3, 64, 60, "护甲", "颈部", 1, "", 134400, 100
        elseif string.find(sid, "990007", 1, true) then
          return "未知装等副手", "|cff1eff00|Hitem:990007:0:0:0:0:0:0:0|h[未知装等副手]|h|r", 2, 0, 1, "护甲", "副手", 1, "", 134400, 100
        end
        return origGetItemInfo(item)
      end
      local armsWeakOhRes = bis.Analyse({
        classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Weapon = 990005, OffHand = 990006 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local armsStrongOhRes = bis.Analyse({
        classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Weapon = 990005, OffHand = 990010, Back = 990011, Neck = 990012 }, equippedLinks = {}, bagItems = { [22150] = 1 }, bankItems = {} }
      })
      local armsUnknownEstRes = bis.Analyse({
        classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Weapon = 990005, OffHand = 990007 }, equippedLinks = {}, bagItems = { [18538] = 1 }, bankItems = {} }
      })
      _G.GetItemInfo = origGetItemInfo
      local armsWeakDelta, armsStrongDelta, armsUnknownCannotCompare, armsUnknownBagStatus
      local cloakHigherIlvl, neckNoUpgrade, neckBagStatus, neckInRec = false, false, "", false
      for _, e in ipairs(armsWeakOhRes and armsWeakOhRes.bySlot or {}) do
        if e.slotKey == "Weapon" then armsWeakDelta = e.deltaScore end
      end
      for _, e in ipairs(armsStrongOhRes and armsStrongOhRes.bySlot or {}) do
        if e.slotKey == "Weapon" then armsStrongDelta = e.deltaScore end
        if e.slotKey == "Back" then cloakHigherIlvl = e.higherIlvlCurrent end
        if e.slotKey == "Neck" then
          neckNoUpgrade = e.noUpgrade
          neckBagStatus = e.status
        end
      end
      for _, r in ipairs(armsStrongOhRes and armsStrongOhRes.recommendations or {}) do
        if r.slotKey == "Neck" then neckInRec = true end
      end
      for _, e in ipairs(armsUnknownEstRes and armsUnknownEstRes.bySlot or {}) do
        if e.slotKey == "Weapon" then
          armsUnknownCannotCompare = e.cannotCompare
          armsUnknownBagStatus = e.status
        end
      end
      -- 背包已有低于身上评分的装备（头部226935已在包内但身上为超高分990004）不进入推荐首位
      local bagDowngradeRes = bis.Analyse({
        classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Head = 990004 }, equippedLinks = {}, bagItems = { [226935] = 1 }, bankItems = {} }
      })
      local bagDowngradeInRec = false
      for _, r in ipairs(bagDowngradeRes and bagDowngradeRes.recommendations or {}) do
        if r.slotKey == "Head" then bagDowngradeInRec = true end
      end

      -- 来源分类(狂怒战60-pvp筛选应包含272693军衔主手, 武器战20级副本筛选应排除285331野外掉落)、2H换1H+OH整组推荐(11750->13964+18316)、同套装替换不虚增激活件数
      local furyPvpRes = bis.Analyse({ classKey = "WARRIOR", specObj = "狂怒", faction = "alliance", level = 60, band = "60-pvp", sourceFilter = "pvp", gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} } })
      local furyHas272693 = false
      for _, e in ipairs(furyPvpRes and furyPvpRes.bySlot or {}) do
        if e.targetId == 272693 and e.srcType == "pvp" then furyHas272693 = true end
      end
      local armsDungRes = bis.Analyse({ classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 20, band = "20", sourceFilter = "dungeon", gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} } })
      local armsAll20Res = bis.Analyse({ classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 20, band = "20", sourceFilter = "all", gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} } })
      local armsDungHas285331, neckSrcType = false, ""
      for _, e in ipairs(armsDungRes and armsDungRes.bySlot or {}) do
        if e.targetId == 285331 then armsDungHas285331 = true end
      end
      for _, e in ipairs(armsAll20Res and armsAll20Res.bySlot or {}) do
        if e.targetId == 285331 then neckSrcType = e.srcType or "" end
      end
      local pairRes = bis.Analyse({
        classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Weapon = 11750 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local pairWInRec, pairOhInRec, pairWDelta, pairHasDep, pairOh22253Delta = false, false, 0, false, nil
      for _, r in ipairs(pairRes and pairRes.recommendations or {}) do
        if r.slotKey == "Weapon" then
          pairWInRec = true
          pairWDelta = r.deltaScore or 0
          for _, txt in ipairs(r.reasons or {}) do
            if string.find(txt, "需搭配副手", 1, true) then pairHasDep = true end
          end
        elseif r.slotKey == "OffHand" then
          pairOhInRec = true
          for _, alt in ipairs(r.alts or {}) do
            if alt.id == 22253 then pairOh22253Delta = alt.deltaFromTarget end
          end
        end
      end

      -- 配对就绪的三组独立用例：
      --   ① Lv55 持双手 11750、包内仅有 18316（缺主手 13964，且 13964 需 Lv57）：不可标「可直接穿戴」或 +800
      --   ② Lv60 只持副手 18316（缺主手）：同样不可标「可直接穿戴」
      --   ③ Lv60 两件都在背包：可穿 +800，保留成功对照
      local function pickOffHand(res)
        for _, e in ipairs(res and res.bySlot or {}) do
          if e.slotKey == "OffHand" then return e end
        end
        return nil
      end
      local function hasReason(entry, needle)
        for _, txt in ipairs(entry and entry.reasons or {}) do
          if string.find(txt, needle, 1, true) then return true end
        end
        return false
      end

      local lv55PairBlockedRes = bis.Analyse({
        classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 55, band = "60",
        gearOverride = { hasGearData = true, equipped = { Weapon = 11750 }, equippedLinks = {}, bagItems = { [18316] = 1 }, bankItems = {} }
      })
      local lv55OhEntry = pickOffHand(lv55PairBlockedRes)
      local lv55OhPairReason = hasReason(lv55OhEntry, "女巫之刃") and hasReason(lv55OhEntry, "Lv.57")

      -- ② Lv60 只持副手：缺主手，不能因为等级够就标可穿
      local lv60OnlyOhRes = bis.Analyse({
        classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 60, band = "60",
        gearOverride = { hasGearData = true, equipped = { Weapon = 11750 }, equippedLinks = {}, bagItems = { [18316] = 1 }, bankItems = {} }
      })
      local lv60OnlyOhEntry = pickOffHand(lv60OnlyOhRes)
      local lv60OnlyOhMissingMh = hasReason(lv60OnlyOhEntry, "尚缺搭配主手")

      -- ③ Lv55 两件都持有，但主手 13964 需 Lv57：等级不足，仍不可标可穿
      local lv55BothOwnedRes = bis.Analyse({
        classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 55, band = "60",
        gearOverride = { hasGearData = true, equipped = { Weapon = 11750 }, equippedLinks = {}, bagItems = { [13964] = 1, [18316] = 1 }, bankItems = {} }
      })
      local lv55BothOwnedEntry = pickOffHand(lv55BothOwnedRes)
      local lv55BothOwnedLvBlocked = hasReason(lv55BothOwnedEntry, "搭配主手需 Lv.57")

      local lv60PairReadyRes = bis.Analyse({
        classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 60, band = "60",
        gearOverride = { hasGearData = true, equipped = { Weapon = 11750 }, equippedLinks = {}, bagItems = { [13964] = 1, [18316] = 1 }, bankItems = {} }
      })
      local lv60OhEntry = pickOffHand(lv60PairReadyRes)
      local lv60OhReadyTxt = hasReason(lv60OhEntry, "可直接穿戴")

      -- ④ 两件都持有、但副手还在银行：整组已齐，但必须先取出，不能显示「可直接穿戴」
      local lv60BankedOhRes = bis.Analyse({
        classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 60, band = "60",
        gearOverride = { hasGearData = true, equipped = { Weapon = 11750 }, equippedLinks = {}, bagItems = { [13964] = 1 }, bankItems = { [18316] = true } }
      })
      local lv60BankedOhEntry = pickOffHand(lv60BankedOhRes)
      local lv60BankedOhOk = lv60BankedOhEntry ~= nil
        and lv60BankedOhEntry.canEquipNow == false
        and lv60BankedOhEntry.pairBanked == true
        and lv60BankedOhEntry.pairBlocked ~= true
        and hasReason(lv60BankedOhEntry, "取出即可穿戴")
        and (lv60BankedOhEntry.priorityScore or 0) >= 650

      -- 备选缺少属性时使用同一估算规则并标记 deltaEstimated（狂怒战 Lv20：1292 vs 284386 约 +1.05）
      local fury20AltRes = bis.Analyse({
        classKey = "WARRIOR", specObj = "狂怒", faction = "alliance", level = 20, band = "20",
        gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} }
      })
      local alt284386Delta, alt284386Est
      for _, e in ipairs(fury20AltRes and fury20AltRes.bySlot or {}) do
        if e.slotKey == "Weapon" then
          for _, alt in ipairs(e.alts or {}) do
            if alt.id == 284386 then
              alt284386Delta = alt.deltaFromTarget
              alt284386Est = alt.deltaEstimated
            end
          end
        end
      end

      -- 换装破坏套装奖励：60 武器战穿血链 2 件 (14614+14616)，换 273947 净收益 -9.82 -> 无需换装；穿 3 件时标为无法量化失套装
      local bm2Res = bis.Analyse({
        classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Waist = 14614, Feet = 14616 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local bm2FeetEntry, bm2FeetInRec, bm2FeetHasReason = nil, false, false
      for _, e in ipairs(bm2Res and bm2Res.bySlot or {}) do
        if e.slotKey == "Feet" then
          bm2FeetEntry = e
          for _, txt in ipairs(e.reasons or {}) do
            if string.find(txt, "血链", 1, true) then bm2FeetHasReason = true end
          end
        end
      end
      for _, r in ipairs(bm2Res and bm2Res.recommendations or {}) do
        if r.slotKey == "Feet" then bm2FeetInRec = true end
      end
      local bm3Res = bis.Analyse({
        classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Waist = 14614, Feet = 14616, Chest = 14615 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local bm3FeetEntry
      for _, e in ipairs(bm3Res and bm3Res.bySlot or {}) do
        if e.slotKey == "Feet" then bm3FeetEntry = e end
      end

      -- Lv50 武器战 upcoming 饰品换位去重：275009 从饰品2挪到饰品1不重复预告，只预告 286646
      local armsLv50UpRes = bis.Analyse({
        classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 50, band = "auto", profMode = "all",
        gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} }
      })
      local upHas275009, upHas286646 = false, false
      for _, u in ipairs(armsLv50UpRes and armsLv50UpRes.upcoming or {}) do
        if u.itemId == 275009 then upHas275009 = true end
        if u.itemId == 286646 then upHas286646 = true end
      end

      -- 同套装替换：226907 -> 226929 保持件数不误触 setBonusNext
      local sameSetRes = bis.Analyse({
        classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Wrist = 226907 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local wristRowFound, wristCurId, wristTgtId, wristSetBonus, wristSetLost = false, 0, 0, nil, nil
      for _, e in ipairs(sameSetRes and sameSetRes.bySlot or {}) do
        if e.slotKey == "Wrist" then
          wristRowFound = true
          wristCurId = e.currentId or 0
          wristTgtId = e.targetId or 0
          wristSetBonus = e.setBonusNext
          wristSetLost = e.setBonusLost
        end
      end

      -- 空装备槽/空背包格与已占用槽位的 Lua shim nil 语义校验（当前 Head=1 装备 226935, Neck=2 空, bag(0,1)=18316, bag(0,2) 空）
      local inv1Id = _G.GetInventoryItemID("player", 1)
      local inv1Link = _G.GetInventoryItemLink("player", 1)
      local inv2Id = _G.GetInventoryItemID("player", 2)
      local inv2Link = _G.GetInventoryItemLink("player", 2)
      local bag01Id = _G.GetContainerItemID(0, 1)
      local bag02Id = _G.GetContainerItemID(0, 2)
      local shimNilOk = (inv1Id == 226935) and (type(inv1Link) == "string") and (inv2Id == nil) and (inv2Link == nil) and (bag01Id == 18316) and (bag02Id == nil)

      -- Round-6 #2 跨职业预览不扫法师自身装备（未传 gearOverride 查看战士应为无装备预览；查看自身法师仍保留实时扫描）
      local crossWarRes = bis.Analyse({ classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 60 })
      local selfMageRes = bis.Analyse({ classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 60 })
      local crossClassOk = (crossWarRes ~= nil) and (crossWarRes.crossClassPreview == true) and (crossWarRes.hasGearData == false)
        and ((crossWarRes.summary.bisCount or 0) == 0) and ((crossWarRes.summary.ownedBagCount or 0) == 0)
        and (selfMageRes ~= nil) and (selfMageRes.crossClassPreview == false) and (selfMageRes.hasGearData == true)

      -- Round-6 #1 物理武器 DPS 未计权重标注「仅比较附加属性」(60 武器战持 279260 对比首选 18538 与备选 279260)
      local armsDpsRes = bis.Analyse({
        classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Weapon = 279260 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local armsDpsWarn, armsAlt279260StatsOnly = false, false
      for _, e in ipairs(armsDpsRes and armsDpsRes.bySlot or {}) do
        if e.slotKey == "Weapon" and e.weaponStatsOnly == true then
          for _, r in ipairs(e.reasons or {}) do
            if string.find(r, "仅比较附加属性", 1, true) then armsDpsWarn = true end
          end
          for _, alt in ipairs(e.alts or {}) do
            if alt.id == 279260 and alt.weaponStatsOnly == true then armsAlt279260StatsOnly = true end
          end
        end
      end

      -- Round-6 #3 备选对比计入同一套装备的套装激活差异：60 武器战已穿 2 件角斗士(11729+11728)，首选胸 11726 激活 3 件(+20 AP)，备选 226862 不激活 -> 应少约 11.3 分（而非多 8.7）
      local gladRes = bis.Analyse({
        classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 60,
        gearOverride = { hasGearData = true, equipped = { Head = 11729, Hands = 11728 }, equippedLinks = {}, bagItems = {}, bankItems = {} }
      })
      local alt226862Delta
      for _, e in ipairs(gladRes and gladRes.bySlot or {}) do
        if e.slotKey == "Chest" then
          for _, alt in ipairs(e.alts or {}) do
            if alt.id == 226862 then alt226862Delta = alt.deltaFromTarget end
          end
        end
      end

      -- Round-6 #4 平替列表按可比较评分降序（deltaFromTarget 升序）排列：30 武器战 9449(44.3) 排在 7689(28.0) 之前
      local arms30Res = bis.Analyse({
        classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 30, band = "30",
        gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} }
      })
      local idx9449, idx7689 = 0, 0
      for _, e in ipairs(arms30Res and arms30Res.bySlot or {}) do
        if e.slotKey == "Weapon" then
          for _, alt in ipairs(e.alts or {}) do
            if alt.id == 9449 then idx9449 = alt.rank end
            if alt.id == 7689 then idx7689 = alt.rank end
          end
        end
      end

      -- Round-6 #5 计入套装命中变化后再判断 hitCappedNote：60 武器战 5 件祝福板甲 + 990002(4%)+990008(3%)=7% 其他命中，总命中 9%（cap=9）；
      -- 换 Wrist 250590 -> 12936 (+1% 命中但失 5 件套 2% 命中 => 8% < 9%) 不应误报命中已达上限
      local blessRes = bis.Analyse({
        classKey = "WARRIOR", specObj = "武器", faction = "alliance", level = 60, talentHit = 0,
        gearOverride = {
          hasGearData = true,
          equipped = { Head = 250593, Chest = 250594, Waist = 250592, Legs = 250591, Wrist = 250590, Neck = 990002, Back = 990008 },
          equippedLinks = {}, bagItems = {}, bankItems = {}
        }
      })
      -- 先确认这一行确实是 250590 -> 12936 的护腕比较，再断言它没有误报命中上限；
      -- 否则分析器漏掉护腕行时 blessWristHitCapped 也会是 false，把「没比较」误判成「没误报」。
      local blessWristRowFound, blessWristCurId, blessWristTgtId, blessWristHitCapped = false, 0, 0, false
      for _, e in ipairs(blessRes and blessRes.bySlot or {}) do
        if e.slotKey == "Wrist" then
          blessWristRowFound = true
          blessWristCurId = e.currentId or 0
          blessWristTgtId = e.targetId or 0
          for _, r in ipairs(e.reasons or {}) do
            if string.find(r, "命中已达上限", 1, true) then blessWristHitCapped = true end
          end
        end
      end
      local blessWristOk = blessWristRowFound and blessWristCurId == 250590 and blessWristTgtId == 12936
        and not blessWristHitCapped

      -- 联盟奥法 9 级共用 Lv.10 边界：当前已展示 263937，upcoming 不再重复预告 263937 且仍预告 1928
      local arcLv9Res = bis.Analyse({ classKey = "MAGE", specObj = "奥术", faction = "alliance", level = 9, band = "auto", gearOverride = { hasGearData = false, equipped = {}, bagItems = {}, bankItems = {} } })
      local upHas263937, upHas1928 = false, false
      for _, u in ipairs(arcLv9Res and arcLv9Res.upcoming or {}) do
        if u.itemId == 263937 then upHas263937 = true end
        if u.itemId == 1928 then upHas1928 = true end
      end

      -- 银行缓存安全：银行关闭(槽位=0)调用 HarvestBank 应保留旧缓存
      local charKey = tostring((_G.UnitName and _G.UnitName("player")) or "player") .. "@" .. tostring((_G.GetRealmName and _G.GetRealmName()) or "Realm")
      WoWFDB = WoWFDB or {}
      WoWFDB.bisBankCache = WoWFDB.bisBankCache or {}
      WoWFDB.bisBankCache[charKey] = { ["226935"] = true }
      local foundClosed, updatedClosed = bis.HarvestBank()
      local keptOldAfterClosed = WoWFDB.bisBankCache[charKey]["226935"] == true

      local shamEle = bis.ResolveSpecKey("SHAMAN", { name = "元素战斗" }, 2)
      local shamEnh = bis.ResolveSpecKey("SHAMAN", { name = "增强" }, 1)
      local shamRes = bis.ResolveSpecKey("SHAMAN", { name = "恢复" }, 3)
      local druCat = bis.ResolveSpecKey("DRUID", { name = "野性战斗 · 伤害输出" }, 2)
      local druBear = bis.ResolveSpecKey("DRUID", { name = "野性战斗 · 坦克" }, 3)
      local ohInMage2h
      for _, e in ipairs(mage2hRes.bySlot) do if e.slotKey == "OffHand" then ohInMage2h = e end end
      __WOW_BRIDGE__:emitString(table.concat({
        arcaneRes and arcaneRes.build.specKey or "",
        fireRes and fireRes.build.specKey or "",
        frostRes and frostRes.build.specKey or "",
        tostring(ohInMage2h and ohInMage2h.status or ""),
        tostring(armsHasOffHand),
        tostring(armsRes and armsRes.summary.emptyCount or -1),
        tostring(shamEle), tostring(shamEnh), tostring(shamRes),
        tostring(druCat), tostring(druBear),
        tostring(frostHitCap or 0),
        tostring(frostHitCappedReasons),
        tostring(uncappedEstCount),
        tostring(frostOmittedCap == 0 and frostOmittedEst > 0 and frostZeroCap == 0),
        tostring(noUpgRes and noUpgRes.summary.noUpgradeCount or 0),
        tostring(chestInRec),
        tostring(hasBadSignFmt),
        tostring(updatedClosed),
        tostring(keptOldAfterClosed),
        tostring(noEnchHas249397),
        tostring(enchHas249397),
        tostring(allHas249397),
        tostring(hitDiff1h == 0 and hitDiff2h > 0 and (alt2hNetDiff or 0) > 25),
        tostring(armsWeakDelta ~= nil and armsStrongDelta ~= nil and math.abs(armsWeakDelta - (-19.58)) < 0.05 and math.abs(armsStrongDelta - (-71.98)) < 0.05),
        tostring(armsUnknownCannotCompare == true and armsUnknownBagStatus == "in_bag"),
        tostring(not cloakHigherIlvl and neckBagStatus == "in_bag" and not neckInRec and not bagDowngradeInRec),
        tostring(arcLv9Res and arcLv9Res.build.bisSlots.Weapon == 263937 and not upHas263937 and upHas1928),
        tostring(furyHas272693 and not armsDungHas285331 and neckSrcType == "other"),
        tostring(pairWInRec and pairOhInRec and pairWDelta > 20 and pairHasDep),
        tostring(pairOh22253Delta ~= nil and math.abs(pairOh22253Delta - 2.6) < 0.3),
        tostring(alt284386Est == true and alt284386Delta ~= nil and math.abs(alt284386Delta - 1.05) < 0.05),
        tostring(lv55OhEntry and lv55OhEntry.status == "in_bag" and lv55OhEntry.canEquipNow == false and lv55OhEntry.pairBlocked == true and (lv55OhEntry.priorityScore or 0) < 500 and not hasReason(lv55OhEntry, "可直接穿戴") and lv55OhPairReason and lv60OhEntry and lv60OhEntry.canEquipNow == true and (lv60OhEntry.priorityScore or 0) >= 800 and lv60OhReadyTxt
          and lv60OnlyOhEntry ~= nil and lv60OnlyOhEntry.canEquipNow == false and lv60OnlyOhMissingMh and not hasReason(lv60OnlyOhEntry, "可直接穿戴")
          and lv55BothOwnedEntry ~= nil and lv55BothOwnedEntry.canEquipNow == false and lv55BothOwnedLvBlocked and not hasReason(lv55BothOwnedEntry, "可直接穿戴")
          and lv60BankedOhOk),
        tostring(bm2FeetEntry and bm2FeetEntry.noUpgrade == true and math.abs((bm2FeetEntry.deltaScore or 0) - (-9.82)) < 0.05 and not bm2FeetInRec and bm2FeetHasReason and bm3FeetEntry and bm3FeetEntry.setBonusLostUnquantified == true),
        tostring(upHas286646 and not upHas275009),
        tostring(wristRowFound and wristCurId == 226907 and wristTgtId == 226929 and wristSetBonus == nil and wristSetLost == nil),
        tostring(shimNilOk),
        tostring(crossClassOk),
        tostring(armsDpsWarn and armsAlt279260StatsOnly),
        tostring(alt226862Delta ~= nil and math.abs(alt226862Delta - 11.3) < 0.2),
        tostring(idx9449 > 0 and idx7689 > 0 and idx9449 < idx7689),
        tostring(blessWristOk),
      }, "|"))
    `, 'bis-engine-assertions.lua');
    const emittedBis = mageRt.takeEmittedStrings();
    const [
      spArc, spFire, spFrost, ohStatus, armsHasOh, armsEmpty,
      sEle, sEnh, sRest, dCat, dBear,
      frostCap, hitCappedCnt, uncappedCnt, talentHitGuardOk, noUpgCnt, headInRec, badSignFmt, bankUpdClosed, bankKeptClosed,
      noEnch249397, ench249397, all249397, weaponAltHitOk, arms2hEstOk, arms2hCannotCompareOk, estUpgradeFilterOk, lv9BoundaryOk,
      srcClassifyOk, pairSwapOk, pairOhAltOk, estAltRuleOk, pairBlockedOk, setLossOk, dualUpcomingOk, wristSameSetOk, shimNilOk,
      crossClassOk, weaponDpsLabelOk, gladAltSetOk, altSortOrderOk, blessPostSwapHitOk,
    ] = (emittedBis[0] || '').split('|');
    bisChecks.push(['法师三专精映射正确', spArc === 'arcane' && spFire === 'fire' && spFrost === 'frost']);
    bisChecks.push(['持双手杖时不把副手标为红框空槽', ohStatus === 'upgrade']);
    bisChecks.push(['萨满与德鲁伊专精键显式映射正确',
      sEle === 'elemental' && sEnh === 'enhancement' && sRest === 'restoration' && dCat === 'feral-cat' && dBear === 'feral-bear']);
    bisChecks.push(['双手武器目标职业(武器战)不含OffHand且空槽<=15',
      armsHasOh === 'false' && Number(armsEmpty) >= 0 && Number(armsEmpty) <= 15]);
    bisChecks.push(['冰法命中上限为16、传天赋命中触发上限提示且未传/零天赋不误报',
      Number(frostCap) === 16 && Number(hitCappedCnt) > 0 && Number(uncappedCnt) > 0 && talentHitGuardOk === 'true']);
    bisChecks.push(['负提升槽位计入noUpgradeCount并排除推荐且无+-格式',
      Number(noUpgCnt) >= 1 && headInRec === 'false' && badSignFmt === 'false']);
    bisChecks.push(['银行关闭时HarvestBank保留现有缓存',
      bankUpdClosed === 'false' && bankKeptClosed === 'true']);
    bisChecks.push(['仅限制作者装备(249397)按专业限制过滤与放行',
      noEnch249397 === 'false' && ench249397 === 'true' && all249397 === 'true']);
    bisChecks.push(['单/双手武器备选分别按替换后命中基线与整套净收益折算', weaponAltHitOk === 'true']);
    bisChecks.push(['双手估算换装精确验证弱/强副手绝对分差(-19.58/-71.98)与未知装等无法比较',
      arms2hEstOk === 'true' && arms2hCannotCompareOk === 'true']);
    bisChecks.push(['区分装等与估算分、排除包内非正估算与负收益推荐', estUpgradeFilterOk === 'true']);
    bisChecks.push(['9级自动档位与upcoming共用10级下界不重复预告263937', lv9BoundaryOk === 'true']);
    bisChecks.push(['军衔商人与野外zone掉落来源分类准确', srcClassifyOk === 'true']);
    bisChecks.push(['双手换1H+OH整组推荐生效', pairSwapOk === 'true']);
    bisChecks.push(['配对副手备选按同一主手整组对比并重算命中', pairOhAltOk === 'true']);
    bisChecks.push(['缺属性备选按同规则估算并标注估算', estAltRuleOk === 'true']);
    bisChecks.push(['配对换装缺主手或等级不足时不标可直接穿戴', pairBlockedOk === 'true']);
    bisChecks.push(['换装破坏套装扣减已知净收益并标出未知损失', setLossOk === 'true']);
    bisChecks.push(['双槽饰品换位不重复进入即将解锁预告', dualUpcomingOk === 'true']);
    bisChecks.push(['同套装手腕替换比较存在且不虚增套装激活', wristSameSetOk === 'true']);
    bisChecks.push(['模拟器空装备栏与空背包格向Lua返回nil', shimNilOk === 'true']);
    bisChecks.push(['跨职业预览隔离玩家自身装备且当前职业保留扫描', crossClassOk === 'true']);
    bisChecks.push(['物理武器与备选缺少DPS权重时标注仅比较附加属性', weaponDpsLabelOk === 'true']);
    bisChecks.push(['备选对比计入角斗士3件套收益差异(约11.3分)', gladAltSetOk === 'true']);
    bisChecks.push(['平替备选按可比较评分降序排列(9449在7689之前)', altSortOrderOk === 'true']);
    bisChecks.push(['换装失去套装命中后不误报命中已达上限', blessPostSwapHitOk === 'true']);

    // 银行打开并写入 -1 银行槽后触发 PLAYERBANKSLOTS_CHANGED 应更新缓存，同时验证两个新物品与旧缓存淘汰
    mageRt.charState.bagItems[-1] = { 1: 18316, 2: 20682, _numSlots: 24 };
    mageRt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'PLAYERBANKSLOTS_CHANGED');
    mageRt.execLua(`
      local charKey = tostring((_G.UnitName and _G.UnitName("player")) or "player") .. "@" .. tostring((_G.GetRealmName and _G.GetRealmName()) or "Realm")
      local c = WoWFDB and WoWFDB.bisBankCache and WoWFDB.bisBankCache[charKey] or {}
      __WOW_BRIDGE__:emitString(tostring(c["18316"] == true) .. "|" .. tostring(c["20682"] == true) .. "|" .. tostring(c["226935"] == true))
    `, 'bis-bank-open-check.lua');
    const [bankHas18316, bankHas20682, bankDropOld] = (mageRt.takeEmittedStrings()[0] || '').split('|');
    bisChecks.push(['银行窗口事件更新bisBankCache且保留双新物品并淘汰旧缓存',
      bankHas18316 === 'true' && bankHas20682 === 'true' && bankDropOld === 'false']);

    // 展开肩部(226936)备选验证负差备选(19050)显示「比首选多」
    mageRt.runSlashCommand('/wowf bis');
    const expSnapBefore = mageRt.getSnapshot();
    const shoulderCardFrame = Object.values(expSnapBefore.frames).find((f) =>
      (f.fontStrings || []).some((fsId) => stripWoWFormatting(expSnapBefore.fontStrings[fsId]?.text || '').includes('[肩部]'))
    );
    const expShoulderBtn = shoulderCardFrame && Object.values(expSnapBefore.frames).find(
      (f) => f.frameType === 'Button' && f.parentId === shoulderCardFrame.id && stripWoWFormatting(f.text).includes('展开')
    );
    if (expShoulderBtn) {
      mageRt.triggerFrameScript(expShoulderBtn.id, 'OnClick', 'LeftButton');
    }
    const expCardShoulder = summarizeCards(mageRt.getSnapshot()).find((c) => c.title.includes('[肩部]'));
    bisChecks.push(['高于首选的备选显示比首选多',
      Boolean(expShoulderBtn) && Boolean(expCardShoulder) && expCardShoulder.body.includes('比首选多')]);

    // 精确按文本点击下拉框切换到「按部位全览」「按副本/来源聚合」与「60 级 PvP 配装」
    const clickToolbarDropdown = (btnMatch, itemMatch) => {
      const snapNow = mageRt.getSnapshot();
      const targetBtn = Object.values(snapNow.frames).find(
        (f) => f.frameType === 'Button' && isFrameTreeShown(f, snapNow.frames) && stripWoWFormatting(f.text).includes(btnMatch)
      );
      if (!targetBtn) return { ok: false, snap: snapNow };
      mageRt.triggerFrameScript(targetBtn.id, 'OnClick', 'LeftButton');
      const ddSnap = mageRt.getSnapshot();
      if (!ddSnap.dropdown.open) return { ok: false, snap: ddSnap };
      const ddItem = ddSnap.dropdown.items.find((it) => stripWoWFormatting(it.text).includes(itemMatch));
      if (!ddItem) return { ok: false, snap: ddSnap };
      mageRt.clickDropdownItem(ddItem.index);
      return { ok: true, snap: mageRt.getSnapshot() };
    };

    mageRt.runSlashCommand('/wowf bis');
    const slotsRes = clickToolbarDropdown('视图:', '按部位全览');
    const slotsBtns = Object.values(slotsRes.snap.frames)
      .filter((f) => f.frameType === 'Button' && isFrameTreeShown(f, slotsRes.snap.frames))
      .map((f) => stripWoWFormatting(f.text));
    const slotsCards = summarizeCards(slotsRes.snap);
    bisChecks.push(['切换按部位全览视图成功',
      slotsRes.ok
      && slotsBtns.some((t) => t.includes('视图: 按部位全览'))
      && slotsCards.some((c) => c.title.includes('[颈部]'))
      && !slotsCards.some((c) => /^#\d+ /.test(c.title))]);

    const srcRes = clickToolbarDropdown('视图:', '按副本/来源');
    const srcBtns = Object.values(srcRes.snap.frames)
      .filter((f) => f.frameType === 'Button' && isFrameTreeShown(f, srcRes.snap.frames))
      .map((f) => stripWoWFormatting(f.text));
    const srcCards = summarizeCards(srcRes.snap);
    bisChecks.push(['切换按副本/来源聚合视图成功',
      srcRes.ok && srcBtns.some((t) => t.includes('视图: 按副本/来源')) && srcCards.some((c) => /共 \d+ 件/.test(c.title))]);

    const pvpRes = clickToolbarDropdown('档位:', '60 级 PvP 配装');
    const pvpCards = summarizeCards(pvpRes.snap);
    bisChecks.push(['切换60级PvP档位成功且零报错无裸坐标',
      pvpRes.ok
      && pvpRes.snap.luaErrors.length === 0
      && pvpCards.some((c) => c.body.includes('60 PvP') || c.body.includes('60 级 PvP'))
      && !pvpCards.some((c) => hasBareCoord(c.title) || hasBareCoord(c.body))]);
    mageRt.destroy();

    // 2. 无装备网页预览降级模式、无编号任务链完整步骤及 _ApplyWebOverrides 校验
    const webRt = new WoWSimulatorRuntime({
      level: 60,
      classKey: 'MAGE',
      raceKey: '人类',
      faction: 'Alliance',
      zone: '',
    });
    webRt.loadAddon(addonName, bisFiles);
    webRt.runSlashCommand('/wowf bis');
    const webSnap = webRt.getSnapshot();
    const webCards = summarizeCards(webSnap);
    const headQuestCard = webCards.find((c) => c.title.includes('[头部]') && c.title.includes('巫师头冠'));
    const headQuestRawFrame = Object.values(webSnap.frames).find((f) =>
      f.frameType === 'Frame' && f.backdrop && (f.fontStrings || []).some((id) => stripWoWFormatting(webSnap.fontStrings[id]?.text || '').includes('巫师头冠'))
    );
    const headQuestRawBody = headQuestRawFrame
      ? headQuestRawFrame.fontStrings.map((id) => webSnap.fontStrings[id]?.text || '').join('\n')
      : '';
    bisChecks.push(['无装备网页模式优雅降级且零报错',
      webSnap.luaErrors.length === 0
      && webCards.some((c) => c.body.includes('网页百科预览'))
      && !webCards.some((c) => c.title.includes('[空槽急需]'))]);
    bisChecks.push(['全0编号长任务链保留步骤文本、wowfmap地图载荷且无裸坐标',
      Boolean(headQuestCard)
      && headQuestCard.body.includes('热心的建议')
      && headQuestCard.body.includes('穆克斯·玛纳斯卡波')
      && headQuestCard.body.includes('瓦塔拉克公爵')
      && headQuestRawBody.includes('|Hwowfmap:')
      && (headQuestRawBody.includes('[德莉亚娜]') || headQuestRawBody.includes('[穆克斯·玛纳斯卡波]'))
      && !hasBareCoord(headQuestCard.body)]);

    webRt.execLua(`
      local fireIdx = 2
      for i, sp in ipairs(WoWF_Data.classes.MAGE.specs or {}) do
        if string.find(sp.name or "", "火", 1, true) then fireIdx = i break end
      end
      WoWF_BisGuide._ApplyWebOverrides({ specIndex = fireIdx, bisBand = "60-pvp", bisView = "slots", bisSourceFilter = "pvp" })
    `, 'bis-web-overrides.lua');
    webRt.runSlashCommand('/wowf bis');
    const webOvSnap = webRt.getSnapshot();
    const webOvCards = summarizeCards(webOvSnap);
    const webOvBtns = Object.values(webOvSnap.frames)
      .filter((f) => f.frameType === 'Button' && isFrameTreeShown(f, webOvSnap.frames))
      .map((f) => stripWoWFormatting(f.text));
    const webOvHeader = webOvCards.find((c) => c.title.includes('[BiS配装]'));
    bisChecks.push(['_ApplyWebOverrides切换火焰60PvP与按部位全览视图成功',
      webOvSnap.luaErrors.length === 0
      && Boolean(webOvHeader)
      && webOvHeader.title.includes('火焰')
      && (webOvHeader.body.includes('60 PvP') || webOvHeader.body.includes('60 级 PvP'))
      && webOvBtns.some((t) => t.includes('视图: 按部位全览'))
      && !webOvCards.some((c) => /^#\d+ /.test(c.title))
      && webOvCards.some((c) => c.title.includes('[武器]') && c.title.includes('精锐大元帅'))
      && !webOvCards.some((c) => c.title.includes('[头部]'))]);
    webRt.destroy();

    // 3. 首页摘要与 BiS 标签页均不误报「全部毕业」（16/17毕业且包内负收益饰品被排除）
    // 各运行时的 Lua 错误必须在 destroy() 之前收集：destroy 之后就拿不到了，
    // 而「卡片画出来了、之后才报错」正是最容易被断言漏掉的情况。
    const bisRuntimeErrors = [];
    const collectLuaErrors = (label, rt) => {
      const errs = rt.getSnapshot().luaErrors || [];
      for (const e of errs) bisRuntimeErrors.push(`${label}: ${e.message}`);
    };
    const almostDoneRt = new WoWSimulatorRuntime({
      level: 60,
      classKey: 'MAGE',
      raceKey: '人类',
      faction: 'Alliance',
      skills: [{ name: '技能', rank: 1, maxRank: 1 }, { name: '裁缝', rank: 300, maxRank: 300 }],
      equipped: {
        1: 226935, 2: 22403, 3: 226936, 15: 272411, 5: 14152, 9: 226929,
        10: 226930, 6: 18405, 7: 226933, 8: 226931, 11: 272406, 12: 20682,
        13: 272438, 14: 18468, 16: 13964, 17: 18316, 18: 13938,
      },
      bagItems: { 0: [13968] },
    });
    almostDoneRt.loadAddon(addonName, bisFiles);
    almostDoneRt.runSlashCommand('/wowf');
    const almostCard = summarizeCards(almostDoneRt.getSnapshot()).find((c) => c.title.includes('BiS 配装与下一步推荐'));
    almostDoneRt.runSlashCommand('/wowf bis');
    const almostBisRecCard = summarizeCards(almostDoneRt.getSnapshot()).find((c) => c.title.includes('没有待提升装备'));
    bisChecks.push(['16/17毕业且包内负收益被排除时首页与BiS页均不误报全部毕业',
      Boolean(almostCard)
      && !almostCard.body.includes('已全部毕业')
      && almostCard.body.includes('无需换装')
      && Boolean(almostBisRecCard)
      && almostBisRecCard.body.includes('暂无必须更换的提升项')
      && !almostBisRecCard.body.includes('均已达到本档位 BiS')]);
    collectLuaErrors('almostDoneRt', almostDoneRt);
    almostDoneRt.destroy();

    // 4. SmartMatch 首页保留无法量化的套装损失提示 & QuestDB 下 BiS 精选任务链不被覆盖
    const bmSmartRt = new WoWSimulatorRuntime({
      level: 60,
      classKey: 'WARRIOR',
      raceKey: '人类',
      faction: 'Alliance',
      skills: [{ name: '技能', rank: 1, maxRank: 1 }, { name: '锻造', rank: 320, maxRank: 320 }],
      equipped: {
        1: 20521, 2: 22150, 3: 273946, 15: 272414, 5: 14615, 9: 12936,
        10: 226861, 6: 14614, 7: 273944, 8: 14616, 11: 272408, 12: 17713,
        13: 13965, 14: 280065, 16: 18538, 18: 18323,
      },
    });
    bmSmartRt.loadAddon(addonName, bisFiles);
    bmSmartRt.runSlashCommand('/wowf');
    const bmSmartCard = summarizeCards(bmSmartRt.getSnapshot()).find((c) => c.title.includes('BiS 配装与下一步推荐'));
    collectLuaErrors('bmSmartRt', bmSmartRt);
    bmSmartRt.destroy();

    const curatedRt = new WoWSimulatorRuntime({ level: 60, classKey: 'MAGE', raceKey: '人类', faction: 'Alliance' });
    curatedRt.loadAddon(addonName, bisFiles);
    curatedRt.execLua(`
      NpcDB = {
        name = function() return "错误NPC" end,
        zoneID = function() return 1537 end,
        spawns = function() return { [1537] = { { 10, 10 } } } end,
      }
      QuestDB = {
        name = function() return "错误派生链" end,
        preQuestGroup = function() return { 999991 } end,
        preQuestSingle = function() return { 999991 } end,
      }
      WoWF_Data.bisGuides.chains["alliance:226935"] = {
        qn = "精选保护测试链",
        steps = {
          { id = 999992, n = "精选第一步", lv = 60, npc = "精选导师", z = "暴风城", x = 50, y = 50 },
          { id = 999993, n = "精选第二步", lv = 60, npc = "精选终章", z = "暴风城", x = 60, y = 60 },
        },
      }
    `, 'bis-curated-render-setup.lua');
    curatedRt.runSlashCommand('/wowf bis');
    const curatedHeadCard = summarizeCards(curatedRt.getSnapshot()).find((c) => c.title.includes('[头部]') && c.title.includes('巫师头冠'));
    bisChecks.push(['首页摘要对无法量化套装损失保留「单件分差·失套装」提示',
      Boolean(bmSmartCard) && bmSmartCard.body.includes('单件分差') && bmSmartCard.body.includes('失套装')]);
    bisChecks.push(['客户端加载QuestDB时BiS精选任务链不被覆盖',
      Boolean(curatedHeadCard)
      && curatedHeadCard.body.includes('精选第一步')
      && curatedHeadCard.body.includes('精选第二步')
      && !curatedHeadCard.body.includes('错误派生链')]);
    collectLuaErrors('curatedRt', curatedRt);
    curatedRt.destroy();

    // 这三个运行时（almostDone / bmSmart / curated）的 Lua 错误不进主预览的 finalSnap，
    // 必须单独汇总，否则「卡片画出来了、之后再报错」会被漏掉。
    bisChecks.push(['BiS 各运行时无 Lua 错误', bisRuntimeErrors.length === 0]);

    const bisFailed = bisChecks.filter(([, ok]) => !ok);
    if (bisFailed.length > 0) {
      assertionFailed = true;
      console.error(`[Assert Failed] BiS 配装指导回归 failed=${bisFailed.map(([n]) => n).join('|')}`);
      if (bisRuntimeErrors.length > 0) {
        console.error(`[Assert Failed] BiS 运行时 Lua 错误（${bisRuntimeErrors.length} 条）：\n  ${bisRuntimeErrors.join('\n  ')}`);
      }
    } else {
      console.log(`[✓] BiS 配装指导回归通过（${bisChecks.length} 项断言全部通过）。`);
    }
  }

  if (opts.assert && (finalSnap.luaErrors.length > 0 || assertionFailed)) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
