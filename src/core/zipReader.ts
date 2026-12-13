export interface ZipEntryInfo {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;

const EOCD_MIN_SIZE = 22;
const EOCD_ENTRY_COUNT_OFFSET = 10;
const EOCD_CD_SIZE_OFFSET = 12;
const EOCD_CD_OFFSET_OFFSET = 16;

const ZIP64_LOCATOR_SIZE = 20;
const ZIP64_LOCATOR_EOCD_OFFSET_BACK = 12;
const ZIP64_EOCD_SIZE = 56;

const CD_HEADER_SIZE = 46;
const CD_COMPRESSION_METHOD_OFFSET = 10;
const CD_COMPRESSED_SIZE_OFFSET = 20;
const CD_UNCOMPRESSED_SIZE_OFFSET = 24;
const CD_NAME_LEN_OFFSET = 28;
const CD_EXTRA_LEN_OFFSET = 30;
const CD_COMMENT_LEN_OFFSET = 32;
const CD_LOCAL_HEADER_OFFSET_OFFSET = 42;

const EXTRA_FIELD_HEADER_SIZE = 4;
const UINT64_BYTE_SIZE = 8;
const LOCAL_HEADER_SIZE = 30;

/**
 * Reads only the ZIP central directory from a File/Blob without loading the full archive into RAM.
 * Supports both standard ZIP and ZIP64 (required for Google Takeout exports > 4 GB).
 */
export async function readZipDirectory(file: Blob): Promise<ZipEntryInfo[]> {
  const tailSize = Math.min(file.size, 65557);
  const tailStart = file.size - tailSize;
  const tailBuf = await file.slice(tailStart, file.size).arrayBuffer();
  const tailView = new DataView(tailBuf);

  let eocdOffset = -1;
  for (let i = tailBuf.byteLength - EOCD_MIN_SIZE; i >= 0; i--) {
    if (tailView.getUint32(i, true) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: End of Central Directory not found');
  }

  let cdSize = tailView.getUint32(eocdOffset + EOCD_CD_SIZE_OFFSET, true);
  let cdOffset = tailView.getUint32(eocdOffset + EOCD_CD_OFFSET_OFFSET, true);
  let entryCount = tailView.getUint16(eocdOffset + EOCD_ENTRY_COUNT_OFFSET, true);

  // Check for ZIP64 locator immediately before EOCD.
  if (
    (cdOffset === 0xffffffff || cdSize === 0xffffffff || entryCount === 0xffff) &&
    eocdOffset >= ZIP64_LOCATOR_SIZE &&
    tailView.getUint32(eocdOffset - ZIP64_LOCATOR_SIZE, true) === ZIP64_EOCD_LOCATOR_SIG
  ) {
    const zip64EocdOffset = Number(
      tailView.getBigUint64(eocdOffset - ZIP64_LOCATOR_EOCD_OFFSET_BACK, true),
    );
    const z64Buf = await file
      .slice(zip64EocdOffset, zip64EocdOffset + ZIP64_EOCD_SIZE)
      .arrayBuffer();
    const z64View = new DataView(z64Buf);
    if (z64View.getUint32(0, true) !== ZIP64_EOCD_SIG) {
      throw new Error('Invalid ZIP64 archive header');
    }
    entryCount = Number(z64View.getBigUint64(32, true));
    cdSize = Number(z64View.getBigUint64(40, true));
    cdOffset = Number(z64View.getBigUint64(48, true));
  }

  const cdBuf = await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdView = new DataView(cdBuf);
  const decoder = new TextDecoder('utf-8');
  const entries: ZipEntryInfo[] = [];

  let cursor = 0;
  while (cursor + CD_HEADER_SIZE <= cdBuf.byteLength && entries.length < entryCount) {
    if (cdView.getUint32(cursor, true) !== CD_SIGNATURE) break;
    const compressionMethod = cdView.getUint16(cursor + CD_COMPRESSION_METHOD_OFFSET, true);
    let compressedSize = cdView.getUint32(cursor + CD_COMPRESSED_SIZE_OFFSET, true);
    let uncompressedSize = cdView.getUint32(cursor + CD_UNCOMPRESSED_SIZE_OFFSET, true);
    const nameLen = cdView.getUint16(cursor + CD_NAME_LEN_OFFSET, true);
    const extraLen = cdView.getUint16(cursor + CD_EXTRA_LEN_OFFSET, true);
    const commentLen = cdView.getUint16(cursor + CD_COMMENT_LEN_OFFSET, true);
    let localHeaderOffset = cdView.getUint32(cursor + CD_LOCAL_HEADER_OFFSET_OFFSET, true);

    const nameBytes = new Uint8Array(cdBuf, cursor + CD_HEADER_SIZE, nameLen);
    const name = decoder.decode(nameBytes);

    // Parse ZIP64 extra field if any 32-bit fields overflowed.
    if (
      extraLen > 0 &&
      (compressedSize === 0xffffffff ||
        uncompressedSize === 0xffffffff ||
        localHeaderOffset === 0xffffffff)
    ) {
      let exPos = cursor + CD_HEADER_SIZE + nameLen;
      const exEnd = exPos + extraLen;
      while (exPos + EXTRA_FIELD_HEADER_SIZE <= exEnd) {
        const headerId = cdView.getUint16(exPos, true);
        const dataSize = cdView.getUint16(exPos + 2, true);
        exPos += EXTRA_FIELD_HEADER_SIZE;
        if (headerId === 0x0001) {
          let fieldPos = exPos;
          if (uncompressedSize === 0xffffffff && fieldPos + UINT64_BYTE_SIZE <= exPos + dataSize) {
            uncompressedSize = Number(cdView.getBigUint64(fieldPos, true));
            fieldPos += UINT64_BYTE_SIZE;
          }
          if (compressedSize === 0xffffffff && fieldPos + UINT64_BYTE_SIZE <= exPos + dataSize) {
            compressedSize = Number(cdView.getBigUint64(fieldPos, true));
            fieldPos += UINT64_BYTE_SIZE;
          }
          if (localHeaderOffset === 0xffffffff && fieldPos + UINT64_BYTE_SIZE <= exPos + dataSize) {
            localHeaderOffset = Number(cdView.getBigUint64(fieldPos, true));
          }
          break;
        }
        exPos += dataSize;
      }
    }

    if (!name.endsWith('/')) {
      entries.push({
        name,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });
    }

    cursor += CD_HEADER_SIZE + nameLen + extraLen + commentLen;
  }

  return entries;
}

/**
 * Extracts a single entry from a ZIP Blob on demand (supports Store=0 and Deflate=8).
 */
export async function extractZipEntryBytes(
  file: Blob,
  entry: ZipEntryInfo,
): Promise<Uint8Array> {
  const headerBuf = await file
    .slice(entry.localHeaderOffset, entry.localHeaderOffset + LOCAL_HEADER_SIZE)
    .arrayBuffer();
  const headerView = new DataView(headerBuf);
  if (headerView.getUint32(0, true) !== LOCAL_HEADER_SIGNATURE) {
    throw new Error(`Invalid local ZIP header for ${entry.name}`);
  }
  const nameLen = headerView.getUint16(26, true);
  const extraLen = headerView.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + LOCAL_HEADER_SIZE + nameLen + extraLen;
  const compressedSlice = file.slice(dataStart, dataStart + entry.compressedSize);

  if (entry.compressionMethod === 0) {
    return new Uint8Array(await compressedSlice.arrayBuffer());
  }
  if (entry.compressionMethod === 8) {
    const stream = compressedSlice
      .stream()
      .pipeThrough(new DecompressionStream('deflate-raw'));
    const ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
  }
  throw new Error(
    `Unsupported ZIP compression method ${entry.compressionMethod} for ${entry.name}`,
  );
}
