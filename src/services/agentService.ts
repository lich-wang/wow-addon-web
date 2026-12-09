import { invoke } from '@tauri-apps/api/core';
import type { AddonInfo } from '../types/addon';
import {
  buildZipBatch,
  CURRENT_AGENT_BODY_LIMIT_BYTES,
  DEFAULT_ZIP_BATCH_MAX_BYTES,
  LEGACY_AGENT_BODY_LIMIT_BYTES,
  planZipBatches,
} from './zipSplitter.ts';

const AGENT_BASE = 'http://127.0.0.1:24642';

/** Tauri 旧版 JSON IPC 单批上限（4 MiB，避免 number[] / JSON 膨胀卡死 UI） */
export const TAURI_JSON_IPC_BATCH_MAX_BYTES = 4 * 1024 * 1024;
/** Tauri 旧版 JSON IPC 单文件硬上限（32 MiB） */
export const TAURI_JSON_IPC_HARD_LIMIT_BYTES = 32 * 1024 * 1024;

const RAW_IPC_DEGRADED_MARKER = 'RAW_IPC_DEGRADED';

class RawIpcDegradedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RawIpcDegradedError';
  }
}

export interface WowInstallation {
  name: string;
  flavor: string;
  addonsPath: string;
  gameRoot: string;
  isRunning?: boolean;
}

export interface AgentStatus {
  status: 'ok';
  version: string;
  mode?: string;
  maxBodyBytes?: number;
  supportsRawInstallZip?: boolean;
  platform: string;
  installations: WowInstallation[];
}

interface AgentMeta {
  version: string;
  mode?: string;
  maxBodyBytes?: number;
  supportsRawInstallZip?: boolean;
}

let lastAgentMeta: AgentMeta | null = null;

export function resetAgentStateForTests(): void {
  lastAgentMeta = null;
}

function isVersionAtLeast(version: string, minParts: [number, number, number]): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return false;
  const parts: [number, number, number] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  for (let i = 0; i < 3; i++) {
    if (parts[i] > minParts[i]) return true;
    if (parts[i] < minParts[i]) return false;
  }
  return true;
}

function resolveAgentBodyLimitBytes(
  meta: { version?: string; mode?: string; maxBodyBytes?: number } | null
): number {
  if (
    typeof meta?.maxBodyBytes === 'number' &&
    Number.isFinite(meta.maxBodyBytes) &&
    meta.maxBodyBytes > 0
  ) {
    return meta.maxBodyBytes;
  }
  if (meta?.version && isVersionAtLeast(meta.version, [1, 0, 9])) {
    return CURRENT_AGENT_BODY_LIMIT_BYTES;
  }
  return LEGACY_AGENT_BODY_LIMIT_BYTES;
}

export interface ClientReleaseInfo {
  version: string;
  tag: string;
  winUrl: string;
  winFileName: string;
  winSize?: number;
  macUrl: string;
  macFileName: string;
  macSize?: number;
  releaseUrl: string;
  publishedAt?: string;
}

export const GITHUB_RELEASES_URL = 'https://github.com/lich-wang/wow-addon-web/releases';
export const WIN_DOWNLOAD_URL = '/downloads/WoW-Addon-Manager.exe';
export const MAC_DOWNLOAD_URL = '/downloads/WoW-Addon-Manager.dmg';

export const DEFAULT_CLIENT_RELEASE: ClientReleaseInfo = {
  version: '',
  tag: '',
  winUrl: WIN_DOWNLOAD_URL,
  winFileName: 'WoW-Addon-Manager.exe',
  macUrl: MAC_DOWNLOAD_URL,
  macFileName: 'WoW-Addon-Manager.dmg',
  releaseUrl: GITHUB_RELEASES_URL,
};

let cachedClientRelease: { data: ClientReleaseInfo; timestamp: number } | null = null;
const CACHE_TTL_MS = 60 * 1000; // 60 seconds

