/**
 * 零重压缩 ZIP 分批拆分工具。
 *
 * 背景：OpenMap v0.8.14 体积已达 227.4 MiB，超过旧版桌面端/本地助手（≤ v1.0.8）的
 * 200 MiB 单次请求体上限，直接 POST 会在连接重置时导致浏览器抛出 `Failed to fetch`。
 * 本模块在不解压、不重新压缩的前提下，直接切片 PKZIP Local File Header、原始压缩字节与
 * Central Directory，按批组装成多个独立合法的子 ZIP（默认每批 ≤ 96 MiB），依次传给本地助手解压。
 */

/** 默认单批上限：96 MiB，远低于旧版 200 MiB / 新版 256 MiB 限制，也大幅降低峰值拷贝内存 */
export const DEFAULT_ZIP_BATCH_MAX_BYTES = 96 * 1024 * 1024;
/** 旧版桌面端/本地助手单次请求硬上限（200 MiB） */
export const LEGACY_AGENT_BODY_LIMIT_BYTES = 200 * 1024 * 1024;
/** 新版桌面端/本地助手（v1.0.9+）单次请求硬上限（256 MiB） */
export const CURRENT_AGENT_BODY_LIMIT_BYTES = 256 * 1024 * 1024;

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;

const EOCD_MIN_SIZE = 22;
const MAX_ZIP_COMMENT_BYTES = 0xffff;
const MAX_BATCH_ENTRIES = 0xffff - 1;
const CD_FIXED_SIZE = 46;
const LFH_FIXED_SIZE = 30;
const DATA_DESCRIPTOR_FLAG = 0x08;
const UTF8_FLAG = 0x0800;
const ENCRYPTED_FLAGS_MASK = 0x0001 | 0x0040;
const AES_COMPRESSION_METHOD = 99;
const ZIP64_EXTRA_ID = 0x0001;
const ZIP_SYSTEM_UNIX = 3;
const UNIX_SYMLINK_MODE = 0o120000;
const NTFS_EXTRA_ID = 0x000a;
const EXTENDED_TIMESTAMP_EXTRA_ID = 0x5455;
const UNICODE_PATH_EXTRA_ID = 0x7075;
const UNICODE_COMMENT_EXTRA_ID = 0x6375;
const AES_EXTRA_ID = 0x9901;
const SUPPORTED_COMPRESSION_METHODS = new Set([0, 8]); // STORE & DEFLATE

// 与 Rust zip 2.6.1 `src/cp437.rs` 逐码点一致的高字节映射表（0x80..0xff）
const CP437_HIGH_CODEPOINTS = [
  0x00c7, 0x00fc, 0x00e9, 0x00e2, 0x00e4, 0x00e0, 0x00e5, 0x00e7,
  0x00ea, 0x00eb, 0x00e8, 0x00ef, 0x00ee, 0x00ec, 0x00c4, 0x00c5,
  0x00c9, 0x00e6, 0x00c6, 0x00f4, 0x00f6, 0x00f2, 0x00fb, 0x00f9,
  0x00ff, 0x00d6, 0x00dc, 0x00a2, 0x00a3, 0x00a5, 0x20a7, 0x0192,
  0x00e1, 0x00ed, 0x00f3, 0x00fa, 0x00f1, 0x00d1, 0x00aa, 0x00ba,
  0x00bf, 0x2310, 0x00ac, 0x00bd, 0x00bc, 0x00a1, 0x00ab, 0x00bb,
  0x2591, 0x2592, 0x2593, 0x2502, 0x2524, 0x2561, 0x2562, 0x2556,
  0x2555, 0x2563, 0x2551, 0x2557, 0x255d, 0x255c, 0x255b, 0x2510,
  0x2514, 0x2534, 0x252c, 0x251c, 0x2500, 0x253c, 0x255e, 0x255f,
  0x255a, 0x2554, 0x2569, 0x2566, 0x2560, 0x2550, 0x256c, 0x2567,
  0x2568, 0x2564, 0x2565, 0x2559, 0x2558, 0x2552, 0x2553, 0x256b,
  0x256a, 0x2518, 0x250c, 0x2588, 0x2584, 0x258c, 0x2590, 0x2580,
  0x03b1, 0x00df, 0x0393, 0x03c0, 0x03a3, 0x03c3, 0x00b5, 0x03c4,
  0x03a6, 0x0398, 0x03a9, 0x03b4, 0x221e, 0x03c6, 0x03b5, 0x2229,
  0x2261, 0x00b1, 0x2265, 0x2264, 0x2320, 0x2321, 0x00f7, 0x2248,
  0x00b0, 0x2219, 0x00b7, 0x221a, 0x207f, 0x00b2, 0x25a0, 0x00a0,
];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function decodeCp437(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i];
    out += String.fromCharCode(b < 0x80 ? b : CP437_HIGH_CODEPOINTS[b - 0x80]);
  }
  return out;
}

