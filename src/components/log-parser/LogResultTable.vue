<script>
import { ElMessage } from 'element-plus'
import { copyText } from '@/assets/js/utils'
import { toDisplayText } from '@/assets/js/logParser'
import CellContentDialog from './CellContentDialog.vue'

const MIN_COLUMN_WIDTH = 88
const MAX_COLUMN_WIDTH = 560
const SELECT_COLUMN_WIDTH = 76
const DEFAULT_PAGE_SIZE = 50
const FILTER_DEBOUNCE_DELAY = 220
const CELL_PREVIEW_LENGTH = 240

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

const estimateTextUnits = (text) => {
  const sample = String(text).slice(0, 1000)
  let units = 0

  for (let index = 0; index < sample.length; index += 1) {
    const code = sample.charCodeAt(index)

    if (code === 9) {
      units += 4
    } else if (code > 255) {
      units += 2
    } else {
      units += 1
    }
  }

  return units
}

const calculateColumnWidth = (column, rows) => {
  const label = String(column.label ?? '')
  const prefersWide = /日志|内容|报文|扩展|数据|payload/i.test(label)
  let maxUnits = estimateTextUnits(label)

  for (let rowIndex = 0; rowIndex < Math.min(rows.length, 50); rowIndex += 1) {
    const text = toDisplayText(rows[rowIndex]?.[column.prop])
    const sample = text.slice(0, 1000)
    const lines = sample.split(/\r\n|\r|\n/)

    lines.forEach((line) => {
      maxUnits = Math.max(maxUnits, estimateTextUnits(line))
    })

    if (text.length > 120 || sample.includes('\n')) {
      maxUnits = Math.max(maxUnits, 48)
    }
  }

  const preferred = Math.round(maxUnits * 7.2 + 36)
  const width = prefersWide ? Math.max(preferred, 320) : preferred
  return clamp(width, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH)
}

