/**
 * 网页后台路由 — 宝宝画像
 *
 * 鉴权：管理员口令（环境变量 ADMIN_PASSWORD）换 admin JWT，与小程序用户 token 隔离（payload 带 role=admin）
 *
 * POST /api/admin/login           — 口令登录，返回 adminToken
 * GET  /api/admin/session         — 校验 token 是否有效
 * GET  /api/admin/babies          — 全部宝宝（含成员数、最近活跃）
 * GET  /api/admin/portrait        — 宝宝画像：活跃度排行 + 登录查看日志 + 作息规律 + 喂养趋势
 * GET  /api/admin/activity        — 操作流水（分页）
 * GET  /api/admin/active-users    — 用户活跃度统计（累计/今日/近7天/近30天 + DAU + 排行）
 * GET  /api/admin/family-rank     — 全局家人活跃度排行（跨所有宝宝，周/半月/月/半年/年）
 * GET  /api/admin/user-rank       — 全站用户排行（按用户账号，周/半月/月/半年/年）
 */
const express = require('express')
const jwt = require('jsonwebtoken')
const crypto = require('crypto')
const { Op, fn, literal } = require('sequelize')
const router = express.Router()

const config = require('../config')
const {
  User,
  Baby,
  BabyMember,
  FeedingRecord,
  DiaperRecord,
  SleepRecord,
  ExerciseRecord,
  GrowthRecord,
  TemperatureRecord,
  SpitUpRecord,
  BathRecord,
  WaterRecord,
  SupplementRecord,
  ActivityLog,
} = require('../models')
const {
  startOfDay,
  endOfDay,
  startOfDaysAgo,
  formatDate,
  formatTime,
  diffMinutes,
} = require('../utils/time')
const { sleepOverlapWhere, clipSleep } = require('../utils/sleep')
const { ACTION, KIND_LABEL, actionText } = require('../utils/activity')
const { buildParentNameMap } = require('../utils/parent-name')
const { ensureWebTokens, webLink, resetWebToken } = require('../utils/web-link')

// ============ 鉴权 ============

/** 登录失败限流：同一 IP 10 分钟内最多 8 次 */
const loginFails = new Map()
const FAIL_WINDOW_MS = 10 * 60 * 1000
const FAIL_LIMIT = 8

function checkLoginRate(ip) {
  const now = Date.now()
  const rec = loginFails.get(ip)
  if (!rec || now > rec.resetAt) return { blocked: false }
  return { blocked: rec.count >= FAIL_LIMIT, retryAfter: Math.ceil((rec.resetAt - now) / 1000) }
}

function markLoginFail(ip) {
  const now = Date.now()
  const rec = loginFails.get(ip)
  if (!rec || now > rec.resetAt) {
    loginFails.set(ip, { count: 1, resetAt: now + FAIL_WINDOW_MS })
    return
  }
  rec.count += 1
  if (loginFails.size > 500) {
    for (const [k, v] of loginFails) if (now > v.resetAt) loginFails.delete(k)
  }
}

/** 口令比较（定长比较，避免时序侧信道） */
function safeEqual(a, b) {
  const ba = Buffer.from(String(a))
  const bb = Buffer.from(String(b))
  if (ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

/** 管理员鉴权中间件 */
function adminAuth(req, res, next) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!token) return res.apiError('未登录', 401, 401)
  try {
    const payload = jwt.verify(token, config.jwtSecret)
    if (payload.role !== 'admin') return res.apiError('无权限', 403, 403)
    req.admin = payload
    next()
  } catch (e) {
    return res.apiError('登录已过期，请重新登录', 401, 401)
  }
}

// ============ 登录 ============

router.post('/login', (req, res) => {
  if (!config.adminPassword) {
    return res.apiError('后台未启用：服务端未配置 ADMIN_PASSWORD', 503, 503)
  }

  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim()
  const rate = checkLoginRate(ip)
  if (rate.blocked) {
    return res.apiError(`尝试次数过多，请 ${Math.ceil(rate.retryAfter / 60)} 分钟后再试`, 429, 429)
  }

  const password = String((req.body || {}).password || '')
  if (!password || !safeEqual(password, config.adminPassword)) {
    markLoginFail(ip)
    return res.apiError('口令不正确', 401, 401)
  }

  loginFails.delete(ip)
  const token = jwt.sign({ role: 'admin' }, config.jwtSecret, {
    expiresIn: config.adminTokenExpiresIn,
  })
  res.apiSuccess({ token, expiresIn: config.adminTokenExpiresIn })
})

router.get('/session', adminAuth, (req, res) => {
  res.apiSuccess({ ok: true, expiresIn: config.adminTokenExpiresIn })
})

// ============ 宝宝列表 ============

