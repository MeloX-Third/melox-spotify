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
      result.hasMore = received === limit && offset <= 1000 && batch.hasMore;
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
  async function playlists(page, size, host) {
    return pageResult(await get(host, 'me/playlists', paging(page, size)), page, size, item => playlist(item));
  }
  const likedSongs = { id: 'liked-songs', title: '已点赞歌曲', isEditable: false };
  function parseMember(memberId) {
    const m = /^(?:(\d+):)?([A-Za-z0-9]{22})$/.exec(memberId);
    if (!m) fail('INVALID_ARGUMENT');
    return { pos: m[1] !== undefined ? Number(m[1]) : undefined, trackId: m[2] };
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

  globalThis.meloxPlugin = {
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
        const data = await get(host, 'me/playlists', { limit: 1 });
        return { ...empty(page, size), items: [likedSongs], hasMore: Boolean(data.items?.length) };
      }
      const data = await get(host, 'me/playlists', {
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
      const data = await get(host, 'me/playlists', paging(page, size));
      const result = pageResult(data, page, size, item => {
        const mapped = (item?.collaborative || item?.owner?.id === account.id) ? playlist(item, account.id) : null;
        return mapped ? { ...mapped, isEditable: true } : null;
      });
      delete result.total;
      return result;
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
      const { trackId } = parseMember(memberId);
      await get(host, `playlists/${id(playlistId)}/items`, {}, { uris: [`spotify:track:${trackId}`] }, 'DELETE');
    },
    async movePlaylistMember(playlistId, memberId, anchorId, before, host) {
      const resource = `playlists/${id(playlistId)}`;
      const m = parseMember(memberId);
      const a = parseMember(anchorId);
      let from = m.pos;
      let anchor = a.pos;
      if (from === undefined || anchor === undefined) {
        const data = await get(host, `${resource}/items`, { limit: 100, offset: 0, fields: 'items(item(id),track(id))' });
        const ids = (Array.isArray(data?.items) ? data.items : []).map(entry => (entry?.item ?? entry?.track)?.id);
        from = ids.indexOf(m.trackId);
        anchor = ids.indexOf(a.trackId);
        if (from < 0 || anchor < 0) fail('NOT_FOUND');
      }
      if (from === anchor) return;
      const insertBefore = anchor + (before ? 0 : 1);
      await get(host, `${resource}/items`, {}, { range_start: from, insert_before: Math.max(0, insertBefore), range_length: 1 }, 'PUT');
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
      const rawPlaylist = await get(host, resource, { fields: 'id,name,images,description,collaborative,owner(id,display_name),items(total),tracks(total)' });
      const summary = playlist(rawPlaylist, rawPlaylist?.owner?.id);
      if (!summary || summary.id !== value) fail('NOT_FOUND');
      const pageOpts = paging(page, size);
      const data = await get(host, `${resource}/items`, { ...pageOpts, fields: 'items(item(id,name,type,is_local,is_playable,duration_ms,external_ids(isrc),artists(id,name),album(id,name,images)),track(id,name,type,is_local,is_playable,duration_ms,external_ids(isrc),artists(id,name),album(id,name,images))),total,next' });
      const tracks = pageResult(data, page, size, entry => track(entry?.item ?? entry?.track));
      const memberIds = tracks.items.map((item, idx) => `${pageOpts.offset + idx}:${item.id}`);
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
      const key = `following.${Math.min(size, 50)}`;
      const saved = page === 1 ? {} : JSON.parse(await host.storage.get(key) ?? '{}');
      const after = saved[page];
      if (page > 1 && !isId(after)) return empty(page, size);
      const data = await get(host, 'me/following', { type: 'artist', limit: Math.min(size, 50), ...(after ? { after } : {}) });
      const result = pageResult(data.artists, page, size, artist);
      const cursor = data.artists?.cursors?.after;
      result.hasMore = result.hasMore && isId(cursor) && cursor !== after;
      if (result.hasMore) saved[page + 1] = cursor;
      else delete saved[page + 1];
      for (const position of Object.keys(saved)) if (Number(position) < page - 10) delete saved[position];
      await host.storage.set(key, JSON.stringify(saved));
      return result;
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
          { id: 'playback', type: 'status', label: '音频播放', value: 'Spotify Web API 不提供全曲音频流；开启「跨平台自动匹配回退」后播放 Spotify 曲目会自动通过其他已启用音源匹配播放，或在完整版 MeloX 中使用内置 librespot。' },
          { id: 'token_hint', type: 'status', label: '权限要求', value: '歌单读写需 playlist-modify-public/private；点赞需 user-library-read/modify；关注艺人需 user-follow-read。' },
        ],
      };
    },
    async uiAction() { return { refresh: true }; },
  };
})();
