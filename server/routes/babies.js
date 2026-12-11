/**
 * 宝宝管理路由
 *
 * GET    /api/babies                  — 我的宝宝列表（自己创建的 + 被邀请加入的）
 * POST   /api/babies                  — 添加宝宝
 * PUT    /api/babies/:id              — 修改宝宝信息（仅创建者）
 * DELETE /api/babies/:id              — 删除宝宝（仅创建者）
 * POST   /api/babies/:id/select       — 切换当前宝宝
 * POST   /api/babies/:id/invite       — 生成邀请码（仅创建者）
 * POST   /api/babies/join             — 凭邀请码加入宝宝
 * GET    /api/babies/:id/members      — 家庭成员列表
 * PUT    /api/babies/:id/members/:uid — 修改成员称呼
 * DELETE /api/babies/:id/members/:uid — 移除成员（仅创建者）
 * POST   /api/babies/:id/leave        — 退出这个宝宝
 */
const express = require('express')
const { Op } = require('sequelize')
const router = express.Router()

const { auth } = require('../middleware/auth')
const { Baby, User, BabyMember } = require('../models')
const {
  findOwnBaby,
  isBabyOwner,
  accessibleBabyIds,
  getMemberRole,
} = require('../utils/baby')
const { ACTION, logActivity } = require('../utils/activity')

/** 邀请码字符集（去掉 0/O/1/I 这种容易看错的） */
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_LEN = 6

/** 手机号规整：去空格/横线，只留数字 */
function normalizePhone(input) {
  return String(input || '').replace(/[\s\-+]/g, '')
}

/** 手机号格式校验（中国大陆 11 位） */
function isValidPhone(phone) {
  return /^1[3-9]\d{9}$/.test(phone)
}

async function generateInviteCode() {
  for (let i = 0; i < 10; i++) {
    let code = ''
    for (let j = 0; j < CODE_LEN; j++) {
      code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]
    }
    const exists = await Baby.findOne({ where: { inviteCode: code } })
    if (!exists) return code
  }
  // 极端情况兜底
  return Date.now().toString(36).toUpperCase().slice(-CODE_LEN)
}

/** 宝宝成员数 */
async function countMembers(babyId) {
  return BabyMember.count({ where: { babyId, status: 1 } })
}

// ============ 操作埋点（后台宝宝画像用） ============
router.use((req, res, next) => {
  if (req.method === 'GET') return next()

  // 创建/加入宝宝时 id 只在响应体里，先把响应捞下来
  const originalJson = res.json.bind(res)
  let payload = null
  res.json = (body) => {
    payload = body
    return originalJson(body)
  }

  res.on('finish', () => {
    if (res.statusCode >= 400) return

    const seg = String(req.path || '')
      .replace(/^\/+/, '')
      .split('/')
    const body = req.body || {}
    const idInPath = /^\d+$/.test(seg[0] || '') ? Number(seg[0]) : null
    const sub = seg[1] || ''

    let action = null
    let detail = ''
    let babyId = idInPath

    if (req.method === 'POST' && !seg[0]) {
      action = ACTION.BABY_CREATE
      detail = String(body.name || '').slice(0, 20)
    } else if (req.method === 'POST' && (seg[0] === 'join' || seg[0] === 'join-phone')) {
      action = ACTION.MEMBER_JOIN
      detail = body.relation ? `称呼：${body.relation}` : ''
    } else if (req.method === 'POST' && sub === 'select') {
      action = ACTION.BABY_SWITCH
    } else if (req.method === 'PUT' && sub === 'my-relation') {
      action = ACTION.RELATION_UPDATE
      detail = String(body.relation || '').slice(0, 20)
    } else if (req.method === 'PUT' && !sub) {
      action = ACTION.BABY_UPDATE
    } else if (req.method === 'DELETE' && sub === 'members') {
      action = ACTION.MEMBER_REMOVE
    } else if (req.method === 'DELETE' && !sub) {
      action = ACTION.BABY_DELETE
    }

    if (!action) return
    // 创建/加入：从响应体里拿宝宝 id
    if (!babyId && payload && payload.data && payload.data.id) {
      babyId = Number(payload.data.id) || null
    }
    logActivity({ req, userId: req.userId, babyId, action, detail })
  })

  next()
})

/**
 * 宝宝列表：自己创建的 + 被邀请加入的
 */
