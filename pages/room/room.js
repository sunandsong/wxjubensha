const app = getApp();
const SCRIPTS = require('../../utils/scriptStore.js');

Page({
  data: {
    roomId: '',
    roomCode: '',
    openid: '',
    players: [],
    realCount: 0,
    isHost: false,
    canStart: false,
    starting: false,
    scriptTitle: '',
    scriptSub: '',
    shareImg: '',     // 分享卡片缩略图：当前本封面的 https 链接
  },

  watcher: null,

  onLoad(query) {
    this.setData({ roomId: query.roomId, roomCode: query.roomCode });
    // 记住当前对局，切屏/重启后可在首页续上
    app.saveSession({ roomId: query.roomId, roomCode: query.roomCode });
    app.globalData.roomAutoResumed = true;   // 已在房间里，回大厅不要再弹回来
  },

  // 每次回到前台都确保身份就绪并重连监听（切屏后 watch 会断开）
  async onShow() {
    this._hidden = false;
    this.setData({ testTag: app.getTestUid() ? wx.getStorageSync('nick') : '', isDev: app.testEnabled() });
    try {
      this.setData({ openid: await app.ensureLogin() });
    } catch (e) {}
    await SCRIPTS.ensureLoaded();   // 确保剧本数据（云端/缓存/兜底）就绪
    // 每次进入都重新请求最新数据（不依赖缓存），带 Loading
    wx.showLoading({ title: '加载中', mask: true });
    try {
      // 房间不存在时返回 null（不会 reject），可与网络错误区分
      this.renderRoom(await app.getRoom(this.data.roomId));   // null → 按「房间已解散」处理
    } catch (e) {
      wx.showToast({ title: '加载失败，请重试', icon: 'none' });
    } finally {
      wx.hideLoading();
    }
    this.startWatch();
  },

  onHide() { this._hidden = true; this.closeWatch(); },
  onUnload() { this._hidden = true; this.closeWatch(); },


  // 分享小程序卡片到群：群友点卡片 → 打开小程序 → 自动加入本房间
  onShareAppMessage() {
    const code = this.data.roomCode;
    return {
      title: `「${this.data.scriptTitle || '剧本杀'}」房间 ${code}，点我直接进房`,
      path: `/pages/index/index?joinCode=${code}`,
      imageUrl: this.data.shareImg || 'https://7265-renshengqingdan-d9fc03opf3bac6ba-1478597699.tcb.qcloud.la/jbs/share/app1.jpg',   // 本封面优先，没拿到回退通用图
    };
  },

  // 当前本封面作分享缩略图（https 永久链接 / 本地路径都能直接用）
  _resolveShareImg(script) {
    if (this.data.shareImg) return;                    // 一局内剧本固定，取一次即可
    const img = (script && script.cover && script.cover.image) || '';
    if (img) this.setData({ shareImg: img });
  },


  renderRoom(room) {
    if (!room) {
      if (this._dissolved) return;   // 只处理一次：防 watch 推送/手动拉取/重试各弹一个框
      this._dissolved = true;
      this._hidden = true;           // 停掉监听重建定时器
      app.clearSession();
      this.closeWatch();
      wx.showModal({ title: '提示', content: '房间已解散', showCancel: false, success: () => wx.reLaunch({ url: '/pages/hub/hub' }) });
      return;
    }
    const raw = room.players || [];
    // 乐观准备的意图锁：云端已一致就解锁；未到期且不一致时，用本地意图覆盖（防旧快照闪动）
    const pr = this._pendingReady;
    if (pr) {
      const meRaw = raw.find((p) => p.openid === this.data.openid);
      if ((meRaw && !!meRaw.ready === pr.want) || Date.now() > pr.until) this._pendingReady = null;
      else if (meRaw) meRaw.ready = pr.want;
    }
    const script = SCRIPTS.byId(room.scriptId);
    // 标注主持人（房主），统计真实玩家（房主、吃瓜群众不算）；旁观者单独一排
    const players = raw.filter((p) => !p.spectator).map((p) => ({ ...p, isModerator: p.openid === room.hostOpenid }));
    const spectators = raw.filter((p) => p.spectator);
    const realPlayers = raw.filter((p) => p.openid !== room.hostOpenid && !p.spectator);
    const realCount = realPlayers.length;
    const needPlayers = (script.characters || []).length;
    const readyCount = realPlayers.filter((p) => p.ready).length;
    const allReady = realCount > 0 && readyCount === realCount;
    const me = raw.find((p) => p.openid === this.data.openid);
    this.setData({
      players,
      spectators,
      realCount,
      needPlayers,
      emptySlots: Array.from({ length: Math.max(0, needPlayers - realCount) }, (v, i) => i),
      readyCount,
      allReady,
      myReady: !!(me && me.ready),
      iAmSpectator: !!(me && me.spectator),
      isHost: room.hostOpenid === this.data.openid,
      canStart: realCount >= needPlayers && allReady,   // 人齐 且 全员准备
      scriptTitle: script.title,
      scriptSub: script.subtitle,
    });
    this._resolveShareImg(script);   // 备好分享缩略图（本封面）
    // 游戏已开始 → 进入游戏页
    if (room.status && room.status !== 'waiting') {
      this.closeWatch();
      wx.redirectTo({ url: `/pages/game/game?roomId=${this.data.roomId}&roomCode=${this.data.roomCode}` });
    }
  },

  startWatch() {
    if (this.watcher || this._dissolved) return;
    this.watcher = app.watchRoom(this.data.roomId, {
      onChange: (snap) => this.renderRoom(snap.docs && snap.docs[0]),
    });
  },

  closeWatch() {
    if (this.watcher) { try { this.watcher.close(); } catch (e) {} this.watcher = null; }
  },

  // 玩家：准备 / 取消准备
  async toggleReady() {
    wx.vibrateShort && wx.vibrateShort({ type: 'light' });
    // 乐观更新：先让界面立刻变，watch 推送后以云端为准
    const want = !this.data.myReady;
    if (want && !(await app.requireNick())) return;   // 默认昵称不许准备，先改名
    this._pendingReady = { want, until: Date.now() + 3000 };   // 3 秒内旧快照不许把我打回去
    this.setData({
      myReady: want,
      players: this.data.players.map((p) => (p.openid === this.data.openid ? { ...p, ready: want } : p)),
    });
    try {
      await app.runOnce('ready', () => app.callGame({ action: 'ready', roomId: this.data.roomId }), '');
    } catch (e) {
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
      this.setData({
        myReady: !want,
        players: this.data.players.map((p) => (p.openid === this.data.openid ? { ...p, ready: !want } : p)),
      });
    }
  },

  async startGame() {
    if (this.data.starting) return;
    if (this.data.realCount < this.data.needPlayers) return wx.showToast({ title: `还差 ${this.data.needPlayers - this.data.realCount} 名玩家（需 ${this.data.needPlayers} 人，房主不参与）`, icon: 'none' });
    if (this.data.realCount > this.data.needPlayers) return wx.showToast({ title: `该本最多 ${this.data.needPlayers} 名玩家，现在多了 ${this.data.realCount - this.data.needPlayers} 人`, icon: 'none' });
    if (!this.data.allReady) return wx.showToast({ title: `还有 ${this.data.realCount - this.data.readyCount} 人未点「准备好了」`, icon: 'none' });
    wx.vibrateShort && wx.vibrateShort({ type: 'medium' });
    this.setData({ starting: true });
    let res;
    try {
      res = await app.runOnce('start', async () => {
        const x = await app.callGame({ action: 'start', roomId: this.data.roomId });
        // 开局成功就顺手拉新房间：不然要干等下一次轮询（等待阶段 3 秒）才切页面；loading 一直留到新界面画好
        if (x && x.result && x.result.ok) x.room = await app.getRoom(this.data.roomId).catch(() => null);
        return x;
      }, '开始中', true);
    } catch (e) {
      this.setData({ starting: false });
      return wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    }
    this.setData({ starting: false });
    if (res && res.result && !res.result.ok) { wx.hideLoading(); return wx.showToast({ title: res.result.msg || '开始失败', icon: 'none' }); }
    app.track('game_start', { game: 'jbs', players: this.data.realCount });
    // 跳进游戏页：loading 不关，游戏页 onLoad 自己的「加载中」接上，加载完由它关
    if (res && res.room && res.room.status !== 'waiting') this.renderRoom(res.room);
    else wx.hideLoading();
  },


  // 等待阶段：玩家 ⇄ 旁观
  async toggleSpectator() {
    const want = !this.data.iAmSpectator;
    try {
      const res = await app.runOnce('spec', () => app.callGame({ action: 'setSpectator', roomId: this.data.roomId, spectator: want }), '');
      const r = res && res.result;
      if (r && !r.ok) wx.showToast({ title: r.msg || '操作失败', icon: 'none' });
      this.renderRoom(await app.getRoom(this.data.roomId));
    } catch (e) { wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
  },

  copyCode() {
    wx.setClipboardData({ data: this.data.roomCode, success: () => wx.showToast({ title: '房间号已复制' }) });
  },

  // 主持人结束游戏：解散房间，所有人退出
  async endGame() {
    const ok = await new Promise((res) => {
      wx.showModal({ title: '结束游戏', content: '确定结束本局并解散房间吗？', success: (r) => res(r.confirm) });
    });
    if (!ok) return;
    await app.runOnce('dissolve', async () => {
      this.closeWatch();
      app.clearSession();
      await app.callGame({ action: 'dissolve', roomId: this.data.roomId }).catch(() => {});
      wx.reLaunch({ url: '/pages/hub/hub' });
    }, '结束中');
  },

  async leaveRoom() {
    const ok = await new Promise((res) => {
      const playing = this.data.status && this.data.status !== 'waiting';
      wx.showModal({
        title: '退出房间',
        content: playing ? '退出后你的角色交给机器人托管，本局继续。确定退出吗？' : '确定退出当前房间吗？',
        success: (r) => res(r.confirm),
      });
    });
    if (!ok) return;
    await app.runOnce('leave', async () => {
      this.closeWatch();
      app.clearSession();   // 主动离开 → 不再续局
      await app.callGame({ action: 'leave', roomId: this.data.roomId }).catch(() => {});
      wx.reLaunch({ url: '/pages/hub/hub' });
    }, '退出中');
  },

  onUnload() {
    this.closeWatch();
  },
});
