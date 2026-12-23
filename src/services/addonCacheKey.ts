/**
 * 插件下载 URL 的缓存键。
 *
 * 版本号（TOC 里的 ## Version）不一定会随我们自己的分发内容变化：本地化修错、
 * 打补丁、重新打包上游包时版本号经常不动。只带 ?v=<version> 时浏览器 / Cloudflare
 * 边缘会继续返回旧 zip。这里再把最终产物的 sha256 作为 h 参数拼进去，内容一变
 * 就是新的 URL（新缓存键），版本号不变也能拿到新包。
 */

/** 规范化构建清单里的内容哈希：只接受 64 位十六进制 sha256。 */
export function normalizeAddonHash(hash: unknown): string | undefined {
  if (typeof hash !== 'string') return undefined;
  const normalized = hash.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(normalized) ? normalized : undefined;
}

/**
 * 为插件下载链接附加版本与内容哈希查询参数。
 *
 * @param url 原始下载地址（可以已经带查询串）
 * @param version 展示/语义版本（保留 ?v= 兼容旧链接与日志）
 * @param contentHash 最终分发产物的 sha256（十六进制）；无效或缺失时退回只带 v 的旧行为
 */
export function withVersionQuery(url: string, version: string, contentHash?: string): string {
  const hash = normalizeAddonHash(contentHash);
  if (!version && !hash) return url;
  const separator = url.includes('?') ? '&' : '?';
  const params: string[] = [];
  if (version) params.push(`v=${encodeURIComponent(version)}`);
  if (hash) params.push(`h=${hash}`);
  return `${url}${separator}${params.join('&')}`;
}
