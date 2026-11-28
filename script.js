let filesSelected = { media: false, audio: false, video: false, srt: false };

class SubtitleParser {
    static parseSRT(srtContent) {
        const subtitles = [];
        const normalized = String(srtContent || "")
            .replace(/^﻿/, "")
            .trim()
            .replace(/\r/g, "");
        if (!normalized) return subtitles;

        const segments = normalized.split("\n\n");

        for (const segment of segments) {
            const lines = segment.split("\n");
            if (lines.length < 3) continue;

            // The timing line is normally the second line, but tolerate
            // files that omit the numeric index line.
            const timeLineIndex = lines.findIndex((line) =>
                line.includes("-->"),
            );
            if (timeLineIndex === -1 || timeLineIndex + 1 >= lines.length) {
                continue;
            }

            const timeString = lines[timeLineIndex];
            const [start, end] = timeString.split(" --> ").map(
                this.timeToSeconds,
            );
            if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

            const text = lines.slice(timeLineIndex + 1).join("\n");

            const speakerMatch = text.match(/\[([^\]]+)\]:\s*(.*)/);
            let speaker = "", content = text;

            if (speakerMatch) {
                const speakerText = speakerMatch[1];
                // Check if it's a SPEAKER_number format (case insensitive)
                const speakerNumberMatch = speakerText.match(/^speaker[_\-\s]?(\d+)$/i);
                if (speakerNumberMatch) {
                    speaker = "S" + speakerNumberMatch[1];
                } else {
                    // Use the actual name as-is
                    speaker = speakerText;
                }
                content = speakerMatch[2].trim();
            }

            const plainText = this.stripHtml(content);

            subtitles.push({
                start,
                end,
                speaker,
                text: content,
                plainText,
            });
        }

        return subtitles;
    }

    static stripHtml(html) {
        const temp = document.createElement("div");
        temp.innerHTML = html;
        return temp.textContent || temp.innerText || "";
    }

    static timeToSeconds(timeString) {
        const [time, ms] = String(timeString).trim().split(",");
        if (!time || ms === undefined) return NaN;
        const [hours, minutes, seconds] = time.split(":").map(Number);
        return (
            hours * 3600 + minutes * 60 + seconds + Number(ms) / 1000
        );
    }
}

class SubtitleCarousel {
    constructor(container, subtitles) {
        this.container = container;
        this.subtitles = Array.isArray(subtitles) ? subtitles.slice() : [];
        this.currentLines = [];
        this.currentIndex = -1;
        this.currentSubtitle = null;
        this.renderedActiveSubtitle = null;
        this.currentPlainText = "";
        this.inGap = false;
        this.gapUpcomingIndex = -1;

        // Per-line resources so a rebuilt carousel (or a line being
        // repainted) never leaves observers / timers behind.
        this.lineResources = new WeakMap();
        this.allObservers = new Set();
        this.allTimeouts = new Set();

        this.uniqueSubtitleGroups = this.generateUniqueSubtitleGroups(
            this.subtitles,
        );
        this.initialize();
        this.ensureContainerObserver();
    }

    ensureContainerObserver() {
        if (this.containerObserver) return;
        // Container height changes (fullscreen / layout switch) invalidate
        // the cached 5-line positions.
        this.containerObserver = new ResizeObserver(() => {
            this.relayout();
        });
        this.containerObserver.observe(this.container);
    }

    get lineHeight() {
        return this.container.clientHeight / 5;
    }

    generateUniqueSubtitleGroups(subtitles) {
        const groups = [];
        let lastSubtitle;

        for (const subtitle of subtitles) {
            if (
                !groups.length || !lastSubtitle ||
                lastSubtitle.plainText !== subtitle.plainText
            ) {
                groups.push({
                    plainText: subtitle.plainText,
                    timeStampStart: subtitle.start,
                    subtitles: [],
                });
            }

            const lastGroup = groups[groups.length - 1];
            lastGroup.subtitles.push(subtitle);
            lastGroup.timeStampStart = Math.min(
                lastGroup.timeStampStart,
                subtitle.start,
            );

            lastSubtitle = subtitle;
        }

        return groups.map((group, index) => ({
            ...group,
            index,
        }));
    }