const escapeTsvCell = (value) => {
  const text = toDisplayText(value)

  if (/[\t\r\n"]/u.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }

  return text
}

export default {
  name: 'LogResultTable',
  components: {
    CellContentDialog
  },
  props: {
    columns: {
      type: Array,
      default: () => []
    },
    rows: {
      type: Array,
      default: () => []
    },
    selectedRows: {
      type: Array,
      default: () => []
    },
    selectedColumn: {
      type: String,
      default: null
    }
  },
  emits: ['update:selectedRows', 'update:selectedColumn'],
  data() {
    return {
      keyword: '',
      filterColumn: '',
      columnFilter: '',
      appliedKeyword: '',
      appliedFilterColumn: '',
      appliedColumnFilter: '',
      filterTimer: null,
      currentPage: 1,
      pageSize: DEFAULT_PAGE_SIZE,
      pageSizes: [20, 50, 100, 200],
      columnWidths: {},
      isResizing: false,
      resizingColumnIndex: -1,
      cellDialogVisible: false,
      activeCell: null
    }
  },
  computed: {
    selectedRowSet() {
      return new Set(this.selectedRows)
    },
    activeFilterCount() {
      return Number(Boolean(this.keyword.trim())) + Number(Boolean(this.columnFilter.trim()))
    },
    filteredEntries() {
      const keyword = this.appliedKeyword.trim().toLowerCase()
      const columnQuery = this.appliedColumnFilter.trim().toLowerCase()
      const filterColumn = this.appliedFilterColumn
      const entries = []

      for (let rowIndex = 0; rowIndex < this.rows.length; rowIndex += 1) {
        const row = this.rows[rowIndex]

        if (columnQuery) {
          if (!filterColumn) continue
          if (!this.getSearchableText(row, filterColumn).includes(columnQuery)) continue
        }

        if (keyword) {
          let matched = false

          for (let columnIndex = 0; columnIndex < this.columns.length; columnIndex += 1) {
            const column = this.columns[columnIndex]

            if (this.getSearchableText(row, column.prop).includes(keyword)) {
              matched = true
              break
            }
          }

          if (!matched) continue
        }

        entries.push({ row, rowIndex })
      }

      return entries
    },
    filteredCount() {
      return this.filteredEntries.length
    },
    pageCount() {
      return Math.max(1, Math.ceil(this.filteredCount / this.pageSize))
    },
    pagedEntries() {
      const start = (this.currentPage - 1) * this.pageSize
      return this.filteredEntries.slice(start, start + this.pageSize)
    },
    pagedRows() {
      return this.pagedEntries.map((entry) => ({
        ...entry,
        cells: this.columns.map((column) => ({
          column,
          preview: this.getCellPreview(entry.row[column.prop])
        }))
      }))
    },
    isAllFilteredSelected() {
      return (
        this.filteredCount > 0 &&
        this.filteredEntries.every((entry) => this.selectedRowSet.has(entry.row))
      )
    },
    hasPartialFilteredSelection() {
      return (
        this.selectedRows.length > 0 &&
        this.filteredEntries.some((entry) => this.selectedRowSet.has(entry.row)) &&
        !this.isAllFilteredSelected
      )
    },
    tableWidth() {
      const columnsWidth = this.columns.reduce(
        (total, column) => total + this.getColumnWidth(column),
        0
      )
      return SELECT_COLUMN_WIDTH + columnsWidth
    }
  },
  watch: {
    rows: {
      handler() {
        this.resetViewState()
        this.initializeColumnWidths()
      },
      immediate: true
    },
    columns() {
      this.resetViewState()
      this.initializeColumnWidths()
    },
    keyword() {
      this.scheduleFilterApply()
    },
    columnFilter() {
      this.scheduleFilterApply()
    },
    filterColumn() {
      this.scheduleFilterApply()
    },
    pageSize() {
      this.currentPage = 1
    },
    pageCount(value) {
      if (this.currentPage > value) {
        this.currentPage = value
      }
    }
  },
  mounted() {
    document.addEventListener('pointermove', this.handleResizePointerMove)
    document.addEventListener('pointerup', this.handleResizePointerUp)
    document.addEventListener('pointercancel', this.handleResizePointerCancel)
  },
  beforeUnmount() {
    clearTimeout(this.filterTimer)
    this.cancelResize()
    document.removeEventListener('pointermove', this.handleResizePointerMove)
    document.removeEventListener('pointerup', this.handleResizePointerUp)
    document.removeEventListener('pointercancel', this.handleResizePointerCancel)
  },
  methods: {
    resetViewState() {
      clearTimeout(this.filterTimer)
      this.filterTimer = null
      this.keyword = ''
      this.filterColumn = ''
      this.columnFilter = ''
      this.appliedKeyword = ''
      this.appliedFilterColumn = ''
      this.appliedColumnFilter = ''
      this.currentPage = 1
      this._searchCache = new WeakMap()
    },
    initializeColumnWidths() {
      const widths = {}

      this.columns.forEach((column) => {
        widths[column.prop] = calculateColumnWidth(column, this.rows)
      })

      this.columnWidths = widths
    },
    getColumnWidth(column) {
      return this.columnWidths[column.prop] || MIN_COLUMN_WIDTH
    },
    resetColumnWidths() {
      this.initializeColumnWidths()
      ElMessage.success('列宽已重置')
    },
    autoFitColumn(columnIndex) {
      const column = this.columns[columnIndex]
      if (!column) return

      this.columnWidths = {
        ...this.columnWidths,
        [column.prop]: calculateColumnWidth(column, this.rows)
      }
    },
    scheduleFilterApply() {
      clearTimeout(this.filterTimer)
      this.filterTimer = setTimeout(() => {
        this.appliedKeyword = this.keyword
        this.appliedFilterColumn = this.filterColumn
        this.appliedColumnFilter = this.columnFilter
        this.currentPage = 1
      }, FILTER_DEBOUNCE_DELAY)
    },
    clearFilters() {
      clearTimeout(this.filterTimer)
      this.keyword = ''
      this.filterColumn = ''
      this.columnFilter = ''
      this.appliedKeyword = ''
      this.appliedFilterColumn = ''
      this.appliedColumnFilter = ''
      this.currentPage = 1
    },
    getSearchableText(row, prop) {
      if (!this._searchCache) {
        this._searchCache = new WeakMap()
      }

      let rowCache = this._searchCache.get(row)

      if (!rowCache) {
        rowCache = new Map()
        this._searchCache.set(row, rowCache)
      }

      if (!rowCache.has(prop)) {
        rowCache.set(prop, toDisplayText(row?.[prop]).toLowerCase())
      }

      return rowCache.get(prop)
    },
    getCellPreview(value) {
      const text = toDisplayText(value)

      if (!text) {
        return { text: '', length: 0, truncated: false }
      }

      const truncated = text.length > CELL_PREVIEW_LENGTH
      const previewSource = text.slice(0, CELL_PREVIEW_LENGTH + 1)
      const preview = previewSource.replace(/\s+/g, ' ').trim()

      return {
        text: truncated ? preview.slice(0, CELL_PREVIEW_LENGTH) : preview,
        length: text.length,
        truncated
      }
    },
    isRowSelected(row) {
      return this.selectedRowSet.has(row)
    },
    toggleRowSelection(row, event) {
      const nextSelectedRows = this.selectedRows.slice()
      const index = nextSelectedRows.indexOf(row)

      if (event.target.checked && index === -1) {
        nextSelectedRows.push(row)
      } else if (!event.target.checked && index > -1) {
        nextSelectedRows.splice(index, 1)
      }

      this.$emit('update:selectedRows', nextSelectedRows)
    },
    toggleAllFilteredRows(event) {
      const nextSelectedRows = new Set(this.selectedRows)

      this.filteredEntries.forEach((entry) => {
        if (event.target.checked) {
          nextSelectedRows.add(entry.row)
        } else {
          nextSelectedRows.delete(entry.row)
        }
      })

      this.$emit('update:selectedRows', Array.from(nextSelectedRows))
    },
    toggleColumnSelection(column) {
      const nextColumn = this.selectedColumn === column.prop ? null : column.prop
      this.$emit('update:selectedColumn', nextColumn)
    },
    toggleAllColumnSelection() {
      this.$emit('update:selectedColumn', this.selectedColumn === 'ALL' ? null : 'ALL')
    },
    openCellContent(entry, column) {
      this.activeCell = {
        value: entry.row[column.prop],
        rowIndex: entry.rowIndex,
        columnLabel: column.label
      }
      this.cellDialogVisible = true
    },
    async copySelectedColumn() {
      if (!this.selectedColumn) {
        ElMessage.warning('请先点击表头选择要复制的列')
        return
      }

      const entries = this.filteredEntries

      if (entries.length === 0) {
        ElMessage.warning('当前筛选结果为空，没有可复制的数据')
        return
      }

      let copyContent = ''

      if (this.selectedColumn === 'ALL') {
        const headerLine = this.columns.map((column) => escapeTsvCell(column.label)).join('\t')
        const dataLines = entries.map(({ row }) =>
          this.columns.map((column) => escapeTsvCell(row[column.prop])).join('\t')
        )
        copyContent = [headerLine, ...dataLines].join('\n')
      } else {
        copyContent = entries
          .map(({ row }) => toDisplayText(row[this.selectedColumn]))
          .join('\n')
      }

      try {
        await copyText(copyContent)
        const targetName = this.selectedColumn === 'ALL' ? '整表' : '选中列'
        ElMessage.success(`已复制${targetName}的 ${entries.length} 条数据`)
      } catch (error) {
        console.error('复制失败:', error)
        ElMessage.error('复制失败，请检查浏览器剪贴板权限')
      }
    },
    startResize(event, columnIndex) {
      if (event.button !== 0) return

      event.preventDefault()
      event.stopPropagation()

      const column = this.columns[columnIndex]
      const headerCell = event.currentTarget.closest('th')
      if (!column || !headerCell) return

      const startWidth = headerCell.getBoundingClientRect().width
      this._resizeState = {
        columnIndex,
        prop: column.prop,
        startX: event.clientX,
        startWidth,
        currentWidth: startWidth
      }
      this._resizeColumnElement = this.$refs.table?.querySelector(
        `col[data-column-index="${columnIndex}"]`
      )
      this._resizeTableElement = this.$refs.table
      this._pendingWidth = startWidth
      this.isResizing = true
      this.resizingColumnIndex = columnIndex
      document.body.classList.add('column-resize-active')
    },
    handleResizePointerMove(event) {
      const state = this._resizeState
      if (!state) return

      this._pendingWidth = clamp(
        state.startWidth + event.clientX - state.startX,
        MIN_COLUMN_WIDTH,
        MAX_COLUMN_WIDTH
      )

      if (!this._resizeFrame) {
        this._resizeFrame = window.requestAnimationFrame(() => {
          this._resizeFrame = 0
          this.applyResizePreview()
        })
      }
    },
    applyResizePreview() {
      const state = this._resizeState
      if (!state) return

      const width = Math.round(this._pendingWidth)
      state.currentWidth = width

      if (this._resizeColumnElement) {
        this._resizeColumnElement.style.width = `${width}px`
      }

      if (this._resizeTableElement) {
        const baseWidth = this.getColumnWidth({ prop: state.prop })
        this._resizeTableElement.style.width = `${this.tableWidth - baseWidth + width}px`
      }
    },
    finishResize() {
      const state = this._resizeState
      if (!state) return

      if (this._resizeFrame) {
        window.cancelAnimationFrame(this._resizeFrame)
        this._resizeFrame = 0
      }

      this.applyResizePreview()
      this.columnWidths = {
        ...this.columnWidths,
        [state.prop]: Math.round(this._pendingWidth)
      }
      this.clearResizeState()
    },
    handleResizePointerUp() {
      this.finishResize()
    },
    handleResizePointerCancel() {
      this.cancelResize()
    },
    cancelResize() {
      if (this._resizeFrame) {
        window.cancelAnimationFrame(this._resizeFrame)
        this._resizeFrame = 0
      }

      const state = this._resizeState
      if (state) {
        const width = this.getColumnWidth({ prop: state.prop })

        if (this._resizeColumnElement) {
          this._resizeColumnElement.style.width = `${width}px`
        }

        if (this._resizeTableElement) {
          this._resizeTableElement.style.width = `${this.tableWidth}px`
        }
      }

      this.clearResizeState()
    },
    clearResizeState() {
      this._resizeState = null
      this._resizeColumnElement = null
      this._resizeTableElement = null
      this._pendingWidth = 0
      this.isResizing = false
      this.resizingColumnIndex = -1
      document.body.classList.remove('column-resize-active')
    },
    handleResizeKeydown(event, columnIndex) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return

      event.preventDefault()
      event.stopPropagation()

      const column = this.columns[columnIndex]
      if (!column) return

      const delta = event.key === 'ArrowLeft' ? -24 : 24
      const currentWidth = this.getColumnWidth(column)
      this.columnWidths = {
        ...this.columnWidths,
        [column.prop]: clamp(currentWidth + delta, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH)
      }
    }
  }
}
</script>

<template>
  <div class="result-table-shell">
    <div class="table-toolbar">
      <div class="filter-controls">
        <el-input
          v-model="keyword"
          class="keyword-input"
          clearable
          placeholder="全表关键字搜索"
        />
        <el-select
          v-model="filterColumn"
          class="filter-column-select"
          clearable
          placeholder="选择筛选列"
        >
          <el-option
            v-for="column in columns"
            :key="column.prop"
            :label="column.label"
            :value="column.prop"
          />
        </el-select>
        <el-input
          v-model="columnFilter"
          class="column-filter-input"
          clearable
          :disabled="!filterColumn"
          placeholder="输入列筛选关键字"
        />
        <el-button v-if="activeFilterCount > 0" @click="clearFilters">清除筛选</el-button>
      </div>

      <div class="table-tools">
        <el-button
          type="primary"
          plain
          :disabled="!selectedColumn || filteredCount === 0"
          @click="copySelectedColumn"
        >
          {{ selectedColumn === 'ALL' ? '复制整表' : '复制选中列' }}
        </el-button>
        <el-button @click="resetColumnWidths">重置列宽</el-button>
      </div>
    </div>

    <div class="result-summary">
      <span>共 {{ rows.length }} 条</span>
      <span v-if="appliedKeyword || appliedColumnFilter">筛选后 {{ filteredCount }} 条</span>
      <span>已选 {{ selectedRows.length }} 条</span>
      <span v-if="selectedColumn" class="selected-column-label">
        {{ selectedColumn === 'ALL' ? '已选择全部列' : `已选择列：${selectedColumn}` }}
      </span>
    </div>

    <div class="table-scroll" :class="{ 'is-resizing': isResizing }">
      <table
        ref="table"
        class="custom-table"
        :style="{ width: `${tableWidth}px` }"
      >
        <colgroup>
          <col class="select-column" />
          <col
            v-for="(column, columnIndex) in columns"
            :key="column.prop"
            :data-column-index="columnIndex"
            :style="{ width: `${getColumnWidth(column)}px` }"
          />
        </colgroup>

        <thead class="table-header">
          <tr>
            <th
              class="select-all-header"
              :class="{ 'selected-header': selectedColumn === 'ALL' }"
              title="点击选择全部列；使用复选框选择全部筛选结果"
              @click="toggleAllColumnSelection"
            >
              <input
                type="checkbox"
                :checked="isAllFilteredSelected"
                :indeterminate.prop="hasPartialFilteredSelection"
                :disabled="filteredCount === 0"
                aria-label="选择全部筛选结果"
                @change="toggleAllFilteredRows"
                @click.stop
              />
            </th>

            <th
              v-for="(column, columnIndex) in columns"
              :key="column.prop"
              :class="{
                'selected-header': selectedColumn === column.prop || selectedColumn === 'ALL',
                'is-resizing-column': resizingColumnIndex === columnIndex
              }"
              @click="toggleColumnSelection(column)"
            >
              <div class="column-header-content">
                <span class="column-title" :title="column.label">{{ column.label }}</span>
                <span
                  class="resize-handle"
                  role="separator"
                  aria-orientation="vertical"
                  :aria-label="`调整 ${column.label} 列宽`"
                  tabindex="0"
                  title="拖动调整列宽，双击自动适配"
                  @pointerdown="startResize($event, columnIndex)"
                  @click.stop
                  @dblclick.stop="autoFitColumn(columnIndex)"
                  @keydown="handleResizeKeydown($event, columnIndex)"
                />
              </div>
            </th>
          </tr>
        </thead>

        <tbody>
          <tr v-if="pagedEntries.length === 0">
            <td class="empty-filter-cell" :colspan="columns.length + 1">
              <span>{{ rows.length === 0 ? '暂无数据' : '没有匹配的数据' }}</span>
              <el-button
                v-if="rows.length > 0 && activeFilterCount > 0"
                link
                type="primary"
                @click="clearFilters"
              >
                清除筛选
              </el-button>
            </td>
          </tr>

          <tr
            v-for="entry in pagedRows"
            :key="entry.rowIndex"
            :class="{ 'selected-row': isRowSelected(entry.row) }"
          >
            <td
              class="row-index-cell"
              :class="{ 'selected-column': selectedColumn === 'ALL' }"
            >
              <div class="row-index-content">
                <input
                  type="checkbox"
                  :checked="isRowSelected(entry.row)"
                  :aria-label="`选择第 ${entry.rowIndex + 1} 行`"
                  @change="toggleRowSelection(entry.row, $event)"
                />
                <span>{{ entry.rowIndex + 1 }}</span>
              </div>
            </td>

            <td
              v-for="cell in entry.cells"
              :key="cell.column.prop"
              :class="{
                'selected-column':
                  selectedColumn === cell.column.prop || selectedColumn === 'ALL'
              }"
            >
              <button
                type="button"
                class="cell-preview"
                :title="`点击查看完整内容（${cell.preview.length} 字符）`"
                @click="openCellContent(entry, cell.column)"
              >
                <template v-if="cell.preview.text">
                  <span class="cell-preview-text">
                    {{ cell.preview.text }}
                  </span>
                  <span
                    v-if="cell.preview.truncated"
                    class="cell-preview-more"
                  >
                    查看全部
                  </span>
                </template>
                <span v-else class="cell-empty">—</span>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="table-footer">
      <span class="table-hint">
        点击表头选择列，点击“复制选中列”或按 Ctrl+C 复制当前筛选结果；点击单元格查看完整内容。
      </span>
      <el-pagination
        v-model:current-page="currentPage"
        v-model:page-size="pageSize"
        :page-sizes="pageSizes"
        :total="filteredCount"
        layout="total, sizes, prev, pager, next, jumper"
        background
      />
    </div>

    <CellContentDialog v-model="cellDialogVisible" :cell="activeCell" />
  </div>
