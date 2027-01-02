// GSE (Gnome Sequencer Enhanced) 无限服元数据补丁与完整性校验测试
// 运行：npm run test:gse
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import fengari from 'fengari-web';
import {
  ADDON_DIR,
  GUI_DIR,
  GSE_REQUIRED_FILES,
  patchGse,
  patchGseToc,
} from './gse.js';

const { lua, lauxlib, lualib, to_luastring } = fengari;

function coreTocFixture({ withNotesZh = false, interfaceLine = '11509, 16001, 16002, 120107' } = {}) {
  const lines = [
    `## Interface: ${interfaceLine}`,
    '## Title: |cFFFFFFFFGS|r|cFF00FFFFE|r',
    '## Notes: Create Sequence buttons and Macros using powerful API functions.',
  ];
  if (withNotesZh) {
    lines.push('## Notes-zhCN: 上游自带中文说明。');
  }
  lines.push(
    '## Author: TimothyLuke',
    '## Version: 3.3.44',
    '',
    'embeds.xml',
    'Localization\\ModL_zhCN.lua',
    'API\\Init.lua',
    ''
  );
  return lines.join('\n');
}

function guiTocFixture({ interfaceLine = '11509, 16001, 16002, 120107' } = {}) {
  return [
    `## Interface: ${interfaceLine}`,
    '## Title: |cFFFFFFFFGS|r|cFF00FFFFE|r |cFF808080Editor and User Interface|r',
    '## Notes: GSE GUI',
    '## Author: TimothyLuke',
    '## Version: 3.3.44',
    '## Dependencies: GSE',
    '',
    'GUIFunctions.lua',
    '',
  ].join('\n');
}

function makeGseZip({ coreOpts, guiOpts } = {}) {
  const zip = new JSZip();
  zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`, coreTocFixture(coreOpts));
  zip.file(
    `${ADDON_DIR}/embeds.xml`,
    '<Ui><Script file="Lib\\LibStub\\LibStub.lua"/></Ui>\n'
  );
  zip.file(`${ADDON_DIR}/Lib/LibStub/LibStub.lua`, 'local LibStub = {}\n');
  zip.file(
    `${ADDON_DIR}/Localization/ModL_zhCN.lua`,
    [
      'if GetLocale() ~= "zhCN" then return end',
      'local L = {}',
      'L["Sequence"] = "序列"',
      '',
    ].join('\n')
  );
  zip.file(`${ADDON_DIR}/API/Init.lua`, 'local GSE = {}\n');
  zip.file(`${GUI_DIR}/${GUI_DIR}.toc`, guiTocFixture(guiOpts));
  zip.file(`${GUI_DIR}/GUIFunctions.lua`, 'local GUI = {}\n');
  return zip;
}

test('patchGseToc 补齐 Title-zhCN 与 Notes-zhCN 且幂等并保持 CRLF', () => {
  const crlf = coreTocFixture().replace(/\n/g, '\r\n');
  const once = patchGseToc(crlf);
  assert.match(once, /^## Title-zhCN: .*GSE/m);
  assert.match(once, /^## Notes-zhCN: .*\/gse 打开/m);
  assert.equal(once.match(/^## Title-zhCN:/gm).length, 1);
  assert.equal(once.match(/^## Notes-zhCN:/gm).length, 1);
  assert.ok(once.includes('\r\n'));
  assert.ok(!/[^\r]\n/.test(once), 'CRLF 文件不应混入裸 LF');

  const twice = patchGseToc(once);
  assert.equal(twice, once);
});

test('patchGseToc 保留上游已有的 Notes-zhCN 文案', () => {
  const once = patchGseToc(coreTocFixture({ withNotesZh: true }));
  assert.match(once, /^## Notes-zhCN: 上游自带中文说明。$/m);
  assert.equal(patchGseToc(once), once);
});

test('patchGseToc 在 Interface 缺少 16001 时抛错', () => {
  assert.throws(
    () => patchGseToc(coreTocFixture({ interfaceLine: '11509, 120107' })),
    /16001/
  );
});

test('patchGse 端到端校验双目录 TOC、反斜杠引用路径及 ModL_zhCN.lua 语法', async () => {
  const zip = makeGseZip();
  const res = await patchGse(zip);
  assert.equal(res.tocVersion, '3.3.44');

  for (const required of GSE_REQUIRED_FILES) {
    assert.ok(zip.file(required), `缺少 ${required}`);
  }

  const coreToc = await zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`).async('string');
  const guiToc = await zip.file(`${GUI_DIR}/${GUI_DIR}.toc`).async('string');
  assert.match(coreToc, /^## Title-zhCN: /m);
  assert.match(guiToc, /^## Title-zhCN: /m);

  const zhCnLua = await zip.file(`${ADDON_DIR}/Localization/ModL_zhCN.lua`).async('string');
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_loadbuffer(
    L,
    to_luastring(zhCnLua),
    Buffer.byteLength(zhCnLua),
    to_luastring('@ModL_zhCN.lua')
  );
  assert.equal(status, lua.LUA_OK, 'ModL_zhCN.lua 应是合法 Lua');
});

test('patchGse 在缺少核心文件、GUI 缺 16001 或 TOC 引用缺失文件时抛错', async () => {
  const missingZh = makeGseZip();
  missingZh.remove(`${ADDON_DIR}/Localization/ModL_zhCN.lua`);
  await assert.rejects(() => patchGse(missingZh), /ModL_zhCN\.lua/);

  const badGuiInterface = makeGseZip({ guiOpts: { interfaceLine: '120107' } });
  await assert.rejects(() => patchGse(badGuiInterface), /GSE_GUI\.toc.*16001/);

  const missingInit = makeGseZip();
  missingInit.remove(`${ADDON_DIR}/API/Init.lua`);
  await assert.rejects(() => patchGse(missingInit), /API\\Init\.lua/);

  const missingXmlScript = makeGseZip();
  missingXmlScript.remove(`${ADDON_DIR}/Lib/LibStub/LibStub.lua`);
  await assert.rejects(() => patchGse(missingXmlScript), /LibStub\.lua/);
});
