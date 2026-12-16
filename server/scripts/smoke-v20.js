/**
 * 冒烟 v20：订阅消息切面（AOP）
 * 覆盖：切面 no-op / 后置通知识别事件 / 额度 grant / 场景接口 / 发送链路(dry-run) / 扣减 / 内容构造
 * 自带清理：删除测试用户与其额度；不触碰真实用户数据。
 *
 * 前置：本地 3000 服务已启动。运行：node scripts/smoke-v20.js
 */
const jwt = require('jsonwebtoken')
const { User, SubscribeQuota, sequelize, Sequelize } = require('../models')
const config = require('../config')

const BASE = 'http://127.0.0.1:3000/api'
let pass = 0
let fail = 0

function check(name, cond, extra) {
  if (cond) {
    pass++
  } else {
    fail++
    console.error(`  ✗ ${name}${extra !== undefined ? ' — ' + JSON.stringify(extra) : ''}`)
  }
}

async function call(method, path, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, json: await res.json() }
}

async function main() {
  const stamp = Date.now()
  // 动态构造一个「下次疫苗落在 7 天窗口内」的生日，保证构造器可命中（任意日期跑都对）
  const hook = new Date()
  hook.setDate(hook.getDate() + 3) // 目标：3 天后接种
  const bdayDate = new Date(hook.getFullYear(), hook.getMonth() - 8, 1) // 8 月龄节点
  bdayDate.setDate(Math.min(hook.getDate(), new Date(bdayDate.getFullYear(), bdayDate.getMonth() + 1, 0).getDate()))
  const bdayStr = `${bdayDate.getFullYear()}-${String(bdayDate.getMonth() + 1).padStart(2, '0')}-${String(bdayDate.getDate()).padStart(2, '0')}`

  const user = await User.create({ openid: `smoke20_${stamp}`, nickName: '切面测试' })
  const baby = await require('../models').Baby.create({
    userId: user.id,
    name: '切面宝宝',
    gender: 1,
    birthday: bdayStr,
  })
  await User.update({ currentBabyId: baby.id }, { where: { id: user.id } })
  const token = jwt.sign({ userId: user.id, openid: user.openid }, config.jwtSecret, { expiresIn: '1d' })

  const subscribe = require('../utils/subscribe-message')
  const aspect = require('../utils/subscribe-aspect')

  try {
    // ---- 1. 切面事件识别（切点匹配）----
    check('记录写请求命中 record_write 事件',
      aspect.matchEvent({ method: 'POST', baseUrl: '/api/records', path: '/feeding' }, { statusCode: 200 }) === 'record_write')
    check('登录命中 login 事件',
      aspect.matchEvent({ method: 'POST', baseUrl: '/api/auth', path: '/login' }, { statusCode: 200 }) === 'login')
    check('失败响应不触发事件',
      aspect.matchEvent({ method: 'POST', baseUrl: '/api/records', path: '/feeding' }, { statusCode: 500 }) === null)
    check('GET 请求不触发事件',
      aspect.matchEvent({ method: 'GET', baseUrl: '/api/records', path: '/timeline' }, { statusCode: 200 }) === null)

    // ---- 2. 额度 grant（仅配置了模板的场景才记账）----
    // 本地默认未配模板，grant 应返回 false，不产生额度；这也是「未配置即 no-op」的保证
    const configuredScenes = Object.keys(config.subscribe.templates).filter(s => !!config.subscribe.templates[s])
    if (configuredScenes.length === 0) {
      const g = await subscribe.grant(user.id, 'missed')
      check('未配置模板时 grant 不记账（no-op）', g === false)
      const q = await subscribe.getQuota(user.id, 'missed')
      check('未配置模板时无额度记录', !q || Number(q.quota) === 0)
    } else {
      const g = await subscribe.grant(user.id, configuredScenes[0])
      check('已配置模板时 grant 成功', g === true)
      const q = await subscribe.getQuota(user.id, configuredScenes[0])
      check('额度 +1', q && Number(q.quota) === 1)
    }

    // ---- 3. 场景接口 ----
    let r = await call('GET', '/subscribe/scenes', { token })
    check('GET /subscribe/scenes 200', r.status === 200 && r.json.code === 0, r.json)
    check('scenes 返回 enabled 布尔', typeof r.json.data.enabled === 'boolean', r.json.data)
    check('scenes 为数组', Array.isArray(r.json.data.scenes), r.json.data)

    // ---- 4. grant 路由：非法场景被忽略 ----
    r = await call('POST', '/subscribe/grant', { token, body: { scenes: ['not_exist_scene'] } })
    check('POST /subscribe/grant 非法场景被忽略', r.json.code === 0 && r.json.data.granted.length === 0, r.json)

    // ---- 5. 未登录访问被拒 ----
    r = await call('GET', '/subscribe/scenes')
    check('未登录访问 scenes 返回 401', r.status === 401, r.json)

    // ---- 6. 消息内容构造（切面 data builder）----
    // 字段已对齐微信已选模板：疫苗(54900)=thing6/thing1/time2/number3；待办(2983)=thing1/time2
    const dVaccine = await aspect._buildData.vaccine(user.id)
    check('疫苗构造器匹配54900模板字段', dVaccine
      && /切面宝宝/.test(dVaccine.thing6.value)
      && !!dVaccine.thing1.value
      && /^\d{4}-\d{2}-\d{2} /.test(dVaccine.time2.value)
      && /^\d+$/.test(String(dVaccine.number3.value))
      && !!dVaccine.__visible, dVaccine)
    const dMissed = await aspect._buildData.missed(user.id)
    check('断记构造器匹配2983模板字段含天数', dMissed
      && /天没记录/.test(dMissed.thing1.value)
      && /^\d{4}-\d{2}-\d{2} /.test(dMissed.time2.value), dMissed)
    const dDaily = await aspect._buildData.daily(user.id)
    check('每日回顾构造器匹配2983模板字段含喂奶', dDaily
      && /喂奶/.test(dDaily.thing1.value)
      && /^\d{4}-\d{2}-\d{2} /.test(dDaily.time2.value), dDaily)

    // ---- 7. 去重标记（同日同场景只发一次）----
    const first = aspect.markSent('missed', user.id, '')
    const second = aspect.markSent('missed', user.id, '')
    check('同日去重：首次 true', first === true)
    check('同日去重：再次 false', second === false)

    // ---- 8. 手动扫描不抛错（强制 dry-run，避免真调微信）----
    let scanOk = true
    const scanSecret = config.wx.secret
    config.wx.secret = ''
    try { await aspect.triggerScan() } catch (e) { scanOk = false }
    finally { config.wx.secret = scanSecret }
    check('triggerScan 不抛异常', scanOk)

    // ---- 9. 发送链路 dry-run：配模板时 send 消耗额度；未配时 send 直接 false ----
    if (configuredScenes.length === 0) {
      const sent = await subscribe.send(user.id, 'missed', { thing1: { value: 'x' } })
      check('未配模板时 send 返回 false', sent === false)
    } else {
      // 重新授权确保有额度（triggerScan 可能已消耗过），临时清空 secret 强制 dry-run
      await subscribe.grant(user.id, configuredScenes[0])
      const qBefore = await subscribe.getQuota(user.id, configuredScenes[0])
      const before = Number(qBefore.quota) || 0
      const realSecret = config.wx.secret
      config.wx.secret = ''
      let sent
      try {
        sent = await subscribe.send(user.id, configuredScenes[0], { thing1: { value: '冒烟测试' }, time2: { value: '2026-01-01 00:00:00' } })
      } finally {
        config.wx.secret = realSecret
      }
      check('已配模板 dry-run 下发成功', sent === true)
      const q2 = await subscribe.getQuota(user.id, configuredScenes[0])
      check('下发后额度减少 1', q2 && Number(q2.quota) === before - 1, { before, after: q2 && q2.quota })
    }

    console.log(`\n[smoke-v20] 通过 ${pass} / 失败 ${fail}`)
    if (fail > 0) process.exitCode = 1
  } finally {
    // 清理：订阅额度 + 宝宝 + 用户
    await SubscribeQuota.destroy({ where: { userId: user.id } })
    await require('../models').Baby.destroy({ where: { id: baby.id } })
    await User.destroy({ where: { id: user.id } })
    await sequelize.close()
  }
}

main().catch(async (e) => {
  console.error('[smoke-v20] 异常:', e)
  try { await sequelize.close() } catch (_) {}
  process.exit(1)
})
