/**
 * 宝宝专属网页记录链接（Web Quick Record）
 *
 * 设计：
 *  - 每个宝宝持有一个不可猜测的 webToken，链接形如 /w/<token>，打开即用、无需登录
 *  - token 只在 babies 表内部保存，不暴露给小程序端；后台 /admin 负责查看/复制
 *  - 该能力是独立的横切入口，不修改任何已有业务路由
 *
 * 安全：token 为 24 字节随机数转 hex（48 字符，192 bit 熵），无法枚举。
 * 链接一旦泄露，持有者可给该宝宝添加喂奶/换尿片记录——这是「家长自用快捷入口」的
 * 预期行为，因此后台提供重置能力，泄露后可立即作废旧链接。
 */
const crypto = require('crypto')
const { Baby } = require('../models')

const TOKEN_RE = /^[a-f0-9]{48}$/

function newToken() {
  return crypto.randomBytes(24).toString('hex')
}

/**
 * 启动时为还没有 token 的宝宝补一个（幂等）。
 * 只在服务启动阶段调用，不在请求链路里生成，避免并发重复。
 */
async function ensureWebTokens() {
  const babies = await Baby.findAll({ where: { status: 1 }, raw: true })
  let created = 0
  for (const baby of babies) {
    if (baby.webToken && TOKEN_RE.test(baby.webToken)) continue
    await Baby.update({ webToken: newToken() }, { where: { id: baby.id } })
    created++
  }
  if (created > 0) console.log(`[Web] 已为 ${created} 个宝宝生成专属记录链接`)
  return created
}

/** 用 token 解析宝宝，无效返回 null */
async function resolveWebBaby(token) {
  const t = String(token || '')
  if (!TOKEN_RE.test(t)) return null
  return Baby.findOne({ where: { webToken: t, status: 1 }, raw: true })
}

/** 按当前请求拼出完整链接（兼容 Nginx / Ingress 反代） */
function webLink(req, token) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim()
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim()
  return `${proto}://${host}/w/${token}`
}

/** 重置某宝宝的 token，返回新 token（作废旧链接） */
async function resetWebToken(babyId) {
  const token = newToken()
  const [count] = await Baby.update({ webToken: token }, { where: { id: babyId, status: 1 } })
  return count ? token : null
}

module.exports = { newToken, ensureWebTokens, resolveWebBaby, webLink, resetWebToken, TOKEN_RE }
