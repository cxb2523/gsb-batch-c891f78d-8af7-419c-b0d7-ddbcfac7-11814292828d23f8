const CONFIG = {
  STORAGE_KEYS: {
    RECENT: "recentVideos",
    WATCH_TIME: "watchTime",
    VOLUME: "volume",
    MUTED: "muted",
  },

  LIMITS: {
    RECENT_SIZE: 30,
    SKIP_THRESHOLD: 60,
    TITLE_MAX_LENGTH: 24,
    RECENT_TITLE_RATIO: 11,
    COMPLETED_PERCENT: 97,
    VOLUME_STEP: 0.1,
    // 恢复窗口上限：源迟迟未就绪（慢源/时长待定）时等到此上限再降级，
    // 避免过早收尾导致无法按记录恢复。
    RESTORE_POLL_TIMEOUT_MS: 10000,
    // 源已就绪后等待 seekable 范围出现的宽限；仍无范围则视为不可 seek（如直播流）。
    RESTORE_SEEKABLE_GRACE_MS: 1500,
    RESTORE_START_TOLERANCE_SECONDS: 1.0,
    RESTORE_SETTLED_TOLERANCE_SECONDS: 0.5,
  },

  FILES: {
    EXPORT_DEFAULT_NAME: "neovid-recent.json",
    EXPORT_TYPE: "application/json"
  },

  MESSAGES: {
    CONFIRM_REMOVE: "Are you sure you want to remove this video?",
    CONFIRM_REMOVE_ALL: "Are you sure you want to remove all videos? This action cannot be undone.",
    CONFIRM_RESET_WATCH_TIME: "Reset total watch time?",
    EXPORT_EMPTY: "No recent data to export.",
    IMPORT_CONFIRM: "Importing will REPLACE current recent data.\nThis action is NOT reversible.\n\nContinue?",
    IMPORT_SUCCESS: "Recent data imported successfully.",
    IMPORT_ERROR: "Invalid recent data file.",
    WATCH_LATER_ADDED: "Video added to list.",
    SELECT_VIDEO: "Please enter a video URL.",
    SELECT_LOCAL_VIDEO: "Please select a local video file.",
    RESELECT_LOCAL_VIDEO: "Please reselect the local video.",
    RESELECT_LOCAL_SUBTITLE: "Please reselect the local subtitle.",
    UPDATE_AVAILABLE: "A new version is available. Reload now?"
  },

};


const DOM = {
  form: document.getElementById("video-form"),
  videoUrl: document.getElementById("video-url"),
  videoFile: document.getElementById("video-file"),
  videoLoadSelect: document.getElementById("video-load-type"),
  watchLaterButton: document.getElementById("watch-later-button"),
  resumeButton: document.getElementById("resume-button"),
  downloadVideoButton: document.getElementById("download-video-button"),
  downloadSubtitleButton: document.getElementById("download-subtitle-button"),
  skipButton: document.getElementById("skip-button"),
  exportButton: document.getElementById("export-button"),
  importButton: document.getElementById("import-button"),
  installButton: document.getElementById("install-button"),
  closeInstallButton: document.getElementById("close-install"),
  installBanner: document.getElementById("install-banner"),
  recentFile: document.getElementById("recent-file"),
  removeAllButton: document.getElementById("remove-all-button"),
  recentNotice: document.getElementById("recent-notice"),
  subtitleUrl: document.getElementById("subtitle-url"),
  subtitleFile: document.getElementById("subtitle-file"),
  subtitleLoadSelect: document.getElementById("subtitle-load-type"),
  player: document.getElementById("video-player"),
  recentItems: document.getElementById("recent-items"),
  watchTime: document.getElementById("watch-time"),
  resetWatchTimeButton: document.getElementById("reset-watch-time-button"),
}

function createTag(className, icon) {
  const tag = document.createElement("span");
  tag.className = className;
  tag.innerHTML = icon;
  return tag;
}

function showAlert(text, options = {}) {
  return Swal.fire({
    icon: options.icon || "info",
    text,
    confirmButtonText: options.confirmText || "OK",
  });
}

function showConfirm(text, options = {}) {
  return Swal.fire({
    icon: options.icon || "warning",
    text,
    showCancelButton: true,
    confirmButtonText: options.confirmText || "OK",
    cancelButtonText: options.cancelText || "Cancel"
  });
}