    getUniqueGroupIndex(currentSubtitle) {
        const matchingGroups = this.uniqueSubtitleGroups.filter(
            (group) => group.plainText === currentSubtitle.plainText,
        );

        if (matchingGroups.length === 0) {
            return -1;
        }

        const closestMatch = matchingGroups.sort(
            (a, b) =>
                Math.abs(a.timeStampStart - currentSubtitle.start) -
                Math.abs(b.timeStampStart - currentSubtitle.start),
        )[0];

        return this.uniqueSubtitleGroups.indexOf(closestMatch);
    }

    getAdjacentGroups(currentGroupIndex, offset = 0) {
        const groups = [];
        // Get previous 2 groups
        for (let i = 2; i > 0; i--) {
            const index = currentGroupIndex - i + offset;
            if (index >= 0) {
                groups.push(this.uniqueSubtitleGroups[index]);
            } else {
                // Push empty group for positions before the start
                groups.push(null);
            }
        }

        // Add current group
        const currentIndex = currentGroupIndex + offset;
        if (
            currentIndex >= 0 && currentIndex < this.uniqueSubtitleGroups.length
        ) {
            groups.push(this.uniqueSubtitleGroups[currentIndex]);
        }

        // Get next 2 groups
        for (let i = 1; i <= 2; i++) {
            const index = currentGroupIndex + i + offset;
            if (index < this.uniqueSubtitleGroups.length) {
                groups.push(this.uniqueSubtitleGroups[index]);
            }
        }

        return groups;
    }

    initialize() {
        for (let i = 0; i < 5; i++) {
            const line = document.createElement("div");
            line.className = "subtitle-line";
            line.style.translate = `0px ${this.getLinePosition(i)}px`;
            this.updateLineStyle(line, i);
            this.container.appendChild(line);
            this.currentLines.push(line);
        }
    }

    updateLineStyle(line, index) {
        line.classList.remove("active", "adjacent", "outer");

        if (index === 2) {
            line.classList.add("active");
        } else if (index === 1 || index === 3) {
            line.classList.add("adjacent");
        } else {
            line.classList.add("outer");
        }
    }

    getLinePosition(index) {
        return index * this.lineHeight;
    }

    // Recompute line offsets after the container's height changed
    // (fullscreen, source panel toggled, audio/video layout switch).
    relayout() {
        this.currentLines.forEach((line, index) => {
            line.style.translate = `0px ${this.getLinePosition(index)}px`;
        });
    }

    createSubtitleElement(subtitle, line) {
        const container = document.createElement("div");
        container.style.display = "flex";
        container.style.alignItems = "center";
        container.style.justifyContent = "center";
        container.setAttribute("data-subtitleData", JSON.stringify(subtitle));

        const contentWrapper = document.createElement("div");
        contentWrapper.className = "subtitle-content";

        if (subtitle.speaker) {
            const speakerLabel = document.createElement("span");
            speakerLabel.className = "speaker-label";
            speakerLabel.textContent = `[${subtitle.speaker}]:`;
            contentWrapper.appendChild(speakerLabel);
        }

        const textContent = document.createElement("span");
        textContent.innerHTML = subtitle.text;
        contentWrapper.appendChild(textContent);

        container.appendChild(contentWrapper);

        // Add ResizeObserver to check and adjust text size. It is tied to
        // the owning line so clearing the line disconnects it.
        const observer = new ResizeObserver(() => {
            this.adjustTextSize(container, contentWrapper);
        });
        observer.observe(container);
        this.trackLineResource(line, observer);

        return container;
    }

    trackLineResource(line, observer) {
        let resources = this.lineResources.get(line);
        if (!resources) {
            resources = [];
            this.lineResources.set(line, resources);
        }
        resources.push(observer);
        this.allObservers.add(observer);
    }

