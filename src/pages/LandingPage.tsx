import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Film,
  Monitor,
  ShieldCheck,
  Users,
  Lock,
  ArrowRight,
  Play,
  AlertCircle
} from 'lucide-react';
import { YoutubeIcon } from '../components/common/YoutubeIcon';
import { Navbar } from '../components/Navbar';
import { Footer } from '../components/common/Footer';
import { SEO } from '../components/common/SEO';
import { RoomService } from '../lib/roomService';
import type { PlatformAvailability } from '../types/cinema';

export const LandingPage: React.FC = () => {
  const navigate = useNavigate();
  const [quickRoomCode, setQuickRoomCode] = useState<string>('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [platformAvailability, setPlatformAvailability] = useState<PlatformAvailability | null>(null);
  const latestReqIdRef = React.useRef<number>(0);

  const checkAvailability = () => {
    const reqId = ++latestReqIdRef.current;
    RoomService.checkPlatformAvailability()
      .then((res) => {
        if (reqId === latestReqIdRef.current) setPlatformAvailability(res);
      })
      .catch((err) => {
        if (reqId === latestReqIdRef.current) {
          setPlatformAvailability({
            success: false,
            isAvailable: false,
            status: 'error',
            activeParticipants: 0,
            error: err?.message || 'Platform availability check failed.',
          });
        }
      });
  };

  useEffect(() => {
    let mounted = true;
    const initialReqId = ++latestReqIdRef.current;
    RoomService.checkPlatformAvailability()
      .then((res) => {
        if (mounted && initialReqId === latestReqIdRef.current) setPlatformAvailability(res);
      })
      .catch((err) => {
        if (mounted && initialReqId === latestReqIdRef.current) {
          setPlatformAvailability({
            success: false,
            isAvailable: false,
            status: 'error',
            activeParticipants: 0,
            error: err?.message || 'Platform availability check failed.',
          });
        }
      });

    const refresh = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const reqId = ++latestReqIdRef.current;
      RoomService.checkPlatformAvailability()
        .then((res) => {
          if (mounted && reqId === latestReqIdRef.current) setPlatformAvailability(res);
        })
        .catch(() => { });
    };

    const interval = window.setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);

    return () => {
      mounted = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  const handleQuickJoin = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = quickRoomCode.trim().toUpperCase();
    if (!cleanCode) {
      setJoinError('Please enter a cinema room code to join.');
      return;
    }
    if (cleanCode.length < 4) {
      setJoinError('Room codes are at least 4 characters (e.g. DUO-8X9K).');
      return;
    }
    setJoinError(null);
    navigate(`/join?code=${encodeURIComponent(cleanCode)}`);
  };

  const isOccupied = platformAvailability?.status === 'occupied';
  const isError = platformAvailability?.status === 'error';

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col justify-between selection:bg-amber-400 selection:text-zinc-950 overflow-x-clip font-sans antialiased">
      <SEO
        title="DuoWatch: Private Watch Party for Two"
        description="High-fidelity private watch party theater for exactly two people. Synchronized YouTube, P2P local file video streaming, and screen sharing."
        path="/"
      />

      {/* Global Navigation */}
      <Navbar />

      {/* Main Container */}
      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-12 sm:py-20 flex flex-col items-center text-center w-full">
        {/* Status Chip */}
        <div className="inline-flex items-center gap-2 bg-zinc-900 border border-zinc-800 px-3 py-1.5 rounded-full text-xs text-zinc-300 mb-6">
          {isOccupied ? (
            <>
              <span className="w-2 h-2 rounded-full bg-amber-400" aria-hidden="true" />
              <span>Platform occupied (2 of 2 active)</span>
            </>
          ) : isError ? (
            <>
              <AlertCircle className="w-3.5 h-3.5 text-zinc-400" aria-hidden="true" />
              <span>Platform verification unavailable</span>
            </>
          ) : (
            <>
              <Users className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
              <span>Strict two-participant session · Direct WebRTC</span>
            </>
          )}
        </div>

        {/* Hero Title */}
        <h1 className="text-3xl sm:text-5xl md:text-6xl font-semibold tracking-tight max-w-3xl leading-[1.15] mb-4 text-zinc-100">
          Synchronized cinema for <span className="text-amber-400">two</span>
        </h1>

        {/* Subtitle */}
        <p className="text-sm sm:text-base md:text-lg text-zinc-400 max-w-2xl mb-10 leading-relaxed font-normal">
          Watch synchronized YouTube videos, stream local files peer to peer, or share your screen with matching audio. No user accounts, cloud video storage, or subscription fees.
        </p>

        {/* Occupied Notification Banner */}
        {isOccupied && (
          <div className="w-full max-w-xl mb-6 p-4 rounded-xl bg-zinc-900/90 border border-amber-500/30 text-xs text-zinc-300 flex items-start gap-3 text-left">
            <Lock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-medium text-amber-300 mb-0.5">DuoWatch is currently occupied</p>
              <p className="text-zinc-400">Two people are watching together right now. Please try again when their session ends.</p>
            </div>
          </div>
        )}

        {/* Error Notification Banner */}
        {isError && (
          <div className="w-full max-w-xl mb-6 p-4 rounded-xl bg-zinc-900/90 border border-zinc-800 text-xs text-zinc-300 flex items-start gap-3 text-left">
            <AlertCircle className="w-4 h-4 text-zinc-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="flex-1 text-left">
              <p className="font-medium text-zinc-200 mb-0.5">Platform status unavailable</p>
              <p className="text-zinc-400">{platformAvailability?.error || 'Unable to verify cinema availability right now. Please retry shortly.'}</p>
            </div>
            <button
              onClick={checkAvailability}
              className="bg-zinc-800 hover:bg-zinc-700 text-amber-400 text-xs font-medium px-3 py-1.5 rounded-lg transition-colors shrink-0 focus-visible:ring-2 focus-visible:ring-amber-400 outline-none"
            >
              Retry
            </button>
          </div>
        )}

        {/* Primary Actions: Clear Create Room & Join Room */}
        <div className="w-full max-w-xl bg-zinc-900/80 border border-zinc-800/80 rounded-2xl p-4 sm:p-5 mb-4 shadow-xl">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end text-left">
            {/* Action 1: Create Room */}
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-zinc-300">Start new cinema</span>
              {isOccupied ? (
                <Link
                  to="/create"
                  className="w-full min-h-[44px] bg-zinc-800 border border-zinc-700 hover:bg-zinc-700 text-amber-300 font-medium text-sm px-4 py-2.5 rounded-xl flex items-center justify-center gap-2 transition-colors focus-visible:ring-2 focus-visible:ring-amber-400 outline-none"
                >
                  <Lock className="w-4 h-4 text-amber-400" aria-hidden="true" />
                  <span>Waiting room</span>
                </Link>
              ) : isError ? (
                <button
                  onClick={checkAvailability}
                  className="w-full min-h-[44px] bg-zinc-800 border border-zinc-700 hover:bg-zinc-700 text-zinc-200 font-medium text-sm px-4 py-2.5 rounded-xl flex items-center justify-center gap-2 transition-colors focus-visible:ring-2 focus-visible:ring-amber-400 outline-none"
                >
                  <AlertCircle className="w-4 h-4 text-zinc-400" aria-hidden="true" />
                  <span>Retry check</span>
                </button>
              ) : (
                <Link
                  to="/create"
                  className="w-full min-h-[44px] bg-amber-500 hover:bg-amber-400 active:bg-amber-500 text-zinc-950 font-medium text-sm px-4 py-2.5 rounded-xl flex items-center justify-center gap-2 transition-colors focus-visible:ring-2 focus-visible:ring-amber-400 outline-none shadow-sm"
                >
                  <Play className="w-4 h-4 fill-zinc-950" aria-hidden="true" />
                  <span>Create room</span>
                </Link>
              )}
            </div>

            {/* Action 2: Join Room with visible label */}
            <form onSubmit={handleQuickJoin} className="flex flex-col gap-2">
              <label htmlFor="quick-room-code" className="text-xs font-medium text-zinc-300">
                Join with room code
              </label>
              <div className="flex items-center gap-1.5 bg-zinc-950 border border-zinc-800 rounded-xl p-1 focus-within:border-amber-400/80 focus-within:ring-1 focus-within:ring-amber-400/80 transition-all">
                <input
                  id="quick-room-code"
                  type="text"
                  value={quickRoomCode}
                  onChange={(e) => {
                    setQuickRoomCode(e.target.value);
                    if (joinError) setJoinError(null);
                  }}
                  placeholder="DUO-8X9K"
                  className="bg-transparent text-sm text-zinc-100 placeholder-zinc-600 px-3 py-1.5 focus:outline-none flex-1 font-mono uppercase min-w-0"
                  aria-label="Room code"
                  autoComplete="off"
                  spellCheck="false"
                />
                <button
                  type="submit"
                  disabled={!quickRoomCode.trim()}
                  className="min-h-[36px] bg-zinc-800 hover:bg-zinc-700 active:bg-zinc-800 disabled:opacity-40 disabled:hover:bg-zinc-800 text-amber-400 text-xs font-medium px-3.5 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors shrink-0 focus-visible:ring-2 focus-visible:ring-amber-400 outline-none"
                  aria-label="Join room with entered code"
                >
                  <span>Join room</span>
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </form>
          </div>

          {/* Quick Join Error Message */}
          {joinError && (
            <div className="flex items-center gap-1.5 text-xs text-red-400 mt-3 text-left" role="alert">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{joinError}</span>
            </div>
          )}
        </div>

        <div className="mb-10 sm:mb-14" />

        {/* The 3 Watch Modes */}
        <div className="w-full grid grid-cols-1 md:grid-cols-3 gap-4 text-left mb-12 sm:mb-16">
          {/* Mode A: YouTube Together */}
          <div className="bg-zinc-900/60 border border-zinc-800/80 p-5 rounded-2xl transition-colors hover:border-zinc-700">
            <div className="w-9 h-9 rounded-lg bg-zinc-800 border border-zinc-700/60 text-zinc-300 flex items-center justify-center mb-4">
              <YoutubeIcon className="w-4 h-4 text-zinc-300" />
            </div>
            <h3 className="text-sm font-semibold text-zinc-100 mb-1.5">YouTube together</h3>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Synchronized YouTube playback with millisecond time alignment and shared play/pause controls.
            </p>
          </div>

          {/* Mode B: Local Video Streaming */}
          <div className="bg-zinc-900/60 border border-zinc-800/80 p-5 rounded-2xl transition-colors hover:border-zinc-700">
            <div className="w-9 h-9 rounded-lg bg-zinc-800 border border-zinc-700/60 text-zinc-300 flex items-center justify-center mb-4">
              <Film className="w-4 h-4 text-zinc-300" aria-hidden="true" />
            </div>
            <h3 className="text-sm font-semibold text-zinc-100 mb-1.5">Local file streaming</h3>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Select an MP4 or MKV movie on your device. Streamed peer to peer over WebRTC with zero cloud uploads.
            </p>
          </div>

          {/* Mode C: Screen Sharing */}
          <div className="bg-zinc-900/60 border border-zinc-800/80 p-5 rounded-2xl transition-colors hover:border-zinc-700">
            <div className="w-9 h-9 rounded-lg bg-zinc-800 border border-zinc-700/60 text-zinc-300 flex items-center justify-center mb-4">
              <Monitor className="w-4 h-4 text-zinc-300" aria-hidden="true" />
            </div>
            <h3 className="text-sm font-semibold text-zinc-100 mb-1.5">Screen sharing</h3>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Share any browser tab, window, or desktop screen with matching system audio.
            </p>
          </div>
        </div>

        {/* Verified Privacy & Architecture Architecture */}
        <div className="w-full bg-zinc-900/40 border border-zinc-800/80 rounded-2xl p-6 sm:p-7 text-left">
          <div className="flex items-center gap-2 mb-4">
            <ShieldCheck className="w-4 h-4 text-amber-400" aria-hidden="true" />
            <h2 className="text-xs font-semibold text-zinc-200">
              Direct privacy architecture
            </h2>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 text-xs text-zinc-400 leading-relaxed">
            <div>
              <span className="text-zinc-200 font-medium block mb-1">Strict two-person capacity</span>
              Limited to exactly two participants per room for privacy and synchronization.
            </div>
            <div>
              <span className="text-zinc-200 font-medium block mb-1">Direct WebRTC transport</span>
              Media streams travel directly between peers over encrypted DTLS-SRTP connections.
            </div>
            <div>
              <span className="text-zinc-200 font-medium block mb-1">Your local movie file isn’t uploaded to cloud storage</span>
              Local movie files are decoded and remuxed in-browser, then streamed directly peer to peer.
            </div>
            <div>
              <span className="text-zinc-200 font-medium block mb-1">No account required</span>
              Ephemeral watch sessions with cryptographically hashed room tokens.
            </div>
          </div>
        </div>
      </main>

      {/* Global Footer */}
      <Footer />
    </div>
  );
};