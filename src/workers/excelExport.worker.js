/* eslint-env worker */
import * as XLSX from 'xlsx'
import { buildExcelRows, sanitizeSheetName } from '../assets/js/excelExport'

self.onmessage = ({ data }) => {
  const { requestId, columns, rows, sheetName } = data

  try {
    const matrix = buildExcelRows(columns, rows)
    const workbook = XLSX.utils.book_new()
    const worksheet = XLSX.utils.aoa_to_sheet(matrix)

    XLSX.utils.book_append_sheet(workbook, worksheet, sanitizeSheetName(sheetName))

    const buffer = XLSX.write(workbook, {
      bookType: 'xlsx',
      type: 'array',
      compression: true
    })

    self.postMessage(
      {
        requestId,
        ok: true,
        buffer,
        rowCount: rows.length,
        continuationColumnCount: Math.max(0, matrix[0].length - columns.length)
      },
      [buffer]
    )
  } catch (error) {
    self.postMessage({
      requestId,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}
