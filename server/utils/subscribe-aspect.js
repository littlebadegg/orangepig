/**
 * 订阅消息切面（AOP）— 横切关注点，业务路由零改动
 *
 * 它通过两个「通知」注入订阅能力，全部 fire-and-forget、异常吞掉：
 *   1) 后置通知 responseAspect：Express 中间件挂在 res.on('finish')，
 *      成功响应后更新内存活跃表并分发事件给已注册的 handler。
 *   2) 定时通知 startScheduler：按间隔扫描断记/疫苗/每日回顾场景，
 *      命中且有额度则通过 subscribe-message.send 下发一条一次性订阅。
 *
 * 安全保证：
 *   - config.subscribe.enabled=false 或模板 ID 全空 → 整个切面 no-op
 *   - 任何异常只 console.warn，绝不 throw、绝不阻塞响应
 *   - 只读取模型、不修改任何业务数据（额度扣减除外，且是订阅自身数据）
 */
const config = require('../config')
const subscribe = require('./subscribe-message')
const { nextVaccine, fmtDate } = require('./vaccine')
const { formatDate, formatDateTime, formatDuration } = require('./time')
const { User, Baby, SubscribeQuota, FeedingRecord, DiaperRecord, SleepRecord, ActivityLog, sequelize, Sequelize } = require('../models')
const { Op } = Sequelize

// ============ 内存状态（进程级，重启即清空，仅用于去重/时效） ============
const lastActivity = new Map() // userId -> timestamp（最近一次写操作）
const sentToday = new Set() // 去重键：scene:userId:extra:date
const eventHandlers = new Map() // event -> [fn(ctx)]

function enabled() {
  return config.subscribe.enabled && subscribe.isConfigured()
}

/** 今天的日期串（本地东八区，容器 TZ=Asia/Shanghai） */
function today() {
  return formatDate(new Date())
}

function markSent(scene, userId, extra) {
  maybeTrimSent()
  const key = `${scene}:${userId}:${extra || ''}:${today()}`
  if (sentToday.has(key)) return false
  sentToday.add(key)
  return true
}

// 去重集合超过阈值时惰性清空（在 markSent 里触发），避免无限增长且不留常驻定时器
function maybeTrimSent() {
  if (sentToday.size > 5000) sentToday.clear()
}

// ============ 通知 1：响应后置通知（AOP After Advice） ============

/**
 * 识别哪个业务事件发生了（切点匹配）
 * 只认成功的状态码；路径用 req.baseUrl + req.path 组合，兼容子路由
 */
function matchEvent(req, res) {
  if (res.statusCode >= 400) return null
  const method = req.method
  if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) return null
  const p = `${req.baseUrl || ''}${req.path || ''}`
  if (/\/records\//.test(p)) return 'record_write'
  if (/\/auth\/login/.test(p)) return 'login'
  if (/\/babies/.test(p)) return 'baby_write'
  return null
}

/**
 * Express 中间件：包装在响应完成事件上执行切面逻辑
 * 用法：app.use(subscribeAspect.responseAspect)（放在统一响应格式中间件之后即可）
 */
function responseAspect(req, res, next) {
  res.on('finish', () => {
    try {
      if (!enabled()) return
      const event = matchEvent(req, res)
      if (!event) return
      if (req.userId) lastActivity.set(Number(req.userId), Date.now())
      const handlers = eventHandlers.get(event) || []
      handlers.forEach((fn) => {
        try {
          Promise.resolve(fn({ req, res, event, userId: req.userId })).catch((e) =>
            console.warn('[Subscribe:aspect] handler error:', e.message)
          )
        } catch (e) {
          console.warn('[Subscribe:aspect] handler throw:', e.message)
        }
      })
    } catch (e) {
      console.warn('[Subscribe:aspect] finish error:', e.message)
    }
  })
  next()
}

/** 注册一个事件处理器（供内部/未来扩展，不影响业务代码） */
function on(event, fn) {
  if (!eventHandlers.has(event)) eventHandlers.set(event, [])
  eventHandlers.get(event).push(fn)
}

