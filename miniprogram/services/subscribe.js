/**
 * 订阅消息服务（切面能力的前端入口）
 *
 * 设计原则：
 *  - 全程 try-catch，授权失败/服务端未配置都不影响页面正常功能
 *  - 用户手势触发：wx.requestSubscribeMessage 必须在点击事件同步调用，故由「我的」页按钮触发
 *  - 一次性订阅：用户同意哪些模板，就把对应场景上报后端 +1 额度
 */
const { get, post } = require('../utils/request')

/** 拉取可授权场景（含模板 ID） */
function scenes() {
  return get('/subscribe/scenes')
}

/** 发起订阅授权；成功上报后端，返回同意的场景数 */
async function authorize() {
  // 1. 先取场景与模板 ID
  const info = await scenes()
  const list = (info && info.scenes) || []
  const tmplIds = list.map((s) => s.templateId).filter(Boolean)

  if (!info.enabled || tmplIds.length === 0) {
    return { enabled: false, granted: 0, tip: (info && info.tip) || '' }
  }

  // 2. 用户手势内调用微信订阅授权
  const accepted = await new Promise((resolve) => {
    wx.requestSubscribeMessage({
      tmplIds,
      success: (res) => {
        // res[tmplId] === 'accept' 表示同意
        const okScenes = list
          .filter((s) => res[s.templateId] === 'accept')
          .map((s) => s.scene)
        resolve(okScenes)
      },
      fail: () => resolve([]),
    })
  })

  if (accepted.length === 0) {
    return { enabled: true, granted: 0, tip: '未开启提醒' }
  }

  // 3. 上报后端增加额度
  let granted = []
  try {
    const result = await post('/subscribe/grant', { scenes: accepted })
    granted = (result && result.granted) || accepted
  } catch (e) {
    // 上报失败不影响用户这次授权体验，下次再授权仍可补记
    console.warn('[subscribe] 上报授权失败:', e)
    granted = accepted
  }
  return { enabled: true, granted: granted.length, tip: '' }
}

module.exports = { scenes, authorize }
