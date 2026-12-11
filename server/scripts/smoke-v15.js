/**
 * 冒烟 v15：家庭手机号绑定 + 按手机号查询 + 凭手机号加入
 * 前置：服务已启动（本地 3000）
 * 运行：node scripts/smoke-v15.js
 */
const jwt = require('jsonwebtoken')
const { User, Baby } = require('../models')
const config = require('../config')

const BASE = 'http://127.0.0.1:3000/api'
let pass = 0
let fail = 0

function check(name, cond, extra) {
  if (cond) {
    pass++
    console.log(`✅ ${name}`)
  } else {
    fail++
    console.log(`❌ ${name}${extra !== undefined ? ' — ' + JSON.stringify(extra) : ''}`)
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

async function mkbaby(token, name) {
  const r = await call('POST', '/babies', {
    token,
    body: { name, gender: 1, birthday: '2026-09-01', relation: '妈妈' },
  })
  return r.json.data ? r.json.data.id : null
}

async function main() {
  const stamp = Date.now()
  // 生成一个当天不重复的测试手机号（避免和历史数据冲突）
  const phone = '139' + String(stamp).slice(-8)
  const phone2 = '138' + String(stamp).slice(-8)

  // 创建者 A 与家人 B
  const a = await User.create({ openid: `smoke15a_${stamp}`, nickName: '家长A' })
  const b = await User.create({ openid: `smoke15b_${stamp}`, nickName: '家人B' })
  const tokenA = jwt.sign({ userId: a.id, openid: a.openid }, config.jwtSecret, { expiresIn: '1d' })
  const tokenB = jwt.sign({ userId: b.id, openid: b.openid }, config.jwtSecret, { expiresIn: '1d' })

  const babyA = await mkbaby(tokenA, '手机号宝宝')
  check('A 创建宝宝', !!babyA, babyA)
  const babyA2 = await mkbaby(tokenA, '手机号宝宝2')
  check('A 再创建第二个宝宝', !!babyA2, babyA2)

  // ---- 绑定手机号 ----
  let r = await call('POST', `/babies/${babyA}/bind-phone`, { token: tokenA, body: { phone } })
  check('A 绑定手机号成功', r.json.code === 0 && r.json.data.phone === phone, r.json)

  r = await call('POST', `/babies/${babyA}/bind-phone`, { token: tokenA, body: { phone: '123' } })
  check('非法手机号被拒', r.json.code === 400, r.json)

  // 非创建者不能绑定
  r = await call('POST', `/babies/${babyA}/bind-phone`, { token: tokenB, body: { phone: '13900000000' } })
  check('非创建者绑定被拒 403', r.json.code === 403, r.json)

  // 同一手机号不能绑到另一个宝宝
  r = await call('POST', `/babies/${babyA2}/bind-phone`, { token: tokenA, body: { phone } })
  check('手机号已被占用时拒绝', r.json.code === 400, r.json)

  // 换一个号给第二个宝宝
  r = await call('POST', `/babies/${babyA2}/bind-phone`, { token: tokenA, body: { phone: phone2 } })
  check('第二个宝宝绑定另一手机号', r.json.code === 0, r.json)

  // ---- 按手机号查询 ----
  r = await call('GET', `/babies/by-phone/${phone}`, { token: tokenB })
  check('B 按手机号查到宝宝', r.json.code === 0 && r.json.data.babyName === '手机号宝宝', r.json)
  check('查询返回邀请人称呼', r.json.data && r.json.data.inviterName === '妈妈', r.json.data)
  check('B 尚未加入 alreadyJoined=false', r.json.data && r.json.data.alreadyJoined === false, r.json.data)

  r = await call('GET', `/babies/by-phone/13900000000`, { token: tokenB })
  check('未登记的手机号返回 404', r.json.code === 404, r.json)

  r = await call('GET', `/babies/by-phone/123`, { token: tokenB })
  check('非法手机号查询返回 400', r.json.code === 400, r.json)

  // ---- 凭手机号加入 ----
  r = await call('POST', '/babies/join-phone', { token: tokenB, body: { phone, relation: '' } })
  check('缺关系时拒绝加入', r.json.code === 400, r.json)

  r = await call('POST', '/babies/join-phone', { token: tokenB, body: { phone, relation: '爸爸' } })
  check('B 凭手机号加入成功', r.json.code === 0 && r.json.data.name === '手机号宝宝', r.json)

  r = await call('POST', '/babies/join-phone', { token: tokenB, body: { phone, relation: '爸爸' } })
  check('重复加入被拒', r.json.code === 400, r.json)

  // A 不能加入自己的宝宝
  r = await call('POST', '/babies/join-phone', { token: tokenA, body: { phone, relation: '妈妈' } })
  check('创建者不能加入自己的宝宝', r.json.code === 400, r.json)

  // 加入后 B 的宝宝列表里有它
  r = await call('GET', '/babies', { token: tokenB })
  check('B 的列表含加入的宝宝', r.json.data.list.some((x) => x.id === babyA), r.json.data)

  // ---- 未登录不能访问 ----
  r = await call('GET', `/babies/by-phone/${phone}`, {})
  check('无 token 访问被拒 401', r.json.code === 401, r.json)

  // ---- members 返回 contactPhone ----
  r = await call('GET', `/babies/${babyA}/members`, { token: tokenA })
  check('members 返回 contactPhone', r.json.data && r.json.data.contactPhone === phone, r.json.data)

  // ---- 兼容：邀请码加入仍可用 ----
  r = await call('POST', `/babies/${babyA}/invite`, { token: tokenA })
  check('邀请码接口仍可用', r.json.code === 0 && !!r.json.data.inviteCode, r.json)

  // 清理测试数据（软删除宝宝 + 删用户无妨，保留数据不影响）
  await Baby.update({ status: 0 }, { where: { id: [babyA, babyA2] } })

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('冒烟脚本异常:', e)
  process.exit(1)
})
