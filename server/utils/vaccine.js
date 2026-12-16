/**
 * 国家免疫规划疫苗（免费疫苗）工具 — 后端副本
 * 与 miniprogram/utils/vaccine.js 保持一致，供订阅消息定时扫描使用。
 * 后端自包含一份，避免依赖 miniprogram 目录（生产镜像只打包 server）。
 */
function pad(n) {
  return String(n).padStart(2, '0')
}

function addMonths(dateStr, months) {
  const parts = String(dateStr).split('-').map(Number)
  const y = parts[0]
  const m = parts[1] - 1 + months
  const targetY = y + Math.floor(m / 12)
  const targetM = ((m % 12) + 12) % 12
  const day = parts[2] || 1
  const lastDay = new Date(targetY, targetM + 1, 0).getDate()
  return new Date(targetY, targetM, Math.min(day, lastDay))
}

function fmtDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function parseDate(str) {
  if (!str) return null
  const d = new Date(String(str).replace(/-/g, '/'))
  return isNaN(d.getTime()) ? null : d
}

const SCHEDULE = [
  { ageMonths: 0, ageText: '出生时', names: ['乙肝疫苗（第1剂）', '卡介苗'] },
  { ageMonths: 1, ageText: '1月龄', names: ['乙肝疫苗（第2剂）'] },
  { ageMonths: 2, ageText: '2月龄', names: ['脊灰灭活疫苗（第1剂）', '百白破疫苗（第1剂）'] },
  { ageMonths: 3, ageText: '3月龄', names: ['脊灰灭活疫苗（第2剂）'] },
  { ageMonths: 4, ageText: '4月龄', names: ['脊灰减毒活疫苗（第3剂）', '百白破疫苗（第2剂）'] },
  { ageMonths: 6, ageText: '6月龄', names: ['乙肝疫苗（第3剂）', '百白破疫苗（第3剂）', 'A群流脑多糖疫苗（第1剂）'] },
  { ageMonths: 8, ageText: '8月龄', names: ['麻腮风疫苗（第1剂）', '乙脑减毒活疫苗（第1剂）'] },
  { ageMonths: 9, ageText: '9月龄', names: ['A群流脑多糖疫苗（第2剂）'] },
  { ageMonths: 18, ageText: '18月龄', names: ['百白破疫苗（第4剂）', '麻腮风疫苗（第2剂）', '甲肝减毒活疫苗（第1剂）'] },
  { ageMonths: 24, ageText: '2周岁', names: ['乙脑减毒活疫苗（第2剂）'] },
  { ageMonths: 36, ageText: '3周岁', names: ['A群C群流脑多糖疫苗（第1剂）'] },
  { ageMonths: 48, ageText: '4周岁', names: ['脊灰灭活疫苗（第4剂）'] },
  { ageMonths: 72, ageText: '6周岁', names: ['百白破疫苗（第5剂）', 'A群C群流脑多糖疫苗（第2剂）'] },
  { ageMonths: 156, ageText: '13周岁', gender: 2, names: ['双价HPV疫苗（第1剂）'] },
  { ageMonths: 162, ageText: '13周岁半', gender: 2, names: ['双价HPV疫苗（第2剂）'] },
]

function nextVaccine(birthday, gender, today) {
  const birth = parseDate(birthday)
  if (!birth) return null
  const base = parseDate(today) || new Date()
  const baseDay = new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime()
  for (const item of SCHEDULE) {
    if (item.gender && item.gender !== gender) continue
    const doseDate = addMonths(birthday, item.ageMonths)
    const doseDay = doseDate.getTime()
    if (doseDay >= baseDay) {
      const daysLeft = Math.round((doseDay - baseDay) / 86400000)
      return {
        date: doseDate,
        dateText: fmtDate(doseDate),
        dateShort: `${doseDate.getMonth() + 1}月${doseDate.getDate()}日`,
        ageText: item.ageText,
        names: item.names,
        nameText: item.names.join('、'),
        daysLeft,
        urgent: daysLeft <= 7,
      }
    }
  }
  return null
}

module.exports = { SCHEDULE, addMonths, fmtDate, parseDate, nextVaccine }
