/**
 * The Freilauf companion page (docs/companion.md): open a circle link on a phone, see who of the
 * circle is riding, watch a ride live and cheer. No account, no Bluetooth, no server of ours:
 * the page talks to the friends' apps through the same relays (or own server) as the app.
 *
 * Screens are plain DOM (dom.ts — text only, never HTML from peers): welcome (no circle yet),
 * name, the meeting point, and the live view. They are kept as separate builders with an
 * `update()` so further panels — e.g. messages to a rider, or a remote for one's own ride — can
 * be added as screens or live-view sections without touching the others.
 */
import {
  CHALK_STYLES,
  CHALK_TEXT_MAX,
  CHEER_KINDS,
  CHEER_LABELS,
  parseCircleLink,
  sanitizeChalkText,
  type ChalkStyle,
  type Circle,
  type CheerKind,
} from '@freilauf/p2p';
import {
  forgetChalk,
  outboxRows,
  pointLabel,
  profileGeometry,
  routeCards,
  type OutboxRowModel,
} from './chalk';
import {
  boardCards,
  boardRelays,
  countText,
  loadBoardPrefs,
  MAP_HEIGHT,
  MAP_WIDTH,
  mapDots,
  saveBoardPrefs,
} from './boardModel';
import type { BoardSession } from './boardSession';
import { h, setText, svg } from './dom';
import { cleanName, cooldownText, liveModel, memberCards } from './model';
import {
  availabilityText,
  browserPushDeps,
  parseOpenFragment,
  PushController,
  type PushView,
} from './push';
import { CompanionSession, type Watch } from './session';
import { load, save, type Saved } from './store';
import './styles.css';

interface Screen {
  el: HTMLElement;
  update(): void;
  /** Part of the "Riding now" tab (its relay connections stay open while one is shown). */
  board?: true;
}

const root = document.getElementById('app')!;
let saved: Saved = load();
let session: CompanionSession | null = null;
let screen: Screen | null = null;
let installPrompt: { prompt(): Promise<unknown> } | null = null;
/** "Notify me when friends ride" for the stored circle. */
let push: PushController | null = null;
/** A tapped notification: watch this rider once they show up riding (for a little while). */
let pendingOpen: { watch: string; circle: string; until: number } | null = null;

function show(next: Screen): void {
  if (!next.board) closeBoard();
  screen = next;
  root.replaceChildren(next.el);
  next.update();
  window.scrollTo(0, 0);
}

function header(title: string, sub: Node | string | null, left?: HTMLElement): HTMLElement {
  return h(
    'header',
    { class: 'top' },
    left ??
      h('img', { class: 'mark', attrs: { src: './icon.svg', alt: '', width: '36', height: '36' } }),
    h('div', { class: 'top-text' }, h('h1', {}, title), sub ? h('p', { class: 'sub' }, sub) : null),
  );
}

// ─────────────────────────── welcome: no circle yet ───────────────────────────

function welcomeScreen(problem: string | null): Screen {
  const input = h('input', {
    testid: 'paste-input',
    attrs: {
      type: 'url',
      placeholder: 'https://…/companion/#c=…',
      autocomplete: 'off',
      'aria-label': 'Circle link',
    },
  });
  const error = h(
    'p',
    { class: 'error', testid: 'paste-error', attrs: { role: 'alert' } },
    problem ?? '',
  );
  const form = h(
    'form',
    {
      class: 'stack',
      on: {
        submit: (e) => {
          e.preventDefault();
          const parsed = parseCircleLink(input.value);
          if (!parsed.ok) {
            setText(
              error,
              parsed.reason === 'typo'
                ? 'The link is damaged — copy the whole link again.'
                : 'That is not a circle link.',
            );
            return;
          }
          adopt(parsed.circle);
        },
      },
    },
    h('label', { class: 'label' }, 'Paste the circle link a friend sent you', input),
    h(
      'button',
      { class: 'btn primary', testid: 'paste-go', attrs: { type: 'submit' } },
      'Open circle',
    ),
    error,
  );
  return {
    el: h(
      'section',
      { class: 'screen', testid: 'screen-welcome' },
      header('Freilauf companion', 'Watch your friends ride and cheer them on.'),
      tabs('circle'),
      h(
        'div',
        { class: 'card stack' },
        h(
          'p',
          {},
          'Open the circle link from a friend who rides with Freilauf. On an iPhone home-screen app, paste the link here once.',
        ),
        form,
      ),
    ),
    update() {},
  };
}

// ─────────────────────────── name ───────────────────────────

function nameScreen(circle: Circle, onDone: () => void): Screen {
  const input = h('input', {
    testid: 'name-input',
    attrs: {
      type: 'text',
      maxlength: '24',
      autocomplete: 'nickname',
      placeholder: 'Your name',
      'aria-label': 'Your name',
    },
  });
  input.value = saved.name;
  const go = h(
    'button',
    { class: 'btn primary', testid: 'name-save', attrs: { type: 'submit' } },
    'Enter the meeting point',
  );
  return {
    el: h(
      'section',
      { class: 'screen', testid: 'screen-name' },
      header(circle.name, 'You are invited to this circle.'),
      h(
        'form',
        {
          class: 'card stack',
          on: {
            submit: (e) => {
              e.preventDefault();
              const name = cleanName(input.value);
              if (!name) {
                input.focus();
                return;
              }
              saved = { ...saved, name };
              save(saved);
              session?.rename(name);
              push?.rename(name);
              onDone();
            },
          },
        },
        h('label', { class: 'label' }, 'Your name, as your friends will see it', input),
        go,
        h(
          'p',
          { class: 'hint' },
          'Kept on this phone only. Your friends in the circle see your name while this page is open; nothing else about you.',
        ),
      ),
    ),
    update() {},
  };
}

