'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler } = require('../src/app');
const { normalizeSearch, normalizeNeteaseQrStatus, normalizeQQQrStatus } = require('../src/normalize');

function mockReq({ method = 'POST', url = '/', headers = {}, body = {} } = {}) {
  const req = {
    method,
    url,
    headers,
    body,
    async *[Symbol.asyncIterator]() {},
  };
  return req;
}
function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(body = '') { this.body = body; },
    json() { return JSON.parse(this.body); },
  };
}
const mocks = {
  netease: {
    login_qr_key: async () => ({ body: { data: { unikey: 'n-key' } } }),
    login_qr_create: async () => ({ body: { data: { qrimg: 'data:image/png;base64,abc', qrurl: 'https://example.invalid/qr' } } }),
    login_qr_check: async () => ({ body: { code: 803, cookie: 'MUSIC_U=test' }, cookie: [] }),
    cloudsearch: async () => ({ body: { result: { songs: [{ id: 1, name: '化蝶飞', ar: [{ name: '歌手' }], al: { name: '专辑', picUrl: 'x' }, dt: 123000 }] } } }),
    song_url_v1: async () => ({ body: { data: [{ url: 'https://example.invalid/a.mp3', type: 'mp3', expi: 1200 }] } }),
    login_status: async () => ({ body: { data: { profile: { userId: 9, nickname: '小白', avatarUrl: '' } } } }),
    user_playlist: async () => ({ body: { playlist: [{ id: 2, name: '我的歌单', coverImgUrl: '', trackCount: 3 }] } }),
  },
  qq: {
    login_qr_create: async ({ type }) => ({ body: { code: 200, type, qrimg: 'data:image/png;base64,def', qrsig: 'sig', ptqrtoken: 123, guid: 'guid' } }),
    login_qr_check: async () => ({ body: { code: 200, message: '登录成功', cookieStr: 'uin=1; qm_keyst=test' } }),
    search: async () => ({ body: { songs: [{ mid: 'abc', title: '晴天', singer: [{ name: '周杰伦' }], album: { name: '叶惠美', mid: 'albummid' }, interval: 269 }] } }),
    song_url: async () => ({ body: { data: [{ mid: 'abc', url: 'https://example.invalid/b.mp3', type: '320' }] } }),
    login_status: async () => ({ body: { code: 200, isLogin: true, uin: '1', nickname: '小白' } }),
    playlist_track_all: async () => ({ body: { songs: [{ mid: 'abc', title: '晴天', singer: [{ name: '周杰伦' }], album: { name: '叶惠美', mid: 'a' } }] } }),
    user_playlist: async () => ({ body: { data: { v_playlist: [{ dissid: 3, dissname: '我喜欢', songnum: 5, logo: '' }] } } }),
  },
};

test('二维码状态解析', () => {
  assert.equal(normalizeNeteaseQrStatus({ code: 801 }).status, 'waiting');
  assert.equal(normalizeNeteaseQrStatus({ code: 803, cookie: 'a=b' }).cookie, 'a=b');
  assert.equal(normalizeQQQrStatus({ code: 802 }).status, 'scanned');
  assert.equal(normalizeQQQrStatus({ code: 803 }).status, 'refused');
  assert.equal(normalizeQQQrStatus({ code: 200, cookieStr: 'uin=1' }).status, 'success');
});

test('搜索结果归一化', () => {
  const n = normalizeSearch('netease', { result: { songs: [{ id: 1, name: '歌', ar: [{ name: '歌手' }], al: {} }] } });
  assert.deepEqual(n[0], { platform: 'netease', id: '1', title: '歌', artist: '歌手', album: '', cover: '', durationMs: null, fee: 0 });
  const q = normalizeSearch('qq', { songs: [{ mid: 'm', title: '<em>歌</em>', singer: [{ name: '歌手' }], album: { name: '专辑', mid: 'a' } }] });
  assert.equal(q[0].title, '歌');
  assert.match(q[0].cover, /T002R300x300M000a/);
});

test('health、CORS 与 token 拒绝', async () => {
  const handler = createHandler({ env: { MUSIC_API_TOKEN: 'secret' }, ...mocks });
  let res = mockRes();
  await handler(mockReq({ method: 'GET', url: '/api/health', headers: { origin: 'https://lh777hj.github.io' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().data.status, 'ok');

  res = mockRes();
  await handler(mockReq({ url: '/api/netease/search', headers: { origin: 'https://evil.example', 'x-music-token': 'secret' }, body: { q: '歌' } }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.json().error.code, 'ORIGIN_FORBIDDEN');

  res = mockRes();
  await handler(mockReq({ url: '/api/netease/search', headers: { origin: 'https://lh777hj.github.io' }, body: { q: '歌' } }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().error.code, 'TOKEN_REQUIRED');
});

test('双平台扫码、搜索、播放地址和歌单 mock 流程', async () => {
  const handler = createHandler({ env: {}, ...mocks });
  const call = async (url, body) => {
    const res = mockRes();
    await handler(mockReq({ url, headers: { origin: 'http://localhost:8765' }, body }), res);
    assert.equal(res.statusCode, 200, res.body);
    return res.json().data;
  };
  assert.equal((await call('/api/netease/qr/create', {})).key, 'n-key');
  assert.equal((await call('/api/netease/qr/check', { key: 'n-key' })).status, 'success');
  const qqQr = await call('/api/qq/qr/create', { type: 'mobile' });
  assert.equal(qqQr.type, 'mobile');
  assert.equal((await call('/api/qq/qr/check', { session: qqQr.session })).status, 'success');
  assert.equal((await call('/api/netease/search', { q: '化蝶飞' })).tracks[0].title, '化蝶飞');
  assert.equal((await call('/api/qq/search', { q: '晴天' })).tracks[0].artist, '周杰伦');
  assert.match((await call('/api/netease/song-url', { id: '1', cookie: 'x' })).url, /\.mp3$/);
  assert.match((await call('/api/qq/song-url', { id: 'abc', cookie: 'x' })).url, /\.mp3$/);
  assert.equal((await call('/api/netease/playlists', { cookie: 'x' })).playlists[0].title, '我的歌单');
  assert.equal((await call('/api/qq/playlists', { cookie: 'x' })).playlists[0].title, '我喜欢');
  assert.equal((await call('/api/qq/playlist-tracks', { id: '3', cookie: 'x' })).tracks[0].title, '晴天');
});
