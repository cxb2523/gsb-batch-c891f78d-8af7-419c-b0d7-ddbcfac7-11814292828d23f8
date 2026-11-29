import assert from "node:assert/strict"
import { beforeEach, describe, it } from "node:test"
import {
  capturePlaybackPosition,
  clampPlaybackTime,
  releasePlaybackVideo,
  seekPlaybackVideo,
  VideoPlaybackController,
} from "./video-playback.ts"

/** Minimal stand-in for the slices of HTMLVideoElement the controller touches. */
class FakeVideo {
  currentTime = 0
  duration = Number.NaN
  paused = false
  src: string | null = "https://example.test/video.mp4"
  loadCount = 0

  pause() {
    this.paused = true
  }

  removeAttribute(name: string) {
    if (name === "src") this.src = null
  }

  load() {
    this.loadCount += 1
  }
}

const A = "node-video-a"
const B = "node-video-b"

describe("playback helpers", () => {
  it("clamps invalid times to zero", () => {
    assert.equal(clampPlaybackTime(Number.NaN), 0)
    assert.equal(clampPlaybackTime(-3), 0)
    assert.equal(clampPlaybackTime(Number.POSITIVE_INFINITY), 0)
    assert.equal(clampPlaybackTime(4.5), 4.5)
  })

  it("captures from a missing element as zero", () => {
    assert.equal(capturePlaybackPosition(null), 0)
    assert.equal(capturePlaybackPosition(undefined), 0)
  })

  it("seeks, clamping to a known duration", () => {
    const video = new FakeVideo()
    video.duration = 10

    assert.equal(seekPlaybackVideo(video, 25), 10)
    assert.equal(video.currentTime, 10)
    assert.equal(seekPlaybackVideo(video, 4), 4)
    assert.equal(video.currentTime, 4)
  })

  it("seeks without duration and tolerates a throwing seek", () => {
    const video = new FakeVideo()
    assert.equal(seekPlaybackVideo(video, 9), 9)

    const hostile = { currentTime: 0, duration: Number.NaN }
    Object.defineProperty(hostile, "currentTime", {
      set() {
        throw new Error("not seekable yet")
      },
    })
    assert.doesNotThrow(() => seekPlaybackVideo(hostile, 5))
  })

  it("release pauses, drops the source and reloads to stop downloading", () => {
    const video = new FakeVideo()
    releasePlaybackVideo(video)
    assert.equal(video.paused, true)
    assert.equal(video.src, null)
    assert.equal(video.loadCount, 1)
  })

  it("release tolerates a missing element", () => {
    assert.doesNotThrow(() => releasePlaybackVideo(null))
    assert.doesNotThrow(() => releasePlaybackVideo(undefined))
  })
})