// ─────────────────────────── the meeting point ───────────────────────────

const STATUS_TEXT = {
  connecting: 'Connecting…',
  ready: 'Connected',
  retrying: 'Reconnecting…',
} as const;

function homeScreen(s: CompanionSession): Screen {
  const status = h('span', { class: 'pill', testid: 'status' });
  const list = h('ul', { class: 'members', testid: 'members' });
  const empty = h(
    'p',
    { class: 'empty', testid: 'members-empty' },
    'Nobody from your circle is online right now. Riders appear here as soon as they open Freilauf.',
  );
  const rows = new Map<
    string,
    {
      li: HTMLLIElement;
      name: HTMLElement;
      status: HTMLElement;
      detail: HTMLElement;
      btn: HTMLButtonElement;
    }
  >();
  const installBtn = h(
    'button',
    { class: 'btn small', testid: 'install', attrs: { type: 'button', hidden: '' } },
    'Install on this phone',
  );
  const chalkNote = h('p', { class: 'hint', testid: 'chalk-summary' });
  const notify = notifyCard();
  installBtn.addEventListener('click', () => void installPrompt?.prompt());
  const ios =
    /iPhone|iPad|iPod/.test(navigator.userAgent) &&
    !matchMedia('(display-mode: standalone)').matches;
  const el = h(
    'section',
    { class: 'screen', testid: 'screen-home' },
    header(s.circle.name, status),
    tabs('circle'),
    h('h2', { class: 'section' }, 'Meeting point'),
    list,
    empty,
    h('h2', { class: 'section' }, 'Notifications'),
    notify.el,
    h('h2', { class: 'section' }, 'Chalk on the road'),
    h(
      'div',
      { class: 'card stack chalk-card' },
      h(
        'p',
        {},
        'Write a short message on the road of a route — your friends see it painted on the tarmac when they ride past.',
      ),
      chalkNote,
      h(
        'button',
        {
          class: 'btn primary',
          testid: 'chalk-open',
          attrs: { type: 'button' },
          on: { click: () => show(routesScreen(s)) },
        },
        'Write on the road',
      ),
    ),
    h(
      'footer',
      { class: 'foot' },
      h(
        'p',
        { class: 'hint' },
        `You appear as ${saved.name}. `,
        h(
          'button',
          {
            class: 'link',
            testid: 'rename',
            attrs: { type: 'button' },
            on: { click: () => show(nameScreen(s.circle, () => show(homeScreen(s)))) },
          },
          'Change name',
        ),
      ),
      installBtn,
      ios
        ? h(
            'p',
            { class: 'hint' },
            'Tip: Share → “Add to Home Screen” keeps this page one tap away.',
          )
        : null,
      h(
        'button',
        {
          class: 'link danger',
          testid: 'forget',
          attrs: { type: 'button' },
          on: {
            click: () => {
              if (
                !confirm(`Leave “${s.circle.name}” on this phone? You need the link to come back.`)
              )
                return;
              s.close();
              session = null;
              void push?.forget();
              push = null;
              saved = { ...saved, circle: null };
              save(saved);
              forgetChalk();
              show(welcomeScreen(null));
            },
          },
        },
        'Leave this circle',
      ),
    ),
  );
  return {
    el,
    update() {
      setText(status, STATUS_TEXT[s.status]);
      status.dataset['state'] = s.status;
      notify.update();
      installBtn.hidden = installPrompt === null;
      const sent = outboxRows(s.outbox.list(Date.now()), s.routes);
      const waiting = sent.filter((r) => !r.delivered).length;
      setText(
        chalkNote,
        sent.length === 0
          ? ''
          : waiting > 0
            ? `${waiting} of your messages ${waiting === 1 ? 'is' : 'are'} waiting to be delivered.`
            : `Your ${sent.length === 1 ? 'message was' : `${sent.length} messages were`} delivered.`,
      );
      chalkNote.hidden = sent.length === 0;
      const cards = memberCards(s.members(), Date.now());
      empty.hidden = cards.length > 0 || s.status !== 'ready';
      const seen = new Set<string>();
      cards.forEach((c, i) => {
        seen.add(c.id);
        let row = rows.get(c.id);
        if (!row) {
          const name = h('strong', {});
          const st = h('span', { class: 'status' });
          const detail = h('span', { class: 'detail' });
          const btn = h(
            'button',
            { class: 'btn primary small', testid: 'watch', attrs: { type: 'button' } },
            'Watch',
          );
          btn.addEventListener('click', () => {
            const m = s.members().find((x) => x.id === c.id);
            if (!m) return;
            s.startWatching(m);
            show(liveScreen(s));
          });
          const li = h(
            'li',
            { class: 'member', testid: 'member' },
            h('span', { class: 'dot', attrs: { 'aria-hidden': 'true' } }),
            h('div', { class: 'member-text' }, name, st, detail),
            btn,
          );
          row = { li, name, status: st, detail, btn };
          rows.set(c.id, row);
        }
        setText(row.name, c.name);
        setText(row.status, c.status);
        setText(row.detail, c.detail);
        row.detail.hidden = c.detail === '';
        row.btn.hidden = !c.watchable;
        row.li.dataset['name'] = c.name;
        row.li.dataset['state'] = c.riding ? 'riding' : 'idle';
        if (list.children[i] !== row.li) list.insertBefore(row.li, list.children[i] ?? null);
      });
      for (const [id, row] of rows) {
        if (!seen.has(id)) {
          row.li.remove();
          rows.delete(id);
        }
      }
    },
  };
}

// ─────────────────────────── notifications (ADR 0015) ───────────────────────────

