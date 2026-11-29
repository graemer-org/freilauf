/**
 * What the companion page keeps on the phone (localStorage, this browser only): the circle, the
 * name and a random member id. Nothing else; nothing leaves the phone except into the circle.
 * Every access is guarded: private browsing or blocked storage means "remember nothing".
 */
import { generateMemberId, normaliseCircle, type Circle } from '@freilauf/p2p';

const KEY = 'freilauf.companion.v1';

export interface Saved {
  circle: Circle | null;
  name: string;
  memberId: string;
}

function storage(): Storage | null {
  try {
    const s = globalThis.localStorage;
    s.getItem(KEY);
    return s;
  } catch {
    return null;
  }
}

export function load(): Saved {
  const fresh: Saved = { circle: null, name: '', memberId: generateMemberId() };
  const raw = storage()?.getItem(KEY);
  if (!raw) return fresh;
  try {
    const v = JSON.parse(raw) as Partial<Saved>;
    let circle: Circle | null = null;
    if (v.circle && typeof v.circle === 'object') {
      try {
        circle = normaliseCircle(v.circle);
      } catch {
        circle = null;
      }
    }
    return {
      circle,
      name: typeof v.name === 'string' ? v.name.slice(0, 64) : '',
      memberId:
        typeof v.memberId === 'string' && /^[a-z0-9]{8,24}$/.test(v.memberId)
          ? v.memberId
          : fresh.memberId,
    };
  } catch {
    return fresh;
  }
}

/** True when it was written (the page may then drop the secret from the address bar). */
export function save(data: Saved): boolean {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}
