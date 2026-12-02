"use strict";

// 指令通道:AI 和手机之间的「传话筒」。
//
// 服务器不混音、不推流,每通电话只记「最新一条放歌指令」(play / stop,带递增的 seq)。
// 手机上的播放端每 2.5 秒来问一次(GET /api/music/pending),顺手带上自己的状态「seq:playing|idle|her」
// (her = 用户自己按了停 / 说了停)。所以:
//   - AI 调工具时,能当场知道「现在有没有在打电话」「播放端还在不在」,做不到就直说,不会假装放了;
//   - AI 每一轮都能拿到一句如实的「电话里现在放着什么、还剩多久」(fact()),不会以为歌还在放。
// 一通电话 = 一个 call_id。播放端第一次来问就算接通;一段时间(默认 60 秒)没来问就当它不在了。
//
// 两轨:music = 上面那一轨(平时放歌);bed = 垫在底下的第二轨(多半是白噪音,也可以是另一首歌)。两轨各记各的最新指令,
// 共用一个递增的 seq。播放端问的时候多带一个 bs=seq:state(底下那轨的状态)—— 带过 = 它会放第二轨(bedCapable);
// 老的播放端不带,AI 要放第二轨时工具会如实说放不了。

function createChannel(opts) {
  opts = opts || {};
  const staleMs = opts.staleMs || 60000;
  const userWord = opts.userWord || "TA";
  const now = opts.now || (() => Date.now());
  const calls = new Map();   // id → { id, started, lastSeen, ended, seq, music, page, bed, bedPage, bedCapable, songs }

  function touch(id) {
    id = String(id || "").slice(0, 80);
    if (!/^[A-Za-z0-9_.:-]{4,80}$/.test(id)) return null;
    let c = calls.get(id);
    if (!c || c.ended) {
      c = { id, started: now(), lastSeen: now(), ended: false, seq: 0, music: null, page: null, bed: null, bedPage: null, bedCapable: false, songs: [] };
      calls.set(id, c);
      prune();
    }
    c.lastSeen = now();
    return c;
  }
  function end(id) {
    const c = calls.get(String(id || ""));
    if (c) c.ended = true;
    return !!c;
  }
  function prune() {
    const t = now();
    for (const [k, c] of calls) if (c.ended || t - c.lastSeen > 6 * 3600 * 1000) calls.delete(k);
  }

  // 工具调用时找「这通电话」:给了 call_id 就用它;没给 = 最近还在问的那一通
  function pick(callId) {
    if (callId) {
      const c = calls.get(String(callId));
      return c && !c.ended ? c : null;
    }
    let best = null;
    for (const c of calls.values()) if (!c.ended && (!best || c.lastSeen > best.lastSeen)) best = c;
    return best;
  }
  function live(callId) {
    const c = pick(callId);
    if (!c) return { error: "nocall" };
    const ago = now() - c.lastSeen;
    if (ago > staleMs) return { error: "stale", seen_s: Math.round(ago / 1000), call: c };
    return { call: c };
  }

  // cmd: { action:'play', title, list:[{title,url}], seconds, volume, total } | { action:'stop' }
  // lane: "bed" = 底下那一轨;别的 = 上面那一轨
  function setMusic(callId, cmd, lane) {
    const r = live(callId);
    if (r.error) return r;
    const c = r.call;
    const bed = lane === "bed";
    c.seq += 1;
    const m = Object.assign({ seq: c.seq, ts: now() }, cmd);
    if (bed) c.bed = m; else c.music = m;
    const name = cmd.action === "play" && cmd.title ? String(cmd.title).slice(0, 80) + (bed ? "(垫在底下)" : "") : "";
    if (name && !c.songs.includes(name) && c.songs.length < 50) c.songs.push(name);
    return { call_id: c.id, seq: c.seq, page: bed ? c.bedPage : c.page };
  }
  function status(callId) {
    const r = live(callId);
    if (r.error) return r;
    const c = r.call;
    return { call_id: c.id, music: c.music, page: c.page, bed: c.bed, bedPage: c.bedPage, bedCapable: c.bedCapable };
  }

  // 播放端来问:记心跳、记它报的状态(ms = 上面那轨,bs = 底下那轨),把两轨的最新指令交给它
  const STATE_RE = /^(\d+):(playing|idle|her)$/;
  function poll(callId, ms, bs) {
    const c = touch(callId);
    if (!c) return null;
    const m = STATE_RE.exec(String(ms || ""));
    if (m) c.page = { seq: Number(m[1]), state: m[2], at: now() };
    const b = STATE_RE.exec(String(bs || ""));
    if (b) { c.bedPage = { seq: Number(b[1]), state: b[2], at: now() }; c.bedCapable = true; }
    const out = { call_id: c.id };
    if (c.music) out.music = Object.assign({}, c.music, { age_ms: now() - c.music.ts });
    if (c.bed) out.bed = Object.assign({}, c.bed, { age_ms: now() - c.bed.ts });
    return out;
  }

  // 一轨现在怎样:none(没放过 / 最后一条是停)· her(用户停的 / 暂停的)· done(停了 / 放完了)· ending(快放完了)· on(在放)
  function laneState(m, pg, t) {
    if (!m || m.action !== "play") return { st: "none" };
    const name = !m.title ? "的声音" : /[「」]/.test(m.title) ? String(m.title).slice(0, 40) : "「" + String(m.title).slice(0, 40) + "」";
    const samePage = pg && pg.seq === m.seq && t - pg.at < 20000;
    if (samePage && pg.state === "her") return { st: "her", name };
    if (samePage && pg.state === "idle" && t - m.ts > 8000) return { st: "done", name, stopped: true };
    const len = Number(m.seconds) || Number(m.total) || 0;
    if (!len) return { st: "on", name };
    const left = Math.round(len - (t - m.ts) / 1000);
    if (left <= 20) return samePage && pg.state === "playing" ? { st: "ending", name } : { st: "done", name };
    return { st: "on", name, left };
  }
  function leftText(left) {
    return left >= 5400 ? Math.round(left / 360) / 10 + " 小时" : left >= 90 ? Math.round(left / 60) + " 分钟" : left + " 秒";
  }

  // 两轨各自现在怎样(工具回话用)
  function lanes(callId) {
    const c = pick(callId);
    if (!c) return null;
    const t = now();
    return { main: laneState(c.music, c.page, t), bed: laneState(c.bed, c.bedPage, t) };
  }

  // 给 AI 看的一句话:电话里现在放着什么(如实报,两轨都说)。适合每一轮塞进 AI 的上下文里
  function fact(callId) {
    const c = pick(callId);
    if (!c) return "现在没在打电话。";
    const t = now();
    const a = laneState(c.music, c.page, t), b = laneState(c.bed, c.bedPage, t);
    if (a.st === "none" && b.st === "none") return "电话里现在没在放声音。";
    const sounding = (x) => x.st === "on" || x.st === "ending";
    const parts = [];
    if (a.st === "her") parts.push("电话里放的" + a.name + userWord + "那头停掉了");
    else if (a.st === "done") parts.push("电话里放的" + a.name + (a.stopped ? "已经停了" : "应该已经放完了"));
    else if (a.st === "ending") parts.push("电话里放的" + a.name + "快放完了");
    else if (a.st === "on") parts.push("电话里还在放" + a.name + (a.left ? ",大概还剩 " + leftText(a.left) : ""));
    if (b.st === "on" || b.st === "ending") parts.push((a.st === "none" ? "电话里没在放歌,底下" : "底下") + "还垫着" + b.name + (b.left ? ",大概还剩 " + leftText(b.left) : ""));
    else if (b.st === "her") parts.push((a.st === "none" ? "电话里" : "") + "底下垫着的" + b.name + userWord + "那头停掉了");
    else if (b.st === "done" && a.st === "none") parts.push("电话里底下垫着的" + b.name + "已经停了");
    let s = parts.join(";");
    if (!sounding(a) && !sounding(b)) s += ",现在没在放声音";
    return s + "。";
  }

  return { touch, end, poll, setMusic, status, fact, lanes, pick, _calls: calls };
}

module.exports = { createChannel };
