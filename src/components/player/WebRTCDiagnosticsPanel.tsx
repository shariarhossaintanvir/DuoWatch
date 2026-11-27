import React, { useState, useEffect } from 'react';
import { useCinema } from '../../context/CinemaContext';
import { Activity, ChevronDown, ChevronUp, Radio, AlertCircle, CheckCircle2, Shield, Eye } from 'lucide-react';
import { computeDiagnosticStatus } from '../../lib/diagnostics';

interface VideoElementState {
  isMounted: boolean;
  readyState: number;
  paused: boolean;
  videoWidth: number;
  videoHeight: number;
  currentTime: number;
  isPlaying: boolean;
}

interface WebRTCDiagnosticsPanelProps {
  hasPresentedFrames: boolean;
  isPlaybackUnlocked: boolean;
  isAutoplayBlocked: boolean;
  isMutedByPolicy: boolean;
  isAttemptingPlay: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
}

export const WebRTCDiagnosticsPanel: React.FC<WebRTCDiagnosticsPanelProps> = ({
  hasPresentedFrames,
  isPlaybackUnlocked,
  isAutoplayBlocked,
  isMutedByPolicy,
  isAttemptingPlay,
  videoRef,
}) => {
  const {
    session,
    connectionStatus,
    streamStats,
    rttMs,
    localMediaStream,
    remoteMediaStream,
  } = useCinema();

  const isOwner = session?.role === 'owner';
  const [isExpanded, setIsExpanded] = useState<boolean>(false);

  // Poll video element state inside an effect to prevent accessing mutable refs during render
  const [elementState, setElementState] = useState<VideoElementState>({
    isMounted: false,
    readyState: 0,
    paused: true,
    videoWidth: 0,
    videoHeight: 0,
    currentTime: 0,
    isPlaying: false,
  });

  useEffect(() => {
    const updateElementState = () => {
      const vid = videoRef.current;
      if (!vid) {
        setElementState({
          isMounted: false,
          readyState: 0,
          paused: true,
          videoWidth: 0,
          videoHeight: 0,
          currentTime: 0,
          isPlaying: false,
        });
        return;
      }

      setElementState({
        isMounted: true,
        readyState: vid.readyState,
        paused: vid.paused,
        videoWidth: vid.videoWidth || 0,
        videoHeight: vid.videoHeight || 0,
        currentTime: vid.currentTime || 0,
        isPlaying: !vid.paused && vid.currentTime > 0,
      });
    };

    updateElementState();
    const interval = window.setInterval(updateElementState, 1000);
    return () => clearInterval(interval);
  }, [videoRef]);

  const localVideoTrack = localMediaStream?.getVideoTracks()[0] || null;
  const localAudioTrack = localMediaStream?.getAudioTracks()[0] || null;
  const remoteVideoTrack = remoteMediaStream?.getVideoTracks()[0] || null;
  const remoteAudioTrack = remoteMediaStream?.getAudioTracks()[0] || null;

  const decision = computeDiagnosticStatus({
    isOwner,
    connectionStatus,
    hasLocalVideoTrack: Boolean(localVideoTrack && localVideoTrack.readyState === 'live'),
    hasRemoteVideoTrack: Boolean(remoteVideoTrack && remoteVideoTrack.readyState === 'live'),
    outboundBytes: streamStats?.outbound?.bytesSent || 0,
    outboundFrames: streamStats?.outbound?.framesSent || 0,
    inboundBytes: streamStats?.inbound?.bytesReceived || 0,
    inboundFramesDecoded: streamStats?.inbound?.framesDecoded || 0,
    hasPresentedFrames,
    isAutoplayBlocked,
    isVideoPlaying: elementState.isPlaying,
    isAttemptingPlay,
  });

  return (
    <div className="absolute top-2 right-2 z-40 flex flex-col items-end select-none font-mono">
      {/* Collapsed Pill Button */}
      <button
        onClick={() => setIsExpanded(!isExpanded)}
        className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border backdrop-blur-md shadow-sm text-[10px] sm:text-[11px] transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-amber-400 outline-none ${decision.badgeBg}`}
        aria-label="Toggle WebRTC diagnostics panel"
      >
        <Activity className="w-3 h-3" aria-hidden="true" />
        <span className="font-medium">{decision.status}</span>
        {rttMs > 0 && <span className="opacity-80 tabular-nums">({rttMs} ms)</span>}
        {isExpanded ? <ChevronUp className="w-3 h-3" aria-hidden="true" /> : <ChevronDown className="w-3 h-3" aria-hidden="true" />}
      </button>

      {/* Expanded HUD Card */}
      {isExpanded && (
        <div className="mt-2 w-72 sm:w-80 bg-zinc-950/95 border border-zinc-800 rounded-xl shadow-2xl p-3 text-[11px] text-zinc-300 backdrop-blur-md flex flex-col gap-2.5 animate-in fade-in slide-in-from-top-1 duration-150">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-100 font-sans">
              <Radio className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
              <span>WebRTC diagnostics</span>
            </div>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400">
              {isOwner ? 'Host (sender)' : 'Partner (receiver)'}
            </span>
          </div>

          {/* Decision Status */}
          <div className="bg-zinc-900 border border-zinc-800 p-2 rounded-lg flex flex-col gap-1">
            <div className="flex items-center gap-1.5">
              {decision.status === 'PLAYBACK_WORKING' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
              )}
              <span className={`font-semibold text-xs ${decision.color}`}>{decision.label}</span>
            </div>
            <p className="text-[10px] text-zinc-400 leading-snug">{decision.message}</p>
          </div>

          {/* Connection & Network Grid */}
          <div className="grid grid-cols-2 gap-2 text-[10px]">
            <div className="bg-zinc-900 p-1.5 rounded border border-zinc-800">
              <span className="text-zinc-500 block">P2P state</span>
              <span className="font-medium text-zinc-200 capitalize">{connectionStatus || 'Unavailable'}</span>
            </div>
            <div className="bg-zinc-900 p-1.5 rounded border border-zinc-800">
              <span className="text-zinc-500 block">Connection RTT</span>
              <span className="font-medium text-zinc-200 tabular-nums">{rttMs > 0 ? `${rttMs} ms` : 'Unavailable'}</span>
            </div>
            <div className="bg-zinc-900 p-1.5 rounded border border-zinc-800">
              <span className="text-zinc-500 block">Negotiated codec</span>
              <span className="font-medium text-zinc-200">{streamStats?.codec || 'Unavailable'}</span>
            </div>
            <div className="bg-zinc-900 p-1.5 rounded border border-zinc-800">
              <span className="text-zinc-500 block">Security</span>
              <span className="font-medium text-emerald-400 flex items-center gap-1">
                <Shield className="w-2.5 h-2.5" aria-hidden="true" /> DTLS-SRTP
              </span>
            </div>
          </div>

          {/* Media Track States */}
          <div className="bg-zinc-900 p-2 rounded-lg border border-zinc-800 flex flex-col gap-1 text-[10px]">
            <span className="text-zinc-500 font-medium mb-0.5">Media tracks</span>
            {isOwner ? (
              <>
                <div className="flex justify-between">
                  <span>Local video:</span>
                  <span className={localVideoTrack ? 'text-emerald-400' : 'text-zinc-500'}>
                    {localVideoTrack ? `${localVideoTrack.readyState} (${localVideoTrack.muted ? 'muted' : 'active'})` : 'Unavailable'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Local audio:</span>
                  <span className={localAudioTrack ? 'text-emerald-400' : 'text-zinc-500'}>
                    {localAudioTrack ? `${localAudioTrack.readyState} (${localAudioTrack.muted ? 'muted' : 'active'})` : 'Unavailable'}
                  </span>
                </div>
              </>
            ) : (
              <>
                <div className="flex justify-between">
                  <span>Remote video:</span>
                  <span className={remoteVideoTrack ? 'text-emerald-400' : 'text-zinc-500'}>
                    {remoteVideoTrack ? `${remoteVideoTrack.readyState} (${remoteVideoTrack.muted ? 'muted' : 'active'})` : 'Unavailable'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Remote audio:</span>
                  <span className={remoteAudioTrack ? 'text-emerald-400' : 'text-zinc-500'}>
                    {remoteAudioTrack ? `${remoteAudioTrack.readyState} (${remoteAudioTrack.muted ? 'muted' : 'active'})` : 'Unavailable'}
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Telemetry Numbers */}
          <div className="bg-zinc-900 p-2 rounded-lg border border-zinc-800 flex flex-col gap-1 text-[10px]">
            <span className="text-zinc-500 font-medium mb-0.5">RTP stream metrics</span>
            {isOwner ? (
              <>
                <div className="flex justify-between">
                  <span>Frames sent:</span>
                  <span className="text-zinc-200 tabular-nums">
                    {streamStats?.outbound?.framesSent !== undefined ? streamStats.outbound.framesSent.toLocaleString() : 'Unavailable'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Bytes sent:</span>
                  <span className="text-zinc-200 tabular-nums">
                    {streamStats?.outbound?.bytesSent !== undefined ? `${((streamStats.outbound.bytesSent) / (1024 * 1024)).toFixed(2)} MB` : 'Unavailable'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Target bitrate:</span>
                  <span className="text-emerald-400 tabular-nums">
                    {streamStats?.outbound?.bitrateBps ? `${(streamStats.outbound.bitrateBps / 1_000_000).toFixed(2)} Mbps` : '5.00 Mbps (target)'}
                  </span>
                </div>
              </>
            ) : (
              <>
                <div className="flex justify-between">
                  <span>Bytes received:</span>
                  <span className="text-zinc-200 tabular-nums">
                    {streamStats?.inbound?.bytesReceived !== undefined ? `${((streamStats.inbound.bytesReceived) / (1024 * 1024)).toFixed(2)} MB` : 'Unavailable'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Frames decoded:</span>
                  <span className="text-emerald-400 font-semibold tabular-nums">
                    {streamStats?.inbound?.framesDecoded !== undefined ? streamStats.inbound.framesDecoded.toLocaleString() : 'Unavailable'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Frames dropped:</span>
                  <span className={`tabular-nums ${streamStats?.inbound?.framesDropped ? 'text-amber-400' : 'text-zinc-400'}`}>
                    {streamStats?.inbound?.framesDropped !== undefined ? streamStats.inbound.framesDropped.toLocaleString() : 'Unavailable'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Measured bitrate:</span>
                  <span className="text-emerald-400 tabular-nums">
                    {streamStats?.inbound?.bitrateBps ? `${(streamStats.inbound.bitrateBps / 1_000_000).toFixed(2)} Mbps` : 'Unavailable'}
                  </span>
                </div>
              </>
            )}
          </div>

          {/* HTML5 Video Element State */}
          <div className="bg-zinc-900 p-2 rounded-lg border border-zinc-800 flex flex-col gap-1 text-[10px]">
            <span className="text-zinc-500 font-medium mb-0.5 flex items-center gap-1">
              <Eye className="w-3 h-3 text-amber-400" aria-hidden="true" />
              <span>Video presentation engine</span>
            </span>
            <div className="flex justify-between">
              <span>Presented frames:</span>
              <span className={hasPresentedFrames ? 'text-emerald-400 font-semibold' : 'text-amber-400'}>
                {hasPresentedFrames ? 'Rendered' : 'Pending initial frame'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Element state:</span>
              <span className="text-zinc-200">
                {elementState.isMounted
                  ? `ReadyState ${elementState.readyState} · ${elementState.paused ? 'Paused' : 'Playing'}`
                  : 'Unmounted'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>{isOwner ? 'Source resolution:' : 'Received resolution:'}</span>
              <span className="text-zinc-200 tabular-nums">
                {isOwner
                  ? (elementState.videoWidth > 0 ? `${elementState.videoWidth}×${elementState.videoHeight}` : 'Unavailable')
                  : (streamStats?.inbound?.frameWidth && streamStats?.inbound?.frameHeight
                      ? `${streamStats.inbound.frameWidth}×${streamStats.inbound.frameHeight}`
                      : elementState.videoWidth > 0
                        ? `${elementState.videoWidth}×${elementState.videoHeight}`
                        : 'Unavailable')}
              </span>
            </div>
            {!isOwner && (
              <>
                <div className="flex justify-between">
                  <span>Playback unlocked:</span>
                  <span className={isPlaybackUnlocked ? 'text-emerald-400' : 'text-amber-400'}>
                    {isPlaybackUnlocked ? 'Unlocked' : 'Awaiting gesture'}
                  </span>
                </div>
                {isMutedByPolicy && (
                  <div className="flex justify-between text-amber-400">
                    <span>Audio policy:</span>
                    <span>Muted by browser (Tap to unmute)</span>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
