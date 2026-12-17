/**
 * 网页快捷记录路由 — 每个宝宝一个独立链接，打开即用
 *
 * GET  /api/web/:token          — 宝宝信息 + 今日小结 + 最近记录
 * POST /api/web/:token/feeding  — 记一次喂奶（奶粉毫升 / 母乳时长）
 * POST /api/web/:token/diaper   — 记一次换尿片（小便 / 大便 / 都有）
 *
 * 与小程序业务路由完全隔离：不改 records.js、不依赖 JWT 登录，
 * 只用 babies.web_token 换取宝宝上下文。记录人统一记为该宝宝的创建者，
 * 保持既有「宝宝名家长」/活跃度统计口径不变。
 */
const express = require('express')
const { Op } = require('sequelize')
const router = express.Router()

const { FeedingRecord, DiaperRecord } = require('../models')
const {
  formatDateTime,
  formatTime,
  formatDate,
  startOfDay,
  endOfDay,
  diffMinutes,
} = require('../utils/time')
const { resolveWebBaby } = require('../utils/web-link')
const { ACTION, logActivity, summarizeRecord } = require('../utils/activity')

const DIAPER_LABEL = { pee: '小便', poo: '大便', both: '大小便' }
const DIAPER_ICON = { pee: '💧', poo: '💩', both: '💩' }

/** 与 records.js 的 parseTime 保持一致：前端可传 "YYYY-MM-DD HH:mm:ss"，缺省当前时间 */
function parseTime(input) {
  if (!input) return new Date()
  const d = new Date(input)
  return isNaN(d.getTime()) ? new Date() : d
}

/** token 无效时统一 404，不暴露「宝宝是否存在」 */
async function withBaby(req, res, next) {
  try {
    const baby = await resolveWebBaby(req.params.token)
    if (!baby) return res.apiError('链接无效或已失效，请联系家长重新获取', 404, 404)
    req.webBaby = baby
    next()
  } catch (err) {
    next(err)
  }
}

/** 今日小结 + 最近记录 + 距上次喂奶/换尿片（网页端只展示喂奶 / 换尿片） */
async function buildOverview(baby) {
  const now = new Date()
  const from = startOfDay(now)
  const to = endOfDay(now)
  // 「上一次」可能是昨天或更早，因此不限定今日；排除补录到未来的记录
  const lastWhere = { babyId: baby.id, status: 1, time: { [Op.lte]: now } }

  const [feedings, diapers, lastFeeding, lastDiaper] = await Promise.all([
    FeedingRecord.findAll({
      where: { babyId: baby.id, status: 1, time: { [Op.between]: [from, to] } },
      order: [['time', 'DESC']],
      raw: true,
    }),
    DiaperRecord.findAll({
      where: { babyId: baby.id, status: 1, time: { [Op.between]: [from, to] } },
      order: [['time', 'DESC']],
      raw: true,
    }),
    FeedingRecord.findOne({ where: lastWhere, order: [['time', 'DESC']], raw: true }),
    DiaperRecord.findOne({ where: lastWhere, order: [['time', 'DESC']], raw: true }),
  ])

  const formulaMl = feedings
    .filter((r) => r.type === 'formula')
    .reduce((s, r) => s + (Number(r.amount) || 0), 0)
  const breastMinutes = feedings
    .filter((r) => r.type === 'breast')
    .reduce((s, r) => s + (Number(r.duration) || 0), 0)

  const recent = []
  feedings.slice(0, 8).forEach((r) => {
    recent.push({
      id: r.id,
      kind: 'feeding',
      icon: r.type === 'formula' ? '🍼' : '🤱',
      title: r.type === 'formula' ? `奶粉 ${r.amount}ml` : `母乳 ${r.duration}分钟`,
      timeText: formatTime(r.time),
      sortKey: new Date(r.time).getTime(),
    })
  })
  diapers.slice(0, 8).forEach((r) => {
    recent.push({
      id: r.id,
      kind: 'diaper',
      icon: DIAPER_ICON[r.type] || '💧',
      title: DIAPER_LABEL[r.type] || '换尿片',
      timeText: formatTime(r.time),
      sortKey: new Date(r.time).getTime(),
    })
  })
  recent.sort((a, b) => b.sortKey - a.sortKey)
  const list = recent.slice(0, 8)

  /** 把最后一条记录整理成「距现在多久」；前端用 minutes + 本地时间增量实时刷新 */
  const since = (record, title) => {
    if (!record) return null
    const dateText = formatDate(record.time)
    return {
      minutes: Math.max(0, diffMinutes(record.time, now)),
      at: formatDateTime(record.time),
      timeText: formatTime(record.time),
      dateText,
      isToday: dateText === formatDate(now),
      title,
    }
  }

  return {
    date: formatDate(from),
    serverNow: formatDateTime(now),
    feedingCount: feedings.length,
    formulaMl,
    breastMinutes,
    diaperCount: diapers.length,
    lastFeedingText: feedings.length ? formatTime(feedings[0].time) : '',
    lastDiaperText: diapers.length ? formatTime(diapers[0].time) : '',
    lastFeeding: since(
      lastFeeding,
      lastFeeding
        ? lastFeeding.type === 'formula'
          ? `奶粉 ${Number(lastFeeding.amount) || 0}ml`
          : `母乳 ${Number(lastFeeding.duration) || 0}分钟`
        : ''
    ),
    lastDiaper: since(lastDiaper, lastDiaper ? DIAPER_LABEL[lastDiaper.type] || '换尿片' : ''),
    list,
  }
}