/**
 * 与 Rust zip 2.6.1 `read.rs` 对齐 `0x6375` 的 CRC-32 输入字节：
 * 解压器先按 UTF-8（有损）或 CP437 解码 `file_comment`，再对解码后字符串的 UTF-8 字节校验 CRC-32。
 */
function encodeZipCommentBytesForRustZip(
  rawCommentBytes: Uint8Array,
  isUtf8: boolean,
  lossyUtf8Decoder: TextDecoder,
  utf8Encoder: TextEncoder
): Uint8Array {
  if (isUtf8) {
    return utf8Encoder.encode(lossyUtf8Decoder.decode(rawCommentBytes));
  }
  for (let i = 0; i < rawCommentBytes.byteLength; i++) {
    if (rawCommentBytes[i] >= 0x80) {
      return utf8Encoder.encode(decodeCp437(rawCommentBytes));
    }
  }
  return rawCommentBytes;
}

function hasSplittableZip64CdExtra(
  extraBytes: Uint8Array,
  uncompressedSize: number,
  compressedSize: number,
  localHeaderOffset: number
): boolean {
  const view = new DataView(extraBytes.buffer, extraBytes.byteOffset, extraBytes.byteLength);
  let offset = 0;
  while (offset + 4 <= extraBytes.byteLength) {
    const headerId = view.getUint16(offset, true);
    const dataSize = view.getUint16(offset + 2, true);
    if (offset + 4 + dataSize > extraBytes.byteLength) {
      if (headerId === ZIP64_EXTRA_ID) {
        return false;
      }
      break;
    }
    // zip 2.6.1 `read.rs` 在 0x0001 dataSize >= 24 时会强制用 64 位字段覆盖固定字段
    if (headerId === ZIP64_EXTRA_ID && dataSize >= 24) {
      const uncompLo = view.getUint32(offset + 4, true);
      const uncompHi = view.getUint32(offset + 8, true);
      const compLo = view.getUint32(offset + 12, true);
      const compHi = view.getUint32(offset + 16, true);
      const offLo = view.getUint32(offset + 20, true);
      const offHi = view.getUint32(offset + 24, true);
      if (
        uncompHi !== 0 ||
        compHi !== 0 ||
        offHi !== 0 ||
        uncompLo !== uncompressedSize ||
        compLo !== compressedSize ||
        offLo !== localHeaderOffset
      ) {
        return false;
      }
    }
    offset += 4 + dataSize;
  }
  return true;
}

interface UnicodePathInspection {
  effectiveName: string | null;
  allNames: string[];
  invalidReason: string | null;
}

