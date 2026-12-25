import type { ReactNode } from 'react';
import type { RideEventKind } from '../../../shared/rideEvents';

/**
 * One picture per quick event, on a 48 px grid. Big flat shapes in the card's own colour with a
 * second, quieter tone: they are read from the saddle, not studied.
 */
const SHAPES: Record<RideEventKind, ReactNode> = {
  // The one of the scene, face on: brown, with dark hanging ears.
  dog: (
    <>
      <path
        d="M24 6c8 0 13 5 13 13 0 5-1 8-3 12-2 6-5 10-10 10s-8-4-10-10c-2-4-3-7-3-12C11 11 16 6 24 6z"
        className="ev-brown"
      />
      <path
        d="M16 7C9 6 4 11 3 19c-1 7 0 13 4 14 5 1 7-6 8-13 0-5 0-9 1-13zM32 7c7-1 12 4 13 12 1 7 0 13-4 14-5 1-7-6-8-13 0-5 0-9-1-13z"
        className="ev-bark"
      />
      <path d="M20 35h8v6c0 5-8 5-8 0z" className="ev-tongue" />
      <path
        d="M24 21c3 0 4 3 6 5 3 2 4 4 3 7-1 4-6 5-9 2-3 3-8 2-9-2-1-3 0-5 3-7 2-2 3-5 6-5z"
        className="ev-cream"
      />
      <path
        d="M24 24.5c4 0 5 1.5 4.5 3.5-.5 2-3 3.5-4.5 3.5s-4-1.5-4.5-3.5c-.5-2 .5-3.5 4.5-3.5z"
        className="ev-ink"
      />
      <circle cx="19" cy="18" r="2" className="ev-ink" />
      <circle cx="29" cy="18" r="2" className="ev-ink" />
    </>
  ),
  crossing: (
    <>
      <path d="M8 18h5v24H8z" />
      <path d="M12 27 41 12l2 5-31 15z" />
      <path d="m19 23.4 5-2.6 2 5-5 2.6zM30 17.7l5-2.6 2 5-5 2.6z" className="ev-cut" />
      <circle cx="10.5" cy="11" r="5" className="ev-red" />
    </>
  ),
  light: (
    <>
      <rect x="15" y="4" width="18" height="36" rx="6" />
      <rect x="22" y="40" width="4" height="6" />
      <circle cx="24" cy="11.5" r="4" className="ev-dim" />
      <circle cx="24" cy="22" r="4" className="ev-amber" />
      <circle cx="24" cy="32.5" r="4" className="ev-green" />
    </>
  ),
  townSprint: (
    <>
      <path d="M22 26h4v18h-4z" className="ev-quiet" />
      <rect x="6" y="7" width="36" height="20" rx="4" className="ev-amber" />
      <path d="M12 12h6v5h-6zM24 12h6v5h-6zM18 17h6v5h-6zM30 17h6v5h-6z" className="ev-ink" />
    </>
  ),
  tractor: (
    <>
      <path d="M12 9h14l3 11h12v11H12z" />
      <path d="M16 13h8l2 8H16z" className="ev-cut" />
      <path d="M36 11h3v10h-3z" />
      <circle cx="15" cy="33" r="10" className="ev-ring" />
      <circle cx="37" cy="37" r="6" className="ev-ring" />
    </>
  ),
  car: (
    <>
      <path d="M13 13h22l4 11c3 1 4 3 4 6v9h-7v-4H12v4H5v-9c0-3 1-5 4-6z" />
      <path d="M16 16.5h16l2.5 7h-21z" className="ev-cut" />
      <circle cx="12" cy="30" r="3.2" className="ev-amber" />
      <circle cx="36" cy="30" r="3.2" className="ev-amber" />
    </>
  ),
  pothole: (
    <>
      <path d="M17 5h14l12 38H5z" className="ev-quiet" />
      <path d="M22.5 8h3l.6 6h-4.2zM24 36h.1l.9 6h-2z" className="ev-cut" />
      <path d="m12 27 5-6 6 2 6-4 7 6-1 7-8 1-4 3-8-3z" className="ev-ink" />
    </>
  ),
  branch: (
    <>
      <path d="M5 36 25 25 43 13" className="ev-stroke ev-thick" />
      <path d="m18 29-3-13M29 22l7 10" className="ev-stroke" />
      <path
        d="M15 17c-6-1-7-7-5-11 5 1 8 6 5 11zM36 31c6-1 9 4 8 9-6 0-10-4-8-9zM27 23c-3-5 0-10 4-12 3 5 1 10-4 12z"
        className="ev-green"
      />
    </>
  ),
  gust: (
    <>
      <path d="M5 18h24c8 0 8-11 1-11-4 0-6 3-5 6" className="ev-stroke ev-thick" />
      <path d="M5 26h33c7 0 7 10 0 10-4 0-5-3-4-5" className="ev-stroke ev-thick" />
      <path d="M9 34h13c6 0 6 8 1 8" className="ev-stroke ev-thick" />
    </>
  ),
  cow: (
    <>
      <path d="M13 14C7 14 5 9 7 5c2 4 6 4 9 4h16c3 0 7 0 9-4 2 4 0 9-6 9l1 14-4 12c-2 5-14 5-16 0l-4-12z" />
      <path
        d="M13 15c-5-1-9 1-9 5 5 2 9 0 9-5zM35 15c5-1 9 1 9 5-5 2-9 0-9-5z"
        className="ev-quiet"
      />
      <ellipse cx="24" cy="36" rx="8" ry="6" className="ev-pink" />
      <circle cx="19" cy="22" r="2" className="ev-cut" />
      <circle cx="29" cy="22" r="2" className="ev-cut" />
      <circle cx="21" cy="36" r="1.3" className="ev-ink" />
      <circle cx="27" cy="36" r="1.3" className="ev-ink" />
    </>
  ),
};

export function EventIcon({ kind }: { kind: RideEventKind }) {
  return (
    <svg viewBox="0 0 48 48" className="ev-icon" aria-hidden="true" fill="currentColor">
      {SHAPES[kind]}
    </svg>
  );
}
