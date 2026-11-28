/// <reference path="./types/fabric.d.ts" />

export { ClippingGroup } from './src/ClippingGroup.js';
export {
  eraseCanvasDrawable,
  eraseObject,
  EraserBrush,
  type ErasingEvent,
  type ErasingEventType,
} from './src/EraserBrush.js';
export {
  ErasePipeline,
  type CommitFn,
  type EraseChainOptions,
  type EraseChainOutcome,
  type EraseCommitResult,
} from './src/ErasePipeline.js';
export {
  DEFAULT_TRANSPARENCY_TIMEOUT,
  isImageDataTransparent,
  isTransparent,
  snapshotObject,
  TransparencyAbortError,
  TransparencyUnavailableError,
  type IsTransparentOptions,
} from './src/isTransparent.js';
