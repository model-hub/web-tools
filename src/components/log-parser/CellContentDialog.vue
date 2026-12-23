<script>
import { ElMessage } from 'element-plus'
import { copyText } from '@/assets/js/utils'
import { toDisplayText } from '@/assets/js/logParser'

export default {
  name: 'CellContentDialog',
  props: {
    modelValue: {
      type: Boolean,
      default: false
    },
    cell: {
      type: Object,
      default: null
    }
  },
  emits: ['update:modelValue'],
  computed: {
    text() {
      return toDisplayText(this.cell?.value)
    },
    characterCount() {
      return this.text.length.toLocaleString('zh-CN')
    },
    lineCount() {
      if (!this.text) return 0
      return this.text.split(/\r\n|\r|\n/).length
    }
  },
  methods: {
    closeDialog() {
      this.$emit('update:modelValue', false)
    },
    async copyContent() {
      if (!this.text) return

      try {
        await copyText(this.text)
        ElMessage.success(`已复制完整内容（${this.characterCount} 字符）`)
      } catch (error) {
        console.error('复制单元格内容失败:', error)
        ElMessage.error('复制失败，请手动选择文本复制')
      }
    }
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    width="min(920px, 94vw)"
    top="6vh"
    append-to-body
    destroy-on-close
    class="cell-content-dialog"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <template #header>
      <div class="dialog-title">
        <span>单元格完整内容</span>
        <span v-if="cell" class="dialog-column-name">{{ cell.columnLabel }}</span>
      </div>
    </template>

    <div v-if="cell" class="cell-content-body">
      <div class="cell-meta">
        <span>第 {{ cell.rowIndex + 1 }} 行</span>
        <span>{{ characterCount }} 字符</span>
        <span>{{ lineCount.toLocaleString('zh-CN') }} 行</span>
      </div>

      <el-input
        class="full-content-input"
        type="textarea"
        :model-value="text"
        :rows="18"
        readonly
        placeholder="空内容"
      />
    </div>

    <template #footer>
      <div class="dialog-footer">
        <span class="footer-tip">可在此文本框中直接使用 Ctrl+C 复制部分内容</span>
        <div class="footer-actions">
          <el-button @click="closeDialog">关闭</el-button>
          <el-button type="primary" :disabled="!text" @click="copyContent">
            复制完整内容
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.dialog-title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
}

.dialog-column-name {
  max-width: 420px;
  padding: 2px 8px;
  overflow: hidden;
  color: var(--primary-color);
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: #ecf5ff;
  border-radius: 4px;
}

.cell-content-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cell-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  color: var(--text-secondary);
  font-size: 13px;
}

.full-content-input :deep(.el-textarea__inner) {
  min-height: 360px !important;
  max-height: 55vh;
  padding: 12px;
  overflow: auto;
  color: #303133;
  font-family: 'Consolas', 'Monaco', 'Microsoft YaHei', monospace;
  font-size: 13px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background-color: #f8fafc;
  resize: vertical;
}

.dialog-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.footer-tip {
  color: var(--text-secondary);
  font-size: 12px;
  text-align: left;
}

.footer-actions {
  display: flex;
  flex-shrink: 0;
  gap: 8px;
}

@media (max-width: 640px) {
  .dialog-footer {
    align-items: stretch;
    flex-direction: column;
  }

  .footer-actions {
    justify-content: flex-end;
  }
}
</style>