function showPrompt(title, defaultValue = "", options = {}) {
  return Swal.fire({
    title,
    input: "text",
    inputValue: defaultValue,
    showCancelButton: true,
    confirmButtonText: options.confirmText || "OK",
    cancelButtonText: options.cancelText || "Cancel"
  });
}

function getRecent() {
  return JSON.parse(localStorage.getItem(CONFIG.STORAGE_KEYS.RECENT) || "[]");
}

function setRecent(data) {
  localStorage.setItem(CONFIG.STORAGE_KEYS.RECENT, JSON.stringify(data));
}

function getWatchTime() {
  return parseInt(localStorage.getItem(CONFIG.STORAGE_KEYS.WATCH_TIME) || "0", 10);
}

function setWatchTime(value) {
  localStorage.setItem(CONFIG.STORAGE_KEYS.WATCH_TIME, value);
}

function getVolume() {
  const volume = parseFloat(
    localStorage.getItem(CONFIG.STORAGE_KEYS.VOLUME)
  );

  if (!Number.isFinite(volume)) {
    return 1;
  }

  return Math.max(0, Math.min(1, volume));
}

function setVolume(value) {
  const volume = Number(value);

  if (!Number.isFinite(volume)) {
    return;
  }

  localStorage.setItem(CONFIG.STORAGE_KEYS.VOLUME, Math.max(0, Math.min(1, volume)));
}

function getMuted() {
  return localStorage.getItem(CONFIG.STORAGE_KEYS.MUTED) === "true";
}

function setMuted(value) {
  localStorage.setItem(CONFIG.STORAGE_KEYS.MUTED, Boolean(value));
}

function restoreAudioSettings() {
  DOM.player.volume = getVolume();
  DOM.player.muted = getMuted();
}

const state = {
  currentVideo: null,
  currentVideoType: "url",
  currentSubtitle: "",
  currentSubtitleType: "url",
  currentTitle: "",
  videoLastTime: null,
  totalWatchTime: getWatchTime(),
  accumulatedWatchTime: 0,
  expectedSrc: "",
  progressRestored: false,
  restoreSettled: false,
  restoreTarget: null,
  restoreSeekIssued: false,
  currentLoadId: 0,
  restoreCleanup: null,
  restoreTimer: null,
  restoreDeadline: null,
  restoreReadyAt: null
}

function formatTime(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return (
    String(hours).padStart(2, "0") + ":" +
    String(minutes).padStart(2, "0") + ":" +
    String(seconds).padStart(2, "0")
  );
}

function downloadFile(src) {
  const a = document.createElement("a");
  a.href = src;
  a.target = "_blank";
  a.rel = "noopener";
  a.click();
}

function updateDownloadButtons() {
  if (!state.currentVideo || state.currentVideoType === "local") {
    DOM.downloadVideoButton.disabled = true;
  } else {
    DOM.downloadVideoButton.disabled = false;
  }

  if (!state.currentSubtitle || state.currentSubtitleType === "local") {
    DOM.downloadSubtitleButton.disabled = true;
  } else {
    DOM.downloadSubtitleButton.disabled = false;
  }
}

function updateResumeButton() {
  DOM.resumeButton.disabled = getRecent().length === 0;
}

function updateWatchTime() {
  const videoCurrentTime = DOM.player.currentTime;
  if (state.videoLastTime !== null) {
    const diff = videoCurrentTime - state.videoLastTime;
    if (diff > 0 && diff < 5) {
      state.accumulatedWatchTime += diff;
      while (state.accumulatedWatchTime >= 1) {
        state.totalWatchTime += 1;
        state.accumulatedWatchTime -= 1;
        setWatchTime(state.totalWatchTime);
        DOM.watchTime.textContent = formatTime(state.totalWatchTime);
        
      }
    }
  }
  state.videoLastTime = videoCurrentTime;
}

function handleSkipButton() {
  if (DOM.player.duration && DOM.player.currentTime) {
    const remaining = DOM.player.duration - DOM.player.currentTime;
    if (DOM.player.duration > 3 * CONFIG.LIMITS.SKIP_THRESHOLD && remaining <= CONFIG.LIMITS.SKIP_THRESHOLD && !DOM.player.ended) {
      DOM.skipButton.style.display = "block";
    } else {
      DOM.skipButton.style.display = "none";
    }
  }   
}