function inspectUnicodeExtraFields(
  extraBytes: Uint8Array,
  rawNameBytes: Uint8Array,
  rawCommentBytes: Uint8Array | null,
  strictUtf8Decoder: TextDecoder
): UnicodePathInspection {
  let effectiveName: string | null = null;
  const allNames: string[] = [];
  let invalidReason: string | null = null;
  const recordInvalid = (reason: string) => {
    if (invalidReason === null) {
      invalidReason = reason;
    }
  };

  const view = new DataView(extraBytes.buffer, extraBytes.byteOffset, extraBytes.byteLength);
  const isCentralDirectory = rawCommentBytes !== null;
  let offset = 0;
  let pathFieldCount = 0;
  let commentFieldCount = 0;
  while (offset + 4 <= extraBytes.byteLength) {
    const headerId = view.getUint16(offset, true);
    const dataSize = view.getUint16(offset + 2, true);
    const isPath = headerId === UNICODE_PATH_EXTRA_ID;
    const isComment = headerId === UNICODE_COMMENT_EXTRA_ID && isCentralDirectory;
    const fieldLabel = isPath
      ? 'Info-ZIP Unicode Path (0x7075)'
      : 'Info-ZIP Unicode Comment (0x6375)';

    if (offset + 4 + dataSize > extraBytes.byteLength) {
      if (isPath || isComment) {
        recordInvalid(`${fieldLabel} 扩展字段被截断`);
      } else if (isCentralDirectory && headerId === EXTENDED_TIMESTAMP_EXTRA_ID) {
        recordInvalid('Extended Timestamp (0x5455) 扩展字段被截断');
      } else if (isCentralDirectory && headerId === NTFS_EXTRA_ID) {
        recordInvalid('NTFS (0x000a) 扩展字段被截断');
      } else if (isCentralDirectory && headerId === AES_EXTRA_ID) {
        recordInvalid('AES (0x9901) 加密扩展字段不受支持');
      }
      break;
    }

    if (isPath || isComment) {
      const seenCount = isPath ? ++pathFieldCount : ++commentFieldCount;
      if (seenCount > 1) {
        recordInvalid(`${fieldLabel} 扩展字段重复出现`);
      } else if (dataSize < 5) {
        recordInvalid(`${fieldLabel} 扩展字段长度异常`);
      } else {
        const version = extraBytes[offset + 4];
        const expectedCrc = view.getUint32(offset + 5, true);
        const targetRawBytes = isPath ? rawNameBytes : rawCommentBytes!;
        if (version !== 1) {
          recordInvalid(`${fieldLabel} 扩展字段版本不受支持 (${version})`);
        } else if (expectedCrc !== computeCrc32(targetRawBytes)) {
          recordInvalid(`${fieldLabel} 扩展字段 CRC 校验失败`);
        } else {
          try {
            const decoded = strictUtf8Decoder.decode(
              extraBytes.subarray(offset + 9, offset + 4 + dataSize)
            );
            if (isPath) {
              allNames.push(decoded);
              effectiveName = decoded;
            }
          } catch {
            recordInvalid(`${fieldLabel} 扩展字段包含无效 UTF-8`);
          }
        }
      }
    } else if (isCentralDirectory && headerId === EXTENDED_TIMESTAMP_EXTRA_ID) {
      if (dataSize < 1) {
        recordInvalid('Extended Timestamp (0x5455) 扩展字段长度异常');
      } else {
        const tsFlags = extraBytes[offset + 4];
        let setBits = 0;
        for (let b = tsFlags; b !== 0; b &= b - 1) {
          setBits++;
        }
        if (dataSize !== 5 && dataSize !== 1 + 4 * setBits) {
          recordInvalid('Extended Timestamp (0x5455) 扩展字段长度与标志位不匹配');
        } else if ((tsFlags & 0xf8) !== 0) {
          recordInvalid('Extended Timestamp (0x5455) 扩展字段包含不支持的时间戳标志位');
        }
      }
    } else if (isCentralDirectory && headerId === NTFS_EXTRA_ID) {
      if (dataSize !== 32) {
        recordInvalid('NTFS (0x000a) 扩展字段长度不受支持');
      } else {
        const tag = view.getUint16(offset + 8, true);
        const attrSize = view.getUint16(offset + 10, true);
        if (tag !== 0x0001 || attrSize !== 24) {
          recordInvalid('NTFS (0x000a) 扩展字段属性格式不受支持');
        }
      }
    } else if (isCentralDirectory && headerId === AES_EXTRA_ID) {
      recordInvalid('AES (0x9901) 加密扩展字段不受支持');
    }
    offset += 4 + dataSize;
  }
  return { effectiveName, allNames, invalidReason };
}

function normalizeSafeZipEntryPath(fileName: string): string | null {
  if (!fileName || fileName.includes('\0')) return null;
  if (fileName.startsWith('/') || fileName.startsWith('\\')) return null;
  if (/^[A-Za-z]:/.test(fileName)) return null;
  const segments = fileName.split(/[\\/]/);
  const stack: string[] = [];
  for (const seg of segments) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(seg);
  }
  return stack.join('/');
}

