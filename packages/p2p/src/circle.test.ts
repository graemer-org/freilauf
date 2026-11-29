import { describe, expect, it } from 'vitest';
import {
  buildCircleAppLink,
  buildCircleLink,
  CIRCLE_SECRET_LENGTH,
  circleProof,
  circleRooms,
  DEFAULT_COMPANION_URL,
  formatCircleFragment,
  generateCircleSecret,
  isValidCircleSecret,
  normaliseCircle,
  parseCircleLink,
} from './circle';
import { ROOM_CODE_ALPHABET } from './roomCode';

/** Deterministic "random" bytes. */
function bytes(seed: number) {
  let x = seed;
  return (n: number) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      x = (x * 1103515245 + 12345) >>> 0;
      out[i] = x >>> 24;
    }
    return out;
  };
}

describe('circle secrets', () => {
  it('generates valid secrets of the alphabet, with a check symbol', () => {
    for (let seed = 1; seed < 50; seed++) {
      const s = generateCircleSecret(bytes(seed));
      expect(s).toHaveLength(CIRCLE_SECRET_LENGTH);
      expect([...s].every((c) => ROOM_CODE_ALPHABET.includes(c))).toBe(true);
      expect(isValidCircleSecret(s)).toBe(true);
      expect(isValidCircleSecret(s.toLowerCase())).toBe(true);
    }
  });

  it('catches every single wrong symbol and every swap of neighbours', () => {
    const s = generateCircleSecret(bytes(7));
    for (let i = 0; i < s.length; i++) {
      for (const c of ROOM_CODE_ALPHABET) {
        if (c === s[i]) continue;
        expect(isValidCircleSecret(s.slice(0, i) + c + s.slice(i + 1))).toBe(false);
      }
      if (i + 1 < s.length && s[i] !== s[i + 1]) {
        const swapped = s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2);
        expect(isValidCircleSecret(swapped)).toBe(false);
      }
    }
    expect(isValidCircleSecret(s.slice(1))).toBe(false);
    expect(isValidCircleSecret(`${s}A`)).toBe(false);
  });
});

describe('circle links', () => {
  const secret = generateCircleSecret(bytes(3));
  const circle = { name: 'Tuesday crew', secret };

  it('puts the secret in the fragment of the companion URL and of freilauf://circle', () => {
    const link = buildCircleLink(circle);
    expect(link.startsWith(`${DEFAULT_COMPANION_URL}#`)).toBe(true);
    const url = new URL(link);
    // Nothing secret before the fragment: browsers never send the fragment to the server.
    expect(url.pathname + url.search).not.toContain(secret);
    expect(url.hash).toBe(`#c=${secret}&n=Tuesday%20crew`);
    expect(buildCircleAppLink(circle)).toBe(`freilauf://circle#c=${secret}&n=Tuesday%20crew`);
    // Another base (the Docker web server), with a stale fragment replaced.
    expect(buildCircleLink(circle, 'https://bike.example.org/companion/#old')).toBe(
      `https://bike.example.org/companion/#c=${secret}&n=Tuesday%20crew`,
    );
  });

  it('round-trips name, relays and an own server through both link forms', () => {
    const full = {
      name: 'Café ⚡ Riders',
      secret,
      relayUrls: ['wss://relay.one.example', 'wss://relay.two.example/path'],
      signallingUrl: 'ws://127.0.0.1:8787',
    };
    for (const link of [buildCircleLink(full), buildCircleAppLink(full)]) {
      const parsed = parseCircleLink(link);
      expect(parsed).toEqual({ ok: true, circle: full });
    }
    expect(parseCircleLink(formatCircleFragment(full))).toEqual({ ok: true, circle: full });
    expect(parseCircleLink(`#${formatCircleFragment(full)}`)).toEqual({ ok: true, circle: full });
  });

  it('finds the link inside a message and normalises a lower-case secret', () => {
    const msg = `Join our circle: ${buildCircleLink(circle).replace(secret, secret.toLowerCase())} — see you!`;
    expect(parseCircleLink(msg)).toEqual({ ok: true, circle });
  });

  it('reports typos and things that are not circles', () => {
    const link = buildCircleLink(circle);
    const last = secret.at(-1)!;
    const typo = link.replace(secret, secret.slice(0, -1) + (last === 'A' ? 'B' : 'A'));
    expect(parseCircleLink(typo)).toEqual({ ok: false, reason: 'typo' });
    expect(parseCircleLink(link.replace(secret, secret.slice(2)))).toEqual({
      ok: false,
      reason: 'typo',
    });
    expect(parseCircleLink('freilauf://join/ABCDEF#GHJKMNPQRSTU')).toEqual({
      ok: false,
      reason: 'not-a-circle',
    });
    expect(parseCircleLink('hello')).toEqual({ ok: false, reason: 'not-a-circle' });
    expect(parseCircleLink(`${DEFAULT_COMPANION_URL}#n=x`)).toEqual({
      ok: false,
      reason: 'not-a-circle',
    });
    expect(parseCircleLink('x'.repeat(5000))).toEqual({ ok: false, reason: 'not-a-circle' });
  });

  it('sanitises names and drops unusable relays and servers', () => {
    const parsed = parseCircleLink(
      `#c=${secret}&n=${encodeURIComponent('\u0000Evil‮<b>name</b> that is far too long for anyone to read')}` +
        `&r=${encodeURIComponent('http://not-wss.example')}&r=${encodeURIComponent('wss://ok.example')}` +
        `&s=${encodeURIComponent('javascript:alert(1)')}&n=second`,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.circle.name).toBe('Evil<b>name</b> that is far too long for');
    expect(parsed.circle.name).not.toMatch(/[\u0000-\u001f‮]/);
    expect(parsed.circle.relayUrls).toEqual(['wss://ok.example']);
    expect(parsed.circle.signallingUrl).toBeUndefined();
    // No name: a neutral default.
    expect(normaliseCircle({ name: '  ', secret }).name).toBe('Friends');
  });
});

describe('derived rooms and proofs', () => {
  const secret = generateCircleSecret(bytes(11));

  it('derives stable room names that do not contain the secret', async () => {
    const a = await circleRooms(secret);
    const b = await circleRooms(secret.toLowerCase());
    expect(a).toEqual(b);
    expect(a.relayRoom).toMatch(/^[0-9a-f]{32}$/);
    // Accepted by the signalling server (ROOM_CODE_PATTERN) and long enough not to be guessed.
    expect(a.signallingRoom).toMatch(/^[A-Z0-9]{16}$/);
    expect(a.relayRoom).not.toContain(secret.toLowerCase());
    const other = await circleRooms(generateCircleSecret(bytes(12)));
    expect(other.relayRoom).not.toBe(a.relayRoom);
    expect(other.signallingRoom).not.toBe(a.signallingRoom);
  });

  it('proofs depend on the secret and the direction', async () => {
    const p = await circleProof(secret, 'peer-a', 'peer-b');
    expect(p).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(await circleProof(secret, 'peer-a', 'peer-b')).toBe(p);
    expect(await circleProof(secret, 'peer-b', 'peer-a')).not.toBe(p);
    expect(await circleProof(generateCircleSecret(bytes(13)), 'peer-a', 'peer-b')).not.toBe(p);
  });
});
