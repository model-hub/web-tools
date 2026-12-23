const EXCEL_CELL_MAX_LENGTH = 32767
const EXCEL_MAX_COLUMNS = 16384
const EXCEL_MAX_ROWS = 1048576
const EXCEL_ESCAPE_PREFIX_REGEX = /_x(?=[0-9a-f]{4}_)/gi
const EXCEL_ESCAPE_TOKEN_REGEX = /_x[0-9a-f]{4}_/gi
const INVALID_XML_CHAR_REGEX =
  /[\u0000-\u0008\u000B-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g // eslint-disable-line no-control-regex

const toExcelEscape = (char) =>
  `_x${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`

const isHighSurrogate = (code) => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code) => code >= 0xdc00 && code <= 0xdfff

// Excel 会解析 _xHHHH_ 转义序列，文本中的字面量必须先保护下划线；
// XML 不支持的控制字符和孤立代理项则编码为 _xHHHH_，读取时可无损还原。
const normalizeExcelText = (text) =>
  text
    .replace(EXCEL_ESCAPE_PREFIX_REGEX, '_x005F_x')
    .replace(INVALID_XML_CHAR_REGEX, toExcelEscape)

const splitNormalizedExcelText = (text) => {
  if (text.length <= EXCEL_CELL_MAX_LENGTH) return [text]

  const chunks = []
  const escapeRegex = new RegExp(EXCEL_ESCAPE_TOKEN_REGEX.source, 'gi')
  let nextEscape = escapeRegex.exec(text)
  let startIndex = 0

  while (startIndex < text.length) {
    let endIndex = Math.min(startIndex + EXCEL_CELL_MAX_LENGTH, text.length)

    if (endIndex < text.length) {
      while (nextEscape && nextEscape.index < endIndex) {
        const escapeEnd = nextEscape.index + nextEscape[0].length

        if (escapeEnd > endIndex) {
          endIndex = nextEscape.index
          break
        }

        nextEscape = escapeRegex.exec(text)
      }

      if (endIndex < text.length) {
        const lastCode = text.charCodeAt(endIndex - 1)
        const nextCode = text.charCodeAt(endIndex)

        if (isHighSurrogate(lastCode) && isLowSurrogate(nextCode)) {
          endIndex -= 1
        }
      }
    }

    chunks.push(text.slice(startIndex, endIndex))
    startIndex = endIndex
  }

  return chunks
}

export const splitExcelText = (text) =>
  splitNormalizedExcelText(normalizeExcelText(String(text)))

export const normalizeExcelCell = (value) => {
  if (value === null || value === undefined) return ''

  let normalized = value

  if (typeof value === 'object') {
    try {
      normalized = JSON.stringify(value)
    } catch {
      normalized = String(value)
    }

    if (normalized === undefined) normalized = String(value)
  } else if (typeof value === 'bigint' || typeof value === 'symbol') {
    normalized = String(value)
  } else if (typeof value === 'number' && !Number.isFinite(value)) {
    normalized = String(value)
  }

  if (typeof normalized === 'string') {
    return normalizeExcelText(normalized)
  }

  return normalized
}

export const analyzeExcelLongCells = (columns, rows) => {
  let overLimitCellCount = 0
  let overLimitRowCount = 0
  let maxLength = 0

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const sourceRow = rows[rowIndex] || {}
    let rowHasLongCell = false

    for (let columnIndex = 0; columnIndex < columns.length; columnIndex += 1) {
      const column = columns[columnIndex]
      const value = sourceRow[column.prop]
      const normalizedValue = normalizeExcelCell(value)
      const valueLength = typeof normalizedValue === 'string' ? normalizedValue.length : 0

      maxLength = Math.max(maxLength, valueLength)

      if (valueLength > EXCEL_CELL_MAX_LENGTH) {
        overLimitCellCount += 1
        rowHasLongCell = true
      }
    }

    if (rowHasLongCell) {
      overLimitRowCount += 1
    }
  }

  return {
    overLimitCellCount,
    overLimitRowCount,
    maxLength
  }
}