router.get('/babies', adminAuth, async (req, res, next) => {
  try {
    const babies = await Baby.findAll({
      where: { status: 1 },
      order: [['id', 'DESC']],
      raw: true,
    })

    // 一次查出所有宝宝的成员与最近活跃，避免 N+1
    const babyIds = babies.map((b) => b.id)
    const [members, lastActives] = await Promise.all([
      BabyMember.findAll({
        where: { babyId: { [Op.in]: babyIds }, status: 1 },
        raw: true,
      }),
      babyIds.length
        ? ActivityLog.findAll({
            // createdAt 映射到 created_at 列；用 literal 避免别名（ActivityLog）解析问题
            attributes: ['babyId', [fn('MAX', literal('created_at')), 'lastAt']],
            where: { babyId: { [Op.in]: babyIds } },
            group: [literal('baby_id')],
            raw: true,
          })
        : Promise.resolve([]),
    ])

    // 家长统一显示为「宝宝名家长」
    const parentNames = await buildParentNameMap([
      ...new Set(members.map((m) => m.userId).concat(babies.map((b) => b.userId))),
    ])

    const memberMap = new Map()
    members.forEach((m) => {
      if (!memberMap.has(m.babyId)) memberMap.set(m.babyId, [])
      memberMap.get(m.babyId).push(m)
    })
    const lastMap = new Map(lastActives.map((x) => [Number(x.babyId), x.lastAt]))

    const today = formatDate(new Date())
    const list = babies.map((b) => {
      const ms = memberMap.get(b.id) || []
      const owner = ms.find((m) => m.role === 'owner')
      const ageDays = b.birthday
        ? Math.max(0, Math.floor((startOfDay(new Date()) - new Date(String(b.birthday).replace(/-/g, '/'))) / 86400000))
        : null
      return {
        id: b.id,
        name: b.name,
        gender: b.gender,
        birthday: b.birthday,
        ageDays,
        ownerName: owner ? parentNames.get(Number(owner.userId)) || '' : parentNames.get(Number(b.userId)) || '',
        memberCount: ms.length,
        members: ms.map((m) => ({
          userId: m.userId,
          name: parentNames.get(Number(m.userId)) || '',
          relation: m.relation || (m.role === 'owner' ? '家长' : '家人'),
          role: m.role,
        })),
        lastActiveAt: lastMap.get(b.id) || null,
        today,
      }
    })

    res.apiSuccess({ list })
  } catch (err) {
    next(err)
  }
})

// ============ 宝宝画像 ============