router.get('/', auth, async (req, res, next) => {
  try {
    const ids = await accessibleBabyIds(req.userId)
    const babies = ids.length
      ? await Baby.findAll({
          where: { id: { [Op.in]: ids }, status: 1 },
          order: [['id', 'ASC']],
          raw: true,
        })
      : []

    const user = await User.findByPk(req.userId)
    let currentBabyId = user ? user.currentBabyId : null

    // 当前宝宝失效（被删/退出）时自动回落到第一个
    if (!currentBabyId || !babies.some((b) => b.id === currentBabyId)) {
      currentBabyId = babies.length > 0 ? babies[0].id : null
      if (user && currentBabyId) {
        await User.update({ currentBabyId }, { where: { id: req.userId } })
      }
    }

    const list = await Promise.all(
      babies.map(async (b) => {
        const role = await getMemberRole(b.id, req.userId)
        const myRelation = role && role.relation ? role.relation : ''
        return {
          id: b.id,
          name: b.name,
          gender: b.gender,
          birthday: b.birthday || '',
          avatarUrl: b.avatarUrl || '',
          role: role ? role.role : 'member',
          isOwner: b.userId === req.userId,
          memberCount: await countMembers(b.id),
          // 我在这个宝宝里的称谓（时间线记录人显示用）
          myRelation,
          myRelationText: myRelation || (b.userId === req.userId ? '家长' : '家人'),
        }
      })
    )

    res.apiSuccess({ list, currentBabyId })
  } catch (err) {
    next(err)
  }
})

/**
 * 添加宝宝（同时把自己写成 owner 成员）
 */
router.post('/', auth, async (req, res, next) => {
  try {
    const { name, gender, birthday, relation } = req.body

    if (!name || !String(name).trim()) {
      return res.apiError('请输入宝宝昵称', 400, 400)
    }

    if (!relation || !String(relation).trim()) {
      return res.apiError('请选择你是宝宝的谁', 400, 400)
    }

    const baby = await Baby.create({
      userId: req.userId,
      name: String(name).trim().slice(0, 30),
      gender: parseInt(gender) || 0,
      birthday: birthday || null,
      inviteCode: await generateInviteCode(),
    })

    await BabyMember.create({
      babyId: baby.id,
      userId: req.userId,
      role: 'owner',
      relation: String(relation).trim().slice(0, 20),
    })

    // 第一个宝宝自动设为当前宝宝
    const ids = await accessibleBabyIds(req.userId)
    if (ids.length === 1) {
      await User.update({ currentBabyId: baby.id }, { where: { id: req.userId } })
    }

    res.apiSuccess({
      id: baby.id,
      name: baby.name,
      gender: baby.gender,
      birthday: baby.birthday || '',
      inviteCode: baby.inviteCode,
    })
  } catch (err) {
    next(err)
  }
})

/**
 * 修改宝宝信息（仅创建者）
 */
router.put('/:id', auth, async (req, res, next) => {
  try {
    if (!(await isBabyOwner(req.params.id, req.userId))) {
      return res.apiError('只有创建者可以修改宝宝信息', 403, 403)
    }

    const baby = await findOwnBaby(req.params.id, req.userId)
    if (!baby) {
      return res.apiError('宝宝不存在', 404, 404)
    }

    const { name, gender, birthday } = req.body
    const updateData = {}
    if (name !== undefined) updateData.name = String(name).trim().slice(0, 30)
    if (gender !== undefined) updateData.gender = parseInt(gender)
    if (birthday !== undefined) updateData.birthday = birthday || null

    await baby.update(updateData)

    res.apiSuccess({
      id: baby.id,
      name: baby.name,
      gender: baby.gender,
      birthday: baby.birthday || '',
    })
  } catch (err) {
    next(err)
  }
})

/**
 * 删除宝宝（仅创建者，软删除宝宝 + 成员关系）
 */
router.delete('/:id', auth, async (req, res, next) => {
  try {
    if (!(await isBabyOwner(req.params.id, req.userId))) {
      return res.apiError('只有创建者可以删除宝宝', 403, 403)
    }

    const baby = await findOwnBaby(req.params.id, req.userId)
    if (!baby) {
      return res.apiError('宝宝不存在', 404, 404)
    }

    await baby.update({ status: 0 })
    await BabyMember.update({ status: 0 }, { where: { babyId: baby.id } })

    // 所有把这个宝宝设为当前的用户，回落到别的宝宝
    const affected = await User.findAll({
      where: { currentBabyId: baby.id },
      attributes: ['id'],
      raw: true,
    })
    for (const u of affected) {
      const ids = await accessibleBabyIds(u.id)
      const nextId = ids.filter((i) => i !== baby.id)[0] || null
      await User.update({ currentBabyId: nextId }, { where: { id: u.id } })
    }

    res.apiSuccess({ id: baby.id })
  } catch (err) {
    next(err)
  }
})

/**
 * 切换当前宝宝
 */
