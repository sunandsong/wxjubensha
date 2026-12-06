const app = getApp();
const IMGCACHE = require('../../utils/imgCache.js');

const IMGS = ['https://7265-renshengqingdan-d9fc03opf3bac6ba-1478597699.tcb.qcloud.la/jbs/share/app1.jpg', 'https://7265-renshengqingdan-d9fc03opf3bac6ba-1478597699.tcb.qcloud.la/jbs/share/app2.jpg', 'https://7265-renshengqingdan-d9fc03opf3bac6ba-1478597699.tcb.qcloud.la/jbs/share/app3.jpg', 'https://7265-renshengqingdan-d9fc03opf3bac6ba-1478597699.tcb.qcloud.la/jbs/share/app4.jpg', 'https://7265-renshengqingdan-d9fc03opf3bac6ba-1478597699.tcb.qcloud.la/jbs/share/app5.jpg'];
const TITLES = ['群本玩 · 拉个群开一局，揪出真凶', '谁在说谎？拉群来一局剧本杀 🔍', '一局一故事，一人一面具'];
const rnd = (a) => a[Math.floor(Math.random() * a.length)];

// 小程序版本号。正式版/体验版能从 getAccountInfoSync 拿到真值，开发版拿到的是
// 空串，所以兜一个写死的 —— 每次 cli upload -v 时跟着改这里。
const APP_VER = '1.3.4';
const VER = (() => {
  try { return wx.getAccountInfoSync().miniProgram.version || APP_VER; } catch (e) { return APP_VER; }
})();

// 关于我们（提审要求的主体信息）。文案与《登天闯关》那一页保持一致，改这里即可
const MAIL = 'quandoufa@quandoufa.cn';
const ABOUT_TEXT = [
  '济南泉都发科技有限公司',
  '',
  '我们是来自泉城济南的一支小团队，',
  '专注于制作好玩、耐玩的原创游戏。',
  '',
  '《群本玩》由我们独立设计与开发，',
  '剧本杀、谁是卧底、狼人杀、海龟汤、数字炸弹，',
  '每个玩法都用心打磨。',
  '',
  '使用中遇到问题，或有任何意见和建议，',
  '欢迎来信：',
  '',
  MAIL,
  '',
  '感谢你的游玩！',
].join('\n');

// 游戏图在云存储 games/ 下；包内只留 th_*.jpg 极小缩略图占位，云图 bindload 后淡入替换
const GBASE = 'https://7265-renshengqingdan-d9fc03opf3bac6ba-1478597699.tcb.qcloud.la/jbs/games';
const gimg = (name) => `${GBASE}/${name}`;
const gth = (name) => `/assets/games/th_${name}`;
// 原始 fileID 常量（data 里的 img 会被缓存路径替换，取图时以这些为准）
const BG_FID = gimg('hero_bg.jpg');
const MAN_FID = gimg('hero_man.png');
const GAME_FIDS = [gimg('chain.jpg'), gimg('spy.jpg'), gimg('soup.jpg'), gimg('bomb_fire.jpg')];