function notifyText(v: PushView): string {
  if (v.enabled) {
    return v.knownTo.length > 0
      ? `On. Known to ${v.knownTo.map((n) => `${n}’s app`).join(', ')}.`
      : 'On. Waiting for a friend’s app to be online in the meeting point to hand it over — keep this page open for a moment then.';
  }
  return 'Get a notification on this phone when a friend of the circle starts a ride — from friends who switched on “Tell friends’ phones when I start riding” in their app.';
}

function notifyCard(): Screen {
  const toggle = h('input', {
    class: 'switch',
    testid: 'push-toggle',
    attrs: { type: 'checkbox', role: 'switch', 'aria-describedby': 'push-status' },
  });
  const status = h('p', { class: 'hint', testid: 'push-status', attrs: { id: 'push-status' } });
  const hint = h('p', { class: 'callout', testid: 'push-hint' });
  const error = h('p', { class: 'error', testid: 'push-error', attrs: { role: 'alert' } });
  toggle.addEventListener('change', () => {
    if (!push) return;
    void (toggle.checked ? push.enable() : push.disable());
  });
  const el = h(
    'div',
    { class: 'card stack notify-card', testid: 'push-card' },
    h(
      'label',
      { class: 'switch-row' },
      h('span', { class: 'switch-label' }, 'Notify me when friends ride'),
      toggle,
    ),
    status,
    hint,
    error,
    h(
      'p',
      { class: 'hint small' },
      'The notification goes through this browser’s push service, encrypted: it sees when, not what. Friends’ apps in the circle keep this phone’s push address until you switch this off.',
    ),
  );
  return {
    el,
    update() {
      const v = push?.view();
      if (!v) {
        el.hidden = true;
        return;
      }
      el.hidden = false;
      const usable = v.availability === 'ok';
      el.dataset['state'] = v.enabled && usable ? 'on' : usable ? 'off' : v.availability;
      toggle.checked = v.enabled && usable;
      toggle.disabled = !usable || v.busy;
      setText(status, usable ? notifyText(v) : '');
      status.hidden = !usable;
      setText(hint, availabilityText(v.availability));
      hint.hidden = usable;
      setText(error, v.error ?? '');
      error.hidden = !v.error;
    },
  };
}

/** After a notification tap: watch the rider as soon as they are in the meeting point riding. */
function drivePendingOpen(): void {
  const p = pendingOpen;
  if (!p || !session || !push?.circleTag) return;
  if (Date.now() > p.until || push.circleTag !== p.circle) {
    pendingOpen = null;
    return;
  }
  const card = memberCards(session.members(), Date.now()).find((c) => c.id === p.watch);
  if (!card) return;
  pendingOpen = null;
  const m = session.members().find((x) => x.id === p.watch);
  if (!card.watchable || !m) return; // riding without watching allowed: the meeting point shows them
  session.startWatching(m);
  show(liveScreen(session));
}

// ─────────────────────────── chalk on the road ───────────────────────────

const STYLE_LABEL: Record<ChalkStyle, string> = {
  white: 'White',
  yellow: 'Yellow',
  pink: 'Pink',
  blue: 'Blue',
  green: 'Green',
};

function backButton(label: string, onClick: () => void): HTMLButtonElement {
  return h(
    'button',
    {
      class: 'back',
      testid: 'back',
      attrs: { type: 'button', 'aria-label': label },
      on: { click: onClick },
    },
    '‹',
  );
}

/** Your messages and their delivery state ("Waiting to be delivered", "Delivered to Anna"). */
function outboxList(): { el: HTMLUListElement; update(rows: OutboxRowModel[]): void } {
  const el = h('ul', { class: 'outbox', testid: 'outbox' });
  return {
    el,
    update(rows) {
      const key = rows.map((r) => `${r.id}:${r.state}`).join('|');
      if (el.dataset['key'] === key) return;
      el.dataset['key'] = key;
      el.replaceChildren(
        ...rows.map((r) =>
          h(
            'li',
            {
              class: 'outbox-row',
              testid: 'outbox-row',
              attrs: { 'data-state': r.delivered ? 'delivered' : 'waiting', 'data-text': r.text },
            },
            h('span', { class: 'outbox-text' }, r.text),
            h('span', { class: 'detail' }, r.where),
            h(
              'span',
              {
                class: `outbox-state${r.delivered ? ' is-delivered' : ''}`,
                testid: 'outbox-state',
              },
              r.state,
            ),
          ),
        ),
      );
    },
  };
}

function routesScreen(s: CompanionSession): Screen {
  const list = h('ul', { class: 'members routes', testid: 'chalk-routes' });
  const empty = h(
    'p',
    { class: 'empty', testid: 'chalk-routes-empty' },
    'No routes yet. Routes appear here once a friend’s Freilauf app is online in the meeting point — their routes are then remembered on this phone.',
  );
  const mine = outboxList();
  const mineTitle = h('h2', { class: 'section' }, 'Your messages');
  const el = h(
    'section',
    { class: 'screen', testid: 'screen-routes' },
    header(
      'Write on the road',
      'Pick a route your friends ride.',
      backButton('Back to the meeting point', () => show(homeScreen(s))),
    ),
    list,
    empty,
    mineTitle,
    mine.el,
    h(
      'p',
      { class: 'hint' },
      'Messages wait on this phone until a friend’s app is online in the meeting point while this page is open; their apps pass them on to the rest of the circle. They expire after 90 days.',
    ),
  );
  return {
    el,
    update() {
      const cards = routeCards(s.routes, s.outbox.list(Date.now()));
      empty.hidden = cards.length > 0;
      const key = cards.map((c) => `${c.id}:${c.detail}:${c.mine}`).join('|');
      if (list.dataset['key'] !== key) {
        list.dataset['key'] = key;
        list.replaceChildren(
          ...cards.map((c) => {
            const li = h(
              'li',
              { class: 'member route-row', testid: 'chalk-route', attrs: { 'data-name': c.name } },
              h(
                'div',
                { class: 'member-text' },
                h('strong', {}, c.name),
                h('span', { class: 'detail' }, c.detail),
                c.mine > 0 ? h('span', { class: 'status' }, `${c.mine} from you`) : null,
              ),
              h(
                'button',
                {
                  class: 'btn primary small',
                  testid: 'chalk-route-open',
                  attrs: { type: 'button' },
                  on: { click: () => show(routeScreen(s, c.id)) },
                },
                'Choose',
              ),
            );
            return li;
          }),
        );
      }
      const rows = outboxRows(s.outbox.list(Date.now()), s.routes);
      mine.update(rows);
      mineTitle.hidden = rows.length === 0;
    },
  };
}