/**
 * Fetch latest desktop client release information with TTL cache and fallback
 * @param forceRefresh - If true, bypasses in-memory cache and re-fetches manifest
 * @param timeoutMs - Maximum request time in milliseconds (defaults to 5000ms)
 */
export async function fetchClientReleaseInfo(forceRefresh = false, timeoutMs = 5000): Promise<ClientReleaseInfo> {
  const now = Date.now();
  if (!forceRefresh && cachedClientRelease && now - cachedClientRelease.timestamp < CACHE_TTL_MS) {
    return cachedClientRelease.data;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`/downloads/client-version.json?_t=${now}`, {
      cache: 'no-cache',
      signal: controller.signal,
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.version && data.tag) {
        const info = data as ClientReleaseInfo;
        cachedClientRelease = { data: info, timestamp: now };
        return info;
      }
    }
  } catch (e) {
    console.warn('Failed to fetch client-version.json, using fallback:', e);
  } finally {
    clearTimeout(timeoutId);
  }

  if (cachedClientRelease) {
    return {
      ...cachedClientRelease.data,
      winUrl: WIN_DOWNLOAD_URL,
      winFileName: 'WoW-Addon-Manager.exe',
      macUrl: MAC_DOWNLOAD_URL,
      macFileName: 'WoW-Addon-Manager.dmg',
    };
  }
  return DEFAULT_CLIENT_RELEASE;
}

/**
 * Check if running inside the Tauri native desktop app
 */
export function isTauriEnv(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

function inferFlavorAndLabel(pathStr: string): { flavor: string; label: string } {
  const lower = pathStr.toLowerCase();
  const flavors = [
    { pattern: '_classic_era_', flavor: 'classic_era', label: '经典旧世 (Era)' },
    { pattern: '_classic_titan_', flavor: 'classic_titan', label: '怀旧泰坦 (Titan)' },
    { pattern: '_classic_', flavor: 'classic', label: '经典怀旧服 (Classic)' },
    { pattern: '_forever_', flavor: 'forever', label: '无限服 (WoW Forever)' },
    { pattern: '_ptr_', flavor: 'ptr', label: '测试服 (PTR)' },
    { pattern: '_retail_', flavor: 'retail', label: '正式服 (The War Within)' },
  ];
  for (const item of flavors) {
    if (lower.includes(item.pattern)) {
      return { flavor: item.flavor, label: item.label };
    }
  }
  return { flavor: 'retail', label: '魔兽客户端' };
}

let activeRecoveryPromise: Promise<AddonInfo[]> | null = null;
let activeRecoveryPath: string | null = null;
const verifiedPathCache = new Map<string, { addons: AddonInfo[]; timestamp: number }>();

/**
 * Check if the native local bridge agent is running on 127.0.0.1:24642,
 * or connect directly via Tauri native IPC if inside desktop app.
 */
export async function checkAgentStatus(): Promise<AgentStatus | null> {
  let status: AgentStatus | null = null;

  if (isTauriEnv()) {
    try {
      status = await invoke<AgentStatus>('ping');
    } catch (e) {
      console.warn('Tauri ping error:', e);
    }
  } else {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1200);

      const res = await fetch(`${AGENT_BASE}/api/ping`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        status = (await res.json()) as AgentStatus;
      }
    } catch {
      // Agent is not active or blocked by browser
    }
  }

  if (status) {
    lastAgentMeta = {
      version: status.version,
      mode: status.mode,
      maxBodyBytes: status.maxBodyBytes,
      supportsRawInstallZip: status.supportsRawInstallZip,
    };
  }

  // Restore and verify recently used custom path if available
  if (status && typeof window !== 'undefined') {
    let lastAgentPath: string | null = null;
    try {
      lastAgentPath = localStorage.getItem('wow_addon_last_agent_path');
    } catch (storageErr) {
      console.warn('读取助手路径失败:', storageErr);
    }

    if (lastAgentPath) {
      const normalizedPath = lastAgentPath.toLowerCase();
      const alreadyHas = status.installations.some(
        (inst) => inst.addonsPath.toLowerCase() === normalizedPath
      );
      if (!alreadyHas) {
        const cached = verifiedPathCache.get(normalizedPath);
        if (cached && Date.now() - cached.timestamp < 60000 && Array.isArray(cached.addons)) {
          const { flavor, label } = inferFlavorAndLabel(lastAgentPath);
          status.installations.unshift({
            name: `${label} (${flavor})`,
            flavor,
            addonsPath: lastAgentPath,
            gameRoot: lastAgentPath.split(/_[a-z0-9_]+_/i)[0] || lastAgentPath,
            isRunning: false,
          });
        } else {
          try {
            if (!activeRecoveryPromise || activeRecoveryPath !== lastAgentPath) {
              activeRecoveryPath = lastAgentPath;
              activeRecoveryPromise = agentScanAddons(lastAgentPath)
                .then((scanned) => {
                  if (Array.isArray(scanned)) {
                    verifiedPathCache.set(normalizedPath, {
                      addons: scanned,
                      timestamp: Date.now(),
                    });
                  }
                  return scanned;
                })
                .finally(() => {
                  activeRecoveryPromise = null;
                  activeRecoveryPath = null;
                });
            }

            const timeoutPromise = new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('recovery scan timeout')), 1500)
            );
            const addons = await Promise.race([activeRecoveryPromise, timeoutPromise]);

            if (Array.isArray(addons)) {
              const { flavor, label } = inferFlavorAndLabel(lastAgentPath);
              status.installations.unshift({
                name: `${label} (${flavor})`,
                flavor,
                addonsPath: lastAgentPath,
                gameRoot: lastAgentPath.split(/_[a-z0-9_]+_/i)[0] || lastAgentPath,
                isRunning: false,
              });
            }
          } catch {
            // ignore scan error or timeout for obsolete saved path; keep successful ping status
          }
        }
      }
    }
  }

  return status;
}