    disconnectLineResources(line) {
        const resources = this.lineResources.get(line);
        if (!resources) return;
        resources.forEach((observer) => {
            observer.disconnect();
            this.allObservers.delete(observer);
        });
        this.lineResources.delete(line);
    }

    clearLine(line) {
        this.disconnectLineResources(line);
        line.innerHTML = "";
    }

    adjustTextSize(container, contentWrapper) {
        function getScale(element) {
            return parseFloat(
                (element.style.fontSize || "1em").replace(/[^0-9\.]/g, ""),
            );
        }

        function setScale(element, scale) {
            if (scale !== null) {
                element.style.fontSize = `${scale}em`;
            } else {
                element.style.fontSize = "";
            }
        }

        // Reset transform to measure true height
        setScale(contentWrapper, 1);

        while (true) {
            const containerHeight =
                container.parentElement?.parentElement?.offsetHeight ??
                    container.offsetHeight;
            const contentHeight = contentWrapper.offsetHeight;

            if (contentHeight > containerHeight) {
                // const scale = containerHeight / contentHeight;
                const scale = getScale(contentWrapper) - 0.05;
                // Limit minimum scale to 0.5 (50% of original size)
                const finalScale = Math.max(scale, 0.5);
                setScale(contentWrapper, finalScale);

                if (finalScale === 0.5) break;
            } else {
                break;
            }
        }
    }

    updateActiveLineContent(subtitle) {
        const activeLine = this.currentLines[2];
        if (!activeLine) return;

        this.clearLine(activeLine);
        const subtitleElement = this.createSubtitleElement(
            subtitle,
            activeLine,
        );
        activeLine.appendChild(subtitleElement);
        this.adjustTextSize(subtitleElement, subtitleElement.firstChild);
    }

    findSubtitleAt(currentTime) {
        return (
            this.subtitles.find(
                (sub) => currentTime >= sub.start && currentTime <= sub.end,
            ) || null
        );
    }

    // Paint the five lines for `groups`, placing `centerSubtitle` (when
    // given) on the active line.
    paintGroups(groups, centerSubtitle) {
        const activeStart = groups[2]?.subtitles[0]?.start ?? Infinity;

        this.currentLines.forEach((line, index) => {
            this.clearLine(line);

            const group = groups[index];
            if (!group) return;

            if (index === 2 && centerSubtitle) {
                line.appendChild(
                    this.createSubtitleElement(centerSubtitle, line),
                );
                return;
            }

            // Only show content for lines at or below the active line
            // (index >= 2) or for subgroups that already ended.
            const isPast = group.subtitles[0].end <= activeStart;
            if (index >= 2 || isPast) {
                line.appendChild(
                    this.createSubtitleElement(group.subtitles[0], line),
                );
            }
        });
    }

    // Paint the carousel for a moment the timeline does not cover: the
    // active line stays empty, the upcoming subtitle sits just below it and
    // the two preceding ones stay dimmed above. Nothing is highlighted as
    // "current" while the playhead is in a gap.
    paintGap(upcomingIndex) {
        const groups = this.uniqueSubtitleGroups;
        const layout = [
            groups[upcomingIndex - 2] || null,
            groups[upcomingIndex - 1] || null,
            null,
            groups[upcomingIndex] || null,
            groups[upcomingIndex + 1] || null,
        ];

        this.currentLines.forEach((line, index) => {
            this.clearLine(line);
            const group = layout[index];
            if (group) {
                line.appendChild(
                    this.createSubtitleElement(group.subtitles[0], line),
                );
            }
        });
    }