router.get('/portrait', adminAuth, async (req, res, next) => {
  try {
    const babyId = Number(req.query.babyId)
    if (!babyId) return res.apiError('缺少 babyId', 400, 400)

    const days = Math.min(30, Math.max(1, Number(req.query.days) || 7))

    const baby = await Baby.findOne({ where: { id: babyId, status: 1 }, raw: true })
    if (!baby) return res.apiError('宝宝不存在', 404, 404)

    const todayStart = startOfDay(new Date())
    const rangeStart = startOfDay(new Date(todayStart.getTime() - (days - 1) * 86400000))
    const rangeEnd = endOfDay(new Date())

    const [
      members,
      feedings,
      diapers,
      sleeps,
      exercises,
      baths,
      waters,
      supplements,
      logs,
    ] = await Promise.all([
      BabyMember.findAll({ where: { babyId, status: 1 }, raw: true }),
      FeedingRecord.findAll({ where: { babyId, time: { [Op.between]: [rangeStart, rangeEnd] }, status: 1 }, raw: true }),
      DiaperRecord.findAll({ where: { babyId, time: { [Op.between]: [rangeStart, rangeEnd] }, status: 1 }, raw: true }),
      SleepRecord.findAll({ where: sleepOverlapWhere(babyId, rangeStart, rangeEnd), raw: true }),
      ExerciseRecord.findAll({ where: { babyId, time: { [Op.between]: [rangeStart, rangeEnd] }, status: 1 }, raw: true }),
      BathRecord.findAll({ where: { babyId, time: { [Op.between]: [rangeStart, rangeEnd] }, status: 1 }, raw: true }),
      WaterRecord.findAll({ where: { babyId, time: { [Op.between]: [rangeStart, rangeEnd] }, status: 1 }, raw: true }),
      SupplementRecord.findAll({ where: { babyId, time: { [Op.between]: [rangeStart, rangeEnd] }, status: 1 }, raw: true }),
      ActivityLog.findAll({
        where: { babyId, createdAt: { [Op.gte]: rangeStart } },
        order: [['createdAt', 'DESC']],
        limit: 300,
        raw: true,
      }),
    ])

    // -------- 成员信息 --------
    const userIds = [...new Set(members.map((m) => m.userId))]
    const users = await User.findAll({
      where: { id: { [Op.in]: userIds } },
      attributes: ['id', 'nickName', 'avatarUrl'],
      raw: true,
    })
    const userMap = new Map(users.map((u) => [u.id, u]))
    const parentNames = await buildParentNameMap(userIds)

    const nameOf = (userId) => {
      const nick = parentNames.get(Number(userId)) || `用户${userId}`
      return nick
    }

    // -------- 活跃度：按人统计记录数（真实数据，不受日志上线时间影响） --------
    const statMap = new Map()
    const ensureStat = (userId) => {
      if (!statMap.has(userId)) {
        statMap.set(userId, {
          userId,
          today: 0,
          range: 0,
          byKind: {},
          lastRecordAt: null,
          lastActiveAt: null,
          lastLoginAt: null,
          loginCount: 0,
          viewCount: 0,
        })
      }
      return statMap.get(userId)
    }
    members.forEach((m) => ensureStat(m.userId))

    const addRecords = (rows, kind, timeField = 'time') => {
      rows.forEach((r) => {
        const s = ensureStat(r.userId)
        s.byKind[kind] = (s.byKind[kind] || 0) + 1
        s.range += 1
        const t = new Date(r[timeField])
        if (t >= todayStart) s.today += 1
        const createdAt = r.createdAt ? new Date(r.createdAt) : t
        if (!s.lastRecordAt || createdAt > new Date(s.lastRecordAt)) {
          s.lastRecordAt = createdAt.toISOString()
        }
      })
    }

    addRecords(feedings, 'feeding')
    addRecords(diapers, 'diaper')
    addRecords(sleeps, 'sleep', 'startTime')
    addRecords(exercises, 'exercise')
    addRecords(baths, 'bath')
    addRecords(waters, 'water')
    addRecords(supplements, 'supplement')

    // 日志维度：登录次数、查看次数、最近活跃
    logs.forEach((l) => {
      const s = ensureStat(l.userId)
      const at = new Date(l.createdAt)
      if (!s.lastActiveAt || at > new Date(s.lastActiveAt)) s.lastActiveAt = at.toISOString()
      if (l.action === ACTION.LOGIN) {
        s.loginCount += 1
        if (!s.lastLoginAt || at > new Date(s.lastLoginAt)) s.lastLoginAt = at.toISOString()
      }
      if (l.action === ACTION.VIEW_TIMELINE) s.viewCount += 1
    })

    const memberList = members
      .map((m) => {
        const s = statMap.get(m.userId)
        const u = userMap.get(m.userId) || {}
        return {
          userId: m.userId,
          name: parentNames.get(Number(m.userId)) || u.nickName || '',
          relation: m.relation || (m.role === 'owner' ? '家长' : '家人'),
          role: m.role,
          avatarUrl: u.avatarUrl || '',
          today: s.today,
          range: s.range,
          byKind: s.byKind,
          lastRecordAt: s.lastRecordAt,
          lastActiveAt: s.lastActiveAt,
          lastLoginAt: s.lastLoginAt,
          loginCount: s.loginCount,
          viewCount: s.viewCount,
        }
      })
      .sort((a, b) => b.range - a.range || b.today - a.today)

    // -------- 今日概览 --------
    const todayFeeds = feedings.filter((f) => new Date(f.time) >= todayStart)
    const todayDiapers = diapers.filter((d) => new Date(d.time) >= todayStart)
    const todayWaters = waters.filter((w) => new Date(w.time) >= todayStart)
    const todaySupplements = supplements.filter((s) => new Date(s.time) >= todayStart)

    let todaySleepMin = 0
    sleeps.forEach((s) => {
      // clipSleep(入睡, 起床, 窗口起, 窗口止) → 只算落在今天的那一段
      const seg = clipSleep(s.startTime, s.endTime, todayStart, endOfDay(new Date()))
      if (seg) todaySleepMin += seg.minutes
    })

    const sumAmount = (arr) => arr.reduce((sum, f) => sum + (Number(f.amount) || 0), 0)

    const overview = {
      todayFeedingCount: todayFeeds.length,
      todayMilkMl: sumAmount(todayFeeds),
      todayDiaperCount: todayDiapers.length,
      todaySleepMinutes: todaySleepMin,
      todayWaterMl: todayWaters.reduce((s, w) => s + (Number(w.amount) || 0), 0),
      todaySupplementNames: [...new Set(todaySupplements.map((s) => s.name))],
      memberCount: members.length,
      activeTodayCount: memberList.filter((m) => m.today > 0).length,
    }

    // -------- 作息规律 --------
    // 24 小时喂奶分布
    const hourHist = Array.from({ length: 24 }, (_, i) => ({ hour: i, count: 0 }))
    feedings.forEach((f) => {
      const h = new Date(f.time).getHours()
      hourHist[h].count += 1
    })

    // 平均喂奶间隔（同一天内相邻两顿，间隔超过 8 小时视为跨夜不计）
    const byDay = new Map()
    feedings.forEach((f) => {
      const key = formatDate(new Date(f.time))
      if (!byDay.has(key)) byDay.set(key, [])
      byDay.get(key).push(new Date(f.time).getTime())
    })
    const intervals = []
    byDay.forEach((times) => {
      times.sort((a, b) => a - b)
      for (let i = 1; i < times.length; i++) {
        const gap = Math.round((times[i] - times[i - 1]) / 60000)
        if (gap > 0 && gap <= 480) intervals.push(gap)
      }
    })
    const avgIntervalMin = intervals.length
      ? Math.round(intervals.reduce((a, b) => a + b, 0) / intervals.length)
      : null

    // 夜间（20:00-06:00）睡眠段数 → 平均夜醒/夜奶节奏；最长连续睡眠
    let nightSleepCount = 0
    let longestSleepMin = 0
    sleeps.forEach((s) => {
      const start = new Date(s.startTime)
      const end = s.endTime ? new Date(s.endTime) : new Date()
      const sh = start.getHours()
      if (sh >= 20 || sh < 6) nightSleepCount += 1
      const minutes = s.duration || diffMinutes(start, end)
      if (minutes > longestSleepMin) longestSleepMin = minutes
    })

    // 每顿平均奶量
    const formulaFeeds = feedings.filter((f) => Number(f.amount) > 0)
    const avgMilkMl = formulaFeeds.length
      ? Math.round(formulaFeeds.reduce((s, f) => s + Number(f.amount), 0) / formulaFeeds.length)
      : null

    const rhythm = {
      hourHist,
      peakHours: hourHist
        .filter((x) => x.count > 0)
        .sort((a, b) => b.count - a.count)
        .slice(0, 3)
        .map((x) => `${x.hour}:00`),
      avgIntervalMinutes: avgIntervalMin,
      avgIntervalText: avgIntervalMin ? `${Math.floor(avgIntervalMin / 60)}小时${avgIntervalMin % 60}分` : '—',
      nightSleepCount,
      nightSleepPerDay: Number((nightSleepCount / days).toFixed(1)),
      longestSleepText: longestSleepMin
        ? `${Math.floor(longestSleepMin / 60)}小时${longestSleepMin % 60}分`
        : '—',
      avgMilkMl,
      feedingPerDay: Number((feedings.length / days).toFixed(1)),
    }

    // -------- 近 N 天趋势 --------
    const trend = []
    for (let i = days - 1; i >= 0; i--) {
      const dayStart = startOfDay(new Date(todayStart.getTime() - i * 86400000))
      const dayEnd = endOfDay(dayStart)
      const dayFeeds = feedings.filter((f) => {
        const t = new Date(f.time)
        return t >= dayStart && t <= dayEnd
      })
      const dayDiapers = diapers.filter((d) => {
        const t = new Date(d.time)
        return t >= dayStart && t <= dayEnd
      })
      let sleepMin = 0
      sleeps.forEach((s) => {
        const seg = clipSleep(s.startTime, s.endTime, dayStart, dayEnd)
        if (seg) sleepMin += seg.minutes
      })
      trend.push({
        date: formatDate(dayStart),
        label: `${dayStart.getMonth() + 1}/${dayStart.getDate()}`,
        milkMl: sumAmount(dayFeeds),
        feedingCount: dayFeeds.length,
        diaperCount: dayDiapers.length,
        sleepHours: Number((sleepMin / 60).toFixed(1)),
      })
    }

    // -------- 操作流水 --------
    const logList = logs.slice(0, 60).map((l) => ({
      id: Number(l.id),
      userId: l.userId,
      userName: nameOf(l.userId),
      action: l.action,
      text: actionText(l, formatDate(new Date())),
      targetType: l.targetType,
      targetLabel: KIND_LABEL[l.targetType] || '',
      viewDate: l.viewDate,
      detail: l.detail,
      ip: l.ip,
      at: l.createdAt,
      timeText: formatTime(l.createdAt),
      dateText: formatDate(new Date(l.createdAt)),
    }))

    // -------- 宝宝档案 --------
    const ageDays = baby.birthday
      ? Math.max(
          0,
          Math.floor(
            (todayStart - new Date(String(baby.birthday).replace(/-/g, '/'))) / 86400000
          )
        )
      : null

    res.apiSuccess({
      baby: {
        id: baby.id,
        name: baby.name,
        gender: baby.gender,
        birthday: baby.birthday,
        ageDays,
        createdAt: baby.createdAt,
      },
      range: { days, from: formatDate(rangeStart), to: formatDate(rangeEnd) },
      overview,
      members: memberList,
      rhythm,
      trend,
      logs: logList,
    })
  } catch (err) {
    next(err)
  }
})

