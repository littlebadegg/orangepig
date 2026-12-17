/**
 * Sequelize 实例初始化 + 模型关联定义
 *
 * 宝宝喂养记录小程序 — 数据模型
 *
 * 使用方式：
 *   const { User, Baby, FeedingRecord } = require('../models')
 *   const list = await FeedingRecord.findAll({ where: { babyId } })
 *
 * ⚠️ 时区处理：
 *   数据库 DATETIME 存的是东八区本地时间，sequelize 配了 timezone: '+08:00'
 *   读写往返一致，不会出现 8 小时偏移
 */
const { Sequelize, DataTypes } = require('sequelize')
const config = require('../config')

// 创建 Sequelize 实例（连接池模式）
const sequelize = new Sequelize(
  config.mysql.database,
  config.mysql.username,
  config.mysql.password,
  {
    host: config.mysql.host,
    port: config.mysql.port,
    dialect: 'mysql',
    // 关键：按东八区读写 DATETIME，保证存取一致
    timezone: '+08:00',
    pool: config.mysql.pool,
    define: {
      timestamps: true,
      createdAt: 'createTime',
      updatedAt: 'updateTime',
      underscored: true, // 驼峰 → 下划线，如 babyId → baby_id
      charset: 'utf8mb4',
      collate: 'utf8mb4_unicode_ci',
    },
    logging: process.env.NODE_ENV === 'development' ? (msg) => console.log('[SQL]', msg) : false,
  }
)

// ============ 模型定义 ============

/**
 * 用户（微信身份）
 */
const User = sequelize.define('User', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  openid: {
    type: DataTypes.STRING(64),
    allowNull: false,
    unique: true,
  },
  unionid: {
    type: DataTypes.STRING(64),
    allowNull: true,
  },
  nickName: {
    type: DataTypes.STRING(50),
    defaultValue: '宝宝家长',
    field: 'nick_name',
  },
  avatarUrl: {
    type: DataTypes.STRING(500),
    defaultValue: '',
    field: 'avatar_url',
  },
  // 当前选中的宝宝（快速切换，避免每次重新选）
  currentBabyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
    field: 'current_baby_id',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'users',
})

/**
 * 宝宝
 */
const Baby = sequelize.define('Baby', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  name: {
    type: DataTypes.STRING(30),
    allowNull: false,
    defaultValue: '宝宝',
  },
  // 性别：0 未知 / 1 男 / 2 女
  gender: {
    type: DataTypes.TINYINT,
    defaultValue: 0,
  },
  // 生日
  birthday: {
    type: DataTypes.DATEONLY,
    allowNull: true,
  },
  avatarUrl: {
    type: DataTypes.STRING(500),
    defaultValue: '',
    field: 'avatar_url',
  },
  // 邀请码：家人凭此码加入，一起记录这个宝宝
  inviteCode: {
    type: DataTypes.STRING(8),
    allowNull: true,
    field: 'invite_code',
  },
  // 家庭手机号：家人凭创建者登记的手机号加入这个宝宝（不做验证码）
  contactPhone: {
    type: DataTypes.STRING(20),
    allowNull: true,
    field: 'contact_phone',
  },
  // 网页快捷记录链接的专属 token（/w/<token>），不可猜测；后台可重置
  webToken: {
    type: DataTypes.STRING(64),
    allowNull: true,
    field: 'web_token',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'babies',
  indexes: [
    { fields: ['user_id'] },
    { fields: ['invite_code'] },
  ],
})

/**
 * 宝宝家庭成员
 * 创建者是 owner，被邀请进来的是 member，两边都能记录和查看
 */
const BabyMember = sequelize.define('BabyMember', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'baby_id',
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  // owner 创建者（可改资料/删宝宝/管成员） | member 被邀请的家人
  role: {
    type: DataTypes.ENUM('owner', 'member'),
    defaultValue: 'member',
  },
  // 和宝宝的关系称呼：妈妈 / 爸爸 / 奶奶 …，时间线里显示「谁记的」
  relation: {
    type: DataTypes.STRING(20),
    defaultValue: '',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'baby_members',
  indexes: [
    { fields: ['baby_id'] },
    { fields: ['user_id'] },
    { fields: ['baby_id', 'user_id'] },
  ],
})

/**
 * 喂养记录
 * type: formula 奶粉（记毫升）/ breast 母乳（记时长）
 */
const FeedingRecord = sequelize.define('FeedingRecord', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'baby_id',
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  // 喂养方式
  type: {
    type: DataTypes.ENUM('formula', 'breast'),
    defaultValue: 'formula',
  },
  // 奶量（毫升）— 奶粉必填
  amount: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  },
  // 时长（分钟）— 母乳亲喂时长
  duration: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  },
  // 喂养时间
  time: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  note: {
    type: DataTypes.STRING(100),
    defaultValue: '',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'feeding_records',
  indexes: [
    { fields: ['baby_id', 'time'] },
  ],
})

