/**
 * 配置管理 — 统一读取环境变量
 */
require('dotenv').config()

module.exports = {
  port: process.env.PORT || 3000,
  mysql: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT) || 3306,
    database: process.env.DB_NAME || 'orangepig',
    username: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    pool: {
      max: parseInt(process.env.DB_POOL_MAX) || 10,
      min: parseInt(process.env.DB_POOL_MIN) || 0,
      acquire: parseInt(process.env.DB_POOL_ACQUIRE) || 30000,
      idle: parseInt(process.env.DB_POOL_IDLE) || 10000,
    },
  },
  jwtSecret: process.env.JWT_SECRET || 'default-secret-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  // 网页后台口令（不配置则后台不可用，避免误开）
  adminPassword: process.env.ADMIN_PASSWORD || '',
  adminTokenExpiresIn: process.env.ADMIN_TOKEN_EXPIRES_IN || '12h',
  wx: {
    appid: process.env.WX_APPID || '',
    secret: process.env.WX_SECRET || '',
  },
  // 启动时是否自动插入演示数据（生产环境可设 SEED_DEMO=false 关闭）
  seedDemo: process.env.SEED_DEMO !== 'false',
  // ============ 订阅消息（切面能力，默认关闭；配了模板 ID 才生效） ============
  // 个人主体小程序只能用「一次性订阅」：用户授权一次可下发一条。
  // 模板 ID 在微信公众平台「订阅消息」里申请，填到下面对应项；留空则该类消息静默跳过。
  subscribe: {
    // 总开关：即使配了模板，也可用 SUBSCRIBE_ENABLED=false 一键关闭，切面立即 no-op
    enabled: process.env.SUBSCRIBE_ENABLED !== 'false',
    // 断记提醒：连续多少天没有记录就提醒（默认 3 天）
    missedDays: parseInt(process.env.SUBSCRIBE_MISSED_DAYS) || 3,
    // 定时扫描间隔（分钟，默认 30）
    scanIntervalMin: parseInt(process.env.SUBSCRIBE_SCAN_MIN) || 30,
    // 一次性订阅模板 ID：留空的项不会下发，也不会请求前端授权
    templates: {
      vaccine: process.env.SUBSCRIBE_TPL_VACCINE || '',   // 疫苗到期提醒
      missed: process.env.SUBSCRIBE_TPL_MISSED || '',     // 断记召回提醒
      daily: process.env.SUBSCRIBE_TPL_DAILY || '',       // 每日回顾
    },
    // 消息跳转页面（小程序内页路径，可带参数）
    pages: {
      vaccine: 'pages/record/record',
      missed: 'pages/record/record',
      daily: 'pages/stats/stats',
    },
    miniprogramState: process.env.SUBSCRIBE_MP_STATE || 'formal', // formal / trial / developer
  },
}
