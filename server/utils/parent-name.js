/**
 * 家长显示名工具
 *
 * 后台统一把家长（用户）昵称显示为「宝宝名家长」，例如「小橙子家长」，
 * 这样在排行榜/流水里一眼能看出是谁家的家长，而不是微信昵称。
 *
 * 选宝宝规则：
 *   1. 优先该用户的 currentBabyId（且确实关联了这个宝宝）
 *   2. 否则取该用户最早关联的一个宝宝（按 baby_members.id 升序）
 *   3. 没有关联任何有效宝宝时，回退 nickName / 用户${id}
 */
const { Op } = require('sequelize')
const { User, Baby, BabyMember } = require('../models')

/**
 * 批量构建 userId -> 「宝宝名家长」显示名映射
 * @param {Array<number|string>} userIds 用户 id 列表
 * @returns {Promise<Map<number, string>>}
 */
async function buildParentNameMap(userIds) {
  const ids = [...new Set((userIds || [])
    .filter((v) => v !== null && v !== undefined)
    .map(Number))]
    .filter(Boolean)
  const map = new Map()
  if (!ids.length) return map

  const [users, members, babies] = await Promise.all([
    User.findAll({
      where: { id: { [Op.in]: ids } },
      attributes: ['id', 'nickName', 'currentBabyId'],
      raw: true,
    }),
    BabyMember.findAll({
      where: { userId: { [Op.in]: ids }, status: 1 },
      attributes: ['userId', 'babyId', 'id'],
      order: [['id', 'ASC']],
      raw: true,
    }),
    Baby.findAll({
      where: { status: 1 },
      attributes: ['id', 'name'],
      raw: true,
    }),
  ])

  const userMap = new Map(users.map((u) => [Number(u.id), u]))
  const babyMap = new Map(babies.map((b) => [Number(b.id), b.name]))

  // userId -> 关联的 babyId 有序列表（最早在前，去重）
  const babiesOfUser = new Map()
  members.forEach((m) => {
    const uid = Number(m.userId)
    const bid = Number(m.babyId)
    if (!babyMap.has(bid)) return // 宝宝已删除/停用
    if (!babiesOfUser.has(uid)) babiesOfUser.set(uid, [])
    const arr = babiesOfUser.get(uid)
    if (!arr.includes(bid)) arr.push(bid)
  })

  ids.forEach((uid) => {
    const u = userMap.get(uid) || {}
    const list = babiesOfUser.get(uid) || []
    let chosenBabyId = null
    if (u.currentBabyId && list.includes(Number(u.currentBabyId))) {
      chosenBabyId = Number(u.currentBabyId)
    } else if (list.length) {
      chosenBabyId = list[0]
    }
    const bname = chosenBabyId ? babyMap.get(chosenBabyId) : null
    map.set(uid, bname ? `${bname}家长` : (u.nickName || `用户${uid}`))
  })
  return map
}

module.exports = { buildParentNameMap }
