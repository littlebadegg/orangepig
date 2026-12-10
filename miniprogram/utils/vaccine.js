/**
 * 国家免疫规划疫苗（免费疫苗）工具
 *
 * 数据源：国家免疫规划疫苗儿童免疫程序（2025 版）/ 东莞卫健局 2026 整理表
 * 说明：按宝宝出生日期推算「下一次免费疫苗」的预计日期与倒计时。
 *      实际接种时间以当地预防接种门诊/接种证为准，本工具仅作提醒参考。
 *
 * 2025 版要点：
 *  - 百白破共 5 剂：2、4、6 月龄 + 18 月龄 + 6 岁（旧版是 3/4/5 月龄）
 *  - 脊灰：2、3 月龄灭活(IPV)，4 月龄 + 4 岁减毒(bOPV)
 *  - 麻腮风：8、18 月龄；乙脑减毒：8 月龄、2 岁
 *  - A群流脑：6、9 月龄；A群C群流脑：3、6 岁
 *  - 甲肝减毒：18 月龄；乙肝：0、1、6 月龄；卡介苗：出生时
 *  - 双价 HPV：2011-11-10 后出生满 13 周岁女孩，2 剂（间隔 6 个月）
 */

function pad(n) {
  return String(n).padStart(2, '0')
}

/** 出生日期 + N 个月 → Date（正确处理月末溢出，如 1/31 + 1 月 = 2/28） */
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

/**
 * 免疫程序表（按年龄升序）
 * ageMonths: 出生后月龄；ageText: 展示用年龄文案；names: 该时点接种的疫苗；
 * gender: 2=仅女宝（HPV），缺省=通用；dose: 第几剂标注（写入名称里）
 */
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
  { ageMonths: 48, ageText: '4周岁', names: ['脊灰减毒活疫苗（第4剂）'] },
  { ageMonths: 72, ageText: '6周岁', names: ['百白破疫苗（第5剂）', 'A群C群流脑多糖疫苗（第2剂）'] },
  { ageMonths: 156, ageText: '13周岁', gender: 2, names: ['双价HPV疫苗（第1剂）'] },
  { ageMonths: 162, ageText: '13周岁半', gender: 2, names: ['双价HPV疫苗（第2剂）'] },
]

/**
 * 计算下一次免费疫苗
 * @param {string} birthday 出生日期 YYYY-MM-DD
 * @param {number} [gender] 性别 1=男 2=女（用于过滤 HPV）
 * @param {string} [today] 基准日期 YYYY-MM-DD，缺省为今天
 * @returns {object|null} { date, dateText, dateShort, ageText, names, nameText, daysLeft, countdown, urgent }
 *          null = 无生日/非法日期/宝宝已超过所有节点
 */
function nextVaccine(birthday, gender, today) {
  const birth = parseDate(birthday)
  if (!birth) return null
  const base = parseDate(today) || new Date()
  // 只按日期比较，忽略时分秒
  const baseDay = new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime()

  for (const item of SCHEDULE) {
    if (item.gender && item.gender !== gender) continue
    const doseDate = addMonths(birthday, item.ageMonths)
    const doseDay = doseDate.getTime()
    if (doseDay >= baseDay) {
      const daysLeft = Math.round((doseDay - baseDay) / 86400000)
      let countdown
      if (daysLeft === 0) countdown = '就是今天'
      else if (daysLeft === 1) countdown = '明天'
      else if (daysLeft <= 7) countdown = `${daysLeft}天后`
      else countdown = `${daysLeft}天后`
      return {
        date: doseDate,
        dateText: fmtDate(doseDate),
        dateShort: `${doseDate.getMonth() + 1}月${doseDate.getDate()}日`,
        ageText: item.ageText,
        names: item.names,
        nameText: item.names.join('、'),
        daysLeft,
        countdown,
        urgent: daysLeft <= 7,
      }
    }
  }
  return null
}

module.exports = {
  SCHEDULE,
  addMonths,
  fmtDate,
  parseDate,
  nextVaccine,
}
