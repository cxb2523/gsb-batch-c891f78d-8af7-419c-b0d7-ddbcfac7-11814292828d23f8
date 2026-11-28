<template>
  <div class="viewer-container" ref="viewerContainer"></div>
  <div class="control-panel">
    <div class="panel-header">
      <h3>RippleMarker 多标点测试</h3>
    </div>

    <div class="panel-section">
      <h4>添加标点</h4>
      <div class="form-group">
        <label>经度:</label>
        <input v-model.number="markerConfig.lon" type="number" step="0.001" />
      </div>
      <div class="form-group">
        <label>纬度:</label>
        <input v-model.number="markerConfig.lat" type="number" step="0.001" />
      </div>
      <div class="form-group">
        <label>标签文字:</label>
        <input v-model="markerConfig.labelText" placeholder="输入标签文字" />
      </div>
      <div class="button-group">
        <button @click="addMarker" class="btn-primary">添加标点</button>
        <button @click="addFiveMarkers" class="btn-primary">一次加 5 个</button>
      </div>
    </div>

    <div class="panel-section">
      <h4>标点列表（{{ markers.length }}）</h4>
      <div v-if="markers.length === 0" class="empty-tip">暂无标点</div>
      <div v-for="item in markers" :key="item.key" class="marker-row">
        <span class="marker-name" :class="{ hidden: !item.visible }">
          {{ item.name }}{{ item.visible ? '' : '（隐藏）' }}
        </span>
        <button class="btn-mini" @click="toggleMarker(item)">{{ item.visible ? '隐藏' : '显示' }}</button>
        <button class="btn-mini btn-danger" @click="removeMarker(item)">移除</button>
      </div>
      <div class="button-group" v-if="markers.length > 0">
        <button @click="removeAllMarkers" class="btn-danger">全部移除</button>
      </div>
    </div>

    <div class="panel-section">
      <h4>点击日志</h4>
      <div class="log-container">
        <div v-for="(log, index) in clickLogs" :key="index" class="log-item">
          {{ log }}
        </div>
        <div v-if="clickLogs.length === 0" class="empty-tip">点击标点或空白处查看日志</div>
      </div>
      <button @click="clearLogs" class="btn-secondary">清空日志</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import * as Cesium from 'cesium';
import { RippleMarker, ViewerClick } from '../cesium-kit/index';

interface MarkerItem {
  key: number;
  name: string;
  visible: boolean;
  instance: ReturnType<typeof RippleMarker>;
}

const viewerContainer = ref<HTMLDivElement>();
let viewer: Cesium.Viewer | null = null;
let removeViewerClick: (() => void) | null = null;
let markerSeq = 0;

const markerConfig = ref({
  lon: 116.3915,
  lat: 39.9053,
  labelText: '测试标点',
});

const markers = ref<MarkerItem[]>([]);
const clickLogs = ref<string[]>([]);

function pushLog(message: string) {
  clickLogs.value.unshift(`${new Date().toLocaleTimeString()}  ${message}`);
  if (clickLogs.value.length > 12) clickLogs.value.pop();
}

onMounted(() => {
  if (!viewerContainer.value) return;

  viewer = new Cesium.Viewer(viewerContainer.value, {
    timeline: false,
    animation: false,
    baseLayerPicker: false,
    fullscreenButton: false,
    vrButton: false,
    geocoder: false,
    homeButton: true,
    infoBox: false,
    sceneModePicker: false,
    selectionIndicator: false,
    navigationHelpButton: false,
    imageryProvider: new Cesium.GridImageryProvider({
      cells: 8,
      color: Cesium.Color.fromCssColorString('#4f5b66'),
      glowColor: Cesium.Color.TRANSPARENT,
      backgroundColor: Cesium.Color.fromCssColorString('#1b1f24'),
    }),
    terrainProvider: new Cesium.EllipsoidTerrainProvider(),
  });

  viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString('#2b2f3a');
  viewer.camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(116.3915, 39.9053, 20000),
    orientation: { heading: 0, pitch: -Cesium.Math.PI_OVER_TWO, roll: 0 },
  });

  // 空白处点击：验证标点全部移除后，点击能重新交给 ViewerClick
  removeViewerClick = ViewerClick(viewer, (lon, lat) => {
    pushLog(`空白点击 -> ViewerClick: (${lon.toFixed(4)}, ${lat.toFixed(4)})`);
  });

  addMarker();
  addFiveMarkers();
});