function getProgressBackground(progress) {
  const p = Math.max(0, Math.min(progress, 100));
  return  `linear-gradient(to right, #c3fcc3, #41fc41) 0 0 / ${p}% 100% no-repeat`;
}

function loadFromQuery() {
  const params = new URLSearchParams(window.location.search);
  const videoUrlQuery = params.get("video");
  const subtitleUrlQuery = params.get("subtitle");
  if (videoUrlQuery) {
    DOM.videoUrl.value = videoUrlQuery;
  }
  if (subtitleUrlQuery) {
    DOM.subtitleUrl.value = subtitleUrlQuery;
  }
}

function truncateTitle(title, maxLength = CONFIG.LIMITS.TITLE_MAX_LENGTH) {
  if (!title) return "";
  return title.length > maxLength ? title.slice(0, maxLength - 3) + "..." : title;
}

function getProgressPercent() {
  const duration = DOM.player.duration;
  if (!state.currentVideo || !Number.isFinite(duration) || duration <= 0) {
    return null;
  }

  return Math.min(100, Math.round((DOM.player.currentTime / duration) * 100));
}

function writeCurrentProgress() {
  // 该视频尚未完成进度恢复、且位置仍在起点附近时不要写回，
  // 避免快速切换把已保存的进度覆盖为 0。
  if (!state.progressRestored &&
      DOM.player.currentTime < CONFIG.LIMITS.RESTORE_START_TOLERANCE_SECONDS) {
    return;
  }
  const percent = getProgressPercent();
  if (percent === null) return;

  let recent = getRecent();
  const idx = recent.findIndex(item => item.video === state.currentVideo);
  if (idx === -1) return;

  recent[idx].progress = percent;
  setRecent(recent);
  renderRecent();
}

function releaseMediaSource(src, type) {
  if (src && type === "local") {
    URL.revokeObjectURL(src);
  }
}

function resetPlayerState() {
  clearRestoreWatcher();
  DOM.player.pause();
  // 源以 <source> 子元素形式存在，清空子元素并 load() 才会真正卸载旧媒体。
  DOM.player.innerHTML = "";
  DOM.player.load();

  revokeCurrentMedia();

  state.currentVideo = null;
  state.currentVideoType = "url";
  state.currentSubtitle = "";
  state.currentSubtitleType = "url";
  state.currentTitle = "";
  state.videoLastTime = null;
  state.expectedSrc = "";
  state.progressRestored = false;
  state.restoreSettled = false;
  state.restoreTarget = null;
  state.restoreSeekIssued = false;
}

function playVideo(video, subtitle = "", title = null, videoType = "url", subtitleType = "url") {
  // 先把当前视频的观看百分比写回最近列表，再释放旧播放器状态。
  writeCurrentProgress();
  resetPlayerState();

  const sourceElement = document.createElement("source");
  sourceElement.src = video;
  DOM.player.appendChild(sourceElement);

  if(subtitle) {
    const track = document.createElement("track");
    track.src = subtitle;
    track.kind = "subtitles";
    track.srclang = "en";
    track.label = "English";
    track.default = true;
    DOM.player.appendChild(track);
    DOM.player.textTracks[0].mode = "showing";
  }

  state.currentVideo = video;
  state.currentVideoType = videoType;
  state.currentTitle = title || (videoType==="url"? video.split("/").pop(): title);
  state.currentSubtitle = subtitle;
  state.currentSubtitleType = subtitleType;
  state.expectedSrc = video;
  state.progressRestored = false;
  state.currentLoadId += 1;
  const loadId = state.currentLoadId;
  updateDownloadButtons();

  // 每次换源都安装一套独立、绑定本次令牌的恢复流程。
  // 较早请求的回调即使晚到，也会因令牌不匹配被忽略。
  watchForMetadata(loadId);

  DOM.player.load();
  DOM.player.play().catch(() => {});
}

function clearRestoreWatcher() {
  if (state.restoreCleanup) {
    state.restoreCleanup();
    state.restoreCleanup = null;
  }
  if (state.restoreTimer !== null) {
    clearTimeout(state.restoreTimer);
    state.restoreTimer = null;
  }
  state.restoreDeadline = null;
  state.restoreReadyAt = null;
}

function settleRestore() {
  state.progressRestored = true;
  state.restoreSettled = true;
  clearRestoreWatcher();
}

