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
    : url.pathname === '/v1/me' ? json({ id: 'listener' }) : json({ id: resource, name: 'Playlist' })));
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

test('playlist writes do not delete duplicates or reorder stale positions', async () => {
  const calls = [];
  const context = { account: { id: 'local' }, http: { async request(request) {
    const u = new URL(request.url);
    calls.push([request.method, u.pathname]);
    if (request.method === 'POST' && u.pathname === '/v1/me/playlists') return json({ id: resource, name: 'New List', owner: { id: 'me' } });
    return { status: 200, body: '' };
  } } };
  await plugin.createPlaylist('New List', context);
  await plugin.renamePlaylist(resource, 'Renamed', context);
  await assert.rejects(plugin.removePlaylistMember(resource,`0:${resource}`,context),{code:'INVALID_ARGUMENT'});
  await assert.rejects(() => plugin.movePlaylistMember(resource, `0:${resource}`, `2:${'a'.repeat(22)}`, false, context), {code: 'INVALID_ARGUMENT'});
  await plugin.deletePlaylist(resource, context);
  assert.deepEqual(calls.map(([method, path]) => `${method} ${path}`), [
    'POST /v1/me/playlists', `PUT /v1/playlists/${resource}`, `DELETE /v1/playlists/${resource}/followers`,
  ]);
});

test('playlist detail preserves original positions and checks the logged in owner', async () => {
  const second = 'a'.repeat(22);
  const mock = host(url => {
    if (url.pathname === '/v1/me') return json({id: 'listener'});
    if (url.pathname.endsWith('/items')) return json({items: [
      {item: {id: resource, name: 'First'}}, {item: null}, {track: {id: second, name: 'Third'}},
    ]});
    const owner = url.searchParams.get('fields')?.includes('display_name') ? 'listener' : 'someone-else';
    return json({id: resource, name: 'Example', snapshot_id: 'fixture', owner: {id: owner}});
  });
  const detail = await plugin.playlistDetail(resource, 2, 3, mock);
  assert.equal(detail.summary.isEditable, true);
  assert.deepEqual(Array.from(detail.memberIds), [`3:${resource}:fixture`, `5:${second}:fixture`]);
});


test('reorder validates both occurrences and sends only a snapshot-bound write', async () => {
  let snapshot = 'fixture';
  const writes = [];
  const mock = {account: {id: 'local'}, http: {async request(request) {
    const url = new URL(request.url);
    if (request.method === 'PUT') { writes.push(JSON.parse(request.body)); return json({}); }
    if (url.pathname === '/v1/me') return json({id: 'listener'});
    if (url.pathname.endsWith('/items')) return json({items: [{item: {id: resource}}]});
    return json({id: resource, owner: {id: 'listener'}, snapshot_id: snapshot});
  }}};
  await plugin.movePlaylistMember(resource, `0:${resource}:fixture`, `2:${resource}:fixture`, false, mock);
  assert.deepEqual(writes, [{range_start: 0, insert_before: 3, range_length: 1, snapshot_id: 'fixture'}]);
  snapshot = 'new';
  await assert.rejects(() => plugin.movePlaylistMember(resource, `0:${resource}:fixture`, `2:${resource}:fixture`, false, mock), {code: 'NOT_FOUND'});
  assert.equal(writes.length, 1);
});

