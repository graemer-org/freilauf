/**
 * The public "Riding now" board and its minimal Nostr client (ADR 0016), as their own entry
 * (`@freilauf/p2p/board`) rather than through the package index: the companion page loads this
 * code (and the curve library) only when its "Riding now" tab opens.
 */
export * from './nostr';
export * from './board';