/**
 * Open native OS directory picker dialog via agent or Tauri IPC
 */
export async function agentPickFolder(): Promise<string | null> {
  if (isTauriEnv()) {
    try {
      const res = await invoke<{ success: boolean; path?: string; cancelled?: boolean }>('pick_folder');
      if (res.success && res.path) {
        return res.path;
      }
      return null;
    } catch (e) {
      console.error('Tauri pick_folder failed:', e);
      throw new Error('选择目录失败');
    }
  }

  const res = await fetch(`${AGENT_BASE}/api/pick-folder`, { method: 'POST' });
  if (!res.ok) throw new Error('本地助手选择目录失败');
  const data = await res.json();
  if (data.success && data.path) {
    return data.path;
  }
  return null;
}

/**
 * Scan addons inside folder via native agent or Tauri IPC
 */
export async function agentScanAddons(addonsPath: string): Promise<AddonInfo[]> {
  if (isTauriEnv()) {
    try {
      const res = await invoke<{ path: string; addons: AddonInfo[] }>('scan_addons', {
        path: addonsPath,
      });
      return res.addons || [];
    } catch (e) {
      throw new Error(String(e) || '扫描目录失败');
    }
  }

  const res = await fetch(`${AGENT_BASE}/api/addons?path=${encodeURIComponent(addonsPath)}`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '本地助手扫描目录失败');
  }
  const data = await res.json();
  return (data.addons || []) as AddonInfo[];
}

/**
 * Delete an addon folder via agent or Tauri IPC
 */
