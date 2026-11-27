/**
 * DuoWatch Phase 25 - MP4 Demuxer & Incremental Segmenter
 *
 * Slices and demuxes MP4 files incrementally using MP4Box and fmp4Builder.
 * Never loads the full file into memory.
 */

import MP4Box from 'mp4box';
import { scanTopLevelBoxes, readSlice } from './boxScanner';
import { buildMediaSegment } from './fmp4Builder';
import type { TrackMetadata } from '../protocol/types';

export interface SegmentMeta {
  index: number;
  trackId: number;
  trackType: 'video' | 'audio';
  startTimeSec: number;
  durationSec: number;
  startDts: number;
  sampleCount: number;
  firstSampleIndex: number;
  lastSampleIndex: number;
  isKeyframe: boolean;
}

export interface DemuxedMovieInfo {
  fileName: string;
  fileSize: number;
  durationSec: number;
  videoTrack?: TrackMetadata;
  audioTrack?: TrackMetadata;
  videoInitSegment?: Uint8Array;
  audioInitSegment?: Uint8Array;
  videoSegments: SegmentMeta[];
  audioSegments: SegmentMeta[];
}

/**
 * Robust fallback to reconstruct sample index directly from ISO BMFF `stbl` boxes
 * (stsz, stco/co64, stsc, stts, ctts, stss) when mp4box has parsed moov metadata
 * without streaming mdat.
 */
function reconstructSampleTable(trak: any): void {
  if (trak.samples && trak.samples.length > 0) return;
  const stbl = trak.mdia?.minf?.stbl;
  if (!stbl) return;

  const stco = stbl.stco || stbl.co64;
  const stsz = stbl.stsz;
  const stsc = stbl.stsc;
  const stts = stbl.stts;
  const ctts = stbl.ctts;
  const stss = stbl.stss;

  if (!stco || !stsz || !stsc || !stts) return;

  trak.samples = [];
  const syncSet = stss ? new Set(stss.sample_numbers) : null;

  // 1. Expand stts sample durations
  const sampleDurations: number[] = [];
  if (stts.sample_counts && stts.sample_deltas) {
    for (let i = 0; i < stts.sample_counts.length; i++) {
      const count = stts.sample_counts[i];
      const delta = stts.sample_deltas[i];
      for (let c = 0; c < count; c++) {
        sampleDurations.push(delta);
      }
    }
  }

  // 2. Expand ctts composition offsets
  const sampleCtsOffsets: number[] = [];
  if (ctts && ctts.sample_counts && ctts.sample_offsets) {
    for (let i = 0; i < ctts.sample_counts.length; i++) {
      const count = ctts.sample_counts[i];
      const offset = ctts.sample_offsets[i];
      for (let c = 0; c < count; c++) {
        sampleCtsOffsets.push(offset);
      }
    }
  }

  // 3. Reconstruct sample list by walking stco chunk offsets and stsc mapping
  let currentSampleIdx = 0;
  let dts = 0;
  let k = 0; // index in stsc

  for (let j = 0; j < stco.chunk_offsets.length; j++) {
    let chunkOffset = stco.chunk_offsets[j];
    if (k < stsc.first_chunk.length && j === stsc.first_chunk[k] - 1) {
      k++;
    }
    const samplesInChunk = stsc.samples_per_chunk[k - 1];

    for (let m = 0; m < samplesInChunk; m++) {
      const size = stsz.sample_size || (stsz.sample_sizes ? stsz.sample_sizes[currentSampleIdx] : 0);
      const duration = sampleDurations[currentSampleIdx] || 0;
      const ctsOffset = sampleCtsOffsets[currentSampleIdx] || 0;
      const is_sync = syncSet ? syncSet.has(currentSampleIdx + 1) : true;

      trak.samples.push({
        number: currentSampleIdx,
        track_id: trak.tkhd.track_id,
        timescale: trak.mdia.mdhd.timescale,
        size,
        offset: chunkOffset,
        dts,
        cts: dts + ctsOffset,
        duration,
        is_sync,
      });

      chunkOffset += size;
      dts += duration;
      currentSampleIdx++;
    }
  }
}

