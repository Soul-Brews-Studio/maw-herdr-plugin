import type { ServeConfig } from './serverTypes.ts';
import type { Backend } from './types.ts';

/** The peer names this server's config knows: the same source `/api/config` reports. Unreadable means none. */
export function consentPeerNames(config: ServeConfig, backend: Backend): string[] {
  try { return (config.namedPeers ?? backend.federation.namedPeers()).map(peer => peer.name); }
  catch { return []; }
}
