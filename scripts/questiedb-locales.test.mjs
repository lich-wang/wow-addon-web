// QuestieDB 本地化裁剪单元测试
// 运行：node --test scripts/questiedb-locales.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { pruneQuestieDBLocales } from './locales/quests.js';

const ALL_LOCALES = ['deDE', 'esES', 'esMX', 'frFR', 'koKR', 'ptBR', 'ruRU', 'zhCN', 'zhTW'];
const ENTITY_TYPES = ['Item', 'Npc', 'Object', 'Quest'];

function makeToc(locales, extra = {}) {
  const lines = [
    '## Interface: 16001',
    '## Title: QuestieDB',
    '## Version: 1.1.4',
    '## X-Contract-Version: 4',
    '## X-Flavor: Forever',
    '## X-Mode: baked',
    '## X-l10n-Version: 1',
    '',
    'src\\config.lua',
    'src\\api.lua',
    '',
  ];
  for (const locale of locales) {
    for (const type of ENTITY_TYPES) {
      lines.push(`## X-l10n-${locale}-${type}: payload-${locale}-${type}`);
      lines.push(`## X-l10n-${locale}-${type}-2: chunk-${locale}-${type}`);
    }
  }
  for (const [key, value] of Object.entries(extra)) lines.push(`## ${key}: ${value}`);
  lines.push('## X-Item-10000: entity-row');
  return lines.join('\n');
}

function makeConfig(locales) {
  return [
    'local config = {}',
    '',
    `config.locales = { ${locales.map((l) => `"${l}"`).join(', ')} }`,
    'config.l10nLookupDirs = { "lookupQuests", "lookupNpcs", "lookupItems", "lookupObjects" }',
    'config.l10nVersion = 1',
    'config.l10nHeaderKey = "X-l10n-Version"',
    'config.l10nMetaPrefix = "l10n-"',
    '',
    'return config',
  ].join('\n');
}

async function makeZip({ locales = ALL_LOCALES, tocPaths = ['QuestieDB/QuestieDB_Forever.toc', 'QuestieDB/QuestieDB_Camelot.toc'] } = {}) {
  const zip = new JSZip();
  const toc = makeToc(locales);
  for (const path of tocPaths) zip.file(path, toc);
  zip.file('QuestieDB/src/config.lua', makeConfig(locales));
  zip.file('QuestieDB/src/api.lua', '-- api\n');
  return zip;
}

test('默认只保留 zhCN：删除其余 8 种语言的 X-l10n-* 块并收窄 config.locales', async () => {
  const zip = await makeZip();
  const result = await pruneQuestieDBLocales(zip);

  assert.deepEqual(result.keptLocales, ['zhCN']);
  assert.deepEqual(result.droppedLocales, ['deDE', 'esES', 'esMX', 'frFR', 'koKR', 'ptBR', 'ruRU', 'zhTW']);
  // 8 语言 × 4 实体 × 2 块（基础 + 分片）= 64 个元数据键（Forever/Camelot 两份副本去重后计数）
  assert.equal(result.removedKeys, 64);

  for (const path of ['QuestieDB/QuestieDB_Forever.toc', 'QuestieDB/QuestieDB_Camelot.toc']) {
    const text = await zip.file(path).async('string');
    assert.ok(!/deDE|esES|esMX|frFR|koKR|ptBR|ruRU|zhTW/.test(text), `${path} 不应残留被裁剪语言`);
    assert.ok(text.includes('## X-l10n-zhCN-Item: payload-zhCN-Item'));
    assert.ok(text.includes('## X-l10n-zhCN-Quest-2: chunk-zhCN-Quest'));
    // 非 l10n 的元数据必须原样保留
    assert.ok(text.includes('## X-l10n-Version: 1'));
    assert.ok(text.includes('## X-Item-10000: entity-row'));
    assert.ok(text.includes('src\\config.lua'));
  }

  const cfg = await zip.file('QuestieDB/src/config.lua').async('string');
  assert.ok(cfg.includes('config.locales = { "zhCN" }'), `config.locales 未收窄：\n${cfg}`);
  // 其它配置项不能被误改
  assert.ok(cfg.includes('config.l10nVersion = 1'));
  assert.ok(cfg.includes('config.l10nHeaderKey = "X-l10n-Version"'));
});

