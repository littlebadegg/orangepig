/**
 * 冒烟 v18 — 全站用户排行 GET /api/admin/user-rank
 * 只读，不创建任何测试数据。
 */
const http = require('http')

const HOST = '127.0.0.1'
const PORT = 3000
let pass = 0
let fail = 0

function request(path, options) {
  options = options || {}
  return new Promise((resolve, reject) => {
    const data = options.body ? JSON.stringify(options.body) : null
    const req = http.request(
      {
        host: HOST,
        port: PORT,
        path,
        method: options.method || 'GET',
        headers: Object.assign(
          { 'Content-Type': 'application/json' },
          options.token ? { Authorization: 'Bearer ' + options.token } : {},
          data ? { 'Content-Length': Buffer.byteLength(data) } : {}
        ),
      },
      (res) => {
        let raw = ''
        res.on('data', (c) => (raw += c))
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw))
          } catch (e) {
            reject(new Error('JSON 解析失败: ' + raw.slice(0, 200)))
          }
        })
      }
    )
    req.on('error', reject)
    if (data) req.write(data)
    req.end()
  })
}

function ok(name, cond, extra) {
  if (cond) {
    pass += 1
  } else {
    fail += 1
    console.error('  ✗ ' + name + (extra ? ' | ' + extra : ''))
  }
}

async function main() {
  const login = await request('/api/admin/login', {
    method: 'POST',
    body: { password: process.env.SMOKE_ADMIN_PASSWORD || 'smoketest2026' },
  })
  ok('管理员登录成功', login.code === 0 && !!login.data.token, JSON.stringify(login).slice(0, 160))
  const token = login.data && login.data.token
  if (!token) throw new Error('登录失败，终止')

  const periods = [
    ['week', 7],
    ['halfmonth', 15],
    ['month', 30],
    ['halfyear', 180],
    ['year', 365],
  ]
  const prev = { activeUsers: -1, records: -1, actions: -1 }

  for (const [period, expectedDays] of periods) {
    const res = await request('/api/admin/user-rank?period=' + period, { token })
    const d = res.data || {}
    const s = d.summary || {}
    const users = d.users || []

    ok(period + ' 返回成功', res.code === 0)
    ok(period + ' 时间窗正确', d.period === period && d.days === expectedDays, `${d.period}/${d.days}`)
    ok(period + ' 起止日期格式', /^\d{4}-\d{2}-\d{2}$/.test(d.from || '') && /^\d{4}-\d{2}-\d{2}$/.test(d.to || ''))
    ok(period + ' 用户列表非空', users.length > 0, `len=${users.length}`)
    ok(period + ' 列表数=汇总总数', users.length === s.totalUsers, `${users.length}/${s.totalUsers}`)
    ok(period + ' 活跃+未活跃=总数', (s.activeUsers || 0) + (s.inactiveUsers || 0) === s.totalUsers)
    ok(period + ' 排名连续', users.every((u, i) => u.rank === i + 1))
    ok(period + ' 活跃分降序', users.every((u, i) => i === 0 || users[i - 1].score >= u.score))
    ok(period + ' 分=记录+操作', users.every((u) => u.score === (u.recordCount || 0) + (u.actionCount || 0)))
    ok(period + ' 记录汇总一致', users.reduce((a, u) => a + (u.recordCount || 0), 0) === (s.records || 0))
    ok(period + ' 操作汇总一致', users.reduce((a, u) => a + (u.actionCount || 0), 0) === (s.actions || 0))
    ok(period + ' 时间窗单调-活跃', (s.activeUsers || 0) >= prev.activeUsers, `${s.activeUsers}>=${prev.activeUsers}`)
    ok(period + ' 时间窗单调-记录', (s.records || 0) >= prev.records, `${s.records}>=${prev.records}`)
    ok(period + ' 时间窗单调-操作', (s.actions || 0) >= prev.actions, `${s.actions}>=${prev.actions}`)

    prev.activeUsers = s.activeUsers || 0
    prev.records = s.records || 0
    prev.actions = s.actions || 0
  }

  const custom = await request('/api/admin/user-rank?days=10', { token })
  ok('自定义 days 生效', custom.data.period === 'custom' && custom.data.days === 10, `${custom.data.period}/${custom.data.days}`)
  ok('自定义 days 列表数=总数', (custom.data.users || []).length === (custom.data.summary || {}).totalUsers)

  console.log(`\nsmoke-v18 完成：${pass} 通过，${fail} 失败`)
  if (fail > 0) process.exit(1)
}

main().catch((e) => {
  console.error('smoke-v18 异常:', e.message)
  process.exit(1)
})