function watchForMetadata(loadId) {
  clearRestoreWatcher();
  state.restoreSettled = false;
  state.restoreTarget = null;
  state.restoreSeekIssued = false;

  const onMediaUpdate = () => {
    if (loadId !== state.currentLoadId || state.restoreSettled) return;
    // seek 落地后位置已是目标值，立即收尾。
    if (state.restoreSeekIssued &&
        Math.abs(DOM.player.currentTime - state.restoreTarget) < CONFIG.LIMITS.RESTORE_SETTLED_TOLERANCE_SECONDS) {
      settleRestore();
      return;
    }
    scheduleSeekRetry(loadId);
  };

  const events = ["loadedmetadata", "durationchange", "loadeddata", "canplay", "progress", "seeked"];
  state.restoreCleanup = () => {
    events.forEach((name) => DOM.player.removeEventListener(name, onMediaUpdate));
  };
  events.forEach((name) => DOM.player.addEventListener(name, onMediaUpdate));

  // 清空旧源时浏览器会同步派发 emptied，随后新源的元数据可能已经就绪，
  // 事件订阅晚于状态就绪时用轮询兜底，避免错过一次性事件。
  scheduleSeekRetry(loadId);
}

function scheduleSeekRetry(loadId) {
  if (state.restoreTimer !== null || state.restoreSettled) return;
  const now = Date.now();
  if (state.restoreDeadline === null) {
    state.restoreDeadline = now + CONFIG.LIMITS.RESTORE_POLL_TIMEOUT_MS;
  }
  const deadline = state.restoreDeadline;
  if (state.restoreReadyAt === null && isCurrentSourceReady()) {
    state.restoreReadyAt = now;
  }
  state.restoreTimer = setTimeout(function poll() {
    state.restoreTimer = null;
    if (loadId !== state.currentLoadId || state.restoreSettled) return;

    if (canSeekToSavedPosition()) {
      applySavedPosition(loadId);
      // 已发出 seek 且位置到位即收尾；否则在剩余窗口内等待 seeked。
      if (state.restoreSettled) return;
    }

    if (state.restoreReadyAt === null && isCurrentSourceReady()) {
      state.restoreReadyAt = Date.now();
    }

    // 源已就绪、但等待 seekable 范围的宽限已过：视为不可 seek（如直播流）收尾。
    if (state.restoreReadyAt !== null &&
        Date.now() - state.restoreReadyAt >= CONFIG.LIMITS.RESTORE_SEEKABLE_GRACE_MS) {
      settleRestore();
      return;
    }

    if (Date.now() < deadline) {
      // 源可能还没就绪（慢速/大文件/时长待定），或 seek 尚未稳定，继续等到超时。
      state.restoreTimer = setTimeout(poll, 50);
      return;
    }
    // 硬超时：元数据/时长迟迟未就绪也必须收尾并允许进度写回，
    // 否则该视频整个会话都不会再记录进度。
    settleRestore();
  }, 0);
}

function applySavedPosition(loadId) {
  if (loadId !== state.currentLoadId) return;
  const duration = DOM.player.duration;
  // 时长未知（如 MediaRecorder 生成的 Infinity 时长）时无法按百分比定位，
  // 等 durationchange 提供真实时长；轮询超时后会收尾并允许进度写回。
  if (!Number.isFinite(duration) || duration <= 0) return;

  // 目标只在本次加载内解析一次，避免中途进度写回改变目标。
  if (state.restoreTarget === null) {
    const recent = getRecent();
    const idx = recent.findIndex(item => item.video === state.currentVideo);
    if (idx === -1) {
      settleRestore();
      return;
    }
    // 按视频自己的记录恢复；100% 保持为片尾，不擅自缩减。
    state.restoreTarget = Math.min(
      (recent[idx].progress / 100) * duration,
      duration
    );
    // 解析目标后即允许进度写回，恢复正常播放期间的进度记录。
    state.progressRestored = true;
  }

  // seek 只发一次：重复下发会覆盖用户在恢复期间的手动拖动。
  if (state.restoreSeekIssued) return;

  const target = state.restoreTarget;
  const position = DOM.player.currentTime;
  if (Math.abs(position - target) < CONFIG.LIMITS.RESTORE_SETTLED_TOLERANCE_SECONDS) {
    settleRestore();
    return;
  }
  // 位置已明显离开起点（视频已播放或被用户手动拖动），以当前位置为准，
  // 不要把播放位置回拉，避免覆盖用户操作。代价是极慢的源在恢复窗口内
  // 自动播放超过该阈值时不再精确定位，属可接受的降级。
  if (position > CONFIG.LIMITS.RESTORE_START_TOLERANCE_SECONDS) {
    settleRestore();
    return;
  }
  state.restoreSeekIssued = true;
  DOM.player.currentTime = target;
}

