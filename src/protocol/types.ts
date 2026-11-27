/**
 * DuoWatch Phase 25 - Protocol & Streaming Types
 */

export interface TrackMetadata {
  id: number;
  type: 'video' | 'audio';
  codec: string; // e.g. "avc1.640028" or "mp4a.40.2"
  timescale: number;
  duration: number; // in seconds
  width?: number;
  height?: number;
  nb_samples: number;
  bitrate?: number;
}

export interface StreamOfferPayload {
  streamId: string;
  fileName: string;
  fileSize: number;
  duration: number;
  videoTrack?: TrackMetadata;
  audioTrack?: TrackMetadata;
  totalSegments: number;
  segmentDurationSec: number;
}

export interface StreamAcceptPayload {
  streamId: string;
  accepted: boolean;
  videoSupported: boolean;
  audioSupported: boolean;
  reason?: string;
}

export interface SegmentRequestPayload {
  streamId: string;
  generationId: number;
  trackId: number;
  trackType: 'video' | 'audio';
  segmentIndex: number;
  timeStart: number;
}

export interface SegmentChunkHeader {
  streamId: string;
  generationId: number;
  trackId: number;
  segmentIndex: number;
  chunkIndex: number;
  totalChunks: number;
  isKeyframe: boolean;
  startTime: number;
  duration: number;
}

export interface SeekRequestPayload {
  streamId: string;
  newGenerationId: number;
  targetTime: number;
}

export interface BufferStatusPayload {
  streamId: string;
  generationId: number;
  currentTime: number;
  bufferedAheadSec: number;
  videoBufferedRanges: Array<[number, number]>;
  audioBufferedRanges: Array<[number, number]>;
  isUnderrun: boolean;
}

export interface PlaybackControlPayload {
  action: 'play' | 'pause' | 'seek';
  currentTime: number;
  isPlaying: boolean;
  timestamp: number;
}

export interface StreamErrorPayload {
  code: string;
  message: string;
  fatal: boolean;
}
