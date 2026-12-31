'use strict';

const crypto = require('crypto');
const {
  normalizeSearch,
  normalizeNeteaseQrStatus,
  normalizeQQQrStatus,
  normalizePlaylists,
} = require('./normalize');

const DEFAULT_ORIGINS = ['https://lh777hj.github.io'];

function allowedOrigins(env) {
  const extra = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((x) => x.trim().replace(/\/$/, ''))
    .filter(Boolean);
  return new Set([...DEFAULT_ORIGINS, ...extra]);
}

function isOriginAllowed(origin, env) {
  if (!origin) return true;
  const clean = String(origin).replace(/\/$/, '');
  if (allowedOrigins(env).has(clean)) return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(clean);
}

function timingSafeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function sendJson(res, status, payload, corsOrigin) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (corsOrigin) {
    res.setHeader('Access-Control-Allow-Origin', corsOrigin);
    res.setHeader('Vary', 'Origin');
  }
  res.end(body);
}
function ok(res, data, corsOrigin, status = 200) {
  sendJson(res, status, { ok: true, data }, corsOrigin);
}
function fail(res, status, code, message, corsOrigin) {
  sendJson(res, status, { ok: false, error: { code, message } }, corsOrigin);
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) return JSON.parse(req.body);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw Object.assign(new Error('请求体过大'), { status: 413, code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function upstreamError(error) {
  const status = Number(error?.status || error?.response?.status || 502);
  const message = String(error?.body?.message || error?.body?.msg || error?.message || '音乐接口请求失败')
    .replace(/(cookie|token|musickey|qm_keyst)[^,;\s]*/gi, '$1=[redacted]')
    .slice(0, 240);
  return { status: status >= 400 && status < 600 ? status : 502, message };
}


function shapeOf(value, depth = 0) {
  if (depth > 3 || value == null) return typeof value;
  if (Array.isArray(value)) return `array(${value.length})` + (value.length ? `[${shapeOf(value[0], depth + 1)}]` : '');
  if (typeof value === 'object') {
    return '{' + Object.entries(value).slice(0, 20).map(([k, v]) => k + ':' + (k === 'code' || k === 'ret' ? String(v) : shapeOf(v, depth + 1))).join(',') + '}';
  }
  return typeof value;
}


// 封面代理：只允许音乐图床域名，防 SSRF（拒绝内网/非白名单/带凭据 URL）
function isCoverUrlAllowed(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (u.port && u.port !== '80' && u.port !== '443') return null;
  const host = u.hostname.toLowerCase();
  const allowed = host === 'y.gtimg.cn' || host.endsWith('.gtimg.cn')
    || host === 'music.126.net' || host.endsWith('.music.126.net');
  return allowed ? u : null;
}

async function proxyCover(res, rawUrl, corsOrigin, fetchImpl) {
  let target = isCoverUrlAllowed(rawUrl);
  if (!target) return fail(res, 403, 'COVER_HOST_FORBIDDEN', '只允许代理 QQ音乐/网易云图床的封面', corsOrigin);
  for (let hop = 0; hop <= 3; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    let upstream;
    try {
      upstream = await fetchImpl(target.toString(), {
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'image/*' },
      });
    } catch {
      return fail(res, 502, 'COVER_FETCH_FAILED', '封面图床请求失败', corsOrigin);
    } finally {
      clearTimeout(timer);
    }
    if (upstream.status >= 300 && upstream.status < 400) {
      const location = upstream.headers.get('location');
      target = location ? isCoverUrlAllowed(new URL(location, target).toString()) : null;
      if (!target) return fail(res, 403, 'COVER_HOST_FORBIDDEN', '封面跳转到了不允许的域名', corsOrigin);
      continue;
    }
    if (!upstream.ok) return fail(res, 502, 'COVER_FETCH_FAILED', '封面图床返回 ' + upstream.status, corsOrigin);
    const type = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!type.startsWith('image/')) return fail(res, 502, 'COVER_NOT_IMAGE', '封面地址返回的不是图片', corsOrigin);
    const declared = Number(upstream.headers.get('content-length') || 0);
    if (declared > 5 * 1024 * 1024) return fail(res, 502, 'COVER_TOO_LARGE', '封面图片过大', corsOrigin);
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length > 5 * 1024 * 1024) return fail(res, 502, 'COVER_TOO_LARGE', '封面图片过大', corsOrigin);
    res.statusCode = 200;
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('Cache-Control', 'private, max-age=86400');
    if (corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', corsOrigin);
      res.setHeader('Vary', 'Origin');
    }
    return res.end(buf);
  }
  return fail(res, 502, 'COVER_FETCH_FAILED', '封面跳转次数过多', corsOrigin);
}