/**
 * 换尿片记录
 * type: pee 拉尿 / poo 拉屎 / both 都有
 */
const DiaperRecord = sequelize.define('DiaperRecord', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'baby_id',
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  type: {
    type: DataTypes.ENUM('pee', 'poo', 'both'),
    defaultValue: 'pee',
  },
  time: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  note: {
    type: DataTypes.STRING(100),
    defaultValue: '',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'diaper_records',
  indexes: [
    { fields: ['baby_id', 'time'] },
  ],
})

/**
 * 睡眠记录
 * endTime / duration 为空表示「正在睡」
 */
const SleepRecord = sequelize.define('SleepRecord', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'baby_id',
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  startTime: {
    type: DataTypes.DATE,
    allowNull: false,
    field: 'start_time',
  },
  endTime: {
    type: DataTypes.DATE,
    allowNull: true,
    field: 'end_time',
  },
  // 睡眠时长（分钟），结束时写入
  duration: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  },
  note: {
    type: DataTypes.STRING(100),
    defaultValue: '',
  },
  // 0 进行中 / 1 已完成
  recordStatus: {
    type: DataTypes.TINYINT,
    defaultValue: 0,
    field: 'record_status',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'sleep_records',
  indexes: [
    { fields: ['baby_id', 'start_time'] },
  ],
})

/**
 * 排气操记录
 * 帮助宝宝排气的体操，记一次做了多少分钟
 */
const ExerciseRecord = sequelize.define('ExerciseRecord', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'baby_id',
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  // 时长（分钟）
  duration: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  },
  // 是否成功排气 / 打嗝（0 未记录 / 1 有 / 2 没有）
  result: {
    type: DataTypes.TINYINT,
    defaultValue: 0,
  },
  time: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  note: {
    type: DataTypes.STRING(100),
    defaultValue: '',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'exercise_records',
  indexes: [
    { fields: ['baby_id', 'time'] },
  ],
})

/**
 * 生长发育记录（身高 / 体重）
 * 两个字段都可空，允许只量身高或只称体重
 */
const GrowthRecord = sequelize.define('GrowthRecord', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'baby_id',
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  // 身高（cm），保留 1 位小数
  height: {
    type: DataTypes.DECIMAL(5, 1),
    allowNull: true,
  },
  // 体重（kg），保留 2 位小数
  weight: {
    type: DataTypes.DECIMAL(5, 2),
    allowNull: true,
  },
  time: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  note: {
    type: DataTypes.STRING(100),
    defaultValue: '',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'growth_records',
  indexes: [
    { fields: ['baby_id', 'time'] },
  ],
})

/**
 * 体温记录
 */
const TemperatureRecord = sequelize.define('TemperatureRecord', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'baby_id',
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  // 体温（℃），保留 1 位小数
  temperature: {
    type: DataTypes.DECIMAL(3, 1),
    allowNull: false,
  },
  // 测量方式：ear 耳温 / forehead 额温 / armpit 腋温 / oral 口温
  method: {
    type: DataTypes.ENUM('ear', 'forehead', 'armpit', 'oral'),
    defaultValue: 'ear',
  },
  time: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  note: {
    type: DataTypes.STRING(100),
    defaultValue: '',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'temperature_records',
  indexes: [
    { fields: ['baby_id', 'time'] },
  ],
})

/**
 * 吐奶记录
 * level: 1 少量 / 2 中量 / 3 大量
 */
const SpitUpRecord = sequelize.define('SpitUpRecord', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'baby_id',
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  // 吐奶量：1 少量（一口）/ 2 中量 / 3 大量
  level: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
  time: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  note: {
    type: DataTypes.STRING(100),
    defaultValue: '',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'spit_up_records',
  indexes: [
    { fields: ['baby_id', 'time'] },
  ],
})

/**
 * 洗澡记录
 */
const BathRecord = sequelize.define('BathRecord', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'baby_id',
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  // 洗澡时长（分钟），可以只记「洗了」不记时长
  duration: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  },
  // 水温（℃），选填
  waterTemp: {
    type: DataTypes.DECIMAL(3, 1),
    allowNull: true,
    field: 'water_temp',
  },
  time: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  note: {
    type: DataTypes.STRING(100),
    defaultValue: '',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'bath_records',
  indexes: [
    { fields: ['baby_id', 'time'] },
  ],
})

