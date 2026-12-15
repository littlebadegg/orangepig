/**
 * 宝宝相关接口
 */
const { get, post, put, del } = require('../utils/request')

/** 宝宝列表（含 currentBabyId） */
function list() {
  return get('/babies')
}

/** 添加宝宝 { name, gender, birthday } */
function create(data) {
  return post('/babies', data)
}

/** 修改宝宝 */
function update(id, data) {
  return put(`/babies/${id}`, data)
}

/** 删除宝宝 */
function remove(id) {
  return del(`/babies/${id}`)
}

/** 切换当前宝宝 */
function select(id) {
  return post(`/babies/${id}/select`)
}

// ============ 兼容历史数据的宝宝关联接口（小程序端暂无入口） ============

/** 获取宝宝关联码 */
function invite(id) {
  return post(`/babies/${id}/invite`)
}

/** 关联码详情 */
function inviteInfo(code) {
  return get(`/babies/invite-info/${code}`)
}

/** 凭关联码关联宝宝 { code, relation } */
function join(data) {
  return post('/babies/join', data)
}

/** 登记 / 修改联系手机号 */
function bindPhone(babyId, phone) {
  return post(`/babies/${babyId}/bind-phone`, { phone })
}

/** 按手机号查询宝宝 */
function byPhone(phone) {
  return get(`/babies/by-phone/${encodeURIComponent(phone)}`)
}

/** 凭手机号关联宝宝 { phone, relation } */
function joinPhone(data) {
  return post('/babies/join-phone', data)
}

/** 宝宝联系人列表 */
function members(id) {
  return get(`/babies/${id}/members`)
}

/** 修改联系人称呼 { relation } */
function updateRelation(babyId, userId, relation) {
  return put(`/babies/${babyId}/members/${userId}`, { relation })
}

/** 修改自己的称谓 { relation } */
function updateMyRelation(babyId, relation) {
  return put(`/babies/${babyId}/my-relation`, { relation })
}

/** 移除联系人 */
function removeMember(babyId, userId) {
  return del(`/babies/${babyId}/members/${userId}`)
}

/** 从当前账号移除宝宝 */
function leave(id) {
  return post(`/babies/${id}/leave`)
}

module.exports = {
  list,
  create,
  update,
  remove,
  select,
  invite,
  inviteInfo,
  join,
  bindPhone,
  byPhone,
  joinPhone,
  members,
  updateRelation,
  updateMyRelation,
  removeMember,
  leave,
}
