import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  encodeFrame,
  decodeFrame,
  encodeJsonFrame,
  parseJsonPayload,
  MessageType,
  PROTOCOL_MAGIC,
  PROTOCOL_VERSION,
  HEADER_SIZE,
} from '../src/protocol/binaryHeader';
import { buildMediaSegment } from '../src/mp4/fmp4Builder';
import { extractMdatPayload, verifySamplePreservation } from '../src/mp4/sampleVerifier';
import { ChunkReassembler, type CompletedSegment } from '../src/transport/chunkReassembler';
import { scanTopLevelBoxes } from '../src/mp4/boxScanner';
import { WebRTCManager } from '../src/lib/webrtc';
import { MSEPlayer } from '../src/mse/msePlayer';

// Mock WebRTC environment for Node.js test runner
if (typeof globalThis.MediaStream === 'undefined') {
  (globalThis as any).MediaStream = class MockMediaStream {
    private tracks: any[] = [];
    constructor(tracks: any[] = []) {
      this.tracks = tracks;
    }
    getAudioTracks() {
      return this.tracks.filter(t => t.kind === 'audio');
    }
    getVideoTracks() {
      return this.tracks.filter(t => t.kind === 'video');
    }
    getTracks() {
      return [...this.tracks];
    }
    addTrack(t: any) {
      this.tracks.push(t);
    }
    removeTrack(t: any) {
      this.tracks = this.tracks.filter(x => x !== t);
    }
  };
}

if (typeof globalThis.RTCPeerConnection === 'undefined') {
  (globalThis as any).RTCPeerConnection = class MockRTCPeerConnection {
    public connectionState: string = 'new';
    public iceConnectionState: string = 'new';
    public signalingState: string = 'stable';
    private transceivers: any[] = [];

    public onconnectionstatechange: (() => void) | null = null;
    public oniceconnectionstatechange: (() => void) | null = null;
    public onicecandidate: ((event: any) => void) | null = null;
    public ontrack: ((event: any) => void) | null = null;
    public onnegotiationneeded: (() => void) | null = null;
    public ondatachannel: ((event: any) => void) | null = null;

    addTransceiver(kind: 'audio' | 'video', init?: any) {
      const senderTrack = null;
      const receiverTrack = { kind, id: `mock_recv_${kind}_${this.transceivers.length}` };
      const sender = {
        track: senderTrack,
        replaceTrack: vi.fn().mockImplementation(async (t: any) => {
          sender.track = t;
        }),
      };
      const transceiver = {
        direction: init?.direction || 'sendrecv',
        mid: String(this.transceivers.length),
        sender,
        receiver: { track: receiverTrack },
      };
      this.transceivers.push(transceiver);
      return transceiver;
    }

    getTransceivers() {
      return this.transceivers;
    }

    createDataChannel(label: string, _options?: any) {
      return {
        label,
        readyState: 'open',
        send: vi.fn(),
        close: vi.fn(),
        onopen: null,
        onclose: null,
        onmessage: null,
      } as any;
    }

    close = vi.fn();
  };
}