/**
 * 喂水记录
 * 两顿奶之间喂水，帮助宝宝消化防便秘；amount 可以不记（只记「喝了水」）
 */
const WaterRecord = sequelize.define('WaterRecord', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'baby_id',
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  // 喝水量（毫升），选填
  amount: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  },
  time: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  note: {
    type: DataTypes.STRING(100),
    defaultValue: '',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'water_records',
  indexes: [
    { fields: ['baby_id', 'time'] },
  ],
})

/**
 * 喂养品记录（维生素AD / D3 / 钙等，名字可自定义）
 * name='AD' 是内置提醒项：每天没喂就会在首页醒目提示
 */
const SupplementRecord = sequelize.define('SupplementRecord', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'baby_id',
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  // 喂的什么：AD / D3 / 钙 / 自定义名
  name: {
    type: DataTypes.STRING(30),
    allowNull: false,
    defaultValue: 'AD',
  },
  time: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  note: {
    type: DataTypes.STRING(100),
    defaultValue: '',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'supplement_records',
  indexes: [
    { fields: ['baby_id', 'time'] },
    { fields: ['baby_id', 'name'] },
  ],
})

/**
 * 自定义喂养项配置（宝宝维度）
 * 加了之后，每天没记录这个项就会在首页醒目提醒
 */
const CustomFeed = sequelize.define('CustomFeed', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'baby_id',
  },
  name: {
    type: DataTypes.STRING(30),
    allowNull: false,
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'custom_feeds',
  indexes: [
    { fields: ['baby_id'] },
  ],
})

/**
 * 养育小贴士（全局表，按宝宝天数区间匹配）
 * category: feeding 奶量 / sleep 睡眠 / outdoor 户外 / growth 生长参考 /
 *           supplement 营养补充 / development 大运动 / health 健康
 * minDays~maxDays：宝宝出生后第几天适用（闭区间）
 */
const CareTip = sequelize.define('CareTip', {
  id: {
    type: DataTypes.INTEGER.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  category: {
    type: DataTypes.STRING(20),
    allowNull: false,
  },
  title: {
    type: DataTypes.STRING(100),
    allowNull: false,
  },
  content: {
    type: DataTypes.STRING(500),
    allowNull: false,
  },
  minDays: {
    type: DataTypes.INTEGER.UNSIGNED,
    defaultValue: 0,
    field: 'min_days',
  },
  maxDays: {
    type: DataTypes.INTEGER.UNSIGNED,
    defaultValue: 99999,
    field: 'max_days',
  },
  sortOrder: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
    field: 'sort_order',
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'care_tips',
  indexes: [
    { fields: ['min_days', 'max_days'] },
  ],
})

/**
 * 订阅消息额度（一次性订阅：用户授权一次 = 可下发一条）
 * 切面在发送前扣减额度，额度为 0 则静默跳过，不影响任何业务
 */
const SubscribeQuota = sequelize.define('SubscribeQuota', {
  id: {
    type: DataTypes.BIGINT.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    field: 'user_id',
  },
  // 模板场景：vaccine / missed / daily（对应 config.subscribe.templates 的 key）
  scene: {
    type: DataTypes.STRING(20),
    allowNull: false,
  },
  // 剩余可下发条数（授权 +1，发送成功 -1）
  quota: {
    type: DataTypes.INTEGER.UNSIGNED,
    defaultValue: 0,
  },
  status: {
    type: DataTypes.TINYINT,
    defaultValue: 1,
  },
}, {
  tableName: 'subscribe_quota',
  indexes: [
    { fields: ['user_id', 'scene'], unique: true },
  ],
})

// ============ 操作日志（后台宝宝画像用） ============
// 记录谁在什么时候做了什么：登录、查看某天记录、新增/修改/删除记录、邀请家人等
const ActivityLog = sequelize.define('ActivityLog', {
  id: {
    type: DataTypes.BIGINT.UNSIGNED,
    primaryKey: true,
    autoIncrement: true,
  },
  userId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
    field: 'user_id',
    comment: '操作人',
  },
  babyId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
    field: 'baby_id',
    comment: '相关宝宝（登录等全局动作可为空）',
  },
  action: {
    type: DataTypes.STRING(32),
    allowNull: false,
    comment: 'login / view_timeline / record_create / record_update / record_delete / baby_create / baby_switch / member_join / member_remove / relation_update',
  },
  targetType: {
    type: DataTypes.STRING(20),
    allowNull: true,
    field: 'target_type',
    comment: '记录类型：feeding / diaper / sleep …',
  },
  targetId: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
    field: 'target_id',
  },
  viewDate: {
    type: DataTypes.STRING(10),
    allowNull: true,
    field: 'view_date',
    comment: '查看的记录日期（view_timeline 用）',
  },
  detail: {
    type: DataTypes.STRING(200),
    allowNull: true,
    comment: '可读摘要，如「配方奶 180ml」',
  },
  ip: {
    type: DataTypes.STRING(64),
    allowNull: true,
  },
  ua: {
    type: DataTypes.STRING(200),
    allowNull: true,
    comment: 'User-Agent（判断手机/工具）',
  },
  // 全局 define 把 createdAt 映射成 create_time，这里显式用 created_at 更直观
  createdAt: {
    type: DataTypes.DATE,
    field: 'created_at',
    defaultValue: DataTypes.NOW,
  },
}, {
  tableName: 'activity_logs',
  timestamps: false,
  indexes: [
    { fields: ['baby_id', 'created_at'] },
    { fields: ['user_id', 'created_at'] },
    { fields: ['action'] },
  ],
})

