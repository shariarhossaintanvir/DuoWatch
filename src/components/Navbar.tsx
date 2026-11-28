import React, { useState, useEffect } from 'react';
import { useCinema } from '../context/CinemaContext';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { ParticipantCard } from './room/ParticipantCard';
import {
  Film,
  MessageSquare,
  LogOut,
  Sliders,
  Lightbulb,
  LightbulbOff,
  Share2,
  Menu,
  X,
  Home,
  Users,
  ShieldCheck,
  FileText,
  Play
} from 'lucide-react';

interface NavbarProps {
  onToggleChat?: () => void;
  isChatOpen?: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({ onToggleChat, isChatOpen }) => {
  const {
    session,
    leaveRoom,
    openSettings,
    openShareModal,
    cinemaLights,
    toggleCinemaLights,
    chatMessages
  } = useCinema();

  const navigate = useNavigate();
  const location = useLocation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState<boolean>(false);
  const isLeavingRef = React.useRef<boolean>(false);

  // Close mobile menu on route change
  useEffect(() => {
    setIsMobileMenuOpen(false);
  }, [location.pathname]);

  // Close mobile menu on Escape key press
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isMobileMenuOpen) {
        setIsMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMobileMenuOpen]);

  const handleLeave = async () => {
    if (isLeavingRef.current) return;
    const isOwner = session?.role === 'owner';
    const confirmMsg = isOwner
      ? 'Ending this watch party will terminate the private room and release the platform for new viewers. Are you sure you want to end this session?'
      : 'Are you sure you want to leave this private cinema session?';
    if (window.confirm(confirmMsg)) {
      isLeavingRef.current = true;
      try {
        const confirmed = await leaveRoom();
        if (!confirmed) {
          window.alert('Your local session has closed, but server-side cleanup could not be confirmed. Availability will update when the server confirms cleanup or inactive participant leases expire. An active participant may keep the room open.');
        }
        navigate('/');
      } finally {
        isLeavingRef.current = false;
      }
    }
  };

  return (
    <header className="w-full bg-zinc-950 border-b border-zinc-800/80 px-3 sm:px-6 py-2.5 [@media(max-height:500px)]:py-1 [@media(max-height:500px)]:px-3 flex items-center justify-between z-30 select-none relative font-sans">
      {/* Brand Logo */}
      <Link
        to="/"
        onClick={() => setIsMobileMenuOpen(false)}
        className="flex items-center gap-2.5 group shrink-0 focus-visible:ring-2 focus-visible:ring-amber-400 rounded-lg outline-none"
      >
        <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-amber-500 text-zinc-950 flex items-center justify-center font-bold shrink-0">
          <Film className="w-4 h-4" aria-hidden="true" />
        </div>
        <div className="flex flex-col text-left">
          <span className="text-sm sm:text-base font-semibold tracking-tight text-zinc-100 flex items-center gap-0.5">
            Duo<span className="text-amber-400">Watch</span>
          </span>
          <span className="text-[10px] text-zinc-500 -mt-0.5 font-normal hidden sm:inline">
            Private cinema for two
          </span>
        </div>
      </Link>

      {/* Center: In-Room Participants & Status */}
      {session && (
        <div className="hidden md:flex items-center gap-3">
          <ParticipantCard />
        </div>
      )}

      {/* Right Actions */}
      <div className="flex items-center gap-1.5 sm:gap-2">
        {session ? (
          <>
            {/* Share / Invite */}
            <button
              onClick={openShareModal}
              title="Invite cinema partner"
              aria-label="Invite cinema partner"
              className="bg-zinc-900 hover:bg-zinc-800 text-amber-400 border border-zinc-800 px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-amber-400 outline-none min-h-[36px]"
            >
              <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Invite</span>
            </button>

            {/* Toggle Cinema Lights */}
            <button
              onClick={toggleCinemaLights}
              title={cinemaLights ? 'Turn on lights' : 'Dim lights'}
              aria-label={cinemaLights ? 'Turn on cinema lights' : 'Dim cinema lights'}
              className="p-2 rounded-lg text-zinc-400 hover:text-amber-400 hover:bg-zinc-900 border border-zinc-800 transition-colors focus-visible:ring-2 focus-visible:ring-amber-400 outline-none min-w-[36px] min-h-[36px] flex items-center justify-center"
            >
              {cinemaLights ? <Lightbulb className="w-4 h-4 text-amber-400" aria-hidden="true" /> : <LightbulbOff className="w-4 h-4" aria-hidden="true" />}
            </button>

            {/* Toggle Chat */}
            {onToggleChat && (
              <button
                onClick={onToggleChat}
                title="Toggle chat sidebar"
                aria-label="Toggle chat sidebar"
                className={`relative p-2 rounded-lg border transition-colors focus-visible:ring-2 focus-visible:ring-amber-400 outline-none min-w-[36px] min-h-[36px] flex items-center justify-center ${isChatOpen
                  ? 'bg-amber-500 text-zinc-950 border-amber-500 font-medium'
                  : 'text-zinc-400 hover:text-zinc-100 bg-zinc-900 border-zinc-800'
                  }`}
              >
                <MessageSquare className="w-4 h-4" aria-hidden="true" />
                {chatMessages.length > 0 && !isChatOpen && (
                  <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-amber-400" aria-hidden="true" />
                )}
              </button>
            )}

            {/* Settings */}
            <button
              onClick={openSettings}
              title="Settings"
              aria-label="Open settings"
              className="p-2 rounded-lg text-zinc-400 hover:text-zinc-100 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 transition-colors focus-visible:ring-2 focus-visible:ring-amber-400 outline-none min-w-[36px] min-h-[36px] flex items-center justify-center"
            >
              <Sliders className="w-4 h-4" aria-hidden="true" />
            </button>

            {/* Leave Room */}
            <button
              onClick={handleLeave}
              title="Leave room"
              aria-label="Leave cinema room"
              className="p-2 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-zinc-900 border border-zinc-800 transition-colors ml-0.5 focus-visible:ring-2 focus-visible:ring-red-400 outline-none min-w-[36px] min-h-[36px] flex items-center justify-center"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
            </button>
          </>
        ) : (
          <>
            {/* Desktop Navigation Links */}
            <nav className="hidden md:flex items-center gap-6 text-xs font-medium text-zinc-400 mr-2" aria-label="Main navigation">
              <Link
                to="/"
                className={`transition-colors hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-amber-400 rounded outline-none ${location.pathname === '/' ? 'text-amber-400 font-semibold' : ''}`}
              >
                Home
              </Link>
              <Link
                to="/join"
                className={`transition-colors hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-amber-400 rounded outline-none ${location.pathname === '/join' ? 'text-amber-400 font-semibold' : ''}`}
              >
                Join room
              </Link>
              <Link
                to="/privacy"
                className={`transition-colors hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-amber-400 rounded outline-none ${location.pathname === '/privacy' ? 'text-amber-400 font-semibold' : ''}`}
              >
                Privacy policy
              </Link>
              <Link
                to="/terms"
                className={`transition-colors hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-amber-400 rounded outline-none ${location.pathname === '/terms' ? 'text-amber-400 font-semibold' : ''}`}
              >
                Terms and conditions
              </Link>
            </nav>

            <Link
              to="/create"
              className="hidden sm:inline-flex bg-amber-500 hover:bg-amber-400 active:bg-amber-500 text-zinc-950 font-medium text-xs px-3.5 py-1.5 rounded-lg transition-colors items-center gap-1.5 focus-visible:ring-2 focus-visible:ring-amber-400 outline-none min-h-[34px]"
            >
              <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
              <span>Create room</span>
            </Link>

            {/* Mobile Hamburger Menu Button */}
            <button
              type="button"
              onClick={() => setIsMobileMenuOpen(prev => !prev)}
              aria-label={isMobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={isMobileMenuOpen}
              className="md:hidden p-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 border border-zinc-800 transition-colors focus-visible:ring-2 focus-visible:ring-amber-400 outline-none min-w-[36px] min-h-[36px] flex items-center justify-center"
            >
              {isMobileMenuOpen ? <X className="w-5 h-5 text-amber-400" aria-hidden="true" /> : <Menu className="w-5 h-5" aria-hidden="true" />}
            </button>
          </>
        )}
      </div>

      {/* Mobile Navigation Dropdown (When !session) */}
      {!session && isMobileMenuOpen && (
        <>
          {/* Backdrop */}
          <div
            onClick={() => setIsMobileMenuOpen(false)}
            className="md:hidden fixed inset-0 top-[49px] bg-black/80 z-40 transition-opacity"
            aria-hidden="true"
          />

          {/* Drawer Menu */}
          <div
            className="md:hidden absolute top-full left-0 right-0 bg-zinc-950 border-b border-zinc-800 p-4 flex flex-col gap-2 z-50 text-left"
          >
            <Link
              to="/"
              onClick={() => setIsMobileMenuOpen(false)}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${location.pathname === '/'
                ? 'bg-zinc-900 text-amber-400 border border-zinc-800'
                : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                }`}
            >
              <Home className="w-4 h-4 text-amber-400" aria-hidden="true" />
              <span>Home</span>
            </Link>

            <Link
              to="/join"
              onClick={() => setIsMobileMenuOpen(false)}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${location.pathname === '/join'
                ? 'bg-zinc-900 text-amber-400 border border-zinc-800'
                : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                }`}
            >
              <Users className="w-4 h-4 text-zinc-400" aria-hidden="true" />
              <span>Join room</span>
            </Link>

            <Link
              to="/create"
              onClick={() => setIsMobileMenuOpen(false)}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium bg-amber-500 hover:bg-amber-400 text-zinc-950 transition-colors my-1"
            >
              <Play className="w-4 h-4 fill-current" aria-hidden="true" />
              <span>Create room</span>
            </Link>

            <div className="pt-2 border-t border-zinc-800 flex flex-col gap-1">
              <Link
                to="/privacy"
                onClick={() => setIsMobileMenuOpen(false)}
                className={`flex items-center gap-3 px-3 py-2 rounded-lg text-xs font-medium transition-colors ${location.pathname === '/privacy'
                  ? 'text-amber-400 font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
                  }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Privacy policy</span>
              </Link>

              <Link
                to="/terms"
                onClick={() => setIsMobileMenuOpen(false)}
                className={`flex items-center gap-3 px-3 py-2 rounded-lg text-xs font-medium transition-colors ${location.pathname === '/terms'
                  ? 'text-amber-400 font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
                  }`}
              >
                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Terms and conditions</span>
              </Link>
            </div>
          </div>
        </>
      )}
    </header>
  );
};
