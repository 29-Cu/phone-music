# 白噪音架子(垫在底下那一轨)

AI 调 `phone_music` 时加 `layer=bed`,东西就放进**垫在底下的第二轨**,和上面那一轨的歌同时响。最常垫的是白噪音:雨、海浪、风、篝火、粉红噪音……这些放在「白噪音架子」上。

## 做出来

音频文件不进 git(十几条加起来一百多 MB),在你自己的机器上现做:

```bash
npm run noise            # 全部;做过的跳过
npm run noise -- storm   # 只做这几条
npm run noise -- --force # 全部重做
```

要 ffmpeg(带 ffprobe)和能上网(白噪音 / 粉红 / 棕色三条现生成,不用网)。做好的在 `data/noise/<id>.flac`,索引在 `data/noise.json`,服务器现读,**不用重启**。下载的原素材留在 `data/noise/src/`,不要了可以删。

每一条都剪成无缝循环段:

1. 尖儿多的录音(雨点打在麦上、柴火噼啪)先在原段上轻轻限幅,最多压 12 dB。不然只按峰值放大,整条会比白噪音轻十几 dB;
2. 开头几秒和「结尾之后那几秒」等功率交叉淡化叠在一起,末尾正好接回开头,绕圈听不出接缝;
3. 响度对齐到 -22 LUFS,峰值不过 -1 dBFS,换来换去不会忽大忽小;
4. 存成单声道 44.1k FLAC。FLAC 不像 mp3 / aac 那样带编码器补的那一小段静音,播放端绕圈才是真无缝。

做完会打印每条的接缝检查(`seam`:接缝处相邻两点的差除以全段平均,≈1 就是听不出接缝)。

## 架子上有什么

| 名字 | id | 作者 | 出处 | 许可 | 经手 |
|---|---|---|---|---|---|
| 白噪音 | `white` | — | — | 自己生成 |  |
| 粉红噪音 | `pink` | — | — | 自己生成 |  |
| 棕色噪音 | `brown` | — | — | 自己生成 |  |
| 大雨 | `rain-heavy` | jmbphilmes | [Freesound #200270](https://freesound.org/s/200270/) | CC0 1.0 | [Ambie](https://github.com/jenius-apps/ambie) 剪好的循环段 |
| 雷雨 | `storm` | felix.blume | [Freesound #410078](https://freesound.org/s/410078/) | CC0 1.0 | 试听版,只取开头约 8MB |
| 海浪 | `seawash` | craiggroshek | [Freesound #176617](https://freesound.org/s/176617/) | CC0 1.0 | 试听版 |
| 风 | `wind` | felix.blume | [Freesound #217506](https://freesound.org/s/217506/) | CC0 1.0 | [Blankie](https://github.com/codybrom/blankie) 剪好的循环段 |
| 松林里的风 | `pine-wind` | sinewave1kHz | [Freesound #202989](https://freesound.org/s/202989/) | CC0 1.0 | [Blankie](https://github.com/codybrom/blankie) 剪好的循环段 |
| 溪水 | `stream` | gluckose | [Freesound #333987](https://freesound.org/s/333987/) | CC0 1.0 | [Blankie](https://github.com/codybrom/blankie) 剪好的循环段 |
| 早上林子里的鸟 | `birds` | kvgarlic | [Freesound #156826](https://freesound.org/s/156826/) | CC0 1.0 | [Blankie](https://github.com/codybrom/blankie) 剪好的循环段 |
| 夏夜虫鸣 | `crickets` | felix.blume | [Freesound #328293](https://freesound.org/s/328293/) | CC0 1.0 | 试听版 |
| 咖啡馆 | `cafe` | waweee(C_Rogers 重新母带) | [Freesound #370973](https://freesound.org/s/370973/) · [Freesound #453074](https://freesound.org/s/453074/) | CC0 1.0 | [Ambie](https://github.com/jenius-apps/ambie) 里的那份 |
| 风扇 | `fan` | LilMati | [Freesound #515859](https://freesound.org/s/515859/) | CC0 1.0 | [Blankie](https://github.com/codybrom/blankie) 剪好的循环段 |
| 夜里的城市 | `city-night` | softwalls | [Freesound #385104](https://freesound.org/s/385104/) | CC0 1.0 | 试听版 |
| 飞机舱 | `cabin` | courter | [Freesound #447825](https://freesound.org/s/447825/) | CC0 1.0 | 试听版 |
| 篝火 | `campfire` | Duophonic | [Freesound #248303](https://freesound.org/s/248303/) | CC0 1.0 | 试听版 |

- 录音类的都是 **CC0 1.0**(公有领域,随便用,不用署名)。上面照样写了作者,是谢谢他们。
- 「经手」写了 Ambie / Blankie 的,是从这两个开源白噪音应用里下载它们剪好的那一版(素材本身还是上面那条 CC0 录音),这两个应用的代码和资源以 MIT 许可发布:Ambie © 2020 Jenius Apps,Blankie © 2026 Cody Bromley and contributors。
- Freesound 的那几条用的是公开试听版(有损压缩),当底噪够用。想要原始文件,登录 Freesound 下载,改 `tools/noise-spec.json` 里的 `url` 为本机的 `file`。

## 加你自己的

在 `tools/noise-spec.json` 里照格式加一条,再跑 `npm run noise -- <id>`:

```json
{ "id": "my-rain", "title": "我家窗外的雨", "aliases": ["窗外"], "file": "/path/to/rain.wav", "start": 0, "len": 120, "xf": 4,
  "license": "自己录的" }
```

- `id`:小写字母、数字、`-`;`title` / `aliases`:AI 写 `track` 时认的名字;
- `url`(从网上下)或 `file`(本机文件);`bytes`:只下开头这么多字节(素材是很长一段录音时用);
- `start`:从第几秒开始取;`len`:循环段多长(秒);`xf`:接缝交叉淡化几秒(2~6);`gain_db`:听着偏响 / 偏轻时微调。

只放你有权使用的素材。