function resolveMediaUrl(src) {
  try {
    return new URL(src, window.location.href).href;
  } catch {
    return src;
  }
}

function isCurrentSourceReady() {
  const player = DOM.player;
  // 校验播放器实际加载的源就是本次目标源，排除上一个视频的残留元数据。
  if (!state.expectedSrc || !player.currentSrc) return false;
  if (player.currentSrc !== resolveMediaUrl(state.expectedSrc)) return false;
  if (player.readyState < HTMLMediaElement.HAVE_METADATA) return false;
  if (!Number.isFinite(player.duration) || player.duration <= 0) return false;
  return true;
}

function canSeekToSavedPosition() {
  if (!isCurrentSourceReady()) return false;
  const seekable = DOM.player.seekable;
  // seekable 范围可能短暂为空，也可能是直播流这类确实无法 seek 的源。
  // 只有出现包含 0 的范围才认为可以精确定位。
  if (seekable.length === 0) return false;
  return seekable.start(0) === 0;
}


function saveRecent(title, video, videoType, subtitle="", subtitleType="url") {
  let recent = getRecent();
  let progress = 0;
  // 按视频地址定位条目，避免同名不同地址互相覆盖。
  const idx = recent.findIndex(item => item.video===video);
  if(idx!==-1) {
    progress = recent[idx].progress;
  }

  recent = recent.filter(item => item.video!==video);

  recent.unshift({title, video, videoType, subtitle, subtitleType, progress});
  if(recent.length>CONFIG.LIMITS.RECENT_SIZE) recent = recent.slice(0,CONFIG.LIMITS.RECENT_SIZE);

  setRecent(recent);
  renderRecent();
}

function removeRecent(video) {
  showConfirm(CONFIG.MESSAGES.CONFIRM_REMOVE, {
    confirmText: "Remove"
  }).then((result) => {
      if (result.isConfirmed) {
        let recent = getRecent();
        recent = recent.filter(item => item.video!==video);
        setRecent(recent);
        renderRecent();
      }
    });
}

function removeAllVideos() {
  showConfirm(CONFIG.MESSAGES.CONFIRM_REMOVE_ALL)
  .then(result => {
    if (result.isConfirmed) {
      setRecent([]);
      renderRecent();
    }
  });
}

function updateProgress() {
  // 元数据恢复完成前不要写进度，否则会把已保存的进度覆盖为 0。
  if (!state.progressRestored) return;
  const percent = getProgressPercent();
  if (percent === null) return;
  let recent = getRecent();
  const idx = recent.findIndex(item => item.video===state.currentVideo);
  if(idx!==-1) {
    recent[idx].progress = percent;
    setRecent(recent);
    renderRecent();
  }
}

function createRecentItem(item, maxLimit) {
  const li = document.createElement("li");
  const spanTitle = document.createElement("span");
  const spanRemove = document.createElement("span");
  li.style.background = getProgressBackground(item.progress);
  spanTitle.textContent = truncateTitle(item.title, maxLimit);
  spanTitle.className = "recent-title";
  spanRemove.innerHTML = '<i class="fa-solid fa-trash"></i>';
  spanRemove.className = "recent-remove";
  if(item.videoType==="url") {
    spanTitle.appendChild(createTag("url-tag", '<i class="fa-solid fa-globe"></i>'));
  }
  if(item.videoType==="local") {
    spanTitle.appendChild(createTag("local-tag", '<i class="fa-solid fa-hard-drive"></i>'));
  }
  if(item.subtitle && item.subtitleType==="local") {
    spanTitle.appendChild(createTag("local-tag", '<i class="fa-regular fa-file-lines"></i>'));
  }
  if(item.subtitle && item.subtitleType==="url") {
    spanTitle.appendChild(createTag("url-tag", '<i class="fa-solid fa-closed-captioning"></i>'));
  }
  const spanProgress = document.createElement("span");
  spanProgress.className="recent-progress";
  spanProgress.textContent = `${item.progress||0}%`;

  if(item.progress>=CONFIG.LIMITS.COMPLETED_PERCENT) {
    spanProgress.innerHTML = '<i class="fa-solid fa-check"></i>';
  }

  li.appendChild(spanRemove);
  li.appendChild(spanTitle);
  li.appendChild(spanProgress);

  return { li, spanTitle, spanRemove };
}

