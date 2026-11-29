"use client"

import { useReactFlow } from "@xyflow/react"
import { useCallback, useRef, useState } from "react"
import { seekPlaybackVideo, videoPlayback } from "../lib/video-playback"
import { useIsNodeFocused } from "./use-focus-mode"

/**
 * Node-side playback lifecycle.
 *
 * While its node is the one in the focus view the node renders no media element
 * at all, so it neither plays nor advances in the background. The ref callback
 * is where the handoff happens: React calls it with `null` when the element
 * leaves the DOM, which is where the live position is captured for the focus
 * player; on (re)attach it seeks back to the handed-back spot.
 */
export function useNodeVideoPlayback(nodeId: string | undefined) {
  const isFocused = useIsNodeFocused(nodeId)
  const { getNode } = useReactFlow()

  // Read the latest getNode / nodeId from refs so the ref callbacks below stay
  // stable. A changing callback identity makes React detach and reattach the
  // element, which would re-run the handoff on every render.
  const getNodeRef = useRef(getNode)
  getNodeRef.current = getNode
  const nodeIdRef = useRef(nodeId)
  nodeIdRef.current = nodeId

  const elementRef = useRef<HTMLVideoElement | null>(null)
  const resumeRef = useRef(0)

  const setVideoElement = useCallback((element: HTMLVideoElement | null) => {
    const previous = elementRef.current
    const id = nodeIdRef.current

    if (!element) {
      elementRef.current = null
      if (previous && id) {
        // Focus opened, node deleted, or unmount: capture the last position.
        videoPlayback.detachNode(id, previous, !getNodeRef.current(id))
      }
      return
    }

    elementRef.current = element
    if (!id) return
    const start = videoPlayback.attachNode(id, element)
    resumeRef.current = start
    if (start > 0) {
      seekPlaybackVideo(element, start)
    }
    // The handoff pauses the element before it leaves the DOM. On a StrictMode
    // reattach the same (paused) element comes back, so restart it; when it is
    // genuinely a fresh element autoPlay already covers it and this is a no-op.
    if (element.paused) {
      element.play().catch(() => {
        // Autoplay may be rejected; the poster remains.
      })
    }
  }, [])

  // Re-apply the resume position once metadata is available — browsers may
  // ignore a currentTime set before the media is seekable.
  const handleLoadedMetadata = useCallback((element: HTMLVideoElement) => {
    const start = resumeRef.current
    if (start > 0) {
      seekPlaybackVideo(element, start)
    }
  }, [])

  return { videoRef: setVideoElement, isFocused, handleLoadedMetadata }
}

/**
 * Focus-side playback lifecycle.
 *
 * Mount one instance per focused node (render with `key={nodeId}`) so switching
 * focus to another video tears the old player down before the new one mounts.
 * Teardown writes the final position back to the node and releases the element
 * so it stops downloading and decoding.
 */
export function useFocusVideoPlayback(nodeId: string | null | undefined) {
  const { getNode } = useReactFlow()
  const getNodeRef = useRef(getNode)
  getNodeRef.current = getNode
  const nodeIdRef = useRef(nodeId)
  nodeIdRef.current = nodeId

  const elementRef = useRef<HTMLVideoElement | null>(null)
  const [startTime] = useState(() => videoPlayback.focusStart(nodeId))
  const startTimeRef = useRef(startTime)
  startTimeRef.current = startTime

  const setVideoElement = useCallback((element: HTMLVideoElement | null) => {
    const previous = elementRef.current
    elementRef.current = element
    const id = nodeIdRef.current

    if (!element) {
      if (previous) {
        // Unmount / switch: hand the position back and release the player.
        videoPlayback.detachFocus(id, previous, id ? !getNodeRef.current(id) : true)
      }
      return
    }

    if (id) {
      // Registering also releases a previous player if focus switched without
      // the old one detaching first.
      videoPlayback.attachFocus(id, element)
    }

    // If metadata is already available (cached media), seek right away so the
    // first painted frame is the resume position, not 0.
    const start = startTimeRef.current
    if (start > 0 && element.readyState >= 1) {
      seekPlaybackVideo(element, start)
    }
  }, [])

  const seekToStart = useCallback(
    (element: HTMLVideoElement) => {
      if (startTime > 0) seekPlaybackVideo(element, startTime)
    },
    [startTime]
  )

  const handleTimeUpdate = useCallback((time: number) => {
    videoPlayback.recordFocusProgress(nodeIdRef.current, time)
  }, [])

  return { videoRef: setVideoElement, startTime, seekToStart, onTimeUpdate: handleTimeUpdate }
}
