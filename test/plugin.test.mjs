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
test('search assembles the requested Spotify window using contiguous offsets', async () => {
  const offsets = [];
  const result = await plugin.search(' a & b ', 2, 25, host(url => {
    assert.equal(url.searchParams.get('q'), 'a & b');
    assert.equal(url.searchParams.get('market'), 'from_token');
    const offset = Number(url.searchParams.get('offset'));
    const limit = Number(url.searchParams.get('limit'));
    offsets.push(offset);
    assert.equal(limit, offset === 45 ? 5 : 10);
    return json({tracks: {items: Array.from({length: limit}, (_, index) => ({
      id: String(offset + index).padStart(22, '0'), name: 'Demo', external_ids: {isrc: 'USABC2401234'},
    })), next: 'next', total: 100}});
  }));
  assert.deepEqual(offsets, [25, 35, 45]);
  assert.equal(result.pageSize, 25);
  assert.equal(result.items.length, 25);
  assert.equal(result.items[0].isrc, 'USABC2401234');
  assert.equal(result.items[0].id, '25'.padStart(22, '0'));
  assert.equal(result.items.at(-1).id, '49'.padStart(22, '0'));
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

test('liked songs occupy one row and preserve normal playlist pagination', async () => {
  const items = [resource, 'a'.repeat(22), 'b'.repeat(22)].map(id => ({ id, name: id }));
  const mock = host(url => {
    if (url.pathname === '/v1/me/tracks') return json({ items: [{ track: items[0] }], total: 1 });
    const start = Number(url.searchParams.get('offset'));
    const size = Number(url.searchParams.get('limit'));
    return json({ items: items.slice(start, start + size), total: items.length, next: start + size < items.length ? 'next' : null });
  });
  const first = await plugin.userPlaylists(1, 2, mock);
  const second = await plugin.userPlaylists(2, 2, mock);
  assert.deepEqual([...first.items, ...second.items].map(item => item.id), ['liked-songs', ...items.map(item => item.id)]);
  assert.equal((await plugin.playlistDetail('liked-songs', 1, 2, mock)).tracks.items[0].id, resource);
});

test('append checks playlist ownership at write time', async () => {
  let writes = 0;
  const mock = owner => ({ account: { id: 'local' }, http: { async request(request) {
    const path = new URL(request.url).pathname;
    if (path.endsWith('/me')) return json({ id: 'listener' });
    if (path.endsWith('/items')) {
      assert.equal(request.method, 'POST');
      assert.deepEqual(JSON.parse(request.body), { uris: [`spotify:track:${resource}`] });
      writes++;
      return json({});
    }
    return json({ id: resource, owner: { id: owner } });
  } } });
  await assert.rejects(() => plugin.addTrackToPlaylist({ id: resource }, resource, mock('another')), { code: 'PERMISSION_DENIED' });
  await plugin.addTrackToPlaylist({ id: resource }, resource, mock('listener'));
  assert.equal(writes, 1);
});

test('favorites read and write the exact track without putting credentials in the URL', async () => {
  const calls = [];
  const context = { account: { id: 'local' }, http: { async request(request) {
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://api.spotify.com');
    assert.deepEqual([...url.searchParams], [['ids', `spotify:track:${resource}`]]);
    assert.equal(request.credential, 'active');
    assert.equal(request.body, undefined);
    calls.push([request.method, url.pathname]);
    return request.method === 'GET' ? json([true]) : { status: 200, body: '' };
  } } };
  const track = { id: resource };
  assert.equal(await plugin.isFavorite(track, context), true);
  await plugin.setFavorite(track, true, context);
  await plugin.setFavorite(track, false, context);
  assert.deepEqual(calls, [['GET', '/v1/me/library/contains'], ['PUT', '/v1/me/library'], ['DELETE', '/v1/me/library']]);
});

test('catalog retains old album and playlist metadata', async () => {
  const album = {id: resource, name: 'Album', release_date: '2021', total_tracks: 6,
    artists: [{id: 'a'.repeat(22), name: 'Artist'}]};
  const playlist = {id: resource, name: 'Playlist', description: 'Notes', owner: {display_name: 'Owner'}, tracks: {total: 9}};
  const mock = host(url => url.searchParams.get('type') === 'album'
    ? json({albums: {items: [album]}}) : json({playlists: {items: [playlist]}}));
  const a = (await plugin.searchAlbums('song', 1, 10, mock)).items[0];
  assert.equal(a.artists[0].id, 'a'.repeat(22));
  assert.equal(a.releaseDate, '2021');
  assert.equal(a.trackCount, 6);
  const p = (await plugin.searchPlaylists('song', 1, 10, mock)).items[0];
  assert.equal(p.creatorName, 'Owner');
  assert.equal(p.description, 'Notes');
  assert.equal(p.trackCount, 9);
});

test('supports playlist create, rename, delete, removeMember and reorder', async () => {
  const calls = [];
  const context = { account: { id: 'local' }, http: { async request(request) {
    const u = new URL(request.url);
    calls.push([request.method, u.pathname, request.body ? JSON.parse(request.body) : null]);
    if (request.method === 'POST' && u.pathname === '/v1/me/playlists') return json({ id: resource, name: 'New List', owner: { id: 'me' } });
    return request.method === 'GET' ? json({}) : { status: 200, body: '' };
  } } };
  const created = await plugin.createPlaylist('New List', context);
  assert.equal(created.id, resource);
  await plugin.renamePlaylist(resource, 'Renamed', context);
  await plugin.removePlaylistMember(resource, `1:${resource}`, context);
  await plugin.movePlaylistMember(resource, `0:${resource}`, `2:${'a'.repeat(22)}`, false, context);
  await plugin.deletePlaylist(resource, context);
  assert.deepEqual(calls.map(([m, p]) => `${m} ${p}`), [
    'POST /v1/me/playlists',
    `PUT /v1/playlists/${resource}`,
    `DELETE /v1/playlists/${resource}/items`,
    `PUT /v1/playlists/${resource}/items`,
    `DELETE /v1/playlists/${resource}/followers`,
  ]);
  assert.deepEqual(calls[2][2], { uris: [`spotify:track:${resource}`] });
  assert.deepEqual(calls[3][2], { range_start: 0, insert_before: 3, range_length: 1 });
});
