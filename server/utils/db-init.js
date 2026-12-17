/**
 * 数据库自动初始化
 *
 * 服务启动时调用一次，实现「拉代码 → docker compose up → 直接用」：
 * 1. 确保数据库存在
 * 2. 清理旧版本遗留表（社交 / 相册）
 * 3. 建/更新表结构
 * 4. 首次运行时插入演示数据
 *
 * 幂等：重复执行不会重复插数据，也不会破坏已有数据
 */
const { Sequelize } = require('sequelize')
const config = require('../config')
const {
  sequelize,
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
  CustomFeed,
  CareTip,
} = require('../models')
const CARE_TIPS = require('./care-tips-data')
const { ensureWebTokens } = require('./web-link')

/** 连接 MySQL 实例（不指定库名）创建数据库 */
async function ensureDatabase() {
  const root = new Sequelize('', config.mysql.username, config.mysql.password, {
    host: config.mysql.host,
    port: config.mysql.port,
    dialect: 'mysql',
    timezone: '+08:00',
    logging: false,
  })
  try {
    await root.query(
      `CREATE DATABASE IF NOT EXISTS \`${config.mysql.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    )
    console.log(`[DB] 数据库 ${config.mysql.database} 已就绪`)
  } catch (err) {
    // 无建库权限时跳过，用已有库
    console.warn('[DB] 建库跳过（无权限）:', err.message)
  } finally {
    await root.close()
  }
}

/** 删除旧版本遗留表 */
async function dropLegacyTables() {
  const legacy = ['photos', 'likes', 'comments', 'follows', 'posts']
  for (const table of legacy) {
    try {
      await sequelize.query(`DROP TABLE IF EXISTS \`${table}\``)
    } catch (e) {
      // 表不存在或无权限，忽略
    }
  }
}

/**
 * 老数据补齐：
 * 1. 没有邀请码的宝宝生成邀请码
 * 2. 没有 owner 成员记录的宝宝补一条（共享功能上线前创建的宝宝）
 */
async function backfillSharing() {
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const randCode = () =>
    Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('')

  const babies = await Baby.findAll({ where: { status: 1 }, raw: true })
  for (const baby of babies) {
    if (!baby.inviteCode) {
      await Baby.update({ inviteCode: randCode() }, { where: { id: baby.id } })
    }
    const ownerMember = await BabyMember.findOne({
      where: { babyId: baby.id, userId: baby.userId, status: 1 },
    })
    if (!ownerMember) {
      await BabyMember.create({
        babyId: baby.id,
        userId: baby.userId,
        role: 'owner',
        relation: '',
      })
    }
  }
}

/**
 * 养育小贴士 seed（幂等）
 * 按标题判断：库里已有同名 tip 就跳过，方便以后增改内容
 */
async function seedCareTips() {
  const existing = await CareTip.count()
  if (existing >= CARE_TIPS.length) return

  for (const tip of CARE_TIPS) {
    const found = await CareTip.findOne({ where: { title: tip.title, minDays: tip.minDays } })
    if (!found) {
      await CareTip.create(tip)
    }
  }
  console.log(`[DB] 养育小贴士已同步（共 ${CARE_TIPS.length} 条）`)
}