router.post('/:id/select', auth, async (req, res, next) => {
  try {
    const baby = await findOwnBaby(req.params.id, req.userId)
    if (!baby) {
      return res.apiError('宝宝不存在', 404, 404)
    }

    await User.update({ currentBabyId: baby.id }, { where: { id: req.userId } })

    res.apiSuccess({ currentBabyId: baby.id })
  } catch (err) {
    next(err)
  }
})

// ============ 家人共享 ============

/**
 * 生成 / 获取邀请码（仅创建者）
 * 重复调用返回同一个码，方便反复邀请
 */
router.post('/:id/invite', auth, async (req, res, next) => {
  try {
    if (!(await isBabyOwner(req.params.id, req.userId))) {
      return res.apiError('只有创建者可以邀请家人', 403, 403)
    }

    const baby = await findOwnBaby(req.params.id, req.userId)
    if (!baby) {
      return res.apiError('宝宝不存在', 404, 404)
    }

    let code = baby.inviteCode
    if (!code) {
      code = await generateInviteCode()
      await baby.update({ inviteCode: code })
    }

    res.apiSuccess({
      babyId: baby.id,
      babyName: baby.name,
      inviteCode: code,
      path: `/pages/invite/invite?code=${code}`,
    })
  } catch (err) {
    next(err)
  }
})

/**
 * 登记 / 修改家庭手机号（仅创建者）
 * body: { phone } — 家人之后用这个手机号找到并加入宝宝
 */
router.post('/:id/bind-phone', auth, async (req, res, next) => {
  try {
    if (!(await isBabyOwner(req.params.id, req.userId))) {
      return res.apiError('只有创建者可以登记家庭手机号', 403, 403)
    }

    const baby = await findOwnBaby(req.params.id, req.userId)
    if (!baby) {
      return res.apiError('宝宝不存在', 404, 404)
    }

    const phone = normalizePhone(req.body.phone)
    if (!phone || !isValidPhone(phone)) {
      return res.apiError('请输入正确的 11 位手机号', 400, 400)
    }

    // 一个手机号只能对应一个宝宝（防止误加入）
    const taken = await Baby.findOne({
      where: { contactPhone: phone, status: 1, id: { [Op.ne]: baby.id } },
    })
    if (taken) {
      return res.apiError('该手机号已登记给其他宝宝', 400, 400)
    }

    await baby.update({ contactPhone: phone })

    res.apiSuccess({ babyId: baby.id, phone })
  } catch (err) {
    next(err)
  }
})

/**
 * 按手机号查询宝宝（家人输入手机号后先看一眼是谁的宝宝）
 */
router.get('/by-phone/:phone', auth, async (req, res, next) => {
  try {
    const phone = normalizePhone(req.params.phone)
    if (!phone || !isValidPhone(phone)) {
      return res.apiError('请输入正确的 11 位手机号', 400, 400)
    }

    const baby = await Baby.findOne({ where: { contactPhone: phone, status: 1 } })
    if (!baby) {
      return res.apiError('未找到该手机号关联的宝宝，请确认号码是否正确', 404, 404)
    }

    const [owner, ownerMember] = await Promise.all([
      User.findByPk(baby.userId, { attributes: ['id', 'nickName'] }),
      BabyMember.findOne({
        where: { babyId: baby.id, userId: baby.userId, status: 1 },
        raw: true,
      }),
    ])

    const mine = await BabyMember.findOne({
      where: { babyId: baby.id, userId: req.userId, status: 1 },
    })

    res.apiSuccess({
      babyId: baby.id,
      babyName: baby.name,
      babyGender: baby.gender,
      isMine: baby.userId === req.userId,
      alreadyJoined: !!mine,
      inviterName: (ownerMember && ownerMember.relation) || (owner && owner.nickName) || '家人',
    })
  } catch (err) {
    next(err)
  }
})

/**
 * 邀请码详情（家人打开分享卡片时先看一眼是谁邀请的）
 * 返回宝宝名 + 邀请人称呼 + 自己是否已经加入
 */
router.get('/invite-info/:code', auth, async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase()
    const baby = await Baby.findOne({ where: { inviteCode: code, status: 1 } })
    if (!baby) {
      return res.apiError('邀请码不存在或已失效', 404, 404)
    }

    const [owner, ownerMember] = await Promise.all([
      User.findByPk(baby.userId, { attributes: ['id', 'nickName'] }),
      BabyMember.findOne({
        where: { babyId: baby.id, userId: baby.userId, status: 1 },
        raw: true,
      }),
    ])

    const mine = await BabyMember.findOne({
      where: { babyId: baby.id, userId: req.userId, status: 1 },
    })

    res.apiSuccess({
      babyId: baby.id,
      babyName: baby.name,
      babyGender: baby.gender,
      isMine: baby.userId === req.userId,
      alreadyJoined: !!mine,
      inviterName: (ownerMember && ownerMember.relation) || (owner && owner.nickName) || '家人',
    })
  } catch (err) {
    next(err)
  }
})

