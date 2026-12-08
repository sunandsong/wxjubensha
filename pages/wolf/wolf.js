// 狼人杀 · 无上帝自动主持：创建/加入 → 全员准备 → 云端发身份入夜 →
// 夜晚各角色在 App 里行动（云端收齐自动天亮）→ 白天回群里讨论、口头投票后房主点人出局 → 循环至分胜负
const app = getApp();
const IMGCACHE = require('../../utils/imgCache.js');

// 牌面素材（云存储 games/）：图腾卡背 + 四张木刻角色牌
const GBASE = 'https://7265-renshengqingdan-d9fc03opf3bac6ba-1478597699.tcb.qcloud.la/jbs/games';
const BACK_FID = GBASE + '/wolf_back.jpg';
const HERO_FID = GBASE + '/wolf_hero.png';  // 大厅顶部立绘（与卧底大厅一致）
const BGN_FID = GBASE + '/wolf_bg_n.jpg';   // 松林夜(萤火虫满月)
const BGD_FID = GBASE + '/wolf_bg_d.jpg';   // 同一片松林的清晨
const ROLE_FIDS = {
  wolf: GBASE + '/wolf_r3_wolf.jpg',
  seer: GBASE + '/wolf_r3_seer.jpg',
  witch: GBASE + '/wolf_r3_witch.jpg',
  villager: GBASE + '/wolf_r3_villager.jpg',
};

const ROLE_NAMES = { wolf: '狼人 🐺', seer: '预言家 🔮', witch: '女巫 🧪', villager: '平民 🧑‍🌾', god: '上帝 👁️' };
// 白天轮流发言时，按自己的身份给一句发言提示（只有自己看得到）
const SPEAK_TIPS = {
  villager: '你没有技能，但也没什么好藏的：大方表明自己是好人，认真听谁的说法前后矛盾、谁在带节奏',
  wolf: '没人知道你是狼：装成好人发言，也可以冒充预言家「悍跳」；别太明显地护着狼队友',
  seer: '只有你知道验人结果：可以跳出来报验人、带好人投票（但会被狼盯上），也可以先藏一轮',
  witch: '没人知道你是女巫，药还剩几瓶也只有你知道：一般先藏着，关键时刻再跳出来作证',
};
const ROLE_TEXT = { wolf: '狼人', seer: '预言家', witch: '女巫', villager: '平民', god: '上帝' };   // 牌面用纯文字

