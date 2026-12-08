// 谁是卧底 · 房间模式：创建/加入 → 全员准备 → 云端发词（房主当主持人，不发词不投票）→ 群里描述+口头投票 → 揭晓
const app = getApp();
const IMGCACHE = require('../../utils/imgCache.js');

// 页面素材（云存储 games/）：聚光灯审讯室底图 / 礼帽面具立绘 / 机密卡卡面
const GBASE = 'https://7265-renshengqingdan-d9fc03opf3bac6ba-1478597699.tcb.qcloud.la/jbs/games';
const HERO_FID = GBASE + '/spy_hero.png';
const CARD_FID = GBASE + '/spy_card_v2.jpg';       // 卡背（v2：换名避开同名覆盖的 CDN/本地缓存）
const CARDF_FID = GBASE + '/spy_card_front.jpg';   // 卡面（词压在上面）

Page({
  data: {
    mode: 'lobby',      // lobby=大厅 | room=已在房间
    showJoin: false,    // 加入弹框
    joinSpec: false,    // 加入弹框里勾了「只旁观」
    resumeId: '', resumeCode: '',   // 有未退出的房间时，大厅显示回去横幅
    joinInput: '',
    // 房间态（来自 watch）
    spyCountSel: 1,     // 建房选项：几个卧底
    roomSpyCount: 1,    // 当前房间几个卧底（等待中主持人可改）
    roomId: '', roomCode: '', openid: '',
    status: 'waiting', players: [], round: 0,
    isHost: false, myReady: false, readyCount: 0, needReady: 0, canStart: false,
    reveal: null,       // finished 后云端公布 {civilWord, spyWord, spies, winner}
    spyNicks: '',       // 卧底昵称串
    iAmSpy: false,
    iAmSpectator: false, spectators: [],   // 旁观者（不发词、不投票）
    godView: null,      // 旁观者上帝视角 {civilWord, spyWord, list:[{nick, word, isSpy}]}
    godMap: {},         // 主持人/旁观者头像上的身份标签 { openid: { word, isSpy } }
    godSpies: '',       // 主持人/旁观者：玩家标题后面显示的卧底昵称
    // 逐轮投票态
    myOut: false, myVote: '', votedCount: 0, aliveCount: 0, lastVoteText: '', lastVoteShort: '', lastBallots: [], voteRounds: [],
    voting: false,        // 房主已开启本轮投票
    showVote: false,      // 投票弹框
    voteAuto: false,
    showVoteDone: false,  // 主持人：全员投完的提示弹框
    voteDoneChanged: false, // 这次弹是因为有人改票
    showBallots: false,   // 上一轮投票结果弹框（标题旁按钮打开）
    resultHeld: '',       // 玩家停在结果页时主持人的动作：'gone' 解散了 / 'again' 再来一局
    outFx: null,          // 公布结果动画：{ kind: 'me' | 'other' | 'tie', nick, avatar, wasSpy }      // 这次弹框是主持人开启投票时自动弹的（显示「投票开始」横幅）
    voteTargets: [],      // 弹框里可投的人（存活且不是自己）
    myVoteNick: '',       // 我投的人昵称
    hostScript: '',       // 房主主持词（含每轮随机描述顺序）
    scriptLines: [],      // 主持词按行 { t } / 顺序行 { order, label, names }
    // 我的词
    word: '', wdSize: 60, peeking: false, peekOpen: false, peekShow: false, peekStyle: '',
    starting: false,
    heroUrl: '', cardUrl: '', cardFrontUrl: '',   // 云端素材
  },

  watcher: null,

  async onLoad(query) {
    this._resolveImgs();
    try { this.setData({ openid: await app.ensureLogin() }); } catch (e) {}
    // 分享链接直接进房
    if (query && query.joinCode) return this._join(query.joinCode);
    const s = app.getSpySession();
    if (s && s.roomId) {
      // 悬浮钮/启动续房（带 resume=1）→ 直达房间；普通进入 → 停在大厅，显示"回去"横幅
      if (query && query.resume) return this._enterRoom(s.roomId, s.roomCode);
      this.setData({ resumeId: s.roomId, resumeCode: s.roomCode });
    }
  },

  resumeRoom() { if (this.data.resumeId) this._enterRoom(this.data.resumeId, this.data.resumeCode); },

  // 云端素材：本地缓存优先,云图淡入
  _resolveImgs() {
    IMGCACHE.resolve([HERO_FID, CARD_FID, CARDF_FID], (map) => {
      const d = {};
      if (map[HERO_FID] && map[HERO_FID] !== this.data.heroUrl) d.heroUrl = map[HERO_FID];
      if (map[CARD_FID] && map[CARD_FID] !== this.data.cardUrl) d.cardUrl = map[CARD_FID];
      if (map[CARDF_FID] && map[CARDF_FID] !== this.data.cardFrontUrl) d.cardFrontUrl = map[CARDF_FID];
      if (Object.keys(d).length) this.setData(d);
    });
  },
  onHeroErr() { IMGCACHE.invalidate(HERO_FID); this.setData({ heroUrl: this.data.heroUrl !== HERO_FID ? HERO_FID : '' }); },
  onCardErr() { IMGCACHE.invalidate(CARD_FID); this.setData({ cardUrl: this.data.cardUrl !== CARD_FID ? CARD_FID : '' }); },
  onCardFrontErr() { IMGCACHE.invalidate(CARDF_FID); this.setData({ cardFrontUrl: this.data.cardFrontUrl !== CARDF_FID ? CARDF_FID : '' }); },

  onShow() {
    this._resolveImgs();   // 回前台重新解析素材：临时链接过期后自动换新
    if (this.data.mode === 'room' && this.data.roomId) {
      this._refresh();   // 回到前台先手动同步一次，watch 断线期间的变化（如已开局）别漏掉
      this._startWatch();
    }
  },
  onHide() { this._closeWatch(); },
  onUnload() { this._closeWatch(); clearTimeout(this._outTimer); },

  // ── 大厅 ──

  // 昵称：优先用资料页存的，没有就弹框补一个
  // 不再弹框要名字：有昵称直接用；没有就发个代号并记住（资料页随时可改）
  _getNick() {
    let nick = wx.getStorageSync('nick');
    if (!nick) {
      nick = '玩家' + Math.floor(10 + Math.random() * 90);
      wx.setStorageSync('nick', nick);
    }
    return Promise.resolve(nick);
  },

  pickSpyCount(e) { this.setData({ spyCountSel: Number(e.currentTarget.dataset.n) }); },
  // 等待房间：主持人改卧底人数
  async setRoomSpyCount(e) {
    const n = Number(e.currentTarget.dataset.n);
    if (!this.data.isHost || n === this.data.roomSpyCount) return;
    const prev = this.data.roomSpyCount;
    this.setData({ roomSpyCount: n });   // 先亮，失败回滚
    try {
      const res = await app.callGame({ action: 'spySetCount', roomId: this.data.roomId, spyCount: n });
      const r = res && res.result;
      if (!r || !r.ok) { this.setData({ roomSpyCount: prev }); return wx.showToast({ title: (r && r.msg) || '修改失败', icon: 'none' }); }
      this._refresh();
    } catch (err) { this.setData({ roomSpyCount: prev }); wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
  },
  async createRoom() {
    if (app.blockIfInRoom()) return;
    if (!(await app.requireNick('建房'))) return;   // 默认昵称不许建房，先改名
    const nick = await this._getNick();
    let res;
    try {
      res = await app.runOnce('spyCreate', () => app.callGame({
        action: 'create', gameType: 'spy', spyCount: this.data.spyCountSel,
        nick, avatar: wx.getStorageSync('avatar') || '',
      }), '创建中');
    } catch (e) { return wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
    const r = res && res.result;
    if (!r || !r.ok) return wx.showToast({ title: (r && r.msg) || '创建失败', icon: 'none' });
    app.track('room_create', { game: 'spy' });
    this._enterRoom(r.roomId, r.roomCode);
  },

  showJoinModal() { this.setData({ showJoin: true, joinInput: '', joinSpec: false }); },
  toggleJoinSpec() { this.setData({ joinSpec: !this.data.joinSpec }); },
  hideJoinModal() { this.setData({ showJoin: false }); },
  onJoinInput(e) {
    const v = e.detail.value.replace(/\D/g, '').slice(0, 4);
    this.setData({ joinInput: v });
    // 输满 4 位直接进房，不用再点「进入」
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
      res = await app.runOnce('spyJoin', () => app.callGame({
        action: 'join', roomCode: String(code), spectator: !!spectator,
        nick, avatar: wx.getStorageSync('avatar') || '',
      }), '进入中');
    } catch (e) { return wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
    const r = res && res.result;
    if (!r || !r.ok) return wx.showToast({ title: (r && r.msg) || '加入失败', icon: 'none' });
    app.track('room_join', { game: 'spy', spectator: spectator ? 1 : 0 });
    if (r.gameType && r.gameType !== 'spy') return wx.showToast({ title: '这是剧本杀房间，请从剧本页进入', icon: 'none' });
    this._enterRoom(r.roomId, r.roomCode);
  },

  // ── 房间 ──
  _enterRoom(roomId, roomCode) {
    app.saveSpySession({ roomId, roomCode });
    app.globalData.roomAutoResumed = true;   // 已在房间里，后退回大厅不要再弹回来
    this._heldNext = null;
    if (this.data.resultHeld) this.setData({ resultHeld: '' });
    this.setData({ mode: 'room', roomId, roomCode, word: '', godView: null, godMap: {}, godSpies: '' });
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

  // 结束后玩家停在结果页：主持人解散 / 再来一局时，玩家这边先不切走，
  // 把最新房间状态攒着，等玩家自己点「关闭」再处理（见 closeResult）
  _shouldHoldResult(room) {
    return this.data.mode === 'room' && this.data.status === 'finished' && !this.data.isHost
      && (!room || room.status !== 'finished' || room.gameId !== this._gameId);
  },

  _render(room, force) {
    if (!force && this._shouldHoldResult(room)) {
      this._heldNext = room || 'gone';
      if (!room) { this._closeWatch(); app.clearSpySession(); }
      if (this.data.resultHeld !== (room ? 'again' : 'gone')) this.setData({ resultHeld: room ? 'again' : 'gone' });
      return;
    }
    if (!room) {
      // 房间没了：回大厅
      app.clearSpySession();
      this._closeWatch();
      this.setData({ mode: 'lobby', roomId: '', word: '', reveal: null, peeking: false });
      wx.showToast({ title: '房间已解散', icon: 'none' });
      return;
    }
    // 身份还没就绪就渲染，会误判 isHost/被踢出逻辑——先补登录再渲染
    if (!this.data.openid) {
      app.ensureLogin().then((oid) => { this.setData({ openid: oid }); this._refresh(); }).catch(() => {});
      return;
    }
    const me = (room.players || []).find((p) => p.openid === this.data.openid);
    // 我不在玩家列表里 → 这不是我的房间（脏的本地记录）→ 回大厅
    if (this.data.openid && !me) {
      app.clearSpySession();
      this._closeWatch();
      this.setData({ mode: 'lobby', roomId: '', word: '', reveal: null, peeking: false });
      wx.showToast({ title: '你不在这个房间里', icon: 'none' });
      return;
    }
    // 乐观准备的意图锁：云端已一致就解锁；未到期且不一致时，用本地意图覆盖（防旧快照闪动）
    const pr = this._pendingReady;
    if (pr) {
      const meRaw = (room.players || []).find((p) => p.openid === this.data.openid);
      if ((meRaw && !!meRaw.ready === pr.want) || Date.now() > pr.until) this._pendingReady = null;
      else if (meRaw) meRaw.ready = pr.want;
    }
    // 旁观者单独一排，不占玩家位、不发词、不投票
    const seated = (room.players || []).filter((p) => !p.spectator);
    const spectators = (room.players || []).filter((p) => p.spectator);
    const iAmSpectator = !!(me && me.spectator);
    const others = seated.filter((p) => p.openid !== room.hostOpenid);
    const readyCount = others.filter((p) => p.ready).length;
    const votes = room.votes || {};
    // 投票中：每人得了几票（头像左上角「N票」）
    const got = {};
    Object.keys(votes).forEach((voter) => { const t = votes[voter]; if (t) got[t] = (got[t] || 0) + 1; });
    const players = seated.map((p) => ({
      ...p,
      out: !!p.out || (!!p.bot && room.status !== 'waiting'),   // 托管 = 出局（老云函数没标 out 也按出局显示）
      isHost: p.openid === room.hostOpenid,
      isSpy: !!(room.reveal && room.reveal.spies && room.reveal.spies.includes(p.openid)),
      voted: !!votes[p.openid],
      votesGot: got[p.openid] || 0,
    }));
    const alivePs = players.filter((p) => !p.out && !p.isHost);   // 主持人不发词、不投票、不能被投
    const lv = room.lastVote;
    // 出局不公开身份：对局中只有主持人/旁观者看得到出局者是卧底还是平民，结束后全员揭晓
    const seeRole = room.hostOpenid === this.data.openid || iAmSpectator || room.status === 'finished';
    const roleOf = (v) => (seeRole ? `（${v.wasSpy ? '卧底 🎭' : '平民'}）` : '');
    const voteText = (v) => (v.tie ? `第 ${v.round} 轮平票，无人出局` : `第 ${v.round} 轮出局：${v.outNick}${roleOf(v)}`);
    const lastVoteText = lv ? voteText(lv) : '';
    const spyNicks = room.reveal
      ? players.filter((p) => p.isSpy).map((p) => p.nick).join('、')
      : '';
    // 每一轮投票明细：服务端 voteLog 有就用它（全员一致、不怕中途掉线）；
    // 旧云函数没有 voteLog 时退回端上自己记的
    const voteRounds0 = Array.isArray(room.voteLog)
      ? room.voteLog.map((v) => ({ round: v.round, text: voteText(v), ballots: v.ballots || [] }))
      : this._recordVoteRound(room, lv, lastVoteText);
    // 投票明细带头像（按昵称在房间玩家里找）；自己标「我」
    const avOf = (n) => ((room.players || []).find((x) => x.nick === n) || {}).avatar || '';
    const myNick = me ? me.nick : '';
    const voteRounds = (voteRounds0 || []).map((rd) => ({
      ...rd,
      ballots: (rd.ballots || []).map((b) => ({ ...b, fromAv: avOf(b.from), toAv: avOf(b.to), fromMe: b.from === myNick, toMe: b.to === myNick })),
    }));
    // 主持词（所有人可见）：描述顺序每轮随机，一轮之内定了就不动。
    // 每个玩家按「局号:轮次:openid」哈希出一个排序值 → 主持人、玩家各自算都一样，
    // 切页面/重进也一样；中途有人离开只是把他从顺序里拿掉，其他人先后不变。
    let hostScript = '';
    if (room.status === 'playing') {
      const seed = (room.gameId || room.roomCode || '') + ':' + (room.round || 1) + ':';
      const rank = (id) => {
        let h = 2166136261;   // FNV-1a，再用 murmur3 的 fmix 搅匀
        const k = seed + id;
        for (let i = 0; i < k.length; i++) { h ^= k.charCodeAt(i); h = Math.imul(h, 16777619); }
        h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
        return h >>> 0;
      };
      this._speakOrder = alivePs
        .map((p) => ({ nick: p.nick, r: rank(p.openid), id: p.openid }))
        .sort((x, y) => (x.r - y.r) || (x.id < y.id ? -1 : 1))
        .map((x) => x.nick);
      const round = room.round || 1;
      const order = this._speakOrder.join(' → ');
      // 第一轮讲全规则；第二轮起：顺序 + 「继续描述…」提醒
      const CN = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
      // 第二轮起开头先报上一轮投票结果（不带身份，主持词会发到群里）
      const voteLine = round > 1 && lv
        ? (lv.tie ? '平票，无人被放逐，游戏继续\n' : `${lv.outNick} 被放逐，游戏继续\n`)
        : '';
      hostScript = round === 1
        ? `【第 1 轮 · 谁是卧底】\n描述顺序（随机）：${order}\n轮流用一句话描述自己的词，不能说出词本身\n都说完后回小程序投票，票数最多者出局`
        : `${voteLine}第${CN[round] || round}轮顺序：${order}\n继续描述，轮流用一句话描述自己的词，不能说出词本身\n都说完后回小程序投票，票数最多者出局`;
    }
    // 主持词按行渲染：「…顺序：A → B → C」那行拆成标签 + 名字，单独醒目显示
    const scriptLines = hostScript ? hostScript.split('\n').map((t, i) => {
      const k = t.indexOf('顺序');
      const c = t.indexOf('：', k);
      if (k >= 0 && c > k) {
        // 顺序里每个人带头像；自己标「我」
        const names = t.slice(c + 1).split(' → ').map((n, ni) => {
          const p = players.find((x) => x.nick === n) || {};
          return { ni, nick: n, avatar: p.avatar || '', me: !!me && p.openid === me.openid };
        });
        return { i, order: true, label: t.slice(0, c), names };
      }
      return { i, t, vote: t.indexOf('游戏继续') >= 0 };   // 上一轮投票结果那行单独放一个框
    }) : [];
    this.setData({
      roomSpyCount: room.spyCount === 2 ? 2 : 1,
      hostScript,
      scriptLines,
      status: room.status || 'waiting',
      players,
      emptySlots: Array.from({ length: Math.max(0, 4 - others.length) }, (v, i) => i),
      spectators,
      iAmSpectator,
      round: room.round || 0,
      isHost: room.hostOpenid === this.data.openid,
      myReady: !!(me && me.ready),
      readyCount,
      needReady: others.length,
      canStart: others.length >= 4 && readyCount === others.length,
      reveal: room.reveal || null,
      spyNicks,
      iAmSpy: !!(room.reveal && room.reveal.spies && room.reveal.spies.includes(this.data.openid)),
      myOut: !!(me && me.out),
      meNick: me ? me.nick : '',
      meAvatar: me ? (me.avatar || '') : '',
      myVote: votes[this.data.openid] || '',
      myVoteNick: (players.find((p) => p.openid === votes[this.data.openid]) || {}).nick || '',
      votedCount: alivePs.filter((p) => p.voted).length,
      aliveCount: alivePs.length,
      lastVoteText,
      voteRounds,
      // 标题旁直接显示的简短结果，点开看谁投了谁
      lastVoteShort: lv ? (lv.tie ? '上轮平票，无人出局' : `上轮 ${lv.outNick} 出局${seeRole ? ' · ' + (lv.wasSpy ? '卧底🎭' : '平民') : ''}`) : '',
      lastBallots: (lv && lv.ballots) || [],
      voting: !!room.voting,
      voteTargets: alivePs
        .filter((p) => p.openid !== this.data.openid)
        .map((p) => ({ openid: p.openid, nick: p.nick, avatar: p.avatar })),
    });
    // 本轮投票已结算 → 自动收起投票弹框
    if (!room.voting && this.data.showVote) this.setData({ showVote: false });
    // 主持人开启投票 → 能投票的玩家自动弹出投票框（每局每轮只自动弹一次，关掉后可点「去投票」再开）
    const canVote = room.voting && room.status === 'playing' && !this.data.isHost && !iAmSpectator && me && !me.out;
    const voteKey = (room.gameId || '') + ':' + (room.round || 0);
    if (canVote && !votes[this.data.openid] && this._autoVoteKey !== voteKey) {
      this._autoVoteKey = voteKey;
      if (this._peekBusy || this.data.peeking) this.setData({ peeking: false, peekOpen: false });
      this.setData({ showVote: true, voteAuto: true });
      wx.vibrateShort && wx.vibrateShort({ type: 'medium' });
    }
    // 主持人：全员投完 → 弹「投票完成」提示，让主持人先问大家确不确定，再公布。
    // 投完之后有人改票也再弹一次（按「这一轮的全部票」做签名，票有变化就弹）
    const allVoted = room.voting && room.status === 'playing' && alivePs.length > 0 && alivePs.every((p) => p.voted);
    const doneSig = voteKey + '|' + alivePs.map((p) => p.openid + '>' + (votes[p.openid] || '')).sort().join(',');
    if (this.data.isHost && allVoted && this._doneSig !== doneSig) {
      const changed = !!this._doneSig && this._doneSig.split('|')[0] === voteKey;   // 同一轮第二次以后 = 有人改票
      this._doneSig = doneSig;
      this.setData({ showVoteDone: true, voteDoneChanged: changed });
      wx.vibrateShort && wx.vibrateShort({ type: 'heavy' });
    }
    if (!room.voting && this.data.showVoteDone) this.setData({ showVoteDone: false });
    // 主持人公布结果 → 玩家弹动画：自己出局弹 OUT；别人出局弹「谁被投出局」；平票弹无人出局。
    // 按「房间:局号:第几轮的结果」每个身份只弹一次（本地记住看过的）：重进页面 / 切换身份进来，
    // 最新这条没看过就补播；只补「最新一轮」的结果（对局中 / 刚结束），更早的不翻出来
    const outKey = lv && (room.status === 'playing' || room.status === 'finished')
      ? `${this.data.roomId}:${room.gameId || ''}:${lv.round}` : '';
    const seenKey = 'spyFxSeen:' + (this.data.openid || '');
    // 已经看过、或者下一轮都开始投票了（结果早过时了）→ 不补播，记成看过
    if (outKey && outKey !== this._outKey && !this.data.isHost
      && (wx.getStorageSync(seenKey) === outKey || (room.status === 'playing' && room.voting))) {
      this._outKey = outKey;
      wx.setStorageSync(seenKey, outKey);
    }
    if (outKey && outKey !== this._outKey && !this.data.isHost) {
      this._outKey = outKey;
      wx.setStorageSync(seenKey, outKey);
      const outP = lv.tie ? null : players.find((p) => p.nick === lv.outNick && p.out);
      const kind = lv.tie ? 'tie' : (me && me.out && me.nick === lv.outNick ? 'me' : 'other');
      if (this.data.showVote) this.setData({ showVote: false });
      if (this.data.peeking) this.setData({ peeking: false, peekOpen: false });
      this.setData({ outFx: { kind, nick: lv.outNick || '', avatar: (outP && outP.avatar) || '', wasSpy: !!lv.wasSpy } });
      wx.vibrateLong && kind === 'me' ? wx.vibrateLong() : (wx.vibrateShort && wx.vibrateShort({ type: 'heavy' }));
      clearTimeout(this._outTimer);
      this._outTimer = setTimeout(() => this.setData({ outFx: null }), kind === 'me' ? 4500 : 3500);
    }
    // 回到等待中（再来一局）→ 清掉上一局的词，否则下一局不会去取新词
    // 换了一局（gameId 变了）→ 丢掉上一局的词。不能只靠「看到等待中」：轮询有间隔，
    // 房主「再来一局」后马上开局，端上可能根本没看到 waiting，旧词就一直留着
    const newGame = room.gameId !== this._gameId;
    this._gameId = room.gameId;
    if ((room.status === 'waiting' || newGame) && (this.data.word || this.data.godView)) this.setData({ word: '', wdSize: 60, peeking: false, godView: null, godMap: {}, godSpies: '' });
    if (iAmSpectator || room.hostOpenid === this.data.openid) {
      // 旁观者和主持人：拉上帝视角（一局内词不变，拉一次即可）
      if (room.status !== 'waiting' && !this.data.godView) this._fetchGod();
      return;
    }
    // 游戏中且还没拿到词 → 拉自己的词
    if (room.status === 'playing' && !this.data.word) this._fetchWord();
  },

  async _fetchGod() {
    if (this._fetchingGod) return;
    this._fetchingGod = true;
    try {
      const res = await app.callGame({ action: 'spyGod', roomId: this.data.roomId });
      const r = res && res.result;
      if (r && r.ok) {
        // 头像上直接标身份用：{ openid: { word, isSpy } }
        const godMap = {};
        (r.list || []).forEach((x) => { godMap[x.openid] = { word: x.word, isSpy: x.isSpy }; });
        const godSpies = (r.list || []).filter((x) => x.isSpy).map((x) => x.nick).join('、');
        this.setData({ godView: r, godMap, godSpies });
      }
    } catch (e) {}
    this._fetchingGod = false;
  },

  // 等待阶段：玩家 ⇄ 旁观
  async toggleSpectator() {
    const want = !this.data.iAmSpectator;
    try {
      const res = await app.runOnce('spySpec', () => app.callGame({ action: 'setSpectator', roomId: this.data.roomId, spectator: want }), '');
      const r = res && res.result;
      if (r && !r.ok) wx.showToast({ title: r.msg || '操作失败', icon: 'none' });
      this._refresh();
    } catch (e) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
  },

  async _fetchWord(showErr) {
    if (this._fetchingWord) return '';
    this._fetchingWord = true;
    let word = '';
    try {
      const res = await app.callGame({ action: 'myWord', roomId: this.data.roomId });
      const r = res && res.result;
      if (r && r.ok) word = r.word;
      else if (showErr) wx.showToast({ title: (r && r.msg) || '取词失败，再试一次', icon: 'none' });
    } catch (e) {
      if (showErr) wx.showToast({ title: '网络异常，再长按一次', icon: 'none' });
    }
    this._fetchingWord = false;
    if (word) this.setData({ word, wdSize: this._wordSize(word) });
    return word;
  },

  // 按字数给词卡字号：短词大、长词缩小并换行（卡面留白约 260rpx 宽）
  _wordSize(w) {
    const n = (w || '').length;
    if (n <= 2) return 60;
    if (n === 3) return 52;
    if (n === 4) return 44;
    if (n <= 6) return 34;
    return 28;
  },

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
      const res = await app.runOnce('spyReady', () => app.callGame({ action: 'ready', roomId: this.data.roomId }), '');
      const r = res && res.result;
      if (r && !r.ok) { wx.showToast({ title: r.msg || '操作失败', icon: 'none' }); return this._refresh(); }
      this._refresh();   // 以云端为准对齐一次（含他人状态）
    } catch (e) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); this._refresh(); }
  },

  async startGame() {
    if (!this.data.canStart) {
      if (this.data.needReady < 4) return wx.showToast({ title: '至少 4 名玩家才能开始（主持人和旁观不算）', icon: 'none' });
      return wx.showToast({ title: '等所有玩家点准备', icon: 'none' });
    }
    this.setData({ starting: true });
    let res;
    try {
      res = await app.runOnce('spyStart', async () => {
        const x = await app.callGame({ action: 'start', roomId: this.data.roomId });
        // 开局成功就顺手拉新房间：不然要干等下一次轮询（等待阶段 3 秒）才切页面；loading 一直留到新界面画好
        if (x && x.result && x.result.ok) x.room = await app.getRoom(this.data.roomId).catch(() => null);
        return x;
      }, '发词中', true);
    } catch (e) {
      this.setData({ starting: false });
      return wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    }
    this.setData({ starting: false });
    const r = res && res.result;
    if (r && !r.ok) { wx.hideLoading(); return wx.showToast({ title: r.msg || '开始失败', icon: 'none' }); }
    app.track('game_start', { game: 'spy', players: (this.data.players || []).length });
    if (res && res.room) this._render(res.room); else this._refresh();   // 不干等轮询，直接进入游戏界面
    this.setData({}, () => wx.hideLoading());   // 游戏界面画好再关 loading
  },

  // 复制主持词发群（含本轮随机描述顺序）
  copyHostScript() {
    if (!this.data.hostScript) return;
    wx.setClipboardData({
      data: this.data.hostScript,
      success: () => wx.showToast({ title: '已复制，去群里粘贴', icon: 'none' }),
    });
  },

  // ── 逐轮投票（房主开启 → 弹框选人） ──
  async openVoteStart() {
    const ok = await new Promise((res) => {
      wx.showModal({ title: '开启投票', content: '大家描述完了？开启本轮投票，全员投完后由你公布结果。', confirmText: '开启', success: (r) => res(r.confirm) });
    });
    if (!ok) return;
    try {
      const res = await app.runOnce('spyVoteOpen', () => app.callGame({ action: 'spyVoteOpen', roomId: this.data.roomId }), '开启中');
      const r = res && res.result;
      if (r && !r.ok) return wx.showToast({ title: r.msg || '开启失败', icon: 'none' });
      this._refresh();
    } catch (e) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
  },

  // 房主：公布本轮结果（结算出局/胜负）
  // 兜底（云函数还没部署 voteLog 时）：端上每看到一轮 lastVote 就记一笔，
  // 按「房间+局号」存本地，重进页面也在。只缺「整轮都不在线」的那几轮。
  _recordVoteRound(room, lv, text) {
    const gid = (room._id || this.data.roomId || '') + ':' + (room.gameId || '');
    let h = this._voteHist;
    if (!h || h.gid !== gid) {
      const saved = wx.getStorageSync('spyVoteHist');
      h = saved && saved.gid === gid ? saved : { gid, rounds: {} };
      this._voteHist = h;
    }
    // 开局时服务端会清掉 lastVote：游戏中却没有 lastVote = 新的一局，旧记录作废（兜底没有局号的情况）
    if (!lv && room.status === 'playing' && Object.keys(h.rounds).length) {
      h.rounds = {};
      wx.setStorageSync('spyVoteHist', h);
    }
    if (lv && lv.round && !h.rounds[lv.round]) {
      h.rounds[lv.round] = { round: lv.round, text, ballots: lv.ballots || [] };
      wx.setStorageSync('spyVoteHist', h);
    }
    return Object.keys(h.rounds).map(Number).sort((a, b) => a - b).map((r) => h.rounds[r]);
  },
  toggleBallots() { this.setData({ showBallots: !this.data.showBallots }); },
  hideOutFx() { clearTimeout(this._outTimer); this.setData({ outFx: null }); },
  hideVoteDone() { this.setData({ showVoteDone: false }); },

  async revealRound() {
    if (this.data.votedCount < this.data.aliveCount) {
      return wx.showToast({ title: `还有 ${this.data.aliveCount - this.data.votedCount} 人没投`, icon: 'none' });
    }
    const ok = await new Promise((res) => {
      wx.showModal({ title: '公布结果', content: '公布本轮投票结果，票最多的人出局并亮身份？', confirmText: '公布', success: (r) => res(r.confirm) });
    });
    if (!ok) return;
    try {
      const res = await app.runOnce('spyReveal', () => app.callGame({ action: 'spyReveal', roomId: this.data.roomId }), '公布中');
      const r = res && res.result;
      if (r && !r.ok) return wx.showToast({ title: r.msg || '公布失败', icon: 'none' });
      this._refresh();
    } catch (e) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
  },

  showVoteSheet() { this.setData({ showVote: true, voteAuto: false }); },
  hideVoteSheet() { this.setData({ showVote: false }); },

  // 弹框里点人 → 直接记票（可再点别人改票）
  async voteFor(e) {
    const d = e.currentTarget.dataset;
    if (!this.data.voting || this.data.myOut) return;
    if (d.openid === this.data.myVote) return;
    try {
      const res = await app.runOnce('spyVote', () => app.callGame({ action: 'spyVote', roomId: this.data.roomId, target: d.openid }), '投票中');
      const r = res && res.result;
      if (r && !r.ok) return wx.showToast({ title: r.msg || '投票失败', icon: 'none' });
      wx.showToast({ title: `已投给 ${d.nick}`, icon: 'none' });
      this.setData({ showVote: false });
      this._refresh();
    } catch (e2) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
  },

  // 词卡：点击翻开/盖回（同狼人杀身份牌）；本地还没词就现场补取一次
  // 看词弹框（FLIP 动画）：
  //   打开：大卡先摆在小卡的位置、同样大小 → 飞到屏幕中央放大 → 翻开
  //   关闭：先翻回卡背 → 缩小飞回小卡的位置 → 收起弹框
  // 大卡在遮罩里绝对居中，所以中心点就是窗口中心，只需量小卡的位置。
  async toggleWordCard() {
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
    if (!this.data.word) {
      wx.showLoading({ title: '取词中' });
      const word = await this._fetchWord(true);
      wx.hideLoading();
      if (!word) return;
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
      wx.createSelectorQuery().in(this).select('#wordCard').boundingClientRect((r) => {
        if (!r || !r.width) return resolve(fallback);
        const bigW = 480 * info.windowWidth / 750;
        const dx = r.left + r.width / 2 - info.windowWidth / 2;
        const dy = r.top + r.height / 2 - info.windowHeight / 2;
        resolve(`transform: translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${(r.width / bigW).toFixed(3)});`);
      }).exec();
    });
  },
  noop() {},

  async playAgain() {
    try {
      const res = await app.runOnce('spyReset', () => app.callGame({ action: 'reset', roomId: this.data.roomId }), '重开中');
      const r = res && res.result;
      if (r && r.ok) this.setData({ word: '', wdSize: 60, peeking: false, godView: null, godMap: {}, godSpies: '' });
      else if (r) wx.showToast({ title: r.msg || '重开失败', icon: 'none' });
    } catch (e) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
  },

  // 玩家结果页的「关闭」：
  //   主持人已解散 → 回卧底大厅；主持人已再来一局 → 回到房间（等待中）；
  //   主持人还没动 → 等于退出房间，回卧底大厅
  async closeResult() {
    const next = this._heldNext;
    if (next === 'gone') {
      return this._backToLobby();
    }
    if (next) {
      this._heldNext = null;
      this.setData({ resultHeld: '' });
      this._render(next, true);
      return this._refresh();
    }
    const ok = await new Promise((res) => {
      wx.showModal({ title: '离开房间', content: '主持人可能还会再来一局，确定离开吗？', confirmText: '离开', success: (r) => res(r.confirm) });
    });
    if (!ok) return;
    // 点确认这会儿主持人可能刚好动了
    if (this._heldNext) return this.closeResult();
    const roomId = this.data.roomId;
    this._backToLobby();
    await app.callGame({ action: 'leave', roomId }).catch(() => {});
  },
  _backToLobby() {
    this._heldNext = null;
    this._closeWatch();
    app.clearSpySession();
    this.setData({ mode: 'lobby', roomId: '', word: '', reveal: null, peeking: false, resultHeld: '', status: 'waiting' });
  },

  async leaveRoom() {
    const isHost = this.data.isHost;
    const ok = await new Promise((res) => {
      wx.showModal({
        title: isHost ? '解散房间' : '退出房间',
        content: isHost ? '你是房主，退出将解散房间，确定吗？'
          : (this.data.mode === 'playing' ? '退出后你的位置交给机器人托管，本局继续（它会被当成目标，但不投票）。确定退出吗？' : '确定退出当前房间吗？'),
        success: (r) => res(r.confirm),
      });
    });
    if (!ok) return;
    this._closeWatch();
    app.clearSpySession();
    const action = isHost ? 'dissolve' : 'leave';
    await app.callGame({ action, roomId: this.data.roomId }).catch(() => {});
    this.setData({ mode: 'lobby', roomId: '', word: '', reveal: null, peeking: false });
  },

  copyCode() {
    wx.setClipboardData({ data: this.data.roomCode, success: () => wx.showToast({ title: '房间号已复制' }) });
  },

  onShareAppMessage() {
    if (this.data.mode === 'room' && this.data.roomCode) {
      return {
        title: `谁是卧底 🎩 房间 ${this.data.roomCode}，点我直接进房`,
        path: `/pages/spy/spy?joinCode=${this.data.roomCode}`,
      };
    }
    return { title: '谁是卧底 🎩 拉群开一局', path: '/pages/spy/spy' };
  },
});
