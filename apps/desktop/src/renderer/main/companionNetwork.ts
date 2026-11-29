import { GroupError, GroupRide, MeetingPoint, parseInvite, type Circle } from '@freilauf/p2p';
import type { CompanionNetwork } from './companionService';

/**
 * The circle's meeting point and ride rooms over the renderer's own WebRTC: the circle's relays
 * (default: the built-in list) or the own signalling server the circle names. Trystero is loaded
 * on first use, as for group rides.
 */
export const webRtcCompanionNetwork: CompanionNetwork = {
  openMeetingPoint: (options) => MeetingPoint.open(options),

  openWatchRoom: (circle: Circle, name: string) =>
    circle.signallingUrl
      ? GroupRide.create(name, { signallingUrl: circle.signallingUrl })
      : GroupRide.create(name, { relay: circle.relayUrls ? { relayUrls: circle.relayUrls } : {} }),

  async spectate(invite: string, name: string, circle: Circle) {
    const parsed = parseInvite(invite);
    if (!parsed.ok) throw new GroupError('invalid-room', 'Not an invite.');
    const { roomCode, secret, signallingUrl } = parsed.invite;
    if (secret) {
      return GroupRide.join(roomCode, name, {
        role: 'spectator',
        relay: { secret, ...(circle.relayUrls ? { relayUrls: circle.relayUrls } : {}) },
      });
    }
    if (!signallingUrl) throw new GroupError('invalid-secret', 'The invite has no secret.');
    return GroupRide.join(roomCode, name, { role: 'spectator', signallingUrl });
  },
};
