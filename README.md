# MeloX Spotify

目录试用版提供歌曲、专辑、歌手和歌单搜索，支持读取 Spotify 音乐库及已点赞歌曲，并可向自己拥有的歌单追加曲目。追加需授权相应歌单写入范围。通过 MeloX 音乐源插件页导入后，在插件账号页填写自己通过 Spotify Web API 授权取得的访问令牌。令牌过期时需要重新导入。

运行 `npm test` 测试模拟响应，运行 `npm run build` 生成 `.melox-plugin`。真实账号与 API 权限验证、OAuth 登录与刷新、收藏写入、歌词和原生播放仍待迁移。

插件源码使用 GPL-3.0-only。打包脚本许可见 `BUILD-SCRIPT-LICENSE`。
