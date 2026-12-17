/**
 * 我的 — 宝宝管理
 */
const babyService = require('../../services/baby')
const subscribeService = require('../../services/subscribe')
const { genderText } = require('../../utils/format')

const GENDER_OPTIONS = ['未知', '男宝', '女宝']
const RELATION_OPTIONS = ['妈妈', '爸爸', '爷爷', '奶奶', '外公', '外婆', '月嫂', '其他']

Page({
  data: {
    babies: [],
    currentBabyId: null,

    // 添加/编辑弹窗
    showSheet: false,
    editingId: null,
    babyName: '',
    babyGender: 0,
    babyBirthday: '',
    genderOptions: GENDER_OPTIONS,
    relationOptions: RELATION_OPTIONS,
    myRelationIndex: 0,

    submitting: false,

    // 游客模式：未登录只展示登录引导
    guest: false,

    // 订阅消息提醒
    subEnabled: false,
    subQuota: 0,
  },

  onShow() {
    // 游客模式：未登录不请求后端
    if (!wx.getStorageSync('access_token')) {
      this.setData({ guest: true, babies: [], currentBabyId: null })
      return
    }
    this.refresh()
    this.loadSubscribeStatus()
  },

  /** 加载订阅消息状态（失败静默，不影响页面） */
  async loadSubscribeStatus() {
    try {
      const info = await subscribeService.scenes(true)
      const quota = ((info && info.scenes) || []).reduce((n, s) => n + (s.quota || 0), 0)
      this.setData({ subEnabled: !!(info && info.enabled), subQuota: quota })
    } catch (e) {
      // 服务端未配置/版本落后时静默，不展示卡片异常
      this.setData({ subEnabled: false, subQuota: 0 })
    }
  },

  /** 用户手势触发订阅授权（切面能力的前端入口） */
  async onEnableSubscribe() {
    try {
      const result = await subscribeService.authorize()
      if (!result.enabled) {
        wx.showToast({ title: result.tip || '提醒暂未开放', icon: 'none' })
        return
      }
      if (result.granted > 0) {
        wx.showToast({ title: `已开启 ${result.granted} 条提醒`, icon: 'success' })
      } else {
        wx.showToast({ title: result.tip || '已取消', icon: 'none' })
      }
      this.loadSubscribeStatus()
    } catch (e) {
      wx.showToast({ title: '开启失败，请重试', icon: 'none' })
    }
  },

  /** 游客模式去登录 */
  goLogin() {
    wx.navigateTo({ url: '/pages/login/login' })
  },

  async refresh() {
    try {
      const data = await babyService.list()
      const babies = (data.list || []).map((b) => ({
        ...b,
        genderText: genderText(b.gender),
      }))
      this.setData({ babies, currentBabyId: data.currentBabyId })
    } catch (err) {
      console.error('[mine] 加载失败:', err)
      wx.showToast({ title: err.message || '加载失败', icon: 'none' })
    }
  },

  /** 切换当前宝宝 */
  async onSelectBaby(e) {
    const id = e.currentTarget.dataset.id
    if (id === this.data.currentBabyId) return
    try {
      await babyService.select(id)
      await this.refresh()
      wx.showToast({ title: '已切换', icon: 'none' })
    } catch (err) {
      wx.showToast({ title: err.message || '切换失败', icon: 'none' })
    }
  },

  // ============ 添加 / 编辑宝宝 ============

  openAdd() {
    this.setData({
      showSheet: true,
      editingId: null,
      babyName: '',
      babyGender: 0,
      babyBirthday: '',
      myRelationIndex: 0,
    })
  },

  openEdit(e) {
    const { id, name, gender, birthday, relation } = e.currentTarget.dataset
    const idx = RELATION_OPTIONS.indexOf(relation)
    this.setData({
      showSheet: true,
      editingId: id,
      babyName: name || '',
      babyGender: parseInt(gender) || 0,
      babyBirthday: birthday || '',
      myRelationIndex: idx >= 0 ? idx : 0,
    })
  },

  closeSheet() {
    this.setData({ showSheet: false })
  },

  onNameInput(e) {
    this.setData({ babyName: e.detail.value })
  },

  onGenderChange(e) {
    this.setData({ babyGender: parseInt(e.detail.value) })
  },

  onBirthdayChange(e) {
    this.setData({ babyBirthday: e.detail.value })
  },

  onMyRelationChange(e) {
    this.setData({ myRelationIndex: parseInt(e.detail.value) })
  },

  async submitBaby() {
    const { babyName, babyGender, babyBirthday, editingId, myRelationIndex } = this.data
    const name = (babyName || '').trim()
    const relation = RELATION_OPTIONS[myRelationIndex] || ''

    if (!name) {
      wx.showToast({ title: '请输入宝宝昵称', icon: 'none' })
      return
    }

    this.setData({ submitting: true })
    try {
      if (editingId) {
        await babyService.update(editingId, { name, gender: babyGender, birthday: babyBirthday || null })
        // 后端版本落后时该接口可能 404，不能因此让名字保存失败
        let relSaved = true
        try {
          await babyService.updateMyRelation(editingId, relation)
        } catch (relErr) {
          console.warn('[mine] 称谓保存失败:', relErr)
          relSaved = false
        }
        wx.showToast({ title: relSaved ? '已保存' : '名字已保存，称谓保存失败', icon: 'none' })
      } else {
        await babyService.create({ name, gender: babyGender, birthday: babyBirthday || null, relation })
        wx.showToast({ title: '宝宝已添加', icon: 'none' })
      }
      this.setData({ showSheet: false })
      await this.refresh()
    } catch (err) {
      wx.showToast({ title: err.message || '保存失败', icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  },

  onDeleteBaby(e) {
    const { id, name } = e.currentTarget.dataset
    wx.showModal({
      title: '删除宝宝',
      content: `确定删除「${name}」吗？该宝宝的全部记录数据也会一并删除，且不可恢复。`,
      success: async (res) => {
        if (!res.confirm) return
        try {
          await babyService.remove(id)
          wx.showToast({ title: '已删除', icon: 'none' })
          await this.refresh()
        } catch (err) {
          wx.showToast({ title: err.message || '删除失败', icon: 'none' })
        }
      },
    })
  },

  /** 移除已存在的宝宝（从当前账号列表移除） */
  onLeaveBaby(e) {
    const { id, name } = e.currentTarget.dataset
    wx.showModal({
      title: '移除宝宝',
      content: `确定不再显示「${name}」吗？移除后该宝宝将从当前账号列表中消失。`,
      success: async (res) => {
        if (!res.confirm) return
        try {
          await babyService.leave(id)
          wx.showToast({ title: '已移除', icon: 'none' })
          await this.refresh()
        } catch (err) {
          wx.showToast({ title: err.message || '移除失败', icon: 'none' })
        }
      },
    })
  },

  // ============ 账号 ============

  /** 查看《用户服务协议》全文 */
  openUserAgreement() {
    wx.navigateTo({ url: '/pages/agreement/agreement?type=user' })
  },

  /** 查看《隐私政策》全文 */
  openPrivacyAgreement() {
    wx.navigateTo({ url: '/pages/agreement/agreement?type=privacy' })
  },

  onLogout() {
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新微信登录，已记录的宝宝数据不会丢失。',
      success: (res) => {
        if (!res.confirm) return
        const app = getApp()
        if (app && app.logout) {
          app.logout()
        } else {
          wx.removeStorageSync('access_token')
          wx.reLaunch({ url: '/pages/login/login' })
        }
      },
    })
  },
})
