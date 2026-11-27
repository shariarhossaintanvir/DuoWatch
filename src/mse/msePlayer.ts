/**
 * DuoWatch Phase 25 - MSE SourceBuffer Coordinator
 *
 * Manages MediaSource lifecycle, dual SourceBuffers (video and audio),
 * sequential append queuing, updateend handling, QuotaExceededError recovery,
 * and proactive FIFO buffer eviction for Android Chrome.
 */

export interface MSEPlayerConfig {
  videoCodec: string; // e.g. 'video/mp4; codecs="avc1.640028"'
  audioCodec?: string; // e.g. 'audio/mp4; codecs="mp4a.40.2"'
  onReady: () => void;
  onError: (error: string) => void;
  onBufferUpdate?: (videoBufferedSec: number, audioBufferedSec: number) => void;
}

export class MSEPlayer {
  private mediaSource: MediaSource | null = null;
  private videoElement: HTMLVideoElement | null = null;
  private videoSourceBuffer: SourceBuffer | null = null;
  private audioSourceBuffer: SourceBuffer | null = null;
  private config: MSEPlayerConfig;

  // Append queues to guarantee strict sequential appends without InvalidStateError
  private videoQueue: Uint8Array[] = [];
  private audioQueue: Uint8Array[] = [];
  private isVideoUpdating = false;
  private isAudioUpdating = false;

  private isMediaSourceOpen = false;
  private pendingVideoInit: Uint8Array | null = null;
  private pendingAudioInit: Uint8Array | null = null;

  constructor(config: MSEPlayerConfig) {
    this.config = config;
  }

  /**
   * Checks runtime codec compatibility with MediaSource.isTypeSupported.
   */
  public static checkCompatibility(videoCodec: string, audioCodec?: string): {
    videoSupported: boolean;
    audioSupported: boolean;
  } {
    if (typeof window === 'undefined' || !('MediaSource' in window)) {
      return { videoSupported: false, audioSupported: false };
    }

    const videoSupported = MediaSource.isTypeSupported(videoCodec);
    const audioSupported = audioCodec ? MediaSource.isTypeSupported(audioCodec) : true;

    return { videoSupported, audioSupported };
  }

  /**
   * Attaches the MSE instance to an HTMLVideoElement.
   */
  public attach(videoElement: HTMLVideoElement): void {
    this.videoElement = videoElement;
    this.mediaSource = new MediaSource();

    this.mediaSource.addEventListener('sourceopen', this.onSourceOpen);
    this.mediaSource.addEventListener('sourceclose', this.onSourceClose);
    this.mediaSource.addEventListener('sourceended', this.onSourceEnded);

    videoElement.src = URL.createObjectURL(this.mediaSource);
  }

  private onSourceOpen = () => {
    this.isMediaSourceOpen = true;
    const ms = this.mediaSource;
    if (!ms) return;

    try {
      if (MediaSource.isTypeSupported(this.config.videoCodec)) {
        this.videoSourceBuffer = ms.addSourceBuffer(this.config.videoCodec);
        this.videoSourceBuffer.mode = 'segments';
        this.videoSourceBuffer.addEventListener('updateend', this.onVideoUpdateEnd);
        this.videoSourceBuffer.addEventListener('error', (e) => {
          this.config.onError(`Video SourceBuffer error: ${(e as any).message || 'unknown'}`);
        });
      } else {
        this.config.onError(`Video codec not supported by browser: ${this.config.videoCodec}`);
        return;
      }

      if (this.config.audioCodec && MediaSource.isTypeSupported(this.config.audioCodec)) {
        this.audioSourceBuffer = ms.addSourceBuffer(this.config.audioCodec);
        this.audioSourceBuffer.mode = 'segments';
        this.audioSourceBuffer.addEventListener('updateend', this.onAudioUpdateEnd);
        this.audioSourceBuffer.addEventListener('error', (e) => {
          this.config.onError(`Audio SourceBuffer error: ${(e as any).message || 'unknown'}`);
        });
      }

      this.config.onReady();

      // Flush pending init segments if already supplied
      if (this.pendingVideoInit) {
        this.appendVideo(this.pendingVideoInit);
        this.pendingVideoInit = null;
      }
      if (this.pendingAudioInit) {
        this.appendAudio(this.pendingAudioInit);
        this.pendingAudioInit = null;
      }
    } catch (err: any) {
      this.config.onError(`Failed to create SourceBuffers: ${err.message}`);
    }
  };