// ============ 操作流水（分页） ============

router.get('/activity', adminAuth, async (req, res, next) => {
  try {
    const babyId = Number(req.query.babyId) || null
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50))
    const offset = Math.max(0, Number(req.query.offset) || 0)
    const action = req.query.action ? String(req.query.action) : ''

    const where = {}
    if (babyId) where.babyId = babyId
    if (action) where.action = action

    const { rows, count } = await ActivityLog.findAndCountAll({
      where,
      order: [['createdAt', 'DESC']],
      limit,
      offset,
      raw: true,
    })

    const userIds = [...new Set(rows.map((r) => r.userId).filter(Boolean))]
    const parentNames = await buildParentNameMap(userIds)

    const todayStr = formatDate(new Date())
    res.apiSuccess({
      total: count,
      list: rows.map((l) => ({
        id: Number(l.id),
        userId: l.userId,
        userName: parentNames.get(Number(l.userId)) || `用户${l.userId}`,
        action: l.action,
        text: actionText(l, todayStr),
        viewDate: l.viewDate,
        detail: l.detail,
        ip: l.ip,
        at: l.createdAt,
      })),
    })
  } catch (err) {
    next(err)
  }
})

// ============ 用户活跃度统计（全局，不依赖宝宝） ============

/**
 * GET /api/admin/active-users?days=7
 * 统计最近有多少用户在用小程序
 * 活跃口径：ActivityLog 中出现过的去重 user_id（登录/查看/记录都算活跃）
 * - summary：累计用户、今日活跃、近7天活跃、近30天活跃、活跃率、今日新增
 * - daily：近 N 天每日活跃用户数（DAU）
 * - topUsers：近 N 天最活跃的用户排行
 */