    updateSubtitle(currentTime) {
        const currentSubtitle = this.findSubtitleAt(currentTime);

        if (!currentSubtitle) {
            this.currentSubtitle = null;
            // Entering (or staying in) a gap: drop any highlighted line.
            const upcoming = this.uniqueSubtitleGroups.find(
                (group) => group.timeStampStart >= currentTime,
            );
            const upcomingIndex = upcoming ? upcoming.index : -1;

            // Repaint when the gap is entered, or when a seek moved the
            // playhead into a different gap (so the "next" line is right).
            if (!this.inGap || upcomingIndex !== this.gapUpcomingIndex) {
                this.inGap = true;
                this.gapUpcomingIndex = upcomingIndex;

                if (upcomingIndex >= 0) {
                    this.currentIndex = upcomingIndex;
                    this.paintGap(upcomingIndex);
                } else {
                    // Past the end of the timeline: keep the last lines
                    // dimmed above an empty active line.
                    this.currentIndex = -1;
                    this.paintGap(this.uniqueSubtitleGroups.length);
                }
            }
            return null;
        }

        // Hot path: same subtitle as last frame, no DOM work needed.
        if (currentSubtitle === this.currentSubtitle) {
            return currentSubtitle;
        }

        const currentGroupIndex = this.getUniqueGroupIndex(currentSubtitle);
        const groupChanged =
            currentGroupIndex >= 0 && currentGroupIndex !== this.currentIndex;
        const wasInGap = this.inGap;
        this.inGap = false;
        this.gapUpcomingIndex = -1;

        if (groupChanged || wasInGap) {
            const wasBackward =
                this.currentIndex >= 0 && currentGroupIndex < this.currentIndex;
            this.currentIndex = currentGroupIndex;
            this.currentSubtitle = currentSubtitle;
            this.currentPlainText = currentSubtitle.plainText;

            if (wasBackward || wasInGap) {
                // Seeking backwards, or coming back from a gap (where the
                // lines were painted without animation): repaint in place
                // instead of sliding the carousel.
                this.paintGroups(
                    this.getAdjacentGroups(currentGroupIndex),
                    currentSubtitle,
                );
            } else {
                this.advanceCarousel(currentGroupIndex, currentSubtitle);
            }

            this.renderedActiveSubtitle = currentSubtitle;
            return currentSubtitle;
        }

        // Same group: only the active line needs repainting.
        this.currentSubtitle = currentSubtitle;
        this.currentPlainText = currentSubtitle.plainText;
        this.updateActiveLineContent(currentSubtitle);
        this.renderedActiveSubtitle = currentSubtitle;

        return currentSubtitle;
    }

    advanceCarousel(currentGroupIndex, activeSubtitle) {
        // Remove the top line with animation
        const topLine = this.currentLines.shift();
        if (topLine) {
            topLine.classList.add("hidden-top");
            const timeoutId = setTimeout(() => {
                this.allTimeouts.delete(timeoutId);
                topLine.remove();
            }, 500);
            this.allTimeouts.add(timeoutId);
            this.disconnectLineResources(topLine);
        }

        // Move existing lines up
        this.currentLines.forEach((line, index) => {
            line.style.translate = `0px ${this.getLinePosition(index)}px`;
            this.updateLineStyle(line, index);
        });

        // Create new line at the bottom
        const newLine = document.createElement("div");
        newLine.className = "subtitle-line hidden-bottom outer";
        newLine.style.translate = `0px ${this.getLinePosition(4)}px`;
        this.container.appendChild(newLine);

        // Trigger reflow
        void newLine.offsetHeight;

        // Show the new line
        newLine.classList.remove("hidden-bottom");
        this.currentLines.push(newLine);

        // Repaint all five lines for the new centre group.
        this.paintGroups(
            this.getAdjacentGroups(currentGroupIndex),
            activeSubtitle,
        );
    }

    clearRendered() {
        this.currentLines.forEach((line) => this.clearLine(line));
        this.allObservers.forEach((observer) => observer.disconnect());
        this.allObservers.clear();
        this.lineResources = new WeakMap();
        this.allTimeouts.forEach((timeoutId) => clearTimeout(timeoutId));
        this.allTimeouts.clear();
        this.container.innerHTML = "";
        this.currentLines = [];
    }