describe("VideoPlaybackController node <-> focus handoff", () => {
  let controller: VideoPlaybackController

  beforeEach(() => {
    controller = new VideoPlaybackController()
  })

  it("starts a fresh node at zero", () => {
    const node = new FakeVideo()
    assert.equal(controller.attachNode(A, node), 0)
  })

  it("hands the node's live position to focus", () => {
    const node = new FakeVideo()
    node.currentTime = 17.5
    controller.attachNode(A, node)

    // Double-click opens focus: node element detaches, focus element mounts.
    controller.detachNode(A, node)
    const focus = new FakeVideo()
    const start = controller.attachFocus(A, focus)
    seekPlaybackVideo(focus, start)

    assert.equal(start, 17.5)
    assert.equal(focus.currentTime, 17.5)
  })

  it("hands focus progress back to the node on exit and releases the player", () => {
    const node = new FakeVideo()
    node.currentTime = 3
    controller.attachNode(A, node)
    controller.detachNode(A, node)

    const focus = new FakeVideo()
    controller.attachFocus(A, focus)
    // Playback advances while focused.
    focus.currentTime = 41
    controller.recordFocusProgress(A, 41)

    // Exit focus: focus player is paused and its position handed back.
    const handedBack = controller.detachFocus(A, focus)
    assert.equal(handedBack, 41)
    assert.equal(focus.paused, true)

    const nodeAgain = new FakeVideo()
    const resume = controller.attachNode(A, nodeAgain)
    seekPlaybackVideo(nodeAgain, resume)
    assert.equal(resume, 41)
    assert.equal(nodeAgain.currentTime, 41)
  })

  it("does not advance the node while focused (no node element attached)", () => {
    const node = new FakeVideo()
    node.currentTime = 12
    controller.attachNode(A, node)
    controller.detachNode(A, node)

    const focus = new FakeVideo()
    controller.attachFocus(A, focus)

    // Simulate the node's old element "advancing" in the background: it is no
    // longer registered, so the handoff position stays whatever focus recorded.
    node.currentTime = 999
    assert.equal(controller.focusStart(A), 12)

    controller.recordFocusProgress(A, 20)
    controller.detachFocus(A, focus)

    const nodeAgain = new FakeVideo()
    assert.equal(controller.attachNode(A, nodeAgain), 20)
  })

  it("honours a deliberate rewind to the start when metadata had loaded", () => {
    const node = new FakeVideo()
    node.currentTime = 20
    controller.attachNode(A, node)
    controller.detachNode(A, node)

    const focus = new FakeVideo()
    focus.duration = 60 // metadata known
    controller.attachFocus(A, focus)
    focus.currentTime = 0 // user scrubbed back to the start

    controller.detachFocus(A, focus)
    const nodeAgain = new FakeVideo()
    assert.equal(controller.attachNode(A, nodeAgain), 0)
  })

  it("keeps the previous position when the focus media never loaded", () => {
    const node = new FakeVideo()
    node.currentTime = 20
    controller.attachNode(A, node)
    controller.detachNode(A, node)

    const focus = new FakeVideo() // duration stays NaN: metadata never arrived
    controller.attachFocus(A, focus)

    controller.detachFocus(A, focus, false)
    const nodeAgain = new FakeVideo()
    assert.equal(controller.attachNode(A, nodeAgain), 20)
  })

  it("does not erase a real position when a node detaches at zero (remount)", () => {
    const node = new FakeVideo()
    node.currentTime = 40
    controller.attachNode(A, node)
    controller.detachNode(A, node)

    // A StrictMode-style remount detaches the fresh element at 0 before it has
    // sought; the stored 40 must survive so focus still starts there.
    const fresh = new FakeVideo()
    controller.attachNode(A, fresh)
    controller.detachNode(A, fresh)

    assert.equal(controller.focusStart(A), 40)
  })

  it("hands a loaded node at the start (fresh or looped) to focus as 0", () => {
    const node = new FakeVideo()
    node.duration = 30 // metadata loaded, looped back to the start
    node.currentTime = 0
    controller.attachNode(A, node)
    controller.detachNode(A, node)

    assert.equal(controller.focusStart(A), 0)
  })

  it("releases the old player before restoring the new node when switching focus", () => {
    // Node A is focused and midway through.
    const focusA = new FakeVideo()
    controller.attachFocus(A, focusA)
    focusA.currentTime = 8
    controller.recordFocusProgress(A, 8)

    // Focus switches to node B. The new focus element attaches first; the
    // controller must release A's player before B's source loads.
    const focusB = new FakeVideo()
    controller.attachFocus(B, focusB)
    controller.flushReleases()

    assert.equal(focusA.paused, true)
    assert.equal(focusA.src, null)
    assert.equal(focusB.paused, false)
    assert.equal(focusB.src, "https://example.test/video.mp4")

    // A's final position was preserved; B starts from its own (none yet) = 0.
    assert.equal(controller.focusStart(A), 8)
    assert.equal(controller.focusStart(B), 0)
  })

  it("switches to a second node at its own position", () => {
    const nodeB = new FakeVideo()
    nodeB.currentTime = 55
    controller.attachNode(B, nodeB)
    controller.detachNode(B, nodeB)

    const focusB = new FakeVideo()
    assert.equal(controller.attachFocus(B, focusB), 55)
  })

  it("falls back safely when the focused node or its element is missing", () => {
    assert.equal(controller.focusStart("missing-node"), 0)
    assert.equal(controller.focusStart(undefined), 0)
    assert.equal(controller.focusStart(null), 0)
    assert.equal(controller.attachFocus("missing-node", null), 0)
    assert.doesNotThrow(() => controller.detachFocus("missing-node"))
    assert.doesNotThrow(() => controller.detachNode(undefined))
    assert.doesNotThrow(() => controller.detachFocus(undefined))
  })

  it("drops the stored position when the node is deleted", () => {
    const node = new FakeVideo()
    node.currentTime = 9
    controller.attachNode(A, node)
    controller.detachNode(A, node, true)
    assert.equal(controller.focusStart(A), 0)
  })

  it("drops the stored position when the focused node is deleted on exit", () => {
    const focus = new FakeVideo()
    controller.attachFocus(A, focus)
    focus.currentTime = 30
    controller.recordFocusProgress(A, 30)

    controller.detachFocus(A, focus, true)
    assert.equal(controller.focusStart(A), 0)
  })

  it("ignores repeated detach calls for an already released focus player", () => {
    const focus = new FakeVideo()
    controller.attachFocus(A, focus)
    focus.currentTime = 5
    controller.detachFocus(A, focus)
    assert.doesNotThrow(() => controller.detachFocus(A, focus))
  })

  it("survives a StrictMode detach/reattach of the same element", async () => {
    const focus = new FakeVideo()
    controller.attachFocus(A, focus)
    focus.currentTime = 33

    // StrictMode runs the cleanup then the ref callback again for the same
    // element in the same commit. The deferred release must be cancelled.
    controller.detachFocus(A, focus)
    controller.attachFocus(A, focus)

    await Promise.resolve()
    assert.equal(focus.src, "https://example.test/video.mp4")
    assert.equal(focus.loadCount, 0)
    // The position was captured on the detach, so a later exit still works.
    assert.equal(controller.focusStart(A), 33)
  })

  it("survives a StrictMode detach/reattach of a node element", async () => {
    const node = new FakeVideo()
    node.currentTime = 14
    controller.attachNode(A, node)

    controller.detachNode(A, node)
    controller.attachNode(A, node)

    await Promise.resolve()
    assert.equal(node.src, "https://example.test/video.mp4")
    assert.equal(node.loadCount, 0)
  })

  it("destroys the source once the deferred release runs", async () => {
    const focus = new FakeVideo()
    controller.attachFocus(A, focus)
    controller.detachFocus(A, focus)

    await Promise.resolve()
    assert.equal(focus.paused, true)
    assert.equal(focus.src, null)
    assert.equal(focus.loadCount, 1)
  })
})