function isTocEntryPath(normalizedPath: string): boolean {
  if (!normalizedPath) return false;
  // 兼容 Windows Win32 路径规范化：落盘时会剥离末尾空格与句点（如 "Addon/Addon.toc " -> "Addon/Addon.toc"）
  const winNormalized = normalizedPath.replace(/[ .]+$/, '');
  return /\.toc$/i.test(winNormalized);
}

function canonicalEntryPathKey(normalizedPath: string): string {
  return normalizedPath
    .split('/')
    .map((seg) => seg.replace(/[ .]+$/, '').toLowerCase())
    .join('/');
}

/**
 * 判断是否为插件主 TOC（`Addon/Addon.toc`），即承载 `## Version` 的那一份。
 *
 * 主 TOC 是版本号的唯一来源，必须排在整包最末尾写入：分批安装中途失败时，
 * 本地扫描到的版本号仍停留在旧版本，不会出现「新版本号 + 半套旧文件」。
 * 根目录下的 `Addon.toc` 也视为主 TOC。
 */
function isMainTocEntryPath(fileName: string): boolean {
  const normalized = normalizeSafeZipEntryPath(fileName);
  if (!normalized) return false;
  const segments = canonicalEntryPathKey(normalized).split('/');
  const base = segments[segments.length - 1];
  if (!base.toLowerCase().endsWith('.toc')) return false;
  const stem = base.slice(0, -'.toc'.length);
  if (segments.length < 2) return true;
  return stem === segments[segments.length - 2];
}

function zipEntryPathDepth(fileName: string): number {
  const normalized = normalizeSafeZipEntryPath(fileName);
  if (!normalized) return 0;
  return normalized.split('/').length;
}

export interface ZipEntrySlice {
  fileName: string;
  isToc: boolean;
  localHeaderOffset: number;
  lfhSize: number;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  flags: number;
  cdOffset: number;
  cdSize: number;
}

export interface ZipBatchPlan {
  entries: ZipEntrySlice[];
  estimatedBytes: number;
}

export interface ZipSplitPlan {
  batches: ZipBatchPlan[];
  totalEntries: number;
}

function getEntryBatchBytes(entry: ZipEntrySlice): number {
  return entry.lfhSize + entry.compressedSize + entry.cdSize;
}

function findEocdOffset(zipBytes: Uint8Array, view: DataView): number {
  const len = zipBytes.byteLength;
  if (len < EOCD_MIN_SIZE) return -1;
  const minOffset = Math.max(0, len - EOCD_MIN_SIZE - MAX_ZIP_COMMENT_BYTES);
  for (let pos = len - EOCD_MIN_SIZE; pos >= minOffset; pos--) {
    if (view.getUint32(pos, true) !== EOCD_SIGNATURE) continue;
    const commentLen = view.getUint16(pos + 20, true);
    if (pos + EOCD_MIN_SIZE + commentLen === len) {
      return pos;
    }
  }
  return -1;
}

/**
 * 解析标准 PKZIP 并规划按批拆分的方案。
 *
 * - 所有 `*.toc` 文件统一安排在所有普通文件之后（尾部连续批次），确保只有全部数据文件
 *   成功解压写入后才更新本地版本号，避免中途中断留下「新版本号 + 半套旧文件」。
 * - 尾部 `.toc` 组本身超过单批上限时（例如 Questie 的 QuestieDB_Forever.toc 与
 *   QuestieDB_Camelot.toc 各占 7.7 MiB，合计 15.4 MiB，远超旧版 JSON IPC 的 4 MiB），
 *   按条目顺序继续切成多个尾部批次，而不是直接中止安装；同类目录的主 TOC
 *   （`Addon/Addon.toc`）排在 `.toc` 组的最末尾，是整包最后一个写入的文件。
 * - 若提供了 `maxSingleBatchBytes`（如目标助手单请求硬上限 200 MiB / 256 MiB），
 *   当单个条目加上 EOCD 已超过该硬上限时在上传任何批次前直接抛错，避免前序批次写入后才失败。
 * - 多分卷、ZIP64、空包或结构异常时返回 `null`，由调用方安全回退单包上传。
 */