</template>

<style scoped>
.result-table-shell {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}

.table-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  flex-wrap: wrap;
}

.filter-controls,
.table-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.keyword-input {
  width: 220px;
}

.filter-column-select {
  width: 150px;
}

.column-filter-input {
  width: 190px;
}

.result-summary {
  display: flex;
  align-items: center;
  gap: 8px 16px;
  flex-wrap: wrap;
  min-height: 22px;
  color: var(--text-secondary);
  font-size: 12px;
}

.selected-column-label {
  color: var(--primary-color);
  font-weight: 500;
}

.table-scroll {
  position: relative;
  flex: 1;
  min-height: 180px;
  overflow: auto;
  background-color: #ffffff;
  border: 1px solid #dcdfe6;
  border-radius: 8px;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.05);
}

.table-scroll.is-resizing {
  cursor: col-resize;
}

.custom-table {
  min-width: 100%;
  table-layout: fixed;
  border-spacing: 0;
  border-collapse: separate;
  background-color: #ffffff;
}

.select-column {
  width: 76px;
}

.table-header {
  position: sticky;
  top: 0;
  z-index: 3;
}

.table-header th {
  position: relative;
  height: 42px;
  padding: 0;
  overflow: hidden;
  color: #303133;
  font-size: 13px;
  font-weight: 600;
  text-align: center;
  white-space: nowrap;
  background-color: #f5f7fa;
  border-right: 1px solid #dcdfe6;
  border-bottom: 2px solid var(--primary-color);
  cursor: pointer;
  user-select: none;
  background-clip: padding-box;
}

