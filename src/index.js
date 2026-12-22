/* SPDX-License-Identifier: GPL-3.0-only */
(() => {
  const fail = code => { throw { code }; };
  const name = (value, fallback, limit = 1024) => typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : fallback;
  const isId = value => typeof value === 'string' && /^[A-Za-z0-9]{22}$/.test(value);
  function id(value) {
    if (!isId(value)) fail('INVALID_ARGUMENT');
    return value;
  }
  function image(images) {
    const artworkUrl = images?.find(item => typeof item?.url === 'string' && /^https:\/\/(?:i|mosaic)\.scdn\.co\/[^\s\\#]+$/.test(item.url))?.url;
    return artworkUrl ? { artworkUrl } : {};
  }
  function artist(item) {
    return isId(item?.id) ? { id: item.id, name: name(item.name, 'Unknown artist', 512), ...image(item.images) } : null;
  }
  function artistRefs(items) {
    return (Array.isArray(items) ? items : []).slice(0, 32).filter(entry => name(entry?.name, '', 512)).map(entry => ({
      ...(isId(entry.id) ? { id: entry.id } : {}), name: name(entry.name, '', 512),
    }));
  }
  function album(item) {
    if (!isId(item?.id)) return null;
    const releaseDate = name(item.release_date, '', 80);
    const trackCount = item.total_tracks;
    return { id: item.id, title: name(item.name, 'Spotify album'), ...image(item.images),
      artists: artistRefs(item.artists), ...(releaseDate ? { releaseDate } : {}),
      ...(Number.isSafeInteger(trackCount) && trackCount >= 0 ? { trackCount } : {}),
    };
  }
  function playlist(item, ownerId) {
    if (!isId(item?.id)) return null;
    const creatorName = name(item.owner?.display_name, '', 4096);
    const description = name(item.description, '', 4096);
    const trackCount = item.items?.total ?? item.tracks?.total;
    const editable = Boolean(item.collaborative || (ownerId && item.owner?.id === ownerId));
    return { id: item.id, title: name(item.name, 'Spotify playlist'), ...image(item.images),
      ...(creatorName ? { creatorName } : {}), ...(description ? { description } : {}),
      ...(Number.isInteger(trackCount) && trackCount >= 0 && trackCount <= 2147483647 ? { trackCount } : {}),
      ...(ownerId !== undefined ? { isEditable: editable } : {}),
    };
  }
  function track(item, parentAlbum = item?.album) {
    if (!isId(item?.id) || item.is_local || (item.type && item.type !== 'track')) return null;
    const artists = artistRefs(item.artists);
    const record = album(parentAlbum);
    const isrc = item.external_ids?.isrc;
    return {
      id: item.id, title: name(item.name, 'Spotify track'), artists: artists.length ? artists : [{ name: 'Unknown artist' }],
      ...(record ? { album: { id: record.id, name: record.title }, ...image(parentAlbum.images) } : {}),
      ...(Number.isInteger(item.duration_ms) && item.duration_ms >= 0 && item.duration_ms <= 86400000 ? { durationMs: item.duration_ms } : {}),
      ...(item.is_playable === false ? { availability: 'regionRestricted' } : {}),
      ...(typeof isrc === 'string' && /^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(isrc) ? { isrc } : {}),
    };
  }
  async function get(host, path, query = {}, body, method = body === undefined ? 'GET' : 'POST') {
    if (!host.account) fail('LOGIN_REQUIRED');
    const params = Object.entries(query).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
    const response = await host.http.request({ url: `https://api.spotify.com/v1/${path}${params ? '?' + params : ''}`, credential: 'active',
      method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (response.status === 401) fail('AUTH_EXPIRED');
    if (response.status === 403) fail('PERMISSION_DENIED');
    if (response.status === 404) fail('NOT_FOUND');
    if (response.status === 429) fail('RATE_LIMITED');
    if (response.status < 200 || response.status >= 300) fail('NETWORK_REQUEST_FAILED');
    return response.body ? JSON.parse(response.body) : null;
  }
  const empty = (page, pageSize) => ({ items: [], page, pageSize, hasMore: false });
  const paging = (page, size, limit = 50) => ({ offset: (page - 1) * Math.min(size, limit), limit: Math.min(size, limit) });
  function pageResult(data, page, size, map) {
    return { ...empty(page, size), items: (Array.isArray(data?.items) ? data.items : []).slice(0, size).map(map).filter(Boolean),
      hasMore: typeof data?.next === 'string' && data.next.length > 0,
      ...(Number.isSafeInteger(data?.total) && data.total >= 0 ? { total: data.total } : {}) };
  }
  async function search(host, type, query, page, size, map) {
    const q = query.trim();
    if (!q) return empty(page, size);
    if (size > 50) fail('UNSUPPORTED_OPERATION');
    let offset = (page - 1) * size;
    if (offset > 1000) return empty(page, size);
    let remaining = size;
    const result = empty(page, size);
    while (remaining > 0 && offset <= 1000) {
      const limit = Math.min(10, remaining);
      const response = await get(host, 'search', { q, type, market: 'from_token', offset, limit });
      const data = response?.[`${type}s`];
      const batch = pageResult(data, page, limit, map);
      const received = Array.isArray(data?.items) ? data.items.slice(0, limit).length : 0;
      result.items.push(...batch.items);
      if (batch.total !== undefined) result.total = batch.total;
      offset += received;
      remaining -= received;
      // Some catalog responses omit next but retain a usable total.
      const more = batch.hasMore || (data?.next === undefined && batch.total !== undefined && offset < batch.total);
      result.hasMore = received === limit && offset <= 1000 && more;
      if (!result.hasMore) break;
    }
    return result;
  }
  async function profile(host) {
    if (!host.account) return null;
    const user = await get(host, 'me');
    if (typeof user.id !== 'string' || !user.id.trim()) fail('NETWORK_REQUEST_FAILED');
    return { id: user.id, displayName: name(user.display_name, user.id, 120), ...(typeof user.product === 'string' ? { subtitle: user.product } : {}) };
  }
  async function personalPlaylistPage(host, query) {
    const data = await get(host, 'me/playlists', query);
    if (!Array.isArray(data?.items)) fail('NETWORK_REQUEST_FAILED');
    return data;
  }
  async function playlists(page, size, host) {
    return pageResult(await personalPlaylistPage(host, paging(page, size)), page, size, item => playlist(item));
  }
  const likedSongs = { id: 'liked-songs', title: '已点赞歌曲', isEditable: false };
  const snapshotId = value => typeof value === 'string' && /^[A-Za-z0-9+/_=-]{1,256}$/.test(value);
  function parseMember(memberId) {
    const match = /^(\d{1,10}):([A-Za-z0-9]{22}):([A-Za-z0-9+/_=-]{1,256})$/.exec(memberId);
    if (!match) fail('INVALID_ARGUMENT');
    const position = Number(match[1]);
    if (position > 2147483646) fail('INVALID_ARGUMENT');
    return { position, trackId: match[2], snapshot: match[3] };
  }
  async function checkMembers(host, playlistId, entries) {
      const resource = `playlists/${id(playlistId)}`;
      const account = await profile(host);
      const query = { fields: 'id,collaborative,owner(id),snapshot_id' };
      const requireEditableSnapshot = item => {
        if (!account || item?.id !== playlistId || (!item.collaborative && item.owner?.id !== account.id)) fail('PERMISSION_DENIED');
        if (item.snapshot_id !== entries[0].snapshot) fail('NOT_FOUND');
      };
      requireEditableSnapshot(await get(host, resource, query));
      for (const entry of entries) {
        const page = await get(host, `${resource}/items`, { offset: entry.position, limit: 1, fields: 'items(item(id),track(id))' });
        const row = page?.items?.[0];
        if ((row?.item ?? row?.track)?.id !== entry.trackId) fail('NOT_FOUND');
      }
      requireEditableSnapshot(await get(host, resource, query));
  }
  async function fetchLyrics(track, host) {
    const title = typeof track.title === 'string' ? track.title.trim() : '';
    const artistName = track.artists?.[0]?.name;
    if (!title || typeof artistName !== 'string' || !artistName.trim()) return { lines: [] };
    const duration = Number.isFinite(track.durationMs) && track.durationMs > 0 ? track.durationMs / 1000 : null;
    const query = `track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artistName.trim())}`;
    for (const suffix of duration === null ? [''] : [`&duration=${Math.round(duration)}`, '']) {
      const response = await host.http.request({ url: `https://lrclib.net/api/get?${query}${suffix}`,
        headers: { Accept: 'application/json', 'User-Agent': 'MeloX (https://github.com/MeloX-Third/MeloX-Android)' } });
      if (response.status === 404) continue;
      if (response.status === 429) throw { code: 'RATE_LIMITED' };
      if (response.status !== 200) throw { code: 'NETWORK_REQUEST_FAILED' };
      const lyric = JSON.parse(response.body);
      if (duration !== null && (!Number.isFinite(lyric?.duration) || Math.abs(lyric.duration - duration) > 3)) continue;
      if (lyric?.instrumental === true) return { lines: [] };
      const lines = [];
      if (typeof lyric?.syncedLyrics === 'string') {
        for (const row of lyric.syncedLyrics.split(/\r?\n/)) {
          const match = /^\[(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\](.*)$/.exec(row);
          if (!match) continue;
          const timeMs = (+match[1] * 60 + +match[2]) * 1000 + Number((match[3] ?? '').padEnd(3, '0'));
          if (timeMs <= 86400000) lines.push({ timeMs, text: match[4].trim().slice(0, 4096) });
        }
      }
      if (lines.some(line => line.text)) return { lines: lines.sort((a, b) => a.timeMs - b.timeMs).slice(0, 2000) };
      if (typeof lyric?.plainLyrics === 'string' && lyric.plainLyrics.trim()) {
        return { isUnsynchronized: true, lines: lyric.plainLyrics.split(/\r?\n/).map(row => row.trim())
          .filter(Boolean).slice(0, 2000).map(text => ({ timeMs: 0, text: text.slice(0, 4096) })) };
      }
    }
    return { lines: [] };
  }

  // The host requests complete pages of 100; the Spotify endpoint allows 50 rows per call.
  // Never silently drop an unmappable row from a snapshot that can later be persisted.
  async function favoriteTracksPage(page, pageSize, host) {
    if (!Number.isInteger(page) || page < 1 || page > 100 ||
        !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) fail('INVALID_ARGUMENT');
    if (!host.account?.id) fail('LOGIN_REQUIRED');
    const account = host.account.id;
    const start = (page - 1) * pageSize;
    const items = [], seen = new Set();
    let total;
    do {
      if (host.account?.id !== account) fail('CANCELLED');
      const offset = start + items.length, limit = Math.min(50, pageSize - items.length);
      const batch = await get(host, 'me/tracks', { offset, limit });
      if (host.account?.id !== account) fail('CANCELLED');
      if (!Number.isSafeInteger(batch?.total) || batch.total < 0 || batch.total > 10000 ||
          (total !== undefined && batch.total !== total) || batch.offset !== offset ||
          !Array.isArray(batch.items) || batch.items.length !== Math.min(limit, Math.max(0, batch.total - offset))) {
        fail('INVALID_ARGUMENT');
      }
      total = batch.total;
      for (const row of batch.items) {
        const mapped = track(row?.item ?? row?.track ?? row);
        if (!mapped || seen.has(mapped.id)) fail('INVALID_ARGUMENT');
        seen.add(mapped.id); items.push(mapped);
      }
    } while (items.length < pageSize && start + items.length < total);
    return { items, page, pageSize, total, hasMore: start + items.length < total };
  }

  globalThis.meloxPlugin = {
    favoriteTracksPage,
    async mediaOrder(requested,options) {
      if(!Array.isArray(options)||!options.length||options.length>128) throw {code:'INVALID_ARGUMENT'};
      const compare = (a,b) => b.score-a.score || a.priority-b.priority;
      return {keys:options.slice().sort(compare).map(o=>o.key)};
    },
    lyrics: fetchLyrics,
    async isFavorite(item, host) {
      const result = await get(host, 'me/library/contains', { ids: `spotify:track:${id(item?.id)}` });
      if (!Array.isArray(result) || result.length !== 1 || typeof result[0] !== 'boolean') fail('NETWORK_REQUEST_FAILED');
      return result[0];
    },
    async setFavorite(item, favorite, host) {
      if (typeof favorite !== 'boolean') fail('INVALID_ARGUMENT');
      await get(host, 'me/library', { ids: `spotify:track:${id(item?.id)}` }, undefined, favorite ? 'PUT' : 'DELETE');
    },
    search: (query, page, size, host) => search(host, 'track', query, page, size, entry => track(entry)),
    searchAlbums: (query, page, size, host) => search(host, 'album', query, page, size, album),
    searchArtists: (query, page, size, host) => search(host, 'artist', query, page, size, artist),
    searchPlaylists: (query, page, size, host) => search(host, 'playlist', query, page, size, item => playlist(item)),
    playlists,
    async userPlaylists(page, size, host) {
      const limit = Math.min(size, 50);
      const offset = (page - 1) * limit;
      if (page === 1 && limit === 1) {
        const data = await personalPlaylistPage(host, { limit: 1 });
        return { ...empty(page, size), items: [likedSongs], hasMore: Boolean(data.items?.length) };
      }
      const data = await personalPlaylistPage(host, {
        offset: Math.max(0, offset - 1), limit: page === 1 ? limit - 1 : limit,
      });
      const result = pageResult(data, page, size, item => playlist(item));
      if (page === 1) result.items.unshift(likedSongs);
      if (result.total !== undefined) result.total++;
      return result;
    },
    async writablePlaylists(page, size, host) {
      const account = await profile(host);
      if (!account) fail('LOGIN_REQUIRED');
      const offset = (page-1)*size;
      const writable = [];
      let start = 0, total;
      // Filter first, then paginate. Reserve one broker request for /me.
      for (let batch=0;batch<15;batch++) {
        const data = await get(host,'me/playlists',{limit:50,offset:start});
        if (!Array.isArray(data.items) || data.items.length > 50 || !Number.isSafeInteger(data.total) ||
            data.total < start+data.items.length || (total != null && total !== data.total)) fail('NETWORK_REQUEST_FAILED');
        total = data.total;
        for (const item of data.items) {
          if (!item || (!item.collaborative && item.owner?.id !== account.id)) continue;
          const mapped = playlist(item,account.id);
          if (mapped) writable.push({...mapped,isEditable:true});
        }
        start += data.items.length;
        if (start === total) return {items:writable.slice(offset,offset+size),page,pageSize:size,total:writable.length,hasMore:writable.length>offset+size};
        if (!data.items.length) fail('NETWORK_REQUEST_FAILED');
      }
      fail('UNSUPPORTED_OPERATION');
    },
    async addTrackToPlaylist(item, collection, host) {
      const itemId = id(item?.id);
      const resource = `playlists/${id(collection)}`;
      const account = await profile(host);
      if (!account) fail('LOGIN_REQUIRED');
      const data = await get(host, resource, { fields: 'id,collaborative,owner(id)' });
      if (data?.id !== collection || (!data.collaborative && data.owner?.id !== account.id)) fail('PERMISSION_DENIED');
      await get(host, `${resource}/items`, {}, { uris: [`spotify:track:${itemId}`] });
    },
    async createPlaylist(title, host) {
      const clean = name(title, '', 1024);
      if (!clean) fail('INVALID_ARGUMENT');
      const created = await get(host, 'me/playlists', {}, { name: clean, public: false }, 'POST');
      return playlist(created, created?.owner?.id) ?? { id: id(created?.id), title: clean, isEditable: true };
    },
    async renamePlaylist(playlistId, title, host) {
      const clean = name(title, '', 1024);
      if (!clean) fail('INVALID_ARGUMENT');
      await get(host, `playlists/${id(playlistId)}`, {}, { name: clean }, 'PUT');
    },
    async deletePlaylist(playlistId, host) {
      if (playlistId === likedSongs.id) fail('PERMISSION_DENIED');
      await get(host, `playlists/${id(playlistId)}/followers`, {}, undefined, 'DELETE');
    },
    async removePlaylistMember(playlistId, memberId, host) {
      const member = parseMember(memberId);
      await checkMembers(host, playlistId, [member]);
      // Only the positional version of the endpoint is safe for duplicate URIs.
      // Never fall back to DELETE /items with a bare URI, including after a 404.
      const result = await get(host, `playlists/${id(playlistId)}/tracks`, {}, {
        tracks: [{uri:`spotify:track:${member.trackId}`, positions:[member.position]}], snapshot_id:member.snapshot,
      }, 'DELETE');
      if (!snapshotId(result?.snapshot_id) || result.snapshot_id === member.snapshot) fail('NETWORK_REQUEST_FAILED');
    },
    async movePlaylistMember(playlistId, memberId, anchorId, before, host) {
      const resource = `playlists/${id(playlistId)}`;
      const member = parseMember(memberId);
      const anchor = parseMember(anchorId);
      if (typeof before !== 'boolean' || member.snapshot !== anchor.snapshot || member.position === anchor.position) fail('INVALID_ARGUMENT');
      await checkMembers(host, playlistId, [member, anchor]);
      const insertBefore = anchor.position + (before ? 0 : 1);
      if (insertBefore === member.position || insertBefore === member.position + 1) return;
      await get(host, `${resource}/items`, {}, {
        range_start: member.position, insert_before: insertBefore, range_length: 1, snapshot_id: member.snapshot,
      }, 'PUT');
    },
    accountSummary: profile,
    async authenticationStatus(host) {
      if (!host.account) return { type: 'signedOut' };
      try { return { type: 'signedIn', account: await profile(host) }; }
      catch (error) {
        if (error?.code === 'AUTH_EXPIRED') return { type: 'expired', accountId: host.account.id };
        throw error;
      }
    },
    async playlistDetail(value, page, size, host) {
      if (value === likedSongs.id) {
        const data = await get(host, 'me/tracks', paging(page, size));
        return { summary: likedSongs, tracks: pageResult(data, page, size, entry => track(entry?.track)) };
      }
      const resource = `playlists/${id(value)}`;
      const rawPlaylist = await get(host, resource, { fields: 'id,name,images,description,collaborative,owner(id,display_name),snapshot_id,items(total),tracks(total)' });
      const account = await profile(host);
      if (!account) fail('LOGIN_REQUIRED');
      const summary = playlist(rawPlaylist, account.id);
      if (!summary || summary.id !== value) fail('NOT_FOUND');
      const pageOpts = paging(page, size);
      const data = await get(host, `${resource}/items`, { ...pageOpts, fields: 'items(item(id,name,type,is_local,is_playable,duration_ms,external_ids(isrc),artists(id,name),album(id,name,images)),track(id,name,type,is_local,is_playable,duration_ms,external_ids(isrc),artists(id,name),album(id,name,images))),total,next' });
      const tracks = pageResult(data, page, size, entry => track(entry?.item ?? entry?.track));
      const current = snapshotId(rawPlaylist?.snapshot_id) && summary.isEditable
        ? await get(host, resource, { fields: 'id,snapshot_id' }) : null;
      const consistent = current?.id === value && current.snapshot_id === rawPlaylist.snapshot_id;
      const memberIds = (consistent && Array.isArray(data?.items) ? data.items : []).slice(0, size)
        .map((entry, index) => {
          const item = track(entry?.item ?? entry?.track);
          return item ? `${pageOpts.offset + index}:${item.id}:${rawPlaylist.snapshot_id}` : null;
        }).filter(Boolean);
      return { summary, tracks, ...(memberIds.length ? { memberIds } : {}) };
    },
    async albumDetail(value, page, size, host) {
      const resource = `albums/${id(value)}`;
      const root = await get(host, resource);
      const summary = album(root);
      if (!summary || summary.id !== value) fail('NOT_FOUND');
      const data = await get(host, `${resource}/tracks`, paging(page, size));
      return { summary, tracks: pageResult(data, page, size, item => track(item, root)) };
    },
    async artistDetail(value, page, size, host) {
      const resource = `artists/${id(value)}`;
      const summary = artist(await get(host, resource));
      if (!summary || summary.id !== value) fail('NOT_FOUND');
      const data = await get(host, `${resource}/top-tracks`);
      const all = (Array.isArray(data.tracks) ? data.tracks : []).map(item => track(item)).filter(Boolean);
      const offset = (page - 1) * size;
      return { summary, tracks: { ...empty(page, size), items: all.slice(offset, offset + size), total: all.length, hasMore: offset + size < all.length } };
    },
    async savedAlbums(page, size, host) {
      return pageResult(await get(host, 'me/albums', paging(page, size)), page, size, entry => album(entry?.album));
    },
    async followedArtists(page, size, host) {
      const account = await profile(host);
      if (!account) fail('LOGIN_REQUIRED');
      const key = `following.${Math.min(size,50)}`;
      let state;
      try { state = JSON.parse(await host.storage.get(key) ?? '{}'); } catch { state = {}; }
      const saved = page > 1 && state?.account === account.id && state.pages && typeof state.pages === 'object' ? state.pages : {};
      let current = page;
      while (current>1 && !isId(saved[current]) && page-current<15) current--;
      if (page-current>=15) fail('UNSUPPORTED_OPERATION');
      let result;
      for (;current<=page;current++) {
        const after = current===1 ? null : saved[current];
        const data = await get(host,'me/following',{type:'artist',limit:Math.min(size,50),...(after ? {after} : {})});
        if (!Array.isArray(data.artists?.items)) fail('NETWORK_REQUEST_FAILED');
        result = pageResult(data.artists,current,size,artist);
        const cursor = data.artists.cursors?.after;
        if (result.hasMore && (!isId(cursor) || cursor===after)) fail('NETWORK_REQUEST_FAILED');
        if (result.hasMore) saved[current+1]=cursor;
        else {
          delete saved[current+1];
          if (current<page) result=empty(page,size);
          break;
        }
      }
      for (const position of Object.keys(saved)) if (+position<page-10 || +position>current+1) delete saved[position];
      await host.storage.set(key,JSON.stringify({account:account.id,pages:saved}));
      return result;
    },
    async resolvePlayback(item, _quality, host) {
      if (typeof item?.id !== 'string' || !/^[A-Za-z0-9]{22}$/.test(item.id) ||
          ['previewOnly','unavailable'].includes(item.availability)) return {type:'unavailable'};
      if (!host.account || item.spotifyNativeMediaAvailable !== true) return {type:'loginRequired'};
      return {type:'nativeAccountMedia',id:item.id};
    },
    async resolveDownload(item, quality, host) {
      return globalThis.meloxPlugin.resolvePlayback(item,quality,host);
    },
    async uiPage(_request, host) {
      let status = '未登录';
      if (host.account) {
        try {
          const p = await profile(host);
          status = `已登录：${p.displayName}${p.subtitle ? ` (${p.subtitle})` : ''}`;
        } catch (err) {
          status = err?.code === 'AUTH_EXPIRED' ? 'Access Token 已过期，请在插件账号页更新' : `当前账号：${host.account.displayName}`;
        }
      }
      return {
        title: 'Spotify 账号与播放说明',
        template: 'detail',
        controls: [
          { id: 'status', type: 'status', label: '会话状态', value: status },
          { id: 'playback', type: 'status', label: '音频播放', value: 'Spotify Web API 不提供全曲。经审核的插件需关联当前宿主 Spotify 账号并开启授权媒体开关，由宿主原生引擎解析同一首歌。导入的 Web API Token 只用于目录与歌单。' },
          { id: 'token_hint', type: 'status', label: '权限要求', value: '歌单读写需 playlist-modify-public/private；点赞需 user-library-read/modify；关注艺人需 user-follow-read。' },
        ],
      };
    },
    async uiAction() { return { refresh: true }; },
  };
})();