export function planZipBatches(
  zipBytes: Uint8Array,
  maxBatchBytes: number = DEFAULT_ZIP_BATCH_MAX_BYTES,
  maxSingleBatchBytes?: number
): ZipSplitPlan | null {
  if (!(zipBytes instanceof Uint8Array) || zipBytes.byteLength < EOCD_MIN_SIZE) {
    return null;
  }
  if (!Number.isFinite(maxBatchBytes) || maxBatchBytes <= EOCD_MIN_SIZE) {
    return null;
  }

  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const eocdPos = findEocdOffset(zipBytes, view);
  if (eocdPos < 0) return null;

  // 若前面紧邻 ZIP64 EOCD Locator，则按 ZIP64 拒绝拆分，交由原路径处理
  if (eocdPos >= 20 && view.getUint32(eocdPos - 20, true) === ZIP64_EOCD_LOCATOR_SIGNATURE) {
    return null;
  }

  const diskNumber = view.getUint16(eocdPos + 4, true);
  const cdStartDisk = view.getUint16(eocdPos + 6, true);
  const diskEntries = view.getUint16(eocdPos + 8, true);
  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);

  if (diskNumber !== 0 || cdStartDisk !== 0 || diskEntries !== totalEntries) {
    return null;
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return null;
  }
  if (totalEntries === 0 || cdSize === 0 || cdOffset + cdSize > eocdPos) {
    return null;
  }

  const cdEnd = cdOffset + cdSize;
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const utf8Encoder = new TextEncoder();
  const regularEntries: ZipEntrySlice[] = [];
  const tocEntries: ZipEntrySlice[] = [];
  let firstEncryptedFileName: string | null = null;
  let firstUnsupportedMethod: { fileName: string; method: number } | null = null;
  let firstInvalidExtra: { fileName: string; reason: string } | null = null;
  let firstUnsafePath: string | null = null;
  const seenPathKeys = new Map<string, boolean>();
  let hasDuplicateEntryPath = false;
  let hasSymlinkEntry = false;

  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + CD_FIXED_SIZE > cdEnd) return null;
    if (view.getUint32(cursor, true) !== CD_SIGNATURE) return null;

    const versionMadeBy = view.getUint16(cursor + 4, true);
    const flags = view.getUint16(cursor + 8, true);
    const crc32 = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const externalAttrs = view.getUint32(cursor + 38, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    if (
      (versionMadeBy >>> 8) === ZIP_SYSTEM_UNIX &&
      ((externalAttrs >>> 16) & UNIX_SYMLINK_MODE) === UNIX_SYMLINK_MODE
    ) {
      hasSymlinkEntry = true;
    }

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      return null;
    }

    const entryCdSize = CD_FIXED_SIZE + nameLen + extraLen + commentLen;
    if (cursor + entryCdSize > cdEnd) return null;

    if (localHeaderOffset + LFH_FIXED_SIZE > eocdPos) return null;
    if (view.getUint32(localHeaderOffset, true) !== LFH_SIGNATURE) return null;

    const lfhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const lfhSize = LFH_FIXED_SIZE + lfhNameLen + lfhExtraLen;
    const dataEnd = localHeaderOffset + lfhSize + compressedSize;

    // 数据区不能越界或侵入 Central Directory / EOCD
    if (dataEnd > eocdPos || (dataEnd > cdOffset && localHeaderOffset < cdEnd)) {
      return null;
    }

    const cdRawNameBytes = zipBytes.subarray(
      cursor + CD_FIXED_SIZE,
      cursor + CD_FIXED_SIZE + nameLen
    );
    const cdExtraBytes = zipBytes.subarray(
      cursor + CD_FIXED_SIZE + nameLen,
      cursor + CD_FIXED_SIZE + nameLen + extraLen
    );
    const cdRawCommentBytes = zipBytes.subarray(
      cursor + CD_FIXED_SIZE + nameLen + extraLen,
      cursor + entryCdSize
    );
    if (!hasSplittableZip64CdExtra(cdExtraBytes, uncompressedSize, compressedSize, localHeaderOffset)) {
      return null;
    }
    const lfhRawNameBytes = zipBytes.subarray(
      localHeaderOffset + LFH_FIXED_SIZE,
      localHeaderOffset + LFH_FIXED_SIZE + lfhNameLen
    );
    const lfhExtraBytes = zipBytes.subarray(
      localHeaderOffset + LFH_FIXED_SIZE + lfhNameLen,
      localHeaderOffset + LFH_FIXED_SIZE + lfhNameLen + lfhExtraLen
    );

    const cdMethod = view.getUint16(cursor + 10, true);
    const lfhFlags = view.getUint16(localHeaderOffset + 6, true);
    const lfhMethod = view.getUint16(localHeaderOffset + 8, true);

    const rawFileName =
      (flags & UTF8_FLAG) !== 0
        ? decoder.decode(cdRawNameBytes)
        : decodeCp437(cdRawNameBytes);
    const cdCommentCrcBytes = encodeZipCommentBytesForRustZip(
      cdRawCommentBytes,
      (flags & UTF8_FLAG) !== 0,
      decoder,
      utf8Encoder
    );
    const cdUnicode = inspectUnicodeExtraFields(
      cdExtraBytes,
      cdRawNameBytes,
      cdCommentCrcBytes,
      strictUtf8Decoder
    );
    const lfhRawName =
      (lfhFlags & UTF8_FLAG) !== 0
        ? decoder.decode(lfhRawNameBytes)
        : decodeCp437(lfhRawNameBytes);
    const lfhUnicode = inspectUnicodeExtraFields(
      lfhExtraBytes,
      lfhRawNameBytes,
      null,
      strictUtf8Decoder
    );
    const fileName = cdUnicode.effectiveName ?? rawFileName;

    if (
      firstEncryptedFileName === null &&
      (((flags | lfhFlags) & ENCRYPTED_FLAGS_MASK) !== 0 ||
        cdMethod === AES_COMPRESSION_METHOD ||
        lfhMethod === AES_COMPRESSION_METHOD)
    ) {
      firstEncryptedFileName = fileName;
    }
    if (
      firstUnsupportedMethod === null &&
      (!SUPPORTED_COMPRESSION_METHODS.has(cdMethod) ||
        !SUPPORTED_COMPRESSION_METHODS.has(lfhMethod) ||
        cdMethod !== lfhMethod)
    ) {
      firstUnsupportedMethod = { fileName, method: cdMethod };
    }
    const extraReason = cdUnicode.invalidReason ?? lfhUnicode.invalidReason;
    if (firstInvalidExtra === null && extraReason !== null) {
      firstInvalidExtra = { fileName, reason: extraReason };
    }
    if (firstUnsafePath === null) {
      const candidates = [
        rawFileName,
        lfhRawName,
        ...cdUnicode.allNames,
        ...lfhUnicode.allNames,
      ];
      for (const candidate of candidates) {
        if (normalizeSafeZipEntryPath(candidate) === null) {
          firstUnsafePath = candidate;
          break;
        }
      }
    }

    const normalizedFileName = normalizeSafeZipEntryPath(fileName) ?? '';
    if (normalizedFileName) {
      const pathKey = canonicalEntryPathKey(normalizedFileName);
      const isDir = /[\\/]$/.test(fileName);
      const prevIsDir = seenPathKeys.get(pathKey);
      if (prevIsDir !== undefined) {
        if (!(prevIsDir && isDir)) {
          hasDuplicateEntryPath = true;
        }
      } else {
        seenPathKeys.set(pathKey, isDir);
      }
    }
    const slice: ZipEntrySlice = {
      fileName,
      isToc: isTocEntryPath(normalizedFileName),
      localHeaderOffset,
      lfhSize,
      compressedSize,
      uncompressedSize,
      crc32,
      flags,
      cdOffset: cursor,
      cdSize: entryCdSize,
    };

    if (slice.isToc) {
      tocEntries.push(slice);
    } else {
      regularEntries.push(slice);
    }
    cursor += entryCdSize;
  }

  if (cursor !== cdEnd) {
    return null;
  }

  if (firstEncryptedFileName !== null) {
    throw new Error(
      `安装包包含加密条目 "${firstEncryptedFileName}"，不支持安装需要密码的 ZIP 压缩包。`
    );
  }
  if (firstUnsupportedMethod !== null) {
    throw new Error(
      `安装包条目 "${firstUnsupportedMethod.fileName}" 使用了不支持的压缩方式 (${firstUnsupportedMethod.method})，无法安装。`
    );
  }
  if (firstInvalidExtra !== null) {
    throw new Error(
      `安装包条目 "${firstInvalidExtra.fileName}" 的扩展字段异常：${firstInvalidExtra.reason}，已中止安装。`
    );
  }
  if (firstUnsafePath !== null) {
    throw new Error(
      `安装包包含不安全的相对路径 "${firstUnsafePath}"，已中止安装。`
    );
  }
  if (hasDuplicateEntryPath || hasSymlinkEntry) {
    return null;
  }

  const hasHardLimit =
    maxSingleBatchBytes !== undefined &&
    Number.isFinite(maxSingleBatchBytes) &&
    maxSingleBatchBytes > 0;
  if (hasHardLimit) {
    for (const entry of [...regularEntries, ...tocEntries]) {
      const singleBatchBytes = EOCD_MIN_SIZE + getEntryBatchBytes(entry);
      if (singleBatchBytes > maxSingleBatchBytes) {
        const entryMb = (singleBatchBytes / (1024 * 1024)).toFixed(1);
        const limitMb = Math.round(maxSingleBatchBytes / (1024 * 1024));
        throw new Error(
          `单个文件 "${entry.fileName}"（约 ${entryMb} MB）超过了当前本地助手的单次请求上限（${limitMb} MB），无法分批上传，请升级至最新版桌面客户端后重试。`
        );
      }
    }
  }

  const effectiveMaxBatchBytes = hasHardLimit
    ? Math.min(maxBatchBytes, maxSingleBatchBytes)
    : maxBatchBytes;

  const batches: ZipBatchPlan[] = [];
  const appendEntries = (entries: ZipEntrySlice[], tryReuseLastBatch: boolean) => {
    let currentEntries: ZipEntrySlice[] = [];
    let currentBytes = EOCD_MIN_SIZE;

    if (tryReuseLastBatch && batches.length > 0) {
      const last = batches.pop()!;
      currentEntries = last.entries;
      currentBytes = last.estimatedBytes;
    }

    for (const entry of entries) {
      const entryBytes = getEntryBatchBytes(entry);
      const wouldExceedSize = currentBytes + entryBytes > effectiveMaxBatchBytes;
      const wouldExceedCount = currentEntries.length >= MAX_BATCH_ENTRIES;
      if (currentEntries.length > 0 && (wouldExceedSize || wouldExceedCount)) {
        batches.push({ entries: currentEntries, estimatedBytes: currentBytes });
        currentEntries = [];
        currentBytes = EOCD_MIN_SIZE;
      }
      currentEntries.push(entry);
      currentBytes += entryBytes;
    }

    if (currentEntries.length > 0) {
      batches.push({ entries: currentEntries, estimatedBytes: currentBytes });
    }
  };

  appendEntries(regularEntries, false);
  if (tocEntries.length > 0) {
    // 主 TOC（`Addon/Addon.toc`，承载 `## Version`）排在 `.toc` 组最末尾：这样即使 `.toc`
    // 组本身需要拆成多个尾部批次，插件版本号仍是整包最后一个写入的文件。嵌套库里的同名
    // 主 TOC（如 `Addon/Libs/LibStub/LibStub.toc`）按路径深度倒序，让最外层插件 TOC 收尾。
    const mainTocEntries: ZipEntrySlice[] = [];
    const secondaryTocEntries: ZipEntrySlice[] = [];
    for (const entry of tocEntries) {
      if (isMainTocEntryPath(entry.fileName)) {
        mainTocEntries.push(entry);
      } else {
        secondaryTocEntries.push(entry);
      }
    }
    mainTocEntries.sort(
      (a, b) => zipEntryPathDepth(b.fileName) - zipEntryPathDepth(a.fileName)
    );
    const orderedTocEntries = [...secondaryTocEntries, ...mainTocEntries];

    const tocTotalBytes = orderedTocEntries.reduce(
      (sum, entry) => sum + getEntryBatchBytes(entry),
      0
    );
    const lastBatch = batches[batches.length - 1];
    const canShareLastBatch =
      lastBatch !== undefined &&
      lastBatch.estimatedBytes + tocTotalBytes <= effectiveMaxBatchBytes &&
      lastBatch.entries.length + orderedTocEntries.length <= MAX_BATCH_ENTRIES;
    // `.toc` 组合超单批上限时不再中止安装：普通批次全部发完后，继续切成若干尾部批次。
    // 例如 Questie 的 QuestieDB_Forever.toc + QuestieDB_Camelot.toc 共 15.4 MiB，
    // 远超旧版 JSON IPC 的 4 MiB，此前会直接抛「无法放入同一末批」而更新失败。
    appendEntries(orderedTocEntries, canShareLastBatch);
  }

  if (batches.length === 0) return null;
  return { batches, totalEntries };
}

