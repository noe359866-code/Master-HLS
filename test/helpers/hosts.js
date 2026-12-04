import { registerMediaHosts } from '../../src/utils/allowlist.js';

/**
 * Fixture domains used by the local HTTP servers in the test suite. None of them
 * resolves publicly, so they are registered as allowlisted *video* hosts — the
 * same additive path an operator uses for a self-hosted mirror
 * (`MEDIA_HOST_ALLOWLIST`). Registering them is required now that every
 * candidate must pass the media-host allowlist.
 */
export const FIXTURE_HOSTS = [
  '127.0.0.1',
  'localhost',
  'example.com',
  'cdn.example.com',
  'cdn.example',
  'media.fixture.test',
  'cdn.cuevana.example',
  'cdn.x.example',
  'fixture.test',
  'cdn.fixture.test',
  'embed.fixture.test',
  'player.example.com',
  'provider.example',
  'cdn.site',
];

export function registerFixtureHosts() {
  registerMediaHosts([
    {
      id: 'fixture',
      hosts: FIXTURE_HOSTS.map((host) => ({
        host,
        roles: ['catalog', 'player', 'api', 'video'],
        subdomains: true,
      })),
    },
  ]);
}

registerFixtureHosts();