export const buildExcelRows = (columns, rows) => {
  const columnCount = columns.length
  const normalizedHeaders = columns.map((column) => normalizeExcelCell(String(column.label ?? '')))
  const maxPartsByColumn = new Array(columnCount).fill(1)
  const normalizedRows = new Array(rows.length)

  if (rows.length + 1 > EXCEL_MAX_ROWS) {
    throw new Error(`数据共 ${rows.length.toLocaleString('zh-CN')} 行，加上表头后超过 Excel 最大行数限制`)
  }

  normalizedHeaders.forEach((header, columnIndex) => {
    if (typeof header === 'string' && header.length > EXCEL_CELL_MAX_LENGTH) {
      throw new Error(`第 ${columnIndex + 1} 列标题超过 Excel 单元格最大长度 ${EXCEL_CELL_MAX_LENGTH}`)
    }
  })

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const sourceRow = rows[rowIndex] || {}
    const normalizedRow = new Array(columnCount)

    for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1) {
      const column = columns[columnIndex]
      const normalizedValue = normalizeExcelCell(sourceRow[column.prop])

      if (typeof normalizedValue === 'string') {
        const parts = splitNormalizedExcelText(normalizedValue)
        normalizedRow[columnIndex] = parts
        maxPartsByColumn[columnIndex] = Math.max(maxPartsByColumn[columnIndex], parts.length)
      } else {
        normalizedRow[columnIndex] = normalizedValue
      }
    }

    normalizedRows[rowIndex] = normalizedRow
  }

  let totalColumnCount = columnCount

  for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1) {
    totalColumnCount += maxPartsByColumn[columnIndex] - 1
  }

  if (totalColumnCount > EXCEL_MAX_COLUMNS) {
    throw new Error(`超长内容续列后需要 ${totalColumnCount} 列，超过 Excel 最大列数 ${EXCEL_MAX_COLUMNS}`)
  }

  const headers = normalizedHeaders.slice()
  const continuationStarts = new Array(columnCount)
  let nextColumnIndex = columnCount

  for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1) {
    continuationStarts[columnIndex] = nextColumnIndex

    for (let partIndex = 1; partIndex < maxPartsByColumn[columnIndex]; partIndex += 1) {
      const continuationHeader = `${headers[columnIndex]}（续${partIndex}）`
      const safeContinuationHeader =
        continuationHeader.length <= EXCEL_CELL_MAX_LENGTH
          ? continuationHeader
          : `原第${columnIndex + 1}列（续${partIndex}）`

      headers.push(safeContinuationHeader)
      nextColumnIndex += 1
    }
  }

  const matrix = new Array(rows.length + 1)
  matrix[0] = headers

  for (let rowIndex = 0; rowIndex < normalizedRows.length; rowIndex += 1) {
    const normalizedRow = normalizedRows[rowIndex]
    const matrixRow = new Array(totalColumnCount).fill('')

    for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1) {
      const value = normalizedRow[columnIndex]

      if (Array.isArray(value)) {
        matrixRow[columnIndex] = value[0]

        for (let partIndex = 1; partIndex < value.length; partIndex += 1) {
          matrixRow[continuationStarts[columnIndex] + partIndex - 1] = value[partIndex]
        }
      } else {
        matrixRow[columnIndex] = value
      }
    }

    matrix[rowIndex + 1] = matrixRow
  }

  return matrix
}

export const sanitizeSheetName = (sheetName) => {
  const sanitized = String(sheetName || '数据')
    .replace(/[\\/?*[\]:]/g, '_')
    .trim()
    .slice(0, 31)

  return sanitized || '数据'
}

export const createExcelArrayBuffer = async ({ matrix, sheetName = '数据' }) => {
  const XLSX = await import('xlsx')
  const workbook = XLSX.utils.book_new()
  const worksheet = XLSX.utils.aoa_to_sheet(matrix)

  XLSX.utils.book_append_sheet(workbook, worksheet, sanitizeSheetName(sheetName))

  return XLSX.write(workbook, {
    bookType: 'xlsx',
    type: 'array',
    compression: true
  })
}

export const createExcelExportResult = async ({
  columns,
  rows,
  sheetName = '数据'
}) => {
  const matrix = buildExcelRows(columns, rows)
  const buffer = await createExcelArrayBuffer({ matrix, sheetName })

  return {
    buffer,
    continuationColumnCount: Math.max(0, matrix[0].length - columns.length)
  }
}

export const createExcelArrayBufferFromRows = async (options) =>
  (await createExcelExportResult(options)).buffer
