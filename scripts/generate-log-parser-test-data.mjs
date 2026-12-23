import { Buffer } from 'node:buffer'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outputDirectory = resolve(projectRoot, 'test-data')
const rowCount = 100
const longRowIndexes = new Set([1, 2, 17, 50, 99])

const columns = [
  '序号',
  '时间',
  '级别',
  '服务',
  '链路ID',
  '日志内容',
  '耗时毫秒',
  '是否成功',
  '扩展数据',
  '备注'
]

const levels = ['INFO', 'DEBUG', 'WARN', 'ERROR']
const services = ['gateway', 'order-service', 'payment-service', 'inventory-service']

const repeatToLength = (seed, length) => {
  if (length <= 0) return ''
  return seed.repeat(Math.ceil(length / seed.length)).slice(0, length)
}

const formatTime = (index) => {
  const seconds = index % 60
  const minutes = 10 + Math.floor(index / 60)
  return `2026-12-23 14:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.123`
}

const buildLongMessage = (index, time) => {
  const marker = `ROW_${String(index).padStart(3, '0')}_END`

  if (index === 1) {
    const prefix = `[${time}] LONG_ROW_001_START|`
    return `${prefix}${repeatToLength('长日志内容ABC123-', 40000 - prefix.length - marker.length)}${marker}`
  }

  if (index === 2) {
    const prefix = `[${time}] 特殊字符测试：逗号, 双引号" 单引号' 制表符\t CRLF\r\n😀 中文字符 _x0001_\r\n`
    return `${prefix}${repeatToLength('LOG-002|多字节中文|emoji🚀|comma,|quote"|', 70000 - prefix.length - marker.length)}${marker}`
  }

  if (index === 17) {
    const prefix = `[${time}] JSON_PAYLOAD_START:`
    // eslint-disable-next-line no-useless-escape
    const payload = '{"event":"order.created","message":"a,b\"c","ok":true}|'
    return `${prefix}${repeatToLength(payload, 65000 - prefix.length - marker.length)}${marker}`
  }

  if (index === 50) {
    return repeatToLength('B', 32768)
  }

  const prefix = `[${time}] LONG_ROW_099_START|`
  return `${prefix}${repeatToLength('99-边界长度测试数据|', 50000 - prefix.length - marker.length)}${marker}`
}

const buildMessage = (index, stress) => {
  const time = formatTime(index)

  if (stress) {
    const marker = `STRESS_ROW_${String(index).padStart(3, '0')}_END`
    const prefix = `[${time}] STRESS_TEST|`
    return `${prefix}${repeatToLength(`日志-${index}|payload={"ok":true,"message":"中文,英文"}|`, 40000 - prefix.length - marker.length)}${marker}`
  }

  if (longRowIndexes.has(index)) {
    return buildLongMessage(index, time)
  }

  const base = `[${time}] 请求处理完成 route=/api/orders/${index} status=200 cost=${20 + (index % 300)}ms trace=trace-${String(index).padStart(4, '0')}`
  return `${base} | ${repeatToLength('normal log detail; ', 500 + (index % 7) * 120)}`
}

const buildRow = (index, stress) => {
  const message = buildMessage(index, stress)
  const extension = JSON.stringify({
    row: index,
    tags: ['log-parser', 'export-test'],
    payload: `value,${index}`,
    note: '包含逗号,引号和\n换行'
  })

  return {
    序号: { value: index },
    时间: { value: formatTime(index) },
    级别: { value: levels[index % levels.length] },
    服务: { value: services[index % services.length] },
    链路ID: { value: `trace-${String(index).padStart(4, '0')}` },
    日志内容: { value: message },
    耗时毫秒: { value: index === 50 ? 32768 : 10 + (index * 17) % 500 },
    是否成功: { value: index % 13 !== 0 },
    扩展数据: { value: extension },
    备注: { value: index % 10 === 0 ? '' : `第 ${index} 条测试数据` }
  }
}

const buildDocument = (name, stress) => ({
  data: {
    messageData: {
      executionInfos: [
        {
          response: {
            statementObject: name,
            columnInfos: columns.map((columnName) => ({ columnName })),
            resultData: Array.from({ length: rowCount }, (_, index) => buildRow(index + 1, stress))
          }
        }
      ]
    }
  }
})

await mkdir(outputDirectory, { recursive: true })

const outputs = [
  {
    fileName: 'log-parser-100-rows.json',
    name: '日志解析_100条_含超长字段',
    stress: false
  },
  {
    fileName: 'log-parser-100-rows-stress.json',
    name: '日志解析_100条_压力测试',
    stress: true
  }
]

for (const output of outputs) {
  const filePath = resolve(outputDirectory, output.fileName)
  const content = JSON.stringify(buildDocument(output.name, output.stress), null, 2)
  await writeFile(filePath, `${content}\n`, 'utf8')
  console.log(`${output.fileName}: ${rowCount} rows, ${Buffer.byteLength(content, 'utf8')} bytes`)
}
