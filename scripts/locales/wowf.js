import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import JSZip from 'jszip';

const ADDON_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../addons/WoWF');

/** 插件源码，按加载顺序排列 */
export const LUA_FILES = ['HiddenQuests.lua', 'WoWF.lua'];

/**
 * 按提交次数生成版本号。主版本 2 对应「隐藏任务」重做版，保证高于旧百科的 v1.2.x。
 * @returns {string}
 */
function getAutoWowfVersion() {
  try {
    const raw = execFileSync('git', ['rev-list', '--count', 'HEAD', '--', 'scripts/locales/wowf.js', 'addons/WoWF'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const count = Number.parseInt(raw, 10);
    if (count > 0) return `v2.0.${count}`;
  } catch {
    // 非 Git 环境下回退到默认版本号
  }
  return 'v2.0.1';
}

export function generateWoWFToc(version) {
  return `## Interface: 16001
## Title: 巫妖王的无限隐藏任务
## Title-zhCN: |cff00ffcc[巫妖王的无限隐藏任务]|r
## Notes: Step-by-step guides with map pins for hidden quest chains in WoW Forever.
## Notes-zhCN: 无限服隐藏任务链攻略：分步说明、可点击坐标、奖励预览和完成进度，附镜头与姓名板距离设置。
## Author: lich.tech
## Version: ${version}
## OptionalDeps: TomTom, Questie, DungeonsForever
## SavedVariables: WoWFDB
## SavedVariablesPerCharacter: WoWFCharDB
## X-Website: https://wow.lich.tech
## X-Category: Interface Enhancements

${LUA_FILES.join('\n')}
`;
}

/**
 * 打包隐藏任务插件（public/addons/wowf.zip），不访问网络。
 * @param {string} outputDir
 * @returns {Promise<{ zip: JSZip, outPath: string, version: string }>}
 */
export async function buildWoWFAddon(outputDir) {
  const version = getAutoWowfVersion();
  const zip = new JSZip();
  zip.file('WoWF/WoWF.toc', generateWoWFToc(version));
  for (const name of LUA_FILES) {
    zip.file(`WoWF/${name}`, fs.readFileSync(path.join(ADDON_DIR, name), 'utf8').replace(/\r\n|\r/g, '\n'));
  }

  const outPath = path.join(outputDir, 'wowf.zip');
  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  fs.writeFileSync(outPath, outBuf);
  console.log(`[✓] wowf.zip generated (${(outBuf.length / 1024).toFixed(1)} KB, version: ${version})`);
  return { zip, outPath, version };
}