/** 插入演示数据（仅在首次运行时） */
async function seed() {
  const babyCount = await Baby.count()
  if (babyCount > 0) return

  let user = await User.findOne({ order: [['id', 'ASC']] })
  if (!user) {
    user = await User.create({
      openid: 'demo_openid_' + Date.now(),
      nickName: '演示家长',
    })
  }

  const baby = await Baby.create({
    userId: user.id,
    name: '小橙子',
    gender: 1,
    birthday: '2026-02-10',
    inviteCode: 'DEMO66',
  })
  await User.update({ currentBabyId: baby.id }, { where: { id: user.id } })

  await BabyMember.create({
    babyId: baby.id,
    userId: user.id,
    role: 'owner',
    relation: '妈妈',
  })

  const now = new Date()
  const at = (h, m) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0)

  await FeedingRecord.bulkCreate([
    { babyId: baby.id, userId: user.id, type: 'formula', amount: 120, time: at(6, 30) },
    { babyId: baby.id, userId: user.id, type: 'formula', amount: 150, time: at(9, 30) },
    { babyId: baby.id, userId: user.id, type: 'breast', duration: 20, time: at(12, 10) },
    { babyId: baby.id, userId: user.id, type: 'formula', amount: 180, time: at(15, 40) },
  ])

  await DiaperRecord.bulkCreate([
    { babyId: baby.id, userId: user.id, type: 'pee', time: at(7, 0) },
    { babyId: baby.id, userId: user.id, type: 'poo', time: at(10, 15) },
    { babyId: baby.id, userId: user.id, type: 'both', time: at(14, 0) },
    { babyId: baby.id, userId: user.id, type: 'pee', time: at(17, 20) },
  ])

  await SleepRecord.bulkCreate([
    {
      babyId: baby.id,
      userId: user.id,
      startTime: at(8, 0),
      endTime: at(9, 30),
      duration: 90,
      recordStatus: 1,
    },
    {
      babyId: baby.id,
      userId: user.id,
      startTime: at(13, 0),
      endTime: at(14, 30),
      duration: 90,
      recordStatus: 1,
    },
  ])

  await ExerciseRecord.bulkCreate([
    { babyId: baby.id, userId: user.id, duration: 5, result: 1, time: at(9, 0) },
    { babyId: baby.id, userId: user.id, duration: 10, result: 1, time: at(16, 10) },
  ])

  await TemperatureRecord.bulkCreate([
    { babyId: baby.id, userId: user.id, temperature: 36.8, method: 'ear', time: at(7, 30) },
    { babyId: baby.id, userId: user.id, temperature: 37.0, method: 'ear', time: at(19, 0) },
  ])

  await SpitUpRecord.bulkCreate([
    { babyId: baby.id, userId: user.id, level: 1, time: at(10, 5) },
    { babyId: baby.id, userId: user.id, level: 2, time: at(16, 30) },
  ])

  await BathRecord.bulkCreate([
    {
      babyId: baby.id,
      userId: user.id,
      duration: 10,
      waterTemp: 38.0,
      time: at(18, 30),
    },
  ])

  // 身高体重测得少，给两条不同日期的，方便看「最近一次」
  const daysAgo = (n) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - n, 10, 0, 0)

  await GrowthRecord.bulkCreate([
    {
      babyId: baby.id,
      userId: user.id,
      height: 62.5,
      weight: 6.8,
      time: daysAgo(15),
    },
    {
      babyId: baby.id,
      userId: user.id,
      height: 64.0,
      weight: 7.2,
      time: at(10, 0),
    },
  ])

  console.log(`[DB] 演示数据已创建：宝宝「${baby.name}」`)
}

/**
 * 幂等补列：确保新增字段已落到物理表
 *
 * 背景：历史上 sync({alter}) 因 openid 索引超限一直失败，导致后加的字段
 * （如 babies.contact_phone）从未真正建进表里，代码却已引用 → 运行时报
 * "Unknown column"。这里对这类字段显式检查并补列，不依赖 alter 的行为。
 */