/** GET /api/web/:token */
router.get('/:token', withBaby, async (req, res, next) => {
  try {
    const baby = req.webBaby
    const overview = await buildOverview(baby)
    logActivity({
      req,
      userId: baby.userId,
      babyId: baby.id,
      action: ACTION.VIEW_TIMELINE,
      viewDate: overview.date,
      detail: '网页快捷入口',
      dedupe: true,
    })
    res.apiSuccess({
      baby: {
        id: baby.id,
        name: baby.name,
        gender: baby.gender,
        birthday: baby.birthday || '',
      },
      today: overview,
    })
  } catch (err) {
    next(err)
  }
})

/** POST /api/web/:token/feeding — body: { type, amount, duration, time, note } */
router.post('/:token/feeding', withBaby, async (req, res, next) => {
  try {
    const baby = req.webBaby
    const body = req.body || {}
    const feedType = body.type === 'breast' ? 'breast' : 'formula'
    let amount = body.amount !== undefined && body.amount !== '' ? parseInt(body.amount) : null
    let duration = body.duration !== undefined && body.duration !== '' ? parseInt(body.duration) : null

    if (feedType === 'formula' && (!amount || amount <= 0 || amount > 2000)) {
      return res.apiError('请输入 1~2000 之间的奶量（毫升）', 400, 400)
    }
    if (feedType === 'breast' && (!duration || duration <= 0 || duration > 180)) {
      return res.apiError('请输入 1~180 之间的喂奶时长（分钟）', 400, 400)
    }
    // 奶粉不记时长、母乳不记奶量，与小程序保持一致
    if (feedType === 'formula') duration = null
    if (feedType === 'breast') amount = null

    const time = parseTime(body.time)
    const record = await FeedingRecord.create({
      babyId: baby.id,
      userId: baby.userId,
      type: feedType,
      amount,
      duration,
      time,
      note: String(body.note || '').slice(0, 100),
    })

    logActivity({
      req,
      userId: baby.userId,
      babyId: baby.id,
      action: ACTION.RECORD_CREATE,
      targetType: 'feeding',
      targetId: record.id,
      detail: summarizeRecord('feeding', { ...body, type: feedType }),
    })

    res.apiSuccess({
      id: record.id,
      type: record.type,
      amount: record.amount,
      duration: record.duration,
      timeText: formatTime(record.time),
      timeFull: formatDateTime(record.time),
      title: feedType === 'formula' ? `奶粉 ${amount}ml` : `母乳 ${duration}分钟`,
    })
  } catch (err) {
    next(err)
  }
})

/** POST /api/web/:token/diaper — body: { type: pee|poo|both, time, note } */
router.post('/:token/diaper', withBaby, async (req, res, next) => {
  try {
    const baby = req.webBaby
    const body = req.body || {}
    const diaperType = ['pee', 'poo', 'both'].includes(body.type) ? body.type : 'pee'
    const time = parseTime(body.time)

    const record = await DiaperRecord.create({
      babyId: baby.id,
      userId: baby.userId,
      type: diaperType,
      time,
      note: String(body.note || '').slice(0, 100),
    })

    logActivity({
      req,
      userId: baby.userId,
      babyId: baby.id,
      action: ACTION.RECORD_CREATE,
      targetType: 'diaper',
      targetId: record.id,
      detail: summarizeRecord('diaper', { type: diaperType }),
    })

    res.apiSuccess({
      id: record.id,
      type: record.type,
      typeText: DIAPER_LABEL[diaperType],
      timeText: formatTime(record.time),
      timeFull: formatDateTime(record.time),
      title: DIAPER_LABEL[diaperType],
    })
  } catch (err) {
    next(err)
  }
})

module.exports = router