function attachRecentEvents(item, spanTitle, spanRemove) {
  spanRemove.addEventListener("click", () => {
    removeRecent(item.video);
  });

  spanTitle.addEventListener("click", () => {
    let isDataLoaded = false;
    if(item.videoType==="url"){
      DOM.videoUrl.value = item.video;
      isDataLoaded = true;
    }
    else{
      DOM.videoUrl.value = "";
      showAlert(CONFIG.MESSAGES.RESELECT_LOCAL_VIDEO, {icon: "info"});
    }
    if (item.subtitle) {
      if (item.subtitleType==="url") {
        DOM.subtitleUrl.value = item.subtitle;
        isDataLoaded = true;   
      }
      else{
        DOM.subtitleUrl.value = "";
        showAlert(CONFIG.MESSAGES.RESELECT_LOCAL_SUBTITLE, {icon: "info"});
      }
    }
    if (isDataLoaded) {
      DOM.form.scrollIntoView({"behavior": "smooth"});
    }
  });
}


function renderRecent() {
  const recent = getRecent();
  DOM.recentItems.innerHTML="";
  let maxLimit = DOM.recentItems.offsetWidth  / CONFIG.LIMITS.RECENT_TITLE_RATIO;
  recent.forEach(item => {
    const { li, spanTitle, spanRemove } = createRecentItem(item, maxLimit);
    attachRecentEvents(item, spanTitle, spanRemove);
    DOM.recentItems.appendChild(li);
  });

  DOM.exportButton.style.display = recent.length ? "inline-block" : "none";
  DOM.recentNotice.style.display = recent.length ? "block" : "none";
  DOM.removeAllButton.style.display = recent.length ? "inline-block" : "none";
  updateResumeButton()
}

function getFormData() {
  let videoSrc = "", videoTitle = "", videoType = DOM.videoLoadSelect.value;
  if(videoType==="url") {
    const url = DOM.videoUrl.value.trim();
    if(!url) {
      showAlert(CONFIG.MESSAGES.SELECT_VIDEO, {icon: "warning"});
      return;
    }
    videoSrc = url;
    videoTitle = url.split("/").pop();
  } else {
    const file = DOM.videoFile.files[0];
    if(!file) {
      showAlert(CONFIG.MESSAGES.SELECT_LOCAL_VIDEO, {icon: "warning"});
      return;
    }
    videoSrc = URL.createObjectURL(file);
    videoTitle = file.name;
  }


  let subtitleSrc = "", subtitleType = DOM.subtitleLoadSelect.value;
  if(subtitleType==="url") {
    subtitleSrc = DOM.subtitleUrl.value.trim();
  } else {
    const subtitleFile = DOM.subtitleFile.files[0];
    if(subtitleFile) subtitleSrc = URL.createObjectURL(subtitleFile);
  }
  return {
    videoSrc,
    videoTitle,
    videoType,
    subtitleSrc,
    subtitleType
  };
}

function revokeCurrentMedia() {
  releaseMediaSource(state.currentVideo, state.currentVideoType);
  releaseMediaSource(state.currentSubtitle, state.currentSubtitleType);
}



DOM.videoLoadSelect.addEventListener("change", () => {
  const isLocal = DOM.videoLoadSelect.value === "local";
  DOM.videoUrl.style.display = isLocal ? "none" : "block";
  DOM.videoFile.style.display = isLocal ? "block" : "none";
});

DOM.subtitleLoadSelect.addEventListener("change", () => {
  const isLocal = DOM.subtitleLoadSelect.value === "local";
  DOM.subtitleUrl.style.display = isLocal ? "none" : "block";
  DOM.subtitleFile.style.display = isLocal ? "block" : "none";
});


DOM.form.addEventListener("submit", function(e) {
  e.preventDefault();
  const data = getFormData();
  if (!data) return;
  playVideo(data.videoSrc, data.subtitleSrc, data.videoTitle, data.videoType, data.subtitleType);
  saveRecent(data.videoTitle, data.videoSrc, data.videoType, data.subtitleSrc, data.subtitleType);
});