// ============ 消息内容构造（按微信模板字段，模板字段需与实际模板一致） ============
// 说明：一次性订阅模板的字段名（thing1/time2/...）由你在公众平台选定模板时决定，
//       若字段名不同，只需改这里的 data 对象键即可，切面其余逻辑无需改动。

function clip(str, n = 20) {
  const s = String(str == null ? '' : str)
  return s.length > n ? s.slice(0, n - 1) + '…' : s
}

async function primaryBaby(userId) {
  try {
    const user = await User.findByPk(userId, { raw: true })
    if (user && user.currentBabyId) {
      const b = await Baby.findOne({ where: { id: user.currentBabyId, status: 1 }, raw: true })
      if (b) return b
    }
    return await Baby.findOne({ where: { userId, status: 1 }, order: [['id', 'ASC']], raw: true })
  } catch (e) {
    console.warn('[Subscribe:aspect] primaryBaby error:', e.message)
    return null
  }
}

// 字段与「微信公众平台已选用的模板」一一对应（改模板时只需改这里的键）：
//   vaccine → 疫苗倒计时提醒(54900): thing6 温馨提示 / thing1 疫苗 / time2 接种日期 / number3 还剩天数
//   missed / daily → 待办事项提醒(2983): thing1 事项主题 / time2 事项时间
// 微信字段约束：thing ≤20 字符、time 需合法日期(str)。time 类型用 YYYY-MM-DD 字符串即可。
const DATA_BUILDERS = {
  vaccine: async (userId) => {
    const baby = await primaryBaby(userId)
    if (!baby || !baby.birthday) return null
    const nv = nextVaccine(String(baby.birthday), baby.gender, today())
    if (!nv || nv.daysLeft < 0 || nv.daysLeft > 7) return null
    return {
      thing6: { value: clip(`${baby.name}该打疫苗啦`) },      // 温馨提示
      thing1: { value: clip(nv.nameText) },                 // 疫苗名称
      time2: { value: `${nv.dateText} 00:00:00` },          // 接种日期（微信 time 类型需合法日期时间）
      number3: { value: String(Math.max(0, nv.daysLeft)) }, // 还剩天数（number 类型用数字字符串）
      __extra: `${baby.id}:${nv.dateText}`,
      __visible: `${baby.name} · ${nv.nameText}（${nv.dateText}，还剩${nv.daysLeft}天）`,
    }
  },
  missed: async (userId) => {
    const baby = await primaryBaby(userId)
    const days = config.subscribe.missedDays || 3
    const name = baby ? baby.name : '宝宝'
    return {
      thing1: { value: clip(`${name}已经${days}天没记录啦`) }, // 事项主题
      time2: { value: formatDateTime(new Date()) },           // 事项时间（微信 time 类型需合法日期时间）
      __extra: '',
      __visible: `${name} · 断记 ${days} 天提醒`,
    }
  },
  daily: async (userId) => {
    const baby = await primaryBaby(userId)
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    const feedings = await FeedingRecord.count({ where: { userId, status: 1, time: { [Op.gte]: start } } })
    const name = baby ? baby.name : '宝宝'
    return {
      thing1: { value: clip(`${name}今日小结：喂奶${feedings}次`) }, // 事项主题
      time2: { value: formatDateTime(new Date()) },                 // 事项时间（微信 time 类型需合法日期时间）
      __extra: '',
      __visible: `${name} · 每日回顾 · 喂奶 ${feedings} 次`,
    }
  },
}

/** 取出 __ 开头的内部字段，只把合法模板字段透传给微信 */
function stripInternal(data) {
  const out = {}
  Object.keys(data).forEach((k) => {
    if (!k.startsWith('__')) out[k] = data[k]
  })
  return out
}

// ============ 通知 2：定时扫描（Scheduled Advice） ============

