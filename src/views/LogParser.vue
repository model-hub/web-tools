<script>
import { ElMessage, ElMessageBox } from 'element-plus'
import { markRaw, toRaw } from 'vue'
import { copyText } from '@/assets/js/utils'
import { parseLogText, toDisplayText } from '@/assets/js/logParser'
import {
  analyzeExcelLongCells,
  createExcelExportResult
} from '@/assets/js/excelExport'
import LogResultTable from '@/components/log-parser/LogResultTable.vue'

const DEBOUNCE_DELAY = 500
const DEFAULT_TABLE_NAME = '查询结果'
const MAX_JSON_FILE_SIZE = 100 * 1024 * 1024
const LARGE_INPUT_FILE_THRESHOLD = 256 * 1024
const PARSE_WORKER_TIMEOUT = 60000
const EXPORT_WORKER_TIMEOUT = 120000

const hasFilePayload = (event) =>
  Array.from(event.dataTransfer?.types || []).includes('Files')

const readFileText = (file) => {
  if (typeof file.text === 'function') {
    return file.text()
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
    reader.readAsText(file)
  })
}

const formatFileSize = (bytes) => {
  const size = Number(bytes) || 0

  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(2)} MB`
}

export default {
  name: 'LogParserView',
  components: {
    LogResultTable
  },
  data() {
    return {
      inputJson: '',
      largeFileName: '',
      largeFileSize: 0,
      isReadingFile: false,
      isParsing: false,
      parseError: '',
      tableData: [],
      columns: [],
      tableName: '',
      hasValidData: false,
      parseTimer: null,
      parseRequestId: 0,
      parseWorker: null,
      selectedColumn: null,
      selectedRows: [],
      isExporting: false,
      exportWorker: null,
      exportRequestId: 0,
      isDraggingFile: false
    }
  },
  computed: {
    isBusy() {
      return this.isReadingFile || this.isParsing
    },
    formattedInputLength() {
      return this.inputJson.length.toLocaleString('zh-CN')
    },
    sourceSizeText() {
      if (this.largeFileName) {
        return formatFileSize(this.largeFileSize)
      }

      return `${this.formattedInputLength} 字符`
    },
    largeFileSizeText() {
      return formatFileSize(this.largeFileSize)
    }
  },
  watch: {
    inputJson: {
      handler: 'autoParse',
      immediate: true
    }
  },
  created() {
    this._largeFileText = ''
    this._fileReadId = 0
    this._parsePendingRequests = new Map()
    this._exportPreloadHandle = null
    this._exportPreloadType = ''
    this._dragDepth = 0
  },
  mounted() {
    document.addEventListener('keydown', this.handleKeyDown)
    document.addEventListener('click', this.handleDocumentClick)
  },
  beforeUnmount() {
    this._fileReadId += 1
    this.parseRequestId += 1
    this.clearParseTimer()
    this.cancelExportWorkerPreload()
    this.disposeParseWorker()
    this.disposeExportWorker()
    document.removeEventListener('keydown', this.handleKeyDown)
    document.removeEventListener('click', this.handleDocumentClick)
  },
  methods: {
    clearParseTimer() {
      if (!this.parseTimer) return
      clearTimeout(this.parseTimer)
      this.parseTimer = null
    },
    autoParse() {
      if (this.largeFileName) return

      this.clearParseTimer()
      this.parseTimer = setTimeout(() => {
        this.parseTimer = null

        if (this.largeFileName) return

        if (this.inputJson.trim()) {
          this.parseJson(false)
        } else {
          this.parseRequestId += 1
          this.isParsing = false
          this.parseError = ''
          this.clearTable()
        }
      }, DEBOUNCE_DELAY)
    },
    async parseJson(showMessage = true) {
      this.clearParseTimer()

      const sourceText = this.largeFileName ? this._largeFileText : this.inputJson

      if (!String(sourceText).trim()) {
        if (showMessage) {
          ElMessage.warning('请输入或导入 JSON 内容')
        }
        return false
      }

      return this.performParse(sourceText, showMessage)
    },
    async performParse(sourceText, showMessage) {
      const requestId = ++this.parseRequestId
      this.isParsing = true
      this.parseError = ''

      try {
        const result = await this.parseInWorker(sourceText, requestId)

        if (requestId !== this.parseRequestId) {
          return false
        }

        this.selectedRows = []
        this.selectedColumn = null
        this.columns = result.columns
        this.tableData = result.rows
        this.tableName = result.tableName || DEFAULT_TABLE_NAME
        this.hasValidData = true
        this.parseError = ''
        this.scheduleExportWorkerPreload()

        if (showMessage) {
          ElMessage.success(`解析成功，共 ${this.tableData.length} 条数据`)
        }

        return true
      } catch (error) {
        if (requestId !== this.parseRequestId) {
          return false
        }

        const message = error instanceof Error ? error.message : String(error)
        this.parseError = message

        if (showMessage) {
          ElMessage.error(message)
        }

        return false
      } finally {
        if (requestId === this.parseRequestId) {
          this.isParsing = false
        }
      }
    },
    prepareParseWorker() {
      if (this.parseWorker || typeof Worker === 'undefined') return

      try {
        const worker = new Worker(new URL('../workers/logParser.worker.js', import.meta.url), {
          type: 'module'
        })

        worker.addEventListener('message', this.handleParseWorkerMessage)
        worker.addEventListener('error', this.handleParseWorkerError)
        worker.addEventListener('messageerror', this.handleParseWorkerMessageError)
        this.parseWorker = markRaw(worker)
      } catch (error) {
        console.warn('日志解析 Worker 初始化失败，将使用主线程解析:', error)
        this.parseWorker = null
      }
    },
    terminateParseWorker() {
      if (!this.parseWorker) return

      this.parseWorker.removeEventListener('message', this.handleParseWorkerMessage)
      this.parseWorker.removeEventListener('error', this.handleParseWorkerError)
      this.parseWorker.removeEventListener('messageerror', this.handleParseWorkerMessageError)
      this.parseWorker.terminate()
      this.parseWorker = null
    },
    disposeParseWorker() {
      const pendingRequests = Array.from(this._parsePendingRequests?.values() || [])
      this._parsePendingRequests?.clear()

      pendingRequests.forEach(({ timeoutId, reject }) => {
        clearTimeout(timeoutId)
        reject(new Error('解析已取消'))
      })
      this.terminateParseWorker()
    },
    fallbackPendingParseRequests() {
      const pendingRequests = Array.from(this._parsePendingRequests.values())
      this._parsePendingRequests.clear()
      this.terminateParseWorker()

      pendingRequests.forEach(({ timeoutId, text, resolve, reject }) => {
        clearTimeout(timeoutId)

        try {
          resolve(parseLogText(text))
        } catch (error) {
          reject(error)
        }
      })
    },
    handleParseWorkerMessage({ data }) {
      if (!data || !this._parsePendingRequests?.has(data.requestId)) return

      const pending = this._parsePendingRequests.get(data.requestId)
      this._parsePendingRequests.delete(data.requestId)
      clearTimeout(pending.timeoutId)

      if (data.ok) {
        pending.resolve({
          columns: data.columns,
          rows: data.rows,
          tableName: data.tableName
        })
      } else {
        pending.reject(new Error(data.error || '解析 JSON 失败'))
      }
    },
    handleParseWorkerError(event) {
      console.warn('日志解析 Worker 异常，回退到主线程解析:', event)
      this.fallbackPendingParseRequests()
    },
    handleParseWorkerMessageError(event) {
      console.warn('日志解析 Worker 消息异常，回退到主线程解析:', event)
      this.fallbackPendingParseRequests()
    },
    parseInWorker(text, requestId) {
      this.prepareParseWorker()

      if (!this.parseWorker) {
        return Promise.resolve().then(() => parseLogText(text))
      }

      const worker = this.parseWorker

      return new Promise((resolve, reject) => {
        const timeoutId = setTimeout(() => {
          const pending = this._parsePendingRequests.get(requestId)
          if (!pending) return

          this._parsePendingRequests.delete(requestId)
          this.terminateParseWorker()

          try {
            resolve(parseLogText(text))
          } catch (error) {
            reject(error)
          }
        }, PARSE_WORKER_TIMEOUT)

        this._parsePendingRequests.set(requestId, {
          resolve,
          reject,
          text,
          timeoutId
        })

        try {
          worker.postMessage({ requestId, text })
        } catch (error) {
          console.warn('提交日志解析任务失败，回退到主线程解析:', error)
          this.fallbackPendingParseRequests()
        }
      })
    },
    triggerFileSelect() {
      this.$refs.fileInput?.click()
    },
    handleFileChange(event) {
      const [file] = event.target.files || []
      event.target.value = ''
      if (file) {
        this.loadJsonFile(file)
      }
    },
    handleDragEnter(event) {
      if (!hasFilePayload(event)) return
      event.preventDefault()
      this._dragDepth += 1
      this.isDraggingFile = true
    },
    handleDragOver(event) {
      if (!hasFilePayload(event)) return
      event.preventDefault()
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy'
      }
    },
    handleDragLeave(event) {
      if (!this.isDraggingFile) return
      event.preventDefault()
      this._dragDepth = Math.max(0, this._dragDepth - 1)
      if (this._dragDepth === 0) {
        this.isDraggingFile = false
      }
    },
    handleFileDrop(event) {
      const files = event.dataTransfer?.files || []

      if (!hasFilePayload(event) && files.length === 0) return

      event.preventDefault()
      this._dragDepth = 0
      this.isDraggingFile = false
      const [file] = files

      if (file) {
        this.loadJsonFile(file)
      } else {
        ElMessage.warning('未检测到可导入的文件')
      }
    },
    async loadJsonFile(file) {
      if (file.size > MAX_JSON_FILE_SIZE) {
        this._fileReadId += 1
        this.parseRequestId += 1
        this.isReadingFile = false
        this.isParsing = false
        ElMessage.error(`文件过大，最大支持 ${formatFileSize(MAX_JSON_FILE_SIZE)}`)
        return
      }

      const fileReadId = ++this._fileReadId
      this.clearParseTimer()
      this.parseRequestId += 1
      this.isParsing = false
      this.isReadingFile = true
      this.parseError = ''

      try {
        const rawText = await readFileText(file)
        if (fileReadId !== this._fileReadId) return

        const text = rawText.replace(/^\uFEFF/, '')
        const isLargeFile = file.size > LARGE_INPUT_FILE_THRESHOLD

        if (isLargeFile) {
          this.largeFileName = file.name
          this.largeFileSize = file.size
          this._largeFileText = text
          this.inputJson = ''
        } else {
          this.largeFileName = ''
          this.largeFileSize = 0
          this._largeFileText = ''
          this.inputJson = text
          await this.$nextTick()
          if (fileReadId !== this._fileReadId) return
        }

        this.clearParseTimer()
        this.isReadingFile = false
        await this.performParse(text, true)
      } catch (error) {
        if (fileReadId !== this._fileReadId) return

        const message = error instanceof Error ? error.message : String(error)
        this.parseError = `读取文件失败：${message}`
        ElMessage.error(this.parseError)
      } finally {
        if (fileReadId === this._fileReadId) {
          this.isReadingFile = false
        }
      }
    },
    handleManualInput() {
      this.parseError = ''
    },
    clearAll() {
      this.clearParseTimer()
      this._fileReadId += 1
      this.parseRequestId += 1
      this.isParsing = false
      this.isReadingFile = false
      this.parseError = ''
      this.largeFileName = ''
      this.largeFileSize = 0
      this._largeFileText = ''
      this.inputJson = ''
      this.clearTable()
      this.$nextTick(() => {
        if (!this.inputJson) {
          this.clearParseTimer()
        }
      })
    },
    clearTable() {
      this.tableData = []
      this.columns = []
      this.tableName = ''
      this.hasValidData = false
      this.selectedColumn = null
      this.selectedRows = []
    },
    handleKeyDown(event) {
      if (event.key.toLowerCase() !== 'c' || (!event.ctrlKey && !event.metaKey) || event.altKey) {
        return
      }

      const target = event.target
      const isEditable =
        target instanceof HTMLElement &&
        (target.matches('input, textarea, select') ||
          target.isContentEditable ||
          Boolean(target.closest('[contenteditable="true"]')))

      if (isEditable || !this.selectedColumn) return

      event.preventDefault()
      this.$refs.resultTable?.copySelectedColumn()
    },
    handleDocumentClick(event) {
      const target = event.target
      const tableHeader = target instanceof Element ? target.closest('.table-header') : null

      if (!tableHeader) {
        this.selectedColumn = null
      }
    },
    async copyAsInsertStatement() {
      if (this.selectedRows.length === 0) return

      const tableName = this.tableName || DEFAULT_TABLE_NAME
      const columns = this.columns.map((column) => column.prop).join(', ')
      const insertStatements = this.selectedRows.map((row) => {
        const values = this.columns.map((column) => {
          const value = row[column.prop]

          if (value === null || value === undefined || value === '') {
            return 'NULL'
          }

          if (typeof value === 'number' || typeof value === 'boolean') {
            return String(value)
          }

          return `'${toDisplayText(value).replace(/'/g, "''")}'`
        })

        return `INSERT INTO ${tableName} (${columns}) VALUES (${values.join(', ')});`
      })

      try {
        await copyText(insertStatements.join('\n'))
        ElMessage.success(`已复制 ${this.selectedRows.length} 条数据的 INSERT 语句`)
      } catch (error) {
        console.error('复制失败:', error)
        ElMessage.error('复制失败，请检查浏览器剪贴板权限')
      }
    },
    cancelExportWorkerPreload() {
      if (this._exportPreloadHandle === null) return

      if (this._exportPreloadType === 'idle' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(this._exportPreloadHandle)
      } else {
        clearTimeout(this._exportPreloadHandle)
      }

      this._exportPreloadHandle = null
      this._exportPreloadType = ''
    },
    scheduleExportWorkerPreload() {
      if (this.exportWorker || this._exportPreloadHandle !== null) return

      const preload = () => {
        this._exportPreloadHandle = null
        this._exportPreloadType = ''

        if (this.hasValidData) {
          this.prepareExportWorker()
        }
      }

      if (typeof window.requestIdleCallback === 'function') {
        this._exportPreloadType = 'idle'
        this._exportPreloadHandle = window.requestIdleCallback(preload, { timeout: 2500 })
      } else {
        this._exportPreloadType = 'timeout'
        this._exportPreloadHandle = window.setTimeout(preload, 1200)
      }
    },
    prepareExportWorker() {
      if (this.exportWorker || typeof Worker === 'undefined') return

      try {
        const worker = new Worker(new URL('../workers/excelExport.worker.js', import.meta.url), {
          type: 'module'
        })

        worker.addEventListener(
          'error',
          () => {
            if (this.exportWorker === worker) {
              this.disposeExportWorker()
            }
          },
          { once: true }
        )

        this.exportWorker = markRaw(worker)
      } catch (error) {
        console.warn('Excel 导出 Worker 初始化失败，将使用主线程导出:', error)
        this.exportWorker = null
      }
    },
    disposeExportWorker() {
      if (!this.exportWorker) return
      this.exportWorker.terminate()
      this.exportWorker = null
    },
    cloneRowsForWorker(rows, columns) {
      return rows.map((row) => {
        const rawRow = toRaw(row)
        const clonedRow = {}

        columns.forEach((column) => {
          const value = rawRow[column.prop]
          clonedRow[column.prop] =
            value && typeof value === 'object' ? toRaw(value) : value
        })

        return clonedRow
      })
    },
    createExcelBuffer(columns, rows, sheetName) {
      this.cancelExportWorkerPreload()
      this.prepareExportWorker()

      if (!this.exportWorker) {
        return createExcelExportResult({ columns, rows, sheetName })
      }

      const worker = this.exportWorker
      const requestId = ++this.exportRequestId
      const workerColumns = columns.map(({ prop, label }) => ({ prop, label }))
      const workerRows = this.cloneRowsForWorker(rows, columns)

      return new Promise((resolve, reject) => {
        const fallbackToMainThread = () => {
          this.disposeExportWorker()
          createExcelExportResult({ columns, rows, sheetName }).then(resolve, reject)
        }

        const cleanup = () => {
          clearTimeout(timeoutId)
          worker.removeEventListener('message', handleMessage)
          worker.removeEventListener('error', handleError)
          worker.removeEventListener('messageerror', handleMessageError)
        }

        const handleMessage = ({ data }) => {
          if (!data || data.requestId !== requestId) return
          cleanup()

          if (data.ok) {
            resolve({
              buffer: data.buffer,
              continuationColumnCount: data.continuationColumnCount || 0
            })
          } else {
            reject(new Error(data.error || '生成 Excel 文件失败'))
          }
        }

        const handleError = (error) => {
          cleanup()
          console.warn('Excel 导出 Worker 异常，回退到主线程导出:', error)
          fallbackToMainThread()
        }

        const handleMessageError = (error) => {
          cleanup()
          console.warn('Excel 导出 Worker 消息异常，回退到主线程导出:', error)
          fallbackToMainThread()
        }

        const timeoutId = setTimeout(() => {
          cleanup()
          this.disposeExportWorker()
          reject(new Error('生成 Excel 文件超时，请重试'))
        }, EXPORT_WORKER_TIMEOUT)

        worker.addEventListener('message', handleMessage)
        worker.addEventListener('error', handleError)
        worker.addEventListener('messageerror', handleMessageError)

        try {
          worker.postMessage({ requestId, columns: workerColumns, rows: workerRows, sheetName })
        } catch (error) {
          cleanup()
          console.warn('提交 Excel 导出任务失败，回退到主线程导出:', error)
          fallbackToMainThread()
        }
      })
    },
    buildExcelFileName(tableName) {
      const safeTableName = String(tableName || '数据')
        .replace(/[\\/:*?"<>|\r\n]+/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80)

      return `${safeTableName || '数据'}_${Date.now()}.xlsx`
    },
    downloadExcelFile(buffer, fileName) {
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      })
      const downloadUrl = URL.createObjectURL(blob)
      const link = document.createElement('a')

      link.href = downloadUrl
      link.download = fileName
      link.style.display = 'none'
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 60000)
    },
    async confirmLongCellExport(columns, rows) {
      const summary = analyzeExcelLongCells(columns, rows)

      if (summary.overLimitCellCount === 0) return true

      try {
        await ElMessageBox.confirm(
          `检测到 ${summary.overLimitCellCount.toLocaleString('zh-CN')} 个单元格超过 Excel 单格 32,767 字符上限（最长 ${summary.maxLength.toLocaleString('zh-CN')} 字符）。 Excel 格式无法在单个单元格中保存这些内容，为完整保留且不截断，将继续以“（续N）”列写入全部内容。`,
          '超长内容导出提示',
          {
            confirmButtonText: '继续导出',
            cancelButtonText: '取消',
            type: 'warning',
            distinguishCancelAndClose: true
          }
        )
        return true
      } catch {
        return false
      }
    },
    async exportToExcel() {
      if (this.isExporting || this.selectedRows.length === 0 || this.columns.length === 0) {
        return
      }

      const selectedRows = this.selectedRows.map((row) => toRaw(row))
      const columns = this.columns.slice()
      const tableName = this.tableName
      this.isExporting = true

      try {
        await new Promise((resolve) => setTimeout(resolve, 0))

        const canContinue = await this.confirmLongCellExport(columns, selectedRows)
        if (!canContinue) return

        const { buffer, continuationColumnCount } = await this.createExcelBuffer(
          columns,
          selectedRows,
          '数据'
        )
        const fileName = this.buildExcelFileName(tableName)
        this.downloadExcelFile(buffer, fileName)

        const continuationMessage =
          continuationColumnCount > 0
            ? `，${continuationColumnCount} 个超长续列已完整保留`
            : ''
        ElMessage.success(`已导出 ${selectedRows.length} 条数据${continuationMessage}`)
      } catch (error) {
        console.error('导出 Excel 失败:', error)
        ElMessage.error(`导出 Excel 失败：${error.message || '未知错误'}`)
      } finally {
        this.isExporting = false
      }
    }
  }
}
</script>

