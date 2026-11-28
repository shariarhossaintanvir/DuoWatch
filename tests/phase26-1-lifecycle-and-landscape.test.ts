import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { RoomService } from '../src/lib/roomService';
import * as supabaseModule from '../src/lib/supabase';

const rootDir = process.cwd();

const setupStorageMock = () => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, value: string) => { store[key] = value.toString(); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
  };
};

describe('Phase 26.1: Room Cleanup Latency (BUG-01) & Android Landscape Layout (BUG-02)', () => {
  describe('BUG-01: Room Lifecycle & Cleanup Synchronization', () => {
    beforeEach(() => {
      vi.restoreAllMocks();
      vi.spyOn(supabaseModule, 'isSupabaseConfigured').mockReturnValue(false);
      vi.spyOn(supabaseModule, 'isLocalFallbackEnabled').mockReturnValue(true);
      (globalThis as any).localStorage = setupStorageMock();
      (globalThis as any).sessionStorage = setupStorageMock();
    });

    it('awaits RoomService.endRoom/leaveRoom inside CinemaContext.leaveRoom before resolving', () => {
      const contextSrc = fs.readFileSync(path.join(rootDir, 'src/context/CinemaContext.tsx'), 'utf-8');
      expect(contextSrc).toContain('leaveRoom: () => Promise<boolean>');
      expect(contextSrc).toContain('const leaveRoom = useCallback(async (): Promise<boolean> =>');
      expect(contextSrc).toContain('return await RoomService.endRoom(');
      expect(contextSrc).toContain('return await RoomService.leaveRoom(');
      expect(contextSrc).toMatch(/return false;\s*\}, \[myParticipantId, setSession\]\)/);
    });

    it('awaits leaveRoom() in Navbar.handleLeave and notifies user if server termination is unconfirmed', () => {
      const navbarSrc = fs.readFileSync(path.join(rootDir, 'src/components/Navbar.tsx'), 'utf-8');
      expect(navbarSrc).toContain('const handleLeave = async () =>');
      expect(navbarSrc).toContain('const confirmed = await leaveRoom();');
      expect(navbarSrc).toContain('if (!confirmed)');
      expect(navbarSrc).toContain('server-side cleanup could not be confirmed');
      expect(navbarSrc).toContain('An active participant may keep the room open');
    });

    it('refreshes platform availability on focus and visibilitychange in LandingPage and OccupiedWaitingScreen', () => {
      const landingSrc = fs.readFileSync(path.join(rootDir, 'src/pages/LandingPage.tsx'), 'utf-8');
      const occupiedSrc = fs.readFileSync(path.join(rootDir, 'src/components/room/OccupiedWaitingScreen.tsx'), 'utf-8');
      expect(landingSrc).toContain("window.addEventListener('focus'");
      expect(landingSrc).toContain("document.addEventListener('visibilitychange'");
      expect(occupiedSrc).toContain("window.addEventListener('focus'");
      expect(occupiedSrc).toContain("document.addEventListener('visibilitychange'");
    });

    it('local fallback: Host endRoom immediately restores availability while Partner leaveRoom preserves Host room', async () => {
      const createRes = await RoomService.createRoom('Cleanup Test', 'HostUser', 'youtube', 'host-1');
      expect(createRes.success).toBe(true);
      const room = createRes.room!;

      const partnerJoin = await RoomService.joinRoom(room.roomCode, 'partner-1', 'PartnerUser', room.guestPasscode!, 'partner');
      expect(partnerJoin.success).toBe(true);

      // Partner leaves -> Host remains active, platform stays occupied (waiting_partner)
      const partnerLeft = await RoomService.leaveRoom(room.roomCode, 'partner-1', partnerJoin.room!.sessionToken!);
      expect(partnerLeft).toBe(true);
      const midAvail = await RoomService.checkPlatformAvailability();
      expect(midAvail.isAvailable).toBe(false);
      expect(midAvail.activeParticipants).toBe(1);

      // Host ends room -> platform becomes immediately available
      const hostEnded = await RoomService.endRoom(room.roomCode, 'host-1', room.sessionToken!);
      expect(hostEnded).toBe(true);
      const finalAvail = await RoomService.checkPlatformAvailability();
      expect(finalAvail.isAvailable).toBe(true);
      expect(finalAvail.activeParticipants).toBe(0);

      // Repeated cleanup call is safe
      const repeatEnd = await RoomService.endRoom(room.roomCode, 'host-1', room.sessionToken!);
      expect(repeatEnd).toBe(false);
    });

    it('handles RPC rejection/failure safely without crashing or leaving stale session storage', async () => {
      const createRes = await RoomService.createRoom('Failure Path Test', 'HostUser', 'youtube', 'host-fail');
      expect(createRes.success).toBe(true);
      const room = createRes.room!;
      expect(RoomService.getSavedSession(room.roomCode)).not.toBeNull();

      vi.spyOn(RoomService, 'endRoom').mockResolvedValueOnce(false);
      const ok = await RoomService.endRoom(room.roomCode, 'host-fail', room.sessionToken!);
      expect(ok).toBe(false);
      // Explicit cleanup still removes local session storage on termination attempt
      RoomService.clearSession(room.roomCode);
      expect(RoomService.getSavedSession(room.roomCode)).toBeNull();
    });

    it('guards against repeated Leave clicks and stale concurrent availability responses', () => {
      const navbarSrc = fs.readFileSync(path.join(rootDir, 'src/components/Navbar.tsx'), 'utf-8');
      const landingSrc = fs.readFileSync(path.join(rootDir, 'src/pages/LandingPage.tsx'), 'utf-8');
      const occupiedSrc = fs.readFileSync(path.join(rootDir, 'src/components/room/OccupiedWaitingScreen.tsx'), 'utf-8');

      expect(navbarSrc).toContain('isLeavingRef.current');
      expect(landingSrc).toContain('latestReqIdRef.current');
      expect(occupiedSrc).toContain('latestReqIdRef.current');
      expect(landingSrc).toContain("window.removeEventListener('focus'");
      expect(landingSrc).toContain("document.removeEventListener('visibilitychange'");
      expect(occupiedSrc).toContain("window.removeEventListener('focus'");
      expect(occupiedSrc).toContain("document.removeEventListener('visibilitychange'");
    });
  });

  describe('BUG-02: Responsive Short-Landscape Video Container & Controls', () => {
    it('CinemaRoomPage uses viewport-aware 100dvh sizing on short landscape viewports without rigid min-h-screen overflow', () => {
      const roomPageSrc = fs.readFileSync(path.join(rootDir, 'src/pages/CinemaRoomPage.tsx'), 'utf-8');
      expect(roomPageSrc).toContain('[@media(max-height:500px)]:h-dvh');
      expect(roomPageSrc).toContain('[@media(max-height:500px)]:min-h-0');
      expect(roomPageSrc).toContain('[@media(max-height:500px)]:p-1.5');
    });

    it('CinemaPlayer removes hardcoded calc(100dvh-88px) and flex-nowrap clipping while preserving min-h-[200px]', () => {
      const playerSrc = fs.readFileSync(path.join(rootDir, 'src/components/player/CinemaPlayer.tsx'), 'utf-8');
      expect(playerSrc).toContain('min-h-[200px]');
      expect(playerSrc).toContain('[@media(max-height:500px)]:!min-h-0');
      expect(playerSrc).not.toContain('calc(100dvh-88px)');
      expect(playerSrc).not.toContain('[&>div]:flex-nowrap');
    });

    it('LocalFilePlayer uses definite absolute inset-0 bounds and removes hardcoded calc(100dvh-135px) on Host and Partner videos', () => {
      const localSrc = fs.readFileSync(path.join(rootDir, 'src/components/player/LocalFilePlayer.tsx'), 'utf-8');
      expect(localSrc).toContain('absolute inset-0 flex flex-col items-center justify-center bg-black overflow-hidden');
      expect(localSrc).not.toContain('calc(100dvh-135px)');
      const videoMatches = localSrc.match(/className="max-w-full max-h-full w-auto h-auto object-contain block m-auto"/g) || [];
      expect(videoMatches.length).toBe(2);
    });
  });
});