    // Rebuild the five lines and reset index/content to `time`.
    // Returns the subtitle active at `time` (or null).
    resetTo(time = 0) {
        this.clearRendered();
        this.currentIndex = -1;
        this.currentSubtitle = null;
        this.renderedActiveSubtitle = null;
        this.currentPlainText = "";
        this.inGap = false;
        this.gapUpcomingIndex = -1;
        this.initialize();
        this.ensureContainerObserver();

        const current = this.findSubtitleAt(time);

        if (current) {
            // The new source has a subtitle at this instant: the centre
            // line is that subtitle (a subtitle re-select while paused
            // shows the first entry when time is 0).
            const targetIndex = this.getUniqueGroupIndex(current);
            if (targetIndex >= 0) {
                this.currentIndex = targetIndex;
                this.currentPlainText =
                    this.uniqueSubtitleGroups[targetIndex].plainText;
                this.paintGroups(
                    this.getAdjacentGroups(targetIndex),
                    current,
                );
                this.renderedActiveSubtitle = current;
            }
            this.currentSubtitle = current;
            return current;
        }

        // Timeline does not cover this instant: show the upcoming line
        // (or nothing) but keep the active line empty.
        const upcoming = this.uniqueSubtitleGroups.find(
            (group) => group.timeStampStart >= time,
        );
        this.inGap = true;
        if (upcoming) {
            this.currentIndex = upcoming.index;
            this.gapUpcomingIndex = upcoming.index;
            this.paintGap(upcoming.index);
        } else if (this.uniqueSubtitleGroups.length) {
            this.currentIndex = -1;
            this.gapUpcomingIndex = -1;
            this.paintGap(this.uniqueSubtitleGroups.length);
        }

        return null;
    }

    destroy() {
        if (this.containerObserver) {
            this.containerObserver.disconnect();
            this.containerObserver = null;
        }
        this.clearRendered();
        this.currentIndex = -1;
        this.currentSubtitle = null;
        this.renderedActiveSubtitle = null;
        this.inGap = false;
        this.gapUpcomingIndex = -1;
    }
}

class TitleManager {
    constructor() {
        this.audioTitle = "";
        this.currentSubtitle = "";
        this.isPlaying = false;
    }

    async getTitleForFile(file) {
        // First try to get metadata from the audio file
        try {
            const metadata = await this.getAudioMetadata(file);
            if (metadata && metadata.title) {
                return metadata.title.substring(0, 10);
            }
        } catch (error) {
            console.warn("Could not extract metadata:", error);
        }
        // Fallback to filename if no metadata title
        return file.name.split(".")[0].substring(0, 10);
    }

    setAudioTitle(title) {
        this.audioTitle = title || "";
        this.updateTitle();
    }

    async getAudioMetadata(file) {
        return new Promise((resolve) => {
            if (filesSelected.video) return resolve(null);

            const audio = new Audio();
            const url = URL.createObjectURL(file);
            let settled = false;
            let timeoutId = null;

            const cleanup = (metadata) => {
                if (settled) return;
                settled = true;
                if (timeoutId !== null) clearTimeout(timeoutId);
                audio.removeEventListener("loadedmetadata", handleMetadata);
                audio.removeEventListener("error", handleError);
                audio.removeAttribute("src");
                try {
                    audio.load();
                } catch (error) {
                    // ignore
                }
                URL.revokeObjectURL(url);
                resolve(metadata);
            };

            const handleMetadata = () => {
                cleanup({
                    title: audio.title || null,
                    artist: audio.artist || null,
                    album: audio.album || null,
                });
            };

            const handleError = () => cleanup(null);

            audio.addEventListener("loadedmetadata", handleMetadata);
            audio.addEventListener("error", handleError);

            // Never leave the temporary object URL behind if the browser
            // neither loads metadata nor reports an error.
            timeoutId = setTimeout(() => cleanup(null), 5000);
            audio.src = url;
        });
    }