DOM.watchLaterButton.addEventListener("click", () => {
  const data = getFormData();
  if (!data) return;
  saveRecent(
    data.videoTitle,
    data.videoSrc,
    data.videoType,
    data.subtitleSrc,
    data.subtitleType
  );
  // 本地文件只为生成条目地址而创建了临时地址，条目无法跨会话复用，立即释放避免泄漏。
  releaseMediaSource(data.videoSrc, data.videoType);
  releaseMediaSource(data.subtitleSrc, data.subtitleType);
  showAlert(CONFIG.MESSAGES.WATCH_LATER_ADDED, {icon: "success"});
});

DOM.player.addEventListener("timeupdate", () => {
  updateProgress();
  updateWatchTime();
  handleSkipButton();
});
window.addEventListener("DOMContentLoaded", () => {
  DOM.watchTime.textContent = formatTime(state.totalWatchTime);
  loadFromQuery();
  renderRecent();
  updateDownloadButtons();
  updateResumeButton();
  restoreAudioSettings();
});
DOM.player.addEventListener("ended", () => {
  DOM.skipButton.style.display = "none";
});
DOM.player.addEventListener("volumechange", () => {
  setVolume(DOM.player.volume);
  setMuted(DOM.player.muted);
});
DOM.skipButton.addEventListener("click", () => {
  DOM.player.currentTime = Math.max(DOM.player.duration - 0.1, 0);
  DOM.skipButton.style.display = "none";
});
DOM.exportButton.addEventListener("click", () => {
  const data = getRecent();
  if (!data) {
    showAlert(CONFIG.MESSAGES.EXPORT_EMPTY, {icon: "info"});
    return;
  }
  showPrompt(
    "File Name",
    CONFIG.FILES.EXPORT_DEFAULT_NAME,
    {
      confirmText: "Export"
    }
  ).then((result) => {

    if (!result.isConfirmed) return;

    let fileName = (result.value || CONFIG.FILES.EXPORT_DEFAULT_NAME)
    .trim()
    .replaceAll(" ", "-");
  
  if (!fileName) {
    fileName = CONFIG.FILES.EXPORT_DEFAULT_NAME;
  }
  const blob = new Blob([JSON.stringify(data)], { type: CONFIG.FILES.EXPORT_TYPE });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(a.href);
  });
});

DOM.importButton.addEventListener("click", () => {
  let recent = getRecent();
  if (recent.length > 0) {
    showConfirm(CONFIG.MESSAGES.IMPORT_CONFIRM, {
      confirmText: "Import"
      }).then((result) => {
        if (result.isConfirmed) {
          DOM.recentFile.click();
        }
      });
  }
  else {
    DOM.recentFile.click();
  }
  
});
DOM.recentFile.addEventListener("change", () => {
  const file = DOM.recentFile.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(reader.result);
      if (!Array.isArray(parsed)) throw new Error();
      const isValid = parsed.every(item =>
        item &&
        typeof item === "object" &&
        typeof item.title === "string" &&
        typeof item.video === "string" &&
        (item.videoType === "url" || item.videoType === "local") &&
        (item.subtitle === "" || typeof item.subtitle === "string") &&
        (item.subtitleType === "url" || item.subtitleType === "local") &&
        typeof item.progress === "number" &&
        item.progress >= 0 &&
        item.progress <= 100
      );
      if (!isValid) throw new Error();
      setRecent(parsed);
      renderRecent();
      showAlert(CONFIG.MESSAGES.IMPORT_SUCCESS, {icon: "success"});
    } catch {
      showAlert(CONFIG.MESSAGES.IMPORT_ERROR, {icon: "error"});
    }
    DOM.recentFile.value = "";
  };
  reader.readAsText(file);
});
window.addEventListener("resize", () => {
  renderRecent();
});

function showUpdateAlert(registration) {
  if (!registration.waiting) return;
  showConfirm(CONFIG.MESSAGES.UPDATE_AVAILABLE, {
    icon: "info",
    confirmText: "Reload"
  }).then((result) => {
    if (result.isConfirmed) {
      registration.waiting.postMessage({ type: "SKIP_WAITING" });
    }
  });
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", async () => {
    const reg = await navigator.serviceWorker.register("service-worker.js");

    if (reg.waiting) {
      showUpdateAlert(reg);
    }

    reg.addEventListener("updatefound", () => {
      const sw = reg.installing;
      if (!sw) return;
      sw.addEventListener("statechange", () => {
        if (sw.state === "installed" && navigator.serviceWorker.controller && reg.waiting) {
          showUpdateAlert(reg);
        }
      });
    });

    if (navigator.serviceWorker.controller) {
        let refreshing = false;
        navigator.serviceWorker.addEventListener("controllerchange", () => {
            if (!refreshing) {
                refreshing = true;
                window.location.reload();
            }
        });
    }
  });
}


