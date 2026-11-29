"use client"

import { useCallback } from "react"
import { useFocusVideoPlayback, useNodeVideoPlayback } from "../../../hooks/use-video-playback"

interface VideoContentProps {
  videoUrl?: string
  variant?: "node" | "focus"
  /**
   * React Flow node id. When present, links this player to the shared playback
   * position so the node and its focus view continue from the same spot.
   */
  nodeId?: string
}

const EmptyPlaceholder = (
  <div className="flex h-full w-full items-center justify-center bg-secondary text-muted-foreground">
    No video
  </div>
)

/**
 * Shown in place of the node's own player while that node is in the focus view.
 * The node must not decode or play in the background, so there is no media
 * element here at all — only the same black box the node normally shows.
 */
const FocusedPlaceholder = <div className="h-full w-full bg-black" />

function NodeVideo({ videoUrl, nodeId }: { videoUrl: string; nodeId?: string }) {
  const { videoRef, isFocused, handleLoadedMetadata } = useNodeVideoPlayback(nodeId)

  if (isFocused) {
    return FocusedPlaceholder
  }

  return (
    <video
      ref={videoRef}
      src={videoUrl}
      className="pointer-events-none h-full w-full object-cover"
      controls={false}
      autoPlay
      muted
      loop
      playsInline
      onLoadedMetadata={(event) => handleLoadedMetadata(event.currentTarget)}
    />
  )
}

function FocusVideo({ videoUrl, nodeId }: { videoUrl: string; nodeId?: string }) {
  const { videoRef, seekToStart, onTimeUpdate } = useFocusVideoPlayback(nodeId)

  const handleLoadedMetadata = useCallback(
    (element: HTMLVideoElement) => {
      seekToStart(element)
    },
    [seekToStart]
  )

  return (
    <video
      ref={videoRef}
      src={videoUrl}
      className="h-full w-full object-contain"
      controls
      autoPlay
      muted
      loop
      playsInline
      onLoadedMetadata={(event) => handleLoadedMetadata(event.currentTarget)}
      onTimeUpdate={(event) => onTimeUpdate(event.currentTarget.currentTime)}
    />
  )
}

export function VideoContent({ videoUrl, variant = "node", nodeId }: VideoContentProps) {
  if (!videoUrl) {
    return EmptyPlaceholder
  }

  if (variant === "focus") {
    return <FocusVideo videoUrl={videoUrl} nodeId={nodeId} />
  }

  return <NodeVideo videoUrl={videoUrl} nodeId={nodeId} />
}
