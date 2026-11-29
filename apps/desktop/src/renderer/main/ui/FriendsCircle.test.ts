// Server-side render tests of the start screen's meeting point and the cheer UI (no DOM needed).
import { createElement, type ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { App, AppState, CompanionView } from '../appStore';
import { CommunityService } from '../../core/communityService';
import { DEFAULT_SETTINGS } from '../../../shared/contract';
import { CheerBubbleView, WatchingBadge } from './CheerUi';
import { FriendsSection } from './FriendsCircle';
import { AppContext } from './hooks';

const LINK =
  'https://graemer-org.github.io/freilauf/companion/#c=ABCDEFGHJKMNPQRSTUVWXYZ2&n=Tuesday%20crew';

function view(overrides: Partial<CompanionView> = {}): CompanionView {
  return {
    circles: [],
    activeId: null,
    prefs: { presence: false, allowWatch: false, muteCheers: false, showChalk: true },
    meetingPoint: { status: 'no-circle', note: null, members: [] },
    watching: [],
    bubble: null,
    tally: { count: 0, names: [] },
    publicCheers: 0,
    spectate: null,
    chalk: {
      shown: true,
      revision: 0,
      route: null,
      pill: null,
      tally: { count: 0, names: [] },
      canWrite: false,
    },
    push: {
      available: false,
      unavailable: null,
      notify: false,
      phones: [],
      lastSent: null,
      note: null,
    },
    ...overrides,
  };
}

function state(companion: CompanionView): AppState {
  return {
    ready: true,
    simMode: true,
    settings: structuredClone(DEFAULT_SETTINGS),
    live: null,
    picker: null,
    busy: {},
    rides: [],
    group: { phase: 'idle' },
    notices: [],
    overlayEditMode: false,
    simEffortW: 180,
    workouts: [],
    selectedWorkoutId: null,
    ftpOutcome: null,
    sharedWorkouts: [],
    sharingWorkoutId: null,
    groupCountdownS: null,
    community: new CommunityService({ storage: null }).view,
    lastButton: null,
    levers: null,
    routes: [],
    selectedRouteId: null,
    routeTrack: null,
    sharedRoutes: [],
    sharingRouteId: null,
    lastRide: null,
    companion,
  };
}

function render(c: CompanionView, el: ReactElement = createElement(FriendsSection)): string {
  const app = { store: createStore<AppState>(() => state(c)) } as unknown as App;
  return renderToString(createElement(AppContext.Provider, { value: app }, el));
}

const circle = {
  id: 'c1',
  name: 'Tuesday crew',
  link: LINK,
  appLink: 'freilauf://circle#c=ABCDEFGHJKMNPQRSTUVWXYZ2&n=Tuesday%20crew',
  ownServer: false,
};

describe('meeting point on the start screen', () => {
  it('no circle: create one or paste a link', () => {
    const html = render(view());
    expect(html).toContain('data-testid="circle-setup"');
    expect(html).toContain('data-testid="circle-create"');
    expect(html).toContain('data-testid="circle-join-input"');
    expect(html).not.toContain('data-testid="pref-presence"');
  });

  it('a circle, switched off: the three switches, off; no list', () => {
    const html = render(
      view({
        circles: [circle],
        activeId: 'c1',
        meetingPoint: { status: 'off', note: null, members: [] },
      }),
    );
    expect(html).toContain('Tuesday crew');
    expect(html).toContain('data-testid="meeting-off"');
    for (const id of ['pref-presence', 'pref-allow-watch', 'pref-mute-cheers']) {
      expect(html).toMatch(new RegExp(`data-testid="${id}"(?![^>]*checked)`));
    }
    expect(html).toContain('Show friends when I’m riding');
  });

  it('members with Ride along and Watch; names are text, never markup', () => {
    const html = render(
      view({
        circles: [circle],
        activeId: 'c1',
        prefs: { presence: true, allowWatch: true, muteCheers: false, showChalk: true },
        meetingPoint: {
          status: 'ready',
          note: null,
          members: [
            {
              id: 'a',
              name: '<img src=x>',
              phone: false,
              riding: true,
              status: 'Riding · 23 min',
              detail: 'Group ride',
              canJoin: true,
              canWatch: true,
            },
            {
              id: 'b',
              name: 'Sam',
              phone: true,
              riding: false,
              status: 'Online on a phone',
              detail: '',
              canJoin: false,
              canWatch: false,
            },
          ],
        },
      }),
    );
    expect(html).toContain('&lt;img src=x&gt;');
    expect(html).not.toContain('<img src=x>');
    expect(html.match(/data-testid="meeting-join"/g)).toHaveLength(1);
    expect(html.match(/data-testid="meeting-watch"/g)).toHaveLength(1);
    expect(html).toContain('Online on a phone');
  });

  it('watching a friend: riders and the five cheer buttons', () => {
    const html = render(
      view({
        circles: [circle],
        activeId: 'c1',
        prefs: { presence: true, allowWatch: false, muteCheers: false, showChalk: true },
        meetingPoint: { status: 'ready', note: null, members: [] },
        spectate: {
          memberId: 'a',
          name: 'Anna',
          status: 'watching',
          note: null,
          riders: [
            { peerId: 'p', name: 'Anna', powerW: 230, speedMps: 9, distanceM: 4200, gapM: 0 },
          ],
          cheerWaitMs: 0,
        },
      }),
    );
    expect(html).toContain('Watching Anna');
    for (const kind of ['clap', 'bell', 'flame', 'allez', 'thumbs'])
      expect(html).toContain(`data-testid="cheer-${kind}"`);
  });
});

describe('ride view: watching and the cheer bubble', () => {
  it('nothing when nobody watches or cheers', () => {
    expect(render(view(), createElement(WatchingBadge))).toBe('');
    expect(render(view(), createElement(CheerBubbleView))).toBe('');
  });

  it('"2 watching" and a bubble with the sender', () => {
    expect(render(view({ watching: ['Sam', 'Kim'] }), createElement(WatchingBadge))).toContain(
      '2 watching',
    );
    const html = render(
      view({
        bubble: {
          id: 3,
          kind: 'allez',
          emoji: '📣',
          text: 'Allez!',
          from: 'Sam',
          count: 2,
          shownAt: 0,
        },
      }),
      createElement(CheerBubbleView),
    );
    expect(html).toContain('Sam');
    expect(html).toContain('Allez!');
    expect(html).toContain('×2');
  });
});
