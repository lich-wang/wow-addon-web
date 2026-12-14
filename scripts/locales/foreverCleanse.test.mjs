// Forever Cleanse 简中补丁单元测试
// 运行：npm run test:cleanse
//
// 起因：上游 Stalioot/forever-cleanse 只提供 `addon/ForeverCleanse/` 的单插件仓布局
// （GitHub 源码包必须重定根才能进 AddOns），且 TOC 缺 Title-zhCN；语言包虽有
// `ns.LOCALES.zhcn`，但不能只改文本——Format 调用按位置传参，`%s` 错序会把法术名和减益名对调。
//
// 这组用例锁定四件事：
//   1. 两种上游布局（GitHub 源码包 / CurseForge 发行包）都能归一化成 `ForeverCleanse/**`；
//   2. TOC 的 Title/Notes-zhCN 是幂等补写，重复打补丁不会出现重复行；
//   3. 简中词条键集合与 en 基准表一一对应，且 `%s` 数量一致，缺键/占位符不符必须报错；
//   4. 打完补丁的 Locales.lua 仍是合法 Lua。
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import fengari from 'fengari-web';
import {
  ADDON_DIR,
  FOREVER_CLEANSE_REQUIRED_FILES,
  ZH_CN_STRINGS,
  applyZhCnTable,
  normalizeAddonLayout,
  parseEnglishTable,
  patchForeverCleanse,
  patchToc,
  pruneToAddonDir,
} from './foreverCleanse.js';

const { lua, lauxlib, lualib, to_luastring } = fengari;

/**
 * 与上游 Core.lua 同构的最小样本：en 基准表 + 一条 it 表。
 * 键取自真实词条（否则「缺键即报错」的校验会把夹具本身判成缺翻译）。
 */
function coreFixture() {
  return [
    'local ADDON, ns = ...',
    'local L = {',
    '  en = { options = "Options", grid = "Grid", removed = "%s: %s removed.", left = "Left", right = "Right" },',
    '  it = { options = "Opzioni", grid = "Griglia" },',
    '}',
    'for code, t in pairs(ns.LOCALES or {}) do L[code] = t end',
    '',
  ].join('\n');
}

/** 与上游 Locales.lua 同构的最小样本：一个 de 表 + 待替换的 zhcn 表 + 一个 zhtw 表 */
function localesFixture() {
  return [
    'local _, ns = ...',
    'ns.LOCALES = {',
    "  de = { options = 'Optionen', grid = 'Raster' },",
    '',
    '  zhcn = { options = "选项", grid = "网格", far = "%s超出范围。" },',
    '',
    "  zhtw = { options = '選項', grid = '網格' },",
    '}',
    'ns.LANG_ORDER = { { "en", "English" }, { "zhcn", "简体中文" } }',
    '',
  ].join('\n');
}

function tocFixture() {
  return [
    '## Interface: 16001',
    '## Title: Forever Cleanse',
    '## Notes: Decurse and dispel made easy. /fc',
    '## Notes-zhCN: 轻松驱散：队友身上有你能驱散的减益时，其格子会亮起；点击即可施放正确的法术。/fc',
    '## Author: Staliot',
    '## IconTexture: Interface\\AddOns\\ForeverCleanse\\Media\\logo',
    '## Version: 0.4.1',
    '## SavedVariables: ForeverCleanseDB',
    '',
    'Debuffs.lua',
    'Locales.lua',
    'Core.lua',
    '',
  ].join('\n');
}

/**
 * 构造一个上游压缩包
 * @param {{ sourceLayout?: boolean }} opts - sourceLayout=true 时用 GitHub 源码包布局
 */