<template>
  <div
    class="page-container"
    @dragenter="handleDragEnter"
    @dragover="handleDragOver"
    @dragleave="handleDragLeave"
    @drop="handleFileDrop"
  >
    <div class="card">
      <input
        ref="fileInput"
        class="hidden-file-input"
        type="file"
        accept=".json,application/json"
        @change="handleFileChange"
      />

      <div class="page-header">
        <div class="page-heading">
          <h2>日志解析</h2>
          <p>解析日志查询返回的 JSON，支持大文件、分页筛选、完整内容查看与 Excel 导出。</p>
        </div>
        <div class="button-group">
          <el-button :disabled="isBusy" @click="triggerFileSelect">选择 JSON 文件</el-button>
          <el-button type="primary" :loading="isParsing" :disabled="isReadingFile" @click="parseJson(true)">
            {{ isParsing ? '正在解析...' : '立即解析' }}
          </el-button>
          <el-button :disabled="isBusy" @click="clearAll">清空</el-button>
        </div>
      </div>

      <section class="input-section">
        <div class="section-heading">
          <h3>JSON 输入</h3>
          <span v-if="!largeFileName && inputJson" class="input-count">
            {{ formattedInputLength }} 字符
          </span>
        </div>

        <div v-if="largeFileName" class="large-file-panel">
          <div class="large-file-badge">JSON</div>
          <div class="large-file-meta">
            <strong>{{ largeFileName }}</strong>
            <span>{{ largeFileSizeText }} · 已直接读取，避免超大文本填入输入框造成卡顿</span>
          </div>
          <el-button type="primary" plain :loading="isParsing" @click="parseJson(true)">
            重新解析
          </el-button>
        </div>

        <el-input
          v-else
          v-model="inputJson"
          class="json-input"
          type="textarea"
          :rows="4"
          :disabled="isReadingFile"
          placeholder="请输入日志返回的 JSON 数据，或拖放 .json 文件到页面中（输入后自动解析）"
          @input="handleManualInput"
        />

        <div class="input-feedback">
          <span v-if="isReadingFile" class="feedback-reading">正在读取文件...</span>
          <span v-else-if="isParsing" class="feedback-parsing">
            正在后台解析 {{ sourceSizeText }}...
          </span>
          <span v-else-if="parseError" class="feedback-error">{{ parseError }}</span>
          <span v-else class="feedback-tip">
            支持粘贴 JSON、选择文件或直接拖放文件；解析失败时会保留上一次有效结果。
          </span>
        </div>
      </section>

      <section class="table-section">
        <div class="section-heading table-section-heading">
          <div class="table-title-group">
            <h3>{{ tableName || '解析结果' }}</h3>
            <span v-if="hasValidData" class="table-meta">
              {{ tableData.length.toLocaleString('zh-CN') }} 行 · {{ columns.length }} 列
            </span>
          </div>

          <div v-if="hasValidData" class="table-actions">
            <el-button
              type="primary"
              plain
              :disabled="selectedRows.length === 0"
              @click="copyAsInsertStatement"
            >
              复制为 INSERT 语句
            </el-button>
            <el-button
              type="success"
              :loading="isExporting"
              :disabled="selectedRows.length === 0 || isExporting"
              @click="exportToExcel"
            >
              {{ isExporting ? '正在导出...' : '导出为 Excel' }}
            </el-button>
          </div>
        </div>

        <div v-if="!hasValidData" class="empty-tip">
          <div class="empty-content">
            <div class="empty-title">{{ isParsing ? '正在解析 JSON...' : '等待解析日志' }}</div>
            <div class="empty-desc">选择或拖入 JSON 文件，或粘贴内容后自动解析</div>
          </div>
        </div>

        <LogResultTable
          v-else
          ref="resultTable"
          v-model:selected-rows="selectedRows"
          v-model:selected-column="selectedColumn"
          :columns="columns"
          :rows="tableData"
        />
      </section>

      <div v-if="isDraggingFile" class="drop-overlay">
        <div class="drop-overlay-content">
          <div class="drop-icon">JSON</div>
          <strong>松开鼠标导入 JSON 文件</strong>
          <span>文件会直接读取并在后台解析</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page-container {
  display: flex;
  flex-direction: column;
  height: calc(100vh - 80px);
  min-height: 600px;
  margin-bottom: 0;
  padding: 0;
  overflow: hidden;
  background-color: transparent;
  border-radius: 0;
  box-shadow: none;
}