Page({
  data: {
    nick: '', avatar: '',
    fabRoom: false,              // 悬浮钮形态：true=回房间 false=进房间
    fabX: 0, fabY: 0,            // 悬浮钮位置（可拖动，本地记忆）
    showQuickJoin: false, quickCode: '', joinSpec: false,   // joinSpec：快速进房勾了「只旁观」
    showAbout: false,            // 关于我们弹窗
    showFb: false, fbType: '', fbText: '', fbSending: false, showFbOk: false,   // 意见反馈弹窗 / 提交成功
    fbOkText: '谢谢你愿意花时间告诉我们！\n每一条反馈我们都会认真看，\n努力把《群本玩》做得更好玩 💛',
    fbTypes: ['🐞 遇到 Bug', '🚧 进行不下去', '🎨 界面太丑', '🤔 不会玩', '😤 单纯想发泄'],
    ver: VER,
    aboutText: ABOUT_TEXT,
    manShift: '', bgShift: '',   // 陀螺仪视差位移(裸眼3D)
    bg: gimg('hero_bg.jpg'), bgTh: gth('hero_bg.jpg'), bgOk: false,           // 全屏夜幕背景
    heroMan: gimg('hero_man.png'), heroManTh: gth('hero_man.png'), heroOk: false, // 侦探立绘
    games: [
      { id: 'spy',  name: '谁是卧底', ico: '🎩', d1: '隐藏身份', d2: '智胜全场', count: '8.7k', c: '#ff5c8a', img: gimg('chain.jpg'), th: gth('chain.jpg'), ok: false },
      { id: 'wolf', name: '狼人杀',   ico: '🐺', d1: '天黑闭眼', d2: '揪出狼人', count: '5.2k', c: '#ff7a45', img: gimg('spy.jpg'), th: gth('spy.jpg'), ok: false },
      { id: 'soup', name: '海龟汤',   ico: '🥣', d1: '脑洞提问', d2: '神奇汤面', count: '6.3k', c: '#4db8ff', img: gimg('soup.jpg'), th: gth('soup.jpg'), ok: false },
      { id: 'bomb', name: '数字炸弹', ico: '💣', d1: '猜数字',   d2: '别踩雷',   count: '9.1k', c: '#ffce54', img: gimg('bomb_fire.jpg'), th: gth('bomb_fire.jpg'), ok: false },
    ],
    // 资料弹窗：只有用户自己点「Hi，昵称」才打开，任何流程都不会自动弹（审核红线）
    needNickTip: false,
    needLogin: false, loginNick: '', loginAvatar: '', loginGender: '', loginUploading: false,
  },

  // 云图加载完成 → 淡入盖过缩略图
  onBgLoad() { this.setData({ bgOk: true }); },
  onHeroLoad() { this.setData({ heroOk: true }); },
  onCardLoad(e) { this.setData({ [`games[${e.currentTarget.dataset.i}].ok`]: true }); },

  // 缓存链接/本地文件坏了 → 清缓存，退回 https 原始地址重新加载
  onBgErr() { IMGCACHE.invalidate(BG_FID); if (this.data.bg !== BG_FID) this.setData({ bg: BG_FID }); },
  onHeroErr() { IMGCACHE.invalidate(MAN_FID); if (this.data.heroMan !== MAN_FID) this.setData({ heroMan: MAN_FID }); },
  onCardErr(e) {
    const i = e.currentTarget.dataset.i;
    IMGCACHE.invalidate(GAME_FIDS[i]);
    if (this.data.games[i] && this.data.games[i].img !== GAME_FIDS[i]) this.setData({ [`games[${i}].img`]: GAME_FIDS[i] });
  },

  onLoad() {
    this._resolveImgs();
    // 悬浮钮初始位置：上次拖到哪就在哪（越界则收回屏内），默认右下角
    const si = wx.getSystemInfoSync();
    const size = (si.windowWidth / 750) * 96;
    this._fabMaxX = si.windowWidth - size;
    this._fabMaxY = si.windowHeight - size;
    const saved = wx.getStorageSync('hubFabPos');
    this.setData({
      fabX: saved ? Math.max(0, Math.min(saved.x, this._fabMaxX)) : this._fabMaxX - 12,
      fabY: saved ? Math.max(0, Math.min(saved.y, this._fabMaxY)) : this._fabMaxY - 60,
    });
  },

  // 拖动悬浮钮：catch 触摸事件防页面跟着滚；位移超过 5px 才算拖动，避免点击时的抖动被误判
  onFabStart(e) {
    const t = e.touches[0];
    this._fabDrag = { dx: t.clientX - this.data.fabX, dy: t.clientY - this.data.fabY, sx: t.clientX, sy: t.clientY };
    this._fabMoved = false;
  },
  onFabMove(e) {
    const d = this._fabDrag;
    if (!d) return;
    const t = e.touches[0];
    if (!this._fabMoved && Math.abs(t.clientX - d.sx) < 5 && Math.abs(t.clientY - d.sy) < 5) return;
    this._fabMoved = true;
    this.setData({
      fabX: Math.max(0, Math.min(t.clientX - d.dx, this._fabMaxX)),
      fabY: Math.max(0, Math.min(t.clientY - d.dy, this._fabMaxY)),
    });
  },
  onFabDrop() {
    if (!this._fabDrag) return;
    this._fabDrag = null;
    if (this._fabMoved) return wx.setStorageSync('hubFabPos', { x: this.data.fabX, y: this.data.fabY });
    this.fabTap();   // 没拖动过 = 点击（不依赖 tap 合成，避免被 catch 干扰）
  },
  // 云图走本地缓存：首次下载落盘，之后进大厅直接读本地文件，不再重复加载
  _resolveImgs() {
    IMGCACHE.resolve([BG_FID, MAN_FID].concat(GAME_FIDS), (map) => {
      const d = {};
      if (map[BG_FID] && map[BG_FID] !== this.data.bg) d.bg = map[BG_FID];
      if (map[MAN_FID] && map[MAN_FID] !== this.data.heroMan) d.heroMan = map[MAN_FID];
      this.data.games.forEach((g, i) => {
        const u = map[GAME_FIDS[i]];
        if (u && u !== g.img) d[`games[${i}].img`] = u;
      });
      if (Object.keys(d).length) this.setData(d);
    });
  },

  onShow() {
    app.ensureProfile();   // 首页即保存默认昵称+头像（用户改过的不覆盖）
    const savedNick = wx.getStorageSync('nick') || '';
    const savedAvatar = wx.getStorageSync('avatar') || '';
    // 大厅不拦人：进来就能逛，资料改到「真正要进局」时才要（审核红线：不得在体验前强制填资料）
    this.setData({
      nick: savedNick || '群友',
      avatar: savedAvatar,
      // 昵称还是系统默认的 → 首页一直用小手指着「Hi，昵称」提醒改。
      // 不能改成弹窗：2026-11-27 审核第二次打回就是因为玩游戏时弹资料窗。
      needNickTip: app.isDefaultNick(),
    });
    const jb = app.getSession && app.getSession();
    const sp = app.getSpySession && app.getSpySession();
    const wf = app.getWolfSession && app.getWolfSession();
    this.setData({ fabRoom: !!((jb && jb.roomId) || (sp && sp.roomId) || (wf && wf.roomId)) });
    // 有未退出的对局 → 自动续上。只在启动后第一次生效：
    // 从房间点 home 回大厅时不再弹回去，悬浮钮可随时回房
    if (!app.globalData.roomAutoResumed) {
      if (jb && jb.roomId) {
        app.globalData.roomAutoResumed = true;
        return wx.reLaunch({ url: `/pages/room/room?roomId=${jb.roomId}&roomCode=${jb.roomCode}` });
      }
      if (sp && sp.roomId) {
        app.globalData.roomAutoResumed = true;
        return wx.reLaunch({ url: '/pages/spy/spy?resume=1' });
      }
      if (wf && wf.roomId) {
        app.globalData.roomAutoResumed = true;
        return wx.reLaunch({ url: '/pages/wolf/wolf?resume=1' });
      }
    }
  },

  // 点「Hi，昵称」→ 打开同一个资料弹窗改头像昵称，带上当前值
  editProfile() {
    if (app.getTestUid()) return;
    this.setData({
      needLogin: true,
      loginAvatar: app.isDefaultAvatar() ? '' : wx.getStorageSync('avatar'),
      loginNick: wx.getStorageSync('nick') || '',
      loginGender: wx.getStorageSync('gender') || '',
    });
  },

  // 关掉资料弹窗。弹窗现在只由用户自己点「Hi，昵称」打开，关掉就是关掉。
  closeLogin() {
    app.track('profile_close', { action: 'skip' });
    this.setData({ needLogin: false });
  },

  // ── 关于我们 ──
  showAbout() { this.setData({ showAbout: true }); },
  hideAbout() { this.setData({ showAbout: false }); },

  // ── 意见反馈：存埋点流水（track 的值截断 100 字，所以输入框也限 100） ──
  showFb() { this.setData({ showFb: true, fbType: '', fbText: '' }); },
  hideFb() { this.setData({ showFb: false }); },
  pickFb(e) { this.setData({ fbType: e.currentTarget.dataset.t }); },
  onFbText(e) { this.setData({ fbText: e.detail.value }); },
  // 不用 app.track：那是 fire-and-forget，存没存上都不知道。这里等服务器回 ok 才算成功
  async sendFb() {
    const { fbType, fbText, fbSending } = this.data;
    if (fbSending) return;
    if (!fbType) return wx.showToast({ title: '先选一个类型', icon: 'none' });
    this.setData({ fbSending: true });
    try {
      const r = await app.callGame({ action: 'track', name: 'feedback', data: { type: fbType, text: fbText.trim(), ver: VER } });
      const res = r.result || {};
      if (res.limited) { this.setData({ fbSending: false }); return wx.showToast({ title: res.msg, icon: 'none' }); }
      if (!res.ok) throw new Error('not ok');
      this.setData({ showFb: false, showFbOk: true });
    } catch (e) {
      wx.showToast({ title: '网络开小差了，再点一次试试', icon: 'none' });   // 弹窗和内容都留着
    }
    this.setData({ fbSending: false });
  },
  hideFbOk() { this.setData({ showFbOk: false }); },
  copyMail() {
    wx.setClipboardData({ data: MAIL, success: () => wx.showToast({ title: '邮箱已复制', icon: 'none' }) });
  },

  // ── 资料设置：头像 → 昵称 → 性别，每步可跳过 ──
  noop() {},
  onLoginAvatar(e) {
    const tmp = e.detail.avatarUrl;
    // 预览一直用本地临时图（不换 src，避免上传成功后切云端链接重新加载时闪一下）
    this.setData({ loginAvatar: tmp, loginUploading: true });
    wx.setStorageSync('avatar', tmp);   // 先兜底存本地路径
    app.uploadFile({ filePath: tmp }).then((r) => {
      this._avatarFid = r.fileID;         // 真正的 fileID 留到 loginDone 时落库
      wx.setStorageSync('avatar', r.fileID);
      this.setData({ loginUploading: false });
    }).catch(() => {
      this.setData({ loginUploading: false });   // 上传失败：storage 里已是本地路径，兜底可用
    });
  },
  onLoginNick(e) { this.setData({ loginNick: e.detail.value }); },
  pickLoginGender(e) { this.setData({ loginGender: e.currentTarget.dataset.g }); },

  loginDone() {
    if (this.data.loginUploading) return wx.showToast({ title: '头像上传中…', icon: 'none' });
    const nick = (this.data.loginNick || '').trim().slice(0, 8);
    // 昵称、头像、性别全都可以留空：空着就沿用 ensureProfile 补的默认值，照样进得去
    if (nick) { wx.setStorageSync('nick', nick); wx.setStorageSync('nickSet', 1); }
    app.track('profile_close', { action: nick ? 'done' : 'empty' });
    if (this.data.loginGender) wx.setStorageSync('gender', this.data.loginGender);
    app.ensureProfile();
    app.syncProfileToRoom();
    this.setData({ needLogin: false });
    this.onShow();                      // 顺手刷新昵称/头像和小手提示
  },

  // ── 悬浮钮：有房回房，没房快速进房 ──
  fabTap() {
    const jb = app.getSession && app.getSession();
    if (jb && jb.roomId) return wx.reLaunch({ url: `/pages/room/room?roomId=${jb.roomId}&roomCode=${jb.roomCode}` });
    const sp = app.getSpySession && app.getSpySession();
    if (sp && sp.roomId) return wx.navigateTo({ url: '/pages/spy/spy?resume=1' });
    const wf = app.getWolfSession && app.getWolfSession();
    if (wf && wf.roomId) return wx.navigateTo({ url: '/pages/wolf/wolf?resume=1' });
    this.setData({ showQuickJoin: true, quickCode: '', joinSpec: false });
  },
  toggleJoinSpec() { this.setData({ joinSpec: !this.data.joinSpec }); },
  hideQuickJoin() { this.setData({ showQuickJoin: false }); },
  onQuickInput(e) {
    const v = e.detail.value.replace(/\D/g, '').slice(0, 4);
    this.setData({ quickCode: v });
    if (v.length === 4) {
      this.setData({ showQuickJoin: false });
      this._quickJoin(v, this.data.joinSpec);
    }
  },
  // 按房间类型分流：卧底 → spy 页；剧本杀 → room 页
  async _quickJoin(code, spectator) {
    if (app.blockIfInRoom()) return;
    const nick = wx.getStorageSync('nick') || '玩家';
    let res;
    try {
      res = await app.runOnce('hubJoin', () => app.callGame({
        action: 'join', roomCode: String(code), spectator: !!spectator,
        nick, avatar: wx.getStorageSync('avatar') || '', gender: wx.getStorageSync('gender') || '',
      }), '进入中');
    } catch (e) { return wx.showToast({ title: '网络异常，请重试', icon: 'none' }); }
    const r = res && res.result;
    if (!r || !r.ok) return wx.showToast({ title: (r && r.msg) || '加入失败', icon: 'none' });
    if (r.gameType === 'spy') {
      app.saveSpySession({ roomId: r.roomId, roomCode: r.roomCode });
      return wx.navigateTo({ url: '/pages/spy/spy?resume=1' });   // 加入成功直接进房,不停大厅
    }
    if (r.gameType === 'wolf') {
      app.saveWolfSession({ roomId: r.roomId, roomCode: r.roomCode });
      return wx.navigateTo({ url: '/pages/wolf/wolf?resume=1' });
    }
    return wx.reLaunch({ url: `/pages/room/room?roomId=${r.roomId}&roomCode=${r.roomCode}` });
  },
  onHide() { this._stopParallax(); },
  onUnload() { this._stopParallax(); },

  // 裸眼3D视差：以进入时的握持姿态为基准，倾斜差驱动立绘正向、背景反向微移
  _startParallax() {
    if (this._pl) return;
    this._pl = true;
    this._plBase = null;
    this._sx = 0; this._sy = 0;   // 低通滤波后的平滑值
    this._onMotion = (res) => {
      if (this._plBase === null) this._plBase = { b: res.beta, g: res.gamma };
      const now = Date.now();
      if (now - (this._plT || 0) < 50) return;   // 节流 ~20fps，配合 CSS transition 平滑
      this._plT = now;
      const clamp = (v) => Math.max(-1, Math.min(1, v));
      const dx = clamp((res.gamma - this._plBase.g) / 25);  // 左右倾
      const dy = clamp((res.beta - this._plBase.b) / 25);   // 前后倾
      // 低通滤波抹掉传感器噪声：只跟随趋势，不跟随手抖
      this._sx = this._sx * 0.75 + dx * 0.25;
      this._sy = this._sy * 0.75 + dy * 0.25;
      // 量化到 1px 步长：静止时数值不变 → 不触发 setData → 画面纹丝不动
      const mx = Math.round(this._sx * 14), my = Math.round(this._sy * 8);
      const manShift = `translate(${mx}px, ${my}px)`;
      if (manShift === this._plLast) return;
      this._plLast = manShift;
      this.setData({
        manShift,
        bgShift: `translate(${-Math.round(this._sx * 6)}px, ${-Math.round(this._sy * 4)}px) scale(1.02)`,
      });
    };
    wx.startDeviceMotionListening({ interval: 'ui' });
    wx.onDeviceMotionChange(this._onMotion);
  },
  _stopParallax() {
    if (!this._pl) return;
    this._pl = false;
    wx.offDeviceMotionChange(this._onMotion);
    wx.stopDeviceMotionListening();
  },

  tapCard(e) {
    e.currentTarget.dataset.main ? this.goScripts() : this.goGame();
  },
  goScripts() {
    app.track('game_enter', { game: 'jbs' });
    wx.navigateTo({ url: '/pages/index/index' });
  },
  goGame(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset.game;
    app.track('game_enter', { game: id });
    if (id === 'bomb') return wx.navigateTo({ url: '/pages/bomb/bomb' });
    if (id === 'soup') return wx.navigateTo({ url: '/pages/soup/soup' });
    // 卧底/狼人杀：已在房间里 → 带 resume=1 直达房间，否则进大厅
    if (id === 'spy') {
      const sp = app.getSpySession && app.getSpySession();
      return wx.navigateTo({ url: '/pages/spy/spy' + (sp && sp.roomId ? '?resume=1' : '') });
    }
    if (id === 'wolf') {
      const wf = app.getWolfSession && app.getWolfSession();
      return wx.navigateTo({ url: '/pages/wolf/wolf' + (wf && wf.roomId ? '?resume=1' : '') });
    }
    wx.showToast({ title: '即将上线，敬请期待', icon: 'none' });
  },
  soon() { wx.showToast({ title: '即将上线', icon: 'none' }); },
  goMe() { wx.navigateTo({ url: '/pages/profile/profile' }); },   // 点头像 → 个人资料页

  onShareAppMessage() { return { title: rnd(TITLES), path: '/pages/hub/hub', imageUrl: rnd(IMGS) }; },
  onShareTimeline() { return { title: rnd(TITLES), imageUrl: rnd(IMGS) }; },
});
