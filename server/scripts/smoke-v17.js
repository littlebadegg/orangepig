/**
 * 冒烟 v17：全局家人活跃度排行 GET /api/admin/family-rank
 * 前置：服务以 ADMIN_PASSWORD 启动
 * 运行：node scripts/smoke-v17.js（在 server/ 目录）
 */
const fs = require('fs')
const { sequelize, User, Baby, BabyMember, FeedingRecord, ActivityLog } = require('../models')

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
  // ===== 0. 管理员登录 & 鉴权 =====
  let r = await call('POST', '/admin/login', { body: { password: ADMIN_PWD } })
  check('管理员登录成功', r.json.code === 0 && !!r.json.data.token, r.json)
  const adminToken = r.json.data && r.json.data.token

  r = await call('GET', '/admin/family-rank', {})
  check('未登录访问被拒 401', r.status === 401, r.status)

  // ===== 1. 造两个测试家庭（一个本周活跃，一个仅 3 天前活跃）=====
  const stamp = Date.now()
  const uA = await User.create({ openid: `smoke17_a_${stamp}`, nickName: '排行妈妈A' })
  const uB = await User.create({ openid: `smoke17_b_${stamp}`, nickName: '排行爸爸B' })
  const bA = await Baby.create({ userId: uA.id, name: '冒烟排行宝宝A', gender: 1 })
  const bB = await Baby.create({ userId: uB.id, name: '冒烟排行宝宝B', gender: 2 })
  await BabyMember.create({ babyId: bA.id, userId: uA.id, role: 'owner', relation: '妈妈' })
  await BabyMember.create({ babyId: bB.id, userId: uB.id, role: 'owner', relation: '爸爸' })

  const now = new Date()
  const d3 = new Date(now); d3.setDate(d3.getDate() - 3)
  // A：今天喂奶 + 今天登录 + 3天前记录；B：仅今天 1 条记录
  await FeedingRecord.create({ babyId: bA.id, userId: uA.id, type: 'formula', amount: 120, time: now })
  await FeedingRecord.create({ babyId: bA.id, userId: uA.id, type: 'formula', amount: 130, time: d3 })
  await FeedingRecord.create({ babyId: bB.id, userId: uB.id, type: 'formula', amount: 100, time: now })
  await ActivityLog.create({ userId: uA.id, babyId: bA.id, action: 'login', createdAt: now })
  await ActivityLog.create({ userId: uA.id, babyId: bA.id, action: 'view_timeline', createdAt: now })

  try {
    // ===== 2. 各时间窗基本结构 =====
    const periods = [
      ['week', 7, '近一周'],
      ['halfmonth', 15, '近半月'],
      ['month', 30, '近一月'],
      ['halfyear', 180, '近半年'],
      ['year', 365, '近一年'],
    ]
    let prevRecords = -1
    for (const [period, days, label] of periods) {
      r = await call('GET', `/admin/family-rank?period=${period}`, { token: adminToken })
      check(`${label} 返回成功`, r.json.code === 0, r.json)
      const d = r.json.data
      check(`${label} period/days 正确`, d.period === period && d.days === days, { period: d.period, days: d.days })
      check(`${label} periodLabel 正确`, d.periodLabel === label, d.periodLabel)
      check(`${label} 汇总字段齐全`,
        'families' in d.summary && 'activeFamilies' in d.summary &&
        'members' in d.summary && 'records' in d.summary && 'actions' in d.summary, d.summary)
      check(`${label} families 是数组`, Array.isArray(d.families) && d.families.length > 0)
      check(`${label} topMembers 是数组`, Array.isArray(d.topMembers))
      // 名单包含新造的宝宝家庭
      check(`${label} 含测试家庭A`, d.families.some((f) => f.babyId === bA.id))
      // rank 连续
      check(`${label} rank 从1连续`, d.families.every((f, i) => f.rank === i + 1))
      // 时间窗越宽记录数不减
      if (prevRecords >= 0) {
        check(`${label} 记录数不小于更短窗口`, d.summary.records >= prevRecords, { cur: d.summary.records, prev: prevRecords })
      }
      prevRecords = d.summary.records
    }

    // ===== 3. week 窗口：A 的记录数应 > B（A 今天+3天前共2条，B 仅1条）=====
    r = await call('GET', '/admin/family-rank?period=week', { token: adminToken })
    const fa = r.json.data.families.find((f) => f.babyId === bA.id)
    const fb = r.json.data.families.find((f) => f.babyId === bB.id)
    check('本周家庭A记录数=2', fa.recordCount === 2, fa)
    check('本周家庭B记录数=1', fb.recordCount === 1, fb)
    check('家庭A有活跃家人', fa.activeMembers >= 1, fa)
    check('家庭A操作日志已计入', fa.actionCount >= 2, fa)
    check('家庭A登录数≥1', fa.loginCount >= 1, fa)

    // ===== 4. days 自定义参数 =====
    r = await call('GET', '/admin/family-rank?days=10', { token: adminToken })
    check('自定义 days=10 生效', r.json.code === 0 && r.json.data.days === 10 && r.json.data.period === 'custom', { days: r.json.data && r.json.data.days, period: r.json.data && r.json.data.period })

    // ===== 5. topMembers 排名结构 =====
    r = await call('GET', '/admin/family-rank?period=week', { token: adminToken })
    const tm = r.json.data.topMembers
    check('topMembers 含排行妈妈A', tm.some((m) => m.userId === uA.id), tm.map((m) => m.name))
    check('topMembers rank 连续', tm.every((m, i) => m.rank === i + 1))
    check('topMembers 字段齐全', tm.every((m) =>
      'babyCount' in m && 'recordCount' in m && 'actionCount' in m && 'score' in m))
  } finally {
    // ===== 清理 =====
    await FeedingRecord.destroy({ where: { babyId: [bA.id, bB.id] } })
    await ActivityLog.destroy({ where: { babyId: [bA.id, bB.id] } })
    await ActivityLog.destroy({ where: { userId: [uA.id, uB.id] } })
    await BabyMember.destroy({ where: { babyId: [bA.id, bB.id] } })
    await Baby.destroy({ where: { id: [bA.id, bB.id] } })
    await User.destroy({ where: { id: [uA.id, uB.id] } })
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  if (fail > 0) process.exitCode = 1
}
main().catch((e) => { console.error('冒烟异常:', e); process.exitCode = 1 })
  .finally(() => sequelize.close())
