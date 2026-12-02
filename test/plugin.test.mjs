import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const sandbox = vm.createContext({});
vm.runInContext(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'), sandbox);
const plugin = sandbox.meloxPlugin;
const resource = '1234567890123456789012';
const host = handler => ({ account: { id: 'local' }, http: { async request(request) {
  assert.equal(request.credential, 'active');
  const url = new URL(request.url);
  assert.equal(url.origin, 'https://api.spotify.com');
  return handler(url);
} } });
const json = data => ({ status: 200, body: JSON.stringify(data) });
test('search retains the requested page and reads only Spotify API', async () => {
  const result = await plugin.search('a & b', 2, 25, host(url => {
    assert.equal(url.searchParams.get('q'), 'a & b');
    assert.equal(url.searchParams.get('offset'), '10');
    return json({ tracks: { items: [{ id: resource, name: 'Demo' }], next: 'next' } });
  }));
  assert.equal(result.pageSize, 25);
  assert.equal(result.items[0].id, resource);
  assert.equal(result.hasMore, true);
});
test('credentials expire explicitly', async () => {
  const result = await plugin.authenticationStatus(host(() => ({ status: 401, body: '' })));
  assert.equal(result.type, 'expired');
  assert.equal(result.accountId, 'local');
});
test('playlist detail maps current and legacy item fields', async () => {
  const result = await plugin.playlistDetail(resource, 1, 10, host(url => url.pathname.endsWith('/items')
    ? json({ items: [{ item: { id: resource, name: 'Current' } }, { track: { id: resource, name: 'Legacy' } }, { item: null }] })
    : json({ id: resource, name: 'Playlist' })));
  assert.deepEqual(Array.from(result.tracks.items, item => item.title), ['Current', 'Legacy']);
});
