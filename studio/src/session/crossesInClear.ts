// Host names that are the machine itself. A token typed on a page from one of
// them does not cross a network.
const LOCAL_HOSTS = new Set(['localhost', '[::1]']);

// crossesInClear says whether a token typed on this page crosses a network
// without TLS: the page is not on HTTPS and its host is not the local machine.
export function crossesInClear(where: Pick<Location, 'protocol' | 'hostname'> = window.location): boolean {
  if (where.protocol === 'https:') return false;
  const host = where.hostname.toLowerCase();
  return !(LOCAL_HOSTS.has(host) || host.endsWith('.localhost') || host.startsWith('127.'));
}