test('裁剪后 Forever 与 Camelot 保持字节一致（客户端优先加载 Camelot）', async () => {
  const zip = await makeZip();
  await pruneQuestieDBLocales(zip);
  const forever = await zip.file('QuestieDB/QuestieDB_Forever.toc').async('nodebuffer');
  const camelot = await zip.file('QuestieDB/QuestieDB_Camelot.toc').async('nodebuffer');
  assert.ok(forever.equals(camelot));
});

test('保留语言按上游原有顺序，且支持自定义保留集合', async () => {
  const zip = await makeZip();
  const result = await pruneQuestieDBLocales(zip, ['zhTW', 'zhCN']);
  assert.deepEqual(result.keptLocales, ['zhCN', 'zhTW']);
  assert.equal(result.droppedLocales.length, 7);
  const cfg = await zip.file('QuestieDB/src/config.lua').async('string');
  assert.ok(cfg.includes('config.locales = { "zhCN", "zhTW" }'));
});

test('已只有 zhCN 时不做任何改写，避免无谓重压缩', async () => {
  const zip = await makeZip({ locales: ['zhCN'] });
  const result = await pruneQuestieDBLocales(zip);
  assert.equal(result.removedKeys, 0);
  assert.deepEqual(result.droppedLocales, []);
  const cfg = await zip.file('QuestieDB/src/config.lua').async('string');
  assert.ok(cfg.includes('config.locales = { "zhCN" }'));
});

test('TOC 已只剩 zhCN 但 config.locales 仍声明其它语言时，仍收窄配置（CodeRabbit #1）', async () => {
  // 半同步状态：TOC 没有待删语言，但 config 还列着 deDE。若提前 return 会漏掉收窄，
  // 产出配置与 TOC 不同步的包。
  const zip = await makeZip({ locales: ['zhCN'] });
  zip.file('QuestieDB/src/config.lua', makeConfig(['deDE', 'zhCN']));

  const result = await pruneQuestieDBLocales(zip);
  assert.equal(result.removedKeys, 0, '没有待删 TOC 语言');
  assert.deepEqual(result.droppedLocales, []);
  assert.deepEqual(result.keptLocales, ['zhCN']);

  const cfg = await zip.file('QuestieDB/src/config.lua').async('string');
  assert.ok(cfg.includes('config.locales = { "zhCN" }'), `config 未被收窄：\n${cfg}`);
});

test('保留语言不在 config.locales 时一律失败，即使 nextDeclared 非空（CodeRabbit #2）', async () => {
  // TOC 有 deDE/zhCN/zhTW，config 只有 deDE/zhCN —— 请求保留 zhTW 时必须失败，
  // 不能因为 nextDeclared（zhCN）非空就静默丢掉 zhTW。
  const zip = await makeZip({ locales: ['deDE', 'zhCN', 'zhTW'] });
  zip.file('QuestieDB/src/config.lua', makeConfig(['deDE', 'zhCN']));
  await assert.rejects(
    () => pruneQuestieDBLocales(zip, ['zhCN', 'zhTW']),
    /要求保留的本地化语言 zhTW 不在 .*config\.locales 中/
  );
});

test('包内没有 QuestieDB TOC 时安全返回（例如非 Questie 包）', async () => {
  const zip = new JSZip();
  zip.file('Other/Other.toc', '## Version: 1.0\n');
  const result = await pruneQuestieDBLocales(zip);
  assert.equal(result.removedKeys, 0);
  assert.deepEqual(result.keptLocales, []);
});