  private onSourceClose = () => {
    this.isMediaSourceOpen = false;
  };

  private onSourceEnded = () => {
    this.isMediaSourceOpen = false;
  };

  public setInitSegments(videoInit?: Uint8Array, audioInit?: Uint8Array): void {
    if (videoInit) {
      if (this.videoSourceBuffer && this.isMediaSourceOpen) {
        this.appendVideo(videoInit);
      } else {
        this.pendingVideoInit = videoInit;
      }
    }
    if (audioInit) {
      if (this.audioSourceBuffer && this.isMediaSourceOpen) {
        this.appendAudio(audioInit);
      } else {
        this.pendingAudioInit = audioInit;
      }
    }
  }

  public appendVideo(data: Uint8Array): void {
    this.videoQueue.push(data);
    this.processVideoQueue();
  }

  public appendAudio(data: Uint8Array): void {
    this.audioQueue.push(data);
    this.processAudioQueue();
  }

  private processVideoQueue(): void {
    if (!this.videoSourceBuffer || this.isVideoUpdating || this.videoQueue.length === 0) return;
    if (this.mediaSource?.readyState !== 'open') return;

    const chunk = this.videoQueue.shift();
    if (!chunk) return;

    try {
      this.isVideoUpdating = true;
      this.videoSourceBuffer.appendBuffer(chunk as any);
    } catch (err: any) {
      this.isVideoUpdating = false;
      if (err.name === 'QuotaExceededError') {
        console.warn('QuotaExceededError on video buffer! Triggering emergency eviction...');
        this.evictBuffer(true);
        // Re-insert chunk at front of queue to retry after eviction
        this.videoQueue.unshift(chunk);
      } else {
        this.config.onError(`Video appendBuffer failed: ${err.name} - ${err.message}`);
      }
    }
  }

  private processAudioQueue(): void {
    if (!this.audioSourceBuffer || this.isAudioUpdating || this.audioQueue.length === 0) return;
    if (this.mediaSource?.readyState !== 'open') return;

    const chunk = this.audioQueue.shift();
    if (!chunk) return;

    try {
      this.isAudioUpdating = true;
      this.audioSourceBuffer.appendBuffer(chunk as any);
    } catch (err: any) {
      this.isAudioUpdating = false;
      if (err.name === 'QuotaExceededError') {
        console.warn('QuotaExceededError on audio buffer!');
        this.evictBuffer(true);
        this.audioQueue.unshift(chunk);
      } else {
        this.config.onError(`Audio appendBuffer failed: ${err.name} - ${err.message}`);
      }
    }
  }

  private onVideoUpdateEnd = () => {
    this.isVideoUpdating = false;
    this.checkBufferStatus();
    this.processVideoQueue();
  };

  private onAudioUpdateEnd = () => {
    this.isAudioUpdating = false;
    this.checkBufferStatus();
    this.processAudioQueue();
  };

