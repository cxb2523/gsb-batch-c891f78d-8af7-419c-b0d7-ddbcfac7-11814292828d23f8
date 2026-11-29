"use client"

import { useFocusModeStore } from "../stores/focus-mode-store"

/** Node components use this - only subscribes to actions, no re-renders on state change */
export function useFocusModeActions() {
  const enterFocusMode = useFocusModeStore((s) => s.enterFocusMode)
  const exitFocusMode = useFocusModeStore((s) => s.exitFocusMode)
  return { enterFocusMode, exitFocusMode }
}

/** FocusOverlay uses this - subscribes to focus info (nodeId + animation position) */
export function useFocusModeState() {
  return useFocusModeStore((s) => s.focusInfo)
}

/**
 * True only for the node currently in the focus view. Nodes use this instead of
 * `useFocusModeState` so a focus change re-renders just the two video nodes
 * involved, not every node on the canvas.
 */
export function useIsNodeFocused(nodeId: string | null | undefined) {
  return useFocusModeStore((s) => (nodeId ? s.focusInfo?.nodeId === nodeId : false))
}