router.get('/active-users', adminAuth, async (req, res, next) => {
  try {
    const rawDays = req.query.days
    const numDays = rawDays === undefined ? 7 : Number(rawDays)
    const days = Math.min(90, Math.max(1, isFinite(numDays) ? numDays : 7))
    const since = startOfDaysAgo(days - 1)

    // createdAt 映射到 created_at 列；用 literal 避免别名解析问题
    const createdAtCol = literal('created_at')

    // 累计用户数（未被软删除）
    const totalUsers = await User.count({ where: { status: 1 } })

    // 各时间窗内的去重活跃用户数
    const distinctActive = async (from) => {
      const rows = await ActivityLog.findAll({
        attributes: [[fn('COUNT', fn('DISTINCT', literal('user_id'))), 'cnt']],
        where: {
          userId: { [Op.not]: null },
          createdAt: { [Op.gte]: from },
        },
        raw: true,
      })
      return Number(rows[0] && rows[0].cnt) || 0
    }

    const [todayActive, week7, month30, periodActive] = await Promise.all([
      distinctActive(startOfDay(new Date())),
      distinctActive(startOfDaysAgo(6)),
      distinctActive(startOfDaysAgo(29)),
      distinctActive(since),
    ])

    // 今日新增用户
    const todayNew = await User.count({
      where: { status: 1, createTime: { [Op.gte]: startOfDay(new Date()) } },
    })

    // 近 N 天每日活跃 DAU（按天去重 user_id）
    const dauRows = await ActivityLog.findAll({
      attributes: [
        [fn('DATE', createdAtCol), 'd'],
        [fn('COUNT', fn('DISTINCT', literal('user_id'))), 'cnt'],
      ],
      where: { userId: { [Op.not]: null }, createdAt: { [Op.gte]: since } },
      group: [fn('DATE', createdAtCol)],
      raw: true,
    })
    const dauMap = {}
    dauRows.forEach((r) => {
      const key = r.d instanceof Date ? formatDate(r.d) : String(r.d).slice(0, 10)
      dauMap[key] = Number(r.cnt) || 0
    })
    const daily = []
    for (let i = days - 1; i >= 0; i--) {
      const d = startOfDaysAgo(i)
      const key = formatDate(d)
      daily.push({
        date: key,
        label: `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`,
        active: dauMap[key] || 0,
      })
    }

    // 近 N 天最活跃用户排行（按日志条数）
    const topRows = await ActivityLog.findAll({
      attributes: [
        'userId',
        [fn('COUNT', '*'), 'actions'],
        [fn('MAX', createdAtCol), 'lastAt'],
      ],
      where: { userId: { [Op.not]: null }, createdAt: { [Op.gte]: since } },
      group: ['userId'],
      order: [[fn('COUNT', '*'), 'DESC']],
      limit: 10,
      raw: true,
    })

    const userIds = [...new Set(topRows.map((r) => r.userId).filter(Boolean))]
    const parentNames = await buildParentNameMap(userIds)

    const topUsers = topRows.map((r) => ({
      userId: r.userId,
      name: parentNames.get(Number(r.userId)) || `用户${r.userId}`,
      actions: Number(r.actions) || 0,
      lastAt: r.lastAt || null,
    }))

    res.apiSuccess({
      days,
      summary: {
        totalUsers,
        todayActive,
        week7,
        month30,
        periodActive,
        activeRate: totalUsers > 0 ? Math.round((week7 / totalUsers) * 1000) / 10 : 0,
        todayNew,
      },
      daily,
      topUsers,
    })
  } catch (err) {
    next(err)
  }
})

// ============ 全站用户排行（按用户账号，不依赖宝宝） ============

/** 预置时间窗：周 / 半月 / 月 / 半年 / 年 */
const USER_RANK_PERIODS = {
  week: { days: 7, label: '近一周' },
  halfmonth: { days: 15, label: '近半月' },
  month: { days: 30, label: '近一月' },
  halfyear: { days: 180, label: '近半年' },
  year: { days: 365, label: '近一年' },
}

/**
 * GET /api/admin/user-rank?period=week&days=
 * 整个系统所有用户的活跃度排行（用户账号维度，不是宝宝/家庭维度）
 * - users：全部用户按活跃分排序（记录数 + 操作数），含零活跃用户
 * - summary：累计用户、活跃用户、未活跃用户、区间记录数与操作数
 */