Page({
  data: {
    mode: 'lobby',      // lobby=大厅 | room=已在房间
    showJoin: false, joinInput: '', joinSpec: false,   // joinSpec：加入弹框里勾了「只旁观」
    resumeId: '', resumeCode: '',   // 有未退出的房间时，大厅显示回去横幅
    roomId: '', roomCode: '', openid: '',
    // 房间态（来自 watch）
    status: 'waiting', round: 0, players: [],
    isHost: false, myReady: false, readyCount: 0, needReady: 0, canStart: false,
    myOut: false,
    iAmSpectator: false, spectators: [],   // 旁观者：不发身份、不投票，上帝视角
    emptyKillWhy: '狼人玩家都已退出，由托管代打，托管不会动刀',   // 昨夜空刀的解释（上帝/旁观者在 _fetchGod 里换成带昵称的）
    roleTexts: ROLE_TEXT,   // 玩家列表：死人头像上的身份文字
    lastNight: null,    // 上帝/旁观者：天亮后看昨夜实况 { kill, saved, poison, seerTarget, seerIsWolf, deaths }
    godRoles: {},       // 上帝/旁观者头像上的身份 { openid: { role: 'wolf', name: '狼人' } }
    // 我的身份
    role: '', roleName: '', matesText: '', mateMap: {},   // mateMap：狼队友 { openid: true }，选刀时提示别刀自己人
    peeking: false, peekOpen: false, peekShow: false, peekStyle: '',
    // 夜晚态（wolfNightState，按角色裁剪）
    night: null, pickPoison: false,
    // 展示
    announceText: '', actTip: '', myTarget: '',
    reveal: null, winnerText: '', lastDeaths: [],
    god: null,          // 夜晚匿名进度(不含身份)
    killCountdown: 0, myTargetNick: '', wolfSplit: false, wolfMateWarn: '', mateActs: [],   // mateActs：队友刚选/改的刀，顶部弹 3 秒   // 双狼定刀倒计时 / 我选的目标昵称
    seerLog: [],        // 预言家查验记录(本地持久,天亮后仍可回看)
    seerMap: {},        // 预言家：{ openid: isWolf }，投票时给验过的人打标
    dayVotedMap: {},
    dayVoting: false,   // 白天：上帝开启投票后才能投
    speakTips: SPEAK_TIPS,
    myWill: false,      // 轮到我发表遗言（玩家视角）
    dayDone: false, dayOut: null,   // 白天已公布结果 / 放逐公告 { nick, roleName }
    lastDay: null,      // 玩家夜里看：白天谁被放逐 { nick }（不带身份）
    roomGone: false,    // 结束后房主已解散：玩家停在结果页，自己点退出
    fx: null,           // 出局动画 { kind: kill/save/poison/out/peace, label, name, desc, avatar, me, parts }
    dayTally: {}, myDayVote: '', dayVoted: 0, aliveVoters: 0,   // 白天投票:得票/我投的/已投人数
    scriptLines: [],    // 主持词按行 { t, hl }，hl=遗言行高亮
    hostScript: '',     // 上帝阶段卡直接展示的主持词全文(点复制即发群)
    showVote: false, voteTargets: [],   // 上帝点玩家头像：白天可手动指定出局（平票时备用；平时用「宣布天黑」按票）
    showPick: false, pickMode: '', pickTitle: '',   // 夜晚选人弹框(狼刀/验人/毒人)
    showLog: false, gameLog: [],   // 对局记录弹框
    backUrl: '', roleImg: '', heroUrl: '',   // 牌背 / 我的角色牌面 / 大厅立绘
    bgN: '', bgD: '',           // 昼夜森林底图(随局势交叉淡入)
    starting: false,
  },

  // 上帝白天点玩家头像：手动指定出局（平票时备用；平时用「宣布天黑」按票统计）
  // 注意：此方法曾被误放进 data{} 导致点头像无响应，必须保持在 Page 顶层
  onPlayerTap(e) {
    if (!this.data.isHost || this.data.status !== 'day' || this.data.dayDone) return;
    const d = e.currentTarget.dataset;
    if (d.out) return wx.showToast({ title: 'TA 已出局', icon: 'none' });
    this._confirmAct(`直接让「${d.nick}」出局？（一般用「公布投票结果」按票统计）`, 'wolfDayOut', { target: d.openid, stay: true }, '执行中');
  },

  watcher: null,

  async onLoad(query) {
    this.setData({ isDev: !!(app.testEnabled && app.testEnabled()) });
    this._resolveImgs();
    try { this.setData({ openid: await app.ensureLogin() }); } catch (e) {}
    if (query && query.joinCode) return this._join(query.joinCode);
    // 已在某个房间（没点退出）→ 直接回房间（想换房要先退出）
    const s = app.getWolfSession();
    if (s && s.roomId) return this._enterRoom(s.roomId, s.roomCode);
  },

  resumeRoom() { if (this.data.resumeId) this._enterRoom(this.data.resumeId, this.data.resumeCode); },

  onShow() {
    if (this.data.mode === 'room' && this.data.roomId) {
      this._refresh();
      this._startWatch();
    }
  },
  onHide() { this._closeWatch(); this._clearWolfTimer(); },
  onUnload() { this._closeWatch(); clearTimeout(this._mateActTimer); clearTimeout(this._fxTimer); },

  // ── 大厅 ──
  // 牌面素材：本地缓存优先
  _resolveImgs() {
    IMGCACHE.resolve([BACK_FID, BGN_FID, BGD_FID, HERO_FID], (m) => {
      const d = {};
      if (m[BACK_FID] && m[BACK_FID] !== this.data.backUrl) d.backUrl = m[BACK_FID];
      if (m[HERO_FID] && m[HERO_FID] !== this.data.heroUrl) d.heroUrl = m[HERO_FID];
      if (m[BGN_FID] && m[BGN_FID] !== this.data.bgN) d.bgN = m[BGN_FID];
      if (m[BGD_FID] && m[BGD_FID] !== this.data.bgD) d.bgD = m[BGD_FID];
      if (Object.keys(d).length) this.setData(d);
    });
  },
  onHeroErr() { IMGCACHE.invalidate(HERO_FID); this.setData({ heroUrl: this.data.heroUrl !== HERO_FID ? HERO_FID : '' }); },
  _resolveRoleImg(role) {
    const fid = ROLE_FIDS[role];
    if (!fid) return this.setData({ roleImg: '' });
    IMGCACHE.resolve([fid], (m) => { if (m[fid]) this.setData({ roleImg: m[fid] }); });
  },


  // 不再弹框要名字：有昵称直接用；没有就发个代号并记住（资料页随时可改）
  _getNick() {
    let nick = wx.getStorageSync('nick');
    if (!nick) {
      nick = '玩家' + Math.floor(10 + Math.random() * 90);
      wx.setStorageSync('nick', nick);
    }
    return Promise.resolve(nick);
  },

  async createRoom() {
    if (app.blockIfInRoom()) return;
    if (!(await app.requireNick('建房'))) return;   // 默认昵称不许建房，先改名
    const nick = await this._getNick();
    let res;
    try {
      res = await app.runOnce('wolfCreate', () => app.callGame({
        action: 'create', gameType: 'wolf',
        nick, avatar: wx.getStorageSync('avatar') || '',
      }), '创建中');
    } catch (e) { return wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
    const r = res && res.result;
    if (!r || !r.ok) return wx.showToast({ title: (r && r.msg) || '创建失败', icon: 'none' });
    app.track('room_create', { game: 'wolf' });
    this._enterRoom(r.roomId, r.roomCode);
  },

  showJoinModal() { this.setData({ showJoin: true, joinInput: '', joinSpec: false }); },
  toggleJoinSpec() { this.setData({ joinSpec: !this.data.joinSpec }); },
  hideJoinModal() { this.setData({ showJoin: false }); },
  onJoinInput(e) {
    const v = e.detail.value.replace(/\D/g, '').slice(0, 4);
    this.setData({ joinInput: v });
    if (v.length === 4) {
      this.setData({ showJoin: false });
      this._join(v, this.data.joinSpec);
    }
  },

  async _join(code, spectator) {
    if (app.blockIfInRoom()) return;
    const nick = await this._getNick();
    let res;
    try {
      res = await app.runOnce('wolfJoin', () => app.callGame({
        action: 'join', roomCode: String(code), spectator: !!spectator,
        nick, avatar: wx.getStorageSync('avatar') || '',
      }), '进入中');
    } catch (e) { return wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
    const r = res && res.result;
    if (!r || !r.ok) return wx.showToast({ title: (r && r.msg) || '加入失败', icon: 'none' });
    app.track('room_join', { game: 'wolf', spectator: spectator ? 1 : 0 });
    if (r.gameType !== 'wolf') return wx.showToast({ title: '这不是狼人杀房间，请从对应游戏页进入', icon: 'none' });
    this._enterRoom(r.roomId, r.roomCode);
  },

  // ── 房间 ──
  _enterRoom(roomId, roomCode) {
    app.saveWolfSession({ roomId, roomCode });
    app.globalData.roomAutoResumed = true;   // 已在房间里，后退回大厅不要再弹回来
    this._nightVer = -1;
    this.setData({ mode: 'room', roomId, roomCode, role: '', roleName: '', matesText: '', mateMap: {}, night: null, reveal: null, roomGone: false });
    this._refresh();
    this._startWatch();
  },

  async _refresh() {
    try {
      this._render(await app.getRoom(this.data.roomId));
    } catch (e) {}
  },

  _startWatch() {
    if (this.watcher) return;
    this.watcher = app.watchRoom(this.data.roomId, {
      onChange: (snap) => this._render(snap.docs && snap.docs[0]),
    });
  },
  _closeWatch() {
    if (this.watcher) {
      try { this.watcher.close(); } catch (e) {}
      this.watcher = null;
    }
  },

  _backToLobby(toast) {
    app.clearWolfSession();
    this._closeWatch();
    this.setData({ mode: 'lobby', roomId: '', role: '', roleName: '', matesText: '', mateMap: {}, night: null, reveal: null, peeking: false, pickPoison: false, roomGone: false, status: 'waiting' });
    if (toast) wx.showToast({ title: toast, icon: 'none' });
  },
  // 房主已解散、玩家看完结果点「退出」
  exitGone() { this._backToLobby(); },

  _render(room) {
    // 结束后房主解散：玩家先停在结果页看完，自己点「退出」再回大厅
    if (!room && this.data.mode === 'room' && this.data.status === 'finished' && !this.data.isHost) {
      this._closeWatch();
      app.clearWolfSession();
      if (!this.data.roomGone) this.setData({ roomGone: true });
      return;
    }
    if (!room) return this._backToLobby('房间已解散');
    // 身份还没就绪就渲染，会误判 isHost/被踢出逻辑——先补登录再渲染
    if (!this.data.openid) {
      app.ensureLogin().then((oid) => { this.setData({ openid: oid }); this._refresh(); }).catch(() => {});
      return;
    }
    const me = (room.players || []).find((p) => p.openid === this.data.openid);
    if (this.data.openid && !me) return this._backToLobby('你不在这个房间里');
    // 乐观准备的意图锁：云端已一致就解锁；未到期且不一致时，用本地意图覆盖（防旧快照闪动）
    const pr = this._pendingReady;
    if (pr) {
      if ((me && !!me.ready === pr.want) || Date.now() > pr.until) this._pendingReady = null;
      else if (me) me.ready = pr.want;
    }
    // 旁观者单独一排，不占玩家位、不发身份、不投票
    const seated = (room.players || []).filter((p) => !p.spectator);
    const spectators = (room.players || []).filter((p) => p.spectator);
    const iAmSpectator = !!(me && me.spectator);
    const others = seated.filter((p) => p.openid !== room.hostOpenid);
    const readyCount = others.filter((p) => p.ready).length;
    const players = seated.map((p) => ({ ...p, isHost: p.openid === room.hostOpenid }));
    const a = room.announce;
    let announceText = '';
    let lastDeaths = [];
    if (a && a.type === 'dawn') {
      announceText = '☀️ 天亮请睁眼——' + (a.peace ? '昨夜是平安夜，无人倒牌' : `昨夜倒牌的是 ${(a.deaths || []).join('、')}`);
      lastDeaths = a.peace ? [] : (a.deaths || []);
    } else if (a && a.type === 'tie') {
      announceText = `🤝 平票（${(a.tied || []).join('、')}），无人出局`;
    } else if (a && a.type === 'out') {
      announceText = `🪦 ${a.nick} 被放逐出村`;   // 死了也不公开身份（主持词会发到群里）
      lastDeaths = a.nick ? [a.nick] : [];
    }
    // 玩家看公开记录（倒牌/放逐，房间文档里实时推）；上帝/旁观者看完整记录，在 _fetchGod 里拿
    if (!iAmSpectator && room.hostOpenid !== this.data.openid) {
      this.setData({ gameLog: (room.publicLog || []).map((x) => (x.type === 'dawn'
        ? { type: 'night', round: x.round, pub: true, full: x.kill !== undefined, kill: x.kill || '', saved: x.saved || '', poison: x.poison || '', seerChecked: !!x.seerChecked, deaths: x.peace ? [] : (x.deaths || []) }
        : { type: 'day', round: x.round, out: x.nick, role: '' })) });   // 玩家看不到出局者身份
      // 天亮后：玩家看昨夜公开实况（被刀/被救/被毒/预言家验没验）；
      // 老云函数结算的夜晚没这些字段 → 只显示倒牌（full=false）
      const ln = room.status === 'day' && a && a.type === 'dawn'
        ? { full: a.kill !== undefined, kill: a.kill || '', saved: a.saved || '', poison: a.poison || '', seerChecked: !!a.seerChecked, deaths: a.peace ? [] : (a.deaths || []) }
        : null;
      // 天黑后：玩家看白天发生了什么（谁被放逐、身份）
      const ld = room.status === 'night' && a && (a.type === 'out' || a.type === 'tie')
        ? { nick: a.type === 'out' ? (a.nick || '') : '', tied: a.type === 'tie' ? (a.tied || []).join('、') : '' } : null;
      // 轮到自己发表遗言（白天被放逐 / 昨夜倒牌）：提示身份只有自己知道，出局不公开身份
      const meNick = me ? me.nick : '';
      const myWill = !!(me && me.out && meNick) && room.status === 'day' && (room.dayDone
        ? !!(room.dayOut && room.dayOut.nick === meNick)
        : !!(ln && ln.deaths.indexOf(meNick) >= 0));
      this.setData({ lastNight: ln, lastDay: ld, myWill });
    }
    const rv = room.reveal || null;
    const dayBallots = room.dayBallots || {};
    const alivePs = others.filter((p) => !p.out);
    const aliveSet = {};
    alivePs.forEach((p) => { aliveSet[p.openid] = 1; });
    // 只算「本轮 + 存活玩家投给存活目标」的有效票,上一轮旧票/出局者票不计
    const curRound = room.round || 0;
    const valid = (v) => v && v.r === curRound && v.t && aliveSet[v.t];
    const dayTally = {};
    const dayVotedMap = {};   // 谁已经投了（玩家列表头像左上角打 ✓）
    let dayVoted = 0;
    Object.keys(dayBallots).forEach((voter) => {
      const v = dayBallots[voter];
      if (aliveSet[voter] && valid(v)) { dayTally[v.t] = (dayTally[v.t] || 0) + 1; dayVoted += 1; dayVotedMap[voter] = true; }
    });
    const mv = dayBallots[this.data.openid];
    const myVote = (aliveSet[this.data.openid] && valid(mv)) ? mv.t : '';
    this.setData({
      dayTally,
      dayVotedMap,
      dayVoting: room.dayVoting !== false,   // 白天是否已开启投票（老房间没这字段按已开启）
      dayDone: room.status === 'day' && room.dayDone === true,   // 白天已公布投票结果（等上帝宣布天黑）
      dayOut: room.status === 'day' && room.dayDone ? (room.dayOut || null) : null,
      voteTargets: alivePs.filter((p) => p.openid !== this.data.openid),
      myDayVote: myVote,
      dayVoted,
      aliveVoters: alivePs.length,
      status: room.status || 'waiting',
      round: room.round || 0,
      players,
      spectators,
      iAmSpectator,
      emptySlots: Array.from({ length: Math.max(0, 6 - others.length) }, (v, i) => i),
      isHost: room.hostOpenid === this.data.openid,
      myReady: !!(me && me.ready),
      myOut: !!(me && me.out),
      meNick: me ? me.nick : '',
      meAvatar: me ? (me.avatar || '') : '',
      readyCount,
      needReady: others.length,
      canStart: others.length >= 6 && readyCount === others.length,   // 上帝不算人数
      announceText,
      lastDeaths,
      reveal: rv,
      winnerText: rv ? (rv.winner === 'wolf' ? '狼人阵营获胜 🐺' : rv.winner === 'good' ? '好人阵营获胜 🎉' : '本局提前结束，身份公开') : '',
    });
    if (room.status !== 'day' && this.data.showVote) this.setData({ showVote: false });
    // 回到等待（再来一局）：清掉上一局身份
    // 换了一局（gameId 变了）也要清：轮询可能错过 waiting，旧身份就会留到下一局（同卧底）
    const newGame = room.gameId !== this._gameId;
    this._gameId = room.gameId;
    if (newGame) this._nightVer = -1;   // 新一局第一夜一定要拉一次夜晚视角
    if ((room.status === 'waiting' || newGame) && (this.data.role || this.data.god)) {
      this.setData({ role: '', roleName: '', matesText: '', mateMap: {}, night: null, reveal: null, peeking: false, pickPoison: false, god: null, godRoles: {}, lastNight: null, seerLog: [], seerMap: {} });
      this._godKey = '';
    }
    // 游戏中还没拿到身份 → 拉一次（旁观者没有身份）
    if (!iAmSpectator && room.status !== 'waiting' && room.status !== 'finished' && !this.data.role) this._fetchRole();
    // 夜晚数据有更新（nightVer 变化）→ 重新拉角色视角
    const nv = room.nightVer || 0;
    if (room.status === 'night') {
      if (nv !== this._nightVer) { this._nightVer = nv; if (!iAmSpectator) this._fetchNight(); }
    } else {
      this._nightVer = nv;
      if (this.data.night) this.setData({ night: null, pickPoison: false });
      this._clearWolfTimer();
    }
    // 上帝面板（上帝 + 旁观者）：开局后随状态/夜晚版本刷新
    if ((room.hostOpenid === this.data.openid || iAmSpectator) && room.status !== 'waiting') {
      const gk = room.status + ':' + nv;
      if (gk !== this._godKey) { this._godKey = gk; this._fetchGod(); }
    }
    this._maybeVotePop(room);
    this._maybeFx(room);
    this._deriveTips();
  },

  // 上帝开启投票 → 活着的玩家自动弹出投票框（每天只弹一次；进页面时已开启但没投的也弹）
  _maybeVotePop(room) {
    if (room.status !== 'day' || room.dayVoting !== true) return;
    const key = `${room.gameId}:${room.round}`;
    if (this._votePopKey === key) return;
    this._votePopKey = key;
    const d = this.data;
    if (d.isHost || d.iAmSpectator || d.myOut || d.myDayVote) return;
    this.setData({ showVote: true, voteAuto: true });
    wx.vibrateShort && wx.vibrateShort({ type: 'medium' });
  },
  // 上帝：大家发言完，开启投票
  wolfVoteOpen() {
    this._confirmAct('大家都发言完了？开启投票后玩家就可以投票了。', 'wolfVoteOpen', {}, '开启中');
  },

  // ── 出局动画：天亮（被刀/被救/被毒/平安夜）、白天放逐，所有人都弹 ──
  // 每条公告每个身份只播一次（本地记住看过的 key）
  _maybeFx(room) {
    // 白天公布结果后（还没天黑）播放逐动画：用 dayOut；入夜后同一条会挂到 announce 上，key 一样不会重播
    const a = room.status === 'day' && room.dayDone && room.dayOut ? room.dayOut : room.announce;
    // 只在公告还「当前有效」时播：天亮公告配白天、放逐公告配黑夜（结束页也播最后那条）
    const live = a && ((a.type === 'dawn' && (room.status === 'day' || room.status === 'finished'))
      || (a.type === 'out' && (room.status === 'night' || room.status === 'finished' || (room.status === 'day' && room.dayDone))));
    const key = live ? `${room.roomId || this.data.roomId}:${room.gameId}:${a.round}:${a.type}` : '';
    if (!key || key === this._fxKey) return;
    // 每个身份记住自己看过的最后一条：重进页面 / 切换身份进来，没看过的照样补播，看过的不重播
    const sk = 'wolfFxSeen:' + (this.data.openid || '');
    if (wx.getStorageSync(sk) === key) { this._fxKey = key; return; }
    this._fxKey = key;
    wx.setStorageSync(sk, key);
    const ps = room.players || [];
    const myNick = (ps.find((p) => p.openid === this.data.openid) || {}).nick || '';
    const mk = (kind, nick, label, desc) => {
      const p = ps.find((x) => x.nick === nick) || {};
      const me = !!nick && nick === myNick;
      return { kind, label, name: me ? '你' : nick, desc, avatar: p.avatar || '', initial: (nick || '?')[0], me };
    };
    const steps = [];
    if (a.type === 'out') {
      // 身份只给上帝/旁观者和被放逐的本人看
      const seeRole = a.nick === myNick || room.hostOpenid === this.data.openid || this.data.iAmSpectator;
      steps.push(mk('out', a.nick, '放 逐 出 局', seeRole && a.roleName ? `身份：${a.roleName}` : '被投票放逐出村'));
    } else if (a.kill !== undefined) {
      if (a.kill) steps.push(mk('kill', a.kill, '昨 夜 遇 袭', a.saved ? '被狼人刀了……' : '被狼人刀了'));
      if (a.saved) steps.push(mk('save', a.saved, '女 巫 解 药', '被救回来了'));
      if (a.poison) steps.push(mk('poison', a.poison, '女 巫 毒 药', '中毒身亡'));
    } else {
      // 老云函数的公告只有倒牌名单
      (a.deaths || []).forEach((n) => steps.push(mk('kill', n, '昨 夜 倒 牌', '倒在了昨夜')));
    }
    if (a.type === 'dawn' && !steps.length) steps.push({ kind: 'peace', label: '天 亮 了', name: '平安夜', desc: '昨夜无人倒牌', me: false });
    if (steps.some((x) => x.me)) wx.vibrateShort && wx.vibrateShort({ type: 'heavy' });
    this._playFx(steps);
  },
  _playFx(steps) {
    this._fxSteps = steps;
    this._fxIdx = -1;
    this._fxNext();
  },
  // 粒子：每次随机一组位置/大小/延迟，靠内联样式驱动
  _fxParticles(kind) {
    const n = kind === 'peace' ? 26 : kind === 'kill' ? 14 : 20;
    return Array.from({ length: n }, (v, i) => ({
      i,
      x: Math.round(Math.random() * 100),
      y: Math.round(Math.random() * 100),
      s: (kind === 'peace' ? 3 : 5) + Math.round(Math.random() * (kind === 'poison' ? 18 : 9)),
      d: (Math.random() * 1.6).toFixed(2),
      t: (1.6 + Math.random() * 1.8).toFixed(2),
    }));
  },
  _fxNext() {
    clearTimeout(this._fxTimer);
    this._fxIdx += 1;
    const st = (this._fxSteps || [])[this._fxIdx];
    if (!st) { this._fxSteps = null; return this.setData({ fx: null }); }
    // 先清空再设，保证同类动画也能从头播
    this.setData({ fx: null }, () => this.setData({ fx: { ...st, id: Date.now(), parts: this._fxParticles(st.kind) } }));
    this._fxTimer = setTimeout(() => this._fxNext(), st.me ? 3400 : 2800);
  },
  tapFx() { this._fxNext(); },
  // 测试开关打开时：演示全部出局动画
  demoFx() {
    const ps = (this.data.players || []).filter((p) => !p.isHost);
    const pick = (i) => ps[i % Math.max(ps.length, 1)] || { nick: '玩家' + 'BCDE'[i % 4], avatar: '' };
    const mk = (kind, p, label, desc, me) => ({ kind, label, name: me ? '你' : p.nick, desc, avatar: p.avatar || '', initial: (p.nick || '?')[0], me: !!me });
    this._playFx([
      mk('kill', pick(1), '昨 夜 遇 袭', '被狼人刀了……'),
      mk('save', pick(1), '女 巫 解 药', '被救回来了'),
      mk('poison', pick(2), '女 巫 毒 药', '中毒身亡'),
      mk('out', pick(3), '放 逐 出 局', '被投票放逐出村'),
      mk('kill', pick(0), '昨 夜 遇 袭', '被狼人刀了', true),
      { kind: 'peace', label: '天 亮 了', name: '平安夜', desc: '昨夜无人倒牌', me: false },
    ]);
  },

  async _fetchGod() {
    if (this._fetchingGod) return;
    this._fetchingGod = true;
    try {
      const res = await app.callGame({ action: 'wolfGod', roomId: this.data.roomId });
      const r = res && res.result;
      if (r && r.ok) {
        const godRoles = {};
        (r.roles || []).forEach((x) => { godRoles[x.openid] = { role: x.role, name: x.roleName }; });
        // 天亮后主持台展示「昨夜实况」：取本轮的夜晚记录
        const ln0 = this.data.status === 'day' ? (r.history || []).filter((h) => h.type === 'night' && h.round === this.data.round).pop() : null;
        const lastNight = ln0 ? { ...ln0, full: true } : null;
        // 空刀原因（上帝/旁观者）：活着的狼都是托管
        const botWolves = (this.data.players || []).filter((p) => p.bot && !p.out && godRoles[p.openid] && godRoles[p.openid].role === 'wolf').map((p) => p.nick);
        const emptyKillWhy = botWolves.length
          ? `活着的狼（${botWolves.join('、')}）都已退出，由托管代打，托管不会动刀`
          : '活着的狼都已退出，由托管代打，托管不会动刀';
        this.setData({ god: r, gameLog: r.history || [], godRoles, lastNight, emptyKillWhy });
      }
    } catch (e) {}
    this._fetchingGod = false;
    this._deriveTips();
  },

  // 顶部操作提示 + 我已选目标的高亮
  _deriveTips() {
    const { status, role, night, isHost, myOut, iAmSpectator } = this.data;
    let actTip = '';
    if (status === 'night' && !myOut && night) {
      if (role === 'wolf' && !night.done) actTip = '🐺 狼人请睁眼——选择今晚要刀的人';
      else if (role === 'seer' && !night.done) actTip = '🔮 预言家请睁眼——查验一名玩家';
    } else if (status === 'night' && (isHost || iAmSpectator)) {
      const g = this.data.god;
      actTip = g && g.night
        ? `🌙 狼人${g.night.wolfDone ? '✓' : '…'} 预言家${g.night.seerDone ? '✓' : '…'} 女巫${g.night.witchDone ? '✓' : '…'}（都行动后点「宣布天亮」）`
        : '🌙 天黑请闭眼，等待各角色行动…';
    } else if (status === 'day' && isHost) {
      actTip = '🗳 大家投票中（' + (this.data.dayVoted || 0) + ' 人已投）· 讨论完点「宣布天黑」统计';
    }
    let myVote = (role === 'wolf' && night && night.myVote) || '';
    // 乐观选中锁：服务端数据还没追上"我刚选的目标"之前,不回退成旧值(消除闪回)
    if (this._pendingTarget) {
      if (myVote === this._pendingTarget) this._pendingTarget = null;   // 已确认
      else myVote = this._pendingTarget;                                 // 未确认,保持新目标
    }
    // 狼队都选了但目标不一致 → 提示（到点以最后改选的为准）
    const wv = (role === 'wolf' && night && !night.done && night.allVoted && night.votes) || [];
    const wolfSplit = new Set(wv.map((v) => v.target)).size > 1;
    if (wolfSplit !== this.data.wolfSplit) this.setData({ wolfSplit });
    // 狼频道里有人选的是狼（队友或我自己）→ 提示「刀的是自己人」
    const wolfNicks = new Set((this.data.players || []).filter((p) => this.data.mateMap[p.openid] || p.openid === this.data.openid).map((p) => p.nick));
    const mateHits = (role === 'wolf' && night && !night.done && night.votes || [])
      .filter((v) => v.target && wolfNicks.has(v.target)).map((v) => `${v.nick} 选的「${v.target}」是狼队友`);
    const wolfMateWarn = mateHits.join('；');
    if (wolfMateWarn !== this.data.wolfMateWarn) this.setData({ wolfMateWarn });
    const mp = (this.data.players || []).find((p) => p.openid === myVote);
    // 主持词所有人可见（内容只有流程和已公开的死讯/放逐，不含身份）
    const hostScript = (this.data.status === 'night' || this.data.status === 'day')
      ? this._buildHostScript() : '';
    // 主持词按行渲染：「发表遗言」那行高亮
    const scriptLines = hostScript ? hostScript.split('\n').map((t, i) => ({ i, t, hl: t.indexOf('发表遗言') >= 0 })) : [];
    this.setData({ actTip, myTarget: myVote, myTargetNick: mp ? mp.nick : '', hostScript, scriptLines });
  },

  // 预言家验人记录 + 按 openid 的速查表（投票弹框打标用）；老云函数的记录没有 id，按昵称对回玩家
  _setSeerLog(log) {
    const seerMap = {};
    (log || []).forEach((x) => {
      const id = x.id || ((this.data.players || []).find((p) => p.nick === x.nick) || {}).openid;
      if (id) seerMap[id] = !!x.isWolf;
    });
    this.setData({ seerLog: log, seerMap });
  },

  async _fetchRole() {
    if (this._fetchingRole) return;
    this._fetchingRole = true;
    try {
      const res = await app.callGame({ action: 'wolfRole', roomId: this.data.roomId });
      const r = res && res.result;
      if (r && r.ok) {
        // 狼队友 openid：新云函数直接给 mateIds；旧的只给昵称，按昵称在玩家里对一下
        const mateMap = {};
        if (Array.isArray(r.mateIds)) r.mateIds.forEach((id) => { mateMap[id] = true; });
        else (this.data.players || []).forEach((p) => { if ((r.mates || []).includes(p.nick)) mateMap[p.openid] = true; });
        this.setData({ role: r.role, roleName: ROLE_NAMES[r.role] || r.role, roleText: ROLE_TEXT[r.role] || r.role, matesText: (r.mates || []).join('、'), mateMap });
        if (Array.isArray(r.history) && r.history.length >= (this.data.seerLog || []).length) this._setSeerLog(r.history);
        this._resolveRoleImg(r.role);
      }
    } catch (e) {}
    this._fetchingRole = false;
    this._deriveTips();
  },

  async _fetchNight() {
    if (this._fetchingNight) return;
    this._fetchingNight = true;
    try {
      const res = await app.callGame({ action: 'wolfNightState', roomId: this.data.roomId });
      const r = res && res.result;
      if (r && r.ok && r.phase === 'night') {
        this.setData({ night: r });
        if (r.history && r.history.length >= (this.data.seerLog || []).length) this._setSeerLog(r.history);
      }
    } catch (e) {}
    this._fetchingNight = false;
    this._noticeMateActs();
    this._deriveTips();
    this._maybeWolfTimer();
  },

  // 队友选/改了刀 → 顶部弹「队友 X 刀了「Y」」3 秒。第一次拿到夜晚数据只记底不弹；换一夜重新记
  _noticeMateActs() {
    const n = this.data.night;
    if (this.data.role !== 'wolf' || !n || !n.votes) return;
    const me = (this.data.players || []).find((p) => p.openid === this.data.openid);
    const myNick = me ? me.nick : '';
    const key = (this.data.round || 0) + '';
    const cur = {};
    n.votes.forEach((v) => { cur[v.nick] = v.target || ''; });
    const prev = this._mateVotes;
    this._mateVotes = cur;
    if (!prev || this._mateVotesKey !== key) { this._mateVotesKey = key; return; }
    const acts = n.votes
      .filter((v) => v.nick !== myNick && v.target && prev[v.nick] !== v.target)
      .map((v) => ({ id: Date.now() + v.nick, text: `🐺 队友 ${v.nick} ${prev[v.nick] ? '改刀' : '刀了'}「${v.target}」` }));
    if (!acts.length) return;
    this.setData({ mateActs: acts });
    clearTimeout(this._mateActTimer);
    this._mateActTimer = setTimeout(() => this.setData({ mateActs: [] }), 3000);
  },

  // 狼人选/改目标（可反复改）：点击立即本地高亮,请求后台跑
  async _wolfPick(target) {
    const prev = this.data.myTarget;
    const mp = (this.data.players || []).find((p) => p.openid === target);
    this._pendingTarget = target;   // 锁定,数据追上前不被旧推送覆盖
    this.setData({ myTarget: target, myTargetNick: mp ? mp.nick : '' });   // 乐观更新,秒亮
    this._clearWolfTimer();   // 改了目标先停倒计时,待服务端确认后按 voteSig 重启
    try {
      const res = await app.callGame({ action: 'wolfNightAct', roomId: this.data.roomId, act: 'kill', target });
      const r = res && res.result;
      if (r && !r.ok) {
        this._pendingTarget = null;
        this.setData({ myTarget: prev });   // 失败回滚
        wx.showToast({ title: r.msg || '操作失败', icon: 'none' });
        return false;
      }
      this._fetchNight();
      return true;
    } catch (e) {
      this._pendingTarget = null;
      this.setData({ myTarget: prev });
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
      return false;
    }
  },
  // 只有一匹狼在选：选了就直接定刀，不能再改（先确认一次）
  _soloKill(openid, nick, isMate) {
    wx.showModal({
      title: isMate ? '⚠️ 这是你的狼队友' : '确定刀这个人？',
      content: `${isMate ? `「${nick}」是你的狼队友。` : ''}今晚刀「${nick}」，确定后不能再改。`,
      confirmText: '确定刀', confirmColor: '#e0485f', cancelText: '再想想',
      success: async (r) => {
        if (!r.confirm) return;
        if (await this._wolfPick(openid)) this._killConfirm();
      },
    });
  },

  // 单狼点确认 / 双狼倒计时到点：定刀
  // 主持词正文：夜晚只有各角色行动；白天带昨夜死讯 + 遗言
  _buildHostScript() {
    const deaths = this.data.lastDeaths || [];
    const willLine = deaths.length ? `请 ${deaths.join('、')} 发表遗言。\n` : '';
    if (this.data.status === 'night') {
      // 天黑只提示各角色行动；白天放逐情况、遗言都只在天亮时提示
      return `🐺 狼人请睁眼，一起选定今晚要刀的人\n🔮 预言家请睁眼，查验一名玩家的身份\n🧪 女巫请睁眼，决定是否用解药 / 毒药\n其余村民请闭眼等待，行动完我会宣布天亮`;
    }
    // 白天 announceText 是昨夜死讯（☀️ 天亮请睁眼——…）
    const dawn = (this.data.announceText || '').replace(/^☀️\s*天亮请睁眼——/, '').replace(/^☀️\s*/, '').replace(/^昨夜是?/, '');   // 去掉开头的「昨夜(是)」，免得「昨夜：昨夜是…」
    // 「怎么投票」是主持人的台词：上帝每天都保留（要念/复制发群）；
    // 玩家那边已经有「昨夜发生了什么」卡片就不再显示，否则只在第一天显示
    const howTo = this.data.isHost || this.data.iAmSpectator || (!this.data.lastNight && (this.data.round || 1) <= 1) ? '大家轮流发言，发言完我会开启投票，票最多的将被放逐。' : '';
    // 上帝/旁观者：「昨夜发生了什么」并进主持词，一起复制发群。只写公开信息（预言家只说验没验，不说验了谁）
    // 白天已公布投票结果：追加放逐 + 遗言（不带身份），发表遗言那行会高亮
    const dOut = this.data.dayOut;
    const outLine = dOut && dOut.nick ? `\n投票结果：${dOut.nick} 被放逐出村\n请 ${dOut.nick} 发表遗言。` : '';
    // 公布结果后：只回顾最近一件事（投票结果），昨夜的内容去记录里看
    if (outLine) return `${outLine.slice(1)}\n遗言结束后我会宣布天黑。`;
    const ln = this.data.lastNight;
    if ((this.data.isHost || this.data.iAmSpectator) && ln && ln.full) {
      const lines = [ln.kill ? `🔪 被刀：${ln.kill}${ln.saved ? '（被女巫救了）' : ''}` : '🔪 狼人空刀'];
      if (ln.saved) lines.push(`💊 女巫救了 ${ln.saved}`);
      if (ln.poison) lines.push(`☠️ 女巫毒了 ${ln.poison}`);
      lines.push(ln.seerTarget || ln.seerChecked ? '🔮 预言家已查验了一名玩家的身份' : '🔮 预言家昨夜没有查验');
      lines.push(`🪦 倒牌：${(ln.deaths || []).length ? ln.deaths.join('、') : '平安夜'}`);
      return `昨夜发生了什么：\n${lines.join('\n')}\n${willLine}${howTo}${outLine}`.replace(/\n$/, '');
    }
    return `昨夜：${dawn || '平安夜，无人倒牌'}\n${willLine}${howTo}${outLine}`.replace(/\n$/, '');
  },
  // 复制主持词发群（复制时补回标题,群里粘贴更完整）
  copyHostScript() {
    const round = this.data.round || 1;
    const title = this.data.status === 'night'
      ? `【第 ${round} 夜 · 天黑请闭眼】`
      : `【第 ${round} 天 · 天亮请睁眼】`;
    wx.setClipboardData({
      data: title + '\n' + (this.data.hostScript || this._buildHostScript()),
      success: () => wx.showToast({ title: '已复制，去群里粘贴', icon: 'none' }),
    });
  },

  confirmKill() { this._killConfirm(); },
  // 多狼倒计时中：不等读秒直接定刀。意见不一致时先确认一下（会按「最后改选」定）
  confirmKillNow() {
    if (!this.data.wolfSplit) { this._clearWolfTimer(); return this._killConfirm(); }
    const lead = this.data.night && this.data.night.lead;
    wx.showModal({
      title: '狼队意见还不一致', content: lead ? `现在定刀会刀「${lead}」（以最后改选的为准），确定吗？` : '现在定刀会以最后改选的那一刀为准，确定吗？',
      confirmText: '立即定刀', confirmColor: '#e0485f',
      success: (r) => { if (r.confirm) { this._clearWolfTimer(); this._killConfirm(); } },
    });
  },

  // 白天投票弹框(对齐卧底/剧本杀)
  showVoteSheet() { this.setData({ showVote: true, voteAuto: false }); },
  hideVoteSheet() { this.setData({ showVote: false }); },
  async voteFor(e) {
    const target = e.currentTarget.dataset.openid;
    const prev = this.data.myDayVote;
    this.setData({ myDayVote: target });   // 乐观高亮
    try {
      const res = await app.callGame({ action: 'wolfVote', roomId: this.data.roomId, target });
      const r = res && res.result;
      if (r && !r.ok) { this.setData({ myDayVote: prev }); return wx.showToast({ title: r.msg || '投票失败', icon: 'none' }); }
      this._refresh();
    } catch (e2) { console.error('wolfVote 失败:', e2); this.setData({ myDayVote: prev }); wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
  },

  // ── 夜晚选人弹框(狼刀/验人/毒人共用) ──
  openKillPick() { this.setData({ pickMode: 'kill', pickTitle: '选择今晚要刀的人', showPick: true }); },
  openCheckPick() { this.setData({ pickMode: 'check', pickTitle: '查验谁的身份', showPick: true }); },
  openPoisonPick() { this.setData({ pickMode: 'poison', pickTitle: '对谁使用毒药', showPick: true }); },
  hidePick() { this.setData({ showPick: false }); },
  // 结束后:复制整局战报(身份+过程+结果)发群
  copyReport() {
    const rev = this.data.reveal || {};
    const log = this.data.gameLog || [];
    const lines = ['【狼人杀 · 战报】', this.data.winnerText || ''];
    lines.push('', '—— 最终身份 ——');
    (rev.roles || []).forEach((r) => lines.push(`${r.nick}：${r.roleName}`));
    if (log.length) {
      lines.push('', '—— 对局回顾 ——');
      log.forEach((it) => {
        if (it.type === 'night') {
          const parts = [`第${it.round}夜`, it.kill ? `狼刀「${it.kill}」` : '狼空刀'];
          if (it.seerTarget) parts.push(`预言家验「${it.seerTarget}」→${it.seerIsWolf ? '狼' : '好人'}`);
          if (it.saved) parts.push(`女巫救「${it.saved}」`);
          if (it.poison) parts.push(`女巫毒「${it.poison}」`);
          parts.push(`倒牌：${(it.deaths && it.deaths.length) ? it.deaths.join('、') : '平安夜'}`);
          lines.push(parts.join(' · '));
        } else {
          lines.push(`第${it.round}天：投票放逐「${it.out}」（${it.role}）`);
        }
      });
    }
    wx.setClipboardData({ data: lines.join('\n'), success: () => wx.showToast({ title: '战报已复制，去群里粘贴', icon: 'none' }) });
  },
  showLog() { this.setData({ showLog: true }); },
  hideLog() { this.setData({ showLog: false }); },
  onPick(e) {
    const openid = e.currentTarget.dataset.openid;
    const nick = e.currentTarget.dataset.nick;
    const mode = this.data.pickMode;
    // 毒药不能给今晚被刀的人：列表里照常显示、带提示，点了也只提示不关弹框
    if (mode === 'poison' && this.data.night && openid === this.data.night.killId) {
      return wx.showToast({ title: `${nick} 今晚已经被刀了，不能再毒`, icon: 'none' });
    }
    this.setData({ showPick: false });
    if (mode === 'kill') {
      if ((this.data.night && this.data.night.wolfCount || 1) <= 1) return this._soloKill(openid, nick, !!this.data.mateMap[openid]);
      if (!this.data.mateMap[openid]) return this._wolfPick(openid);
      // 刀的是狼队友：先确认一下，免得手滑
      return wx.showModal({
        title: '⚠️ 这是你的狼队友', content: `「${nick}」是你的狼队友，确定要刀 TA 吗？`,
        confirmText: '确定刀', confirmColor: '#e0485f', cancelText: '再想想',
        success: (r) => { if (r.confirm) this._wolfPick(openid); },
      });
    }
    if (mode === 'check') return this._seerCheck({ openid, nick });
    if (mode === 'poison') return this._confirmAct(`对「${nick}」使用毒药？（毒药只有一瓶）`, 'wolfNightAct', { act: 'poison', target: openid }, '行动中');
  },

  // 上帝：宣布天亮（先本地校验角色是否都行动完,不满足即时提示）
  wolfDawn() {
    const g = this.data.god;
    if (g && g.night) {
      const pend = [];
      if (!g.night.wolfDone) pend.push('狼人');
      if (!g.night.seerDone) pend.push('预言家');
      if (!g.night.witchDone) pend.push('女巫');
      if (pend.length) return wx.showToast({ title: `还有 ${pend.join('、')} 没行动完`, icon: 'none' });
    }
    this._confirmAct('宣布天亮？结算昨夜死讯。', 'wolfForce', {}, '结算中');
  },
  // 上帝：宣布天黑（先本地校验是否全员投完票,不满足即时提示）
  // 上帝：投完票 → 公布结果（得票最高的出局，留在白天发表遗言）
  wolfDayResult() {
    const alive = (this.data.players || []).filter((p) => !p.out && !p.isHost && !p.bot).length;
    const left = alive - (this.data.dayVoted || 0);
    if (left > 0) return wx.showToast({ title: `还有 ${left} 人没投票，等大家投完`, icon: 'none' });
    // 平票：本地先算出来，让上帝选「重投」还是「无人出局·天黑」（服务端也会挡，回 tie）
    const tally = this.data.dayTally || {};
    const max = Math.max(0, ...Object.values(tally));
    const tiedIds = Object.keys(tally).filter((id) => tally[id] === max);
    const aliveCnt = (this.data.players || []).filter((p) => !p.out && !p.isHost).length;
    if (max > 0 && tiedIds.length > 1 && aliveCnt === 2) {   // 只剩 2 人：重投也是平票，直接无人出局
      return this._confirmAct('只剩 2 人，互投平票，重投也一样。无人出局，直接天黑？', 'wolfDayResult', { noOut: true }, '入夜中');
    }
    if (max > 0 && tiedIds.length > 1) return this._tieChoice(tiedIds.map((id) => ((this.data.players || []).find((p) => p.openid === id) || {}).nick || '?'), max);
    this._confirmAct('公布投票结果？得票最高的玩家出局。', 'wolfDayResult', {}, '公布中', null, (r) => r.tie && this._tieChoice(r.tied || [], 0));
  },
  _tieChoice(nicks, votes) {
    wx.showModal({
      title: '平票了',
      content: `${nicks.join('、')}${votes ? ' 各 ' + votes + ' 票' : ' 平票'}。\n可以让平票的人再发言一轮、大家改票后重新公布；也可以无人出局，直接天黑。`,
      confirmText: '无人出局', cancelText: '重投',
      success: (m) => {
        if (m.confirm) this._doAct('wolfDayResult', { noOut: true }, '入夜中');
        else wx.showToast({ title: '请平票的人再发言，大家可以改票', icon: 'none' });
      },
    });
  },
  // 上帝：公布结果、遗言说完 → 宣布天黑
  wolfDusk() {
    this._confirmAct('遗言说完了？宣布天黑进入下一夜。', 'wolfDusk', {}, '入夜中');
  },
  async _killConfirm() {
    try {
      await app.callGame({ action: 'wolfNightAct', roomId: this.data.roomId, act: 'killConfirm' });
      this._refresh();
      this._fetchNight();
    } catch (e) {}
  },

  // 双狼都选定 → 20 秒倒计时,期间改选(voteSig 变化)则重置;到点自动定刀；也可点「立即定刀」不等读秒
  _maybeWolfTimer() {
    const n = this.data.night;
    if (this.data.role !== 'wolf' || !n || n.done || (n.wolfCount || 1) <= 1 || !n.allVoted) {
      return this._clearWolfTimer();
    }
    if (n.voteSig !== this._wolfSig || !this._wolfTimer) {
      this._wolfSig = n.voteSig;
      this._startWolfTimer();
    }
  },
  _startWolfTimer() {
    this._clearWolfTimer();
    let left = 20;
    this.setData({ killCountdown: left });
    this._wolfTimer = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        this._clearWolfTimer();
        this._killConfirm();
      } else {
        this.setData({ killCountdown: left });
      }
    }, 1000);
  },
  _clearWolfTimer() {
    if (this._wolfTimer) { clearInterval(this._wolfTimer); this._wolfTimer = null; }
    this._wolfSig = '';
    if (this.data.killCountdown) this.setData({ killCountdown: 0 });
  },

  // ── 等待阶段 ──
  async toggleReady() {
    // 乐观更新：先让界面立刻变（按钮文案+勾章），云端后台同步，失败回滚
    const want = !this.data.myReady;
    if (want && !(await app.requireNick())) return;   // 默认昵称不许准备，先改名
    this._pendingReady = { want, until: Date.now() + 3000 };   // 3 秒内旧快照不许把我打回去
    this.setData({
      myReady: want,
      players: this.data.players.map((p) => (p.openid === this.data.openid ? { ...p, ready: want } : p)),
    });
    try {
      const res = await app.runOnce('wolfReady', () => app.callGame({ action: 'ready', roomId: this.data.roomId }), '');
      const r = res && res.result;
      if (r && !r.ok) { wx.showToast({ title: r.msg || '操作失败', icon: 'none' }); return this._refresh(); }
      this._refresh();
    } catch (e) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); this._refresh(); }
  },

  async startGame() {
    if (!this.data.canStart) {
      if (this.data.needReady < 6) return wx.showToast({ title: '至少 6 名玩家才能开始（上帝和旁观不算）', icon: 'none' });
      return wx.showToast({ title: '等所有玩家点准备', icon: 'none' });
    }
    this.setData({ starting: true });
    let res;
    try {
      res = await app.runOnce('wolfStart', async () => {
        const x = await app.callGame({ action: 'start', roomId: this.data.roomId });
        // 开局成功就顺手拉新房间：不然要干等下一次轮询（等待阶段 3 秒）才切页面；loading 一直留到新界面画好
        if (x && x.result && x.result.ok) x.room = await app.getRoom(this.data.roomId).catch(() => null);
        return x;
      }, '发身份中', true);
    } catch (e) {
      this.setData({ starting: false });
      return wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    }
    this.setData({ starting: false });
    const r = res && res.result;
    if (r && !r.ok) { wx.hideLoading(); return wx.showToast({ title: r.msg || '开始失败', icon: 'none' }); }
    app.track('game_start', { game: 'wolf', players: (this.data.players || []).length });
    if (res && res.room) this._render(res.room); else this._refresh();   // 不干等轮询，直接进入游戏界面
    this.setData({}, () => wx.hideLoading());   // 游戏界面画好再关 loading
  },

  // ── 身份卡弹框（FLIP 动画，同卧底词卡）──
  //   打开：大卡先摆在小卡的位置、同样大小 → 飞到屏幕中央放大 → 翻开
  //   关闭：先翻回牌背 → 缩小飞回小卡的位置 → 收起弹框
  async toggleCard() {
    if (this._peekBusy) return;
    if (this.data.peeking) {
      this._peekBusy = true;
      this.setData({
        peekOpen: false, peekShow: false,
        peekStyle: this._peekFrom + 'transition: transform 0.45s cubic-bezier(0.4, 0, 0.2, 1) 0.2s;',
      });
      setTimeout(() => { this._peekBusy = false; this.setData({ peeking: false }); }, 700);
      return;
    }
    if (!this.data.role) {
      await this._fetchRole();
      if (!this.data.role) return wx.showToast({ title: '身份获取失败，再试一次', icon: 'none' });
    }
    this._peekBusy = true;
    this._peekFrom = await this._smallCardTransform();
    this.setData({ peeking: true, peekOpen: false, peekShow: false, peekStyle: this._peekFrom + 'transition: none;' });
    setTimeout(() => {
      this.setData({ peekShow: true, peekStyle: 'transform: none; transition: transform 0.4s cubic-bezier(0.25, 0.9, 0.3, 1);' });
    }, 40);
    setTimeout(() => { this._peekBusy = false; this.setData({ peekOpen: true }); }, 300);
  },
  // 把居中大卡变到小卡位置的 transform（量不到就退化成原地缩小）
  _smallCardTransform() {
    return new Promise((resolve) => {
      const fallback = 'transform: scale(0.27);';
      let info;
      try { info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync(); } catch (e) { return resolve(fallback); }
      wx.createSelectorQuery().in(this).select('#roleCard').boundingClientRect((r) => {
        if (!r || !r.width) return resolve(fallback);
        const bigW = 480 * info.windowWidth / 750;
        const dx = r.left + r.width / 2 - info.windowWidth / 2;
        const dy = r.top + r.height / 2 - info.windowHeight / 2;
        resolve(`transform: translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${(r.width / bigW).toFixed(3)});`);
      }).exec();
    });
  },
  noop() {},

  // ── 点头像：按当前阶段/角色分发 ──

  async _confirmAct(content, action, extra, loading, after, onFail) {
    const ok = await new Promise((res) => {
      wx.showModal({ title: '确认', content, success: (r) => res(r.confirm) });
    });
    if (!ok) return;
    this._doAct(action, extra, loading, after, onFail);
  },
  // onFail(r)：业务失败时自己处理（返回真值就不再弹默认提示），比如平票转「重投 / 无人出局」
  async _doAct(action, extra, loading, after, onFail) {
    try {
      const res = await app.runOnce('wolfAct', () => app.callGame({ action, roomId: this.data.roomId, ...extra }), loading || '');
      const r = res && res.result;
      if (r && !r.ok) { if (onFail && onFail(r)) return; return wx.showToast({ title: r.msg || '操作失败', icon: 'none' }); }
      if (after) after();
      this._refresh();
      if (this.data.status === 'night') this._fetchNight();
    } catch (e) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
  },

  async _seerCheck(d) {
    const ok = await new Promise((res) => {
      wx.showModal({ title: '查验', content: `查验「${d.nick}」的身份？`, success: (r) => res(r.confirm) });
    });
    if (!ok) return;
    try {
      const res = await app.runOnce('wolfAct', () => app.callGame({
        action: 'wolfNightAct', roomId: this.data.roomId, act: 'check', target: d.openid,
      }), '查验中');
      const r = res && res.result;
      if (!r || !r.ok) return wx.showToast({ title: (r && r.msg) || '查验失败', icon: 'none' });
      const log = (this.data.seerLog || []).slice();
      if (!log.some((x) => x.round === this.data.round && x.nick === d.nick)) {
        log.push({ round: this.data.round, id: d.openid, nick: d.nick, isWolf: r.isWolf });
        this._setSeerLog(log);
      }
      wx.showModal({ title: '查验结果', content: `${d.nick} 是${r.isWolf ? '狼人 🐺' : '好人 🙂'}`, showCancel: false });
      this._refresh();
      this._fetchNight();
    } catch (e) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
  },

  // ── 女巫按钮 ──
  witchSave() {
    const n = this.data.night;
    if (!n || !n.canSave) return;
    this._confirmAct(`用解药救「${n.killNick}」？（解药只有一瓶）`, 'wolfNightAct', { act: 'save' }, '行动中');
  },
  witchSkip() {
    this.setData({ pickPoison: false });
    this._confirmAct('今晚不用药，直接睡觉？', 'wolfNightAct', { act: 'skip' }, '');
  },

  // ── 房主控制 ──
  revealAll() {
    this._confirmAct('公开所有人的身份并结束本局？', 'wolfReveal', {}, '揭晓中');
  },

  async playAgain() {
    try {
      const res = await app.runOnce('wolfReset', () => app.callGame({ action: 'reset', roomId: this.data.roomId }), '重开中');
      const r = res && res.result;
      if (r && !r.ok) wx.showToast({ title: r.msg || '重开失败', icon: 'none' });
    } catch (e) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
  },

  // 等待阶段：玩家 ⇄ 旁观
  async toggleSpectator() {
    const want = !this.data.iAmSpectator;
    try {
      const res = await app.runOnce('wolfSpec', () => app.callGame({ action: 'setSpectator', roomId: this.data.roomId, spectator: want }), '');
      const r = res && res.result;
      if (r && !r.ok) wx.showToast({ title: r.msg || '操作失败', icon: 'none' });
      this._refresh();
    } catch (e) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
  },

  async leaveRoom() {
    const isHost = this.data.isHost;
    const spec = this.data.iAmSpectator;
    const ok = await new Promise((res) => {
      wx.showModal({
        title: isHost ? '解散房间' : '退出房间',
        content: isHost ? '你是房主，退出将解散房间，确定吗？' : (spec ? '确定退出旁观吗？' : '退出后你的位置交给机器人托管，本局继续（它会被当成目标，但不投票）。确定退出吗？'),
        success: (r) => res(r.confirm),
      });
    });
    if (!ok) return;
    this._closeWatch();
    app.clearWolfSession();
    const action = isHost ? 'dissolve' : 'leave';
    await app.callGame({ action, roomId: this.data.roomId }).catch(() => {});
    this.setData({ mode: 'lobby', roomId: '', role: '', roleName: '', matesText: '', mateMap: {}, night: null, reveal: null, peeking: false, pickPoison: false });
  },

  copyCode() {
    wx.setClipboardData({ data: this.data.roomCode, success: () => wx.showToast({ title: '房间号已复制' }) });
  },

  onShareAppMessage() {
    if (this.data.mode === 'room' && this.data.roomCode) {
      return {
        title: `狼人杀 🐺 房间 ${this.data.roomCode}，点我直接进房`,
        path: `/pages/wolf/wolf?joinCode=${this.data.roomCode}`,
      };
    }
    return { title: '狼人杀 🐺 拉群开一局，无上帝自动主持', path: '/pages/wolf/wolf' };
  },
});
