const DEFAULT_TABLE_NAME = '查询结果'

const getResponse = (parsed) => {
  const executionInfos = parsed?.data?.messageData?.executionInfos

  if (!Array.isArray(executionInfos)) {
    throw new Error('JSON 格式不正确，缺少必要的数据结构')
  }

  const response = executionInfos[0]?.response

  if (!response) {
    throw new Error('未找到响应数据')
  }

  if (!Array.isArray(response.columnInfos)) {
    throw new Error('未找到列定义信息')
  }

  if (!Array.isArray(response.resultData)) {
    throw new Error('未找到数据信息')
  }

  return response
}

const getCellValue = (cellData) => {
  if (cellData === null || cellData === undefined) return ''

  if (typeof cellData === 'object' && Object.prototype.hasOwnProperty.call(cellData, 'value')) {
    return cellData.value ?? ''
  }

  return cellData
}

export const toDisplayText = (value) => {
  if (value === null || value === undefined) return ''

  if (typeof value === 'string') return value

  if (typeof value === 'object') {
    try {
      const serialized = JSON.stringify(value)
      return serialized === undefined ? String(value) : serialized
    } catch {
      return String(value)
    }
  }

  return String(value)
}

export const parseLogText = (sourceText) => {
  const text = String(sourceText ?? '').trim()

  if (!text) {
    throw new Error('请输入 JSON 内容')
  }

  let parsed

  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`JSON 解析失败：${error.message}`)
  }

  const response = getResponse(parsed)
  const columns = response.columnInfos.map((column, index) => {
    const columnName = column?.columnName
    const normalizedName =
      columnName === null || columnName === undefined || columnName === ''
        ? `未命名列${index + 1}`
        : String(columnName)

    return {
      prop: normalizedName,
      label: normalizedName
    }
  })
  const rows = response.resultData.map((sourceRow) => {
    const row = {}

    columns.forEach((column) => {
      row[column.prop] = getCellValue(sourceRow?.[column.prop])
    })

    return row
  })

  return {
    columns,
    rows,
    tableName: response.statementObject || DEFAULT_TABLE_NAME
  }
}
