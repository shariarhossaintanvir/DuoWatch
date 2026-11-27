/**
 * DuoWatch Phase 25 - ISO BMFF Fragmented MP4 (fMP4) Box Builder
 *
 * Constructs valid W3C MSE-compliant media segments:
 * [moof (mfhd, traf (tfhd, tfdt, trun))] [mdat (raw sample bytes)]
 *
 * Guarantees 100% bit-identical sample preservation without transcoding.
 */

export interface SampleMetadata {
  dts: number;
  pts: number;
  cts: number;
  duration: number;
  size: number;
  is_sync: boolean;
  offset: number;
}

export interface MediaSegmentOptions {
  trackId: number;
  sequenceNumber: number;
  baseMediaDecodeTime: number; // in track timescale
  samples: Array<{
    duration: number;
    size: number;
    is_sync: boolean;
    cts?: number;
  }>;
  sampleData: Uint8Array; // Raw concatenated NALUs or AAC access units
}

/**
 * Builds an ISO BMFF `moof` box for a given track fragment.
 */
export function buildMoof(options: MediaSegmentOptions): Uint8Array {
  const { trackId, sequenceNumber, baseMediaDecodeTime, samples } = options;

  // 1. mfhd box (Movie Fragment Header)
  // Header: 8 bytes, Version/Flags: 4 bytes, Sequence Number: 4 bytes -> 16 bytes
  const mfhd = new Uint8Array(16);
  const mfhdView = new DataView(mfhd.buffer);
  mfhdView.setUint32(0, 16);
  mfhd.set([0x6d, 0x66, 0x68, 0x64], 4); // 'mfhd'
  mfhdView.setUint32(8, 0); // version 0, flags 0
  mfhdView.setUint32(12, sequenceNumber, false);

  // 2. tfhd box (Track Fragment Header)
  // Flags: default-base-is-moof (0x020000)
  // Header: 8 bytes, Version/Flags: 4 bytes, Track ID: 4 bytes -> 16 bytes
  const tfhd = new Uint8Array(16);
  const tfhdView = new DataView(tfhd.buffer);
  tfhdView.setUint32(0, 16);
  tfhd.set([0x74, 0x66, 0x68, 0x64], 4); // 'tfhd'
  tfhdView.setUint32(8, 0x020000, false); // version 0, default-base-is-moof flag
  tfhdView.setUint32(12, trackId, false);

  // 3. tfdt box (Track Fragment Decode Time)
  // Version 1 (64-bit decode time)
  // Header: 8 bytes, Version/Flags: 4 bytes, baseMediaDecodeTime: 8 bytes -> 20 bytes
  const tfdt = new Uint8Array(20);
  const tfdtView = new DataView(tfdt.buffer);
  tfdtView.setUint32(0, 20);
  tfdt.set([0x74, 0x66, 0x64, 0x74], 4); // 'tfdt'
  tfdtView.setUint8(8, 1); // version 1 (64-bit)
  tfdtView.setUint32(12, Math.floor(baseMediaDecodeTime / 2 ** 32), false); // high 32
  tfdtView.setUint32(16, baseMediaDecodeTime >>> 0, false); // low 32

  // 4. trun box (Track Fragment Run)
  // Flags:
  // 0x000001: data-offset-present
  // 0x000100: sample-duration-present
  // 0x000200: sample-size-present
  // 0x000400: sample-flags-present
  // 0x000800: sample-composition-time-offsets-present (if any cts != 0)
  const hasCts = samples.some(s => typeof s.cts === 'number' && s.cts !== 0);
  let trunFlags = 0x000001 | 0x000100 | 0x000200 | 0x000400;
  if (hasCts) {
    trunFlags |= 0x000800;
  }

  const sampleEntrySize = hasCts ? 16 : 12; // (duration 4 + size 4 + flags 4 [+ cts 4])
  const sampleCount = samples.length;
  // trun size = header(8) + ver/flags(4) + sample_count(4) + data_offset(4) + (sampleCount * sampleEntrySize)
  const trunSize = 20 + sampleCount * sampleEntrySize;
  const trun = new Uint8Array(trunSize);
  const trunView = new DataView(trun.buffer);

  trunView.setUint32(0, trunSize, false);
  trun.set([0x74, 0x72, 0x75, 0x6e], 4); // 'trun'
  trunView.setUint32(8, trunFlags, false);
  trunView.setUint32(12, sampleCount, false);
  // data_offset will be filled later (offset from start of moof to start of mdat sample data)
  // Placeholder at offset 16:
  trunView.setInt32(16, 0, false);

  let trunOffset = 20;
  for (const s of samples) {
    trunView.setUint32(trunOffset, s.duration, false);
    trunView.setUint32(trunOffset + 4, s.size, false);

    // Sample flags:
    // If sync: sample_is_non_sync = 0 (0x02000000 bit is 0, 0x01000000 depends)
    // Non-sync (P/B-frame): 0x01010000 (sample_is_non_sync_sample = 1)
    // Sync (IDR keyframe): 0x02000000
    const flags = s.is_sync ? 0x02000000 : 0x01010000;
    trunView.setUint32(trunOffset + 8, flags, false);

    if (hasCts) {
      trunView.setInt32(trunOffset + 12, s.cts || 0, false);
      trunOffset += 16;
    } else {
      trunOffset += 12;
    }
  }

  // 5. traf box (Track Fragment)
  const trafSize = 8 + tfhd.byteLength + tfdt.byteLength + trun.byteLength;
  const traf = new Uint8Array(trafSize);
  const trafView = new DataView(traf.buffer);
  trafView.setUint32(0, trafSize, false);
  traf.set([0x74, 0x72, 0x61, 0x66], 4); // 'traf'

  let p = 8;
  traf.set(tfhd, p);
  p += tfhd.byteLength;
  traf.set(tfdt, p);
  p += tfdt.byteLength;
  traf.set(trun, p);

  // 6. moof box (Movie Fragment)
  const moofSize = 8 + mfhd.byteLength + traf.byteLength;
  const moof = new Uint8Array(moofSize);
  const moofView = new DataView(moof.buffer);
  moofView.setUint32(0, moofSize, false);
  moof.set([0x6d, 0x6f, 0x6f, 0x66], 4); // 'moof'

  p = 8;
  moof.set(mfhd, p);
  p += mfhd.byteLength;
  moof.set(traf, p);

  // Now fix data_offset in trun!
  // data_offset is the offset from the beginning of `moof` to the sample data inside `mdat`.
  // mdat header is 8 bytes.
  // Therefore: data_offset = moofSize + 8!
  const dataOffset = moofSize + 8;
  // Locate trun in moof:
  // moof header (8) + mfhd (16) + traf header (8) + tfhd (16) + tfdt (20) + 16 (data_offset pos in trun)
  const dataOffsetPosInMoof = 8 + 16 + 8 + 16 + 20 + 16;
  moofView.setInt32(dataOffsetPosInMoof, dataOffset, false);

  return moof;
}

/**
 * Builds an ISO BMFF `mdat` box containing the sample payload bytes.
 */
export function buildMdat(sampleData: Uint8Array): Uint8Array {
  const mdatSize = 8 + sampleData.byteLength;
  const mdat = new Uint8Array(mdatSize);
  const mdatView = new DataView(mdat.buffer);

  mdatView.setUint32(0, mdatSize, false);
  mdat.set([0x6d, 0x64, 0x61, 0x74], 4); // 'mdat'
  mdat.set(sampleData, 8);

  return mdat;
}

/**
 * Combines a `moof` box and an `mdat` box into a complete fragmented media segment.
 */
export function buildMediaSegment(options: MediaSegmentOptions): Uint8Array {
  const moof = buildMoof(options);
  const mdat = buildMdat(options.sampleData);

  const segment = new Uint8Array(moof.byteLength + mdat.byteLength);
  segment.set(moof, 0);
  segment.set(mdat, moof.byteLength);

  return segment;
}