let deferredPrompt = null;
let isInstalled = false;



window.addEventListener("appinstalled", () => {
  isInstalled = true;
  deferredPrompt = null;
  DOM.installBanner.style.display = "none";
});

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();

  deferredPrompt = event;

  if (!isInstalled) {
    DOM.installBanner.style.display = "block";
  }
});

DOM.installButton.addEventListener("click", async () => {
  if (!deferredPrompt) return;

  deferredPrompt.prompt();

  const { outcome } = await deferredPrompt.userChoice;

  deferredPrompt = null;
  DOM.installBanner.style.display = "none";
});

DOM.closeInstallButton.addEventListener("click", () => {
  DOM.installBanner.style.display = "none";
});

DOM.downloadVideoButton.addEventListener("click", () => {
  if (!state.currentVideo || state.currentVideoType !== "url") return;
  downloadFile(state.currentVideo);
});

DOM.downloadSubtitleButton.addEventListener("click", () => {
  if (!state.currentSubtitle || state.currentSubtitleType !== "url") return;
  downloadFile(state.currentSubtitle);
});

DOM.removeAllButton.addEventListener("click", removeAllVideos);

DOM.resumeButton.addEventListener("click", () => {
  const recent = getRecent();
  if (!recent.length) {
    return;
  }
  const item = recent[0];
  if (item.videoType !== "url") {
    showAlert(CONFIG.MESSAGES.RESELECT_LOCAL_VIDEO, {icon: "info"});
    return;
  }
  DOM.videoUrl.value = item.video;
  DOM.subtitleUrl.value = item.subtitle || "";
  DOM.form.requestSubmit();
});

DOM.resetWatchTimeButton.addEventListener("click", () => {
  showConfirm(CONFIG.MESSAGES.CONFIRM_RESET_WATCH_TIME)
  .then(result => {
    if (!result.isConfirmed) return;
    state.totalWatchTime = 0;
    state.accumulatedWatchTime = 0;
    setWatchTime(0);
    DOM.watchTime.textContent = formatTime(0);
  });
});

document.addEventListener("keydown", (event) => {
  if (event.target.tagName === "INPUT" ||
      event.target.tagName === "SELECT") {
    return;
  }

  switch(event.code){
    case "Space":
      event.preventDefault();
      if (DOM.player.paused) {
        DOM.player.play();
      } else {
        DOM.player.pause();
      }
      break;

    case "ArrowLeft":
      DOM.player.currentTime =
        Math.max(0, DOM.player.currentTime - 10);
      break;

    case "ArrowRight":
      DOM.player.currentTime =
        Math.min(
          DOM.player.duration,
          DOM.player.currentTime + 10
        );
      break;
    
    case "ArrowUp":
      event.preventDefault();
      DOM.player.muted = false;
      DOM.player.volume = Math.min(1, DOM.player.volume + CONFIG.LIMITS.VOLUME_STEP);
      break;

    case "ArrowDown":
      event.preventDefault();
      DOM.player.muted = false;
      DOM.player.volume = Math.max(0, DOM.player.volume - CONFIG.LIMITS.VOLUME_STEP);
      break;
    
    case "KeyM":
      DOM.player.muted = !DOM.player.muted;
      break;
    
    case "KeyF":
      if (!document.fullscreenElement) {
        DOM.player.requestFullscreen?.();
      } else {
        document.exitFullscreen?.();
      }
      break;
    
    case "KeyP":
      if (document.pictureInPictureEnabled && !DOM.player.disablePictureInPicture) {
        if (document.pictureInPictureElement) {
          document.exitPictureInPicture().catch(() => {});
        } else {
          DOM.player.requestPictureInPicture().catch(() => {});
        }
      }
      break;

    case "End":
      event.preventDefault();
      if (DOM.player.duration) {
        DOM.player.currentTime = DOM.player.duration;
      }
      break;
  }
});
