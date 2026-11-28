<template>
  <div class="app-root">
    <div class="demo-switch">
      <button :class="{ active: active === 'ripple' }" @click="active = 'ripple'">RippleMarker 多标点</button>
      <button :class="{ active: active === 'earth' }" @click="active = 'earth'">Earth（相机控制）</button>
    </div>
    <RippleMarkerDemo v-if="active === 'ripple'" />
    <Earth v-else />
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import RippleMarkerDemo from './components/RippleMarker.vue'
import Earth from './components/Earth.vue'

const active = ref<'ripple' | 'earth'>('ripple')
</script>

<style>
* {
  margin: 0;
  padding: 0;
}

#app {
  width: 100vw;
  height: 100vh;
  overflow: hidden;
}

.app-root {
  width: 100%;
  height: 100%;
}

.demo-switch {
  position: absolute;
  top: 16px;
  left: 16px;
  z-index: 2000;
  display: flex;
  gap: 8px;
}

.demo-switch button {
  padding: 6px 12px;
  border: 1px solid rgba(255, 255, 255, 0.4);
  border-radius: 4px;
  background: rgba(20, 24, 30, 0.85);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}

.demo-switch button.active {
  background: #00d4ff;
  color: #000;
  border-color: #00d4ff;
}
</style>