function addMarker() {
  if (!viewer) return;

  markerSeq += 1;
  const name = `${markerConfig.value.labelText || '标点'}-${markerSeq}`;
  const lon = markerConfig.value.lon + (markerSeq % 5) * 0.01;
  const lat = markerConfig.value.lat + Math.floor(markerSeq / 5) * 0.01;
  const data = { name, type: 'ripple-marker' };

  const instance = RippleMarker(viewer, {
    lon,
    lat,
    height: 0,
    color: 'rgba(0,212,255,0.85)',
    maxRadius: 1200,
    duration: 1500,
    loops: Infinity,
    pyramidHeight: 200,
    baseRadius: 80,
    floatEnabled: true,
    surfaceHeight: 20,
    id: `ripple-marker-${markerSeq}`,
    data,
    label: {
      text: name,
      font: '16px sans-serif',
      fillColor: '#ffffff',
      backgroundColor: 'rgba(0, 0, 0, 0.8)',
      backgroundBorderColor: '#00d4ff',
      backgroundCornerRadius: 8,
      backgroundPadding: { x: 10, y: 5 },
      heightOffset: 40,
      pixelOffset: { x: 0, y: -20 },
    },
    heightResponsive: {
      enabled: true,
      referenceHeight: 5000,
      fadeRange: 2000,
      updateInterval: 100,
      nearShrinkMultiple: 20,
    },
    onClick: (clickedData) => {
      pushLog(`点击标点 -> ${clickedData.name}`);
    },
  });

  markers.value.push({ key: markerSeq, name, visible: true, instance });
}

function addFiveMarkers() {
  if (!viewer) return;
  for (let i = 0; i < 5; i += 1) {
    addMarker();
  }
  pushLog(`已添加 5 个标点，当前共 ${markers.value.length} 个`);
}

function toggleMarker(item: MarkerItem) {
  item.visible = !item.visible;
  if (item.visible) {
    item.instance.show();
  } else {
    item.instance.hide();
  }
  pushLog(`${item.name} -> ${item.visible ? '显示' : '隐藏'}`);
}

function removeMarker(item: MarkerItem) {
  item.instance.remove();
  const index = markers.value.findIndex((m) => m.key === item.key);
  if (index !== -1) markers.value.splice(index, 1);
  pushLog(`移除 ${item.name}，剩余 ${markers.value.length} 个`);
}

function removeAllMarkers() {
  markers.value.forEach((item) => item.instance.remove());
  markers.value = [];
  pushLog('已移除全部标点，点击空白处应触发 ViewerClick');
}

function clearLogs() {
  clickLogs.value = [];
}

onBeforeUnmount(() => {
  markers.value.forEach((item) => item.instance.remove());
  markers.value = [];
  if (removeViewerClick) {
    removeViewerClick();
    removeViewerClick = null;
  }
  if (viewer) {
    viewer.destroy();
    viewer = null;
  }
});
</script>

<style scoped>
.viewer-container {
  width: 100%;
  height: 100vh;
  position: relative;
}

.control-panel {
  position: absolute;
  top: 20px;
  right: 20px;
  width: 320px;
  background: rgba(42, 42, 42, 0.9);
  color: white;
  border-radius: 8px;
  padding: 16px;
  font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
  backdrop-filter: blur(10px);
  z-index: 1000;
  max-height: 85vh;
  overflow-y: auto;
}

.panel-header h3 {
  margin: 0 0 16px 0;
  color: #00d4ff;
  font-size: 18px;
  text-align: center;
}

.panel-section {
  margin-bottom: 20px;
  padding-bottom: 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}

.panel-section:last-child {
  border-bottom: none;
}

.panel-section h4 {
  margin: 0 0 12px 0;
  color: #ffffff;
  font-size: 14px;
  font-weight: 600;
}

.form-group {
  margin-bottom: 12px;
}

.form-group label {
  display: block;
  margin-bottom: 4px;
  font-size: 12px;
  color: #cccccc;
}

.form-group input {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.1);
  color: white;
  font-size: 12px;
  box-sizing: border-box;
}

.form-group input:focus {
  outline: none;
  border-color: #00d4ff;
  box-shadow: 0 0 0 2px rgba(0, 212, 255, 0.2);
}

.button-group {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}

button {
  padding: 8px 12px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  font-weight: 500;
  transition: all 0.2s ease;
  flex: 1;
}

.btn-mini {
  flex: none;
  padding: 4px 8px;
  font-size: 11px;
}

.btn-primary {
  background: #00d4ff;
  color: #000;
}

.btn-primary:hover {
  background: #00b8e6;
}

.btn-danger {
  background: #dc3545;
  color: white;
}

.btn-danger:hover {
  background: #c82333;
}

.btn-secondary {
  background: #6c757d;
  color: white;
}

.btn-secondary:hover {
  background: #5a6268;
}

.marker-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.marker-name {
  flex: 1;
  font-size: 12px;
  color: #00ff88;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.marker-name.hidden {
  color: #888;
  text-decoration: line-through;
}

.empty-tip {
  font-size: 11px;
  color: #888;
}

.log-container {
  background: rgba(0, 0, 0, 0.3);
  border-radius: 4px;
  padding: 8px;
  margin-bottom: 8px;
  max-height: 160px;
  overflow-y: auto;
}

.log-item {
  font-size: 11px;
  color: #00ff88;
  margin-bottom: 4px;
  padding: 2px 4px;
  background: rgba(0, 255, 136, 0.1);
  border-radius: 2px;
}

.log-item:last-child {
  margin-bottom: 0;
}
</style>