router.get('/user-rank', adminAuth, async (req, res, next) => {
  try {
    const periodKey = String(req.query.period || 'week')
    const preset = USER_RANK_PERIODS[periodKey] || USER_RANK_PERIODS.week
    let days = preset.days
    let isCustom = false
    if (req.query.days !== undefined) {
      const d = Number(req.query.days)
      if (isFinite(d) && d >= 1) {
        days = Math.min(366, Math.floor(d))
        isCustom = days !== preset.days
      }
    }
    const since = startOfDaysAgo(days - 1)
    const until = endOfDay(new Date())
    const timeWhere = { [Op.between]: [since, until] }
    const createdCol = literal('created_at')
    const toNum = (v) => Number(v) || 0

    // 全部有效用户
    const userRows = await User.findAll({
      where: { status: 1 },
      attributes: ['id', 'nickName', 'createTime'],
      raw: true,
    })
    const parentNames = await buildParentNameMap(userRows.map((u) => u.id))

    // 每个用户关联到的宝宝数（owner + member）
    const babyRows = await BabyMember.findAll({
      where: { status: 1 },
      attributes: ['userId', 'babyId'],
      raw: true,
    })
    const babiesByUser = new Map()
    babyRows.forEach((m) => {
      if (!m.userId || !m.babyId) return
      if (!babiesByUser.has(m.userId)) babiesByUser.set(m.userId, new Set())
      babiesByUser.get(m.userId).add(m.babyId)
    })

    // 区间内记录数（按创建用户聚合）
    const recordsByUser = new Map()
    const recordModels = [
      [FeedingRecord, 'time'],
      [DiaperRecord, 'time'],
      [ExerciseRecord, 'time'],
      [GrowthRecord, 'time'],
      [TemperatureRecord, 'time'],
      [SpitUpRecord, 'time'],
      [BathRecord, 'time'],
      [WaterRecord, 'time'],
      [SupplementRecord, 'time'],
      [SleepRecord, 'startTime'],
    ]
    await Promise.all(
      recordModels.map(async ([Model, field]) => {
        const rows = await Model.findAll({
          attributes: ['userId'],
          where: { status: 1, [field]: timeWhere },
          raw: true,
        })
        rows.forEach((r) => {
          if (!r.userId) return
          recordsByUser.set(r.userId, (recordsByUser.get(r.userId) || 0) + 1)
        })
      })
    )

    // 区间内操作日志聚合
    const logRows = await ActivityLog.findAll({
      attributes: [
        'userId',
        [fn('COUNT', literal('*')), 'actions'],
        [fn('SUM', literal("action = 'login'")), 'logins'],
        [fn('SUM', literal("action = 'view_timeline'")), 'views'],
        [fn('MAX', createdCol), 'lastAt'],
      ],
      where: { createdAt: timeWhere, userId: { [Op.not]: null } },
      group: ['userId'],
      raw: true,
    })
    const logMap = new Map(logRows.map((r) => [Number(r.userId), r]))

    const users = userRows.map((u) => {
      const lg = logMap.get(Number(u.id)) || {}
      const recordCount = recordsByUser.get(Number(u.id)) || 0
      const actionCount = toNum(lg.actions)
      const loginCount = toNum(lg.logins)
      const viewCount = toNum(lg.views)
      const score = recordCount + actionCount
      return {
        userId: u.id,
        name: parentNames.get(Number(u.id)) || `用户${u.id}`,
        babyCount: (babiesByUser.get(Number(u.id)) || new Set()).size,
        recordCount,
        actionCount,
        loginCount,
        viewCount,
        lastAt: lg.lastAt || null,
        createTime: u.createTime || null,
        score,
        active: score > 0,
      }
    })

    users.sort(
      (a, b) =>
        b.score - a.score ||
        b.recordCount - a.recordCount ||
        b.actionCount - a.actionCount ||
        Number(a.userId) - Number(b.userId)
    )
    users.forEach((u, i) => {
      u.rank = i + 1
    })

    res.apiSuccess({
      period: USER_RANK_PERIODS[periodKey] && !isCustom ? periodKey : 'custom',
      periodLabel: USER_RANK_PERIODS[periodKey] && !isCustom ? preset.label : `近 ${days} 天`,
      days,
      from: formatDate(since),
      to: formatDate(until),
      summary: {
        totalUsers: users.length,
        activeUsers: users.filter((u) => u.active).length,
        inactiveUsers: users.filter((u) => !u.active).length,
        records: users.reduce((s, u) => s + u.recordCount, 0),
        actions: users.reduce((s, u) => s + u.actionCount, 0),
        logins: users.reduce((s, u) => s + u.loginCount, 0),
        views: users.reduce((s, u) => s + u.viewCount, 0),
      },
      users,
    })
  } catch (err) {
    next(err)
  }
})

// ============ 全局家人活跃度排行（跨所有宝宝，按家庭/宝宝维度） ============