describe('Phase 25: Original-Quality P2P Chunk Streaming (Beta Integration)', () => {
  describe('1. Binary Protocol Framing & Header Encoding', () => {
    it('encodes and decodes a binary frame with exact 16-byte header', () => {
      const rawPayload = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
      const genId = 42;
      const seqNum = 1001;
      const type = MessageType.SEGMENT_CHUNK;

      const frame = encodeFrame(type, genId, seqNum, rawPayload);

      expect(frame.byteLength).toBe(HEADER_SIZE + rawPayload.byteLength);
      expect(frame.byteLength).toBe(16 + 8);

      const decoded = decodeFrame(frame);

      expect(decoded.header.magic).toBe(PROTOCOL_MAGIC);
      expect(decoded.header.version).toBe(PROTOCOL_VERSION);
      expect(decoded.header.messageType).toBe(type);
      expect(decoded.header.generationId).toBe(genId);
      expect(decoded.header.sequenceNumber).toBe(seqNum);
      expect(decoded.header.payloadLength).toBe(rawPayload.byteLength);
      expect(Array.from(decoded.payload)).toEqual(Array.from(rawPayload));
    });

    it('encodes and parses JSON control payloads (Stream Offer/Accept)', () => {
      const jsonBody = {
        streamId: 'stream_123',
        generationId: 1,
        targetTime: 124.5,
      };

      const frame = encodeJsonFrame(MessageType.SEEK_REQUEST, 1, 15, jsonBody);
      const decoded = decodeFrame(frame);

      expect(decoded.header.messageType).toBe(MessageType.SEEK_REQUEST);
      const parsed = parseJsonPayload<typeof jsonBody>(decoded);

      expect(parsed.streamId).toBe('stream_123');
      expect(parsed.targetTime).toBe(124.5);
    });

    it('strictly rejects frames with corrupted magic number or invalid length', () => {
      const truncated = new Uint8Array([0xd0, 0x01, 0x01, 0x01]);
      expect(() => decodeFrame(truncated)).toThrow(/less than minimum header size/);

      const invalidMagic = new Uint8Array(16);
      invalidMagic[0] = 0xff;
      invalidMagic[1] = 0xff;
      expect(() => decodeFrame(invalidMagic)).toThrow(/Invalid protocol magic/);
    });
  });

  describe('2. Lossless fMP4 Segment Building & Cryptographic Sample Verification', () => {
    it('packages synthetic NAL units into fMP4 and preserves exact bit-identity', async () => {
      const nalu1 = new Uint8Array([0x00, 0x00, 0x00, 0x05, 0x65, 0x88, 0x84, 0x00, 0x10]); // IDR keyframe
      const nalu2 = new Uint8Array([0x00, 0x00, 0x00, 0x04, 0x41, 0x9a, 0x01, 0x02]); // P-frame
      const nalu3 = new Uint8Array([0x00, 0x00, 0x00, 0x04, 0x41, 0x9a, 0x03, 0x04]); // P-frame

      const totalSampleData = new Uint8Array(nalu1.length + nalu2.length + nalu3.length);
      totalSampleData.set(nalu1, 0);
      totalSampleData.set(nalu2, nalu1.length);
      totalSampleData.set(nalu3, nalu1.length + nalu2.length);

      const segment = buildMediaSegment({
        trackId: 1,
        sequenceNumber: 1,
        baseMediaDecodeTime: 0,
        samples: [
          { duration: 1000, size: nalu1.length, is_sync: true, cts: 0 },
          { duration: 1000, size: nalu2.length, is_sync: false, cts: 100 },
          { duration: 1000, size: nalu3.length, is_sync: false, cts: 200 },
        ],
        sampleData: totalSampleData,
      });

      expect(segment.byteLength).toBeGreaterThan(totalSampleData.byteLength);

      // Verify mdat recovery matches source byte-for-byte
      const recoveredSamples = extractMdatPayload(segment);
      expect(recoveredSamples.byteLength).toBe(totalSampleData.byteLength);
      expect(Array.from(recoveredSamples)).toEqual(Array.from(totalSampleData));

      // SHA-256 sample verification
      const report = await verifySamplePreservation('avc1.640028', totalSampleData, segment, 3);
      expect(report.reencodingOccurred).toBe(false);
      expect(report.hashesMatch).toBe(true);
      expect(report.totalSamplesVerified).toBe(3);
      expect(report.matchingSamples).toBe(3);
      expect(report.mismatchedSamples).toBe(0);
      expect(report.sourceSampleSha256).toBe(report.fmp4SampleSha256);
    });
  });

  describe('3. SCTP Chunk Reassembler & Generation Enforcement', () => {
    it('reassembles split chunks into a complete fMP4 segment', () => {
      const nalu = new Uint8Array([0x00, 0x00, 0x00, 0x05, 0x65, 0x88, 0x84, 0x00, 0x10]);
      const segment = buildMediaSegment({
        trackId: 1,
        sequenceNumber: 1,
        baseMediaDecodeTime: 0,
        samples: [{ duration: 1000, size: nalu.length, is_sync: true }],
        sampleData: nalu,
      });

      let completed: CompletedSegment | null = null;
      const reassembler = new ChunkReassembler((seg) => {
        completed = seg;
      });

      const mid = Math.floor(segment.length / 2);
      const chunk1 = segment.subarray(0, mid);
      const chunk2 = segment.subarray(mid);

      reassembler.feedChunk(MessageType.SEGMENT_CHUNK, chunk1, 1, 1, false);
      expect(completed).toBeNull();

      reassembler.feedChunk(MessageType.SEGMENT_CHUNK, chunk2, 1, 1, false);
      expect(completed).not.toBeNull();
      expect(completed!.data.byteLength).toBe(segment.byteLength);
      expect(Array.from(completed!.data)).toEqual(Array.from(segment));
    });

    it('drops chunks from older seek generations to prevent stale media corruption', () => {
      let completed: CompletedSegment | null = null;
      const reassembler = new ChunkReassembler((seg) => {
        completed = seg;
      });

      reassembler.setGenerationId(5);
      reassembler.feedChunk(MessageType.SEGMENT_CHUNK, new Uint8Array(20), 4, 1, false);
      expect(completed).toBeNull();
    });
  });

  describe('4. Memory-Bounded ISO BMFF Box Scanner', () => {
    it('scans top-level boxes and identifies moov without loading mdat into memory', async () => {
      // Construct a synthetic 64-byte MP4 header (ftyp + moov + mdat header)
      const buffer = new Uint8Array(64);
      const view = new DataView(buffer.buffer);

      // ftyp box: 20 bytes
      view.setUint32(0, 20);
      buffer.set([0x66, 0x74, 0x79, 0x70], 4); // 'ftyp'

      // moov box: 24 bytes at offset 20
      view.setUint32(20, 24);
      buffer.set([0x6d, 0x6f, 0x6f, 0x76], 24); // 'moov'

      // mdat box: 20 bytes at offset 44
      view.setUint32(44, 20);
      buffer.set([0x6d, 0x64, 0x61, 0x74], 48); // 'mdat'

      const blob = new Blob([buffer]);
      const structure = await scanTopLevelBoxes(blob);

      expect(structure.ftypBox?.type).toBe('ftyp');
      expect(structure.ftypBox?.size).toBe(20);
      expect(structure.moovBox?.type).toBe('moov');
      expect(structure.moovBox?.size).toBe(24);
      expect(structure.mdatBoxes.length).toBe(1);
      expect(structure.mdatBoxes[0].offset).toBe(44);
      expect(structure.isMoovBeforeMdat).toBe(true);
    });
  });

  describe('5. Dual WebRTC DataChannel Routing & Preservation', () => {
    let webrtc: WebRTCManager;
    let binaryMessages: Uint8Array[] = [];

    beforeEach(() => {
      binaryMessages = [];
      webrtc = new WebRTCManager({
        onConnectionStateChange: () => { },
        onDataChannelOpen: () => { },
        onDataChannelClose: () => { },
        onDataMessage: () => { },
        onRemoteMediaStream: () => { },
        onSendSignal: () => { },
        onBinaryDataMessage: (data) => {
          binaryMessages.push(data);
        },
      });
    });

    it('initializes dual DataChannels on Host: duowatch-sync and duowatch-file', () => {
      webrtc.initialize('alice', 'bob', true);
      const diagnostics = webrtc.getDiagnostics();
      expect(diagnostics.isInitiator).toBe(true);

      // Senders and transceivers remain clean (Cinema Video + Cinema Audio)
      const pc = (webrtc as any).pc;
      expect(pc.getTransceivers().length).toBe(2);
    });

    it('routes incoming duowatch-file data channel to onBinaryDataMessage', () => {
      webrtc.initialize('bob', 'alice', false);
      const pc = (webrtc as any).pc;

      // Simulate incoming duowatch-file DataChannel from Host
      const mockFileChannel = {
        label: 'duowatch-file',
        readyState: 'open',
        binaryType: 'arraybuffer',
        send: vi.fn(),
        close: vi.fn(),
        onopen: null as any,
        onclose: null as any,
        onmessage: null as any,
      };

      pc.ondatachannel({ channel: mockFileChannel });

      const testPayload = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
      mockFileChannel.onmessage({ data: testPayload.buffer });

      expect(binaryMessages.length).toBe(1);
      expect(Array.from(binaryMessages[0])).toEqual([0xde, 0xad, 0xbe, 0xef]);
    });

    it('safely handles checkCompatibility for MSE video and audio codecs', () => {
      // In Node environment without window.MediaSource, checkCompatibility returns false safely
      const result = MSEPlayer.checkCompatibility('video/mp4; codecs="avc1.640028"');
      expect(result.videoSupported).toBe(false);
      expect(result.audioSupported).toBe(false);
    });
  });
});