async function ensureColumns() {
  const dbName = config.mysql.database
  // [表名, 列名, 建列 SQL 片段]
  const wanted = [
    ['babies', 'contact_phone', 'VARCHAR(20) NULL DEFAULT NULL COMMENT \'家庭联系手机号\''],
    ['babies', 'web_token', 'VARCHAR(64) NULL DEFAULT NULL COMMENT \'网页快捷记录链接token\''],
  ]
  for (const [table, column, definition] of wanted) {
    try {
      const [rows] = await sequelize.query(
        `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = :db AND TABLE_NAME = :t AND COLUMN_NAME = :c`,
        { replacements: { db: dbName, t: table, c: column } }
      )
      if (!Number(rows[0].c)) {
        await sequelize.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`)
        console.log(`[DB] 已补列 ${table}.${column}`)
      }
    } catch (err) {
      console.warn(`[DB] 补列 ${table}.${column} 失败:`, err.message)
    }
  }
}

/**
 * 清理 Sequelize sync({alter}) 反复重建的冗余唯一索引
 *
 * 背景：User.openid 设了 unique:true，但 sync({alter}) 每次启动都找不到它
 * 期望的索引名，于是新建一个 openid_2、openid_3……久而久之撞到 MySQL
 * 单表 64 索引上限，报 "Too many keys specified; max 64 keys allowed"。
 * 这里幂等地删除 openid_<数字> 这类冗余索引，只保留原始的 openid（它已是 UNIQUE）。
 * @returns {number} 删除的索引数
 */
async function cleanupDupIndexes() {
  try {
    const dbName = config.mysql.database
    const [rows] = await sequelize.query(
      `SELECT INDEX_NAME AS idx FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = :db AND TABLE_NAME = 'users'
         AND INDEX_NAME REGEXP '^openid_[0-9]+$'
       GROUP BY INDEX_NAME`,
      { replacements: { db: dbName } }
    )
    let removed = 0
    for (const row of rows) {
      const name = row.idx
      if (!/^openid_[0-9]+$/.test(name)) continue // 双保险：只删纯数字后缀
      await sequelize.query(`ALTER TABLE \`users\` DROP INDEX \`${name}\``)
      removed++
    }
    if (removed > 0) console.log(`[DB] 已清理 ${removed} 个冗余 openid 索引`)
    return removed
  } catch (err) {
    // 清理失败不阻断启动（可能表还不存在等），仅告警
    console.warn('[DB] 清理冗余索引失败（不影响启动）:', err.message)
    return 0
  }
}

/**
 * 执行初始化（幂等）
 * @param {Object} opts
 * @param {boolean} opts.seedDemo - 是否插入演示数据，默认 true
 */
async function initDatabase(opts = {}) {
  const { seedDemo = true } = opts

  await ensureDatabase()
  await sequelize.authenticate()
  console.log('[DB] MySQL connected')

  await dropLegacyTables()

  // alter: true — 补齐旧表新增列（如 users.current_baby_id）
  // SKIP_SYNC=1：本地反复重启时跳过同步（会用纯建表模式兜底，见下）
  if (process.env.SKIP_SYNC === '1') {
    console.log('[DB] 跳过 alter 同步（SKIP_SYNC=1），仅确保表存在')
    await sequelize.sync() // 只建不存在的表，不改动现有表结构、不碰索引
  } else {
    // 先清理历史累积的冗余索引，腾出名额，避免 sync 时撞 64 上限
    await cleanupDupIndexes()
    try {
      await sequelize.sync({ alter: true })
    } catch (err) {
      // 兜底：若仍因索引/列问题失败，再清一次并改为纯建表，保证服务可用
      if (/Too many keys|Duplicate key name|ER_DUP_KEYNAME|ER_TOO_MANY_KEYS/i.test(err.message)) {
        console.warn('[DB] sync alter 遇索引问题，清理后重试:', err.message)
        await cleanupDupIndexes()
        await sequelize.sync() // 退化为「只建缺失的表」
      } else {
        throw err
      }
    }
    console.log('[DB] 数据表已同步')
  }

  // 显式补齐历史因 sync 失败而遗漏的列
  await ensureColumns()

  await backfillSharing()
  await ensureWebTokens()
  await seedCareTips()

  if (seedDemo) {
    await seed()
  }
}

module.exports = { initDatabase, ensureDatabase, dropLegacyTables, cleanupDupIndexes, ensureColumns, seed }
