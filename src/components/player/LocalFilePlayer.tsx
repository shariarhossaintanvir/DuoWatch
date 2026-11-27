import React, { useRef, useState, useEffect, useCallback } from 'react';
import { useCinema } from '../../context/CinemaContext';
import { Upload, Film, AlertTriangle, ShieldCheck, Play, Pause, RotateCcw, Volume2, Cpu } from 'lucide-react';
import { WebRTCDiagnosticsPanel } from './WebRTCDiagnosticsPanel';
import { MP4Demuxer } from '../../mp4/mp4Demuxer';
import type { DemuxedMovieInfo } from '../../mp4/mp4Demuxer';
import { MSEPlayer } from '../../mse/msePlayer';
import { ChunkReassembler } from '../../transport/chunkReassembler';
import { encodeFrame, decodeFrame, MessageType } from '../../protocol/binaryHeader';
import type { StreamOfferPayload, StreamAcceptPayload, SeekRequestPayload } from '../../protocol/types';
import type { FileStreamingMode } from '../../types/cinema';

export const LocalFilePlayer: React.FC = () => {
  const {
    session,
    mediaState,
    remoteMediaStream,
    remoteStreamRevision,
    localMediaStream,
    setLocalMediaStream,
    updateMediaState,
    playerVolume,
    isPlayerMuted,
    streamStats,
    sendBinaryData,
    sendSyncMessage,
    registerBinaryHandler,
    registerSyncHandler,
  } = useCinema();

  const isOwner = session?.role === 'owner';
  const fileInputRef = useRef<HTMLInputElement>(null);
  const hostVideoRef = useRef<HTMLVideoElement>(null);
  const guestVideoRef = useRef<HTMLVideoElement>(null);
  const capturedStreamRef = useRef<MediaStream | null>(null);

  // Synchronize player volume and mute state
  useEffect(() => {
    const video = isOwner ? hostVideoRef.current : guestVideoRef.current;
    if (video) {
      video.volume = playerVolume / 100;
      video.muted = isPlayerMuted;
    }
  }, [playerVolume, isPlayerMuted, isOwner]);

  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [fileObjectUrl, setFileObjectUrl] = useState<string | null>(null);
  const [hasCaptureStreamSupport, setHasCaptureStreamSupport] = useState<boolean>(true);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [isLocalPlaying, setIsLocalPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [sourceResolution, setSourceResolution] = useState<{ width: number; height: number } | null>(null);
  const [guestResolution, setGuestResolution] = useState<{ width: number; height: number } | null>(null);

  // Phase 23 Partner Playback & True Frame Presentation States
  const [_isVideoPlaying, setIsVideoPlaying] = useState<boolean>(false);
  const [isPlaybackUnlocked, setIsPlaybackUnlocked] = useState<boolean>(false);
  const [isAutoplayBlocked, setIsAutoplayBlocked] = useState<boolean>(false);
  const [presentedViaRvfc, setPresentedViaRvfc] = useState<boolean>(false);
  const [isMutedByPolicy, setIsMutedByPolicy] = useState<boolean>(false);
  const [isStreamMuted, setIsStreamMuted] = useState<boolean>(false);
  const [isAttemptingPlay, setIsAttemptingPlay] = useState<boolean>(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const playAttemptIdRef = useRef<number>(0);

  // --- Phase 25: Original Quality (Beta) Experimental Integration ---
  const isOriginalQualityBetaEnabled = import.meta.env.VITE_ENABLE_ORIGINAL_QUALITY_BETA === 'true';
  const [streamingMode, setStreamingMode] = useState<FileStreamingMode>('standard');
  const [isDemuxing, setIsDemuxing] = useState<boolean>(false);
  const [originalQualityActive, setOriginalQualityActive] = useState<boolean>(false);
  const [_originalBufferedSec, setOriginalBufferedSec] = useState<number>(0);

  const activeFileRef = useRef<File | null>(null);
  const demuxerRef = useRef<MP4Demuxer | null>(null);
  const demuxedInfoRef = useRef<DemuxedMovieInfo | null>(null);
  const currentStreamIdRef = useRef<string | null>(null);
  const generationIdRef = useRef<number>(1);
  const highestStreamedSegmentRef = useRef<number>(-1);
  const msePlayerRef = useRef<MSEPlayer | null>(null);
  const reassemblerRef = useRef<ChunkReassembler | null>(null);

  // Derived true frame presentation: verified by requestVideoFrameCallback OR inbound decoded frames
  const hasPresentedFrames =
    presentedViaRvfc ||
    Boolean(!isOwner && streamStats?.inbound?.framesDecoded && streamStats.inbound.framesDecoded > 0);

  // Feature detection for captureStream
  useEffect(() => {
    const testVideo = document.createElement('video');
    const hasCapture = Boolean(
      (testVideo as any).captureStream ||
      (testVideo as any).mozCaptureStream
    );
    setHasCaptureStreamSupport(hasCapture);
    if (!hasCapture && isOwner) {
      setStreamError('Your current browser does not support HTMLMediaElement.captureStream(). Please use Chrome, Edge, or Firefox for local file streaming.');
    }
  }, [isOwner]);

  // Clean up Object URL and captured media stream on unmount
  const fileObjectUrlRef = useRef<string | null>(null);
  useEffect(() => {
    fileObjectUrlRef.current = fileObjectUrl;
  }, [fileObjectUrl]);

  useEffect(() => {
    return () => {
      if (fileObjectUrlRef.current) {
        URL.revokeObjectURL(fileObjectUrlRef.current);
      }
      if (capturedStreamRef.current) {
        capturedStreamRef.current.getTracks().forEach(t => {
          try { t.stop(); } catch { }
        });
        capturedStreamRef.current = null;
      }
      if (msePlayerRef.current) {
        msePlayerRef.current.destroy();
        msePlayerRef.current = null;
      }
      setLocalMediaStream(null);
    };
  }, [setLocalMediaStream]);

  // Ensure fileObjectUrl is bound to hostVideoRef if mounted after selection
  useEffect(() => {
    if (isOwner && hostVideoRef.current && fileObjectUrl) {
      if (hostVideoRef.current.src !== fileObjectUrl) {
        hostVideoRef.current.src = fileObjectUrl;
        hostVideoRef.current.load();
      }
    }
  }, [isOwner, fileObjectUrl]);

  // --- Host Stream Capture Lifecycle Management (Standard Mode) ---
  const initializeStreamCapture = useCallback(() => {
    if (!hostVideoRef.current || !isOwner) return;
    const vid = hostVideoRef.current;

    if (vid.duration && !isNaN(vid.duration)) {
      setDuration(vid.duration);
    }
    const w = vid.videoWidth || 0;
    const h = vid.videoHeight || 0;
    if (w > 0 && h > 0) {
      setSourceResolution({ width: w, height: h });
    }

    if (streamingMode === 'original_quality') {
      return; // Handled by original quality pipeline
    }

    try {
      let stream = capturedStreamRef.current;
      if (!stream) {
        if (typeof (vid as any).captureStream === 'function') {
          stream = (vid as any).captureStream(30);
        } else if (typeof (vid as any).mozCaptureStream === 'function') {
          stream = (vid as any).mozCaptureStream(30);
        }
        capturedStreamRef.current = stream;
      }

      if (stream) {
        const videoTracks = stream.getVideoTracks();
        const audioTracks = stream.getAudioTracks();
        console.log(`[DuoWatch Diagnostics] Host captureStream: readyState=${vid.readyState}, videoTracks=${videoTracks.length}, audioTracks=${audioTracks.length}, size=${w}x${h}`);

        if (videoTracks[0] && 'contentHint' in videoTracks[0]) {
          try {
            (videoTracks[0] as any).contentHint = 'motion';
          } catch { }
        }

        setLocalMediaStream(stream);
        setStreamError(null);
      } else {
        setStreamError('Could not initialize media stream capture from selected video.');
      }
    } catch (err: any) {
      console.error('Error in captureStream:', err);
      setStreamError(`CaptureStream failed: ${err.message}`);
    }
  }, [isOwner, setLocalMediaStream, streamingMode]);

  // --- Partner True Frame Presentation Detection via requestVideoFrameCallback ---
  useEffect(() => {
    const video = guestVideoRef.current;
    if (!video || isOwner) return;

    let rVfcId: number | null = null;
    let active = true;

    if ('requestVideoFrameCallback' in HTMLVideoElement.prototype && typeof (video as any).requestVideoFrameCallback === 'function') {
      const onFrame = () => {
        if (!active) return;
        setPresentedViaRvfc(true);
        rVfcId = (video as any).requestVideoFrameCallback(onFrame);
      };
      rVfcId = (video as any).requestVideoFrameCallback(onFrame);
    } else {
      // Robust polling fallback for environments without rVFC
      const interval = window.setInterval(() => {
        if (!active || !video) return;
        if (typeof (video as any).getVideoPlaybackQuality === 'function') {
          const q = (video as any).getVideoPlaybackQuality();
          if (q && (q.totalVideoFrames > 0 || (q.droppedVideoFrames + q.totalVideoFrames > 0))) {
            setPresentedViaRvfc(true);
            return;
          }
        }
        if (video.videoWidth > 0 && video.videoHeight > 0 && !video.paused && video.currentTime > 0) {
          setPresentedViaRvfc(true);
        }
      }, 500);

      return () => {
        active = false;
        window.clearInterval(interval);
      };
    }

    return () => {
      active = false;
      if (rVfcId !== null && typeof (video as any).cancelVideoFrameCallback === 'function') {
        try {
          (video as any).cancelVideoFrameCallback(rVfcId);
        } catch { }
      }
    };
  }, [isOwner, remoteMediaStream, remoteStreamRevision, originalQualityActive]);

  // --- Partner Remote Stream Attachment & Track Event Handling (Standard Mode) ---
  useEffect(() => {
    if (isOwner || !guestVideoRef.current) return;
    if (originalQualityActive) return; // Handled by MSEPlayer in Original Quality mode

    const video = guestVideoRef.current;

    if (remoteMediaStream && remoteMediaStream.getVideoTracks().length > 0) {
      if (video.srcObject !== remoteMediaStream) {
        video.srcObject = remoteMediaStream;
      }
      const vTrack = remoteMediaStream.getVideoTracks()[0];
      setIsStreamMuted(vTrack.muted);

      const onUnmute = () => {
        console.log('[DuoWatch Diagnostics] Partner: Remote video track unmuted (media packets flowing).');
        setIsStreamMuted(false);
      };
      const onMute = () => {
        console.log('[DuoWatch Diagnostics] Partner: Remote video track muted (buffering/paused).');
        setIsStreamMuted(true);
      };
      const onEnded = () => {
        console.log('[DuoWatch Diagnostics] Partner: Remote video track ended.');
        setPresentedViaRvfc(false);
        setIsVideoPlaying(false);
      };

      vTrack.addEventListener('unmute', onUnmute);
      vTrack.addEventListener('mute', onMute);
      vTrack.addEventListener('ended', onEnded);

      // Attempt initial autoplay if not already unlocked
      if (!isPlaybackUnlocked && !isAttemptingPlay) {
        video.play().then(() => {
          setIsPlaybackUnlocked(true);
          setIsAutoplayBlocked(false);
          setIsVideoPlaying(true);
          setPlaybackError(null);
        }).catch(e => {
          console.warn('[DuoWatch Diagnostics] Guest autoplay prevented by browser policy (gesture required):', e);
          setIsAutoplayBlocked(true);
        });
      }

      return () => {
        vTrack.removeEventListener('unmute', onUnmute);
        vTrack.removeEventListener('mute', onMute);
        vTrack.removeEventListener('ended', onEnded);
      };
    } else {
      video.srcObject = null;
      setIsVideoPlaying(false);
      setPresentedViaRvfc(false);
    }
  }, [isOwner, remoteMediaStream, remoteStreamRevision, isPlaybackUnlocked, isAttemptingPlay, originalQualityActive]);

  // --- Synchronize Host local playback when remote play/pause/seek arrives from Partner ---
  useEffect(() => {
    if (!isOwner || !hostVideoRef.current) return;
    const vid = hostVideoRef.current;
    const action = mediaState.action;

    if (action === 'play' && vid.paused) {
      vid.play().then(() => {
        setIsLocalPlaying(true);
        initializeStreamCapture();
      }).catch(() => { });
    } else if (action === 'pause' && !vid.paused) {
      vid.pause();
      setIsLocalPlaying(false);
    } else if (action === 'seek' && typeof mediaState.currentTime === 'number') {
      if (Math.abs(vid.currentTime - mediaState.currentTime) > 1.5) {
        vid.currentTime = mediaState.currentTime;
        setCurrentTime(mediaState.currentTime);
      }
    }
  }, [isOwner, mediaState.action, mediaState.currentTime, mediaState.isPlaying, initializeStreamCapture]);

  // --- Synchronize Partner local playback element with room mediaState ---
  useEffect(() => {
    if (isOwner || !guestVideoRef.current) return;
    const vid = guestVideoRef.current;
    if (mediaState.isPlaying && vid.paused && isPlaybackUnlocked) {
      vid.play().catch(e => console.warn('[DuoWatch Diagnostics] Partner play on sync:', e));
    } else if (!mediaState.isPlaying && !vid.paused) {
      vid.pause();
    }
  }, [isOwner, mediaState.isPlaying, isPlaybackUnlocked]);

  // --- Phase 25: Original Quality (Beta) Chunk Transmission Engine ---
  const sendChunkedSegment = useCallback((type: MessageType, gen: number, segmentBytes: Uint8Array) => {
    const CHUNK_SIZE = 32 * 1024;
    let offset = 0;
    let seq = 0;
    while (offset < segmentBytes.byteLength) {
      const sliceEnd = Math.min(offset + CHUNK_SIZE, segmentBytes.byteLength);
      const chunk = segmentBytes.subarray(offset, sliceEnd);
      const frame = encodeFrame(type, gen, seq++, chunk);
      sendBinaryData(frame);
      offset = sliceEnd;
    }
  }, [sendBinaryData]);

  const streamSegmentRange = useCallback(async (startIdx: number, endIdx: number, gen: number) => {
    const demuxer = demuxerRef.current;
    if (!demuxer) return;

    for (let segIdx = startIdx; segIdx <= endIdx; segIdx++) {
      if (generationIdRef.current !== gen) break; // Seek occurred, abort outdated generation

      try {
        // Video segment
        const videoSeg = await demuxer.getMediaSegment('video', segIdx);
        if (generationIdRef.current !== gen) break;
        sendChunkedSegment(MessageType.SEGMENT_CHUNK, gen, videoSeg.segmentBytes);

        // Audio segment (if audio exists)
        const info = demuxedInfoRef.current;
        if (info?.audioSegments && segIdx < info.audioSegments.length) {
          const audioSeg = await demuxer.getMediaSegment('audio', segIdx);
          if (generationIdRef.current !== gen) break;
          sendChunkedSegment(MessageType.SEGMENT_CHUNK_AUDIO, gen, audioSeg.segmentBytes);
        }

        highestStreamedSegmentRef.current = Math.max(highestStreamedSegmentRef.current, segIdx);
      } catch (err) {
        console.warn(`Error streaming media segment ${segIdx}:`, err);
      }
    }
  }, [sendChunkedSegment]);

  // Host: Starts Original Quality Demuxing & Offers to Partner
  const startOriginalQualityPipeline = useCallback(async (file: File) => {
    try {
      setIsDemuxing(true);
      setStreamError(null);
      const demuxer = new MP4Demuxer(file);
      demuxerRef.current = demuxer;
      const info = await demuxer.initialize();
      demuxedInfoRef.current = info;
      setIsDemuxing(false);

      if (!info.videoTrack || !info.videoTrack.codec.toLowerCase().includes('avc1')) {
        setStreamError('Original Quality mode currently requires an H.264/AVC MP4 file. Falling back to Standard Sharing.');
        setStreamingMode('standard');
        return;
      }

      const streamId = `stream_${Date.now()}`;
      currentStreamIdRef.current = streamId;
      generationIdRef.current = 1;
      highestStreamedSegmentRef.current = -1;

      // Broadcast stream offer to Partner
      sendSyncMessage({
        type: 'original-stream-offer',
        senderId: session?.participantId,
        originalStreamPayload: {
          streamId,
          fileName: file.name,
          fileSize: file.size,
          duration: info.durationSec,
          videoTrack: info.videoTrack,
          audioTrack: info.audioTrack,
          totalSegments: info.videoSegments.length,
          segmentDurationSec: 3.0,
        } as StreamOfferPayload,
        fileMetadata: {
          name: file.name,
          size: file.size,
          type: file.type,
          duration: info.durationSec,
          streamingMode: 'original_quality',
        },
        timestamp: Date.now(),
      });
      setOriginalQualityActive(true);
    } catch (err: any) {
      console.error('Demuxer initialization failed:', err);
      setIsDemuxing(false);
      setStreamError(`Original Quality initialization failed: ${err.message}. Falling back to Standard.`);
      setStreamingMode('standard');
    }
  }, [sendSyncMessage, session?.participantId]);

  // Host: Listen for Partner Accept / Reject
  useEffect(() => {
    if (!isOwner) return;

    const unregAccept = registerSyncHandler('original-stream-accept', async () => {
      console.log('[DuoWatch Host] Partner accepted Original Quality stream. Transmitting init segments...');
      const info = demuxedInfoRef.current;
      const gen = generationIdRef.current;
      if (!info) return;

      // 1. Send Init Segments
      if (info.videoInitSegment) {
        const frame = encodeFrame(MessageType.STREAM_INIT_VIDEO, gen, 0, info.videoInitSegment);
        sendBinaryData(frame);
      }
      if (info.audioInitSegment) {
        const frame = encodeFrame(MessageType.STREAM_INIT_AUDIO, gen, 0, info.audioInitSegment);
        sendBinaryData(frame);
      }

      // 2. Transmit first 3 segments to build initial playback buffer
      streamSegmentRange(0, Math.min(2, info.videoSegments.length - 1), gen);
    });

    const unregReject = registerSyncHandler('original-stream-reject', (payload) => {
      const reason = payload.originalStreamPayload?.reason || 'Partner browser incompatible with MediaSource';
      console.warn('[DuoWatch Host] Partner rejected Original Quality stream:', reason);
      setStreamError(`Partner's browser cannot decode Original Quality format (${reason}). Reverting to Standard Sharing.`);
      setStreamingMode('standard');
      setOriginalQualityActive(false);
    });

    return () => {
      unregAccept();
      unregReject();
    };
  }, [isOwner, registerSyncHandler, sendBinaryData, streamSegmentRange]);

  // Partner: Listen for Stream Offer, Accept/Reject, & Initialize MSE
  useEffect(() => {
    if (isOwner) return;

    const unregOffer = registerSyncHandler('original-stream-offer', async (payload) => {
      const offer = payload.originalStreamPayload as StreamOfferPayload;
      if (!offer || !offer.videoTrack) return;

      const videoMime = `video/mp4; codecs="${offer.videoTrack.codec}"`;
      const audioMime = offer.audioTrack?.codec ? `audio/mp4; codecs="${offer.audioTrack.codec}"` : undefined;

      const { videoSupported, audioSupported } = MSEPlayer.checkCompatibility(videoMime, audioMime);

      if (!videoSupported) {
        console.warn('[DuoWatch Partner] Video codec not supported by MediaSource:', videoMime);
        sendSyncMessage({
          type: 'original-stream-reject',
          originalStreamPayload: {
            streamId: offer.streamId,
            reason: `Browser MediaSource cannot play video codec: ${offer.videoTrack.codec}`,
          },
          timestamp: Date.now(),
        });
        return;
      }

      // Cleanup existing MSEPlayer if any
      if (msePlayerRef.current) {
        msePlayerRef.current.destroy();
        msePlayerRef.current = null;
      }

      const mse = new MSEPlayer({
        videoCodec: videoMime,
        audioCodec: audioSupported ? audioMime : undefined,
        onReady: () => {
          console.log('[DuoWatch Partner] MSEPlayer ready, awaiting media chunks');
        },
        onError: (err) => {
          console.warn('[DuoWatch Partner] MSEPlayer runtime error:', err);
        },
        onBufferUpdate: (vSec, aSec) => {
          setOriginalBufferedSec(Math.min(vSec, aSec || vSec));
        },
      });

      if (guestVideoRef.current) {
        guestVideoRef.current.srcObject = null;
        mse.attach(guestVideoRef.current);
      }
      msePlayerRef.current = mse;

      const reassembler = new ChunkReassembler((seg) => {
        if (seg.type === MessageType.STREAM_INIT_VIDEO) {
          msePlayerRef.current?.setInitSegments(seg.data, undefined);
        } else if (seg.type === MessageType.STREAM_INIT_AUDIO) {
          msePlayerRef.current?.setInitSegments(undefined, seg.data);
        } else if (seg.type === MessageType.SEGMENT_CHUNK) {
          msePlayerRef.current?.appendVideo(seg.data);
        } else if (seg.type === MessageType.SEGMENT_CHUNK_AUDIO) {
          msePlayerRef.current?.appendAudio(seg.data);
        }
      });
      reassemblerRef.current = reassembler;

      setOriginalQualityActive(true);
      sendSyncMessage({
        type: 'original-stream-accept',
        originalStreamPayload: {
          streamId: offer.streamId,
          accepted: true,
          videoSupported,
          audioSupported,
        } as StreamAcceptPayload,
        timestamp: Date.now(),
      });
    });

    const unregSeek = registerSyncHandler('original-stream-seek', (payload) => {
      const seekPayload = payload.originalStreamPayload as SeekRequestPayload;
      if (!seekPayload) return;
      reassemblerRef.current?.setGenerationId(seekPayload.newGenerationId);
      msePlayerRef.current?.resetForSeek();
      if (guestVideoRef.current) {
        guestVideoRef.current.currentTime = seekPayload.targetTime;
      }
    });

    return () => {
      unregOffer();
      unregSeek();
    };
  }, [isOwner, registerSyncHandler, sendSyncMessage]);

  // Partner: Receive and Feed Binary Data Frames
  useEffect(() => {
    if (isOwner) return;

    const unregBinary = registerBinaryHandler((frameBytes: Uint8Array) => {
      try {
        const decoded = decodeFrame(frameBytes);
        reassemblerRef.current?.feedChunk(
          decoded.header.messageType,
          decoded.payload,
          decoded.header.generationId,
          decoded.header.sequenceNumber,
          decoded.header.messageType === MessageType.STREAM_INIT_VIDEO ||
          decoded.header.messageType === MessageType.STREAM_INIT_AUDIO
        );
      } catch (err) {
        console.warn('[DuoWatch Partner] Failed to decode binary frame:', err);
      }
    });

    return () => {
      unregBinary();
    };
  }, [isOwner, registerBinaryHandler]);

  // Host: Progressive buffer feeder during Original Quality playback
  useEffect(() => {
    if (!isOwner || !originalQualityActive || !isLocalPlaying) return;

    const interval = window.setInterval(() => {
      const info = demuxedInfoRef.current;
      const vid = hostVideoRef.current;
      if (!info || !vid) return;

      const curTime = vid.currentTime;
      const totalSegs = info.videoSegments.length;
      let targetSegIdx = 0;
      for (let i = 0; i < totalSegs; i++) {
        if (info.videoSegments[i].startTimeSec <= curTime + 12) {
          targetSegIdx = i;
        } else {
          break;
        }
      }

      if (targetSegIdx > highestStreamedSegmentRef.current && targetSegIdx < totalSegs) {
        const start = highestStreamedSegmentRef.current + 1;
        const end = Math.min(targetSegIdx, start + 2);
        streamSegmentRange(start, end, generationIdRef.current);
      }
    }, 1500);

    return () => window.clearInterval(interval);
  }, [isOwner, originalQualityActive, isLocalPlaying, streamSegmentRange]);

  // Partner playback control with bounded safety timeout & race protection (Phase 23 Repair)
  const handlePartnerPlay = async () => {
    const video = guestVideoRef.current;
    if (!video) return;

    const attemptId = ++playAttemptIdRef.current;
    setPlaybackError(null);
    setIsAttemptingPlay(true);

    if (!originalQualityActive && remoteMediaStream && video.srcObject !== remoteMediaStream) {
      video.srcObject = remoteMediaStream;
    }
    video.playsInline = true;

    // Race against 4000ms safety timeout to prevent UI deadlock
    let timeoutId: number | null = null;
    const timeoutPromise = new Promise<'timeout'>((resolve) => {
      timeoutId = window.setTimeout(() => resolve('timeout'), 4000);
    });

    try {
      video.volume = playerVolume / 100;
      video.muted = isPlayerMuted;

      let playResult: void | 'timeout';
      try {
        const rawPlay = video.play();
        if (rawPlay && typeof rawPlay.catch === 'function') {
          rawPlay.catch(() => { });
        }
        playResult = await Promise.race([rawPlay, timeoutPromise]);
      } catch (err: any) {
        if (err.name === 'NotAllowedError') {
          console.warn('[DuoWatch Diagnostics] Unmuted playback rejected by policy, playing muted...');
          video.muted = true;
          const rawMutedPlay = video.play();
          if (rawMutedPlay && typeof rawMutedPlay.catch === 'function') {
            rawMutedPlay.catch(() => { });
          }
          playResult = await Promise.race([rawMutedPlay, timeoutPromise]);
          if (playAttemptIdRef.current === attemptId && playResult !== 'timeout') {
            setIsMutedByPolicy(true);
          }
        } else {
          throw err;
        }
      }

      if (playAttemptIdRef.current !== attemptId) return;

      if (playResult === 'timeout') {
        console.warn('[DuoWatch Diagnostics] Playback attempt timed out waiting for frames from host.');
        setIsAttemptingPlay(false);
        return;
      }

      setIsPlaybackUnlocked(true);
      setIsAutoplayBlocked(false);
      setIsVideoPlaying(true);
      setPlaybackError(null);
      setIsAttemptingPlay(false);

      if (!mediaState.isPlaying) {
        updateMediaState({ action: 'play', isPlaying: true, currentTime: mediaState.currentTime || 0 });
      }
    } catch (err: any) {
      if (playAttemptIdRef.current !== attemptId) return;
      console.warn('[DuoWatch Diagnostics] Partner playback attempt error:', err);
      if (err.name === 'NotAllowedError') {
        setIsAutoplayBlocked(true);
        setPlaybackError(null);
      } else {
        setPlaybackError(err.message || 'Browser blocked media playback. Click Retry.');
      }
      setIsAttemptingPlay(false);
    } finally {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
    }
  };

  // Explicit user gesture handler to unmute audio safely without triggering browser media pause
  const handleUnmuteGesture = () => {
    const video = guestVideoRef.current;
    if (!video) return;
    try {
      video.muted = false;
      video.volume = playerVolume / 100;
      setIsMutedByPolicy(false);
      console.log('[DuoWatch Diagnostics] Audio unmuted successfully via explicit user gesture.');
    } catch (err) {
      console.warn('[DuoWatch Diagnostics] Error unmuting audio:', err);
    }
  };

  // Handle local video file selection
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('video/') && !/\.(mp4|webm|ogg|mkv|mov|m4v)$/i.test(file.name)) {
      setStreamError('Unsupported file type. Please select a valid video file (MP4, WebM, Ogg, MKV, MOV).');
      return;
    }

    setStreamError(null);
    setSelectedFileName(file.name);
    activeFileRef.current = file;

    if (fileObjectUrl) {
      URL.revokeObjectURL(fileObjectUrl);
    }
    if (capturedStreamRef.current) {
      capturedStreamRef.current.getTracks().forEach(t => {
        try { t.stop(); } catch { }
      });
      capturedStreamRef.current = null;
    }
    if (localMediaStream) {
      localMediaStream.getTracks().forEach(t => {
        try { t.stop(); } catch { }
      });
      setLocalMediaStream(null);
    }

    const objUrl = URL.createObjectURL(file);
    setFileObjectUrl(objUrl);
    setCurrentTime(0);
    setDuration(0);
    setSourceResolution(null);

    if (hostVideoRef.current) {
      hostVideoRef.current.src = objUrl;
      hostVideoRef.current.load();
    }

    if (streamingMode === 'original_quality') {
      startOriginalQualityPipeline(file);
    }
  };

  // Switch Streaming Mode between Standard and Original Quality (Beta)
  const handleModeSwitch = (newMode: FileStreamingMode) => {
    setStreamingMode(newMode);
    if (newMode === 'original_quality' && activeFileRef.current) {
      startOriginalQualityPipeline(activeFileRef.current);
    } else if (newMode === 'standard') {
      setOriginalQualityActive(false);
      demuxerRef.current = null;
      demuxedInfoRef.current = null;
      initializeStreamCapture();
      sendSyncMessage({
        type: 'media-sync',
        action: 'video_change',
        fileMetadata: {
          name: activeFileRef.current?.name || 'video.mp4',
          size: activeFileRef.current?.size || 0,
          type: activeFileRef.current?.type || 'video/mp4',
          streamingMode: 'standard',
        },
        timestamp: Date.now(),
      });
    }
  };

  // When Partner video metadata or dimensions change
  const handleGuestMetadata = () => {
    if (guestVideoRef.current) {
      const w = guestVideoRef.current.videoWidth || 0;
      const h = guestVideoRef.current.videoHeight || 0;
      if (w > 0 && h > 0) {
        setGuestResolution({ width: w, height: h });
      }
    }
  };

  // Host playback controls
  const toggleHostPlay = () => {
    if (!hostVideoRef.current || !isOwner) return;
    const vid = hostVideoRef.current;
    if (vid.paused) {
      vid.play().then(() => {
        setIsLocalPlaying(true);
        initializeStreamCapture();
        updateMediaState({ action: 'play', isPlaying: true, currentTime: vid.currentTime });
      }).catch(err => {
        console.warn('Host play error:', err);
      });
    } else {
      vid.pause();
      setIsLocalPlaying(false);
      updateMediaState({ action: 'pause', isPlaying: false, currentTime: vid.currentTime });
    }
  };

  const handleHostTimeUpdate = () => {
    if (!hostVideoRef.current) return;
    setCurrentTime(hostVideoRef.current.currentTime);
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!hostVideoRef.current || !isOwner) return;
    const seekTime = parseFloat(e.target.value);
    hostVideoRef.current.currentTime = seekTime;
    setCurrentTime(seekTime);
    updateMediaState({ action: 'seek', currentTime: seekTime, isPlaying: !hostVideoRef.current.paused });

    if (originalQualityActive) {
      const info = demuxedInfoRef.current;
      if (info) {
        const newGen = ++generationIdRef.current;
        sendSyncMessage({
          type: 'original-stream-seek',
          originalStreamPayload: {
            streamId: currentStreamIdRef.current,
            newGenerationId: newGen,
            targetTime: seekTime,
          } as SeekRequestPayload,
          timestamp: Date.now(),
        });

        let targetSegIdx = 0;
        for (let i = 0; i < info.videoSegments.length; i++) {
          if (info.videoSegments[i].startTimeSec <= seekTime) {
            targetSegIdx = i;
          } else {
            break;
          }
        }
        highestStreamedSegmentRef.current = targetSegIdx + 2;
        streamSegmentRange(targetSegIdx, Math.min(targetSegIdx + 2, info.videoSegments.length - 1), newGen);
      }
    }
  };

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const shouldShowOverlay =
    (!isPlaybackUnlocked && isAutoplayBlocked) ||
    playbackError !== null;

  return (
    <div className="relative w-full h-full flex flex-col items-center justify-center bg-black overflow-hidden select-none min-h-0">
      {/* Real-Time WebRTC Diagnostics Panel for Host & Partner */}
      <WebRTCDiagnosticsPanel
        hasPresentedFrames={hasPresentedFrames}
        isPlaybackUnlocked={isPlaybackUnlocked}
        isAutoplayBlocked={isAutoplayBlocked}
        isMutedByPolicy={isMutedByPolicy}
        isAttemptingPlay={isAttemptingPlay}
        videoRef={isOwner ? hostVideoRef : guestVideoRef}
      />

      {/* OWNER (HOST) VIEW */}
      {isOwner && (
        <div className="w-full h-full flex flex-col items-center justify-center min-h-0">
          {fileObjectUrl ? (
            <div className="relative w-full h-full flex items-center justify-center group min-h-0">
              <video
                ref={hostVideoRef}
                src={fileObjectUrl || undefined}
                onLoadedMetadata={() => {
                  initializeStreamCapture();
                  if (hostVideoRef.current) {
                    updateMediaState({
                      action: 'state_snapshot',
                      mode: 'local',
                      duration: hostVideoRef.current.duration || 0,
                      currentTime: 0,
                      isPlaying: false,
                    });
                  }
                }}
                onLoadedData={initializeStreamCapture}
                onCanPlay={initializeStreamCapture}
                onPlay={() => {
                  initializeStreamCapture();
                  setIsLocalPlaying(true);
                }}
                onPlaying={() => {
                  initializeStreamCapture();
                  setIsLocalPlaying(true);
                }}
                onPause={() => setIsLocalPlaying(false)}
                onTimeUpdate={handleHostTimeUpdate}
                playsInline
                className="max-w-full max-h-full [@media(max-height:500px)]:max-h-[calc(100dvh-135px)] w-auto h-auto object-contain block m-auto"
              />

              {/* Host Quality Badge & Mode Indicator */}
              <div className="absolute top-2 sm:top-4 left-2 sm:left-4 z-20 flex flex-wrap items-center gap-1.5 sm:gap-2">
                {sourceResolution && (
                  <div className="pointer-events-none flex items-center gap-1.5 sm:gap-2 bg-zinc-950/80 backdrop-blur-md border border-zinc-800 px-2.5 py-1 rounded-md text-[11px] font-mono text-zinc-300">
                    <span className="text-zinc-400">Source resolution:</span>
                    <span className="text-amber-400 font-medium tabular-nums">{sourceResolution.width}×{sourceResolution.height}</span>
                    <span className="text-zinc-600">·</span>
                    <span>{originalQualityActive ? 'Original quality (beta)' : sourceResolution.height >= 1080 ? '1080p' : `${sourceResolution.height}p`}</span>
                  </div>
                )}

                {/* Optional Mode Switcher Pill (if Beta is enabled) */}
                {isOriginalQualityBetaEnabled && (
                  <div className="flex items-center bg-zinc-950/80 backdrop-blur-md border border-zinc-800 p-0.5 rounded-lg text-xs">
                    <button
                      onClick={() => handleModeSwitch('standard')}
                      className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${streamingMode === 'standard' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'}`}
                    >
                      Standard
                    </button>
                    <button
                      onClick={() => handleModeSwitch('original_quality')}
                      disabled={isDemuxing}
                      className={`px-2.5 py-1 rounded-md flex items-center gap-1 transition-colors cursor-pointer ${streamingMode === 'original_quality' ? 'bg-zinc-800 text-amber-400 font-medium' : 'text-zinc-400 hover:text-zinc-200'}`}
                    >
                      <Cpu className="w-3 h-3" aria-hidden="true" />
                      <span>Original quality (beta)</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Host Floating Cinema Scrubber Overlay */}
              <div className="absolute bottom-2 sm:bottom-4 left-2 sm:left-4 right-2 sm:right-4 z-20 bg-zinc-950/90 backdrop-blur-md border border-zinc-800 p-2 sm:p-3 rounded-xl opacity-0 group-hover:opacity-100 transition-opacity flex flex-col gap-2">
                <div className="flex items-center gap-2 sm:gap-3">
                  <button
                    onClick={toggleHostPlay}
                    aria-label={isLocalPlaying ? 'Pause video' : 'Play video'}
                    className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 flex items-center justify-center transition-colors shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-amber-400 outline-none"
                  >
                    {isLocalPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5 fill-current" />}
                  </button>

                  <div className="flex-1 flex flex-col justify-center min-w-0">
                    <input
                      type="range"
                      min={0}
                      max={duration || 100}
                      step={0.1}
                      value={currentTime}
                      onChange={handleSeek}
                      aria-label="Seek time"
                      className="w-full accent-amber-400 cursor-pointer h-1.5 bg-zinc-800 rounded-lg appearance-none"
                    />
                    <div className="flex justify-between text-[11px] text-zinc-400 font-mono mt-1">
                      <span className="tabular-nums">{formatTime(currentTime)}</span>
                      <span className="truncate max-w-[120px] sm:max-w-[200px] text-zinc-300 font-sans">{selectedFileName}</span>
                      <span className="tabular-nums">{formatTime(duration)}</span>
                    </div>
                  </div>

                  <button
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="Change movie file"
                    className="text-xs text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-lg border border-zinc-800 flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-amber-400 outline-none"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">Change file</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            /* File Picker Empty State */
            <div className="flex flex-col items-center justify-center p-6 sm:p-8 text-center max-w-md">
              <div className="w-12 h-12 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-300 mb-4">
                <Film className="w-6 h-6" aria-hidden="true" />
              </div>
              <h3 className="text-lg font-semibold text-zinc-100 mb-1.5">Local file cinema</h3>
              <p className="text-xs sm:text-sm text-zinc-400 mb-5 leading-relaxed">
                Select a video file from your computer to stream directly to your partner in real time. Your local movie file isn’t uploaded to cloud storage.
              </p>

              {/* Streaming Mode Selector (when Beta flag is on) */}
              {isOriginalQualityBetaEnabled && (
                <div className="mb-5 w-full p-3 rounded-xl bg-zinc-900 border border-zinc-800 flex flex-col gap-2 text-left">
                  <span className="text-[11px] font-medium text-zinc-400">Streaming mode</span>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setStreamingMode('standard')}
                      className={`p-2.5 rounded-lg text-xs font-medium text-left border transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-amber-400 outline-none ${streamingMode === 'standard' ? 'border-zinc-700 bg-zinc-800 text-amber-300' : 'border-zinc-800/80 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700'}`}
                    >
                      <div className="font-medium text-zinc-200">Standard sharing</div>
                      <div className="text-[10px] text-zinc-400 mt-0.5">High compatibility WebRTC stream</div>
                    </button>
                    <button
                      onClick={() => setStreamingMode('original_quality')}
                      className={`p-2.5 rounded-lg text-xs font-medium text-left border transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-amber-400 outline-none ${streamingMode === 'original_quality' ? 'border-zinc-700 bg-zinc-800 text-amber-300' : 'border-zinc-800/80 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700'}`}
                    >
                      <div className="flex items-center gap-1.5 font-medium text-zinc-200">
                        <span>Original quality</span>
                        <span className="bg-zinc-800 text-amber-400 text-[9px] px-1.5 py-0.5 rounded font-mono">BETA</span>
                      </div>
                      <div className="text-[10px] text-zinc-400 mt-0.5">Lossless fMP4 chunk streaming</div>
                    </button>
                  </div>
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept="video/mp4,video/webm,video/ogg,video/mkv,video/*"
                onChange={handleFileChange}
                className="hidden"
              />

              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={!hasCaptureStreamSupport || isDemuxing}
                className="min-h-[44px] bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-medium text-sm px-5 py-2.5 rounded-xl flex items-center gap-2 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-amber-400 outline-none"
              >
                <Upload className="w-4 h-4" aria-hidden="true" />
                <span>{isDemuxing ? 'Analyzing movie...' : 'Select movie file'}</span>
              </button>

              <div className="flex items-center gap-1.5 text-xs text-zinc-400 mt-4">
                <ShieldCheck className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                <span>Direct peer to peer · Your local movie file isn’t uploaded to cloud storage</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* PARTNER (GUEST) VIEW */}
      {!isOwner && (
        <div className="w-full h-full flex items-center justify-center relative min-h-0">
          {(originalQualityActive || (remoteMediaStream && remoteMediaStream.getVideoTracks().length > 0)) ? (
            <div className="w-full h-full flex items-center justify-center relative min-h-0">
              <video
                ref={guestVideoRef}
                autoPlay
                playsInline
                onPlay={() => setIsVideoPlaying(true)}
                onPlaying={() => {
                  setIsVideoPlaying(true);
                  setIsPlaybackUnlocked(true);
                  setIsAutoplayBlocked(false);
                  setPlaybackError(null);
                  setIsAttemptingPlay(false);
                }}
                onLoadedMetadata={handleGuestMetadata}
                onResize={handleGuestMetadata}
                onPause={() => {
                  setIsVideoPlaying(false);
                }}
                onWaiting={() => {
                  console.log('[DuoWatch Diagnostics] Partner video waiting for incoming stream packets...');
                }}
                onStalled={() => {
                  console.log('[DuoWatch Diagnostics] Partner video stream stalled.');
                }}
                onError={() => {
                  const err = guestVideoRef.current?.error?.message || 'Media stream decode failed';
                  console.warn('[DuoWatch Diagnostics] Partner video error:', err);
                  setPlaybackError(`Video playback error: ${err}`);
                }}
                className="max-w-full max-h-full [@media(max-height:500px)]:max-h-[calc(100dvh-135px)] w-auto h-auto object-contain block m-auto"
              />

              {/* Partner Quality Badge */}
              <div className="absolute top-3 left-3 z-20 pointer-events-none flex items-center gap-1.5 bg-zinc-950/80 backdrop-blur-md border border-zinc-800 px-2.5 py-1 rounded-md text-[11px] font-mono text-zinc-300">
                <span className="text-zinc-400">Received resolution:</span>
                {originalQualityActive ? (
                  <>
                    <span className="font-medium text-amber-400">Original quality (beta)</span>
                    <span className="text-zinc-600">·</span>
                    <span>Lossless fMP4</span>
                  </>
                ) : ((streamStats?.inbound?.frameWidth && streamStats?.inbound?.frameHeight) || (guestResolution?.width && guestResolution?.height)) ? (
                  <>
                    <span className="text-amber-400 font-medium tabular-nums">
                      {streamStats?.inbound?.frameWidth || guestResolution?.width}×{streamStats?.inbound?.frameHeight || guestResolution?.height}
                    </span>
                    <span className="text-zinc-600">·</span>
                    <span>
                      {((streamStats?.inbound?.frameHeight || guestResolution?.height || 0) >= 1080)
                        ? '1080p'
                        : `${streamStats?.inbound?.frameHeight || guestResolution?.height}p`}
                    </span>
                  </>
                ) : (
                  <span className="text-zinc-400 font-medium">Unavailable</span>
                )}
              </div>

              {/* Partner Paused Indicator when Host pauses and stream is unlocked */}
              {!mediaState.isPlaying && isPlaybackUnlocked && !shouldShowOverlay && (
                <div className="absolute top-3 right-16 z-20 pointer-events-none flex items-center gap-1.5 bg-zinc-950/80 backdrop-blur-md border border-zinc-800 px-2.5 py-1 rounded-md text-[11px] font-mono text-amber-400 animate-in fade-in">
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Host paused cinema</span>
                </div>
              )}

              {/* Partner Buffering / Muted Stream Indicator */}
              {isStreamMuted && isPlaybackUnlocked && !shouldShowOverlay && !originalQualityActive && (
                <div className="absolute bottom-3 left-3 z-20 pointer-events-none flex items-center gap-2 bg-zinc-950/80 backdrop-blur-md border border-zinc-800 px-2.5 py-1 rounded-md text-[11px] font-mono text-zinc-300 animate-in fade-in">
                  <span className="w-2 h-2 rounded-full bg-amber-400" aria-hidden="true" />
                  <span>Buffering stream...</span>
                </div>
              )}

              {/* Non-Blocking Attempting Play Badge */}
              {isAttemptingPlay && !shouldShowOverlay && (
                <div className="absolute bottom-3 left-3 z-20 pointer-events-none flex items-center gap-2 bg-zinc-950/90 backdrop-blur-md border border-zinc-800 px-2.5 py-1 rounded-md text-[11px] font-mono text-amber-300 animate-in fade-in">
                  <Film className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span>Connecting to stream...</span>
                </div>
              )}

              {/* Explicit User Gesture Pill: Tap to Unmute Audio */}
              {isMutedByPolicy && isPlaybackUnlocked && !shouldShowOverlay && (
                <button
                  onClick={handleUnmuteGesture}
                  className="absolute bottom-6 left-1/2 -translate-x-1/2 z-30 min-h-[44px] bg-amber-500 hover:bg-amber-400 text-zinc-950 font-medium text-xs px-5 py-2.5 rounded-xl shadow-lg flex items-center gap-2 cursor-pointer transition-colors focus-visible:ring-2 focus-visible:ring-amber-400 outline-none"
                  aria-label="Tap to unmute movie audio"
                >
                  <Volume2 className="w-4 h-4" aria-hidden="true" />
                  <span>Tap to unmute audio</span>
                </button>
              )}

              {/* Action Overlay: Only for initial user gesture requirement or playback errors */}
              {shouldShowOverlay && (
                <div className="absolute inset-0 bg-black/85 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center z-30 animate-in fade-in duration-150">
                  <div className="w-12 h-12 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-300 mb-3">
                    <Film className="w-6 h-6" aria-hidden="true" />
                  </div>

                  {playbackError ? (
                    <>
                      <div className="flex items-center gap-1.5 text-red-400 mb-2 font-medium text-sm">
                        <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>Playback issue</span>
                      </div>
                      <p className="text-xs text-zinc-400 mb-4 max-w-sm leading-relaxed">
                        {playbackError}
                      </p>
                      <button
                        onClick={handlePartnerPlay}
                        disabled={isAttemptingPlay}
                        className="min-h-[40px] bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-amber-400 border border-zinc-700 font-medium text-xs px-5 py-2 rounded-xl transition-colors flex items-center gap-2 cursor-pointer focus-visible:ring-2 focus-visible:ring-amber-400 outline-none"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Retry playback</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <h4 className="text-sm font-semibold text-zinc-100 mb-1">
                        {originalQualityActive ? 'Incoming original quality stream' : 'Incoming movie stream'}
                      </h4>
                      <p className="text-xs text-zinc-400 mb-5 max-w-xs leading-relaxed">
                        {originalQualityActive
                          ? 'Host is streaming in original quality. Tap below to begin synchronized playback.'
                          : 'Host is streaming a video file. Tap below to begin synchronized playback.'}
                      </p>
                      <button
                        onClick={handlePartnerPlay}
                        disabled={isAttemptingPlay}
                        className="min-h-[44px] bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-zinc-950 font-medium text-sm px-6 py-2.5 rounded-xl transition-colors flex items-center gap-2 cursor-pointer focus-visible:ring-2 focus-visible:ring-amber-400 outline-none"
                      >
                        <Play className="w-4 h-4 fill-current" aria-hidden="true" />
                        <span>{isAttemptingPlay ? 'Starting video...' : 'Start playback'}</span>
                      </button>
                      <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 mt-4 font-mono">
                        <ShieldCheck className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                        <span>{originalQualityActive ? 'WebRTC DataChannel · Lossless fMP4' : 'Encrypted direct peer stream'}</span>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center p-6 sm:p-8 text-center max-w-sm">
              <div className="w-12 h-12 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-400 mb-3">
                <Film className="w-6 h-6" aria-hidden="true" />
              </div>
              <h3 className="text-sm font-semibold text-zinc-200 mb-1">Waiting for host video</h3>
              <p className="text-xs text-zinc-400 leading-relaxed">
                The cinema host is selecting a movie file. The stream will begin automatically once playback starts.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Error Banner */}
      {streamError && (
        <div className="absolute top-4 left-4 right-4 z-30 max-w-md mx-auto bg-zinc-900/95 border border-red-500/40 p-3 rounded-xl text-xs text-red-200 flex items-start gap-2 shadow-xl" role="alert">
          <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{streamError}</span>
        </div>
      )}
    </div>
  );
};