export class MP4Demuxer {
  private file: Blob;
  private mp4boxFile: any = null;
  private movieInfo: DemuxedMovieInfo | null = null;
  private rawTracks: Map<number, any> = new Map();

  constructor(file: Blob) {
    this.file = file;
  }

  /**
   * Initializes demuxing by scanning top-level boxes and parsing moov.
   * Completes in < 100ms even for multi-gigabyte files.
   */
  public async initialize(): Promise<DemuxedMovieInfo> {
    const structure = await scanTopLevelBoxes(this.file);
    const { ftypBox, moovBox } = structure;

    if (!moovBox) {
      throw new Error('moov box not found in MP4 file.');
    }

    // Read ftyp buffer (if present)
    const ftypBuffer = ftypBox
      ? await readSlice(this.file, ftypBox.offset, ftypBox.offset + ftypBox.size)
      : new ArrayBuffer(0);

    // Read moov buffer
    const moovBuffer = await readSlice(this.file, moovBox.offset, moovBox.offset + moovBox.size);

    // Combine ftyp and moov into a parsing buffer for MP4Box
    const metaBuffer = new Uint8Array(ftypBuffer.byteLength + moovBuffer.byteLength);
    metaBuffer.set(new Uint8Array(ftypBuffer), 0);
    metaBuffer.set(new Uint8Array(moovBuffer), ftypBuffer.byteLength);

    const mp4box = MP4Box.createFile();
    this.mp4boxFile = mp4box;

    const moviePromise = new Promise<any>((resolve, reject) => {
      mp4box.onError = (err: any) => reject(new Error(`MP4Box Error: ${err}`));
      mp4box.onReady = (info: any) => resolve(info);
    });

    const ab: any = metaBuffer.buffer.slice(metaBuffer.byteOffset, metaBuffer.byteOffset + metaBuffer.byteLength);
    ab.fileStart = 0;
    mp4box.appendBuffer(ab);
    mp4box.flush();

    const info = await moviePromise;

    // DEF-24B-01 Fix: Explicitly invoke buildSampleLists() to parse sample tables into memory
    if (typeof mp4box.buildSampleLists === 'function') {
      try {
        mp4box.buildSampleLists();
      } catch (err) {
        console.warn('MP4Box buildSampleLists warning:', err);
      }
    }

    // Extract tracks
    let videoTrackMeta: TrackMetadata | undefined;
    let audioTrackMeta: TrackMetadata | undefined;

    for (const track of info.tracks) {
      // DEF-24B-01 Fix: Retrieve the full internal trak object containing sample tables
      const trakObj = mp4box.getTrackById ? mp4box.getTrackById(track.id) : track;
      // Ensure samples are populated via fallback reconstruction if needed
      if (!trakObj.samples || trakObj.samples.length === 0) {
        reconstructSampleTable(trakObj);
      }
      this.rawTracks.set(track.id, trakObj);

      if (track.video && !videoTrackMeta) {
        videoTrackMeta = {
          id: track.id,
          type: 'video',
          codec: track.codec,
          timescale: track.timescale,
          duration: track.duration / track.timescale,
          width: track.video.width,
          height: track.video.height,
          nb_samples: track.nb_samples,
          bitrate: track.bitrate,
        };
      } else if (track.audio && !audioTrackMeta) {
        audioTrackMeta = {
          id: track.id,
          type: 'audio',
          codec: track.codec,
          timescale: track.timescale,
          duration: track.duration / track.timescale,
          nb_samples: track.nb_samples,
          bitrate: track.bitrate,
        };
      }
    }

    // Generate Init Segments via MP4Box
    const initSegments = await this.generateInitSegments(videoTrackMeta?.id, audioTrackMeta?.id);

    // Build Keyframe-aligned Segment Index for Video and Audio
    const videoSegments = videoTrackMeta
      ? this.buildSegmentIndex(videoTrackMeta.id, 'video', 3.0)
      : [];
    const audioSegments = audioTrackMeta
      ? this.buildSegmentIndex(audioTrackMeta.id, 'audio', 3.0)
      : [];

    const durationSec = info.duration ? info.duration / info.timescale : 0;

    this.movieInfo = {
      fileName: (this.file as any).name || 'video.mp4',
      fileSize: this.file.size,
      durationSec,
      videoTrack: videoTrackMeta,
      audioTrack: audioTrackMeta,
      videoInitSegment: initSegments.videoInit,
      audioInitSegment: initSegments.audioInit,
      videoSegments,
      audioSegments,
    };

    return this.movieInfo;
  }

