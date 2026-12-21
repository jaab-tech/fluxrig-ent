import type { RelInfo } from './diagram';

export type SocketRole = 'server' | 'client';

// What a socket says about itself: the role of its gear, from the direction of
// the connection, and the address, from its description ("socket :8583").
export function socketOf(rel: RelInfo): { role: SocketRole; address: string; short: string; long: string } {
  const address = rel.description.replace(/^socket\s+/, '');
  const port = address.slice(address.lastIndexOf(':'));
  const role: SocketRole = rel.destination === rel.gear ? 'server' : 'client';
  const protocol = rel.protocol ?? 'socket';
  return {
    role,
    address,
    short: `${role} ${port}`,
    long:
      role === 'server'
        ? `${protocol} server: ${rel.gear} listens on ${address}, and the outside connects to it`
        : `${protocol} client: ${rel.gear} connects to ${address}`,
  };
}