.table-header th:hover {
  background-color: #ecf5ff;
}

.table-header th.selected-header {
  color: #ffffff;
  background-color: var(--primary-color);
  border-right-color: var(--primary-color);
}

.table-header th.select-all-header {
  position: sticky;
  left: 0;
  z-index: 5;
  width: 76px;
  min-width: 76px;
  background-color: #ebeef5;
}

.table-header th.select-all-header.selected-header {
  background-color: var(--primary-color);
}

.select-all-header input[type='checkbox'] {
  width: 16px;
  height: 16px;
  cursor: pointer;
  accent-color: var(--primary-color);
}

.column-header-content {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 42px;
  min-width: 0;
  padding: 0 14px 0 8px;
}

.column-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.resize-handle {
  position: absolute;
  top: 0;
  right: 0;
  z-index: 6;
  width: 10px;
  height: 100%;
  cursor: col-resize;
  touch-action: none;
}

.resize-handle::after {
  position: absolute;
  top: 9px;
  right: 3px;
  bottom: 9px;
  width: 2px;
  content: '';
  background-color: transparent;
  border-radius: 2px;
  transition: background-color 0.15s ease;
}

.resize-handle:hover::after,
.resize-handle:focus-visible::after,
.table-header th.is-resizing-column .resize-handle::after {
  background-color: #ffffff;
}

