const scpLikeRemote = /^(?:[^@/\s]+@)?([^:/\s]+):(\S+)$/;
const supportedProtocols = new Set(['https:', 'ssh:', 'git:']);

function normalizedRepositoryPath(input: string, github: boolean): string | undefined {
  const trimmed = input.replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
  const withoutSuffix = trimmed.endsWith('.git') ? trimmed.slice(0, -4) : trimmed;
  const path = (github ? withoutSuffix.toLowerCase() : withoutSuffix).normalize('NFC');
  if (
    !path ||
    path.includes('\\') ||
    path.includes('\0') ||
    path.split('/').some((component) => !component || component === '.' || component === '..')
  ) {
    return undefined;
  }
  return path;
}

/** Build a non-secret, cross-device discovery alias. This is never a project's permanent identity. */
export function normalizeRemoteAlias(input: string): string | undefined {
  const raw = input.trim();
  if (!raw || /\s/.test(raw) || raw.includes('\\')) return undefined;
  const canonical = /^([a-z0-9.-]+(?::[0-9]+)?)\/(.+)$/.exec(raw);
  if (canonical && !raw.includes('://')) {
    const hostname = canonical[1];
    const path = normalizedRepositoryPath(canonical[2] ?? '', hostname === 'github.com');
    if (hostname && path && raw === `${hostname}/${path}`) return raw;
  }
  const scpMatch = scpLikeRemote.exec(raw);
  if (scpMatch && !raw.includes('://')) {
    const hostname = scpMatch[1]?.toLowerCase();
    const path = normalizedRepositoryPath(scpMatch[2] ?? '', hostname === 'github.com');
    return hostname && path ? `${hostname}/${path}` : undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (
    !supportedProtocols.has(parsed.protocol) ||
    !parsed.hostname ||
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '::1'
  ) {
    return undefined;
  }
  const hostname = parsed.hostname.toLowerCase();
  const path = normalizedRepositoryPath(parsed.pathname, hostname === 'github.com');
  if (!path) return undefined;
  return `${hostname}${parsed.port ? `:${parsed.port}` : ''}/${path}`;
}