/**
 * 凭邀请码加入宝宝
 * body: { code, relation } — relation 是「你是宝宝的谁」，如 妈妈/奶奶
 */
router.post('/join', auth, async (req, res, next) => {
  try {
    const code = String(req.body.code || '').trim().toUpperCase()
    if (!code) {
      return res.apiError('请输入邀请码', 400, 400)
    }

    const relation = String(req.body.relation || '').trim()
    if (!relation) {
      return res.apiError('请选择你是宝宝的谁', 400, 400)
    }

    const baby = await Baby.findOne({ where: { inviteCode: code, status: 1 } })
    if (!baby) {
      return res.apiError('邀请码不存在或已失效', 404, 404)
    }

    if (baby.userId === req.userId) {
      return res.apiError('这是你自己创建的宝宝', 400, 400)
    }

    const exist = await BabyMember.findOne({
      where: { babyId: baby.id, userId: req.userId },
    })
    if (exist && exist.status === 1) {
      return res.apiError('你已经在宝宝的家人列表里了', 400, 400)
    }

    if (exist) {
      // 之前退出过，重新加入
      await exist.update({
        status: 1,
        role: 'member',
        relation: relation.slice(0, 20),
      })
    } else {
      await BabyMember.create({
        babyId: baby.id,
        userId: req.userId,
        role: 'member',
        relation: relation.slice(0, 20),
      })
    }

    // 加入后直接切到这个宝宝
    await User.update({ currentBabyId: baby.id }, { where: { id: req.userId } })

    res.apiSuccess({
      id: baby.id,
      name: baby.name,
      gender: baby.gender,
      birthday: baby.birthday || '',
      currentBabyId: baby.id,
    })
  } catch (err) {
    next(err)
  }
})

/**
 * 凭家庭手机号加入宝宝（与邀请码加入等价，二选一）
 * body: { phone, relation }
 */
router.post('/join-phone', auth, async (req, res, next) => {
  try {
    const phone = normalizePhone(req.body.phone)
    if (!phone || !isValidPhone(phone)) {
      return res.apiError('请输入正确的 11 位手机号', 400, 400)
    }

    const relation = String(req.body.relation || '').trim()
    if (!relation) {
      return res.apiError('请选择你是宝宝的谁', 400, 400)
    }

    const baby = await Baby.findOne({ where: { contactPhone: phone, status: 1 } })
    if (!baby) {
      return res.apiError('未找到该手机号关联的宝宝，请确认号码是否正确', 404, 404)
    }

    if (baby.userId === req.userId) {
      return res.apiError('这是你自己创建的宝宝', 400, 400)
    }

    const exist = await BabyMember.findOne({
      where: { babyId: baby.id, userId: req.userId },
    })
    if (exist && exist.status === 1) {
      return res.apiError('你已经在宝宝的家人列表里了', 400, 400)
    }

    if (exist) {
      await exist.update({
        status: 1,
        role: 'member',
        relation: relation.slice(0, 20),
      })
    } else {
      await BabyMember.create({
        babyId: baby.id,
        userId: req.userId,
        role: 'member',
        relation: relation.slice(0, 20),
      })
    }

    await User.update({ currentBabyId: baby.id }, { where: { id: req.userId } })

    res.apiSuccess({
      id: baby.id,
      name: baby.name,
      gender: baby.gender,
      birthday: baby.birthday || '',
      currentBabyId: baby.id,
    })
  } catch (err) {
    next(err)
  }
})

/**
 * 家庭成员列表
 */
router.get('/:id/members', auth, async (req, res, next) => {
  try {
    const baby = await findOwnBaby(req.params.id, req.userId)
    if (!baby) {
      return res.apiError('宝宝不存在', 404, 404)
    }

    const members = await BabyMember.findAll({
      where: { babyId: baby.id, status: 1 },
      order: [['id', 'ASC']],
      raw: true,
    })

    const users = await User.findAll({
      where: { id: { [Op.in]: members.map((m) => m.userId) } },
      attributes: ['id', 'nickName', 'avatarUrl'],
      raw: true,
    })

    const list = members.map((m) => {
      const u = users.find((x) => x.id === m.userId) || {}
      const isSelf = m.userId === req.userId
      return {
        userId: m.userId,
        role: m.role,
        isOwner: m.role === 'owner',
        isSelf,
        // 与时间线记录人一致：称谓 → 家长/家人，不露出微信昵称编号
        name: m.relation || (m.role === 'owner' ? '家长' : '家人'),
        relation: m.relation || '',
        nickName: u.nickName || '',
        avatarUrl: u.avatarUrl || '',
        joinedAt: m.createTime,
      }
    })

    res.apiSuccess({
      babyId: baby.id,
      babyName: baby.name,
      inviteCode: baby.inviteCode || '',
      contactPhone: baby.contactPhone || '',
      isOwner: baby.userId === req.userId,
      list,
    })
  } catch (err) {
    next(err)
  }
})

