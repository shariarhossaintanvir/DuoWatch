/**
 * DuoWatch Phase 25 - Binary Chunk Reassembler
 *
 * Reassembles 32 KB SCTP frames into complete fMP4 initialization and media segments.
 * Strictly enforces generation ID to prevent stale segments from appearing after seeks.
 */

import { MessageType } from '../protocol/binaryHeader';

export interface CompletedSegment {
  type: MessageType;
  generationId: number;
  data: Uint8Array;
}

export class ChunkReassembler {
  private activeGenerationId = 1;
  private buffers: Map<string, { chunks: Uint8Array[]; receivedBytes: number }> = new Map();
  private onSegmentReady: (segment: CompletedSegment) => void;

  constructor(onSegmentReady: (segment: CompletedSegment) => void) {
    this.onSegmentReady = onSegmentReady;
  }

  public setGenerationId(generationId: number): void {
    if (generationId > this.activeGenerationId) {
      this.activeGenerationId = generationId;
      // Drop all in-flight partial buffers from previous generations
      this.buffers.clear();
    }
  }

  /**
   * Feed an incoming chunk. If it completes an fMP4 segment or is a single-chunk init segment,
   * emits it to onSegmentReady.
   */
  public feedChunk(
    type: MessageType,
    chunkData: Uint8Array,
    generationId: number,
    _sequenceNumber: number,
    isInitSegment: boolean = false
  ): void {
    if (generationId < this.activeGenerationId) {
      // Discard stale chunk from old seek generation
      return;
    }

    if (isInitSegment) {
      // Init segments are transmitted as contiguous complete buffers
      this.onSegmentReady({
        type,
        generationId,
        data: chunkData,
      });
      return;
    }

    // Key by message type + generation
    const key = `${type}_gen${generationId}`;
    let entry = this.buffers.get(key);
    if (!entry) {
      entry = { chunks: [], receivedBytes: 0 };
      this.buffers.set(key, entry);
    }

    entry.chunks.push(chunkData);
    entry.receivedBytes += chunkData.byteLength;

    // Check if chunk completes a valid fMP4 box by inspecting top-level box sizes
    const combined = this.tryAssemble(entry.chunks, entry.receivedBytes);
    if (combined) {
      this.buffers.delete(key);
      this.onSegmentReady({
        type,
        generationId,
        data: combined,
      });
    }
  }

  /**
   * Helper that checks if accumulated chunks form a complete moof + mdat sequence.
   */
  private tryAssemble(chunks: Uint8Array[], totalBytes: number): Uint8Array | null {
    if (chunks.length === 1 && this.isCompleteFmp4(chunks[0])) {
      return chunks[0];
    }

    // Merge chunks
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }

    if (this.isCompleteFmp4(merged)) {
      return merged;
    }

    return null;
  }

  private isCompleteFmp4(buffer: Uint8Array): boolean {
    if (buffer.byteLength < 16) return false;
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

    // Box 1: moof
    const moofSize = view.getUint32(0, false);
    if (moofSize > buffer.byteLength) return false;

    // Box 2: mdat
    if (buffer.byteLength < moofSize + 8) return false;
    const mdatSize = view.getUint32(moofSize, false);
    const expectedTotalSize = moofSize + mdatSize;

    return buffer.byteLength >= expectedTotalSize;
  }

  public reset(): void {
    this.buffers.clear();
  }
}