test('上游 TOC 格式变更（无 X-l10n-* 块）时直接失败，绝不静默留下大包', async () => {
  const zip = new JSZip();
  zip.file('QuestieDB/QuestieDB_Forever.toc', '## Interface: 16001\n## Version: 1.1.4\nsrc\\config.lua\n');
  zip.file('QuestieDB/src/config.lua', makeConfig(ALL_LOCALES));
  await assert.rejects(() => pruneQuestieDBLocales(zip), /未找到任何 ## X-l10n-/);
});

test('缺少 src/config.lua 时直接失败（否则裁剪后客户端会报缺块）', async () => {
  const zip = await makeZip();
  zip.remove('QuestieDB/src/config.lua');
  await assert.rejects(() => pruneQuestieDBLocales(zip), /未找到 QuestieDB\/src\/config\.lua/);
});

test('config.locales 无法解析时直接失败', async () => {
  const zip = await makeZip();
  zip.file('QuestieDB/src/config.lua', 'local config = {}\nreturn config\n');
  await assert.rejects(() => pruneQuestieDBLocales(zip), /无法唯一确定实际生效的 config\.locales 赋值/);
});

test('注释里的 config.locales 不会被误当成实际赋值（CodeRabbit #3）', async () => {
  // 上游在真实赋值前放一行注释形式的同名文本；裸正则会命中注释、只改注释，
  // 结果 TOC 删了 deDE 但实际配置仍声明它。这里必须只改真实赋值。
  const zip = await makeZip();
  zip.file(
    'QuestieDB/src/config.lua',
    [
      'local config = {}',
      '',
      '-- 历史上这里是 config.locales = { "deDE", "zhCN" }，现在按 generated 顺序排列',
      'config.locales = { "deDE", "zhCN" }',
      'config.l10nVersion = 1',
      'return config',
    ].join('\n')
  );

  const result = await pruneQuestieDBLocales(zip);
  assert.deepEqual(result.keptLocales, ['zhCN']);

  const cfg = await zip.file('QuestieDB/src/config.lua').async('string');
  // 注释原样保留
  assert.ok(
    cfg.includes('-- 历史上这里是 config.locales = { "deDE", "zhCN" }'),
    `注释被误改：\n${cfg}`
  );
  // 真实赋值被收窄
  assert.ok(/\nconfig\.locales = \{ "zhCN" \}/.test(cfg), `真实赋值未收窄：\n${cfg}`);
  assert.ok(!/\nconfig\.locales = \{ "deDE"/.test(cfg), `真实赋值仍含 deDE：\n${cfg}`);
});

test('长注释 --[[ ]] 与 --[==[ ]==] 内的 config.locales 同样被忽略', async () => {
  const zip = await makeZip();
  zip.file(
    'QuestieDB/src/config.lua',
    [
      'local config = {}',
      '',
      '--[[',
      'config.locales = { "deDE", "frFR" }',
      ']]',
      '--[==[',
      'config.locales = { "koKR" }',
      ']==]',
      'config.locales = { "frFR", "zhCN" }',
      'return config',
    ].join('\n')
  );

  const result = await pruneQuestieDBLocales(zip);
  assert.deepEqual(result.keptLocales, ['zhCN']);

  const cfg = await zip.file('QuestieDB/src/config.lua').async('string');
  assert.ok(cfg.includes('config.locales = { "deDE", "frFR" }'), '长注释 1 被误改');
  assert.ok(cfg.includes('config.locales = { "koKR" }'), '长注释 2 被误改');
  assert.ok(/\nconfig\.locales = \{ "zhCN" \}/.test(cfg), `真实赋值未收窄：\n${cfg}`);
});

test('字符串里的 "--" 不会被当作注释起点', async () => {
  const zip = await makeZip();
  zip.file(
    'QuestieDB/src/config.lua',
    ['local config = {}', 'config.banner = "a--b"', 'config.locales = { "deDE", "zhCN" }', 'return config'].join(
      '\n'
    )
  );
  const result = await pruneQuestieDBLocales(zip);
  assert.deepEqual(result.keptLocales, ['zhCN']);
  const cfg = await zip.file('QuestieDB/src/config.lua').async('string');
  assert.ok(cfg.includes('config.banner = "a--b"'));
  assert.ok(/\nconfig\.locales = \{ "zhCN" \}/.test(cfg));
});

test('config.locales 出现多处真实赋值时失败，不猜哪一处生效', async () => {
  const zip = await makeZip();
  zip.file(
    'QuestieDB/src/config.lua',
    ['local config = {}', 'config.locales = { "deDE" }', 'config.locales = { "zhCN" }', 'return config'].join(
      '\n'
    )
  );
  await assert.rejects(() => pruneQuestieDBLocales(zip), /无法唯一确定实际生效的 config\.locales 赋值/);
});

test('要求保留的语言在上游不存在时直接失败', async () => {
  const zip = await makeZip({ locales: ['deDE', 'zhCN'] });
  await assert.rejects(() => pruneQuestieDBLocales(zip, ['zhCN', 'jaJP']), /jaJP .*不存在/);
});

test('config.locales 里没有保留语言时直接失败', async () => {
  const zip = await makeZip({ locales: ['deDE', 'zhCN'] });
  // TOC 有 zhCN，但 config.lua 只声明 deDE —— 数据与配置已经漂移，必须拦下
  zip.file('QuestieDB/src/config.lua', makeConfig(['deDE']));
  await assert.rejects(
    () => pruneQuestieDBLocales(zip),
    /要求保留的本地化语言 zhCN 不在 .*config\.locales 中/
  );
});
