# 白水鉴心音乐后端

这是给“白水鉴心”同人文网页使用的自建音乐后端，支持：

- 网易云音乐扫码登录、搜索、播放地址、我的歌单
- QQ音乐扫码登录、搜索、播放地址、我的歌单及歌单歌曲
- 前端角色选歌后自动搜索并一键播放

后端使用成熟开源库：

- `@neteasecloudmusicapienhanced/api@4.42.0`
- `qqmusic-api-enhanced@1.0.11`

这些都是非官方接口，可能因平台协议变化而失效。会员、付费和版权受限歌曲能否播放，取决于你自己的账号权益和平台规则。

## 安全说明

- 请部署在你自己的 Vercel 或服务器账号下，不要使用陌生人提供的公共音乐 API。
- 扫码成功后，登录 cookie 会返回给你自己的前端，并只保存在浏览器 `localStorage`。
- 后端不会把 cookie 写入文件，也不会在日志里打印 cookie。
- 不要把 cookie、访问口令、浏览器备份文件分享给别人；泄露后请在对应音乐 App 里退出相关登录。
- 强烈建议设置 `MUSIC_API_TOKEN`，前端填写同一个口令，避免别人白嫖你的后端。
- CORS 默认只允许 `https://lh777hj.github.io` 和本地开发地址。

## 本地运行

需要 Node.js 20 或更高版本。

```bash
npm install
npm start
```

默认地址：`http://localhost:3000`

健康检查：

```bash
curl http://localhost:3000/api/health
```

本地设置访问口令：

```bash
MUSIC_API_TOKEN=换成你自己的随机口令 npm start
```

## 部署到 Vercel

1. 把这个 `jj-music-api` 文件夹上传到你自己的 GitHub 仓库，或直接用 Vercel CLI 部署这个文件夹。
2. 在 Vercel 里新建项目并导入该仓库，框架预设选 `Other`，不需要改构建命令。
3. 在 Vercel 项目的 **Settings → Environment Variables** 里添加：
   - `MUSIC_API_TOKEN`：一串只有你知道的随机文字。
   - `ALLOWED_ORIGINS`：`https://lh777hj.github.io`（默认值已经包含这一项，也可以不填）。
4. 点击 Deploy。部署完成后会得到类似 `https://jj-music-api.vercel.app` 的地址。
5. 打开 `https://你的地址/api/health`，看到 `status: ok` 就说明后端活着。

### QQ音乐扫码方式怎么选

- **手机 QQ 扫码**：推荐在 Vercel 上使用。
- **微信扫码**：也可以在 Vercel 上尝试。
- **QQ音乐 App 扫码**：需要后端保持一条长连接监听扫码结果，更适合本地电脑、云服务器等长驻进程；在 Vercel 这类无服务器环境里可能轮询不到结果。

## 前端填写方法

打开“白水鉴心”，点左下角“乐”：

1. 展开“扫码接入设置（自己的音乐后端）”。
2. 音乐后端地址填 Vercel 地址，例如 `https://jj-music-api.vercel.app`，不要带最后的斜杠也可以。
3. 访问口令填你在 Vercel 设置的 `MUSIC_API_TOKEN`。
4. 点“保存并测试连接”。
5. 切到“网易云”点“网易云扫码登录”，用网易云音乐 App 扫码确认。
6. 切到“QQ音乐”，选择扫码方式后点“QQ音乐扫码登录”，用手机 QQ / 微信 / QQ音乐 App 扫码确认。
7. 登录后就可以搜索歌曲、打开“我的歌单”，并在阅读页面内播放。

角色选歌时，如果后端已经配置，前端会自动搜索推荐歌曲并显示“一键播放”。

## 环境变量

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `MUSIC_API_TOKEN` | 强烈建议 | 设置后，请求必须带 `X-Music-Token` 请求头 |
| `ALLOWED_ORIGINS` | 否 | 额外允许的前端域名，多个用英文逗号分隔 |
| `PORT` | 否 | 本地运行端口，默认 `3000` |

## 接口列表

统一成功响应：`{ "ok": true, "data": ... }`

统一失败响应：`{ "ok": false, "error": { "code": "...", "message": "..." } }`

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| POST | `/api/netease/qr/create` | 创建网易云登录二维码 |
| POST | `/api/netease/qr/check` | 轮询网易云扫码状态，body: `{ "key": "..." }` |
| POST | `/api/qq/qr/create` | 创建 QQ音乐登录二维码，body: `{ "type": "qq" }`，可选 `qq` / `wx` / `mobile` |
| POST | `/api/qq/qr/check` | 轮询 QQ音乐扫码状态，body: `{ "session": { ... } }` |
| POST | `/api/netease/search` | 网易云搜索，body: `{ "q": "歌名", "cookie": "..." }` |
| POST | `/api/qq/search` | QQ音乐搜索 |
| POST | `/api/netease/song-url` | 网易云播放地址，body: `{ "id": "...", "cookie": "..." }` |
| POST | `/api/qq/song-url` | QQ音乐播放地址 |
| POST | `/api/netease/status` | 网易云登录状态 |
| POST | `/api/qq/status` | QQ音乐登录状态 |
| POST | `/api/netease/playlists` | 网易云我的歌单 |
| POST | `/api/qq/playlists` | QQ音乐我的歌单 |
| POST | `/api/qq/playlist-tracks` | QQ音乐歌单歌曲，body: `{ "id": "...", "cookie": "..." }` |

除健康检查外，如果设置了 `MUSIC_API_TOKEN`，所有请求都要带请求头：

```http
X-Music-Token: 你的访问口令
```

## 测试

```bash
npm test
```

测试使用 mock，不会扫码，也不会访问你的音乐账号。

## 已知限制

- 非官方接口，平台改协议、风控或地区限制都可能导致失效。
- 扫码登录状态可能过期，需要重新扫码。
- 会员和版权歌曲不保证能拿到完整播放地址。
- Vercel 免费额度、函数超时和地区网络都可能影响稳定性；如果经常失败，可以换到自己的云服务器长驻运行。
- 前端 cookie 存在浏览器本地，换浏览器或清缓存后需要重新扫码。
