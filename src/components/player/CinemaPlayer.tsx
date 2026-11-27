import React, { useRef, useState, useEffect } from 'react';
import { useCinema } from '../../context/CinemaContext';
import { YouTubePlayer } from './YouTubePlayer';
import { LocalFilePlayer } from './LocalFilePlayer';
import { ScreenSharePlayer } from './ScreenSharePlayer';
import { PlayerControls } from './PlayerControls';

export const CinemaPlayer: React.FC = () => {
  const { mediaState, reactions, cinemaLights } = useCinema();
  const playerContainerRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  // Monitor Fullscreen changes
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const toggleFullscreen = async () => {
    if (!playerContainerRef.current) return;

    try {
      if (!document.fullscreenElement) {
        await playerContainerRef.current.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch (err) {
      console.warn('Fullscreen request failed:', err);
    }
  };

  return (
    <div
      ref={playerContainerRef}
      className={`relative w-full flex-1 flex flex-col bg-black rounded-xl overflow-hidden border transition-colors duration-300 min-h-0 [@media(max-height:500px)]:max-h-[calc(100dvh-88px)] [@media(max-height:500px)]:rounded-none sm:[@media(max-height:500px)]:rounded-lg ${cinemaLights ? 'border-zinc-800' : 'border-zinc-900'
        }`}
    >
      {/* Main Video Viewport - Preserves native aspect ratio with black letterbox padding only where required */}
      <div className="relative flex-1 w-full min-h-[200px] [@media(max-height:500px)]:!min-h-0 xs:[@media(min-height:501px)]:min-h-[240px] sm:[@media(min-height:501px)]:min-h-[300px] md:[@media(min-height:501px)]:min-h-[360px] bg-black flex items-center justify-center overflow-hidden min-h-0">
        {mediaState.mode === 'youtube' && <YouTubePlayer />}
        {mediaState.mode === 'local' && <LocalFilePlayer />}
        {mediaState.mode === 'screen' && <ScreenSharePlayer />}

        {/* Floating Emoji Reactions Overlay */}
        <div className="absolute inset-0 pointer-events-none z-30 overflow-hidden" aria-hidden="true">
          {reactions.map((r) => (
            <div
              key={r.id}
              style={{ left: `${r.xOffset}%` }}
              className="absolute bottom-12 text-3xl sm:text-4xl motion-safe:animate-bounce-float select-none drop-shadow-md flex flex-col items-center"
            >
              <span>{r.emoji}</span>
              <span className="text-[10px] text-zinc-300 bg-zinc-950/80 border border-white/10 px-1.5 py-0.5 rounded mt-1 font-mono">
                {r.senderName}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Cinema Player Controls */}
      <div className="w-full shrink-0 [@media(max-height:500px)]:[&>div]:flex-nowrap [@media(max-height:500px)]:[&>div]:py-0.5 [@media(max-height:500px)]:[&>div]:px-2.5 [@media(max-height:500px)]:[&>div]:gap-1.5 [&_button]:min-w-[36px] [&_button]:min-h-[36px] [&_button]:flex [&_button]:items-center [&_button]:justify-center">
        <PlayerControls
          onToggleFullscreen={toggleFullscreen}
          isFullscreen={isFullscreen}
        />
      </div>
    </div>
  );
};
