'use strict';

function text(value) {
  return value == null ? '' : String(value).trim();
}
function stripHtml(value) {
  return text(value).replace(/<[^>]+>/g, '').trim();
}
function artistNames(value) {
  if (Array.isArray(value)) {
    return value.map((item) => stripHtml(item && (item.name || item.title))).filter(Boolean).join(' / ');
  }
  return stripHtml(value);
}

function normalizeNeteaseTrack(song) {
  if (!song || typeof song !== 'object') return null;
  const album = song.al || song.album || {};
  return {
    platform: 'netease',
    id: text(song.id),
    title: stripHtml(song.name),
    artist: artistNames(song.ar || song.artists),
    album: stripHtml(album.name),
    cover: text(album.picUrl || album.blurPicUrl),
    durationMs: Number(song.dt || song.duration || 0) || null,
    fee: Number(song.fee || 0),
  };
}

function normalizeQQTrack(song) {
  if (!song || typeof song !== 'object') return null;
  const album = song.album || {};
  const albumMid = text(album.mid || song.albummid || song.albumMid);
  return {
    platform: 'qq',
    id: text(song.mid || song.songmid || song.id || song.songid),
    title: stripHtml(song.title || song.name || song.songname),
    artist: artistNames(song.singer || song.singers || song.artist),
    album: stripHtml(album.name || song.albumname),
    cover: albumMid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}.jpg` : '',
    durationMs: Number(song.interval || song.duration || 0) ? Number(song.interval || song.duration) * 1000 : null,
    songId: text(song.id || song.songid),
  };
}

function normalizeSearch(platform, body) {
  if (platform === 'netease') {
    const songs = body?.result?.songs || body?.data?.songs || [];
    return (Array.isArray(songs) ? songs : []).map(normalizeNeteaseTrack).filter((x) => x && x.id && x.title);
  }
  const songs = body?.songs || body?.data?.body?.item_song || body?.data?.song?.list || [];
  return (Array.isArray(songs) ? songs : []).map(normalizeQQTrack).filter((x) => x && x.id && x.title);
}

function normalizeNeteaseQrStatus(body, responseCookie) {
  const code = Number(body?.code);
  const status = code === 803 ? 'success' : code === 802 ? 'scanned' : code === 800 ? 'expired' : code === 801 ? 'waiting' : 'error';
  const cookie = text(body?.cookie) || (Array.isArray(responseCookie) ? responseCookie.map((x) => text(x).split(';')[0]).filter(Boolean).join('; ') : '');
  return {
    status,
    code,
    message: text(body?.message) || ({ success: '登录成功', scanned: '已扫码，请在手机上确认', waiting: '等待扫码', expired: '二维码已过期', error: '扫码状态异常' }[status]),
    ...(status === 'success' && cookie ? { cookie } : {}),
  };
}

function normalizeQQQrStatus(body) {
  const code = Number(body?.code);
  const status = code === 200 ? 'success' : code === 802 ? 'scanned' : code === 800 ? 'expired' : code === 803 ? 'refused' : code === 801 ? 'waiting' : 'error';
  const cookie = text(body?.cookieStr);
  return {
    status,
    code,
    message: text(body?.message) || ({ success: '登录成功', scanned: '已扫码，请确认', waiting: '等待扫码', expired: '二维码已过期', refused: '已取消登录', error: '扫码状态异常' }[status]),
    ...(status === 'success' && cookie ? { cookie } : {}),
    ...(body?.expiresAt ? { expiresAt: body.expiresAt } : {}),
  };
}

function normalizePlaylists(platform, body) {
  if (platform === 'netease') {
    const list = body?.playlist || body?.data?.playlist || [];
    return (Array.isArray(list) ? list : []).map((item) => ({
      platform,
      id: text(item.id),
      title: stripHtml(item.name),
      cover: text(item.coverImgUrl),
      trackCount: Number(item.trackCount || 0) || null,
      creator: stripHtml(item.creator?.nickname),
    })).filter((x) => x.id && x.title);
  }

  const found = [];
  const seen = new Set();
  function visit(value, depth) {
    if (!value || depth > 8 || found.length >= 100) return;
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, depth + 1));
      return;
    }
    if (typeof value !== 'object') return;
    const id = text(value.tid || value.dissid || value.diss_id || value.dirId || value.dirid || value.dir_id || value.playlist_id || value.id);
    const title = stripHtml(value.dirName || value.dissname || value.title || value.name || value.dirname);
    const looksLikePlaylist = id && title && (
      value.dirId || value.dissid || value.diss_id || value.tid || value.dirid || value.dir_id || value.playlist_id || value.songNum || value.songnum || value.song_cnt || value.song_count || value.total_song_num || value.logo || value.picUrl || value.picurl || value.pic || value.cover
    );
    if (looksLikePlaylist && !seen.has(id)) {
      seen.add(id);
      found.push({
        platform,
        id,
        title,
        cover: text(value.picUrl || value.bigpicUrl || value.logo || value.picurl || value.cover || value.pic || value.imgurl),
        trackCount: Number(value.songNum || value.songnum || value.song_cnt || value.song_count || value.total_song_num || value.songCount || 0) || null,
        creator: stripHtml(value.creator?.nick || value.nick || value.creator),
      });
    }
    Object.values(value).forEach((item) => visit(item, depth + 1));
  }
  visit(body, 0);
  return found;
}

module.exports = {
  normalizeNeteaseTrack,
  normalizeQQTrack,
  normalizeSearch,
  normalizeNeteaseQrStatus,
  normalizeQQQrStatus,
  normalizePlaylists,
};