    setCurrentSubtitle(subtitle) {
        const plainText = subtitle
            ? subtitle.plainText ?? String(subtitle)
            : "";
        if (this.currentSubtitle === plainText) return;
        this.currentSubtitle = plainText;
        this.updateTitle();
    }

    setPlayState(isPlaying) {
        this.isPlaying = isPlaying;
        this.updateTitle();
    }

    updateTitle() {
        const playIcon = this.isPlaying ? "▶" : "⏸";
        const parts = [playIcon];
        if (this.audioTitle) parts.push(this.audioTitle);
        if (this.currentSubtitle) parts.push(this.currentSubtitle);
        document.title = parts.join(" | ");
    }
}

const audioPlayer = document.getElementById("audioPlayer");
const videoPlayer = document.getElementById("videoPlayer");
const fileInputs = document.getElementById("fileInputs");
const speedControl = document.getElementById("speedControl");
const subtitleCarouselContainer =
    document.getElementById("subtitleCarousel");
const container = document.getElementById("fullscreen-container");
const fullscreenButton = document.getElementById("fullscreenButton");
const players = [audioPlayer, videoPlayer];

const titleManager = new TitleManager();
const playerObjectUrls = new Map();

let subtitleCarousel = null;
let currentSubtitles = [];
let animationFrameId = null;
let playbackSpeed = 1;
let mediaLoadRequestId = 0;

function currentPlayer() {
    if (filesSelected.video) return videoPlayer;
    return audioPlayer;
}

function getSelectedSpeed() {
    const activeButton = speedControl.querySelector(".speed-button.active");
    const speed = activeButton
        ? parseFloat(activeButton.dataset.speed)
        : playbackSpeed;
    return Number.isFinite(speed) ? speed : 1;
}

function applyPlaybackSpeed(player) {
    if (!player) return;
    player.defaultPlaybackRate = playbackSpeed;
    try {
        player.playbackRate = playbackSpeed;
    } catch (error) {
        // Some browsers reject playbackRate before metadata is available.
    }
}

// Only one subtitle update loop may be alive at any moment.
function stopSubtitleLoop() {
    if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
    }
}

function startSubtitleLoop() {
    stopSubtitleLoop();
    const tick = () => {
        updateSubtitleFrame();
        animationFrameId = requestAnimationFrame(tick);
    };
    animationFrameId = requestAnimationFrame(tick);
}

function updateSubtitleFrame() {
    const player = currentPlayer();
    const currentTime =
        player && Number.isFinite(player.currentTime)
            ? player.currentTime
            : 0;

    if (!subtitleCarousel) {
        // No subtitles loaded: never leave stale text in the title.
        titleManager.setCurrentSubtitle(null);
        return;
    }

    const subtitle = subtitleCarousel.updateSubtitle(currentTime);
    titleManager.setCurrentSubtitle(subtitle);
}

// Pause the player and release the object URL currently backing it.
function releasePlayer(player) {
    if (!player) return;

    try {
        player.pause();
    } catch (error) {
        // ignore
    }

    player.removeAttribute("src");
    try {
        player.load();
    } catch (error) {
        // ignore
    }

    const url = playerObjectUrls.get(player);
    if (url) {
        URL.revokeObjectURL(url);
        playerObjectUrls.delete(player);
    }
}

function releaseAllPlayers() {
    players.forEach(releasePlayer);
}

// Rebuild the carousel from the current subtitle list, resetting the index
// and the five rendered lines to the active player's current time.
function rebuildSubtitleCarousel() {
    if (subtitleCarousel) {
        subtitleCarousel.destroy();
        subtitleCarousel = null;
    }

    if (!currentSubtitles.length) {
        subtitleCarouselContainer.innerHTML = "";
        titleManager.setCurrentSubtitle(null);
        return;
    }

    subtitleCarousel = new SubtitleCarousel(
        subtitleCarouselContainer,
        currentSubtitles,
    );

    const player = currentPlayer();
    const currentTime =
        player && Number.isFinite(player.currentTime)
            ? player.currentTime
            : 0;
    const subtitle = subtitleCarousel.resetTo(currentTime);
    titleManager.setCurrentSubtitle(subtitle);
}