.table-header th:not(.selected-header) .resize-handle:hover::after,
.table-header th:not(.selected-header) .resize-handle:focus-visible::after,
.table-header th:not(.selected-header).is-resizing-column .resize-handle::after {
  background-color: var(--primary-color);
}

.custom-table tbody tr {
  background-color: #ffffff;
  transition: background-color 0.12s ease;
}

.custom-table tbody tr:nth-child(even) {
  background-color: #fbfcfd;
}

.custom-table tbody tr:hover {
  background-color: #f5f9ff;
}

.custom-table tbody tr.selected-row {
  background-color: #eef7ff;
}

.custom-table tbody td {
  height: 40px;
  padding: 0;
  overflow: hidden;
  color: #303133;
  font-size: 13px;
  text-align: left;
  white-space: nowrap;
  vertical-align: middle;
  background-clip: padding-box;
  border-right: 1px solid #e4e7ed;
  border-bottom: 1px solid #ebeef5;
}

.custom-table tbody tr:last-child td {
  border-bottom: none;
}

.custom-table tbody td.selected-column {
  background-color: #e6f7ff;
  box-shadow: inset 2px 0 0 var(--primary-color), inset -2px 0 0 var(--primary-color);
}

.custom-table tbody tr:hover td.selected-column {
  background-color: #d9f0ff;
}

