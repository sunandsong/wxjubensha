// 对局业务 —— 统一处理剧本杀/卧底/狼人杀的所有服务端操作
// 原是微信云函数 game；现在由 index.js 的 HTTP 入口调用，身份(OPENID)从 JWT 解出后传进来
const { db, app: cloudApp } = require('./cloud');
const _ = db.command;
const rooms = db.collection('rooms');
const scriptsCol = db.collection('scripts');   // 剧本内容集合（后台可配；首次以种子兜底）
const secrets = db.collection('spySecrets');   // 卧底局的词与身份（仅云函数可读，防 watch 泄底）
// 埋点流水。注意集合名带 jbs 前缀：这个 CloudBase 环境跟「人生清单」共用，
// 它已经占了 events（字段是 uid/event/props/at），不加前缀两套数据会混在一起。
const events = db.collection('jbsEvents');
const SEED = require('./scriptsSeed.json');     // 打包种子：灌库 + 兜底
const SPY_PAIRS = require('./spywords.json');   // 谁是卧底词对库

// 各剧本的角色 id 与凶手（旧硬编码，作为 getMeta 的最终兜底，逐步由数据库取代）
// cluesByAct / searchPerAct 用于「限次搜证」：每幕可搜的线索点，及每人每幕的搜证次数上限
const SCRIPT_META = {
  tongxuehui: {
    charIds: ['chenhao', 'suting', 'wanglei', 'zhouqing', 'gaoqiang', 'limeng'],
    murderer: 'wanglei',
    actCount: 3,
    cluesByAct: [['c1', 'c4', 'c5'], ['c6', 'c2', 'c3'], ['c7', 'c8', 'c9']],
    searchPerAct: 2,
  },
  bohezhen: {
    charIds: ['gulan', 'qianwei', 'suwan', 'zhouwanqing', 'hehushi', 'linchen'],
    murderer: 'qianwei',
    actCount: 3,
    cluesByAct: [['b7', 'b8', 'b1'], ['b2', 'b3', 'b5'], ['b4', 'b6', 'b9']],
    searchPerAct: 2,
  },
  test: {
    charIds: ['xiaomei', 'aqiang', 'laoli'],
    murderer: 'xiaomei',
    actCount: 1, // 巷往咖啡馆已合成 1 幕：读卡+公开线索+讨论 → 投票
    // 咖啡馆走 autoClues（随幕自动公开，不搜证），cluesByAct 仅作参照、不参与发牌
    cluesByAct: [['t1', 't6', 't7']],
    searchPerAct: 1,
  },
  shiguang: {
    charIds: ['amay', 'dapeng', 'xiaoyu'],
    murderer: 'dapeng',
    actCount: 1, // 拾光·打烊之后：单幕，autoClues 自动公开
    cluesByAct: [['s1', 's2', 's3']],
    searchPerAct: 1,
  },
  langlangshan: {
    charIds: ['xiaohuan', 'huangpi', 'hama'],
    murderer: 'xiaohuan',
    actCount: 1, // 浪浪山·巡山日志：单幕，autoClues 自动公开
    cluesByAct: [['l1', 'l2', 'l3']],
    searchPerAct: 1,
  },
  yidaimi: {
    charIds: ['miaoshi', 'laoyang', 'zhaohuolang'],
    murderer: 'miaoshi',
    actCount: 1, // 1942·一袋米：单幕，autoClues 自动公开（凶手=告密者）
    cluesByAct: [['y1', 'y2', 'y3']],
    searchPerAct: 1,
  },
  nanji: {
    charIds: ['pangdun', 'afei', 'erleng'],
    murderer: 'pangdun',
    actCount: 1, // 南极悬案·企鹅送错了石头：3 人动物欢乐本，单幕，autoClues（「凶手」=偷石贼胖墩）
    cluesByAct: [['q1', 'q2', 'q3']],
    searchPerAct: 1,
  },
  shiqian: {
    charIds: ['dacan', 'ahuo', 'yaya'],
    murderer: 'ahuo',
    actCount: 1, // 史前悬案·圣火偷烤案：3 人史前欢乐本，单幕，autoClues（「凶手」=偷烤贼阿火）
    cluesByAct: [['h1', 'h2', 'h3']],
    searchPerAct: 1,
  },
};
const DEFAULT_SCRIPT = 'tongxuehui';

function genCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
}
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 房间号只有 9000 个，超过这个时长的房间视为已废弃：号可回收，也不能再加入
const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CODE_TRIES = 20;

function isStale(room) {
  const t = room && room.createdAt ? new Date(room.createdAt.$date || room.createdAt).getTime() : NaN;
  return !(t > Date.now() - ROOM_TTL_MS); // 没有/解析不了 createdAt 的旧数据也按过期处理
}

async function removeRoom(id) {
  await rooms.doc(id).remove().catch(() => {});
  await secrets.doc(id).remove().catch(() => {}); // 卧底/狼人杀的底牌，没有也无妨
}

// roomCode 在库里有唯一索引，最多一条；过期的当作不存在
async function getRoomByCode(code) {
  const res = await rooms.where({ roomCode: code }).limit(1).get();
  const room = res.data[0];
  return room && !isStale(room) ? room : null;
}

const MAX_SPECTATORS = 30;
// 占座人数：房主（主持人/上帝）、旁观者都不算
function seatedCount(room) {
  return (room.players || []).filter((p) => !p.spectator && p.openid !== room.hostOpenid).length;
}

// 玩家上限：派对房 12 名（不含房主）；剧本杀 = 该本角色数（主持人不占角色）
async function seatLimit(room) {
  if (room.gameType === 'spy' || room.gameType === 'wolf') return 12;
  const meta = (await getMeta(room.scriptId)) || (await getMeta(DEFAULT_SCRIPT));
  return (meta && meta.charIds && meta.charIds.length) || 6;
}

const isDuplicateKey = (e) => /duplicate|E11000/i.test(`${(e && e.code) || ''} ${(e && e.message) || e}`);

// 抽一个空闲房间号并插入房间：号被过期房间占着就先回收；并发撞号靠唯一索引报错后重抽
async function addRoomWithCode(data) {
  for (let i = 0; i < MAX_CODE_TRIES; i++) {
    const code = genCode();
    const res = await rooms.where({ roomCode: code }).limit(1).get();
    const old = res.data[0];
    if (old) {
      if (!isStale(old)) continue;
      await removeRoom(old._id);
    }
    try {
      const add = await rooms.add({ data: { ...data, roomCode: code } });
      return { roomId: add._id, roomCode: code };
    } catch (e) {
      if (isDuplicateKey(e)) continue;
      throw e;
    }
  }
  return null;
}

// 从一份完整剧本对象派生发牌所需的元数据
function deriveMeta(s) {
  if (!s) return null;
  const acts = s.acts || [];
  return {
    charIds: (s.characters || []).map((c) => c.id),
    murderer: s.truth ? s.truth.murderer : undefined,
    actCount: acts.length || 1,
    cluesByAct: acts.map((a) => a.clueIds || []),
    spotsByAct: acts.map((a) => a.spots || null),
    searchPerAct: s.searchPerAct || 1,
  };
}

// 取某剧本的发牌元数据：云数据库 → 种子 JSON → 旧硬编码 三重兜底
async function getMeta(scriptId) {
  if (!scriptId) return null;
  try {
    const doc = await scriptsCol.doc(scriptId).get().then((r) => r.data).catch(() => null);
    if (doc) return deriveMeta(doc);
  } catch (e) {}
  const seed = SEED.find((s) => s.id === scriptId || s._id === scriptId);
  if (seed) return deriveMeta(seed);
  return SCRIPT_META[scriptId] || null;
}

// 存储桶公开可读，上传后直接用这个前缀拼永久链接
const STORAGE_BASE = 'https://7265-renshengqingdan-d9fc03opf3bac6ba-1478597699.tcb.qcloud.la';
const ADMIN_ACTIONS = ['seedScripts', 'setCover', 'purgeRooms'];

const WOLF_NAMES = { wolf: '狼人', seer: '预言家', witch: '女巫', villager: '平民' };
// 存活玩家（上帝、旁观不算）。纯函数，提到模块作用域——leave 分支在 handler 前段也要用
// 卧底局真正上桌的人：主持人、旁观者都不算
const spyPlayersOf = (room) => (room.players || []).filter((p) => !p.spectator && p.openid !== room.hostOpenid);
// 胜负：狼全死 → 好人胜；好人全死 → 狼人胜；
// 狼数 ≥ 好人数 → 好人白天投不过、晚上还要挨刀，已经输定 → 狼人胜。
//   例外：活着的女巫（真人）手里还有毒药，还能翻盘，继续打。
// 活着的狼全是机器人 → 好人胜：机器人不刀人，局推不下去（和中途退出那条规则一致）
function wolfWinner(alive, roles, potions) {
  const wolves = alive.filter((p) => roles[p.openid] === 'wolf');
  if (!wolves.length) return 'good';
  if (wolves.length === alive.length) return 'wolf';
  if (wolves.every((p) => p.bot)) return 'good';
  const goods = alive.length - wolves.length;
  const witchCanPoison = !!(potions && potions.poison) && alive.some((p) => roles[p.openid] === 'witch' && !p.bot);
  if (wolves.length >= goods && !witchCanPoison) return 'wolf';
  return null;
}
const wolfAliveOf = (room) => (room.players || []).filter((p) => !p.out && !p.spectator && p.openid !== room.hostOpenid);
const wolfRevealData = (sec, players, winner) => ({
  winner,
  roles: (players || []).filter((p) => sec.roles[p.openid]).map((p) => ({
    openid: p.openid, nick: p.nick,
    role: sec.roles[p.openid] || 'villager',
    roleName: WOLF_NAMES[sec.roles[p.openid]] || '平民',
  })),
});

