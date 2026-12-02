#!/usr/bin/env node
"use strict";
// 做白噪音架子(垫在底下那一轨用的):npm run noise   或   node tools/noise-make.js [--force] [id…]
//
// 照 tools/noise-spec.json 一条一条做成无缝循环段,放进 data/noise/<id>.flac,索引写 data/noise.json(服务器现读,不用重启):
//   1. 取素材:gen:white|pink|brown = ffmpeg 现生成;url = 从网上下到 data/noise/src/(下过就不再下);file = 本机文件
//   2. 尖儿多的录音(雨点打在麦上、柴火噼啪)先在原段上轻轻限幅(最多压 12 dB)—— 不然只按峰值放大,整条会比白噪音轻十几 dB。
//      限幅器有状态,放在接缝之后会在绕圈处留痕;放在之前,开头那段限幅器还没稳的地方在交叉淡化里权重从 0 起,听不出来
//   3. 绕圈接缝:开头 xf 秒和「len 之后那 xf 秒」等功率交叉淡化叠在一起,剪成 len 秒 —— 末尾正好接回开头
//      (在 JS 里逐点算;ffmpeg 的 asplit+concat 图会卡死)
//   4. 响度对齐到 -22 LUFS(接好缝以后只乘一个增益),峰值不过 -1 dBFS
//   5. 单声道 44.1k 16bit FLAC:电话那一路本来就是单声道;FLAC 不像 mp3 / aac 带编码器补的那一小段静音,绕圈才真无缝
// 已经做好的不重做,除非 --force。结束时打印每条的接缝检查(接缝处相邻两点的差 / 全段相邻两点差的平均,≈1 = 听不出接缝)。
// 需要 ffmpeg(带 ffprobe)和 Node ≥18。

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { execFileSync, spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const SPEC = path.join(__dirname, "noise-spec.json");
const DATA = path.resolve(process.env.PHONE_MUSIC_DATA || path.join(ROOT, "data"));
const OUT_DIR = path.join(DATA, "noise");
const SRC_DIR = path.join(OUT_DIR, "src");
const INDEX = path.join(DATA, "noise.json");
const SR = 44100, TARGET_LUFS = -22, PEAK_DB = -1, LIMIT_MAX_DB = 12;

const args = process.argv.slice(2);
const force = args.includes("--force");
const only = args.filter((a) => !a.startsWith("--"));

function ff(argv) {
  return execFileSync("ffmpeg", ["-hide_banner", "-nostdin", "-y"].concat(argv), { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 << 20 });
}
function ffErr(argv) {   // 要 ffmpeg 的 stderr(loudnorm 的结果打在这里)
  const r = spawnSync("ffmpeg", ["-hide_banner", "-nostdin"].concat(argv), { stdio: ["ignore", "ignore", "pipe"], maxBuffer: 64 << 20 });
  return String(r.stderr || "");
}
// 只用 loudnorm 第一遍量出来的「输入」那两项:input_i(响度)、input_tp(真峰值)。
// 别在它后面串 volumedetect:那量的是 loudnorm 改过的输出,峰值永远在 -1 附近,安静的录音就一点都放大不了
function measure(file) {
  const err = ffErr(["-i", file, "-af", "loudnorm=I=" + TARGET_LUFS + ":TP=-1:print_format=json", "-f", "null", "-"]);
  const j = JSON.parse(err.slice(err.lastIndexOf("{"), err.lastIndexOf("}") + 1));
  return { lufs: Number(j.input_i), peak: Number(j.input_tp) };
}
function f32(buf) { return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + (buf.length & ~3))); }
function seamRatio(file) {
  const buf = ff(["-i", file, "-f", "s16le", "-ac", "1", "-ar", String(SR), "-"]);
  const x = new Int16Array(buf.buffer, buf.byteOffset, buf.length >> 1);
  let sum = 0;
  for (let i = 1; i < x.length; i++) sum += Math.abs(x[i] - x[i - 1]);
  const mean = sum / (x.length - 1);
  return mean ? Math.abs(x[0] - x[x.length - 1]) / mean : 0;
}

