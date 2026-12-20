# MeloX Spotify

Spotify Web API 插件。提供歌曲、专辑、歌手和歌单搜索、资料库读取（歌单、点赞歌曲、已保存专辑、关注歌手）、收藏点赞读写、歌单管理（创建、改名、取消关注、追加曲目、快照排序）以及 LRCLIB 歌词匹配。在插件账号页导入授权取得的 Spotify Web API Access Token 即可使用。

注意：Spotify 官方 Web API 不提供全曲音频流接口；如需直接播放曲目，可在 MeloX 设置开启「跨平台自动匹配回退」或配合完整版内置 `librespot`。

运行 `npm test` 验证模拟响应，运行 `npm run build` 生成 `dist/melox-spotify-0.3.0.0.melox-plugin`。插件源码使用 GPL-3.0-only，打包脚本许可见 `BUILD-SCRIPT-LICENSE`。

迁移开发注意：位置成员 ID 绑定服务器快照；排序提交前验证目标位置、账号和快照。按成员删除暂不声明，避免 URI 删除误伤其他重复项。