exports._wolfWinner = wolfWinner;   // 给测试用

exports.handle = async (event, realOpenid) => {
  // 测试用：客户端传 uid 可模拟不同玩家身份；只认 test- 开头的，防止冒充真实玩家
  const OPENID = (typeof event.uid === 'string' && /^test-[\w-]{1,20}$/.test(event.uid)) ? event.uid : realOpenid;
  const { action } = event;
  if (ADMIN_ACTIONS.includes(action) && (!process.env.ADMIN_KEY || event.adminKey !== process.env.ADMIN_KEY)) {
    return { ok: false, msg: '无权限' };
  }

  try {
    // ── 埋点：一条事件一行流水，前端 fire-and-forget ──
    // 字段只留必要的：谁、什么事件、附带参数、什么时候。参数做了三道限制，
    // 免得前端哪天传个大对象把库撑爆：最多 10 个键、键名和值都截断、只收标量。
    if (action === 'track') {
      const name = String(event.name || '').slice(0, 40);
      if (!name) return { ok: false, msg: '缺少事件名' };
      // 反馈防轰炸：同一真实 openid 60 秒一条、每天 5 条。用 realOpenid，test- 身份换着传也绕不过。
      // 只用等值查询（day 字段），不靠范围查询
      const extra = {};
      if (name === 'feedback') {
        const now = Date.now();
        const day = new Date(now + 8 * 3600e3).toISOString().slice(0, 10);   // 北京日期
        const today = await events.where({ openid: realOpenid, name, day }).limit(5).get().then((r) => r.data).catch(() => []);
        if (today.length >= 5) return { ok: false, limited: true, msg: '今天反馈够多啦，明天再来吧' };
        if (today.some((r) => now - (r.t || 0) < 60e3)) return { ok: false, limited: true, msg: '刚提交过，歇一分钟再发' };
        Object.assign(extra, { day, t: now });
      }
      const data = {};
      const src = (event.data && typeof event.data === 'object') ? event.data : {};
      Object.keys(src).slice(0, 10).forEach((k) => {
        const v = src[k];
        if (v === null || v === undefined || typeof v === 'object') return;
        data[String(k).slice(0, 30)] = typeof v === 'number' ? v : String(v).slice(0, 100);
      });
      // 反馈的 openid 记真实身份，限频才查得到
      await events.add({ data: { openid: name === 'feedback' ? realOpenid : OPENID, name, data, ts: db.serverDate(), ...extra } }).catch(() => {});
      return { ok: true };
    }

    // ── 获取自己的 openid ──
    if (action === 'whoami') {
      return { ok: true, openid: OPENID };
    }

    // ── 拉房间（替代原来前端直连数据库的 watch / get：前端轮询这个）──
    if (action === 'getRoom') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      return { ok: true, room };
    }

    // ── 上传凭证：图片本体由前端直传云存储（HTTP 网关请求体只有 ~100KB，图片过不去）──
    if (action === 'uploadSign') {
      const ext = /^(jpg|jpeg|png|webp)$/.test(event.ext) ? event.ext : 'png';
      const cloudPath = `jbs/avatars/${OPENID}_${Date.now()}_${Math.floor(Math.random() * 1e6)}.${ext}`;
      const meta = await cloudApp.getUploadMetadata({ cloudPath });
      const { url, token, authorization, cosFileId } = meta.data;
      // 凭证是按 PUT 签的（同 node-sdk 自己的 uploadFile）；wx.uploadFile 的 POST 表单会报 SignatureDoesNotMatch
      return {
        ok: true, url,
        headers: {
          'content-type': ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg',
          authorization, 'x-cos-security-token': token, 'x-cos-meta-fileid': cosFileId,
        },
        fileUrl: `${STORAGE_BASE}/${cloudPath}`,
      };
    }

    // ── 拉取剧本列表（客户端用）：云数据库优先，空则回退种子 ──
    if (action === 'getScripts') {
      let docs = [];
      try {
        const r = await scriptsCol.where({ shown: true }).limit(100).get();
        docs = r.data || [];
      } catch (e) {}
      if (!docs.length) docs = SEED.filter((s) => s.shown !== false);
      return { ok: true, list: docs };
    }

    // ── 写封面：把云存储 fileID 写进某剧本的 cover.image（配合 dev 页一键上传）──
    if (action === 'setCover') {
      if (!event.scriptId || !event.fileID) return { ok: false, msg: '缺少参数' };
      await scriptsCol.doc(event.scriptId).update({ data: { 'cover.image': event.fileID } }).catch(() => {});
      return { ok: true };
    }

    // ── 灌库：把打包种子写入 scripts 集合（首次配库时手动调一次；幂等）──
    if (action === 'seedScripts') {
      let seeded = 0;
      for (const s of SEED) {
        const id = s._id || s.id;
        const { _id, ...rest } = s;
        await scriptsCol.doc(id).set({ data: rest }).then(() => { seeded++; }).catch(() => {});
      }
      return { ok: true, seeded };
    }

    // ── 创建房间 ──
    if (action === 'create') {
      const busy = { ok: false, msg: '房间太多了，请稍后再试' };
      // 派对房间（谁是卧底/狼人杀）：无剧本，房主是主持人/上帝，不发词不发身份
      if (event.gameType === 'spy' || event.gameType === 'wolf') {
        const data = {
          hostOpenid: OPENID,
          gameType: event.gameType,
          status: 'waiting',
          players: [{ openid: OPENID, nick: event.nick || '玩家', avatar: event.avatar || '', ready: false, out: false }],
          round: 0,
          createdAt: db.serverDate(),
        };
        if (event.gameType === 'spy') data.spyCount = event.spyCount === 2 ? 2 : 1;
        const added = await addRoomWithCode(data);
        if (!added) return busy;
        return { ok: true, ...added, openid: OPENID };
      }
      const player = { openid: OPENID, nick: event.nick || '玩家', avatar: event.avatar || '', gender: event.gender || '', charId: '' };
      const scriptId = (await getMeta(event.scriptId)) ? event.scriptId : DEFAULT_SCRIPT;
      const added = await addRoomWithCode({
        hostOpenid: OPENID,
        scriptId,
        status: 'waiting',
        players: [player],
        revealedClues: [],
        votes: {},
        createdAt: db.serverDate(),
      });
      if (!added) return busy;
      return { ok: true, ...added, openid: OPENID };
    }

    // ── 加入房间 ──
    if (action === 'join') {
      const room = await getRoomByCode(event.roomCode);
      if (!room) return { ok: false, msg: '房间不存在' };
      const already = room.players.find((p) => p.openid === OPENID);
      // 已在房里：再调一次 join = 同步改过的昵称/头像（只在没开局时，开局后不改，免得投票记录对不上名字）
      if (already && (!room.status || room.status === 'waiting') && event.nick && (event.nick !== already.nick || (event.avatar && event.avatar !== already.avatar))) {
        const players = room.players.map((p) => (p.openid === OPENID ? { ...p, nick: String(event.nick).slice(0, 8), avatar: event.avatar || p.avatar } : p));
        await rooms.doc(room._id).update({ data: { players } });
      }
      if (already) return { ok: true, roomId: room._id, roomCode: room.roomCode, gameType: room.gameType || '', spectator: !!already.spectator };
      // 旁观者：进房时主动选，或开局后才进来（lateJoin，下一局自动转玩家）
      const started = !!(room.status && room.status !== 'waiting');
      const asSpectator = started || !!event.spectator;
      if (asSpectator && room.players.filter((p) => p.spectator).length >= MAX_SPECTATORS) return { ok: false, msg: '旁观人数已满' };
      const isParty = room.gameType === 'spy' || room.gameType === 'wolf';
      const cap = await seatLimit(room);
      if (!asSpectator && seatedCount(room) >= cap) {
        return { ok: false, msg: `玩家已满（本局最多 ${cap} 名玩家${isParty ? '' : '，主持人不算'}），可以选旁观进入` };
      }
      const p = { openid: OPENID, nick: event.nick || '玩家', avatar: event.avatar || '', ready: false, spectator: asSpectator, lateJoin: started };
      if (isParty) p.out = false;
      else { p.gender = event.gender || ''; p.charId = ''; }
      await rooms.doc(room._id).update({ data: { players: _.push(p) } });
      return { ok: true, roomId: room._id, roomCode: room.roomCode, gameType: room.gameType || '', openid: OPENID, spectator: asSpectator };
    }

    // ── 等待阶段：玩家 ⇄ 旁观 互换（房主不能旁观）──
    if (action === 'setSpectator') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room) return { ok: false, msg: '房间不存在' };
      if (room.status && room.status !== 'waiting') return { ok: false, msg: '游戏已开始，等下一局再换' };
      if (room.hostOpenid === OPENID) return { ok: false, msg: '房主不能旁观' };
      const me = (room.players || []).find((p) => p.openid === OPENID);
      if (!me) return { ok: false, msg: '你不在这个房间里' };
      const want = !!event.spectator;
      if (!!me.spectator === want) return { ok: true };
      if (!want && seatedCount(room) >= (await seatLimit(room))) return { ok: false, msg: '玩家已满，暂时上不了桌' };
      if (want && room.players.filter((p) => p.spectator).length >= MAX_SPECTATORS) return { ok: false, msg: '旁观人数已满' };
      const players = room.players.map((p) => (p.openid === OPENID ? { ...p, spectator: want, lateJoin: false, ready: false } : p));
      await rooms.doc(event.roomId).update({ data: { players } });
      return { ok: true };
    }

    // ── 离开房间 ──
    if (action === 'leave') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room) return { ok: true };
      const meLeaving = (room.players || []).find((p) => p.openid === OPENID);
      // 吃瓜群众退出：只移除自己，不影响本局（不解散）
      if (meLeaving && meLeaving.spectator) {
        await rooms.doc(event.roomId).update({ data: { players: room.players.filter((p) => p.openid !== OPENID) } });
        return { ok: true };
      }
      // 主持人退出 = 全场散场。局是他攒的、流程是他推的，他走了没人能继续。
      if (room.hostOpenid === OPENID) {
        await removeRoom(event.roomId);
        return { ok: true, dissolved: true };
      }
      // 游戏已开始：退出者的位置留下来交给机器人托管，本局继续。
      // 机器人仍是合法目标（能被刀/被投/被查，胜负照算），但不投票、不做夜间行动。
      if (room.status && room.status !== 'waiting') {
        const players = (room.players || []).map((p) =>
          p.openid === OPENID ? { ...p, bot: true, ready: false } : p
        );
        // 还活着的真人。死人不算——活人全退光了，局就推不下去了（天黑会卡在「还没有人投票」）
        const humansLeft = players.filter((p) => !p.bot && !p.spectator && !p.out && p.openid !== room.hostOpenid);
        if (!humansLeft.length) {   // 玩家全退光，只剩主持人和机器人，没得玩了
          await removeRoom(event.roomId);
          return { ok: true, dissolved: true };
        }
        // 有威胁的那一方全跑光 = 另一方已经赢了，直接收局。
        // 不让机器人替他们行动：一个退了的人半夜把你刀了，没法向群里解释。
        const sec = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
        if (sec && room.gameType === 'wolf' && sec.roles) {
          const aliveWolves = wolfAliveOf({ ...room, players }).filter((p) => sec.roles[p.openid] === 'wolf');
          if (aliveWolves.length && aliveWolves.every((p) => p.bot)) {
            await rooms.doc(event.roomId).update({
              data: { players, status: 'finished', reveal: wolfRevealData(sec, players, 'good'), nightVer: _.inc(1) },
            });
            return { ok: true, bot: true, finished: 'good' };
          }
        }
        // 谁是卧底：托管 = 出局（不能被投、不占存活人数）。他投的票、投给他的票作废，胜负立刻重判
        if (sec && room.gameType === 'spy' && sec.spies) {
          const spyPlayers = players.map((p) => (p.openid === OPENID ? { ...p, out: true } : p));
          const votes = {};
          Object.keys(room.votes || {}).forEach((v) => { if (v !== OPENID && room.votes[v] !== OPENID) votes[v] = room.votes[v]; });
          const aliveAfter = spyPlayersOf({ ...room, players: spyPlayers }).filter((p) => !p.out);
          const aliveSpies = aliveAfter.filter((p) => sec.spies.includes(p.openid)).length;
          const aliveCivil = aliveAfter.length - aliveSpies;
          const winner = aliveSpies === 0 || aliveAfter.filter((p) => sec.spies.includes(p.openid)).every((p) => p.bot) ? 'civil'
            : aliveSpies >= aliveCivil ? 'spy' : '';
          if (winner) {
            await rooms.doc(event.roomId).update({
              data: { players: spyPlayers, status: 'finished', voting: false, votes: _.set({}),
                reveal: { civilWord: sec.civilWord, spyWord: sec.spyWord, spies: sec.spies, winner } },
            });
            return { ok: true, bot: true, finished: winner };
          }
          await rooms.doc(event.roomId).update({ data: { players: spyPlayers, votes: _.set(votes) } });
          return { ok: true, bot: true };
        }
        await rooms.doc(event.roomId).update({ data: { players } });
        return { ok: true, bot: true };
      }
      // 等待阶段的普通玩家退出：直接移除（主持人退出已在上面解散掉了）
      const players = room.players.filter((p) => p.openid !== OPENID);
      if (!players.some((p) => !p.spectator)) {   // 人走空了
        await removeRoom(event.roomId);
        return { ok: true, dissolved: true };
      }
      await rooms.doc(event.roomId).update({ data: { players } });
      return { ok: true };
    }

    // ── 玩家准备 / 取消准备（仅等待阶段）──
    if (action === 'ready') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room) return { ok: false, msg: '房间不存在' };
      if (room.status && room.status !== 'waiting') return { ok: false, msg: '游戏已开始' };
      const meR = (room.players || []).find((p) => p.openid === OPENID);
      if (meR && meR.spectator) return { ok: false, msg: '旁观者不用准备' };
      const players = (room.players || []).map((p) =>
        p.openid === OPENID ? { ...p, ready: !p.ready } : p
      );
      await rooms.doc(event.roomId).update({ data: { players } });
      return { ok: true };
    }

    // ── 开始游戏：发牌分角色 ──
    if (action === 'start') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data);
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有房主可以开始游戏' };

      // 卧底局：随机词对+随机卧底，词写入 spySecrets（不进 room 文档，防 watch 泄底）
      if (room.gameType === 'spy') {
        if (room.status !== 'waiting') return { ok: false, msg: '游戏已开始' };
        const ps = spyPlayersOf(room);   // 主持人、旁观者都不发词
        if (ps.length < 4) return { ok: false, msg: `至少 4 名玩家才能开始（主持人和旁观不算，现在 ${ps.length} 人）` };
        const notReady = ps.filter((p) => !p.ready);
        if (notReady.length) return { ok: false, msg: `还有 ${notReady.length} 名玩家未点准备` };
        let spyCount = room.spyCount === 2 ? 2 : 1;
        if (spyCount === 2 && ps.length < 6) spyCount = 1;   // 人少时兜底 1 卧底
        const pair = SPY_PAIRS[Math.floor(Math.random() * SPY_PAIRS.length)];
        const flip = Math.random() < 0.5;
        const civilWord = pair[flip ? 0 : 1];
        const spyWord = pair[flip ? 1 : 0];
        const spies = shuffle(ps.map((p) => p.openid)).slice(0, spyCount);
        const words = {};
        ps.forEach((p) => { words[p.openid] = spies.includes(p.openid) ? spyWord : civilWord; });
        await secrets.doc(event.roomId).set({ data: { words, spies, civilWord, spyWord, createdAt: db.serverDate() } });
        const players = room.players.map((p) => ({ ...p, out: false, deadRole: '' }));
        await rooms.doc(event.roomId).update({
          data: { players, status: 'playing', round: 1, gameId: Date.now(), votes: _.set({}), voting: false, lastVote: _.remove(), voteLog: _.set([]) },
        });
        return { ok: true };
      }

      // 狼人杀：随机发身份入夜（无上帝，夜晚 App 收集行动自动结算）
      if (room.gameType === 'wolf') {
        if (room.status !== 'waiting') return { ok: false, msg: '游戏已开始' };
        // 上帝模式：房主是上帝，不发身份、不计入人数
        const ps = (room.players || []).filter((p) => p.openid !== room.hostOpenid && !p.spectator);
        if (ps.length < 6) return { ok: false, msg: `至少 6 名玩家才能开始（上帝和旁观不算，现在 ${ps.length} 人）` };
        const notReady = ps.filter((p) => !p.ready);
        if (notReady.length) return { ok: false, msg: `还有 ${notReady.length} 名玩家未点准备` };
        const wolves = ps.length >= 10 ? 3 : 2;   // 6–9人=2狼，10–12人=3狼；神职固定：预言家+女巫
        const deck = shuffle(ps.map((p) => p.openid));
        const roles = {};
        deck.forEach((id, i) => {
          roles[id] = i < wolves ? 'wolf' : i === wolves ? 'seer' : i === wolves + 1 ? 'witch' : 'villager';
        });
        await secrets.doc(event.roomId).set({
          data: { roles, potions: { save: true, poison: true }, night: { wolfVotes: {} }, checks: [], history: [], createdAt: db.serverDate() },
        });
        const players = (room.players || []).map((p) => ({ ...p, out: false, deadRole: '' }));
        await rooms.doc(event.roomId).update({
          data: { players, status: 'night', round: 1, gameId: Date.now(), nightVer: 1, announce: _.remove(), reveal: _.remove() },
        });
        return { ok: true };
      }

      const meta = (await getMeta(room.scriptId)) || (await getMeta(DEFAULT_SCRIPT));
      // 房主只主持、不参与；吃瓜群众也不发牌，只给真实玩家发牌
      const realPlayers = room.players.filter((p) => p.openid !== room.hostOpenid && !p.spectator);
      if (realPlayers.length < meta.charIds.length) return { ok: false, msg: `需要 ${meta.charIds.length} 名玩家才能开始（房主不参与）` };
      if (realPlayers.length > meta.charIds.length) return { ok: false, msg: `该剧本最多 ${meta.charIds.length} 名玩家（房主除外）` };
      const notReady = realPlayers.filter((p) => !p.ready);
      if (notReady.length) return { ok: false, msg: `还有 ${notReady.length} 名玩家未点准备` };

      const n = realPlayers.length;
      // 凶手角色一定发给真实玩家，其余随机补足
      const others = shuffle(meta.charIds.filter((id) => id !== meta.murderer)).slice(0, Math.max(0, n - 1));
      const dealt = shuffle([meta.murderer, ...others]);
      let i = 0;
      const players = room.players.map((p) =>
        (p.openid === room.hostOpenid || p.spectator) ? { ...p, charId: '' } : { ...p, charId: dealt[i++] }
      );
      // 未分配出去的角色 → 公开嫌疑人
      const npc = meta.charIds.filter((id) => !dealt.includes(id));

      await rooms.doc(event.roomId).update({
        data: { players, npcChars: npc, status: 'playing', actIndex: 0, votes: _.set({}), searches: _.set({}) },
      });
      return { ok: true };
    }

    // ── 限次搜证：玩家搜查当前幕的某个地点（房主不参与）──
    if (action === 'search') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data);
      if (room.hostOpenid === OPENID) return { ok: false, msg: '主持人不参与搜证' };
      const searcher = (room.players || []).find((p) => p.openid === OPENID);
      if (searcher && searcher.spectator) return { ok: false, msg: '旁观者不能搜证' };
      if (room.status !== 'playing') return { ok: false, msg: '当前不在剧情阶段' };
      const meta = (await getMeta(room.scriptId)) || (await getMeta(DEFAULT_SCRIPT));
      const idx = room.actIndex || 0;
      // 优先用按地点的 spotsByAct；没有则退回老的 cluesByAct（地点 id = 线索 id）
      const actSpots = (meta.spotsByAct && meta.spotsByAct[idx]) || (meta.cluesByAct && meta.cluesByAct[idx]) || [];
      const spotId = event.spotId || event.clueId; // 兼容旧端
      if (!actSpots.includes(spotId)) return { ok: false, msg: '只能搜查当前幕的地点' };

      const searches = room.searches || {};
      const mine = searches[OPENID] || [];
      if (mine.includes(spotId)) return { ok: true }; // 已搜过，幂等
      const usedThisAct = mine.filter((id) => actSpots.includes(id)).length;
      if (usedThisAct >= (meta.searchPerAct || 1)) {
        return { ok: false, msg: '本幕搜证次数已用完' };
      }
      await rooms.doc(event.roomId).update({
        data: { ['searches.' + OPENID]: mine.concat(spotId) },
      });
      return { ok: true };
    }

    // ── 主持人逐幕推进：playing(逐幕) → voting → finished ──
    if (action === 'advance') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data);
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有主持人可以推进流程' };
      const meta = (await getMeta(room.scriptId)) || (await getMeta(DEFAULT_SCRIPT));
      const data = {};
      if (room.status === 'voting') {
        // 必须全部玩家投完才能公布真相（房主不参与；机器人托管的位置不投票，不计入）
        const voted = Object.keys(room.votes || {}).length;
        const total = (room.players || []).filter((p) => p.openid !== room.hostOpenid && !p.spectator && !p.bot).length;
        if (voted < total) return { ok: false, msg: `还有 ${total - voted} 人没投票` };
        data.status = 'finished';                              // 公布真相
      } else if (room.status !== 'finished') {
        // playing 及旧状态(reading/searching)都按逐幕推进
        const idx = room.actIndex || 0;
        if (idx < meta.actCount - 1) data.actIndex = idx + 1;  // 进入下一幕
        else data.status = 'voting';                           // 末幕 → 投票
        if (room.status !== 'playing') data.status = data.status || 'playing'; // 修正旧状态
      }
      await rooms.doc(event.roomId).update({ data });
      // 返回推进后的最新状态，便于主持人端即时渲染、不必等实时推送
      return {
        ok: true,
        actIndex: data.actIndex !== undefined ? data.actIndex : (room.actIndex || 0),
        status: data.status !== undefined ? data.status : room.status,
      };
    }

    // ── 主持人回退：voting → playing（退回剧情，作废本轮投票）──
    if (action === 'rewind') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data);
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有主持人可以操作' };
      if (room.status !== 'voting') return { ok: false, msg: '当前不在投票阶段' };
      const meta = (await getMeta(room.scriptId)) || (await getMeta(DEFAULT_SCRIPT));
      const actIndex = Math.max(0, meta.actCount - 1);
      await rooms.doc(event.roomId).update({ data: { status: 'playing', actIndex, votes: _.set({}) } });
      return { ok: true, status: 'playing', actIndex };
    }

    // ── 投票（房主不参与）──
    if (action === 'vote') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data);
      if (room.hostOpenid === OPENID) return { ok: false, msg: '主持人不参与投票' };
      const voter = (room.players || []).find((p) => p.openid === OPENID);
      if (voter && voter.spectator) return { ok: false, msg: '吃瓜群众不能投票' };
      const key = 'votes.' + OPENID;
      await rooms.doc(event.roomId).update({ data: { [key]: event.charId } });
      return { ok: true };
    }

    // ── 卧底：拉自己的词（只回自己的，不说是不是卧底）──
    if (action === 'myWord') {
      const sec = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!sec) return { ok: false, msg: '本局还没发词' };
      const word = sec.words && sec.words[OPENID];
      if (!word) return { ok: false, msg: '你不在本局中' };
      return { ok: true, word };
    }

    // ── 卧底：旁观者上帝视角（每人的词 + 谁是卧底；只给旁观者，玩家拿不到）──
    if (action === 'spyGod') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room || room.gameType !== 'spy') return { ok: false, msg: '房间不存在' };
      const me = (room.players || []).find((p) => p.openid === OPENID);
      if (!me || !(me.spectator || room.hostOpenid === OPENID)) return { ok: false, msg: '只有主持人和旁观者能看' };
      const sec = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!sec) return { ok: false, msg: '本局还没发词' };
      const spies = sec.spies || [];
      const list = (room.players || []).filter((p) => sec.words && sec.words[p.openid]).map((p) => ({
        openid: p.openid, nick: p.nick, word: sec.words[p.openid], isSpy: spies.includes(p.openid),
      }));
      return { ok: true, civilWord: sec.civilWord, spyWord: sec.spyWord, list };
    }

    // ═══════════ 狼人杀（无上帝：夜晚收集行动自动结算，白天群里讨论、房主点人出局） ═══════════
    // 夜晚是否收集完毕：狼刀已定 && 预言家已查(或已死) && 女巫已动(或已死)
    // 机器人托管的角色不会行动。存活的狼全是机器人时，这一夜当作空刀——
    // 否则女巫会永远等不到「狼人动手」，夜晚也就永远结束不了。
    const wolfActing = (room) => wolfAliveOf(room).filter((p) => !p.bot);
    const wolfKillSettled = (room, sec) => {
      const night = sec.night || {};
      if (night.wolfKill !== undefined) return true;
      return !wolfActing(room).some((p) => sec.roles[p.openid] === 'wolf');
    };
    // 女巫今晚没有能用的药：毒药用完，且解药用完或今晚空刀 → 不用她点「不用药」，直接算行动完。
    // 只在狼人定刀后才有意义（定刀前不知道有没有人被刀），调用处都和 wolfKillSettled 一起判
    const witchNoMove = (sec) => {
      const pt = sec.potions || { save: true, poison: true };
      return !pt.poison && !(pt.save && (sec.night || {}).wolfKill);
    };
    const wolfNightComplete = (room, sec) => {
      const night = sec.night || {};
      const acting = wolfActing(room);
      const seerAlive = acting.some((p) => sec.roles[p.openid] === 'seer');
      const witchAlive = acting.some((p) => sec.roles[p.openid] === 'witch');
      return wolfKillSettled(room, sec) && (night.seerDone || !seerAlive) && (night.witchDone || !witchAlive || witchNoMove(sec));
    };
    // 天亮结算：救/毒/刀 → 死讯 → 判胜负或进入白天（条件更新保证只结算一次）
    const wolfSettleNight = async (roomId, room, sec) => {
      const night = sec.night || {};
      const kill = night.witchSave ? null : (night.wolfKill || null);
      const deaths = [];
      if (kill) deaths.push(kill);
      if (night.witchPoison && deaths.indexOf(night.witchPoison) < 0) deaths.push(night.witchPoison);
      // deadRole：出局即公开身份，玩家列表里死人头像上显示
      const players = (room.players || []).map((p) => (deaths.indexOf(p.openid) >= 0 ? { ...p, out: true, deadRole: sec.roles[p.openid] || 'villager' } : p));
      const deadNicks = players.filter((p) => deaths.indexOf(p.openid) >= 0).map((p) => p.nick);
      const alive = wolfAliveOf({ ...room, players });
      const nk = (id) => { const x = (room.players || []).find((q) => q.openid === id); return x ? x.nick : ''; };
      const seerCk = (sec.checks || []).filter((c) => c.round === room.round)[0];
      // 公开给所有玩家：谁被刀 / 谁被救 / 谁被毒 / 预言家验没验（不公开验了谁、结果）
      const announce = {
        type: 'dawn', round: room.round, deaths: deadNicks, peace: !deaths.length,
        kill: night.wolfKill ? nk(night.wolfKill) : '',
        saved: night.witchSave && night.wolfKill ? nk(night.wolfKill) : '',
        poison: night.witchPoison ? nk(night.witchPoison) : '',
        seerChecked: !!seerCk,
      };
      await secrets.doc(roomId).update({ data: { history: _.push({
        round: room.round, type: 'night',
        kill: night.wolfKill ? nk(night.wolfKill) : '',
        saved: night.witchSave && night.wolfKill ? nk(night.wolfKill) : '',   // 救的就是被刀的人；存昵称，老代码按真假判断照样能用
        poison: night.witchPoison ? nk(night.witchPoison) : '',
        seerTarget: seerCk ? nk(seerCk.target) : '',
        seerIsWolf: seerCk ? !!seerCk.isWolf : null,
        deaths: deadNicks,
      }) } }).catch(() => {});
      let data;
      const winner = wolfWinner(alive, sec.roles, sec.potions);
      if (winner) data = { players, status: 'finished', announce, reveal: wolfRevealData(sec, players, winner) };
      else data = { players, status: 'day', announce, dayBallots: _.set({}), dayVoting: false, dayDone: false, dayOut: _.remove() };   // 天亮先轮流发言，上帝开启投票后才能投
      data.publicLog = _.push(announce);   // 公开记录：每轮只记全场都该知道的（倒牌/放逐），玩家在房间里随时翻
      data.nightVer = _.inc(1);
      await rooms.where({ _id: roomId, status: 'night', round: room.round }).update({ data });
    };
    // 每次夜间行动后：收齐则结算，否则 bump nightVer 让端上刷新
    // 夜晚不自动天亮：任何行动只 bump nightVer 让各端刷新进度，由上帝手动「宣布天亮」结算
    const wolfAfterAct = async (roomId) => {
      await rooms.doc(roomId).update({ data: { nightVer: _.inc(1) } }).catch(() => {});
    };

    // ── 狼人杀：上帝面板（房主 + 旁观者可见：夜晚进度 + 药水 + 全员身份）──
    if (action === 'wolfGod') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room || room.gameType !== 'wolf') return { ok: false, msg: '房间不存在' };
      const viewer = (room.players || []).find((p) => p.openid === OPENID);
      const isSpec = !!(viewer && viewer.spectator);
      if (room.hostOpenid !== OPENID && !isSpec) return { ok: false, msg: '只有上帝能看' };
      const sec = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!sec) return { ok: false, msg: '本局还没发身份' };
      // 主持台：夜晚行动实况(刀谁/验谁结果/用药) + 全员身份表（上帝不参与游戏，看身份方便主持）
      const nickOf = (id) => { const x = (room.players || []).find((q) => q.openid === id); return x ? x.nick : ''; };
      const night = sec.night || {};
      const alive = wolfAliveOf(room);
      const seerAlive = alive.some((q) => sec.roles[q.openid] === 'seer');
      const witchAlive = alive.some((q) => sec.roles[q.openid] === 'witch');
      const myCheck = (sec.checks || []).filter((c) => c.round === room.round)[0];
      return {
        ok: true,
        history: sec.history || [],
        roles: (room.players || []).filter((q) => sec.roles[q.openid]).map((q) => ({
          openid: q.openid, role: sec.roles[q.openid], roleName: WOLF_NAMES[sec.roles[q.openid]],
        })),
        potions: sec.potions || { save: true, poison: true },
        night: {
          wolfDone: night.wolfKill !== undefined,
          kill: night.wolfKill ? nickOf(night.wolfKill) : '',
          emptyKill: night.wolfKill === null,
          seerDone: !!night.seerDone || !seerAlive,
          seerTarget: myCheck ? nickOf(myCheck.target) : '',
          seerIsWolf: myCheck ? !!myCheck.isWolf : null,
          witchDone: !!night.witchDone || !witchAlive || (night.wolfKill !== undefined && witchNoMove(sec)),
          witchNoMove: !night.witchDone && night.wolfKill !== undefined && witchNoMove(sec),
          saved: night.witchSave && night.wolfKill ? nickOf(night.wolfKill) : '',
          poison: night.witchPoison ? nickOf(night.witchPoison) : '',
        },
      };
    }

    // ── 狼人杀：我的身份（狼人附带队友昵称）──
    if (action === 'wolfRole') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room || room.gameType !== 'wolf') return { ok: false, msg: '房间不存在' };
      if (room.hostOpenid === OPENID) return { ok: true, role: 'god', mates: [] };   // 上帝
      if ((room.players || []).some((p) => p.openid === OPENID && p.spectator)) return { ok: true, role: 'spectator', mates: [] };
      const sec = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!sec) return { ok: false, msg: '本局还没发身份' };
      const role = sec.roles[OPENID];
      if (!role) return { ok: false, msg: '你不在本局中' };
      const matePs = role === 'wolf'
        ? (room.players || []).filter((p) => sec.roles[p.openid] === 'wolf' && p.openid !== OPENID)
        : [];
      // mateIds：前端给「刀队友」做提示用（只发给狼人自己）
      const out = { ok: true, role, mates: matePs.map((p) => p.nick), mateIds: matePs.map((p) => p.openid) };
      // 预言家：带上验人记录。白天重进小程序也拿得到（wolfNightState 只在夜里给），投票时标注验过的人
      if (role === 'seer') {
        const nickOf = (id) => { const p = (room.players || []).find((x) => x.openid === id); return p ? p.nick : ''; };
        out.history = (sec.checks || []).map((c) => ({ round: c.round, id: c.target, nick: nickOf(c.target), isWolf: c.isWolf }));
      }
      return out;
    }

    // ── 狼人杀：夜晚状态（只回自己角色可见的信息）──
    if (action === 'wolfNightState') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room || room.gameType !== 'wolf') return { ok: false, msg: '房间不存在' };
      if (room.status !== 'night') return { ok: true, phase: room.status };
      const sec = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!sec) return { ok: false, msg: '本局数据异常' };
      const role = sec.roles[OPENID];
      if (!role) return { ok: false, msg: '你不在本局中' };
      const nickOf = (id) => { const p = (room.players || []).find((x) => x.openid === id); return p ? p.nick : ''; };
      const night = sec.night || {};
      const alive = wolfAliveOf(room);
      const wolvesDone = night.wolfKill !== undefined;
      const meOut = !alive.some((p) => p.openid === OPENID);
      // 全场进度（玩家看的主持台）：只给各角色行动完没有，不带人名/目标
      const acting = wolfActing(room);
      const progress = {
        wolf: wolfKillSettled(room, sec),
        // 预言家/女巫死了：跟着狼人一起打勾，免得一开夜就「已行动」暴露谁死了
        seer: !!night.seerDone || (!acting.some((p) => sec.roles[p.openid] === 'seer') && wolfKillSettled(room, sec)),
        witch: !!night.witchDone || ((!acting.some((p) => sec.roles[p.openid] === 'witch') || witchNoMove(sec)) && wolfKillSettled(room, sec)),
      };
      const base = { ok: true, phase: 'night', role, meOut, progress };
      if (meOut) return base;
      if (role === 'wolf') {
        const aliveWolves = alive.filter((p) => sec.roles[p.openid] === 'wolf' && !p.bot);   // 托管的狼不参与选刀
        const votes = aliveWolves.map((p) => ({ nick: p.nick, target: nickOf((night.wolfVotes || {})[p.openid]) }));
        const allVoted = aliveWolves.every((p) => (night.wolfVotes || {})[p.openid]);
        const voteSig = aliveWolves.map((p) => p.openid + ':' + ((night.wolfVotes || {})[p.openid] || '')).join('|');
        // 意见不一致时，到点会刀谁（和 killConfirm 同一规则：取最后改动的那一票），给狼人提前看清
        let lead = '';
        if (allVoted && new Set(aliveWolves.map((p) => night.wolfVotes[p.openid])).size > 1) {
          const last = aliveWolves.slice().sort((a, b) => ((night.wolfTs || {})[b.openid] || 0) - ((night.wolfTs || {})[a.openid] || 0))[0];
          lead = nickOf(night.wolfVotes[last.openid]);
        }
        return { ...base, myVote: (night.wolfVotes || {})[OPENID] || '', votes, wolfCount: aliveWolves.length, allVoted, voteSig, lead, done: wolvesDone, kill: wolvesDone && night.wolfKill ? nickOf(night.wolfKill) : '' };
      }
      if (role === 'seer') {
        const history = (sec.checks || []).map((c) => ({ round: c.round, id: c.target, nick: nickOf(c.target), isWolf: c.isWolf }));
        return { ...base, done: !!night.seerDone, history };
      }
      if (role === 'witch') {
        if (!wolvesDone) return { ...base, unlocked: false, done: false };
        return {
          ...base, unlocked: true, done: !!night.witchDone || witchNoMove(sec),
          noMove: !night.witchDone && witchNoMove(sec),   // 没药可用，系统替她跳过
          killId: night.wolfKill || '', killNick: night.wolfKill ? nickOf(night.wolfKill) : '',
          canSave: !!(sec.potions && sec.potions.save) && !!night.wolfKill,
          canPoison: !!(sec.potions && sec.potions.poison),
          saved: night.witchSave && night.wolfKill ? nickOf(night.wolfKill) : '',
          poison: night.witchPoison ? nickOf(night.witchPoison) : '',
        };
      }
      return { ...base, done: true };
    }

    // ── 狼人杀：夜晚行动（狼刀/查验/用药），收齐自动天亮 ──
    if (action === 'wolfNightAct') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room || room.gameType !== 'wolf') return { ok: false, msg: '房间不存在' };
      if (room.status !== 'night') return { ok: false, msg: '现在不是夜晚' };
      const sec = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!sec) return { ok: false, msg: '本局数据异常' };
      const role = sec.roles[OPENID];
      const meP = (room.players || []).find((p) => p.openid === OPENID);
      if (!role || !meP) return { ok: false, msg: '你不在本局中' };
      if (meP.out) return { ok: false, msg: '你已出局' };
      const night = sec.night || {};
      const aliveIds = wolfAliveOf(room).map((p) => p.openid);
      const nickOf = (id) => { const p = (room.players || []).find((x) => x.openid === id); return p ? p.nick : ''; };

      // 狼人选/改目标：只记票（含时间戳），不定刀；bump nightVer 让狼队友看到彼此的选择
      if (role === 'wolf' && event.act === 'kill') {
        if (night.wolfKill !== undefined) return { ok: false, msg: '刀口已确定' };
        if (event.target === OPENID) return { ok: false, msg: '不能刀自己' };
        if (aliveIds.indexOf(event.target) < 0) return { ok: false, msg: '目标无效' };
        await secrets.doc(event.roomId).update({ data: {
          ['night.wolfVotes.' + OPENID]: event.target,
          ['night.wolfTs.' + OPENID]: Date.now(),
        } });
        await wolfAfterAct(event.roomId, room);   // 未定刀 → bump nightVer
        return { ok: true };
      }

      // 狼人确认定刀（单狼点确认 / 双狼倒计时到点触发）：幂等
      if (role === 'wolf' && event.act === 'killConfirm') {
        const s2 = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
        if (!s2) return { ok: false, msg: '本局数据异常' };
        const n2 = s2.night || {};
        if (n2.wolfKill !== undefined) return { ok: true };   // 已定,幂等
        // 托管的狼不会选目标，不计入「是否都选完」，否则剩下的真人狼永远确认不了刀
        const aliveWolves = wolfAliveOf(room).filter((p) => s2.roles[p.openid] === 'wolf' && !p.bot);
        if (!aliveWolves.every((p) => (n2.wolfVotes || {})[p.openid])) return { ok: false, msg: '还有狼没选目标' };
        const votes = aliveWolves.map((p) => ({ t: (n2.wolfVotes || {})[p.openid], ts: (n2.wolfTs || {})[p.openid] || 0 }));
        const uniq = [...new Set(votes.map((v) => v.t))];
        const kill = uniq.length === 1 ? uniq[0] : votes.slice().sort((a, b) => b.ts - a.ts)[0].t;   // 一致取该目标,否则取最后改动
        await secrets.doc(event.roomId).update({ data: { 'night.wolfKill': kill } });
        const room2 = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => room);
        await wolfAfterAct(event.roomId, room2);
        return { ok: true };
      }

      // 预言家查验：立刻返回结果
      if (role === 'seer' && event.act === 'check') {
        if (night.seerDone) return { ok: false, msg: '今晚已查验过' };
        if (event.target === OPENID) return { ok: false, msg: '不用查自己' };
        if (aliveIds.indexOf(event.target) < 0) return { ok: false, msg: '目标无效' };
        const isWolf = sec.roles[event.target] === 'wolf';
        await secrets.doc(event.roomId).update({
          data: { 'night.seerDone': true, checks: _.push({ round: room.round, target: event.target, isWolf }) },
        });
        await wolfAfterAct(event.roomId, room);
        return { ok: true, isWolf, nick: nickOf(event.target) };
      }

      // 女巫：救 / 毒 / 不用药（需等狼人定刀后）
      if (role === 'witch') {
        if (!wolfKillSettled(room, sec)) return { ok: false, msg: '狼人还没动手，再等等' };
        if (night.witchDone) return { ok: false, msg: '今晚已行动过' };
        const upd = { 'night.witchDone': true };
        if (event.act === 'save') {
          if (!(sec.potions && sec.potions.save)) return { ok: false, msg: '解药已用完' };
          if (!night.wolfKill) return { ok: false, msg: '今晚没人被刀' };
          upd['night.witchSave'] = true;
          upd['potions.save'] = false;
        } else if (event.act === 'poison') {
          if (!(sec.potions && sec.potions.poison)) return { ok: false, msg: '毒药已用完' };
          if (event.target === OPENID) return { ok: false, msg: '不能毒自己' };
          if (aliveIds.indexOf(event.target) < 0) return { ok: false, msg: '目标无效' };
          if (night.wolfKill && event.target === night.wolfKill) return { ok: false, msg: 'TA 今晚已经被刀了，不能再毒' };
          upd['night.witchPoison'] = event.target;
          upd['potions.poison'] = false;
        } else if (event.act !== 'skip') {
          return { ok: false, msg: '无效操作' };
        }
        await secrets.doc(event.roomId).update({ data: upd });
        await wolfAfterAct(event.roomId, room);
        return { ok: true };
      }
      return { ok: false, msg: '无效操作' };
    }

    // ── 狼人杀：房主强制天亮（未行动一律视为无操作）──
    if (action === 'wolfForce') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room || room.gameType !== 'wolf') return { ok: false, msg: '房间不存在' };
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有上帝可以宣布天亮' };
      if (room.status !== 'night') return { ok: false, msg: '现在不是夜晚' };
      const sec = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!sec) return { ok: false, msg: '本局数据异常' };
      // 必须各角色都行动完才能天亮
      if (!wolfNightComplete(room, sec)) {
        const night = sec.night || {};
        const alive = wolfActing(room);   // 机器人不行动，别算进待办
        const seerAlive = alive.some((p) => sec.roles[p.openid] === 'seer');
        const witchAlive = alive.some((p) => sec.roles[p.openid] === 'witch');
        const pend = [];
        if (!wolfKillSettled(room, sec)) pend.push('狼人');
        if (seerAlive && !night.seerDone) pend.push('预言家');
        if (witchAlive && !night.witchDone && !witchNoMove(sec)) pend.push('女巫');
        return { ok: false, msg: `还有 ${pend.join('、')} 没行动完，无法天亮` };
      }
      await wolfSettleNight(event.roomId, room, sec);
      return { ok: true };
    }

    // ── 狼人杀：白天出局（群里口头投票后房主执行），出局亮身份 ──
    if (action === 'wolfDayOut') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room || room.gameType !== 'wolf') return { ok: false, msg: '房间不存在' };
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有房主可以执行出局' };
      if (room.status !== 'day') return { ok: false, msg: '现在不是白天' };
      if (event.target === room.hostOpenid) return { ok: false, msg: '上帝不能出局' };
      if (room.dayDone) return { ok: false, msg: '今天已经公布过结果了' };
      const t = (room.players || []).find((p) => p.openid === event.target);
      if (!t || t.out || t.spectator) return { ok: false, msg: '目标无效' };
      const sec = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!sec) return { ok: false, msg: '本局数据异常' };
      const players = (room.players || []).map((p) => (p.openid === event.target ? { ...p, out: true, deadRole: sec.roles[p.openid] || 'villager' } : p));
      const alive = wolfAliveOf({ ...room, players });
      const announce = {
        type: 'out', round: room.round, nick: t.nick,
        roleName: WOLF_NAMES[sec.roles[event.target]] || '平民',
      };
      await secrets.doc(event.roomId).update({ data: { history: _.push({ round: room.round, type: 'day', out: t.nick, role: WOLF_NAMES[sec.roles[event.target]] || '平民' }) } }).catch(() => {});
      let data;
      const winner = wolfWinner(alive, sec.roles, sec.potions);
      if (winner) data = { players, status: 'finished', announce, reveal: wolfRevealData(sec, players, winner) };
      else if (event.stay) {
        // 新流程：先公布、留在白天（被放逐的人发表遗言），上帝再点「宣布天黑」
        data = { players, dayDone: true, dayVoting: false, dayOut: announce };
      } else {
        data = { players, status: 'night', round: room.round + 1, announce, dayBallots: _.set({}), dayVoting: false };
        await secrets.doc(event.roomId).update({ data: { night: _.set({ wolfVotes: {} }) } });  // 重置夜晚
      }
      data.nightVer = _.inc(1);
      data.publicLog = _.push(announce);
      await rooms.where({ _id: event.roomId, status: 'day', round: room.round }).update({ data });
      return { ok: true };
    }

    // ── 狼人杀：房主提前揭晓（公开身份，结束本局）──
    // ── 狼人杀：白天玩家投票放逐（可改票）──
    // ── 狼人杀：白天大家轮流发言完，上帝开启投票 ──
    if (action === 'wolfVoteOpen') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room || room.gameType !== 'wolf') return { ok: false, msg: '房间不存在' };
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有上帝可以开启投票' };
      if (room.status !== 'day') return { ok: false, msg: '现在不是白天' };
      if (room.dayDone) return { ok: false, msg: '今天已经公布过结果了' };
      await rooms.doc(event.roomId).update({ data: { dayVoting: true, nightVer: _.inc(1) } });
      return { ok: true };
    }

    if (action === 'wolfVote') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room || room.gameType !== 'wolf') return { ok: false, msg: '房间不存在' };
      if (room.status !== 'day') return { ok: false, msg: '现在不是投票时间' };
      // 只认明确的 false：部署前就进入白天的房间没有这个字段，照旧能投
      if (room.dayVoting === false) return { ok: false, msg: '大家还在发言，等上帝开启投票' };
      if (room.dayDone) return { ok: false, msg: '投票已经结束了' };
      if (OPENID === room.hostOpenid) return { ok: false, msg: '上帝不参与投票' };
      const me = (room.players || []).find((p) => p.openid === OPENID);
      if (me && me.spectator) return { ok: false, msg: '旁观者不能投票' };
      if (!me || me.out) return { ok: false, msg: '你已出局，不能投票' };
      const t = (room.players || []).find((p) => p.openid === event.target);
      if (!t || t.out || t.spectator || t.openid === room.hostOpenid) return { ok: false, msg: '目标无效' };
      await rooms.doc(event.roomId).update({ data: { ['dayBallots.' + OPENID]: { r: room.round || 0, t: event.target }, nightVer: _.inc(1) } });
      return { ok: true };
    }

    // ── 狼人杀：上帝宣布天黑（按白天票数放逐最高票，平票需手动）──
    // ── 狼人杀：白天投完票 → 先公布结果（wolfDayResult，留在白天发遗言）→ 上帝再宣布天黑（wolfDusk）──
    // 旧页面没有「公布结果」这一步，直接调 wolfDusk：照旧统计 + 入夜
    if (action === 'wolfDusk' || action === 'wolfDayResult') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room || room.gameType !== 'wolf') return { ok: false, msg: '房间不存在' };
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有上帝可以操作' };
      if (room.status !== 'day') return { ok: false, msg: '现在不是白天' };
      const sec = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!sec) return { ok: false, msg: '本局数据异常' };
      if (room.dayDone) {
        if (action === 'wolfDayResult') return { ok: false, msg: '已经公布过结果了' };
        // 已公布 → 入夜：把白天的放逐公告挂到 announce 上（夜里玩家看「白天发生了什么」）
        await secrets.doc(event.roomId).update({ data: { night: _.set({ wolfVotes: {} }) } });
        await rooms.where({ _id: event.roomId, status: 'day', round: room.round }).update({ data: {
          status: 'night', round: room.round + 1, announce: room.dayOut || _.remove(), dayOut: _.remove(),
          dayDone: false, dayBallots: _.set({}), dayVoting: false, nightVer: _.inc(1),
        } });
        return { ok: true };
      }
      // 必须所有存活玩家都投完票才能天黑
      const alivePlayers = wolfAliveOf(room).filter((p) => !p.bot);   // 机器人不投票
      const dv = room.dayBallots || {};
      const validVote = (v) => v && v.r === room.round && v.t;
      const notVoted = alivePlayers.filter((p) => !validVote(dv[p.openid]));
      if (notVoted.length) return { ok: false, msg: `还有 ${notVoted.length} 人没投票，等大家投完` };
      const cnt = {};
      Object.values(dv).forEach((v) => { if (validVote(v)) cnt[v.t] = (cnt[v.t] || 0) + 1; });
      const ids = Object.keys(cnt);
      if (!ids.length) return { ok: false, msg: '还没有人投票，等大家投完' };
      let max = 0; ids.forEach((tid) => { if (cnt[tid] > max) max = cnt[tid]; });
      const top = ids.filter((tid) => cnt[tid] === max);
      if (top.length > 1) {
        // 平票：上帝选「重投」（让平票的人再发言、大家改票）或「无人出局」直接天黑（event.noOut）。
        // 只剩一狼一好人时互投永远平票，没有这条出口就只能靠上帝点头像替他们定输赢
        const nickOf = (id) => ((room.players || []).find((p) => p.openid === id) || {}).nick || '';
        const tied = top.map(nickOf);
        // 只剩 2 人：互投必然平票，重投没意义 → 不问上帝，直接无人出局（老版本页面也就不会卡住）
        const onlyTwo = wolfAliveOf(room).length === 2;
        if (!event.noOut && !onlyTwo) return { ok: false, tie: true, tied, msg: '平票了，请让大家重投，或点头像手动指定出局' };   // 这句只有老版本页面会弹（新版自己弹「重投 / 无人出局」），保持老文案
        // nick 填成「无人（平票）」：老版本页面把它当放逐公告显示，也读得通
        const announce = { type: 'tie', round: room.round, nick: '无人（平票）', tied };
        await secrets.doc(event.roomId).update({ data: {
          night: _.set({ wolfVotes: {} }),
          history: _.push({ round: room.round, type: 'day', out: '无人（平票）', role: '' }),
        } });
        await rooms.where({ _id: event.roomId, status: 'day', round: room.round }).update({ data: {
          status: 'night', round: room.round + 1, announce, dayOut: _.remove(), dayDone: false,
          dayBallots: _.set({}), dayVoting: false, nightVer: _.inc(1), publicLog: _.push(announce),
        } });
        return { ok: true, tie: true };
      }
      const outId = top[0];
      const t = (room.players || []).find((p) => p.openid === outId);
      if (!t || t.out) return { ok: false, msg: '票选目标无效' };
      const players = (room.players || []).map((p) => (p.openid === outId ? { ...p, out: true, deadRole: sec.roles[p.openid] || 'villager' } : p));
      const alive = wolfAliveOf({ ...room, players });
      const announce = { type: 'out', round: room.round, nick: t.nick, roleName: WOLF_NAMES[sec.roles[outId]] || '平民' };
      await secrets.doc(event.roomId).update({ data: { history: _.push({ round: room.round, type: 'day', out: t.nick, role: WOLF_NAMES[sec.roles[outId]] || '平民' }) } }).catch(() => {});
      let data;
      const winner = wolfWinner(alive, sec.roles, sec.potions);
      if (winner) data = { players, status: 'finished', announce, reveal: wolfRevealData(sec, players, winner) };
      else if (action === 'wolfDayResult') {
        data = { players, dayDone: true, dayVoting: false, dayOut: announce };   // 留在白天：放逐动画 + 遗言
      } else {
        data = { players, status: 'night', round: room.round + 1, announce, dayBallots: _.set({}), dayVoting: false };
        await secrets.doc(event.roomId).update({ data: { night: _.set({ wolfVotes: {} }) } });
      }
      data.nightVer = _.inc(1);
      data.publicLog = _.push(announce);
      await rooms.where({ _id: event.roomId, status: 'day', round: room.round }).update({ data });
      return { ok: true };
    }

    if (action === 'wolfReveal') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room || room.gameType !== 'wolf') return { ok: false, msg: '房间不存在' };
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有房主可以揭晓' };
      if (room.status !== 'night' && room.status !== 'day') return { ok: false, msg: '当前不在游戏中' };
      const sec = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!sec) return { ok: false, msg: '本局数据异常' };
      await rooms.doc(event.roomId).update({
        data: { status: 'finished', reveal: wolfRevealData(sec, room.players, ''), nightVer: _.inc(1) },
      });
      return { ok: true };
    }

    // ── 卧底：房主开启本轮投票 ──
    // ── 谁是卧底：等待中主持人改卧底人数（1 / 2）──
    if (action === 'spySetCount') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room || room.gameType !== 'spy') return { ok: false, msg: '房间不存在' };
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有主持人可以改' };
      if (room.status !== 'waiting') return { ok: false, msg: '开局后不能改' };
      const n = event.spyCount === 2 ? 2 : 1;
      await rooms.doc(event.roomId).update({ data: { spyCount: n } });
      return { ok: true, spyCount: n };
    }

    if (action === 'spyVoteOpen') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room) return { ok: false, msg: '房间不存在' };
      if (room.gameType !== 'spy') return { ok: false, msg: '不是卧底局' };
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有房主可以开启投票' };
      if (room.status !== 'playing') return { ok: false, msg: '当前不在游戏中' };
      if (room.voting) return { ok: true };
      await rooms.doc(event.roomId).update({ data: { voting: true, votes: _.set({}) } });
      return { ok: true };
    }

    // ── 卧底：逐轮投票（每轮一人一票可改票，全员投完自动结算：最高票出局亮身份，平票无人出局）──
    if (action === 'spyVote') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room) return { ok: false, msg: '房间不存在' };
      if (room.gameType !== 'spy') return { ok: false, msg: '不是卧底局' };
      if (room.status !== 'playing') return { ok: false, msg: '当前不在游戏中' };
      if (!room.voting) return { ok: false, msg: '房主还没开启投票' };
      const ps = room.players || [];
      const me = ps.find((p) => p.openid === OPENID);
      if (!me) return { ok: false, msg: '你不在本局中' };
      if (me.spectator) return { ok: false, msg: '旁观者不能投票' };
      if (OPENID === room.hostOpenid) return { ok: false, msg: '主持人不参与投票' };
      if (me.out) return { ok: false, msg: '你已出局，不能投票' };
      if (event.target === OPENID) return { ok: false, msg: '不能投自己' };
      const target = ps.find((p) => p.openid === event.target);
      if (!target || target.out || target.spectator || target.openid === room.hostOpenid) return { ok: false, msg: '投票对象无效' };

      // 只记票（可改票）；是否结算由房主点「公布本轮结果」决定，不再自动出结果
      await rooms.doc(event.roomId).update({ data: { ['votes.' + OPENID]: event.target } });
      return { ok: true };
    }

    // ── 卧底：房主公布本轮结果（结算出局；顺带判胜负；未分则进下一轮等待再次开票）──
    if (action === 'spyReveal') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room) return { ok: false, msg: '房间不存在' };
      if (room.gameType !== 'spy') return { ok: false, msg: '不是卧底局' };
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有房主可以公布结果' };
      if (room.status !== 'playing') return { ok: false, msg: '当前不在游戏中' };
      if (!room.voting) return { ok: false, msg: '本轮还没开启投票' };

      const votes = room.votes || {};
      const alive = spyPlayersOf(room).filter((p) => !p.out);
      const voters = alive.filter((p) => !p.bot);   // 机器人不投票，但仍可被投
      if (!voters.every((p) => votes[p.openid])) return { ok: false, msg: '还有人没投票，等投满再公布' };

      // ── 结算本轮：最高票出局，平票无人出局 ──
      const tally = {};
      voters.forEach((p) => { const t = votes[p.openid]; tally[t] = (tally[t] || 0) + 1; });
      let outId = null, max = 0, tie = false;
      Object.keys(tally).forEach((id) => {
        if (tally[id] > max) { max = tally[id]; outId = id; tie = false; }
        else if (tally[id] === max) tie = true;
      });
      const sec = await secrets.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!sec) return { ok: false, msg: '本局数据异常' };
      const spies = sec.spies || [];
      const outP = tie ? null : (room.players || []).find((p) => p.openid === outId);
      const players = tie
        ? room.players
        : room.players.map((p) => (p.openid === outId ? { ...p, out: true } : p));
      const aliveAfter = spyPlayersOf({ ...room, players }).filter((p) => !p.out);
      const aliveSpies = aliveAfter.filter((p) => spies.includes(p.openid)).length;
      const aliveCivil = aliveAfter.length - aliveSpies;
      const lastVote = {
        round: room.round || 1,
        tie: !!tie,
        outNick: outP ? outP.nick : '',
        wasSpy: outP ? spies.includes(outId) : false,
        // 谁投了谁：公布后全场可见（投票过程中不公开，免得跟票）
        ballots: voters.map((p) => ({ from: p.nick, to: ((room.players || []).find((q) => q.openid === votes[p.openid]) || {}).nick || '' })),
      };
      let data;
      if (aliveSpies === 0) {
        data = { players, votes: _.set({}), lastVote, voting: false, status: 'finished',
          reveal: { civilWord: sec.civilWord, spyWord: sec.spyWord, spies, winner: 'civil' } };
      } else if (aliveSpies >= aliveCivil) {
        data = { players, votes: _.set({}), lastVote, voting: false, status: 'finished',
          reveal: { civilWord: sec.civilWord, spyWord: sec.spyWord, spies, winner: 'spy' } };
      } else {
        // 未分胜负：进下一轮，关闭投票（等房主再点「开启投票」）
        data = { players, votes: _.set({}), lastVote, voting: false, round: (room.round || 1) + 1 };
      }
      data.voteLog = _.push(lastVote);   // 每一轮都留底（lastVote 只是最近一轮），玩家点开能翻每一轮谁投了谁
      await rooms.where({ _id: event.roomId, round: room.round, status: 'playing' }).update({ data });
      return { ok: true };
    }

    // ── 测试用：清空所有房间与对局秘密数据（正式上线前删除本动作）──
    if (action === 'purgeRooms') {
      const r1 = await rooms.where({ _id: _.exists(true) }).remove();
      const r2 = await secrets.where({ _id: _.exists(true) }).remove().catch(() => ({ stats: { removed: 0 } }));
      return { ok: true, rooms: (r1.stats && r1.stats.removed) || 0, secrets: (r2.stats && r2.stats.removed) || 0 };
    }

    // ── 主持人结束游戏，解散房间 ──
    if (action === 'dissolve') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data).catch(() => null);
      if (!room) return { ok: true };
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有主持人可以结束游戏' };
      await removeRoom(event.roomId);
      return { ok: true, dissolved: true };
    }

    // ── 重置房间，再来一局 ──
    if (action === 'reset') {
      const room = await rooms.doc(event.roomId).get().then((r) => r.data);
      if (room.hostOpenid !== OPENID) return { ok: false, msg: '只有房主可以重开' };
      // 派对局重开（卧底/狼人杀）：清准备/出局状态，删上局的秘密数据。
      // 机器人是上一局退出者的占位，人早就走了：下一局直接剔除，否则他永远不点准备，房主开不了局
      if (room.gameType === 'spy' || room.gameType === 'wolf') {
        const players = room.players.filter((p) => !p.bot)
          .map((p) => ({ ...p, ready: false, out: false, deadRole: '', spectator: !!p.spectator && !p.lateJoin, lateJoin: false }));
        await rooms.doc(event.roomId).update({
          data: { players, status: 'waiting', round: 0, reveal: _.remove(), announce: _.remove(), publicLog: _.remove(), nightVer: _.remove(), votes: _.set({}), voting: false, lastVote: _.remove(), voteLog: _.remove() },
        });
        await secrets.doc(event.roomId).remove().catch(() => {});
        return { ok: true };
      }
      // 再来一局：清空发牌；开局后才进来的吃瓜群众转为正常等待玩家，主动旁观的继续旁观；
      // 上一局退出者的机器人占位一并剔除
      const players = room.players.filter((p) => !p.bot)
        .map((p) => ({ ...p, charId: '', spectator: !!p.spectator && !p.lateJoin, lateJoin: false }));
      await rooms.doc(event.roomId).update({
        data: { players, status: 'waiting', actIndex: 0, votes: _.set({}), npcChars: [], searches: _.set({}) },
      });
      return { ok: true };
    }

    return { ok: false, msg: '未知操作: ' + action };
  } catch (e) {
    return { ok: false, msg: '服务异常: ' + (e && e.message ? e.message : e) };
  }
};