.page-container > .card {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  margin: 0;
  padding: 16px 18px 14px;
  overflow: hidden;
  background-color: var(--bg-white);
  border: 1px solid rgba(220, 223, 230, 0.72);
  border-radius: var(--border-radius);
  box-shadow: var(--box-shadow-light);
  transition: none;
}

.page-container > .card:hover {
  box-shadow: var(--box-shadow-light);
}

.hidden-file-input {
  display: none;
}

.page-header {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.page-heading {
  min-width: 0;
}

.page-heading h2 {
  color: var(--text-primary);
  font-size: 20px;
  font-weight: 600;
  line-height: 1.3;
}

.page-heading p {
  margin-top: 4px;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.5;
}

.button-group,
.table-actions {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.button-group :deep(.el-button + .el-button),
.table-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.input-section {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  gap: 7px;
}

.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 22px;
}

.section-heading h3 {
  min-width: 0;
  overflow: hidden;
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.input-count,
.table-meta {
  flex-shrink: 0;
  color: var(--text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.json-input :deep(.el-textarea__inner) {
  min-height: 92px !important;
  max-height: 28vh;
  padding: 10px 12px;
  color: var(--text-primary);
  font-family: 'Consolas', 'Monaco', 'Microsoft YaHei', monospace;
  font-size: 13px;
  line-height: 1.5;
  background-color: #fbfdff;
  resize: vertical;
}

.large-file-panel {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 72px;
  padding: 12px 14px;
  background-color: #f4f9ff;
  border: 1px dashed #a8d1ff;
  border-radius: var(--border-radius);
}

.large-file-badge {
  display: grid;
  flex-shrink: 0;
  width: 42px;
  height: 42px;
  place-items: center;
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.4px;
  background-color: var(--primary-color);
  border-radius: 8px;
}

.large-file-meta {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.large-file-meta strong {
  overflow: hidden;
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.large-file-meta span {
  color: var(--text-secondary);
  font-size: 12px;
}

.input-feedback {
  display: flex;
  align-items: center;
  min-height: 20px;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.45;
}

.feedback-reading,
.feedback-parsing {
  color: var(--primary-color);
  font-weight: 500;
}

.feedback-error {
  color: var(--danger-color);
  overflow-wrap: anywhere;
}

.feedback-tip {
  color: var(--text-secondary);
}

.table-section {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 9px;
  min-height: 0;
}

.table-section-heading {
  flex-shrink: 0;
}

.table-title-group {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.table-title-group h3 {
  max-width: min(60vw, 720px);
}

.empty-tip {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-height: 220px;
  background: linear-gradient(180deg, #fbfdff 0%, #f7f9fc 100%);
  border: 1px dashed var(--border-color);
  border-radius: var(--border-radius);
}

.empty-content {
  padding: 24px;
  text-align: center;
}

.empty-title {
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
}

.empty-desc {
  margin-top: 6px;
  color: var(--text-secondary);
  font-size: 13px;
}

.drop-overlay {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  background-color: rgba(236, 245, 255, 0.94);
  border: 2px dashed var(--primary-color);
  border-radius: var(--border-radius);
  backdrop-filter: blur(2px);
}

.drop-overlay-content {
  display: flex;
  align-items: center;
  flex-direction: column;
  gap: 7px;
  padding: 24px 36px;
  color: var(--primary-color);
  text-align: center;
  background-color: rgba(255, 255, 255, 0.92);
  border-radius: var(--border-radius);
  box-shadow: var(--box-shadow);
}

.drop-icon {
  display: grid;
  width: 52px;
  height: 52px;
  margin-bottom: 2px;
  place-items: center;
  color: #ffffff;
  font-size: 12px;
  font-weight: 700;
  background-color: var(--primary-color);
  border-radius: 12px;
}

.drop-overlay-content strong {
  color: var(--text-primary);
  font-size: 16px;
}

.drop-overlay-content span {
  color: var(--text-secondary);
  font-size: 13px;
}

@media (max-width: 900px) {
  .page-header {
    align-items: flex-start;
  }

  .page-heading p {
    display: none;
  }

  .table-section-heading {
    align-items: flex-start;
    flex-wrap: wrap;
  }
}

@media (max-width: 720px) {
  .page-container {
    height: auto;
    min-height: calc(100vh - 80px);
    overflow: visible;
  }

  .page-container > .card {
    overflow: visible;
  }

  .page-header {
    align-items: stretch;
    flex-direction: column;
    gap: 10px;
  }

  .large-file-panel {
    flex-wrap: wrap;
  }

  .large-file-meta {
    flex-basis: calc(100% - 58px);
  }

  .table-section {
    min-height: 520px;
  }

  .table-title-group h3 {
    max-width: 70vw;
  }
}
</style>