const PROFILE_W = 340;
const PROFILE_H = 140;

function routeScreen(s: CompanionSession, routeId: string): Screen {
  const known = s.routes.get(routeId);
  if (!known) return routesScreen(s);
  const route = known.route;
  const geo = profileGeometry(route.profile, PROFILE_W, PROFILE_H);
  let at: number | null = null;
  let style: ChalkStyle = 'white';
  const marker = svg('line', {
    class: 'pick-line',
    x1: '0',
    x2: '0',
    y1: '0',
    y2: String(PROFILE_H),
  });
  const dot = svg('circle', { class: 'pick-dot', r: '6', cx: '0', cy: '0' });
  const pick = svg('g', { class: 'pick', visibility: 'hidden' }, marker, dot);
  const mineMarks = svg('g', { class: 'mine-marks' });
  const plot = svg(
    'svg',
    {
      class: 'profile',
      viewBox: `0 0 ${PROFILE_W} ${PROFILE_H}`,
      preserveAspectRatio: 'none',
      role: 'img',
      'aria-label': `Elevation profile of ${route.name}. Tap where to write.`,
    },
    svg('path', { class: 'profile-area', d: geo.area }),
    svg('path', { class: 'profile-line', d: geo.line, 'vector-effect': 'non-scaling-stroke' }),
    mineMarks,
    pick,
  );
  const where = h(
    'p',
    { class: 'pick-label', testid: 'chalk-point', attrs: { 'aria-live': 'polite' } },
    'Tap the profile where your message should be.',
  );
  const profileBox = h(
    'div',
    {
      class: 'profile-box',
      testid: 'chalk-profile',
      attrs: { role: 'button', tabindex: '0', 'aria-label': 'Choose a point on the route' },
    },
    plot,
  );
  const choose = (t: number) => {
    at = Math.max(0, Math.min(1, t));
    const x = at * PROFILE_W;
    marker.setAttribute('x1', x.toFixed(1));
    marker.setAttribute('x2', x.toFixed(1));
    dot.setAttribute('cx', x.toFixed(1));
    dot.setAttribute('cy', geo.yAt(at).toFixed(1));
    pick.setAttribute('visibility', 'visible');
    setText(where, pointLabel(route, at));
    profileBox.dataset['at'] = (at * route.lengthM).toFixed(0);
    refresh();
    input.focus({ preventScroll: true });
  };
  profileBox.addEventListener('click', (e) => {
    const r = profileBox.getBoundingClientRect();
    if (r.width > 0) choose((e.clientX - r.left) / r.width);
  });
  profileBox.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      choose((at ?? 0.5) + (e.key === 'ArrowRight' ? step : -step));
    }
  });
  const input = h('input', {
    testid: 'chalk-text',
    attrs: {
      type: 'text',
      maxlength: String(CHALK_TEXT_MAX),
      autocomplete: 'off',
      enterkeyhint: 'send',
      placeholder: 'Auf geht’s!',
      'aria-label': 'Your message',
    },
  });
  const count = h('span', { class: 'hint count', attrs: { 'aria-live': 'polite' } });
  const swatches = CHALK_STYLES.map((st) => {
    const b = h('button', {
      class: `swatch chalk-${st}`,
      testid: `chalk-style-${st}`,
      attrs: {
        type: 'button',
        'aria-label': STYLE_LABEL[st],
        'aria-pressed': String(st === style),
      },
    });
    b.addEventListener('click', () => {
      style = st;
      for (const [i, x] of swatches.entries())
        x.setAttribute('aria-pressed', String(CHALK_STYLES[i] === style));
    });
    return b;
  });
  const write = h(
    'button',
    { class: 'btn primary', testid: 'chalk-write', attrs: { type: 'submit' } },
    'Write on the road',
  );
  const feedback = h('p', { class: 'hint', testid: 'chalk-feedback', attrs: { role: 'status' } });
  const mine = outboxList();
  const refresh = () => {
    const clean = sanitizeChalkText(input.value);
    setText(count, `${CHALK_TEXT_MAX - [...clean].length} left`);
    write.disabled = at === null || clean === '';
  };
  input.addEventListener('input', refresh);
  const form = h(
    'form',
    {
      class: 'card stack',
      on: {
        submit: (e) => {
          e.preventDefault();
          if (at === null) return;
          const res = s.writeChalk(route.id, at * route.lengthM, input.value, style);
          if (!res.ok) {
            setText(feedback, res.message);
            return;
          }
          input.value = '';
          refresh();
          setText(
            feedback,
            'Saved on this phone. It is delivered as soon as a friend’s app is online in the meeting point.',
          );
          navigator.vibrate?.(20);
          screen?.update();
        },
      },
    },
    h('label', { class: 'label' }, 'Your message', input),
    h(
      'div',
      { class: 'compose-row' },
      h(
        'div',
        { class: 'swatches', attrs: { role: 'group', 'aria-label': 'Chalk colour' } },
        ...swatches,
      ),
      count,
    ),
    write,
    feedback,
  );
  const el = h(
    'section',
    { class: 'screen', testid: 'screen-route' },
    header(
      route.name,
      `${(route.lengthM / 1000).toFixed(1)} km${known.by.length ? ` · ${known.by.join(', ')}` : ''}`,
      backButton('Back to the routes', () => show(routesScreen(s))),
    ),
    h('div', { class: 'card stack' }, profileBox, where),
    form,
    h('h2', { class: 'section' }, 'Your messages on this route'),
    mine.el,
  );
  refresh();
  return {
    el,
    update() {
      const entries = s.outbox.list(Date.now()).filter((e) => e.m.routeId === route.id);
      const key = entries.map((e) => e.m.id).join(',');
      if (mineMarks.dataset['key'] !== key) {
        mineMarks.dataset['key'] = key;
        mineMarks.replaceChildren(
          ...entries.map((e) => {
            const t = Math.min(1, e.m.atM / route.lengthM);
            const x = (t * PROFILE_W).toFixed(1);
            const y = geo.yAt(t);
            return svg('line', {
              class: `mine-mark chalk-${e.m.style ?? 'white'}`,
              x1: x,
              x2: x,
              y1: (y - 16).toFixed(1),
              y2: (y - 5).toFixed(1),
              'vector-effect': 'non-scaling-stroke',
            });
          }),
        );
      }
      mine.update(outboxRows(entries, s.routes));
    },
  };
}