// New keyboard control functions
function findNextSubtitleTime(currentTime, direction) {
    // Always use the current media's subtitle timeline; adjacent carousel
    // lines can be empty and must not drive seeking. Never mutate the list.
    const subtitles = subtitleCarousel
        ? subtitleCarousel.subtitles
        : currentSubtitles;
    if (!subtitles || !subtitles.length) return undefined;

    const epsilon = 0.05;

    if (direction === "forward") {
        let nextStart;
        for (const sub of subtitles) {
            if (
                sub.start > currentTime + epsilon &&
                (nextStart === undefined || sub.start < nextStart)
            ) {
                nextStart = sub.start;
            }
        }
        return nextStart;
    }

    let previousStart;
    for (const sub of subtitles) {
        if (
            sub.start < currentTime - epsilon &&
            (previousStart === undefined || sub.start > previousStart)
        ) {
            previousStart = sub.start;
        }
    }
    if (previousStart !== undefined) return previousStart;

    // Already at (or just past) the start of the current subtitle: seek
    // back to its beginning.
    const current = subtitles.find(
        (sub) => currentTime >= sub.start && currentTime <= sub.end,
    );
    return current ? current.start : undefined;
}

function handleKeyboardControls(e) {
    if (!audioPlayer.src && !videoPlayer.src) return; // Don't handle keyboard events if no media is loaded

    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault(); // Prevent default scrolling behavior

        const player = currentPlayer();
        if (!player) return;

        if (e.shiftKey) {
            // Jump to next/previous subtitle
            const direction = e.key === "ArrowRight" ? "forward" : "backward";
            const nextTime = findNextSubtitleTime(
                player.currentTime,
                direction,
            );
            if (nextTime !== undefined) {
                player.currentTime = nextTime;
                updateSubtitleFrame();
            }
        } else {
            // Jump 2.5 seconds
            const offset = e.key === "ArrowRight" ? 2.5 : -2.5;
            player.currentTime = Math.max(0, player.currentTime + offset);
            updateSubtitleFrame();
        }
    } else if (e.code === "Space") {
        e.preventDefault();
        if (currentPlayer().paused) {
            currentPlayer().play();
        } else {
            currentPlayer().pause();
        }
    } else if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        toggleFullscreen();
    }
}

// Fullscreen functionality
function toggleFullscreen() {
    if (!document.fullscreenElement) {
        container.requestFullscreen().catch((err) => {
            console.error(
                `Error attempting to enable fullscreen: ${err.message}`,
            );
        });
    } else {
        document.exitFullscreen();
    }
}

document.addEventListener("fullscreenchange", () => {
    container.classList.toggle(
        "fullscreen",
        document.fullscreenElement !== null,
    );
    fullscreenButton.textContent = document.fullscreenElement ? "⛶" : "⛶";
});

fullscreenButton.addEventListener("click", toggleFullscreen);

// Add keyboard event listener
document.addEventListener("keydown", handleKeyboardControls);

// Speed control handling
speedControl.addEventListener("click", (e) => {
    const button = e.target.closest(".speed-button");
    if (!button) return;

    playbackSpeed = parseFloat(button.dataset.speed) || 1;

    // Update active button
    speedControl.querySelectorAll(".speed-button").forEach((btn) => {
        btn.classList.toggle("active", btn === button);
    });

    // Keep both players in sync so a later source switch inherits the speed.
    players.forEach(applyPlaybackSpeed);
});