/**
 * 按批次计划零重压缩生成单个合法 ZIP 字节数组。
 *
 * 显式分配独立的 `ArrayBuffer`，确保返回的 `Uint8Array<ArrayBuffer>` 可直接用于 `new Blob([bytes])`。
 */
export function buildZipBatch(zipBytes: Uint8Array, batch: ZipBatchPlan): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(batch.estimatedBytes));
  const outView = new DataView(out.buffer);
  const newLocalOffsets: number[] = new Array(batch.entries.length);

  let writePos = 0;
  for (let i = 0; i < batch.entries.length; i++) {
    const entry = batch.entries[i];
    const span = entry.lfhSize + entry.compressedSize;
    newLocalOffsets[i] = writePos;
    out.set(zipBytes.subarray(entry.localHeaderOffset, entry.localHeaderOffset + span), writePos);

    // 若原条目启用了 bit 3 (Data Descriptor)，但输出子包不追加 Data Descriptor，
    // 必须清除 LFH 的 bit 3 并将 CD 中的 crc32/压缩长度/解压长度补写回 LFH。
    if ((entry.flags & DATA_DESCRIPTOR_FLAG) !== 0) {
      const lfhFlags = outView.getUint16(writePos + 6, true) & ~DATA_DESCRIPTOR_FLAG;
      outView.setUint16(writePos + 6, lfhFlags, true);
      outView.setUint32(writePos + 14, entry.crc32, true);
      outView.setUint32(writePos + 18, entry.compressedSize, true);
      outView.setUint32(writePos + 22, entry.uncompressedSize, true);
    }

    writePos += span;
  }

  const cdOffset = writePos;
  for (let i = 0; i < batch.entries.length; i++) {
    const entry = batch.entries[i];
    out.set(zipBytes.subarray(entry.cdOffset, entry.cdOffset + entry.cdSize), writePos);

    if ((entry.flags & DATA_DESCRIPTOR_FLAG) !== 0) {
      const cdFlags = outView.getUint16(writePos + 8, true) & ~DATA_DESCRIPTOR_FLAG;
      outView.setUint16(writePos + 8, cdFlags, true);
    }
    outView.setUint32(writePos + 42, newLocalOffsets[i], true);

    const nameLen = outView.getUint16(writePos + 28, true);
    const extraLen = outView.getUint16(writePos + 30, true);
    if (extraLen >= 28) {
      const extraStart = writePos + CD_FIXED_SIZE + nameLen;
      const extraEnd = extraStart + extraLen;
      let extraPos = extraStart;
      while (extraPos + 4 <= extraEnd) {
        const headerId = outView.getUint16(extraPos, true);
        const dataSize = outView.getUint16(extraPos + 2, true);
        if (extraPos + 4 + dataSize > extraEnd) break;
        if (headerId === ZIP64_EXTRA_ID && dataSize >= 24) {
          outView.setUint32(extraPos + 20, newLocalOffsets[i] >>> 0, true);
          outView.setUint32(extraPos + 24, Math.floor(newLocalOffsets[i] / 0x100000000) >>> 0, true);
        }
        extraPos += 4 + dataSize;
      }
    }

    writePos += entry.cdSize;
  }

  const cdSize = writePos - cdOffset;
  outView.setUint32(writePos, EOCD_SIGNATURE, true);
  outView.setUint16(writePos + 4, 0, true);
  outView.setUint16(writePos + 6, 0, true);
  outView.setUint16(writePos + 8, batch.entries.length, true);
  outView.setUint16(writePos + 10, batch.entries.length, true);
  outView.setUint32(writePos + 12, cdSize, true);
  outView.setUint32(writePos + 16, cdOffset, true);
  outView.setUint16(writePos + 20, 0, true);

  return out;
}