// ─────────────────────────── live view ───────────────────────────

function stat(
  label: string,
  unit: string,
  testid: string,
): { el: HTMLElement; value: HTMLElement } {
  const value = h('span', { class: 'stat-value', testid });
  return {
    value,
    el: h(
      'div',
      { class: 'stat' },
      h('span', { class: 'stat-label' }, label),
      h('span', { class: 'stat-num' }, value, h('span', { class: 'stat-unit' }, unit)),
    ),
  };
}

function liveScreen(s: CompanionSession): Screen {
  const watch = s.watch!;
  let focusPeerId: string | null = null;
  const back = h(
    'button',
    {
      class: 'back',
      testid: 'back',
      attrs: { type: 'button', 'aria-label': 'Back to the meeting point' },
    },
    '‹',
  );
  back.addEventListener('click', () => {
    s.stopWatching();
    show(homeScreen(s));
  });
  const status = h('p', { class: 'sub', testid: 'live-status' });
  const note = h('p', { class: 'note', testid: 'live-note', attrs: { role: 'status' } });
  const focusName = h('h2', { class: 'focus-name', testid: 'live-name' });
  const power = stat('Power', 'W', 'live-power');
  const speed = stat('Speed', 'km/h', 'live-speed');
  const distance = stat('Distance', 'km', 'live-distance');
  const cadence = stat('Cadence', 'rpm', 'live-cadence');
  const hr = stat('Heart rate', 'bpm', 'live-hr');
  const bar = h('span', { class: 'bar-fill' });
  const progressLabel = h('span', { class: 'progress-label' });
  const progress = h(
    'div',
    { class: 'progress', testid: 'live-progress' },
    h('span', { class: 'bar' }, bar),
    progressLabel,
  );
  const items = h('p', { class: 'items', testid: 'live-items' });
  const riders = h('ul', { class: 'riders', testid: 'live-riders' });
  const rowEls = new Map<
    string,
    { li: HTMLLIElement; name: HTMLElement; gap: HTMLElement; power: HTMLElement }
  >();
  const feedback = h('p', {
    class: 'cheer-feedback',
    testid: 'cheer-feedback',
    attrs: { 'aria-live': 'polite' },
  });
  const buttons = CHEER_KINDS.map((kind) => {
    const b = h(
      'button',
      {
        class: 'cheer',
        testid: `cheer-${kind}`,
        attrs: { type: 'button', 'aria-label': CHEER_LABELS[kind].text },
      },
      h(
        'span',
        { class: 'cheer-emoji', attrs: { 'aria-hidden': 'true' } },
        CHEER_LABELS[kind].emoji,
      ),
      h('span', { class: 'cheer-text' }, CHEER_LABELS[kind].text),
    );
    b.addEventListener('click', () => cheer(kind));
    return b;
  });
  let feedbackUntil = 0;
  const cheer = (kind: CheerKind) => {
    const target = focusPeerId;
    if (!target) return;
    const res = watch.cheer(target, kind);
    if (res.ok) {
      setText(
        feedback,
        `${CHEER_LABELS[kind].emoji} Sent to ${watch.riders().find((r) => r.peerId === target)?.name ?? 'the rider'}`,
      );
      navigator.vibrate?.(30);
    } else if (res.reason === 'rate-limited') {
      setText(feedback, cooldownText(res.retryInMs ?? 5000));
    } else {
      setText(feedback, 'Not connected to the ride right now.');
    }
    feedbackUntil = Date.now() + 2500;
  };
  const cheerBar = h(
    'div',
    { class: 'cheer-bar', testid: 'cheer-bar', attrs: { role: 'group', 'aria-label': 'Cheer' } },
    ...buttons,
  );
  const body = h(
    'div',
    { class: 'live-body' },
    focusName,
    h('div', { class: 'stats-big' }, power.el, speed.el, distance.el),
    h('div', { class: 'stats-small' }, cadence.el, hr.el),
    progress,
    items,
    h('h3', { class: 'section' }, 'In this ride'),
    riders,
  );
  const el = h(
    'section',
    { class: 'screen live', testid: 'screen-live' },
    header(`Watching ${watch.name}`, status, back),
    note,
    body,
    h('div', { class: 'cheer-dock' }, feedback, cheerBar),
  );
  return {
    el,
    update() {
      const w: Watch | null = s.watch;
      if (!w) return;
      const member = s.members().find((m) => m.id === w.memberId) ?? null;
      setText(
        status,
        w.status === 'asking'
          ? `Asking ${w.name}’s app to open the ride…`
          : w.status === 'connecting'
            ? 'Connecting to the ride…'
            : w.status === 'watching'
              ? 'Live'
              : 'Not live',
      );
      el.dataset['status'] = w.status;
      setText(note, w.note ?? '');
      note.hidden = !w.note;
      const model = liveModel(
        w.riders(),
        focusPeerId,
        member
          ? { name: member.name, ...(member.route ? { route: member.route } : {}) }
          : { name: w.name },
      );
      focusPeerId = model.focusPeerId;
      body.hidden = model.focus === null;
      for (const b of buttons) b.disabled = model.focus === null || w.status !== 'watching';
      if (Date.now() > feedbackUntil)
        setText(feedback, model.focus ? `Cheer ${model.focus.name}` : '');
      if (model.focus) {
        setText(focusName, model.focus.name);
        focusName.classList.toggle('stale', model.focus.stale);
        setText(power.value, model.focus.power);
        setText(speed.value, model.focus.speed);
        setText(distance.value, model.focus.distance);
        setText(cadence.value, model.focus.cadence);
        setText(hr.value, model.focus.heartRate);
      }
      progress.hidden = model.progress === null;
      if (model.progress) {
        bar.style.width = `${(model.progress.fraction * 100).toFixed(1)}%`;
        setText(progressLabel, model.progress.label);
      }
      setText(items, model.items ?? '');
      items.hidden = model.items === null;
      const seen = new Set<string>();
      model.rows.forEach((r, i) => {
        seen.add(r.peerId);
        let row = rowEls.get(r.peerId);
        if (!row) {
          const name = h('span', { class: 'r-name' });
          const gap = h('span', { class: 'r-gap' });
          const pw = h('span', { class: 'r-power' });
          const li = h('li', { class: 'rider', testid: 'live-rider' }, name, gap, pw);
          li.addEventListener('click', () => {
            focusPeerId = r.peerId;
            screen?.update();
          });
          row = { li, name, gap, power: pw };
          rowEls.set(r.peerId, row);
        }
        setText(row.name, r.name);
        setText(row.gap, r.gap);
        setText(row.power, r.power);
        row.li.classList.toggle('focus', r.focus);
        row.li.dataset['name'] = r.name;
        if (riders.children[i] !== row.li) riders.insertBefore(row.li, riders.children[i] ?? null);
      });
      for (const [id, row] of rowEls) {
        if (!seen.has(id)) {
          row.li.remove();
          rowEls.delete(id);
        }
      }
    },
  };
}

