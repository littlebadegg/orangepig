/**
 * 只读排查：列出所有宝宝 + 用户 + 各表记录数，用于识别冒烟/测试数据。
 * 不做任何修改。用法：cd server && node scripts/inspect-data.js
 */
const {
  sequelize, User, Baby, BabyMember,
  FeedingRecord, DiaperRecord, SleepRecord, ExerciseRecord, GrowthRecord,
  TemperatureRecord, SpitUpRecord, BathRecord, WaterRecord, SupplementRecord,
  ActivityLog,
} = require('../models')

const RECORD_MODELS = [
  ['feeding', FeedingRecord], ['diaper', DiaperRecord], ['sleep', SleepRecord],
  ['exercise', ExerciseRecord], ['growth', GrowthRecord], ['temperature', TemperatureRecord],
  ['spitup', SpitUpRecord], ['bath', BathRecord], ['water', WaterRecord],
  ['supplement', SupplementRecord],
]

async function main() {
  try {
    const [users, babies, members, logs] = await Promise.all([
      User.findAll({ raw: true, order: [['id', 'ASC']] }),
      Baby.findAll({ raw: true, order: [['id', 'ASC']] }),
      BabyMember.findAll({ raw: true }),
      ActivityLog.findAll({ attributes: ['babyId', [sequelize.fn('COUNT', sequelize.literal('*')), 'cnt']], group: ['babyId'], raw: true }),
    ])
    const logMap = {}
    logs.forEach((l) => { logMap[l.babyId] = Number(l.cnt) })

    const userMap = {}
    users.forEach((u) => { userMap[u.id] = u })

    // 每张表按 babyId 聚合（含软删除区分）
    const countsByBaby = {}
    for (const [name, Model] of RECORD_MODELS) {
      const rows = await Model.findAll({
        attributes: ['babyId', [sequelize.fn('COUNT', sequelize.literal('*')), 'cnt']],
        group: ['babyId'], raw: true,
      })
      rows.forEach((r) => {
        if (!countsByBaby[r.babyId]) countsByBaby[r.babyId] = {}
        countsByBaby[r.babyId][name] = Number(r.cnt)
      })
    }

    const memberByBaby = {}
    members.forEach((m) => {
      (memberByBaby[m.babyId] || (memberByBaby[m.babyId] = [])).push(m)
    })

    console.log('===== 用户（' + users.length + '） =====')
    users.forEach((u) => {
      console.log(`user#${u.id} openid=${u.openid} nick=${u.nickName} status=${u.status} currentBaby=${u.currentBabyId} created=${u.createTime}`)
    })

    console.log('\n===== 宝宝（' + babies.length + '） =====')
    babies.forEach((b) => {
      const c = countsByBaby[b.id] || {}
      const mem = memberByBaby[b.id] || []
      const owners = mem.filter((m) => m.role === 'owner').map((m) => userMap[m.userId] && userMap[m.userId].openid).filter(Boolean)
      const total = Object.values(c).reduce((a, x) => a + x, 0)
      console.log(
        `baby#${b.id} name="${b.name}" gender=${b.gender} birthday=${b.birthday} status=${b.status} ` +
        `created=${b.createTime} ownerOpenid=${owners.join(',') || (userMap[b.userId] && userMap[b.userId].openid) || '-'} ` +
        `members=${mem.length} records=${total} logs=${logMap[b.id] || 0}` +
        (total || logMap[b.id] ? ` detail=${JSON.stringify(c)}` : '')
      )
    })
  } catch (e) {
    console.error('排查失败:', e.message)
    process.exitCode = 1
  } finally {
    await sequelize.close()
  }
}
main()
