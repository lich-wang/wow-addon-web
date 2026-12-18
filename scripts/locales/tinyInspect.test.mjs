// TinyInspect 无限服元数据补丁与完整性校验测试
// 运行：npm run test:tinyinspect
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import fengari from 'fengari-web';
import {
  ADDON_DIR,
  TINY_INSPECT_REQUIRED_FILES,
  patchTinyInspect,
  patchTinyInspectToc,
} from './tinyInspect.js';

const { lua, lauxlib, lualib, to_luastring } = fengari;

function tocFixture({ withNotesZh = true, interfaceLine = '11508, 16001' } = {}) {
  const lines = [
    `## Interface: ${interfaceLine}`,
    '## Title: TinyInspect',
    '## Version: 1.60.1.106',
    '## Notes: Show item level and gear info in tooltips, character panel, inspect and party/raid frames.',
  ];
  if (withNotesZh) {
    lines.push('## Notes-zhCN: 在鼠标提示、角色面板、观察与队伍/团队框体中显示物品等级与装备信息。');
  }
  lines.push(
    '## Author: 杨明洋 (Models)',
    '## SavedVariables: TinyInspectDB',
    '',
    'libs\\lib.xml',
    'locales\\locales.xml',
    'Options.lua',
    'EnchantData.lua',
    'InspectUnit.lua',
    'CharPanelTabs.lua',
    ''
  );
  return lines.join('\n');
}

function makeTinyInspectZip({ tocOpts } = {}) {
  const zip = new JSZip();
  zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`, tocFixture(tocOpts));
  zip.file(`${ADDON_DIR}/LICENSE`, 'MIT License\n');
  zip.file(`${ADDON_DIR}/libs/lib.xml`, '<Ui></Ui>\n');
  zip.file(`${ADDON_DIR}/locales/locales.xml`, '<Ui></Ui>\n');
  zip.file(
    `${ADDON_DIR}/locales/zhCN.lua`,
    [
      'local _, ns = ...',
      'if (GetLocale() ~= "zhCN") then return end',
      'ns.L = { EnableItemLevel = "物品等级显示" }',
      '',
    ].join('\n')
  );
  zip.file(`${ADDON_DIR}/Options.lua`, 'local _, ns = ...\n');
  zip.file(`${ADDON_DIR}/EnchantData.lua`, 'local _, ns = ...\n');
  zip.file(`${ADDON_DIR}/InspectUnit.lua`, 'local _, ns = ...\n');
  zip.file(`${ADDON_DIR}/CharPanelTabs.lua`, 'local _, ns = ...\n');
  return zip;
}

test('patchTinyInspectToc 补齐 Title-zhCN、保留上游 Notes-zhCN 且幂等并保持 CRLF', () => {
  const crlf = tocFixture({ withNotesZh: true }).replace(/\n/g, '\r\n');
  const once = patchTinyInspectToc(crlf);
  assert.match(once, /^## Title-zhCN: .*TinyInspect/m);
  assert.match(
    once,
    /^## Notes-zhCN: 在鼠标提示、角色面板、观察与队伍\/团队框体中显示物品等级与装备信息。$/m
  );
  assert.equal(once.match(/^## Title-zhCN:/gm).length, 1);
  assert.equal(once.match(/^## Notes-zhCN:/gm).length, 1);
  assert.ok(once.includes('\r\n'));
  assert.ok(!/[^\r]\n/.test(once), 'CRLF 文件不应混入裸 LF');

  const twice = patchTinyInspectToc(once);
  assert.equal(twice, once);
});

test('patchTinyInspectToc 在上游缺失 Notes-zhCN 时自动补全兜底中文说明', () => {
  const once = patchTinyInspectToc(tocFixture({ withNotesZh: false }));
  assert.match(once, /^## Title-zhCN: /m);
  assert.match(once, /^## Notes-zhCN: .+\/ti 打开设置/m);
  assert.equal(patchTinyInspectToc(once), once);
});

test('patchTinyInspectToc 在 Interface 缺少 16001 时抛错', () => {
  assert.throws(
    () => patchTinyInspectToc(tocFixture({ interfaceLine: '11508, 120100' })),
    /16001/
  );
});

test('patchTinyInspect 端到端校验必需文件、反斜杠引用路径及 zhCN.lua 语法', async () => {
  const zip = makeTinyInspectZip();
  const res = await patchTinyInspect(zip);
  assert.equal(res.tocVersion, '1.60.1.106');

  for (const required of TINY_INSPECT_REQUIRED_FILES) {
    assert.ok(zip.file(required), `缺少 ${required}`);
  }

  const toc = await zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`).async('string');
  assert.match(toc, /^## Title-zhCN: /m);

  const zhCnLua = await zip.file(`${ADDON_DIR}/locales/zhCN.lua`).async('string');
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_loadbuffer(
    L,
    to_luastring(zhCnLua),
    Buffer.byteLength(zhCnLua),
    to_luastring('@zhCN.lua')
  );
  assert.equal(status, lua.LUA_OK, 'zhCN.lua 应是合法 Lua');
});

test('patchTinyInspect 在缺少核心文件或 TOC 引用缺失文件时抛错', async () => {
  const missingLicense = makeTinyInspectZip();
  missingLicense.remove(`${ADDON_DIR}/LICENSE`);
  await assert.rejects(() => patchTinyInspect(missingLicense), /LICENSE/);

  const missingXml = makeTinyInspectZip();
  missingXml.remove(`${ADDON_DIR}/libs/lib.xml`);
  await assert.rejects(() => patchTinyInspect(missingXml), /libs\\lib\.xml/);
});
