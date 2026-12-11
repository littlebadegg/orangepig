/**
 * 我的 — 宝宝管理 + 家人共享
 */
const babyService = require('../../services/baby')
const { genderText } = require('../../utils/format')

const GENDER_OPTIONS = ['未知', '男宝', '女宝']
const RELATION_OPTIONS = ['妈妈', '爸爸', '爷爷', '奶奶', '外公', '外婆', '月嫂', '其他家人']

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

    // 家人弹窗
    showFamily: false,
    familyBabyId: null,
    familyBabyName: '',
    familyIsOwner: false,
    inviteCode: '',
    contactPhone: '',
    bindPhoneValue: '',
    members: [],

    // 加入宝宝弹窗（joinMode: phone 手机号 / code 邀请码）
    showJoin: false,
    joinMode: 'phone',
    joinCode: '',
    joinPhoneValue: '',
    joinRelationIndex: 1,

    submitting: false,

    // 游客模式：未登录只展示登录引导
    guest: false,
  },

  onShow() {
    // 游客模式：未登录不请求后端
    if (!wx.getStorageSync('access_token')) {
      this.setData({ guest: true, babies: [], currentBabyId: null })
      return
    }
    this.refresh()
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
      // 带出当前称谓，方便修改或补充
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

    if (!name) {
      wx.showToast({ title: '请输入宝宝昵称', icon: 'none' })
      return
    }

    this.setData({ submitting: true })
    try {
      const payload = {
        name,
        gender: babyGender,
        birthday: babyBirthday || null,
      }
      if (editingId) {
        await babyService.update(editingId, payload)
        // 称谓也一并保存（补充/修改自己是宝宝的谁）
        // 后端版本落后时该接口可能 404，不能因此让名字保存失败
        let relSaved = true
        try {
          await babyService.updateMyRelation(editingId, RELATION_OPTIONS[myRelationIndex] || '')
        } catch (relErr) {
          console.warn('[mine] 称谓保存失败:', relErr)
          relSaved = false
        }
        wx.showToast({ title: relSaved ? '已保存' : '名字已保存，称谓保存失败', icon: 'none' })
      } else {
        payload.relation = RELATION_OPTIONS[myRelationIndex] || ''
        await babyService.create(payload)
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
      content: `确定删除「${name}」吗？家人也会失去这个宝宝的访问权限。`,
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

  // ============ 家人共享 ============

  async openFamily(e) {
    const { id, name } = e.currentTarget.dataset
    this.setData({
      showFamily: true,
      familyBabyId: id,
      familyBabyName: name,
      members: [],
      inviteCode: '',
      contactPhone: '',
      bindPhoneValue: '',
    })

    try {
      const data = await babyService.members(id)
      this.setData({
        members: data.list || [],
        familyIsOwner: !!data.isOwner,
        inviteCode: data.inviteCode || '',
        contactPhone: data.contactPhone || '',
        bindPhoneValue: data.contactPhone || '',
      })

      // 老宝宝可能还没有邀请码，创建者打开时补一个
      if (data.isOwner && !data.inviteCode) {
        const inv = await babyService.invite(id)
        this.setData({ inviteCode: inv.inviteCode })
      }
    } catch (err) {
      wx.showToast({ title: err.message || '加载成员失败', icon: 'none' })
    }
  },

  closeFamily() {
    this.setData({ showFamily: false })
  },

  copyCode() {
    const { inviteCode } = this.data
    if (!inviteCode) return
    wx.setClipboardData({
      data: inviteCode,
      success: () => wx.showToast({ title: '家庭码已复制', icon: 'none' }),
    })
  },

  onBindPhoneInput(e) {
    this.setData({ bindPhoneValue: e.detail.value })
  },

  /** 创建者登记 / 修改家庭手机号 */
  async submitBindPhone() {
    const phone = (this.data.bindPhoneValue || '').replace(/[\s\-+]/g, '')
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      wx.showToast({ title: '请输入正确的 11 位手机号', icon: 'none' })
      return
    }
    this.setData({ submitting: true })
    try {
      await babyService.bindPhone(this.data.familyBabyId, phone)
      this.setData({ contactPhone: phone })
      wx.showToast({ title: '已登记', icon: 'none' })
    } catch (err) {
      wx.showToast({ title: err.message || '登记失败', icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  },

  onRemoveMember(e) {
    const { uid, name } = e.currentTarget.dataset
    wx.showModal({
      title: '移除成员',
      content: `确定把「${name}」移出这个宝宝吗？TA 将不能再查看和记录。`,
      success: async (res) => {
        if (!res.confirm) return
        try {
          await babyService.removeMember(this.data.familyBabyId, uid)
          wx.showToast({ title: '已移除', icon: 'none' })
          const data = await babyService.members(this.data.familyBabyId)
          this.setData({ members: data.list || [] })
          await this.refresh()
        } catch (err) {
          wx.showToast({ title: err.message || '移除失败', icon: 'none' })
        }
      },
    })
  },

  /** 修改自己在宝宝里的称谓（家人弹窗里「改称呼」） */
  async onMyRelationEdit(e) {
    const { uid } = e.currentTarget.dataset
    const index = parseInt(e.detail.value)
    const relation = RELATION_OPTIONS[index]
    if (!uid || !relation) return

    try {
      await babyService.updateRelation(this.data.familyBabyId, uid, relation)
      wx.showToast({ title: `已改为${relation}`, icon: 'none' })
      const data = await babyService.members(this.data.familyBabyId)
      this.setData({ members: data.list || [] })
      await this.refresh()
    } catch (err) {
      wx.showToast({ title: err.message || '修改失败', icon: 'none' })
    }
  },

  /** 列表里的「退出」 */
  onLeaveBaby(e) {
    const { id, name } = e.currentTarget.dataset
    this.confirmLeave(id, name)
  },

  /** 家人弹窗里的「退出」 */
  onLeaveFromSheet() {
    this.confirmLeave(this.data.familyBabyId, this.data.familyBabyName)
  },

  confirmLeave(id, name) {
    wx.showModal({
      title: '退出',
      content: `确定退出「${name}」吗？之后需要重新验证加入。`,
      success: async (res) => {
        if (!res.confirm) return
        try {
          await babyService.leave(id)
          this.setData({ showFamily: false })
          wx.showToast({ title: '已退出', icon: 'none' })
          await this.refresh()
        } catch (err) {
          wx.showToast({ title: err.message || '退出失败', icon: 'none' })
        }
      },
    })
  },

  // ============ 加入宝宝（手机号 / 家庭码）============

  openJoin() {
    this.setData({
      showJoin: true,
      joinMode: 'phone',
      joinCode: '',
      joinPhoneValue: '',
      joinRelationIndex: 1,
    })
  },

  closeJoin() {
    this.setData({ showJoin: false })
  },

  switchJoinMode(e) {
    this.setData({ joinMode: e.currentTarget.dataset.mode })
  },

  onJoinCodeInput(e) {
    this.setData({ joinCode: e.detail.value })
  },

  onJoinPhoneInput(e) {
    this.setData({ joinPhoneValue: e.detail.value })
  },

  onJoinRelationChange(e) {
    this.setData({ joinRelationIndex: parseInt(e.detail.value) })
  },

  async submitJoin() {
    const { joinMode, joinCode, joinPhoneValue, joinRelationIndex } = this.data
    const relation = RELATION_OPTIONS[joinRelationIndex] || ''

    let payload
    if (joinMode === 'phone') {
      const phone = (joinPhoneValue || '').replace(/[\s\-+]/g, '')
      if (!/^1[3-9]\d{9}$/.test(phone)) {
        wx.showToast({ title: '请输入正确的 11 位手机号', icon: 'none' })
        return
      }
      payload = { phone, relation }
    } else {
      const code = (joinCode || '').trim().toUpperCase()
      if (code.length !== 6) {
        wx.showToast({ title: '请输入 6 位家庭码', icon: 'none' })
        return
      }
      payload = { code, relation }
    }

    this.setData({ submitting: true })
    try {
      const baby = joinMode === 'phone'
        ? await babyService.joinPhone(payload)
        : await babyService.join(payload)
      this.setData({ showJoin: false })
      wx.showToast({ title: `已加入 ${baby.name}`, icon: 'none' })
      await this.refresh()
    } catch (err) {
      wx.showToast({ title: err.message || '加入失败', icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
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

  // ============ 家庭协作分享 ============

  onShareAppMessage() {
    const { inviteCode, familyBabyName } = this.data
    if (inviteCode) {
      return {
        title: `邀请你协作记录${familyBabyName || '宝宝'}的喂养数据`,
        path: `/pages/invite/invite?code=${inviteCode}`,
      }
    }
    return {
      title: '橙猪宝宝记 — 喂养数据统计工具',
      path: '/pages/record/record',
    }
  },
})
