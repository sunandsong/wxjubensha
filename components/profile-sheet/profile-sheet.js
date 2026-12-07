// 资料弹窗（头像 / 昵称 / 性别）。首页「Hi，昵称」、建房前、点准备前共用这一个。
// 用法：页面 wxml 放 <profile-sheet id="profileSheet" />，
//   this.selectComponent('#profileSheet').open({ ... }).then(saved => ...)
// open 返回 Promise<boolean>：点保存 = true，点取消 = false。
// required=true（建房/准备前）：没填昵称不让保存，只能填或者取消。
const app = getApp();

Component({
  data: {
    show: false, avatar: '', nick: '', gender: '', uploading: false,
    sub: '', confirmText: '保存', required: false,
  },

  methods: {
    noop() {},

    open({ sub = '用微信头像和昵称，点一下就好', confirmText = '保存', required = false } = {}) {
      // 必填模式下，没自己设过昵称就不预填默认的「玩家23」，免得直接点保存糊弄过去
      const keepNick = !required || !app.isDefaultNick();
      this.setData({
        show: true, sub, confirmText, required, uploading: false,
        avatar: app.isDefaultAvatar() ? '' : wx.getStorageSync('avatar'),
        nick: keepNick ? (wx.getStorageSync('nick') || '') : '',
        gender: wx.getStorageSync('gender') || '',
      });
      if (this._resolve) this._resolve(false);   // 上一次没关就又打开：旧的算取消
      return new Promise((resolve) => { this._resolve = resolve; });
    },

    _close(saved) {
      this.setData({ show: false });
      const r = this._resolve;
      this._resolve = null;
      if (r) r(saved);
    },

    onAvatar(e) {
      const tmp = e.detail.avatarUrl;
      // 预览一直用本地临时图（不换 src，避免上传成功后切云端链接重新加载时闪一下）
      this.setData({ avatar: tmp, uploading: true });
      wx.setStorageSync('avatar', tmp);   // 先兜底存本地路径
      app.uploadFile({ filePath: tmp }).then((r) => {
        wx.setStorageSync('avatar', r.fileID);
        this.setData({ uploading: false });
      }).catch(() => {
        this.setData({ uploading: false });   // 上传失败：storage 里已是本地路径，兜底可用
      });
    },
    onNick(e) { this.setData({ nick: e.detail.value }); },
    pickGender(e) { this.setData({ gender: e.currentTarget.dataset.g }); },

    async done() {
      if (this.data.uploading) return wx.showToast({ title: '头像上传中…', icon: 'none' });
      const nick = (this.data.nick || '').trim().slice(0, 8);
      if (this.data.required && !nick) return wx.showToast({ title: '先填个昵称', icon: 'none' });
      // 非必填（首页自己点开的）：昵称、头像、性别都可以留空，空着就沿用默认值
      if (nick) { wx.setStorageSync('nick', nick); wx.setStorageSync('nickSet', 1); }
      app.track('profile_close', { action: nick ? 'done' : 'empty' });
      if (this.data.gender) wx.setStorageSync('gender', this.data.gender);
      app.ensureProfile();
      await app.syncProfileToRoom();
      this._close(true);
    },

    cancel() {
      app.track('profile_close', { action: 'skip' });
      this._close(false);
    },
  },
});