// Modified file input handler for media
document.getElementById("mediaFile").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;

    const isVideo = file.type.startsWith("video/");
    const targetPlayer = isVideo ? videoPlayer : audioPlayer;

    // Tear down the previous source completely: stop the subtitle loop,
    // pause both players and revoke their object URLs.
    stopSubtitleLoop();
    releaseAllPlayers();

    playbackSpeed = getSelectedSpeed();

    // Update selection state before anything reads currentPlayer().
    filesSelected.media = true;
    filesSelected.audio = !isVideo;
    filesSelected.video = isVideo;

    // Show/hide appropriate player (must happen before the carousel is
    // rebuilt so line positions use the right layout height).
    if (isVideo) {
        videoPlayer.classList.add("active");
        audioPlayer.classList.remove("active");
        container.classList.add("video-active");
        container.classList.remove("audio-active");
    } else {
        audioPlayer.classList.add("active");
        videoPlayer.classList.remove("active");
        container.classList.add("audio-active");
        container.classList.remove("video-active");
    }

    // Set the source
    const url = URL.createObjectURL(file);
    playerObjectUrls.set(targetPlayer, url);
    targetPlayer.src = url;
    applyPlaybackSpeed(targetPlayer);

    titleManager.setPlayState(false);
    // Drop the previous media's title immediately so the tab never shows a
    // stale name while the new metadata is being read.
    titleManager.setAudioTitle("");
    titleManager.setCurrentSubtitle(null);

    // Reset the carousel to the new player's timeline.
    rebuildSubtitleCarousel();

    const requestId = ++mediaLoadRequestId;
    const title = await titleManager.getTitleForFile(file);
    if (requestId === mediaLoadRequestId) {
        titleManager.setAudioTitle(title);
    }

    checkHideInputs();
});

document.getElementById("srtFile").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
        try {
            currentSubtitles = SubtitleParser.parseSRT(
                event.target.result,
            );
        } catch (error) {
            console.error("Could not parse SRT file:", error);
            currentSubtitles = [];
        }

        filesSelected.srt = true;

        // Rebuild from scratch: the old carousel, its observers and its
        // animation timers must not survive a subtitle change.
        rebuildSubtitleCarousel();
        checkHideInputs();
    };
    reader.onerror = () => {
        console.error("Could not read SRT file:", reader.error);
    };
    reader.readAsText(file);
});

function checkHideInputs() {
    if (filesSelected.media && filesSelected.srt) {
        fileInputs.classList.add("hidden");
    }
}

// Wire up both players with a single, shared lifecycle. The handlers read
// the player's live state (not just the event name) so a queued pause/play
// left over from a source switch cannot stop a loop that already restarted.
players.forEach((player) => {
    player.addEventListener("play", () => {
        if (player !== currentPlayer() || player.paused) return;
        titleManager.setPlayState(true);
        // Starting playback always replaces any existing loop.
        startSubtitleLoop();
    });

    player.addEventListener("pause", () => {
        if (player !== currentPlayer() || !player.paused) return;
        titleManager.setPlayState(false);
        stopSubtitleLoop();
    });

    player.addEventListener("ended", () => {
        if (player !== currentPlayer()) return;
        titleManager.setPlayState(false);
        stopSubtitleLoop();
    });

    // Keep the display in sync when seeking while paused.
    player.addEventListener("timeupdate", () => {
        if (player !== currentPlayer()) return;
        updateSubtitleFrame();
    });

    player.addEventListener("loadedmetadata", () => {
        applyPlaybackSpeed(player);
    });
});

// Clean up on page unload. `unload` is deprecated and blocked by Chrome's
// permissions policy, so `pagehide` and `beforeunload` are the reliable
// hooks; both are idempotent.
function cleanupPlayerResources() {
    stopSubtitleLoop();
    releaseAllPlayers();

    if (subtitleCarousel) {
        subtitleCarousel.destroy();
        subtitleCarousel = null;
    }
}

window.addEventListener("pagehide", (event) => {
    // Only tear down when the page is really going away; bfcache
    // restores must keep their state.
    if (!event.persisted) cleanupPlayerResources();
});
window.addEventListener("beforeunload", cleanupPlayerResources);
