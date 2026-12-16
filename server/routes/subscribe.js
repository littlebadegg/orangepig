/**
 * 订阅消息路由（切面能力的对外入口）
 *
 * GET  /api/subscribe/scenes  — 当前可授权的场景列表 + 各自剩余额度（需登录）
 * POST /api/subscribe/grant   — 上报前端 wx.requestSubscribeMessage 的授权结果 { scenes: [...] }
 *
 * 说明：本路由只维护「额度」这一份订阅自身的数据，不触碰任何业务记录。
 * 微信规定一次性订阅必须由用户手势触发授权，故前端在「我的」页按钮里调用，
 * 授权成功后把同意的场景上报到这里，后端 +1 额度；切面在合适时机消耗额度下发。
 */
const express = require('express')
const router = express.Router()
const { auth } = require('../middleware/auth')
const subscribe = require('../utils/subscribe-message')

// 场景中文说明（前端展示用）
const SCENE_META = {
  vaccine: { label: '疫苗到期提醒', desc: '宝宝下次免费疫苗前主动提醒' },
  missed: { label: '断记提醒', desc: '几天没记录时温柔提醒你回来' },
  daily: { label: '每日回顾', desc: '每天一条养育小结' },
}

/** 可授权场景（仅返回配了模板 ID 的，前端据此请求授权） */
router.get('/scenes', auth, async (req, res) => {
  try {
    const list = await subscribe.scenesForUser(req.userId)
    const scenes = list.map((s) => ({
      scene: s.scene,
      ...(SCENE_META[s.scene] || { label: s.scene, desc: '' }),
      quota: s.quota,
      templateId: subscribe.templateIdOf(s.scene), // 供前端 wx.requestSubscribeMessage 使用
    }))
    const configured = subscribe.isConfigured()
    res.apiSuccess({
      enabled: !!configured,
      scenes,
      tip: configured
        ? ''
        : '订阅消息尚未启用（服务端未配置微信模板），可在应用内正常记录，暂不会收到提醒。',
    })
  } catch (err) {
    res.apiError('获取订阅场景失败', -1, 500)
  }
})

/**
 * 上报授权结果
 * body: { scenes: ['vaccine', 'missed'] }  — 用户在 wx.requestSubscribeMessage 同意的场景
 * 也可以直接传微信返回的 tmplId 数组，这里统一按「场景 key」记账。
 */
router.post('/grant', auth, async (req, res) => {
  try {
    const scenes = Array.isArray(req.body && req.body.scenes) ? req.body.scenes : []
    const granted = []
    for (const scene of scenes) {
      if (Object.prototype.hasOwnProperty.call(SCENE_META, scene)) {
        const ok = await subscribe.grant(req.userId, scene)
        if (ok) granted.push(scene)
      }
    }
    res.apiSuccess({ granted })
  } catch (err) {
    res.apiError('保存订阅授权失败', -1, 500)
  }
})

module.exports = router