async function makeAddonZip({ sourceLayout = false } = {}) {
  const zip = new JSZip();
  const prefix = sourceLayout ? 'forever-cleanse-main/addon/' : '';
  const dir = `${prefix}${ADDON_DIR}`;
  zip.file(`${dir}/${ADDON_DIR}.toc`, tocFixture());
  zip.file(`${dir}/Core.lua`, coreFixture());
  zip.file(`${dir}/Locales.lua`, localesFixture());
  zip.file(`${dir}/Debuffs.lua`, 'local _, ns = ...\nns.DEBUFFS = {}\n');
  zip.file(`${dir}/Media/logo.tga`, Buffer.from([0, 0, 2, 0]));
  if (sourceLayout) {
    // 源码包额外带 changelog 与媒体资源，重定根时应被丢在包外
    zip.file('forever-cleanse-main/addon/changelog.md', '# Changelog\n');
    zip.file('forever-cleanse-main/tools/test.js', '// not part of the addon\n');
  }
  return zip;
}

test('parseEnglishTable 读出 en 基准表且不被 it 表污染', () => {
  const table = parseEnglishTable(coreFixture());
  assert.equal(table.options, 'Options');
  assert.equal(table.removed, '%s: %s removed.');
  // it 表里的值不能串进 en
  assert.equal(table.grid, 'Grid');
  assert.ok(!Object.values(table).includes('Opzioni'));
});

