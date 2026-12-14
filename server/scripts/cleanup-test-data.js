/**
 * 清理冒烟 / 测试 / 演示数据（默认只预览，不删除）
 *
 * 识别规则（双重条件，尽量只命中测试数据、不误伤真实用户）：
 *  1. 用户 openid 前缀：test_openid_ / smoke / dbg_
 *  2. 宝宝：owner 属于上述测试用户，或名字命中 冒烟 / 调试 / 手机号宝宝 / 小橙子
 *
 * 用法（在 server/ 目录运行）：
 *   node scripts/cleanup-test-data.js            # 只读预览（默认）
 *   node scripts/cleanup-test-data.js --apply    # 真正删除
 *
 * 删除顺序：各记录表 → 成员 → 自定义喂养项 → 操作日志 → 宝宝 → 用户
 * 真实用户（微信 openid，如 oWPDy0...）一律不动。
 */
const {
  sequelize, Sequelize, User, Baby, BabyMember,
  FeedingRecord, DiaperRecord, SleepRecord, ExerciseRecord, GrowthRecord,
  TemperatureRecord, SpitUpRecord, BathRecord, WaterRecord, SupplementRecord,
  CustomFeed, ActivityLog,
} = require('../models')

const OP = Sequelize.Op
const APPLY = process.argv.includes('--apply')

const TEST_OPENID_PREFIXES = ['test_openid_', 'smoke', 'dbg_']
const TEST_BABY_NAME = /(冒烟|调试|手机号宝宝|小橙子|兜底宝宝|修改宝宝|无生日宝宝|称谓必填|被改名|跨天宝宝|共享宝宝)/

const RECORD_MODELS = [
  FeedingRecord, DiaperRecord, SleepRecord, ExerciseRecord, GrowthRecord,
  TemperatureRecord, SpitUpRecord, BathRecord, WaterRecord, SupplementRecord,
]

function isTestOpenid(openid) {
  if (!openid) return false
  return TEST_OPENID_PREFIXES.some((p) => String(openid).startsWith(p))
}

async function main() {
  try {
    const [users, babies] = await Promise.all([
      User.findAll({ raw: true, order: [['id', 'ASC']] }),
      Baby.findAll({ raw: true, order: [['id', 'ASC']] }),
    ])

    const testUsers = users.filter((u) => isTestOpenid(u.openid))
    const testUserIds = new Set(testUsers.map((u) => u.id))

    const testBabies = babies.filter((b) => {
      if (testUserIds.has(b.userId)) return true
      if (TEST_BABY_NAME.test(b.name)) return true
      return false
    })
    const testBabyIds = new Set(testBabies.map((b) => b.id))

    // 真实用户若把 currentBabyId 指向了将被删的测试宝宝，需要置空
    const affectedCurrent = users.filter(
      (u) => !testUserIds.has(u.id) && testBabyIds.has(u.currentBabyId)
    )

    console.log('=== 将清理的测试用户（' + testUsers.length + '）===')
    testUsers.forEach((u) => console.log(`  user#${u.id} ${u.openid} ${u.nickName}`))
    console.log('\n=== 将清理的测试宝宝（' + testBabies.length + '）===')
    testBabies.forEach((b) =>
      console.log(`  baby#${b.id} "${b.name}" status=${b.status} owner=${b.userId} ${testUserIds.has(b.userId) ? '(测试用户)' : '(名字命中)'}`)
    )
    if (affectedCurrent.length) {
      console.log('\n=== 需置空 currentBabyId 的真实用户 ===')
      affectedCurrent.forEach((u) => console.log(`  user#${u.id} ${u.openid} → baby#${u.currentBabyId}`))
    }

    // 统计各表将删记录数
    console.log('\n=== 将删除的记录数 ===')
    let total = 0
    for (const Model of RECORD_MODELS) {
      const cnt = await Model.count({ where: { babyId: { [OP.in]: [...testBabyIds] } } })
      total += cnt
      console.log(`  ${Model.getTableName()}: ${cnt}`)
    }
    const memberCnt = await BabyMember.count({ where: { babyId: { [OP.in]: [...testBabyIds] } } })
    const customCnt = await CustomFeed.count({ where: { babyId: { [OP.in]: [...testBabyIds] } } })
    const logByBaby = await ActivityLog.count({ where: { babyId: { [OP.in]: [...testBabyIds] } } })
    const logByUser = await ActivityLog.count({ where: { userId: { [OP.in]: [...testUserIds] } } })
    console.log(`  baby_members: ${memberCnt}`)
    console.log(`  custom_feeds: ${customCnt}`)
    console.log(`  activity_logs(按宝宝): ${logByBaby}`)
    console.log(`  activity_logs(按测试用户): ${logByUser}`)

    if (!APPLY) {
      console.log('\n[预览模式] 未做任何修改。确认无误后加 --apply 执行删除。')
      return
    }

    console.log('\n[执行模式] 开始清理…')
    const babyWhere = { babyId: { [OP.in]: [...testBabyIds] } }
    for (const Model of RECORD_MODELS) {
      await Model.destroy({ where: babyWhere })
    }
    await BabyMember.destroy({ where: babyWhere })
    await CustomFeed.destroy({ where: babyWhere })
    // 日志：按测试宝宝 + 按测试用户（含登录等无 babyId 的全局日志）
    await ActivityLog.destroy({ where: babyWhere })
    await ActivityLog.destroy({ where: { userId: { [OP.in]: [...testUserIds] } } })
    // 置空真实用户指向的 currentBabyId
    for (const u of affectedCurrent) {
      await User.update({ currentBabyId: null }, { where: { id: u.id } })
    }
    // 删除宝宝、用户
    await Baby.destroy({ where: { id: { [OP.in]: [...testBabyIds] } } })
    await User.destroy({ where: { id: { [OP.in]: [...testUserIds] } } })
    console.log(`[完成] 删除 ${testBabies.length} 个宝宝、${testUsers.length} 个用户、${total} 条记录。`)
  } catch (e) {
    console.error('清理失败:', e.message)
    process.exitCode = 1
  } finally {
    await sequelize.close()
  }
}
main()
