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
  CHEER_KINDS,
  CHEER_LABELS,
  parseCircleLink,
  type Circle,
  type CheerKind,
} from '@freilauf/p2p';
import { h, setText } from './dom';
import { cleanName, cooldownText, liveModel, memberCards } from './model';
import { CompanionSession, type Watch } from './session';
import { load, save, type Saved } from './store';
import './styles.css';

interface Screen {
  el: HTMLElement;
  update(): void;
}

const root = document.getElementById('app')!;
let saved: Saved = load();
let session: CompanionSession | null = null;
let screen: Screen | null = null;
let installPrompt: { prompt(): Promise<unknown> } | null = null;

function show(next: Screen): void {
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
  installBtn.addEventListener('click', () => void installPrompt?.prompt());
  const ios =
    /iPhone|iPad|iPod/.test(navigator.userAgent) &&
    !matchMedia('(display-mode: standalone)').matches;
  const el = h(
    'section',
    { class: 'screen', testid: 'screen-home' },
    header(s.circle.name, status),
    h('h2', { class: 'section' }, 'Meeting point'),
    list,
    empty,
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
              saved = { ...saved, circle: null };
              save(saved);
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
      installBtn.hidden = installPrompt === null;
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

// ─────────────────────────── start ───────────────────────────

function enter(circle: Circle): void {
  session?.close();
  session = new CompanionSession(circle, saved.name, saved.memberId);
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
  const fromLink = location.hash ? parseCircleLink(location.hash) : null;
  if (fromLink?.ok) adopt(fromLink.circle);
  else if (saved.circle) enter(saved.circle);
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
});
// Back from the browser's page cache: connect again.
window.addEventListener('pageshow', (e) => {
  if (e.persisted && !session) start();
});
setInterval(() => {
  session?.tick();
  screen?.update();
}, 250);

if ('serviceWorker' in navigator && !import.meta.env.DEV) {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    // no offline shell (e.g. a private window); the page works without it
  });
}

start();