// ─────────────────────────── tabs: my circle | riding now ───────────────────────────

function circleScreen(): Screen {
  if (session) return homeScreen(session);
  return welcomeScreen(null);
}

function tabs(active: 'circle' | 'board'): HTMLElement {
  const tab = (id: 'circle' | 'board', label: string, open: () => Screen) =>
    h(
      'button',
      {
        class: 'tab',
        testid: `tab-${id}`,
        attrs: { type: 'button', role: 'tab', 'aria-selected': String(id === active) },
        on: { click: () => id !== active && show(open()) },
      },
      label,
    );
  return h(
    'nav',
    { class: 'tabs', attrs: { role: 'tablist', 'aria-label': 'Sections' } },
    tab('circle', session ? 'My circle' : 'Circle', circleScreen),
    tab('board', 'Riding now', boardScreen),
  );
}

// ─────────────────────────── riding now: the public board (ADR 0016) ───────────────────────────

let board: BoardSession | null = null;
let boardLoading = false;
/** Rides hidden on this phone (this visit). */
const boardMuted = new Set<string>();
let boardPrefs = loadBoardPrefs();
/** The land outline (≈ 7 KB) comes with the board's chunk. */
let landPath = '';

function openBoard(): void {
  if (board || boardLoading) return;
  boardLoading = true;
  // The Nostr client and the curve library are a separate chunk, loaded on first use.
  void import('./boardSession').then(
    (m) => {
      boardLoading = false;
      if (!screen?.board) return;
      landPath = m.LAND_PATH;
      board = new m.BoardSession(boardRelays(), boardMuted);
      board.onChange(() => screen?.update());
      screen.update();
    },
    () => {
      boardLoading = false;
    },
  );
}

function closeBoard(): void {
  if (!board) return;
  for (const id of board.muted) boardMuted.add(id);
  board.close();
  board = null;
}