// ============ 模型关联 ============

// 用户 → 宝宝（一对多）
User.hasMany(Baby, { foreignKey: 'userId', as: 'babies' })
Baby.belongsTo(User, { foreignKey: 'userId', as: 'user' })

// 宝宝 → 各类记录（一对多）
Baby.hasMany(FeedingRecord, { foreignKey: 'babyId', as: 'feedings' })
FeedingRecord.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby' })

Baby.hasMany(DiaperRecord, { foreignKey: 'babyId', as: 'diapers' })
DiaperRecord.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby' })

Baby.hasMany(SleepRecord, { foreignKey: 'babyId', as: 'sleeps' })
SleepRecord.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby' })

Baby.hasMany(ExerciseRecord, { foreignKey: 'babyId', as: 'exercises' })
ExerciseRecord.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby' })

Baby.hasMany(GrowthRecord, { foreignKey: 'babyId', as: 'growths' })
GrowthRecord.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby' })

Baby.hasMany(TemperatureRecord, { foreignKey: 'babyId', as: 'temperatures' })
TemperatureRecord.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby' })

Baby.hasMany(SpitUpRecord, { foreignKey: 'babyId', as: 'spitUps' })
SpitUpRecord.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby' })

Baby.hasMany(BathRecord, { foreignKey: 'babyId', as: 'baths' })
BathRecord.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby' })

Baby.hasMany(WaterRecord, { foreignKey: 'babyId', as: 'waters' })
WaterRecord.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby' })

Baby.hasMany(SupplementRecord, { foreignKey: 'babyId', as: 'supplements' })
SupplementRecord.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby' })

Baby.hasMany(CustomFeed, { foreignKey: 'babyId', as: 'customFeeds' })
CustomFeed.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby' })

// 宝宝 ↔ 家庭成员（多对多中间表）
Baby.hasMany(BabyMember, { foreignKey: 'babyId', as: 'members' })
BabyMember.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby' })
User.hasMany(BabyMember, { foreignKey: 'userId', as: 'babyMembers' })
BabyMember.belongsTo(User, { foreignKey: 'userId', as: 'user' })

// 用户 → 各类记录（一对多，便于按用户维度查询/清理）
User.hasMany(FeedingRecord, { foreignKey: 'userId', as: 'feedings' })
User.hasMany(DiaperRecord, { foreignKey: 'userId', as: 'diapers' })
User.hasMany(SleepRecord, { foreignKey: 'userId', as: 'sleeps' })
User.hasMany(ExerciseRecord, { foreignKey: 'userId', as: 'exercises' })
User.hasMany(GrowthRecord, { foreignKey: 'userId', as: 'growths' })
User.hasMany(TemperatureRecord, { foreignKey: 'userId', as: 'temperatures' })
User.hasMany(SpitUpRecord, { foreignKey: 'userId', as: 'spitUps' })
User.hasMany(BathRecord, { foreignKey: 'userId', as: 'baths' })
User.hasMany(WaterRecord, { foreignKey: 'userId', as: 'waters' })
User.hasMany(SupplementRecord, { foreignKey: 'userId', as: 'supplements' })

// 操作日志（不加外键约束：宝宝/用户删了日志也要留着，baby_id 记原值便于追溯）
User.hasMany(ActivityLog, { foreignKey: 'userId', as: 'activities', constraints: false })
ActivityLog.belongsTo(User, { foreignKey: 'userId', as: 'user', constraints: false })
Baby.hasMany(ActivityLog, { foreignKey: 'babyId', as: 'activities', constraints: false })
ActivityLog.belongsTo(Baby, { foreignKey: 'babyId', as: 'baby', constraints: false })

module.exports = {
  sequelize,
  Sequelize,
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
  SubscribeQuota,
  ActivityLog,
}