/** 最近一次「记录写入」距今是否有 N 天 */
async function lastRecordDaysAgo(userId) {
  const memTs = lastActivity.get(Number(userId))
  const row = await ActivityLog.findOne({
    where: { userId, action: { [Op.in]: ['record_create', 'record_update'] } },
    order: [['created_at', 'DESC']],
    raw: true,
  })
  const ts = Math.max(memTs || 0, row && row.created_at ? new Date(row.created_at).getTime() : 0)
  if (!ts) return null
  return Math.floor((Date.now() - ts) / 86400000)
}

/** 扫描「断记召回」场景：有额度 + 连续 N 天没记录 → 发一条 */
async function scanMissed() {
  if (!subscribe.templateIdOf('missed')) return
  const rows = await SubscribeQuota.findAll({
    where: { scene: 'missed', status: 1, quota: { [Op.gt]: 0 } },
    raw: true,
  })
  for (const r of rows) {
    const days = await lastRecordDaysAgo(r.userId)
    if (days === null || days < (config.subscribe.missedDays || 3)) continue
    if (!markSent('missed', r.userId, '')) continue
    const data = await DATA_BUILDERS.missed(r.userId)
    if (!data) continue
    await subscribe.send(r.userId, 'missed', stripInternal(data))
  }
}

/** 扫描「疫苗到期」场景：有额度 + 宝宝下次疫苗 7 天内 → 发一条 */
async function scanVaccine() {
  if (!subscribe.templateIdOf('vaccine')) return
  const rows = await SubscribeQuota.findAll({
    where: { scene: 'vaccine', status: 1, quota: { [Op.gt]: 0 } },
    raw: true,
  })
  for (const r of rows) {
    const data = await DATA_BUILDERS.vaccine(r.userId)
    if (!data) continue
    if (!markSent('vaccine', r.userId, data.__extra)) continue
    await subscribe.send(r.userId, 'vaccine', stripInternal(data))
  }
}

/** 扫描「每日回顾」场景：每天一次，晚间执行效果最佳 */
async function scanDaily() {
  if (!subscribe.templateIdOf('daily')) return
  const rows = await SubscribeQuota.findAll({
    where: { scene: 'daily', status: 1, quota: { [Op.gt]: 0 } },
    raw: true,
  })
  for (const r of rows) {
    if (!markSent('daily', r.userId, '')) continue
    const data = await DATA_BUILDERS.daily(r.userId)
    if (!data) continue
    await subscribe.send(r.userId, 'daily', stripInternal(data))
  }
}

async function runScans() {
  if (!enabled()) return
  try {
    await scanMissed()
    await scanVaccine()
    await scanDaily()
  } catch (e) {
    console.warn('[Subscribe:aspect] scan error:', e.message)
  }
}

let schedulerTimer = null

/** 启动定时调度器（在 app.listen 回调里调用一次；可重复调用安全） */
function startScheduler() {
  if (schedulerTimer) return schedulerTimer
  // 未开启/未配置模板时不启动任何定时器，彻底 no-op
  if (!config.subscribe.enabled) {
    console.log('[Subscribe] 已关闭（SUBSCRIBE_ENABLED=false 或未配置微信凭证），切面 no-op')
    return null
  }
  const min = Math.max(1, config.subscribe.scanIntervalMin || 30)
  schedulerTimer = setInterval(() => {
    if (!enabled()) return
    runScans()
  }, min * 60 * 1000)
  // 不要因为定时器阻止进程退出
  if (schedulerTimer.unref) schedulerTimer.unref()
  console.log(`[Subscribe] 定时扫描已启动，每 ${min} 分钟一次`)
  return schedulerTimer
}

/** 手动触发一次扫描（供测试/后台调用，安全） */
function triggerScan() {
  return runScans()
}

module.exports = {
  responseAspect,
  on,
  startScheduler,
  triggerScan,
  runScans,
  matchEvent,
  markSent,
  lastActivity,
  _buildData: DATA_BUILDERS,
}
