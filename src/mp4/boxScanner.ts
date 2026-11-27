/**
 * DuoWatch Phase 25 - ISO BMFF Box Scanner
 * Fast, memory-safe top-level box walker that scans boxes without loading mdat.
 */

export interface BoxInfo {
  type: string;
  offset: number;
  size: number; // total size including header
  headerSize: number;
}

export interface MP4Structure {
  fileSize: number;
  ftypBox?: BoxInfo;
  moovBox?: BoxInfo;
  mdatBoxes: BoxInfo[];
  isMoovBeforeMdat: boolean;
}

/**
 * Reads a slice of a File or Blob as an ArrayBuffer.
 */
export async function readSlice(file: Blob, start: number, end: number): Promise<ArrayBuffer> {
  const boundedEnd = Math.min(file.size, end);
  const slice = file.slice(start, boundedEnd);
  return await slice.arrayBuffer();
}

/**
 * Scans top-level ISO BMFF boxes in a File/Blob using minimal slice reads.
 * Memory consumption is < 64 KB during scanning.
 */
export async function scanTopLevelBoxes(file: Blob): Promise<MP4Structure> {
  const fileSize = file.size;
  let offset = 0;
  const mdatBoxes: BoxInfo[] = [];
  let ftypBox: BoxInfo | undefined;
  let moovBox: BoxInfo | undefined;

  // Maximum boxes to scan before aborting (safety bound)
  const maxBoxes = 50;
  let boxCount = 0;

  while (offset < fileSize && boxCount < maxBoxes) {
    boxCount++;
    // Read at least 16 bytes for box header (4 size + 4 type + optional 8 largesize)
    const headerBuffer = await readSlice(file, offset, offset + 16);
    if (headerBuffer.byteLength < 8) break;

    const view = new DataView(headerBuffer);
    let size = view.getUint32(0, false);
    const type = String.fromCharCode(
      view.getUint8(4),
      view.getUint8(5),
      view.getUint8(6),
      view.getUint8(7)
    );

    let headerSize = 8;

    if (size === 1) {
      // 64-bit large size
      if (headerBuffer.byteLength < 16) break;
      const high = view.getUint32(8, false);
      const low = view.getUint32(12, false);
      size = high * 2 ** 32 + low;
      headerSize = 16;
    } else if (size === 0) {
      // Box extends to end of file
      size = fileSize - offset;
    }

    if (size < headerSize) {
      throw new Error(`Corrupted MP4: box '${type}' at offset ${offset} has invalid size ${size}`);
    }

    const box: BoxInfo = {
      type,
      offset,
      size,
      headerSize,
    };

    if (type === 'ftyp') {
      ftypBox = box;
    } else if (type === 'moov') {
      moovBox = box;
    } else if (type === 'mdat') {
      mdatBoxes.push(box);
    }

    // Advance to next box without reading the payload!
    offset += size;
  }

  if (!moovBox) {
    throw new Error('Invalid MP4: moov box could not be found in file.');
  }

  const isMoovBeforeMdat = mdatBoxes.length > 0 ? moovBox.offset < mdatBoxes[0].offset : true;

  return {
    fileSize,
    ftypBox,
    moovBox,
    mdatBoxes,
    isMoovBeforeMdat,
  };
}