  /**
   * Evicts media in the past (older than currentTime - 15s) to stay strictly
   * within Android Chrome memory bounds.
   */
  public evictBuffer(forceEmergency = false): void {
    if (!this.videoElement) return;
    const curTime = this.videoElement.currentTime;
    const cutoff = forceEmergency ? Math.max(0, curTime - 5) : Math.max(0, curTime - 15);

    if (cutoff <= 2) return; // Not enough past media to evict

    if (this.videoSourceBuffer && !this.videoSourceBuffer.updating && this.mediaSource?.readyState === 'open') {
      try {
        const buffered = this.videoSourceBuffer.buffered;
        if (buffered.length > 0 && buffered.start(0) < cutoff) {
          this.videoSourceBuffer.remove(buffered.start(0), cutoff);
        }
      } catch (e) {
        console.warn('Video buffer eviction warning:', e);
      }
    }

    if (this.audioSourceBuffer && !this.audioSourceBuffer.updating && this.mediaSource?.readyState === 'open') {
      try {
        const buffered = this.audioSourceBuffer.buffered;
        if (buffered.length > 0 && buffered.start(0) < cutoff) {
          this.audioSourceBuffer.remove(buffered.start(0), cutoff);
        }
      } catch (e) {
        console.warn('Audio buffer eviction warning:', e);
      }
    }
  }

  /**
   * Resets / aborts active SourceBuffers during seeking to avoid playing stale media.
   */
  public resetForSeek(): void {
    this.videoQueue = [];
    this.audioQueue = [];

    if (this.videoSourceBuffer && this.mediaSource?.readyState === 'open') {
      try {
        if (this.videoSourceBuffer.updating) {
          this.videoSourceBuffer.abort();
        }
        this.isVideoUpdating = false;
      } catch { }
    }

    if (this.audioSourceBuffer && this.mediaSource?.readyState === 'open') {
      try {
        if (this.audioSourceBuffer.updating) {
          this.audioSourceBuffer.abort();
        }
        this.isAudioUpdating = false;
      } catch { }
    }
  }

  private checkBufferStatus(): void {
    if (!this.config.onBufferUpdate || !this.videoElement) return;
    const curTime = this.videoElement.currentTime;

    let videoBufferedSec = 0;
    if (this.videoSourceBuffer && this.videoSourceBuffer.buffered.length > 0) {
      const b = this.videoSourceBuffer.buffered;
      for (let i = 0; i < b.length; i++) {
        if (b.start(i) <= curTime && curTime <= b.end(i)) {
          videoBufferedSec = b.end(i) - curTime;
          break;
        }
      }
    }

    let audioBufferedSec = 0;
    if (this.audioSourceBuffer && this.audioSourceBuffer.buffered.length > 0) {
      const b = this.audioSourceBuffer.buffered;
      for (let i = 0; i < b.length; i++) {
        if (b.start(i) <= curTime && curTime <= b.end(i)) {
          audioBufferedSec = b.end(i) - curTime;
          break;
        }
      }
    }

    this.config.onBufferUpdate(videoBufferedSec, audioBufferedSec);
  }

  public getBufferedRanges(): { video: [number, number][]; audio: [number, number][] } {
    const video: [number, number][] = [];
    const audio: [number, number][] = [];

    if (this.videoSourceBuffer) {
      const b = this.videoSourceBuffer.buffered;
      for (let i = 0; i < b.length; i++) video.push([b.start(i), b.end(i)]);
    }
    if (this.audioSourceBuffer) {
      const b = this.audioSourceBuffer.buffered;
      for (let i = 0; i < b.length; i++) audio.push([b.start(i), b.end(i)]);
    }

    return { video, audio };
  }

  public destroy(): void {
    this.videoQueue = [];
    this.audioQueue = [];
    if (this.videoSourceBuffer) {
      try {
        this.videoSourceBuffer.removeEventListener('updateend', this.onVideoUpdateEnd);
      } catch { }
      this.videoSourceBuffer = null;
    }
    if (this.audioSourceBuffer) {
      try {
        this.audioSourceBuffer.removeEventListener('updateend', this.onAudioUpdateEnd);
      } catch { }
      this.audioSourceBuffer = null;
    }
    if (this.mediaSource) {
      try {
        this.mediaSource.removeEventListener('sourceopen', this.onSourceOpen);
        this.mediaSource.removeEventListener('sourceclose', this.onSourceClose);
        this.mediaSource.removeEventListener('sourceended', this.onSourceEnded);
      } catch { }
      this.mediaSource = null;
    }
    if (this.videoElement) {
      this.videoElement.src = '';
      this.videoElement = null;
    }
  }
}