.row-index-cell {
  position: sticky;
  left: 0;
  z-index: 2;
  width: 76px;
  min-width: 76px;
  background-color: #f5f7fa !important;
  user-select: none;
}

.row-index-content {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 39px;
  padding: 0 8px;
  color: #909399;
  font-size: 12px;
}

.row-index-content input[type='checkbox'] {
  width: 15px;
  height: 15px;
  cursor: pointer;
  accent-color: var(--primary-color);
}

.cell-preview {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  height: 39px;
  min-width: 0;
  padding: 0 10px;
  overflow: hidden;
  color: inherit;
  font: inherit;
  text-align: left;
  background: transparent;
  border: none;
  cursor: pointer;
}

.cell-preview:hover {
  background-color: rgba(64, 158, 255, 0.08);
}

.cell-preview:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: -2px;
}

.cell-preview-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cell-preview-more {
  flex-shrink: 0;
  padding: 2px 6px;
  color: var(--primary-color);
  font-size: 11px;
  line-height: 1.4;
  background-color: #ecf5ff;
  border-radius: 4px;
}

.cell-empty {
  color: #c0c4cc;
}

.empty-filter-cell {
  height: 180px !important;
  color: var(--text-secondary) !important;
  text-align: center !important;
  background-color: #fafafa;
}

.empty-filter-cell span {
  margin-right: 6px;
}

.table-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  flex-wrap: wrap;
}

.table-hint {
  color: var(--text-secondary);
  font-size: 12px;
}

:deep(.el-pagination) {
  flex-wrap: wrap;
  row-gap: 6px;
}

:global(body.column-resize-active) {
  cursor: col-resize !important;
  user-select: none !important;
}

@media (max-width: 900px) {
  .keyword-input,
  .column-filter-input,
  .filter-column-select {
    width: 160px;
  }
}

@media (max-width: 640px) {
  .filter-controls,
  .table-tools {
    width: 100%;
  }

  .keyword-input,
  .column-filter-input,
  .filter-column-select {
    width: 100%;
  }

  .table-hint {
    display: none;
  }
}
</style>