function createHandler(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetch || fetch;
  let netease = options.netease || null;
  let qq = options.qq || null;
  const getNetease = () => (netease ||= require('@neteasecloudmusicapienhanced/api'));
  const getQQ = async () => {
    if (!qq) {
      const mod = await import('qqmusic-api-enhanced');
      qq = mod.default && Object.keys(mod).length <= 1 ? mod.default : { ...mod.default, ...mod };
    }
    return qq;
  };

  return async function handler(req, res) {
    const origin = req.headers?.origin || '';
    const corsOrigin = isOriginAllowed(origin, env) && origin ? origin : '';
    if (origin && !corsOrigin) {
      return fail(res, 403, 'ORIGIN_FORBIDDEN', '这个来源不允许访问音乐后端', '');
    }
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      if (corsOrigin) {
        res.setHeader('Access-Control-Allow-Origin', corsOrigin);
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Music-Token');
        res.setHeader('Access-Control-Max-Age', '86400');
        res.setHeader('Vary', 'Origin');
      }
      return res.end();
    }

    const url = new URL(req.url || '/', 'http://localhost');
    const routedPath = url.searchParams.get('__path');
    const path = (routedPath || url.pathname).replace(/\/$/, '') || '/';

    if ((path === '/' || path === '/health' || path === '/api/health') && req.method === 'GET') {
      return ok(res, {
        service: 'jj-music-api',
        status: 'ok',
        platforms: ['netease', 'qq'],
        tokenRequired: Boolean(env.MUSIC_API_TOKEN),
      }, corsOrigin);
    }

    if (env.MUSIC_API_TOKEN && !timingSafeEqual(req.headers?.['x-music-token'], env.MUSIC_API_TOKEN)) {
      return fail(res, 401, 'TOKEN_REQUIRED', '音乐后端访问口令不正确', corsOrigin);
    }

    try {
      const body = req.method === 'POST' ? await readJson(req) : {};
      const cookie = typeof body.cookie === 'string' ? body.cookie : '';

      if (path === '/api/cover' && req.method === 'GET') {
        return proxyCover(res, url.searchParams.get('url') || '', corsOrigin, fetchImpl);
      }

      if (path === '/api/netease/qr/create' && req.method === 'POST') {
        const keyRes = await getNetease().login_qr_key({ timestamp: Date.now() });
        const key = keyRes?.body?.data?.unikey || keyRes?.body?.unikey;
        if (!key) throw new Error('网易云没有返回二维码 key');
        const qrRes = await getNetease().login_qr_create({ key, qrimg: true, timestamp: Date.now() });
        const data = qrRes?.body?.data || {};
        return ok(res, {
          platform: 'netease',
          key,
          qrimg: data.qrimg || '',
          qrurl: data.qrurl || '',
          message: '请用网易云音乐 App 扫码',
        }, corsOrigin);
      }

      if (path === '/api/netease/qr/check' && req.method === 'POST') {
        if (!body.key) return fail(res, 400, 'KEY_REQUIRED', '缺少二维码 key', corsOrigin);
        const result = await getNetease().login_qr_check({ key: body.key, timestamp: Date.now() });
        return ok(res, normalizeNeteaseQrStatus(result?.body, result?.cookie), corsOrigin);
      }

      if (path === '/api/qq/qr/create' && req.method === 'POST') {
        const type = ['qq', 'wx', 'mobile'].includes(body.type) ? body.type : 'qq';
        const result = await (await getQQ()).login_qr_create({ type });
        const data = result?.body || {};
        if (!data.qrimg && !data.qrcode && !data.url && !data.qrurl) {
          throw new Error(data.message || 'QQ音乐没有返回二维码');
        }
        return ok(res, {
          platform: 'qq',
          type,
          qrimg: data.qrimg || data.qrcode || '',
          qrurl: data.qrurl || data.url || '',
          session: {
            type,
            qrsig: data.qrsig || '',
            ptqrtoken: data.ptqrtoken || '',
            uuid: data.uuid || '',
            qrcodeID: data.qrcodeID || '',
            guid: data.guid || '',
          },
          message: type === 'mobile' ? '请用 QQ音乐 App 扫码' : type === 'wx' ? '请用微信扫码' : '请用手机 QQ 扫码',
        }, corsOrigin);
      }

      if (path === '/api/qq/qr/check' && req.method === 'POST') {
        const session = body.session && typeof body.session === 'object' ? body.session : body;
        const type = ['qq', 'wx', 'mobile'].includes(session.type) ? session.type : 'qq';
        const result = await (await getQQ()).login_qr_check({
          type,
          qrsig: session.qrsig || undefined,
          ptqrtoken: session.ptqrtoken || undefined,
          uuid: session.uuid || undefined,
          qrcodeID: session.qrcodeID || undefined,
          guid: session.guid || undefined,
        });
        return ok(res, normalizeQQQrStatus(result?.body), corsOrigin);
      }

      const match = path.match(/^\/api\/(netease|qq)\/(search|song-url|playlists|playlist-tracks|status|lyric|recommend|comments)$/);
      if (match && req.method === 'POST') {
        const platform = match[1];
        const action = match[2];

        if (action === 'search') {
          const q = String(body.q || body.keywords || '').trim();
          if (!q) return fail(res, 400, 'QUERY_REQUIRED', '请输入歌名或歌手', corsOrigin);
          const limit = Math.min(Math.max(Number(body.limit) || 20, 1), 50);
          const result = platform === 'netease'
            ? await getNetease().cloudsearch({ keywords: q, type: 1, limit, cookie })
            : await (await getQQ()).search({ keywords: q, type: 0, limit, cookie });
          return ok(res, { platform, tracks: normalizeSearch(platform, result?.body) }, corsOrigin);
        }

        if (action === 'song-url') {
          const id = String(body.id || '').trim();
          if (!id) return fail(res, 400, 'ID_REQUIRED', '缺少歌曲 ID', corsOrigin);
          if (platform === 'netease') {
            let result = await getNetease().song_url_v1({ id, level: body.quality || 'exhigh', cookie });
            let item = result?.body?.data?.[0];
            if (!item?.url && (body.quality || 'exhigh') !== 'standard') {
              result = await getNetease().song_url_v1({ id, level: 'standard', cookie });
              item = result?.body?.data?.[0];
            }
            if (!item?.url) return fail(res, 404, 'PLAY_URL_UNAVAILABLE', '这首歌暂时拿不到播放地址，可能是会员或版权限制', corsOrigin);
            return ok(res, { platform, id, url: item.url, type: item.type || '', expiresAt: item.expi ? Date.now() + Number(item.expi) * 1000 : null }, corsOrigin);
          }
          const result = await (await getQQ()).song_url({ id, type: body.quality || '320', cookie });
          const item = result?.body?.data?.[0];
          if (!item?.url) return fail(res, 404, 'PLAY_URL_UNAVAILABLE', '这首歌暂时拿不到播放地址，可能是会员或版权限制', corsOrigin);
          return ok(res, { platform, id, url: item.url, type: item.type || '', expiresAt: item.expiration || null }, corsOrigin);
        }

        if (action === 'recommend') {
          if (platform === 'netease') {
            const result = cookie && typeof getNetease().recommend_songs === 'function'
              ? await getNetease().recommend_songs({ cookie })
              : await getNetease().personalized_newsong({ limit: 30, cookie });
            const songs = result?.body?.data?.dailySongs || result?.body?.result?.map((x) => x.song || x) || [];
            return ok(res, { platform, tracks: normalizeSearch(platform, { result: { songs } }) }, corsOrigin);
          }
          const result = await (await getQQ()).recommend_songs({ type: 5, cookie });
          const data = result?.body?.data || {};
          const songs = data.songlist || data.song_list || data.list || data.new_song || [];
          return ok(res, { platform, tracks: normalizeSearch(platform, { songs: Array.isArray(songs) ? songs : [] }) }, corsOrigin);
        }

        if (action === 'lyric') {
          const id = String(body.id || '').trim();
          if (!id) return fail(res, 400, 'ID_REQUIRED', '缺少歌曲 ID', corsOrigin);
          if (platform === 'netease') {
            const result = await getNetease().lyric({ id, cookie });
            return ok(res, { platform, id, lyric: result?.body?.lrc?.lyric || '' }, corsOrigin);
          }
          const result = await (await getQQ()).lyric({ id, qrc: false, cookie });
          let lyric = result?.body?.lyric || '';
          if (/^\[\d+,\d+\]/m.test(lyric)) {
            lyric = lyric.split(/\r?\n/).map((line) => {
              const m = line.match(/^\[(\d+),(\d+)\](.*)$/);
              if (!m) return '';
              const sec = Number(m[1]) / 1000;
              const mm = String(Math.floor(sec / 60)).padStart(2, '0');
              const ss = (sec % 60).toFixed(2).padStart(5, '0');
              const text = m[3].replace(/\(\d+,\d+\)/g, '');
              return text ? `[${mm}:${ss}]${text}` : '';
            }).filter(Boolean).join('\n');
          }
          return ok(res, { platform, id, lyric, trans: result?.body?.trans || '' }, corsOrigin);
        }

        if (action === 'comments') {
          const id = String(body.id || '').trim();
          if (!id) return fail(res, 400, 'ID_REQUIRED', '缺少歌曲 ID', corsOrigin);
          const page = Math.max(1, Math.min(200, Number(body.page || 1) || 1));
          const limit = Math.max(10, Math.min(50, Number(body.limit || 50) || 50));
          if (platform === 'netease') {
            const result = await getNetease().comment_music({ id, limit, offset: (page - 1) * limit, cookie });
            const hot = page === 1 ? (result?.body?.hotComments || []) : [];
            const list = [...hot, ...(result?.body?.comments || [])];
            const seen = new Set();
            const comments = list.filter((c) => c && c.commentId && !seen.has(c.commentId) && seen.add(c.commentId)).map((c) => ({
              id: String(c.commentId), user: c.user?.nickname || '听众', avatar: c.user?.avatarUrl || '', content: c.content || '',
              likes: c.likedCount || 0, time: c.time || null,
            })).filter((c) => c.content);
            const total = Number(result?.body?.total || 0);
            return ok(res, { platform, id, comments, page, limit, total, hasMore: page * limit < total }, corsOrigin);
          }
          const qq = await getQQ();
          let songId = Number(body.songId || (/^\d+$/.test(id) ? id : 0));
          if (!songId && typeof qq.song_detail === 'function') {
            try {
              const detail = await qq.song_detail({ id, cookie });
              const info = detail?.body?.data?.track_info || detail?.body?.track_info || detail?.body?.data?.[0] || {}
              songId = Number(info.id || info.songid || 0);
            } catch {}
          }
          if (!songId) return ok(res, { platform, id, comments: [], page, limit, total: 0, hasMore: false }, corsOrigin);
          // 完整评论列表（非仅热门）：H5 接口 pagenum 从 0 开始，hot_comment 只在第 0 页
          let list = []; let total = 0;
          try {
            // QQ H5 每页最多 25 条，合并两页凑满 limit
            for (let i = 0; i < 2; i++) {
              const params = new URLSearchParams({
                g_tk: '5381', loginUin: '0', hostUin: '0', format: 'json', inCharset: 'utf8', outCharset: 'utf-8',
                notice: '0', platform: 'yqq.json', needNewCode: '0', cid: '205360772', reqtype: '2', biztype: '1',
                topid: String(songId), cmd: '8', needmusiccrit: '0', pagenum: String((page - 1) * 2 + i), pagesize: '25',
                lasthotcommentid: '', domain: 'qq.com', ct: '24', cv: '10101010',
              });
              const resp = await fetch('https://c.y.qq.com/base/fcgi-bin/fcg_global_comment_h5.fcg?' + params, {
                headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://y.qq.com/' },
              });
              const json = await resp.json();
              total = Number(json?.comment?.commenttotal || total || 0);
              if (page === 1 && i === 0) list.push(...(json?.hot_comment?.commentlist || []));
              const part = json?.comment?.commentlist || [];
              list.push(...part);
              if (part.length < 25) break;
            }
          } catch {}
          if (!list.length && page === 1 && typeof qq.request === 'function') {
            try {
              const result = await qq.request('music.globalComment.CommentRead', 'GetHotCommentList', {
                BizType: 1, BizId: String(songId), PageNum: 1, PageSize: limit, LastCommentSeqNo: '',
              }, { cookie, platform: 'web' });
              list = result?.body?.comments || result?.body?.CommentList || result?.body?.comment_list || [];
            } catch {}
          }
          const seen = new Set();
          const comments = (Array.isArray(list) ? list : []).map((c) => ({
            id: String(c.commentid || c.commentId || c.rootcommentid || ''),
            user: c.nick || c.nickname || c.user?.nick || c.rootcommentnick || '听众',
            avatar: c.avatarurl || c.avatar || c.headurl || c.rootcommentavatar || '',
            content: c.rootcommentcontent || c.content || '',
            likes: c.praise_num || c.like_num || c.likes || c.praisenum || 0,
            time: c.time || c.pub_time || null,
          })).filter((c) => c.content && (!c.id || (!seen.has(c.id) && seen.add(c.id))));
          return ok(res, { platform, id, comments, page, limit, total, hasMore: total ? page * limit < total : comments.length >= limit }, corsOrigin);
        }

        if (action === 'playlist-tracks') {
          if (platform === 'netease') {
            if (!body.id) return fail(res, 400, 'ID_REQUIRED', '缺少歌单 ID', corsOrigin);
            const result = await getNetease().playlist_track_all({ id: body.id, limit: 1000, cookie });
            return ok(res, { platform, tracks: normalizeSearch(platform, { result: { songs: result?.body?.songs || [] } }) }, corsOrigin);
          }
          if (!body.id) return fail(res, 400, 'ID_REQUIRED', '缺少歌单 ID', corsOrigin);
          const result = await (await getQQ()).playlist_track_all({ id: body.id, limit: 1000, cookie });
          const songs = result?.body?.songs || [];
          return ok(res, { platform, tracks: normalizeSearch(platform, { songs }) }, corsOrigin);
        }

        if (action === 'status') {
          if (!cookie) return ok(res, { platform, loggedIn: false }, corsOrigin);
          if (platform === 'netease') {
            const result = await getNetease().login_status({ cookie });
            const profile = result?.body?.data?.profile || result?.body?.profile;
            const account = result?.body?.data?.account || result?.body?.account;
            return ok(res, {
              platform,
              loggedIn: Boolean(profile || account),
              user: profile ? { id: String(profile.userId || ''), nickname: profile.nickname || '', avatar: profile.avatarUrl || '' } : null,
            }, corsOrigin);
          }
          const result = await (await getQQ()).login_status({ cookie });
          const data = result?.body || {};
          return ok(res, {
            platform,
            loggedIn: Boolean(data.isLogin),
            user: data.isLogin ? { id: String(data.uin || data.account?.userId || ''), nickname: data.nickname || data.account?.nickname || '', avatar: data.avatarUrl || data.account?.avatarUrl || '' } : null,
            ...(data.cookieStr && data.cookieStr !== cookie ? { cookie: data.cookieStr } : {}),
          }, corsOrigin);
        }

        if (action === 'playlists') {
          if (!cookie) return fail(res, 401, 'LOGIN_REQUIRED', '请先扫码登录', corsOrigin);
          if (platform === 'netease') {
            let uid = body.uid;
            if (!uid) {
              const status = await getNetease().login_status({ cookie });
              uid = status?.body?.data?.profile?.userId || status?.body?.profile?.userId || status?.body?.data?.account?.id;
            }
            if (!uid) return fail(res, 401, 'LOGIN_EXPIRED', '网易云登录已失效，请重新扫码', corsOrigin);
            const result = await getNetease().user_playlist({ uid, limit: 100, cookie });
            return ok(res, { platform, playlists: normalizePlaylists(platform, result?.body) }, corsOrigin);
          }
          const qq = await getQQ();
          let uin = String(body.uid || (cookie.match(/(?:^|;\s*)(?:uin|qqmusic_uin|wxuin|musicid)=o?(\d+)/) || [])[1] || '');
          if (!uin && typeof qq.login_status === 'function') {
            const status = await qq.login_status({ cookie });
            uin = String(status?.body?.uin || status?.body?.account?.userId || '').replace(/^o/, '');
          }
          const result = typeof qq.request === 'function' && uin
            ? await qq.request('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', { uin, offset: 0, size: 200 }, { cookie, uin, platform: 'web' })
            : await qq.user_playlist({ uin: uin || undefined, cookie });
          let playlists = normalizePlaylists(platform, result?.body);
          if (!playlists.length && typeof qq.user_detail === 'function') {
            const detail = await qq.user_detail({ uin: uin || undefined, cookie });
            playlists = normalizePlaylists(platform, detail?.body);
          }
          return ok(res, { platform, playlists, upstreamCode: result?.body?.code ?? null, ...(playlists.length ? {} : { debugShape: shapeOf(result?.body) }) }, corsOrigin);
        }
      }

      return fail(res, 404, 'NOT_FOUND', '接口不存在', corsOrigin);
    } catch (error) {
      if (error?.code === 'BODY_TOO_LARGE') return fail(res, 413, error.code, error.message, corsOrigin);
      if (error instanceof SyntaxError) return fail(res, 400, 'INVALID_JSON', '请求 JSON 格式不正确', corsOrigin);
      const upstream = upstreamError(error);
      return fail(res, upstream.status, 'UPSTREAM_ERROR', upstream.message, corsOrigin);
    }
  };
}

module.exports = createHandler();
module.exports.createHandler = createHandler;
module.exports.isOriginAllowed = isOriginAllowed;
module.exports.isCoverUrlAllowed = isCoverUrlAllowed;
module.exports.default = module.exports;