/**
 * 修改自己的称谓（任何成员都可以，补充或更改）
 */
router.put('/:id/my-relation', auth, async (req, res, next) => {
  try {
    const baby = await findOwnBaby(req.params.id, req.userId)
    if (!baby) {
      return res.apiError('宝宝不存在', 404, 404)
    }

    const relation = String(req.body.relation || '').trim()
    if (!relation) {
      return res.apiError('请选择称谓', 400, 400)
    }

    const member = await BabyMember.findOne({
      where: { babyId: baby.id, userId: req.userId, status: 1 },
    })
    if (!member) {
      return res.apiError('成员不存在', 404, 404)
    }

    await member.update({ relation: relation.slice(0, 20) })

    res.apiSuccess({ babyId: baby.id, relation: member.relation })
  } catch (err) {
    next(err)
  }
})

/**
 * 修改成员称呼（创建者可以改所有人，成员只能改自己）
 */
router.put('/:id/members/:userId', auth, async (req, res, next) => {
  try {
    const baby = await findOwnBaby(req.params.id, req.userId)
    if (!baby) {
      return res.apiError('宝宝不存在', 404, 404)
    }

    const targetId = parseInt(req.params.userId)
    const isOwner = await isBabyOwner(baby.id, req.userId)
    if (!isOwner && targetId !== req.userId) {
      return res.apiError('只能修改自己的称呼', 403, 403)
    }

    const member = await BabyMember.findOne({
      where: { babyId: baby.id, userId: targetId, status: 1 },
    })
    if (!member) {
      return res.apiError('成员不存在', 404, 404)
    }

    await member.update({
      relation: String(req.body.relation || '').trim().slice(0, 20),
    })

    res.apiSuccess({ userId: targetId, relation: member.relation })
  } catch (err) {
    next(err)
  }
})

/**
 * 移除成员（仅创建者，不能移除自己）
 */
router.delete('/:id/members/:userId', auth, async (req, res, next) => {
  try {
    if (!(await isBabyOwner(req.params.id, req.userId))) {
      return res.apiError('只有创建者可以移除成员', 403, 403)
    }

    const targetId = parseInt(req.params.userId)
    if (targetId === req.userId) {
      return res.apiError('不能移除自己', 400, 400)
    }

    const member = await BabyMember.findOne({
      where: { babyId: req.params.id, userId: targetId, status: 1 },
    })
    if (!member) {
      return res.apiError('成员不存在', 404, 404)
    }

    await member.update({ status: 0 })

    // 被移除的人如果正选着这个宝宝，帮他换一个
    const target = await User.findByPk(targetId)
    if (target && target.currentBabyId === member.babyId) {
      const ids = await accessibleBabyIds(targetId)
      await User.update(
        { currentBabyId: ids.filter((i) => i !== member.babyId)[0] || null },
        { where: { id: targetId } }
      )
    }

    res.apiSuccess({ userId: targetId })
  } catch (err) {
    next(err)
  }
})

/**
 * 退出这个宝宝（创建者不能退出，只能删除宝宝）
 */
router.post('/:id/leave', auth, async (req, res, next) => {
  try {
    if (await isBabyOwner(req.params.id, req.userId)) {
      return res.apiError('创建者不能退出，可以在宝宝管理里删除', 400, 400)
    }

    const member = await BabyMember.findOne({
      where: { babyId: req.params.id, userId: req.userId, status: 1 },
    })
    if (!member) {
      return res.apiError('你不在这个宝宝的家人列表里', 404, 404)
    }

    await member.update({ status: 0 })

    const user = await User.findByPk(req.userId)
    if (user && user.currentBabyId === member.babyId) {
      const ids = await accessibleBabyIds(req.userId)
      await User.update(
        { currentBabyId: ids.filter((i) => i !== member.babyId)[0] || null },
        { where: { id: req.userId } }
      )
    }

    res.apiSuccess({ babyId: member.babyId })
  } catch (err) {
    next(err)
  }
})

module.exports = router