test('writable pagination filters the full source before slicing',async()=>{
  const context={account:{id:'a'},http:{request:async ({url})=>{
    const u=new URL(url);
    if(u.pathname==='/v1/me')return json({id:'me'});
    const offset=Number(u.searchParams.get('offset'));
    return json({total:3,items:offset ? [{id:'c'.repeat(22),name:'last',owner:{id:'me'}}] :
      [{id:'a'.repeat(22),name:'not mine',owner:{id:'other'}},{id:'b'.repeat(22),name:'first',owner:{id:'me'}}]});
  }}};
  const result=await plugin.writablePlaylists(2,1,context);
  assert.equal(result.total,2);assert.equal(result.items[0].title,'last');assert.equal(result.hasMore,false);
});
test('following cursor cannot move between account identities',async()=>{
  let owner='A',saved;const queries=[];
  const context={account:{id:'plugin'},storage:{get:async()=>saved,set:async(k,v)=>{saved=v;}},http:{request:async({url})=>{
    const u=new URL(url);if(u.pathname==='/v1/me')return json({id:owner});
    const after=u.searchParams.get('after');queries.push(after);
    return json({artists:{items:[{id:resource,name:'Singer'}],next:after?null:'next',cursors:{after:owner.repeat(22)}}});
  }}};
  await plugin.followedArtists(1,1,context);owner='B';await plugin.followedArtists(2,1,context);
  assert.deepEqual(queries,[null,null,'B'.repeat(22)]);
});

test('position-only deletion checks snapshot twice and never retries unsupported APIs', async()=>{
  const deletes=[];let snapshot='old',status=200;
  const ctx={account:{id:'login'},http:{async request(req){
    const u=new URL(req.url);
    if(req.method==='DELETE') {deletes.push([u.pathname,JSON.parse(req.body)]);return {status,body:JSON.stringify({snapshot_id:'new'})};}
    if(u.pathname.endsWith('/me')) return json({id:'owner'});
    if(u.pathname.endsWith('/items')) {assert.equal(u.searchParams.get('offset'),'5'); return json({items:[{item:{id:resource}}]});}
    return json({id:resource,owner:{id:'owner'},snapshot_id:snapshot});
  }}};
  const remove=()=>plugin.removePlaylistMember(resource,`5:${resource}:old`,ctx);
  await remove();assert.deepEqual(deletes[0],[`/v1/playlists/${resource}/tracks`,{tracks:[{uri:`spotify:track:${resource}`,positions:[5]}],snapshot_id:'old'}]);
  snapshot='other';await assert.rejects(remove(),{code:'NOT_FOUND'});assert.equal(deletes.length,1);
  snapshot='old';status=404;await assert.rejects(remove(),{code:'NOT_FOUND'});assert.equal(deletes.length,2);
});

test('search uses the reported total if a full chunk omits next', async () => {
  const calls = [];
  const result = await plugin.search('catalog', 1, 12, host(url => {
    const offset = Number(url.searchParams.get('offset'));
    const limit = Number(url.searchParams.get('limit'));
    calls.push([offset, limit]);
    return json({ tracks: { total: 12, items: Array.from({ length: limit }, (_, i) => ({
      id: String(offset + i).padStart(22, '0'), name: 'Song',
    })) } });
  }));
  assert.deepEqual(calls, [[0, 10], [10, 2]]);
  assert.equal(result.items.length, 12);
  assert.equal(result.hasMore, false);
});

test('private playlist pages distinguish valid empty pages from malformed successful bodies', async () => {
  const read = fn => host(url => {
    assert.equal(url.pathname, '/v1/me/playlists');
    return json(fn());
  });
  for (const [label, value] of [['missing items', {}], ['error object', {error:{status:404}}],
    ['wrong type', {items:{}}], ['empty body', null]]) {
    for (const [page,size] of [[1,1],[1,10],[2,10]]) {
      await assert.rejects(plugin.userPlaylists(page,size,read(() => value)),
        {code:'NETWORK_REQUEST_FAILED'}, label);
    }
    await assert.rejects(plugin.playlists(1,10,read(() => value)), {code:'NETWORK_REQUEST_FAILED'}, label);
  }
  const good = read(() => ({items:[], total:0, next:null}));
  for (const size of [1,10]) {
    const first = await plugin.userPlaylists(1,size,good);
    assert.deepEqual(Array.from(first.items, item => item.id), ['liked-songs']);
    assert.equal(first.hasMore,false);
  }
  const second = await plugin.userPlaylists(2,10,good);
  assert.equal(second.items.length, 0);
  assert.equal(second.hasMore, false);
  assert.equal((await plugin.playlists(1,10,good)).items.length, 0);
});