test('applyZhCnTable 只替换 zhcn 表，保留 de / zhtw 与文件其余部分', () => {
  const en = parseEnglishTable(coreFixture());
  const patched = applyZhCnTable(localesFixture(), en);

  assert.match(patched, /de = \{ options = 'Optionen'/);
  assert.match(patched, /zhtw = \{ options = '選項'/);
  assert.match(patched, /ns\.LANG_ORDER/);
  assert.ok(patched.includes(ZH_CN_STRINGS.options));
  // 上游那份缺键的 zhcn 表已被整体替换
  assert.ok(!patched.includes('far = "%s超出范围。"'));
  assert.ok(patched.includes(ZH_CN_STRINGS.far));
});

test('applyZhCnTable 缺键时报错（防止上游新增词条后静默回退英文）', () => {
  const en = parseEnglishTable(coreFixture());
  en.brandNewKey = 'Brand new';
  assert.throws(() => applyZhCnTable(localesFixture(), en), /brandNewKey/);
});

test('applyZhCnTable 占位符数量不一致时报错', () => {
  const en = parseEnglishTable(coreFixture());
  // 上游把 removed 改成三个占位符，简中词条仍是两个
  en.removed = '%s: %s removed (%s).';
  assert.throws(() => applyZhCnTable(localesFixture(), en), /占位符/);
});

test('简中词条表覆盖生产环境的全部 en 键且 %s 数量一致', () => {
  // 生产词条表里 %s 词条的占位符数量（与上游 Core.lua en 表逐条对应，由打包时的校验兜底）
  const withPlaceholder = Object.entries(ZH_CN_STRINGS).filter(([, v]) => v.includes('%s'));
  assert.deepEqual(
    withPlaceholder.map(([k]) => k).sort(),
    ['cant', 'far', 'nothing', 'removed', 'wrong']
  );
  assert.equal((ZH_CN_STRINGS.removed.match(/%s/g) || []).length, 2);
  assert.equal((ZH_CN_STRINGS.wrong.match(/%s/g) || []).length, 2);
  assert.equal((ZH_CN_STRINGS.nothing.match(/%s/g) || []).length, 1);
  assert.equal((ZH_CN_STRINGS.cant.match(/%s/g) || []).length, 1);
  assert.equal((ZH_CN_STRINGS.far.match(/%s/g) || []).length, 1);
});

test('normalizeAddonLayout 把 GitHub 源码包重定根成 ForeverCleanse/**', async () => {
  const zip = await makeAddonZip({ sourceLayout: true });
  const moved = await normalizeAddonLayout(zip);
  assert.ok(moved.length > 0);

  const paths = Object.keys(zip.files);
  assert.ok(paths.includes(`${ADDON_DIR}/${ADDON_DIR}.toc`));
  assert.ok(paths.includes(`${ADDON_DIR}/Core.lua`));
  assert.ok(paths.includes(`${ADDON_DIR}/Media/logo.tga`));
  // 包外的 changelog / tools 不应被搬进插件目录
  assert.ok(!paths.some((p) => p.startsWith(`${ADDON_DIR}/changelog.md`)));
  assert.ok(!paths.some((p) => p.startsWith(`${ADDON_DIR}/tools/`)));
  // 旧的源码包前缀必须被清理干净
  assert.ok(!paths.some((p) => p.startsWith('forever-cleanse-main/addon/')));
});

test('pruneToAddonDir 丢弃插件目录之外的文件（源码包 8 MB → 只留插件本体）', async () => {
  const zip = await makeAddonZip({ sourceLayout: true });
  await normalizeAddonLayout(zip);
  const dropped = pruneToAddonDir(zip);
  assert.ok(dropped.length > 0);

  const paths = Object.keys(zip.files);
  assert.ok(!paths.some((p) => p.includes('changelog.md')));
  assert.ok(!paths.some((p) => p.includes('tools/test.js')));
  assert.ok(!paths.some((p) => p.startsWith('forever-cleanse-main/')));
  assert.ok(paths.every((p) => p.startsWith(ADDON_DIR)));
});

test('normalizeAddonLayout 对已经是标准结构的包是幂等的', async () => {
  const zip = await makeAddonZip();
  const before = Object.keys(zip.files).sort();
  const moved = await normalizeAddonLayout(zip);
  assert.deepEqual(moved, []);
  assert.deepEqual(Object.keys(zip.files).sort(), before);
});

test('patchToc 补 Title-zhCN、纠正文案，且重复执行不产生重复行', () => {
  const once = patchToc(tocFixture());
  assert.match(once, /^## Title-zhCN: /m);
  assert.equal(once.match(/^## Title-zhCN:/gm).length, 1);
  assert.equal(once.match(/^## Notes-zhCN:/gm).length, 1);
  // Notes-zhCN 被替换成本仓库的定稿文案（不再保留上游那句）
  assert.ok(!once.includes('轻松驱散：队友身上有你能驱散的减益时'));

  const twice = patchToc(once);
  assert.equal(twice, once);
});

test('patchToc 保持 TOC 原有换行风格', () => {
  const crlf = tocFixture().replace(/\n/g, '\r\n');
  const patched = patchToc(crlf);
  assert.ok(patched.includes('\r\n'));
  assert.ok(!/[^\r]\n/.test(patched), 'CRLF 文件里不应混入裸 LF');
});

test('patchForeverCleanse 端到端：源码包 → 标准包 + 中文 TOC + 中文语言包', async () => {
  const zip = await makeAddonZip({ sourceLayout: true });
  const { moved, tocVersion } = await patchForeverCleanse(zip);

  assert.ok(moved.length > 0);
  assert.equal(tocVersion, '0.4.1');
  for (const required of FOREVER_CLEANSE_REQUIRED_FILES) {
    assert.ok(zip.file(required), `缺少 ${required}`);
  }

  const toc = await zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`).async('string');
  assert.match(toc, /^## Title-zhCN: /m);
  assert.match(toc, /^## Notes-zhCN: /m);

  const locales = await zip.file(`${ADDON_DIR}/Locales.lua`).async('string');
  assert.ok(locales.includes(ZH_CN_STRINGS.options));
});

test('patchForeverCleanse 缺少必需文件时抛错（不静默产出坏包）', async () => {
  const zip = new JSZip();
  zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`, tocFixture());
  await assert.rejects(() => patchForeverCleanse(zip), /Core\.lua/);
});

test('打完补丁的 Locales.lua 仍是合法 Lua（fengari 语法检查）', async () => {
  const zip = await makeAddonZip();
  await patchForeverCleanse(zip);
  const locales = await zip.file(`${ADDON_DIR}/Locales.lua`).async('string');

  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_loadbuffer(
    L,
    to_luastring(locales),
    Buffer.byteLength(locales),
    to_luastring('@Locales.lua')
  );
  if (status !== lua.LUA_OK) {
    throw new Error('Locales.lua 语法错误：' + lua.lua_tojsstring(L, -1));
  }
});
