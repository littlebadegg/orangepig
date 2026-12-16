/**
 * 订阅消息发送工具（一次性订阅）
 *
 * 设计原则（切面的一部分，绝不主流程）：
 *  - 所有函数内部吞掉异常，返回布尔/对象，永不 throw 到调用方
 *  - 未配置 appid/secret 或对应模板 ID 时进入 dry-run：只打日志、不真发
 *  - 发送成功后才扣减额度；额度不足直接跳过
 *
 * 微信接口文档：
 *  https://developers.weixin.qq.com/miniprogram/dev/api-backend/open-api/subscribe-message/subscribeMessage.send.html
 */
const axios = require('axios')
const config = require('../config')
const { SubscribeQuota } = require('../models')
const { getAccessToken } = require('./wechat')

// 场景 → 模板 ID 配置（统一从这里读，便于切面/路由共用）
function templateIdOf(scene) {
  const t = config.subscribe.templates || {}
  return t[scene] || ''
}

function isConfigured() {
  return !!(config.wx.appid && config.wx.secret)
}

/** 查询某用户某场景的额度记录 */
async function getQuota(userId, scene) {
  try {
    return await SubscribeQuota.findOne({ where: { userId, scene, status: 1 } })
  } catch (err) {
    console.warn('[Subscribe] getQuota 失败:', err.message)
    return null
  }
}

/** 查询某用户所有场景额度（返回 { scene: quota } 对象） */
async function listQuota(userId) {
  try {
    const rows = await SubscribeQuota.findAll({
      where: { userId, status: 1 },
      raw: true,
    })
    const map = {}
    rows.forEach((r) => { map[r.scene] = Number(r.quota) || 0 })
    return map
  } catch (err) {
    console.warn('[Subscribe] listQuota 失败:', err.message)
    return {}
  }
}

/**
 * 授权：用户同意某场景后，额度 +1（一次性订阅一条授权一条）
 * 采用原子自增，避免并发下额度丢失
 */
async function grant(userId, scene) {
  if (!templateIdOf(scene)) return false // 未配置模板的场景不记额度
  try {
    const row = await getQuota(userId, scene)
    if (row) {
      await SubscribeQuota.increment('quota', { where: { id: row.id } })
    } else {
      await SubscribeQuota.findOrCreate({
        where: { userId, scene },
        defaults: { userId, scene, quota: 1, status: 1 },
      })
    }
    return true
  } catch (err) {
    console.warn('[Subscribe] grant 失败:', err.message)
    return false
  }
}

/**
 * 尝试下发一条订阅消息（切面调用的主入口）
 * @param {number} userId
 * @param {string} scene  vaccine / missed / daily
 * @param {object} data   模板字段 { thing1: {value}, time2: {value} ... }
 * @returns {Promise<boolean>} 是否成功发出
 */
async function send(userId, scene, data) {
  // 总开关 / 模板配置 / 额度三重校验，任一不满足静默跳过
  if (!config.subscribe.enabled) return false
  const templateId = templateIdOf(scene)
  if (!templateId) return false

  const quotaRow = await getQuota(userId, scene)
  if (!quotaRow || (Number(quotaRow.quota) || 0) <= 0) return false

  // dry-run：没配微信凭证时只记录，不真发（但消耗额度，便于本地验证切面链路）
  if (!isConfigured()) {
    console.log(`[Subscribe:dry-run] would send scene=${scene} to userId=${userId}`, JSON.stringify(data))
    await consume(quotaRow)
    return true
  }

  try {
    const user = await require('../models').User.findByPk(userId, { raw: true })
    if (!user || !user.openid) return false

    const token = await getAccessToken()
    const page = (config.subscribe.pages || {})[scene] || 'pages/record/record'
    const payload = {
      touser: user.openid,
      template_id: templateId,
      page,
      data,
      miniprogram_state: config.subscribe.miniprogramState || 'formal',
      lang: 'zh_CN',
    }
    const url = `https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${token}`
    const { data: resp } = await axios.post(url, payload, { timeout: 8000 })

    if (resp && resp.errcode === 0) {
      await consume(quotaRow)
      console.log(`[Subscribe] sent scene=${scene} to userId=${userId}`)
      return true
    }
    // 43101=用户拒收 / 40003=openid 非法：这类额度也扣掉，避免反复重试
    console.warn(`[Subscribe] 下发失败 scene=${scene} errcode=${resp && resp.errcode} errmsg=${resp && resp.errmsg}`)
    if (resp && (resp.errcode === 43101 || resp.errcode === 40003)) {
      await consume(quotaRow)
    }
    return false
  } catch (err) {
    console.warn('[Subscribe] send 异常:', err.message)
    return false // 网络异常不扣额度，下次可重试
  }
}

/** 原子扣减额度（带 >0 条件，避免扣成负数） */
async function consume(quotaRow) {
  try {
    await SubscribeQuota.decrement('quota', {
      where: { id: quotaRow.id, quota: { [require('sequelize').Op.gt]: 0 } },
    })
  } catch (err) {
    console.warn('[Subscribe] consume 失败:', err.message)
  }
}

/**
 * 给前端展示：哪些场景已配置模板、当前额度
 * 只返回配置了模板 ID 的场景，前端据此请求授权
 */
async function scenesForUser(userId) {
  const configured = Object.keys(config.subscribe.templates || {}).filter(
    (s) => !!config.subscribe.templates[s]
  )
  const quotaMap = await listQuota(userId)
  return configured.map((scene) => ({
    scene,
    quota: quotaMap[scene] || 0,
  }))
}

module.exports = {
  templateIdOf,
  isConfigured,
  getQuota,
  listQuota,
  grant,
  send,
  scenesForUser,
}