  /**
   * Generates standard ISO BMFF initialization segments using MP4Box segmentation API.
   */
  private async generateInitSegments(
    videoId?: number,
    audioId?: number
  ): Promise<{ videoInit?: Uint8Array; audioInit?: Uint8Array }> {
    let videoInit: Uint8Array | undefined;
    let audioInit: Uint8Array | undefined;

    const mp4box = this.mp4boxFile;
    if (!mp4box) return {};

    const segPromise = new Promise<{ videoInit?: Uint8Array; audioInit?: Uint8Array }>((resolve) => {
      let pendingInits = (videoId ? 1 : 0) + (audioId ? 1 : 0);
      if (pendingInits === 0) {
        resolve({});
        return;
      }

      mp4box.onSegment = (trackId: number, _user: any, buffer: ArrayBuffer, _sampleNum: number, _isLast: boolean) => {
        const bytes = new Uint8Array(buffer);
        if (videoId && trackId === videoId && !videoInit) {
          videoInit = bytes;
          pendingInits--;
        } else if (audioId && trackId === audioId && !audioInit) {
          audioInit = bytes;
          pendingInits--;
        }
        if (pendingInits <= 0) {
          resolve({ videoInit, audioInit });
        }
      };

      if (videoId) {
        mp4box.setSegmentOptions(videoId, null, { nbSamples: 1000 });
      }
      if (audioId) {
        mp4box.setSegmentOptions(audioId, null, { nbSamples: 1000 });
      }

      // Trigger initialization segment creation
      const inits = mp4box.initializeSegmentation();
      if (inits && inits.length > 0) {
        for (const init of inits) {
          const bytes = new Uint8Array(init.buffer);
          if (videoId && init.id === videoId) videoInit = bytes;
          if (audioId && init.id === audioId) audioInit = bytes;
        }
        resolve({ videoInit, audioInit });
      }
    });

    return await segPromise;
  }

  /**
   * Builds keyframe-aligned segment index metadata without reading media bytes.
   */
  private buildSegmentIndex(
    trackId: number,
    trackType: 'video' | 'audio',
    targetSegmentDurationSec: number
  ): SegmentMeta[] {
    const rawTrack = this.rawTracks.get(trackId);
    if (!rawTrack || !rawTrack.samples || rawTrack.samples.length === 0) return [];

    const samples = rawTrack.samples;
    const timescale = rawTrack.timescale || (rawTrack.mdia && rawTrack.mdia.mdhd ? rawTrack.mdia.mdhd.timescale : 1);
    const segments: SegmentMeta[] = [];

    let currentSegmentIndex = 0;
    let firstSampleIndex = 0;
    let segmentStartDts = samples[0].dts;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const elapsedDts = s.dts - segmentStartDts;
      const elapsedSec = elapsedDts / timescale;

      const isLastSample = i === samples.length - 1;
      // For video: only split on IDR Keyframe (is_sync) once target duration elapsed
      const shouldSplitVideo = trackType === 'video' && s.is_sync && elapsedSec >= targetSegmentDurationSec;
      // For audio: split once target duration elapsed
      const shouldSplitAudio = trackType === 'audio' && elapsedSec >= targetSegmentDurationSec;

      if ((shouldSplitVideo || shouldSplitAudio) && i > firstSampleIndex) {
        // Complete current segment up to i - 1
        const lastIdx = i - 1;
        const durDts = samples[lastIdx].dts + samples[lastIdx].duration - segmentStartDts;
        segments.push({
          index: currentSegmentIndex++,
          trackId,
          trackType,
          startTimeSec: segmentStartDts / timescale,
          durationSec: durDts / timescale,
          startDts: segmentStartDts,
          sampleCount: lastIdx - firstSampleIndex + 1,
          firstSampleIndex,
          lastSampleIndex: lastIdx,
          isKeyframe: Boolean(samples[firstSampleIndex].is_sync),
        });

        firstSampleIndex = i;
        segmentStartDts = s.dts;
      }

      if (isLastSample) {
        const durDts = s.dts + s.duration - segmentStartDts;
        segments.push({
          index: currentSegmentIndex++,
          trackId,
          trackType,
          startTimeSec: segmentStartDts / timescale,
          durationSec: durDts / timescale,
          startDts: segmentStartDts,
          sampleCount: i - firstSampleIndex + 1,
          firstSampleIndex,
          lastSampleIndex: i,
          isKeyframe: Boolean(samples[firstSampleIndex].is_sync),
        });
      }
    }

