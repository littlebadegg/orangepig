/**
 * 冒烟 v16：后台用户活跃度统计 GET /api/admin/active-users
 * 前置：服务以 ADMIN_PASSWORD=<临时文件> 启动
 * 运行：node scripts/smoke-v16.js（在 server/ 目录，dotenv 读 server/.env）
 */
const jwt = require('jsonwebtoken')
const fs = require('fs')
const { sequelize, User, ActivityLog } = require('../models')
const config = require('../config')

const BASE = 'http://127.0.0.1:3000/api'
function readAdminPwd() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD
  try { return fs.readFileSync('/tmp/orangepig-admin-test.txt', 'utf8').trim() } catch (e) { return '' }
}
const ADMIN_PWD = readAdminPwd()
let pass = 0
let fail = 0
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`✅ ${name}`) }
  else { fail++; console.log(`❌ ${name}${extra !== undefined ? ' — ' + JSON.stringify(extra) : ''}`) }
}
async function call(method, path, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(BASE + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, json: await res.json() }
}
const p = (n) => String(n).padStart(2, '0')
const ymd = (d) => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`

async function main() {
  // ===== 0. 管理员登录 =====
  let r = await call('POST', '/admin/login', { body: { password: ADMIN_PWD } })
  check('管理员登录成功', r.json.code === 0 && !!r.json.data.token, r.json)
  const adminToken = r.json.data && r.json.data.token

  r = await call('GET', '/admin/active-users', {})
  check('未登录访问活跃统计被拒 401', r.status === 401, r.status)

  // 小程序用户 token 不能访问后台
  const stamp = Date.now()
  const fakeUser = await User.create({ openid: `smoke16_${stamp}`, nickName: '冒烟16用户' })
  const userToken = jwt.sign({ userId: fakeUser.id, openid: fakeUser.openid }, config.jwtSecret, { expiresIn: '1d' })
  r = await call('GET', '/admin/active-users', { token: userToken })
  check('小程序 token 访问后台被拒 403', r.status === 403, r.status)

  // ===== 1. 造活跃用户 + 埋点 =====
  const u1 = await User.create({ openid: `smoke16_a_${stamp}`, nickName: '活跃妈妈' })
  const u2 = await User.create({ openid: `smoke16_b_${stamp}`, nickName: '活跃爸爸' })
  const now = new Date()
  // u1：今天 3 条；u2：昨天 2 条（DAU 分属两天）
  const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1)
  const logs = [
    { userId: u1.id, action: 'login', createdAt: now },
    { userId: u1.id, action: 'view_timeline', createdAt: now },
    { userId: u1.id, action: 'record_create', createdAt: now },
    { userId: u2.id, action: 'login', createdAt: yesterday },
    { userId: u2.id, action: 'record_create', createdAt: yesterday },
  ]
  for (const l of logs) {
    await ActivityLog.create({ userId: l.userId, action: l.action, createdAt: l.createdAt })
  }
  // 一个 userId=null 的日志（不应计入活跃用户）
  await ActivityLog.create({ userId: null, action: 'login', createdAt: now })

  // ===== 2. 拉取统计 =====
  r = await call('GET', '/admin/active-users?days=7', { token: adminToken })
  check('活跃统计接口 200', r.status === 200 && r.json.code === 0, r.json)
  const d = r.json.data || {}
  const s = d.summary || {}
  check('返回 days=7', d.days === 7, d.days)
  check('今日活跃包含 u1（≥1）', s.todayActive >= 1, s.todayActive)
  check('近7天活跃包含 u1+u2（≥2）', s.week7 >= 2, s.week7)
  check('近30天活跃 ≥ 近7天', s.month30 >= s.week7, { month30: s.month30, week7: s.week7 })
  check('近7天活跃 ≥ 今日活跃', s.week7 >= s.todayActive, { week7: s.week7, today: s.todayActive })
  check('累计用户数 > 0', s.totalUsers > 0, s.totalUsers)
  check('活跃率在 0~100 之间', typeof s.activeRate === 'number' && s.activeRate >= 0 && s.activeRate <= 100, s.activeRate)
  check('今日新增为数字', typeof s.todayNew === 'number', s.todayNew)

  // ===== 3. DAU 序列 =====
  const daily = d.daily || []
  check('近7天 DAU 序列 7 个点', daily.length === 7, daily.length)
  check('DAU 首日为 6 天前日期', daily.length && daily[0].date === ymd(new Date(Date.now() - 6 * 86400000)), daily[0] && daily[0].date)
  check('DAU 末日为今天', daily.length && daily[daily.length - 1].date === ymd(now), daily[daily.length - 1] && daily[daily.length - 1].date)
  const todayDau = daily[daily.length - 1]
  const yestDau = daily[daily.length - 2]
  check('今日 DAU ≥ 1', todayDau && todayDau.active >= 1, todayDau)
  check('昨日 DAU ≥ 1', yestDau && yestDau.active >= 1, yestDau)
  check('DAU 带 label 短日期', typeof todayDau.label === 'string' && todayDau.label.includes('/'), todayDau && todayDau.label)

  // ===== 4. 活跃排行 =====
  const top = d.topUsers || []
  check('活跃排行有数据', top.length >= 2, top.length)
  const u1Row = top.find((t) => t.userId === u1.id)
  check('排行含 u1 且操作数=3', u1Row && u1Row.actions === 3, u1Row)
  check('排行带昵称', u1Row && u1Row.name === '活跃妈妈', u1Row && u1Row.name)
  check('排行按操作数降序', top.length >= 2 && top[0].actions >= top[1].actions, top.slice(0, 2))
  check('userId=null 不进排行', !top.find((t) => !t.userId), top)

  // ===== 5. days 边界 =====
  r = await call('GET', '/admin/active-users?days=1', { token: adminToken })
  check('days=1 返回单点 DAU', (r.json.data.daily || []).length === 1, r.json.data.daily)
  r = await call('GET', '/admin/active-users?days=999', { token: adminToken })
  check('days 上限夹到 90', r.json.data.days === 90 && (r.json.data.daily || []).length === 90, { days: r.json.data.days, len: (r.json.data.daily || []).length })
  r = await call('GET', '/admin/active-users?days=0', { token: adminToken })
  check('days 下限夹到 1', r.json.data.days === 1, r.json.data.days)

  // ===== 清理 =====
  await ActivityLog.destroy({ where: { userId: [u1.id, u2.id, fakeUser.id] } })
  await User.destroy({ where: { id: [u1.id, u2.id, fakeUser.id] } })

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
