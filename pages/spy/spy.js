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
    spyCountSel: 1,     // 建房选项：卧底人数
    showJoin: false,    // 加入弹框
    joinSpec: false,    // 加入弹框里勾了「只旁观」
    resumeId: '', resumeCode: '',   // 有未退出的房间时，大厅显示回去横幅
    joinInput: '',
    // 房间态（来自 watch）
    roomId: '', roomCode: '', openid: '',
    status: 'waiting', players: [], round: 0,
    isHost: false, myReady: false, readyCount: 0, needReady: 0, canStart: false,
    reveal: null,       // finished 后云端公布 {civilWord, spyWord, spies, winner}
    spyNicks: '',       // 卧底昵称串
    iAmSpy: false,
    iAmSpectator: false, spectators: [],   // 旁观者（不发词、不投票）
    godView: null,      // 旁观者上帝视角 {civilWord, spyWord, list:[{nick, word, isSpy}]}
    // 逐轮投票态
    myOut: false, myVote: '', votedCount: 0, aliveCount: 0, lastVoteText: '', lastBallots: [],
    voting: false,        // 房主已开启本轮投票
    showVote: false,      // 投票弹框
    voteTargets: [],      // 弹框里可投的人（存活且不是自己）
    myVoteNick: '',       // 我投的人昵称
    hostScript: '',       // 房主主持词（含每轮随机描述顺序）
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
  onUnload() { this._closeWatch(); },

  // ── 大厅 ──
  pickSpyCount(e) { this.setData({ spyCountSel: Number(e.currentTarget.dataset.n) }); },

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
    this.setData({ mode: 'room', roomId, roomCode, word: '', godView: null });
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

  _render(room) {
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
    const players = seated.map((p) => ({
      ...p,
      isHost: p.openid === room.hostOpenid,
      isSpy: !!(room.reveal && room.reveal.spies && room.reveal.spies.includes(p.openid)),
      voted: !!votes[p.openid],
    }));
    const alivePs = players.filter((p) => !p.out && !p.isHost);   // 主持人不发词、不投票、不能被投
    const lv = room.lastVote;
    const lastVoteText = lv
      ? (lv.tie ? `第 ${lv.round} 轮平票，无人出局` : `第 ${lv.round} 轮出局：${lv.outNick}（${lv.wasSpy ? '卧底 🎭' : '平民'}）`)
      : '';
    const spyNicks = room.reveal
      ? players.filter((p) => p.isSpy).map((p) => p.nick).join('、')
      : '';
    // 主持词（所有人可见）：描述顺序每轮随机，但用「局号+轮次+存活玩家」做种子洗牌，
    // 主持人和每个玩家各自算出来的顺序完全一致；round 或存活的人变了才换
    let hostScript = '';
    if (room.status === 'playing') {
      const ids = alivePs.map((p) => p.openid).sort();
      const orderKey = (room.gameId || room.roomCode || '') + ':' + (room.round || 1) + ':' + ids.join(',');
      if (!this._speakOrder || this._orderKey !== orderKey) {
        let h = 2166136261;   // FNV-1a 把 orderKey 哈希成种子，再用 mulberry32 出随机数
        for (let i = 0; i < orderKey.length; i++) { h ^= orderKey.charCodeAt(i); h = Math.imul(h, 16777619); }
        const rand = () => {
          h = (h + 0x6D2B79F5) | 0;
          let t = Math.imul(h ^ (h >>> 15), 1 | h);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const nickOf = {};
        alivePs.forEach((p) => { nickOf[p.openid] = p.nick; });
        const arr = ids.map((id) => nickOf[id]);
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(rand() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        this._speakOrder = arr;
        this._orderKey = orderKey;
      }
      hostScript = `【第 ${room.round || 1} 轮 · 谁是卧底】\n描述顺序（随机）：${this._speakOrder.join(' → ')}\n轮流用一句话描述自己的词，不能说出词本身\n都说完后回小程序投票，票数最多者出局`;
    }
    this.setData({
      hostScript,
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
      myVote: votes[this.data.openid] || '',
      myVoteNick: (players.find((p) => p.openid === votes[this.data.openid]) || {}).nick || '',
      votedCount: alivePs.filter((p) => p.voted).length,
      aliveCount: alivePs.length,
      lastVoteText,
      lastBallots: (lv && lv.ballots) || [],
      voting: !!room.voting,
      voteTargets: alivePs
        .filter((p) => p.openid !== this.data.openid)
        .map((p) => ({ openid: p.openid, nick: p.nick, avatar: p.avatar })),
    });
    // 本轮投票已结算 → 自动收起投票弹框
    if (!room.voting && this.data.showVote) this.setData({ showVote: false });
    // 回到等待中（再来一局）→ 清掉上一局的词，否则下一局不会去取新词
    // 换了一局（gameId 变了）→ 丢掉上一局的词。不能只靠「看到等待中」：轮询有间隔，
    // 房主「再来一局」后马上开局，端上可能根本没看到 waiting，旧词就一直留着
    const newGame = room.gameId !== this._gameId;
    this._gameId = room.gameId;
    if ((room.status === 'waiting' || newGame) && (this.data.word || this.data.godView)) this.setData({ word: '', wdSize: 60, peeking: false, godView: null });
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
      if (r && r.ok) this.setData({ godView: r });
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
      res = await app.runOnce('spyStart', () => app.callGame({ action: 'start', roomId: this.data.roomId }), '发词中');
    } catch (e) {
      this.setData({ starting: false });
      return wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    }
    this.setData({ starting: false });
    const r = res && res.result;
    if (r && !r.ok) return wx.showToast({ title: r.msg || '开始失败', icon: 'none' });
    app.track('game_start', { game: 'spy', players: (this.data.players || []).length });
    this._refresh();   // 不干等 watch 推送，主动拉一次进入游戏界面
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

  showVoteSheet() { this.setData({ showVote: true }); },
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
      const fallback = 'transform: scale(0.55);';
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
      if (r && r.ok) this.setData({ word: '', wdSize: 60, peeking: false, godView: null });
      else if (r) wx.showToast({ title: r.msg || '重开失败', icon: 'none' });
    } catch (e) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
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
