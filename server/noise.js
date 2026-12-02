"use strict";

// 白噪音架子:垫在底下那一轨(phone_music layer=bed)最常放的东西。
//
// 文件不进 git(太大),由 tools/noise-make.js 照 tools/noise-spec.json 在你自己的机器上现做:
//   白噪音 / 粉红噪音 / 棕色噪音用 ffmpeg 现生成;雨、海浪、风、篝火……从 CC0 素材下载下来剪。
// 做好的放在 data/noise/<id>.flac,索引 data/noise.json:
//   { tracks: [{ id, title, aliases[], url: "/media/noise/<id>.flac?v=<指纹>", duration, license, author, source }] }
// 都是剪好的无缝循环段(尾巴和开头交叉淡化过,绕圈听不出接缝),响度对齐过(放在底下,大家差不多响)。
// FLAC 不带 mp3 / aac 编码器补的那一小段静音,播放端绕圈才是真无缝。
// url 带 ?v=<文件指纹>:重做过的同一条地址就变,播放端按地址存的旧文件自然作废。

const fs = require("fs");
const path = require("path");

const URL_PREFIX = "/media/noise/";

function createNoise(cfg) {
  const dir = cfg.noiseDir || path.join(cfg.dataDir, "noise");
  const json = cfg.noiseJson || path.join(cfg.dataDir, "noise.json");
  let cache = { mtime: -1, tracks: [] };

  function fileForName(name) {
    const base = path.basename(String(name || "").split(/[?#]/)[0]);
    if (!/^[a-z0-9][a-z0-9-]{0,40}\.flac$/.test(base)) return null;
    const f = path.join(dir, base);
    return fs.existsSync(f) ? f : null;
  }
  // 只列文件真在的
  function list() {
    let mt = 0;
    try { mt = fs.statSync(json).mtimeMs; } catch (e) { return []; }
    if (mt !== cache.mtime) {
      let tracks = [];
      try {
        const j = JSON.parse(fs.readFileSync(json, "utf8"));
        tracks = (Array.isArray(j.tracks) ? j.tracks : []).filter((t) => t && t.title && typeof t.url === "string" && t.url.startsWith(URL_PREFIX));
      } catch (e) { tracks = cache.tracks; }
      cache = { mtime: mt, tracks };
    }
    return cache.tracks
      .map((t) => Object.assign({}, t, { file: fileForName(t.url.slice(URL_PREFIX.length)), aliases: Array.isArray(t.aliases) ? t.aliases : [], noise: true }))
      .filter((t) => t.file);
  }
  return { list, fileForName, dir, json };
}

module.exports = { createNoise, URL_PREFIX };