/** 预置时间窗：周 / 半月 / 月 / 半年 / 年 */
const FAMILY_PERIODS = {
  week: { days: 7, label: '近一周' },
  halfmonth: { days: 15, label: '近半月' },
  month: { days: 30, label: '近一月' },
  halfyear: { days: 180, label: '近半年' },
  year: { days: 365, label: '近一年' },
}

/**
 * GET /api/admin/family-rank?period=week&days=
 * 所有宝宝的「家庭活跃度」排行（不再是单个宝宝内部排行）
 * - families：每个宝宝=一个家庭，按活跃分排序（记录数 + 操作数）
 * - topMembers：跨所有宝宝的最活跃家人排行
 * period 取 week/halfmonth/month/halfyear/year；也可用 days 自定义（1~366）
 */
router.get('/family-rank', adminAuth, async (req, res, next) => {
  try {
    const periodKey = String(req.query.period || 'week')
    const preset = FAMILY_PERIODS[periodKey] || FAMILY_PERIODS.week
    let days = preset.days
    let isCustom = false
    if (req.query.days !== undefined) {
      const d = Number(req.query.days)
      if (isFinite(d) && d >= 1) {
        days = Math.min(366, Math.floor(d))
        // 显式传 days 且与当前预设不符时，标记为自定义
        isCustom = days !== preset.days
      }
    }
    const since = startOfDaysAgo(days - 1)
    const until = endOfDay(new Date())
    const timeWhere = { [Op.between]: [since, until] }
    const createdCol = literal('created_at')

    // 宝宝 + 成员 + 用户
    const babies = await Baby.findAll({ where: { status: 1 }, raw: true })
    const babyIds = babies.map((b) => b.id)
    const members = babyIds.length
      ? await BabyMember.findAll({ where: { babyId: { [Op.in]: babyIds }, status: 1 }, raw: true })
      : []
    const userIds = [...new Set(members.map((m) => m.userId).filter(Boolean))]
    const users = userIds.length
      ? await User.findAll({
          where: { id: { [Op.in]: userIds } },
          attributes: ['id', 'nickName'],
          raw: true,
        })
      : []
    const userMap = new Map(users.map((u) => [u.id, u.nickName]))
    const parentNames = await buildParentNameMap([...userMap.keys()])
    const memberByBaby = new Map()
    members.forEach((m) => {
      if (!memberByBaby.has(m.babyId)) memberByBaby.set(m.babyId, [])
      memberByBaby.get(m.babyId).push(m)
    })

    // ---- 记录聚合：按宝宝 / 按用户 ----
    const recByBaby = new Map() // babyId -> { n, users:Set }
    const recByUser = new Map() // userId  -> { n, babies:Set }
    const addRec = (rows) => {
      rows.forEach((r) => {
        if (r.babyId) {
          if (!recByBaby.has(r.babyId)) recByBaby.set(r.babyId, { n: 0, users: new Set() })
          const x = recByBaby.get(r.babyId)
          x.n += 1
          if (r.userId) x.users.add(r.userId)
        }
        if (r.userId) {
          if (!recByUser.has(r.userId)) recByUser.set(r.userId, { n: 0, babies: new Set() })
          const x = recByUser.get(r.userId)
          x.n += 1
          if (r.babyId) x.babies.add(r.babyId)
        }
      })
    }
    const recordModels = [
      [FeedingRecord, 'time'],
      [DiaperRecord, 'time'],
      [ExerciseRecord, 'time'],
      [GrowthRecord, 'time'],
      [TemperatureRecord, 'time'],
      [SpitUpRecord, 'time'],
      [BathRecord, 'time'],
      [WaterRecord, 'time'],
      [SupplementRecord, 'time'],
      [SleepRecord, 'startTime'],
    ]
    await Promise.all(
      recordModels.map(async ([Model, field]) => {
        const rows = await Model.findAll({
          attributes: ['babyId', 'userId'],
          where: { status: 1, [field]: timeWhere },
          raw: true,
        })
        addRec(rows)
      })
    )

    // ---- 操作日志聚合（MySQL 条件求和，避免拉全表） ----
    const logAggAttrs = (groupCol) => [
      groupCol,
      [fn('COUNT', literal('*')), 'actions'],
      [fn('SUM', literal("action = 'login'")), 'logins'],
      [fn('SUM', literal("action = 'view_timeline'")), 'views'],
      [fn('MAX', createdCol), 'lastAt'],
    ]
    const [logByBabyRows, logByUserRows, logPairRows] = await Promise.all([
      ActivityLog.findAll({
        attributes: logAggAttrs('babyId'),
        where: { createdAt: timeWhere, babyId: { [Op.not]: null } },
        group: ['babyId'],
        raw: true,
      }),
      ActivityLog.findAll({
        attributes: logAggAttrs('userId'),
        where: { createdAt: timeWhere, userId: { [Op.not]: null } },
        group: ['userId'],
        raw: true,
      }),
      // 每个宝宝在窗口内出现过的去重用户 → 计算「活跃家人」
      ActivityLog.findAll({
        attributes: [literal('baby_id'), literal('user_id')],
        where: {
          createdAt: timeWhere,
          babyId: { [Op.not]: null },
          userId: { [Op.not]: null },
        },
        group: [literal('baby_id'), literal('user_id')],
        raw: true,
      }),
    ])

    const logBabyMap = new Map(logByBabyRows.map((r) => [Number(r.babyId), r]))
    const logUserMap = new Map(logByUserRows.map((r) => [Number(r.userId), r]))
    const logUsersByBaby = new Map()
    logPairRows.forEach((r) => {
      const b = Number(r.baby_id)
      const u = Number(r.user_id)
      if (!logUsersByBaby.has(b)) logUsersByBaby.set(b, new Set())
      logUsersByBaby.get(b).add(u)
    })
    const toNum = (v) => Number(v) || 0

    // ---- 家庭（宝宝）排行 ----
    const families = babies.map((b) => {
      const ms = memberByBaby.get(b.id) || []
      const rb = recByBaby.get(b.id) || { n: 0, users: new Set() }
      const lb = logBabyMap.get(b.id) || {}
      const activeSet = new Set([...rb.users, ...(logUsersByBaby.get(b.id) || [])])
      const owner = ms.find((m) => m.role === 'owner')
      return {
        babyId: b.id,
        name: b.name,
        gender: b.gender,
        birthday: b.birthday,
        ownerName: owner ? parentNames.get(Number(owner.userId)) || '' : parentNames.get(Number(b.userId)) || '',
        memberCount: ms.length,
        activeMembers: activeSet.size,
        recordCount: rb.n,
        actionCount: toNum(lb.actions),
        loginCount: toNum(lb.logins),
        viewCount: toNum(lb.views),
        lastActiveAt: lb.lastAt || null,
        score: rb.n + toNum(lb.actions),
      }
    })
    families.sort(
      (a, b) =>
        b.score - a.score ||
        b.recordCount - a.recordCount ||
        b.activeMembers - a.activeMembers
    )
    families.forEach((f, i) => {
      f.rank = i + 1
    })

    // ---- 跨宝宝家人排行 ----
    const topMembers = [...userMap.keys()]
      .map((uid) => {
        const ru = recByUser.get(uid) || { n: 0, babies: new Set() }
        const lu = logUserMap.get(uid) || {}
        return {
          userId: uid,
          name: parentNames.get(Number(uid)) || `用户${uid}`,
          babyCount: ru.babies.size,
          recordCount: ru.n,
          actionCount: toNum(lu.actions),
          loginCount: toNum(lu.logins),
          viewCount: toNum(lu.views),
          lastAt: lu.lastAt || null,
          score: ru.n + toNum(lu.actions),
        }
      })
      .sort((a, b) => b.score - a.score || b.recordCount - a.recordCount)
      .slice(0, 20)
    topMembers.forEach((m, i) => {
      m.rank = i + 1
    })

    const totalActions = logByBabyRows.reduce((s, r) => s + toNum(r.actions), 0)
    res.apiSuccess({
      period: FAMILY_PERIODS[periodKey] && !isCustom ? periodKey : 'custom',
      periodLabel: FAMILY_PERIODS[periodKey] && !isCustom ? preset.label : `近 ${days} 天`,
      days,
      from: formatDate(since),
      to: formatDate(until),
      summary: {
        families: babies.length,
        activeFamilies: families.filter((f) => f.activeMembers > 0).length,
        members: userIds.length,
        records: [...recByBaby.values()].reduce((s, x) => s + x.n, 0),
        actions: totalActions,
      },
      families,
      topMembers,
    })
  } catch (err) {
    next(err)
  }
})

// ============ 宝宝专属网页记录链接 ============

/**
 * GET /api/admin/web-links — 每个宝宝的独立链接（打开即用，无需登录）
 * 顺带做一次幂等兜底，防止服务启动后新建的宝宝还没来得及生成 token
 */
router.get('/web-links', adminAuth, async (req, res, next) => {
  try {
    await ensureWebTokens()
    const babies = await Baby.findAll({
      where: { status: 1 },
      order: [['id', 'ASC']],
      raw: true,
    })
    const list = babies.map((b) => ({
      babyId: b.id,
      name: b.name,
      token: b.webToken,
      url: webLink(req, b.webToken),
    }))
    res.apiSuccess({ list })
  } catch (err) {
    next(err)
  }
})

/** POST /api/admin/web-links/:id/reset — 作废旧链接并生成新链接 */
router.post('/web-links/:id/reset', adminAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const token = await resetWebToken(id)
    if (!token) return res.apiError('宝宝不存在', 404, 404)
    res.apiSuccess({ babyId: id, token, url: webLink(req, token) })
  } catch (err) {
    next(err)
  }
})

// 便于排查：后台是否已启用
router.get('/status', (req, res) => {
  res.apiSuccess({ enabled: !!config.adminPassword })
})

module.exports = router