    return segments;
  }

  /**
   * Fetches and builds a complete fragmented media segment (moof + mdat)
   * by reading the exact sample byte slice from disk.
   */
  public async getMediaSegment(
    trackType: 'video' | 'audio',
    segmentIndex: number
  ): Promise<{ segmentBytes: Uint8Array; sampleBytes: Uint8Array; meta: SegmentMeta }> {
    if (!this.movieInfo) throw new Error('Demuxer not initialized.');

    const segments = trackType === 'video' ? this.movieInfo.videoSegments : this.movieInfo.audioSegments;
    const meta = segments[segmentIndex];
    if (!meta) throw new Error(`Segment index ${segmentIndex} out of bounds for ${trackType}`);

    const rawTrack = this.rawTracks.get(meta.trackId);
    const samples = rawTrack.samples;

    const segmentSamples = samples.slice(meta.firstSampleIndex, meta.lastSampleIndex + 1);

    // Check if samples in this segment are physically contiguous in the file
    let isContiguous = true;
    for (let i = 0; i < segmentSamples.length - 1; i++) {
      if (segmentSamples[i].offset + segmentSamples[i].size !== segmentSamples[i + 1].offset) {
        isContiguous = false;
        break;
      }
    }

    let sampleBytes: Uint8Array;
    if (isContiguous) {
      const sliceStart = segmentSamples[0].offset;
      const sliceEnd = segmentSamples[segmentSamples.length - 1].offset + segmentSamples[segmentSamples.length - 1].size;
      const sampleBuffer = await readSlice(this.file, sliceStart, sliceEnd);
      sampleBytes = new Uint8Array(sampleBuffer);
    } else {
      // Assemble non-contiguous sample chunks (e.g. interleaved video/audio)
      const totalSize = segmentSamples.reduce((sum: number, s: any) => sum + s.size, 0);
      sampleBytes = new Uint8Array(totalSize);
      let offset = 0;
      for (const s of segmentSamples) {
        const buf = await readSlice(this.file, s.offset, s.offset + s.size);
        sampleBytes.set(new Uint8Array(buf), offset);
        offset += s.size;
      }
    }

    // Build W3C MSE compliant fragmented MP4 segment (moof + mdat)
    const segmentBytes = buildMediaSegment({
      trackId: meta.trackId,
      sequenceNumber: segmentIndex + 1,
      baseMediaDecodeTime: meta.startDts,
      samples: segmentSamples.map((s: any) => ({
        duration: s.duration,
        size: s.size,
        is_sync: Boolean(s.is_sync),
        cts: s.cts,
      })),
      sampleData: sampleBytes,
    });

    return {
      segmentBytes,
      sampleBytes,
      meta,
    };
  }

  public getMovieInfo(): DemuxedMovieInfo | null {
    return this.movieInfo;
  }
}