export async function agentDeleteAddon(addonsPath: string, folderName: string): Promise<void> {
  if (isTauriEnv()) {
    try {
      await invoke<{ success: boolean }>('delete_addon', {
        addonsPath,
        folderName,
      });
      return;
    } catch (e) {
      throw new Error(String(e) || '删除插件失败');
    }
  }

  const res = await fetch(`${AGENT_BASE}/api/delete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ addonsPath, folderName }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '本地助手删除插件失败');
  }
}

export interface AgentInstallZipOptions {
  onBatchProgress?: (currentBatch: number, totalBatches: number, batchBytes: number) => void;
  maxBatchBytes?: number;
  maxSingleRequestBytes?: number;
}

async function probeAgentPingMeta(
  timeoutMs = 1200
): Promise<{ version?: string; mode?: string; maxBodyBytes?: number; supportsRawInstallZip?: boolean } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${AGENT_BASE}/api/ping`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<AgentStatus>;
    if (data?.version) {
      lastAgentMeta = {
        version: data.version,
        mode: data.mode,
        maxBodyBytes: data.maxBodyBytes,
        supportsRawInstallZip:
          data.supportsRawInstallZip ?? lastAgentMeta?.supportsRawInstallZip,
      };
    }
    return data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const inProcessInstallLocks = new Map<string, Promise<void>>();

function normalizeInstallLockPath(addonsPath: string): string {
  return addonsPath.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

async function withInProcessLock<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
  const previous = inProcessInstallLocks.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  inProcessInstallLocks.set(lockKey, chained);

  await previous;
  try {
    return await task();
  } finally {
    release();
    if (inProcessInstallLocks.get(lockKey) === chained) {
      inProcessInstallLocks.delete(lockKey);
    }
  }
}

/**
 * 针对目标 AddOns 目录加排他锁，确保分批安装的多轮请求在多标签页/多窗口间也不交错。
 * 优先使用浏览器原生的 Web Locks API（异常或页面关闭时自动释放），不可用时回退进程内串行锁。
 */
async function withAddonsInstallLock<T>(addonsPath: string, task: () => Promise<T>): Promise<T> {
  const lockKey = `wow-addon-install:${normalizeInstallLockPath(addonsPath)}`;
  if (typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function') {
    return navigator.locks.request(lockKey, { mode: 'exclusive' }, () => task());
  }
  return withInProcessLock(lockKey, task);
}

async function isAgentBridgeReachable(timeoutMs = 1200): Promise<boolean> {
  return (await probeAgentPingMeta(timeoutMs)) !== null;
}

class BridgeNetworkError extends Error {
  rawMessage: string;

  constructor(rawMessage: string) {
    super(rawMessage);
    this.name = 'BridgeNetworkError';
    this.rawMessage = rawMessage;
  }
}

function toError(err: unknown, fallback: string): Error {
  if (err instanceof Error) return err;
  const msg = typeof err === 'string' ? err.trim() : String(err || '').trim();
  return new Error(msg || fallback);
}

async function toUint8Array(zipData: Blob | ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  if (zipData instanceof Uint8Array) return zipData;
  if (zipData instanceof ArrayBuffer) return new Uint8Array(zipData);
  return new Uint8Array(await zipData.arrayBuffer());
}

function toZipBlob(zipData: Blob | ArrayBuffer | Uint8Array): Blob {
  if (zipData instanceof Blob) return zipData;
  if (zipData instanceof ArrayBuffer) return new Blob([zipData], { type: 'application/zip' });
  return new Blob([new Uint8Array(zipData)], { type: 'application/zip' });
}

function uint8ArrayToNumberArray(bytes: Uint8Array): number[] {
  const arr = new Array<number>(bytes.byteLength);
  for (let i = 0; i < bytes.byteLength; i++) {
    arr[i] = bytes[i];
  }
  return arr;
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function invokeTauriJsonInstallZip(
  addonsPath: string,
  batchBytes: Uint8Array
): Promise<number> {
  try {
    const invokeRes = await invoke<{ success: boolean; fileCount: number }>('install_zip', {
      addonsPath,
      zipBytes: uint8ArrayToNumberArray(batchBytes),
    });
    return invokeRes.fileCount || 0;
  } catch (invokeError) {
    throw toError(invokeError, '安装插件失败');
  }
}

async function probeTauriRawIpcSupport(): Promise<boolean> {
  try {
    const supported = await invoke<boolean>('probe_raw_ipc', new Uint8Array([1]));
    return supported === true;
  } catch {
    return false;
  }
}

function createInstallBatchId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `batch-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function invokeTauriRawInstallZip(
  addonsPath: string,
  batchBytes: Uint8Array
): Promise<number> {
  // 创建不篡改调用方引用的 Uint8Array 视图；超过 JSON 批次上限时附带 toJSON 哨兵，
  // 确保一旦 Tauri 自定义协议失败并降级到 postMessage，JSON.stringify 不会将几十 MB 展开成数字数组。
  const payload =
    batchBytes.byteOffset === 0 && batchBytes.byteLength === batchBytes.buffer.byteLength
      ? new Uint8Array(batchBytes.buffer, 0, batchBytes.byteLength)
      : batchBytes.slice();
  if (payload.byteLength > TAURI_JSON_IPC_BATCH_MAX_BYTES) {
    Object.defineProperty(payload, 'toJSON', {
      value: () => ({ __rawIpcDegraded: true }),
      enumerable: false,
      configurable: true,
    });
  }
  try {
    const invokeRes = await invoke<{ success: boolean; fileCount: number }>(
      'install_zip_raw',
      payload,
      {
        headers: {
          'x-addons-path-encoded': encodeURIComponent(addonsPath),
          'x-install-batch-id': createInstallBatchId(),
        },
      }
    );
    return invokeRes.fileCount || 0;
  } catch (invokeError) {
    const err = toError(invokeError, '安装插件失败');
    if (err.message.includes(RAW_IPC_DEGRADED_MARKER)) {
      throw new RawIpcDegradedError(err.message);
    }
    throw err;
  }
}

function resolvePositiveByteLimit(
  value: number | undefined,
  fallback: number,
  cap?: number
): number {
  const effective =
    value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
  return cap !== undefined ? Math.min(effective, cap) : effective;
}

/**
 * 旧版桌面端（无 install_zip_raw）的 JSON IPC 回退发送路径：
 * - 多条目普通批次严格控制在 `batchLimit`（默认 <= 4 MiB）内；
 * - 因不允许重压缩，若单个文件本身处于 `(batchLimit, hardLimit]` 之间，会单独隔离为 1 条目批次并记录告警，绝不与其他条目混装；
 * - 若单个文件超过 `hardLimit`（32 MiB），会在发送任何批次前由 `planZipBatches` 直接抛错拒绝。
 */
async function installZipViaTauriJsonIpc(
  addonsPath: string,
  zipBytes: Uint8Array,
  options: AgentInstallZipOptions = {}
): Promise<number> {
  const batchLimit = resolvePositiveByteLimit(
    options.maxBatchBytes,
    TAURI_JSON_IPC_BATCH_MAX_BYTES,
    TAURI_JSON_IPC_BATCH_MAX_BYTES
  );
  const hardLimit = resolvePositiveByteLimit(
    options.maxSingleRequestBytes,
    TAURI_JSON_IPC_HARD_LIMIT_BYTES,
    TAURI_JSON_IPC_HARD_LIMIT_BYTES
  );

  const plan = planZipBatches(zipBytes, batchLimit, hardLimit);
  if (plan && plan.batches.length > 0) {
    let totalFileCount = 0;
    for (let i = 0; i < plan.batches.length; i++) {
      const batch = plan.batches[i];
      if (batch.estimatedBytes > batchLimit) {
        if (batch.entries.length !== 1) {
          throw new Error(
            `JSON IPC 批次大小 (${batch.estimatedBytes} B) 超出单批上限 (${batchLimit} B)，已中止写入`
          );
        }
        const entryMb = (batch.estimatedBytes / (1024 * 1024)).toFixed(1);
        const limitMb = (batchLimit / (1024 * 1024)).toFixed(1);
        console.warn(
          `[agentService] 不可再拆分的单个条目 "${batch.entries[0].fileName}"（约 ${entryMb} MB）超过 ${limitMb} MB 建议上限，已按单条目独立批次走兼容 IPC 传输`
        );
      }
      if (plan.batches.length > 1) {
        options.onBatchProgress?.(i + 1, plan.batches.length, batch.estimatedBytes);
        await yieldToUi();
      }
      const batchBytes = buildZipBatch(zipBytes, batch);
      totalFileCount += await invokeTauriJsonInstallZip(addonsPath, batchBytes);
    }
    return totalFileCount;
  }

  const effectiveLimit = Math.min(batchLimit, hardLimit);
  if (zipBytes.byteLength <= effectiveLimit) {
    return invokeTauriJsonInstallZip(addonsPath, zipBytes);
  }

  const limitText =
    effectiveLimit >= 1024 * 1024
      ? `${(effectiveLimit / (1024 * 1024)).toFixed(1)} MB`
      : `${effectiveLimit} B`;
  throw new Error(
    `当前安装包无法按 ${limitText} 上限拆分为旧版桌面端兼容小包，请升级至最新版桌面客户端后重试。`
  );
}

async function installZipViaTauriRawIpc(
  addonsPath: string,
  zipBytes: Uint8Array,
  options: AgentInstallZipOptions = {}
): Promise<number> {
  const explicitMaxBatchBytes =
    options.maxBatchBytes !== undefined &&
    Number.isFinite(options.maxBatchBytes) &&
    options.maxBatchBytes > 0
      ? options.maxBatchBytes
      : undefined;
  const maxBatchBytes = explicitMaxBatchBytes ?? DEFAULT_ZIP_BATCH_MAX_BYTES;
  const hardLimit = resolvePositiveByteLimit(
    options.maxSingleRequestBytes,
    CURRENT_AGENT_BODY_LIMIT_BYTES
  );

  if (zipBytes.byteLength > maxBatchBytes || zipBytes.byteLength > hardLimit) {
    const plan = planZipBatches(zipBytes, maxBatchBytes, hardLimit);
    if (plan && plan.batches.length > 0) {
      let totalFileCount = 0;
      let degradedToJsonIpc = false;
      for (let i = 0; i < plan.batches.length; i++) {
        const batch = plan.batches[i];
        const batchBytes = buildZipBatch(zipBytes, batch);
        if (batchBytes.byteLength > hardLimit) {
          throw new Error('当前安装包超过桌面端单次请求硬上限，且无法拆分，无法安装。');
        }
        if (plan.batches.length > 1) {
          options.onBatchProgress?.(i + 1, plan.batches.length, batchBytes.byteLength);
          await yieldToUi();
        }
        if (degradedToJsonIpc) {
          totalFileCount += await installZipViaTauriJsonIpc(addonsPath, batchBytes, options);
          continue;
        }
        try {
          totalFileCount += await invokeTauriRawInstallZip(addonsPath, batchBytes);
        } catch (err) {
          if (err instanceof RawIpcDegradedError) {
            degradedToJsonIpc = true;
            if (i === 0) {
              return installZipViaTauriJsonIpc(addonsPath, zipBytes, options);
            }
            totalFileCount += await installZipViaTauriJsonIpc(addonsPath, batchBytes, options);
            continue;
          }
          throw err;
        }
      }
      return totalFileCount;
    }

    // plan === null（如 ZIP64 或损坏压缩包，无法按条目规划）
    if (zipBytes.byteLength > hardLimit) {
      throw new Error('当前安装包超过桌面端单次请求硬上限，且无法拆分，无法安装。');
    }
    if (explicitMaxBatchBytes !== undefined && zipBytes.byteLength > explicitMaxBatchBytes) {
      throw new Error('当前安装包超过显式配置的批次上限，且无法拆分，无法安装。');
    }
  }

  try {
    return await invokeTauriRawInstallZip(addonsPath, zipBytes);
  } catch (err) {
    if (err instanceof RawIpcDegradedError) {
      return installZipViaTauriJsonIpc(addonsPath, zipBytes, options);
    }
    throw err;
  }
}

async function formatBridgeNetworkError(error: BridgeNetworkError): Promise<Error> {
  // 区分“本地助手根本没连上”与“传到一半被对端重置（例如旧版助手超限）”
  const reachable = await isAgentBridgeReachable();
  if (!reachable) {
    return new Error(
      '无法连接到本地助手 (127.0.0.1:24642)，请确认本地助手或桌面客户端仍在运行后重试。'
    );
  }
  const rawMsg = error.rawMessage;
  return new Error(
    `上传安装包到本地助手时连接中断（可能是安装包超过旧版助手单次上限或被安全软件拦截），请重试或升级至最新版桌面客户端${rawMsg ? `：${rawMsg}` : ''}`
  );
}

async function postZipToAgent(
  addonsPath: string,
  zipBlob: Blob,
  isAsciiOnly: boolean
): Promise<number> {
  const encodedPath = encodeURIComponent(addonsPath);
  const headers: Record<string, string> = {
    'Content-Type': 'application/zip',
  };
  // Send raw unencoded path in header only when ASCII-safe, ensuring backwards compatibility
  // with older agents without triggering browser ISO-8859-1 header errors on Chinese paths
  if (isAsciiOnly) {
    headers['X-Addons-Path'] = addonsPath;
  }

  // 只有 fetch 本身失败（bridge 没起来 / 网络层错误）才允许上层回退到 IPC。
  // 服务端已经给出业务错误（比如解压失败）时再走一次 invoke 只会重复安装、
  // 并用 IPC 的错误信息盖掉真正的原因。
  let res: Response;
  try {
    res = await fetch(`${AGENT_BASE}/api/install-zip?path=${encodedPath}`, {
      method: 'POST',
      headers,
      body: zipBlob,
    });
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error || '');
    throw new BridgeNetworkError(rawMsg);
  }

  if (!res.ok) {
    if (res.status === 413) {
      throw new Error(
        '安装包超过了本地客户端的单次请求上限（新版 256 MB，旧版 200 MB）：请更新客户端，或改用体积更小的安装包。'
      );
    }
    const err = await res.json().catch(() => ({}));
    if (!isAsciiOnly && (res.status === 400 || res.status === 404)) {
      throw new Error(
        err.error
          ? `${err.error} (如果使用中文等特殊游戏路径，请下载并升级至最新版客户端/助手)`
          : '本地助手安装插件失败，如果游戏路径包含中文，请升级至最新版助手客户端'
      );
    }
    throw new Error(err.error || '本地助手安装插件失败');
  }

  const data = await res.json();
  return data.fileCount || 0;
}

/**
 * Install addon ZIP directly via Tauri IPC (desktop) or local HTTP bridge (browser).
 *
 * 超过 96 MiB 的大包（如 OpenMap v0.8.14 已达 227.4 MiB）会自动零重压缩拆分为多个小包：
 * - 新版桌面端（supportsRawInstallZip）直接走二进制 Raw Tauri IPC（`install_zip_raw`），完全不经过 127.0.0.1:24642；
 * - 旧版桌面端（v1.0.7–v1.0.9）直接走分批兼容 JSON IPC（`install_zip`：普通批次 <= 4 MiB，不可拆单文件放行至 32 MiB 并告警），同样不经过 127.0.0.1:24642，彻底避免本地环回拦截与 HTTP/IPC 并发写竞争；
 * - 浏览器端通过本地助手（127.0.0.1:24642）分批上传，兼容所有历史版本（包括仅支持 200 MiB 上限的旧版）；
 * - 所有 *.toc 文件安排在所有普通文件之后的尾部批次（`.toc` 合计超单批上限时继续拆成多个尾部批次），
 *   且插件主 TOC（`Addon/Addon.toc`）是整包最后一个写入的文件，确保中途失败不提前改写本地版本号。
 */
export async function agentInstallZip(
  addonsPath: string,
  zipData: Blob | ArrayBuffer | Uint8Array,
  options: AgentInstallZipOptions = {}
): Promise<number> {
  return withAddonsInstallLock(addonsPath, async () => {
    const isAsciiOnly = /^[\x20-\x7E]*$/.test(addonsPath);
    const totalSize = zipData instanceof Blob ? zipData.size : zipData.byteLength;

    if (isTauriEnv()) {
      if (!lastAgentMeta) {
        try {
          const status = await invoke<AgentStatus>('ping');
          if (status?.version) {
            lastAgentMeta = {
              version: status.version,
              mode: status.mode,
              maxBodyBytes: status.maxBodyBytes,
              supportsRawInstallZip: status.supportsRawInstallZip,
            };
          }
        } catch {
          // ignore ping failure and continue with legacy JSON IPC
        }
      }

      const zipBytes = await toUint8Array(zipData);
      if (lastAgentMeta?.supportsRawInstallZip === true) {
        const rawTransportOk = await probeTauriRawIpcSupport();
        if (rawTransportOk) {
          return installZipViaTauriRawIpc(addonsPath, zipBytes, options);
        }
      }
      return installZipViaTauriJsonIpc(addonsPath, zipBytes, options);
    }

    const maxBatchBytes = resolvePositiveByteLimit(
      options.maxBatchBytes,
      DEFAULT_ZIP_BATCH_MAX_BYTES
    );
    const validExplicitMaxSingle =
      options.maxSingleRequestBytes !== undefined &&
      Number.isFinite(options.maxSingleRequestBytes) &&
      options.maxSingleRequestBytes > 0
        ? options.maxSingleRequestBytes
        : undefined;
    const knownLimit =
      validExplicitMaxSingle ??
      (lastAgentMeta ? resolveAgentBodyLimitBytes(lastAgentMeta) : undefined);
    const shouldProbeLimit =
      knownLimit === undefined &&
      totalSize > Math.min(maxBatchBytes, LEGACY_AGENT_BODY_LIMIT_BYTES);
    const agentMeta = shouldProbeLimit ? await probeAgentPingMeta() : lastAgentMeta;
    const maxSingleRequestBytes = knownLimit ?? resolveAgentBodyLimitBytes(agentMeta);

    try {
      if (totalSize > maxBatchBytes || totalSize > maxSingleRequestBytes) {
        const zipBytes = await toUint8Array(zipData);
        const plan = planZipBatches(zipBytes, maxBatchBytes, maxSingleRequestBytes);
        if (plan && plan.batches.length > 0) {
          let totalFileCount = 0;
          for (let i = 0; i < plan.batches.length; i++) {
            const batch = plan.batches[i];
            const batchBytes = buildZipBatch(zipBytes, batch);
            if (batchBytes.byteLength > maxSingleRequestBytes) {
              throw new Error(
                '安装包超过了本地客户端的单次请求上限（新版 256 MB，旧版 200 MB）：请更新客户端，或改用体积更小的安装包。'
              );
            }
            if (plan.batches.length > 1) {
              options.onBatchProgress?.(i + 1, plan.batches.length, batch.estimatedBytes);
            }
            const batchBlob = new Blob([batchBytes], { type: 'application/zip' });
            totalFileCount += await postZipToAgent(addonsPath, batchBlob, isAsciiOnly);
          }
          return totalFileCount;
        }
        if (totalSize > maxSingleRequestBytes) {
          throw new Error(
            '当前安装包超过本地助手单次请求上限，且无法安全拆分，请更新客户端或改用体积更小的安装包。'
          );
        }
      }

      return await postZipToAgent(addonsPath, toZipBlob(zipData), isAsciiOnly);
    } catch (err) {
      if (err instanceof BridgeNetworkError) {
        throw await formatBridgeNetworkError(err);
      }
      throw err;
    }
  });
}

/**
 * Open folder in system file explorer (Explorer / Finder)
 */
export async function agentOpenFolder(path: string): Promise<void> {
  if (isTauriEnv()) {
    try {
      await invoke<{ success: boolean }>('open_folder', { path });
      return;
    } catch (e) {
      console.warn('Could not open folder via Tauri:', e);
      return;
    }
  }

  try {
    await fetch(`${AGENT_BASE}/api/open-folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
  } catch (e) {
    console.warn('Could not open folder via agent:', e);
  }
}
