/**
 * 冒烟 v19：家长显示名「宝宝名家长」 buildParentNameMap
 * 前置：服务以 ADMIN_PASSWORD 启动；在 server/ 目录运行（dotenv 读 server/.env）
 * 自建受控数据 → 直接测工具函数 → 经 /babies 与 /user-rank 接口验证 → 清理
 */
const fs = require('fs')
const { sequelize, User, Baby, BabyMember } = require('../models')
const config = require('../config')
const { buildParentNameMap } = require('../utils/parent-name')

const BASE = 'http://127.0.0.1:3000/api'
function readAdminPwd() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD
  try { return fs.readFileSync('/tmp/orangepig-admin-test.txt', 'utf8').trim() } catch (e) { return '' }
}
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

async function main() {
  const stamp = Date.now()
  const created = { users: [], babies: [], members: [] }

  try {
    // ===== 0. 管理员登录 =====
    let r = await call('POST', '/admin/login', { body: { password: readAdminPwd() } })
    check('管理员登录成功', r.json.code === 0 && !!r.json.data.token, r.json)
    const adminToken = r.json.data && r.json.data.token

    // ===== 1. 造数据 =====
    // A：单宝宝「冒烟橙A」，昵称"张三"
    const uA = await User.create({ openid: `smoke19_a_${stamp}`, nickName: '张三' })
    const bA = await Baby.create({ name: '冒烟橙A', userId: uA.id, birthday: '2026-01-01', gender: 0 })
    const mA = await BabyMember.create({ babyId: bA.id, userId: uA.id, role: 'owner', relation: '妈妈' })
    created.users.push(uA); created.babies.push(bA); created.members.push(mA)

    // B：两个宝宝，先建 B1 再建 B2，currentBabyId 指向 B2 → 应显示 B2 的名字
    const uB = await User.create({ openid: `smoke19_b_${stamp}`, nickName: '李四' })
    const bB1 = await Baby.create({ name: '冒烟橙B1', userId: uB.id, birthday: '2026-02-01', gender: 0 })
    const bB2 = await Baby.create({ name: '冒烟橙B2', userId: uB.id, birthday: '2026-03-01', gender: 0 })
    const mB1 = await BabyMember.create({ babyId: bB1.id, userId: uB.id, role: 'owner', relation: '爸爸' })
    const mB2 = await BabyMember.create({ babyId: bB2.id, userId: uB.id, role: 'member', relation: '爷爷' })
    uB.currentBabyId = bB2.id
    await uB.save()
    created.users.push(uB); created.babies.push(bB1, bB2); created.members.push(mB1, mB2)

    // C：无宝宝的用户 → 回退昵称
    const uC = await User.create({ openid: `smoke19_c_${stamp}`, nickName: '王五昵称' })
    created.users.push(uC)

    // ===== 2. 直接测工具函数 =====
    const map = await buildParentNameMap([uA.id, uB.id, uC.id])
    check('单宝宝 → 宝宝名家长', map.get(uA.id) === '冒烟橙A家长', map.get(uA.id))
    check('多宝宝 + currentBabyId → 指向宝宝名家长', map.get(uB.id) === '冒烟橙B2家长', map.get(uB.id))
    check('无宝宝 → 回退昵称', map.get(uC.id) === '王五昵称', map.get(uC.id))

    // 清掉 currentBabyId 后应回退到最早关联的宝宝 B1
    uB.currentBabyId = null
    await uB.save()
    const map2 = await buildParentNameMap([uB.id])
    check('多宝宝无 current → 最早关联宝宝名家长', map2.get(uB.id) === '冒烟橙B1家长', map2.get(uB.id))

    // ===== 3. 经接口验证 =====
    r = await call('GET', '/admin/babies', { token: adminToken })
    check('/babies 接口 200', r.status === 200 && r.json.code === 0, r.status)
    const rowA = (r.json.data.list || []).find((b) => b.id === bA.id)
    check('/babies ownerName 为宝宝名家长', rowA && rowA.ownerName === '冒烟橙A家长', rowA && rowA.ownerName)
    check('/babies members[].name 为宝宝名家长', rowA && rowA.members.length && rowA.members[0].name === '冒烟橙A家长', rowA && rowA.members)

    r = await call('GET', '/admin/user-rank?period=year', { token: adminToken })
    check('/user-rank 接口 200', r.status === 200 && r.json.code === 0, r.status)
    const urA = (r.json.data.users || []).find((u) => u.userId === uA.id)
    check('/user-rank name 为宝宝名家长', urA && urA.name === '冒烟橙A家长', urA && urA.name)
    const urC = (r.json.data.users || []).find((u) => u.userId === uC.id)
    check('/user-rank 无宝宝用户回退昵称', urC && urC.name === '王五昵称', urC && urC.name)

    r = await call('GET', '/admin/activity?limit=200', { token: adminToken })
    check('/activity 接口 200', r.status === 200 && r.json.code === 0, r.status)
  } catch (e) {
    fail++
    console.error('异常:', e)
  } finally {
    // ===== 清理 =====
    try {
      const uids = created.users.map((u) => u.id)
      const bids = created.babies.map((b) => b.id)
      const { ActivityLog } = require('../models')
      if (uids.length) await ActivityLog.destroy({ where: { userId: uids } })
      if (bids.length) {
        // 删关联记录 associated with these babies across all record tables
        const models = require('../models')
        for (const key of ['FeedingRecord', 'DiaperRecord', 'SleepRecord', 'ExerciseRecord', 'GrowthRecord', 'TemperatureRecord', 'SpitUpRecord', 'BathRecord', 'WaterRecord', 'SupplementRecord']) {
          if (models[key]) await models[key].destroy({ where: { babyId: bids } })
        }
      }
      if (created.members.length) await BabyMember.destroy({ where: { id: created.members.map((m) => m.id) } })
      if (bids.length) await Baby.destroy({ where: { id: bids } })
      if (uids.length) await User.destroy({ where: { id: uids } })
    } catch (e) {
      console.error('清理失败:', e.message)
    }
    await sequelize.close()
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
}

main()
