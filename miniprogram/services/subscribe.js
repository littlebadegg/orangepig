/**
 * 订阅消息服务（切面能力的前端入口）
 *
 * 设计原则：
 *  - 全程 try-catch，授权失败/服务端未配置都不影响页面正常功能
 *  - 用户手势触发：wx.requestSubscribeMessage 必须在点击事件同步调用，故由「我的」页按钮触发
 *  - 一次性订阅：用户同意哪些模板，就把对应场景上报后端 +1 额度
 */
const { get, post } = require('../utils/request')

const CACHE_TTL = 5 * 60 * 1000
let cachedInfo = null
let cachedAt = 0

function cacheFresh() {
  return !!cachedInfo && Date.now() - cachedAt < CACHE_TTL
}

/** 拉取可授权场景（含模板 ID），并缓存，供点击授权时同步使用 */
async function scenes(force = false) {
  if (!force && cacheFresh()) return cachedInfo
  const info = await get('/subscribe/scenes')
  cachedInfo = info || {}
  cachedAt = Date.now()
  return cachedInfo
}

/** 只读取缓存，不发起网络请求 */
function cachedScenes() {
  return cacheFresh() ? cachedInfo : null
}

/**
 * 发起订阅授权；成功上报后端，返回同意的场景数。
 *
 * 微信规定 wx.requestSubscribeMessage 必须在用户点击事件中同步调用。
 * 所以模板信息由页面 onShow 预热到缓存，点击时不能再 await 网络请求。
 */
function authorize() {
  const info = cachedScenes()
  if (!info) {
    return Promise.resolve({
      enabled: false,
      granted: 0,
      tip: '提醒信息加载中，请稍后再试',
    })
  }

  const list = ((info && info.scenes) || []).filter((s) => s.templateId)
  // missed / daily 共用同一个模板 ID，必须去重后再传给微信；
  // 一个模板 ID 的一次授权也只能记一个场景额度，避免重复扣/重复发。
  const tmplIds = Array.from(new Set(list.map((s) => s.templateId)))

  if (!info.enabled || tmplIds.length === 0) {
    return Promise.resolve({
      enabled: false,
      granted: 0,
      tip: (info && info.tip) || '',
    })
  }

  return new Promise((resolve) => {
    wx.requestSubscribeMessage({
      tmplIds,
      success: (res) => {
        const acceptedIds = new Set(tmplIds.filter((id) => res[id] === 'accept'))
        const seen = new Set()
        const okScenes = []
        for (const s of list) {
          if (!acceptedIds.has(s.templateId) || seen.has(s.templateId)) continue
          okScenes.push(s.scene)
          seen.add(s.templateId)
        }

        if (okScenes.length === 0) {
          resolve({ enabled: true, granted: 0, tip: '未开启提醒' })
          return
        }

        post('/subscribe/grant', { scenes: okScenes })
          .then((result) => {
            const granted = (result && result.granted) || okScenes
            resolve({ enabled: true, granted: granted.length, tip: '' })
          })
          .catch((e) => {
            // 上报失败不影响用户这次授权体验，下次再授权仍可补记
            console.warn('[subscribe] 上报授权失败:', e)
            resolve({ enabled: true, granted: okScenes.length, tip: '' })
          })
      },
      fail: (err) => {
        console.warn('[subscribe] wx.requestSubscribeMessage 失败:', err && err.errMsg)
        resolve({
          enabled: true,
          granted: 0,
          tip: '未开启提醒',
          errMsg: err && err.errMsg,
        })
      },
    })
  })
}

module.exports = { scenes, cachedScenes, authorize }