// 下载素材(下过就不再下)。bytes = 只要开头这么多(有的试听版是一整段很长的录音)
async function fetchSource(it) {
  const ext = (path.extname(new URL(it.url).pathname) || ".bin").toLowerCase();
  const dst = path.join(SRC_DIR, it.id + ext);
  if (fs.existsSync(dst) && fs.statSync(dst).size > 0) return dst;
  fs.mkdirSync(SRC_DIR, { recursive: true });
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const headers = { "User-Agent": "phone-music noise-make (+https://github.com/29-Cu/phone-music)" };
      if (it.bytes) headers.Range = "bytes=0-" + (Number(it.bytes) - 1);
      process.stdout.write("get   " + it.id.padEnd(16) + " " + it.url + " … ");
      const res = await fetch(it.url, { headers, signal: AbortSignal.timeout(15 * 60 * 1000) });
      if (res.status !== 200 && res.status !== 206) throw new Error("HTTP " + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) throw new Error("下下来是空的");
      const tmp = dst + ".part";
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, dst);
      console.log((buf.length / 1048576).toFixed(1) + "MB");
      return dst;
    } catch (e) { lastErr = e; console.log("没下成(" + (e.message || e) + ")"); }
  }
  throw new Error("下载失败:" + (lastErr && lastErr.message || lastErr));
}

function makeOne(it, srcFile, tmp) {
  const len = Number(it.len), xf = Number(it.xf || 3);
  if (!(len > xf * 2)) throw new Error("len 要比 2×xf 长");
  const total = (len + xf).toFixed(3);
  const rawF = path.join(tmp, it.id + ".f32"), rawWav = path.join(tmp, it.id + "-raw.wav"), loopWav = path.join(tmp, it.id + "-loop.wav");
  let raw;
  if (/^gen:(white|pink|brown)$/.test(it.src || "")) {
    raw = f32(ff(["-f", "lavfi", "-i", "anoisesrc=color=" + it.src.slice(4) + ":amplitude=0.5:seed=" + (it.seed || 7) + ":sample_rate=" + SR + ":duration=" + total, "-ac", "1", "-f", "f32le", "-"]));
  } else {
    raw = f32(ff(["-ss", String(it.start || 0), "-t", total, "-i", srcFile, "-ac", "1", "-ar", String(SR), "-f", "f32le", "-"]));
  }
  const N = Math.round(len * SR), X = Math.round(xf * SR);
  if (raw.length < N + X) throw new Error("素材不够长(要 " + total + " 秒)");
  // 先在还没接缝的原段上压尖儿
  fs.writeFileSync(rawF, Buffer.from(raw.buffer));
  ff(["-f", "f32le", "-ar", String(SR), "-ac", "1", "-i", rawF, "-c:a", "pcm_f32le", rawWav]);
  const m0 = measure(rawWav);
  let g0 = TARGET_LUFS - m0.lufs, squeeze = m0.peak + g0 - PEAK_DB;
  if (squeeze > LIMIT_MAX_DB) { g0 -= squeeze - LIMIT_MAX_DB; squeeze = LIMIT_MAX_DB; }
  if (squeeze > 0.5) {
    const lim = Math.pow(10, PEAK_DB / 20).toFixed(4);
    raw = f32(ff(["-i", rawWav, "-af", "volume=" + g0.toFixed(2) + "dB,alimiter=limit=" + lim + ":attack=3:release=60:level=0", "-ac", "1", "-f", "f32le", "-"]));
  }
  // 等功率交叉淡化:开头 X 个点 = 开头淡入 + 「第 N 点之后那 X 个点」淡出;第 N-1 点后面接回第 0 点 ≈ 原来的第 N 点
  const out = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (i < X) { const a = (Math.PI / 2) * (i / X); out[i] = raw[i] * Math.sin(a) + raw[N + i] * Math.cos(a); }
    else out[i] = raw[i];
  }
  fs.writeFileSync(rawF, Buffer.from(out.buffer));
  ff(["-f", "f32le", "-ar", String(SR), "-ac", "1", "-i", rawF, "-c:a", "pcm_f32le", loopWav]);
  const m = measure(loopWav);
  let gain = TARGET_LUFS - m.lufs;
  if (m.peak + gain > PEAK_DB) gain = PEAK_DB - m.peak;
  if (it.gain_db) gain += Number(it.gain_db);   // 个别听着偏响 / 偏轻的,spec 里再微调
  const dst = path.join(OUT_DIR, it.id + ".flac");
  ff(["-i", loopWav, "-af", "volume=" + gain.toFixed(2) + "dB", "-ac", "1", "-ar", String(SR), "-c:a", "flac", "-sample_fmt", "s16", "-compression_level", "8", dst]);
  const after = measure(dst);
  const dur = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", dst]).toString().trim());
  const sha = crypto.createHash("sha1").update(fs.readFileSync(dst)).digest("hex");
  return { sha, duration: Math.round(dur * 10) / 10, lufs: after.lufs, peak: after.peak, squeeze: Math.max(0, squeeze), seam: seamRatio(dst), bytes: fs.statSync(dst).size };
}