function boardScreen(): Screen {
  const status = h('span', { class: 'pill', testid: 'board-status' });
  const count = h('p', {
    class: 'board-count',
    testid: 'board-count',
    attrs: { 'aria-live': 'polite' },
  });
  const dots = svg('g', { class: 'map-dots' });
  const land = svg('path', { class: 'land', d: landPath });
  const map = svg(
    'svg',
    {
      class: 'world',
      viewBox: `0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`,
      role: 'img',
      'aria-label': 'World map with the areas riders chose to show',
    },
    land,
    dots,
  );
  const mapNote = h('p', { class: 'hint small map-note', testid: 'board-map-note' });
  const list = h('ul', { class: 'members board-list', testid: 'board-list' });
  const empty = h(
    'div',
    { class: 'card stack board-empty', testid: 'board-empty' },
    h('p', {}, 'Nobody on the board right now.'),
    h(
      'p',
      { class: 'hint' },
      'The board only shows riders who switched on “Show my rides anonymously on the public board” in their Freilauf app — most rides are not listed. Riders appear within a minute of starting.',
    ),
  );
  const hide = h('input', {
    class: 'switch',
    testid: 'board-hide-names',
    attrs: { type: 'checkbox', role: 'switch' },
  });
  hide.checked = boardPrefs.hideNames;
  hide.addEventListener('change', () => {
    boardPrefs = { ...boardPrefs, hideNames: hide.checked };
    saveBoardPrefs(boardPrefs);
    screen?.update();
  });
  const rows = new Map<
    string,
    { li: HTMLLIElement; name: HTMLElement; status: HTMLElement; detail: HTMLElement }
  >();
  const el = h(
    'section',
    { class: 'screen', testid: 'screen-board' },
    header('Riding now', status),
    tabs('board'),
    count,
    h('div', { class: 'card map-card', testid: 'board-map' }, map, mapNote),
    list,
    empty,
    h(
      'div',
      { class: 'card stack' },
      h(
        'label',
        { class: 'switch-row' },
        h('span', { class: 'switch-label' }, 'Hide pseudonyms'),
        hide,
      ),
      h(
        'p',
        { class: 'hint small' },
        'Anonymous and public: each ride shows only the kind of ride, riding time, distance and climbing — and, if the rider chose, a pseudonym and the 0.5° square (about 50 km) where their route starts. A new random key every ride. Anyone could post here: nothing is verified, so take it with a pinch of salt. The relay servers carrying it (run by others) see this phone’s IP address; Freilauf stores nothing.',
      ),
    ),
  );
  openBoard();
  return {
    el,
    board: true,
    update() {
      if (land.getAttribute('d') !== landPath) land.setAttribute('d', landPath);
      const open = board?.relaysOpen ?? 0;
      setText(status, !board ? 'Connecting…' : open > 0 ? 'Live' : 'Connecting…');
      status.dataset['state'] = board && open > 0 ? 'ready' : 'connecting';
      const entries = board?.entries() ?? [];
      const ready = board !== null && open > 0;
      setText(count, ready ? countText(entries.length) : 'Connecting to the public relays…');
      count.dataset['count'] = String(entries.length);
      empty.hidden = !ready || entries.length > 0;
      const cells = mapDots(entries);
      const key = cells.map((c) => `${c.key}:${c.count}`).join('|');
      if (dots.dataset['key'] !== key) {
        dots.dataset['key'] = key;
        dots.replaceChildren(
          ...cells.map((c) => {
            const dot = svg('circle', {
              class: 'map-dot',
              'data-testid': 'board-dot',
              cx: String(c.x),
              cy: String(c.y),
              r: String(Math.min(11, 6 + 1.5 * Math.log2(c.count))),
            });
            if (c.ids.length === 1)
              dot.addEventListener('click', () => show(boardEntryScreen(c.ids[0]!)));
            return dot;
          }),
        );
      }
      const located = entries.filter((e) => e.loc).length;
      setText(
        mapNote,
        entries.length === 0
          ? 'Riders who show their area appear as dots.'
          : `${located} of ${entries.length} show their area (rounded to about 50 km).`,
      );
      const cards = boardCards(entries, boardPrefs.hideNames);
      const seen = new Set<string>();
      cards.forEach((c, i) => {
        seen.add(c.id);
        let row = rows.get(c.id);
        if (!row) {
          const name = h('strong', {});
          const st = h('span', { class: 'status' });
          const detail = h('span', { class: 'detail' });
          const li = h(
            'li',
            {
              class: 'member board-entry',
              testid: 'board-entry',
              attrs: { role: 'button', tabindex: '0' },
              on: {
                click: () => show(boardEntryScreen(c.id)),
                keydown: (e) => {
                  if (e.key === 'Enter' || e.key === ' ') show(boardEntryScreen(c.id));
                },
              },
            },
            h('span', { class: 'dot', attrs: { 'aria-hidden': 'true' } }),
            h('div', { class: 'member-text' }, name, st, detail),
            h('span', { class: 'chev', attrs: { 'aria-hidden': 'true' } }, '›'),
          );
          li.dataset['state'] = 'riding';
          row = { li, name, status: st, detail };
          rows.set(c.id, row);
        }
        setText(row.name, c.name);
        setText(row.status, c.status);
        setText(row.detail, c.detail);
        row.li.dataset['name'] = c.name;
        if (list.children[i] !== row.li) list.insertBefore(row.li, list.children[i] ?? null);
      });
      for (const [id, row] of rows) {
        if (!seen.has(id)) {
          row.li.remove();
          rows.delete(id);
        }
      }
    },
  };
}

