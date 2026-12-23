<script>
import { RouterView } from 'vue-router'
import MenuBar from '@/components/MenuBar.vue'
import '@/assets/styles/global.css'

export default {
  name: 'App',
  components: {
    RouterView,
    MenuBar
  },
  computed: {
    isWidePage() {
      return Boolean(this.$route.meta?.wide)
    }
  }
}
</script>

<template>
  <div class="app-container">
    <MenuBar :wide="isWidePage" />
    <div class="content" :class="{ 'content--wide': isWidePage }">
      <RouterView />
    </div>
  </div>
</template>

<style>
.app-container {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background-color: var(--bg-color);
}

.content {
  flex: 1;
  padding: 24px;
  max-width: 1200px;
  margin: 0 auto;
  width: 100%;
  box-sizing: border-box;
}

.content--wide {
  max-width: none;
  padding: 16px;
}
</style>