async function main() {
  try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); execFileSync("ffprobe", ["-version"], { stdio: "ignore" }); }
  catch (e) { console.error("要先装 ffmpeg(带 ffprobe)。"); process.exit(1); }
  const spec = JSON.parse(fs.readFileSync(SPEC, "utf8"));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  let index = { tracks: [] };
  try { index = JSON.parse(fs.readFileSync(INDEX, "utf8")); } catch (e) {}
  const byId = new Map((index.tracks || []).map((t) => [t.id, t]));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "phone-music-noise-"));
  const failed = [];
  try {
    for (const it of spec.items) {
      if (only.length && !only.includes(it.id)) continue;
      if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(it.id)) { console.log("skip  " + it.id + "(id 只能是小写字母、数字、-)"); continue; }
      const dst = path.join(OUT_DIR, it.id + ".flac");
      if (!force && fs.existsSync(dst) && byId.has(it.id)) { console.log("have  " + it.id + "(已经有了,--force 重做)"); continue; }
      try {
        const srcFile = it.url ? await fetchSource(it) : it.file ? path.resolve(ROOT, it.file) : null;
        if (!srcFile && !/^gen:/.test(it.src || "")) throw new Error("没写 src / url / file");
        if (srcFile && !fs.existsSync(srcFile)) throw new Error("素材不在 " + srcFile);
        const r = makeOne(it, srcFile, tmp);
        byId.set(it.id, { id: it.id, url: "/media/noise/" + it.id + ".flac?v=" + r.sha.slice(0, 10), duration: r.duration });
        console.log("made  " + it.id.padEnd(16) + " " + String(r.duration).padStart(6) + "s  " + (r.bytes / 1048576).toFixed(1) + "MB  " +
          r.lufs.toFixed(1) + " LUFS  peak " + r.peak.toFixed(1) + " dB  limit " + r.squeeze.toFixed(1) + " dB  seam " + r.seam.toFixed(2));
      } catch (e) {
        failed.push(it.id);
        console.log("fail  " + it.id + ":" + (e.message || e));
      }
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  // 索引顺序跟 spec 走;名字、别名、出处每次都从 spec 重新抄(改了 spec 不用 --force);spec 里删掉的条目也从索引里删
  const tracks = spec.items.filter((x) => byId.has(x.id) && fs.existsSync(path.join(OUT_DIR, x.id + ".flac"))).map((x) => {
    const t = byId.get(x.id);
    return { id: x.id, title: x.title, aliases: x.aliases || [], url: t.url, duration: t.duration,
      license: x.license || "", author: x.author || "", source: x.source || "", via: x.via || "", note: x.note || "" };
  });
  const tmpIdx = INDEX + ".tmp-" + process.pid;
  fs.writeFileSync(tmpIdx, JSON.stringify({ updated_at: new Date().toISOString(), tracks }, null, 2) + "\n");
  fs.renameSync(tmpIdx, INDEX);
  console.log("白噪音架子:" + tracks.length + " 种 → " + INDEX + (failed.length ? "(没做成:" + failed.join("、") + ",再跑一次会接着做)" : ""));
  console.log("下载的原素材留在 " + SRC_DIR + "(重剪用;不要了可以删)");
  if (failed.length) process.exitCode = 1;
}

main();