function boardEntryScreen(id: string): Screen {
  const name = h('h2', { class: 'focus-name', testid: 'board-entry-name' });
  const status = h('p', { class: 'sub', testid: 'board-entry-status' });
  const detail = h('p', { class: 'board-entry-detail', testid: 'board-entry-detail' });
  const note = h('p', { class: 'note', testid: 'board-entry-note', attrs: { role: 'status' } });
  const feedback = h('p', {
    class: 'cheer-feedback',
    testid: 'cheer-feedback',
    attrs: { 'aria-live': 'polite' },
  });
  let feedbackUntil = 0;
  const buttons = CHEER_KINDS.map((kind) => {
    const b = h(
      'button',
      {
        class: 'cheer',
        testid: `cheer-${kind}`,
        attrs: { type: 'button', 'aria-label': CHEER_LABELS[kind].text },
      },
      h(
        'span',
        { class: 'cheer-emoji', attrs: { 'aria-hidden': 'true' } },
        CHEER_LABELS[kind].emoji,
      ),
      h('span', { class: 'cheer-text' }, CHEER_LABELS[kind].text),
    );
    b.addEventListener('click', () => {
      if (!board) return;
      const res = board.cheer(id, kind);
      setText(
        feedback,
        res.ok
          ? `${CHEER_LABELS[kind].emoji} Sent — anonymously`
          : res.reason === 'rate-limited'
            ? cooldownText(res.retryInMs ?? 5000)
            : res.reason === 'not-connected'
              ? 'Not connected to the relays right now.'
              : 'This ride does not take cheers.',
      );
      if (res.ok) navigator.vibrate?.(30);
      feedbackUntil = Date.now() + 2500;
    });
    return b;
  });
  const mute = h(
    'button',
    {
      class: 'link danger',
      testid: 'board-mute',
      attrs: { type: 'button' },
      on: {
        click: () => {
          board?.mute(id);
          boardMuted.add(id);
          show(boardScreen());
        },
      },
    },
    'Hide this ride on this phone',
  );
  const el = h(
    'section',
    { class: 'screen live', testid: 'screen-board-entry' },
    header(
      'Riding now',
      'Anonymous rider on the public board',
      backButton('Back to the board', () => show(boardScreen())),
    ),
    h(
      'div',
      { class: 'live-body' },
      name,
      status,
      detail,
      note,
      h('footer', { class: 'foot' }, mute),
    ),
    h(
      'div',
      { class: 'cheer-dock' },
      feedback,
      h(
        'div',
        {
          class: 'cheer-bar',
          testid: 'cheer-bar',
          attrs: { role: 'group', 'aria-label': 'Cheer' },
        },
        ...buttons,
      ),
    ),
  );
  return {
    el,
    board: true,
    update() {
      const entry = board?.entries().find((e) => e.id === id) ?? null;
      const card = entry ? boardCards([entry], boardPrefs.hideNames)[0]! : null;
      el.dataset['status'] = entry ? 'live' : board ? 'gone' : 'connecting';
      if (card) {
        setText(name, card.name);
        setText(status, card.status);
        setText(detail, card.detail);
      }
      const text = !board
        ? 'Connecting…'
        : !entry
          ? 'This ride is no longer on the board.'
          : !entry.cheers
            ? 'This rider does not take cheers.'
            : '';
      setText(note, text);
      note.hidden = text === '';
      for (const b of buttons) b.disabled = !entry || !entry.cheers;
      if (Date.now() > feedbackUntil)
        setText(
          feedback,
          entry?.cheers
            ? `Cheer ${card?.name ?? 'the rider'} — they see “Someone cheers you on”`
            : '',
        );
    },
  };
}

// ─────────────────────────── start ───────────────────────────

function enter(circle: Circle): void {
  session?.close();
  const controller = new PushController(browserPushDeps(), saved.memberId, saved.name || 'Friend');
  push = controller;
  controller.onChange(() => {
    if (push !== controller) return;
    session?.pokePush();
    screen?.update();
  });
  void controller.open(circle).then(
    () => screen?.update(),
    () => undefined,
  );
  session = new CompanionSession(circle, saved.name, saved.memberId, {
    push: {
      own: () => (push === controller ? controller.own() : null),
      acked: (memberId, name, updatedAt) => controller.acked(memberId, name, updatedAt),
    },
  });
  session.onChange(() => screen?.update());
  session.tick();
  if (!saved.name) show(nameScreen(circle, () => show(homeScreen(session!))));
  else show(homeScreen(session));
}

function adopt(circle: Circle): void {
  saved = { ...saved, circle };
  // Once it is stored, the secret leaves the address bar (screenshots, shoulder surfing).
  if (save(saved) && location.hash)
    history.replaceState(null, '', location.pathname + location.search);
  enter(circle);
}

function start(): void {
  // A tapped notification opened the page: remember whom to watch, keep the address clean.
  const opened = parseOpenFragment(location.hash);
  if (opened) {
    pendingOpen = { ...opened, until: Date.now() + 20_000 };
    history.replaceState(null, '', location.pathname + location.search);
  }
  const fromLink = location.hash ? parseCircleLink(location.hash) : null;
  // "…/companion/#board": straight to "Riding now" (no circle needed).
  const wantsBoard = location.hash === '#board';
  if (fromLink?.ok) adopt(fromLink.circle);
  else if (wantsBoard) {
    if (saved.circle) enter(saved.circle);
    show(boardScreen());
  } else if (saved.circle) enter(saved.circle);
  else
    show(
      welcomeScreen(
        fromLink && !fromLink.ok && fromLink.reason === 'typo'
          ? 'The link is damaged — ask for it again or copy the whole link.'
          : null,
      ),
    );
}

window.addEventListener('hashchange', () => {
  if (location.hash === '#board') {
    show(boardScreen());
    return;
  }
  const parsed = parseCircleLink(location.hash);
  if (parsed.ok) adopt(parsed.circle);
});
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e as unknown as { prompt(): Promise<unknown> };
  screen?.update();
});
window.addEventListener('pagehide', () => {
  session?.close();
  session = null;
  closeBoard();
});
// Back from the browser's page cache: connect again.
window.addEventListener('pageshow', (e) => {
  if (e.persisted && !session) start();
  if (e.persisted && screen?.board) openBoard();
});
setInterval(() => {
  session?.tick();
  drivePendingOpen();
  screen?.update();
}, 250);
// Now and then: a subscription the browser renewed is announced again.
setInterval(() => void push?.refresh(), 10 * 60_000);

if ('serviceWorker' in navigator && !import.meta.env.DEV) {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    // no offline shell (e.g. a private window); the page works without it
  });
  // A notification tapped while the page is open (sw.js, notificationclick).
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as { type?: unknown; watch?: unknown; circle?: unknown } | null;
    if (d?.type !== 'freilauf-open' || typeof d.watch !== 'string' || typeof d.circle !== 'string')
      return;
    const opened = parseOpenFragment(`#watch=${d.watch}&circle=${d.circle}`);
    if (!opened) return;
    pendingOpen = { ...opened, until: Date.now() + 20_000 };
    if (session && screen && !screen.el.matches('[data-testid="screen-live"]')) {
      show(homeScreen(session));
    }
  });
}

start();
