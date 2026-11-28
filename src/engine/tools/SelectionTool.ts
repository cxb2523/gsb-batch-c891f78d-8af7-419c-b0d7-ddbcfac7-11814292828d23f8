/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { BaseTool, type Point } from './BaseTool.ts';
import type { CanvasEngine } from '../CanvasEngine.ts';
import type { Layer } from '../Layer.ts';

export interface SelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class SelectionTool extends BaseTool {
  public selection: SelectionRect | null = null;
  private isSelecting = false;
  private isMoving = false;
  private startPt: Point | null = null;
  private moveStartPt: Point | null = null;

  // Floating selection state. The lifted pixels belong to exactly one layer
  // (`floatingOwnerId`), captured at lift time, and are always committed back to
  // that layer — never to whichever layer happens to be active later.
  private floatingCanvas: HTMLCanvasElement | null = null;
  private floatingOwnerId: string | null = null;
  private floatingPos: Point | null = null;
  // Pre-lift pixels of the owner layer, used to cancel a float (undo / Esc) without
  // leaving a hole where the pixels were lifted from.
  private liftBackup: { data: ImageData; x: number; y: number } | null = null;

  private animFrameId: number | null = null;
  private dashOffset = 0;
  private activeEngine: CanvasEngine | null = null;
  public static clipboardData: ImageData | null = null;

  constructor() {
    super('select', 'Selection & Cut', 'crosshair');
  }

  /** True while lifted pixels are floating above the document, not yet committed. */
  public hasFloatingSelection(): boolean {
    return this.floatingCanvas !== null;
  }

  /** Id of the layer that owns the floating pixels, or null when nothing is floating. */
  public getFloatingOwnerId(): string | null {
    return this.floatingOwnerId;
  }

  /** True while the marching-ants animation loop is scheduled. */
  public hasActiveAnimationFrame(): boolean {
    return this.animFrameId !== null;
  }

  onPointerDown(engine: CanvasEngine, pt: Point): void {
    this.activeEngine = engine;

    const insideSelection = this.selection !== null && this.isPointInside(pt, this.selection);

    if (insideSelection && this.floatingCanvas) {
      // Moving an already-floating selection never needs the active layer to be writable.
      this.isMoving = true;
      this.moveStartPt = pt;
      return;
    }

    if (insideSelection && this.selection) {
      // Lifting is a destructive layer operation: it is only allowed on a visible, unlocked layer.
      const layer = this.getWritableActiveLayer(engine);
      if (!layer) return;

      this.isMoving = true;
      this.moveStartPt = pt;
      this.liftSelection(layer);
      engine.render();
      return;
    }

    // Otherwise, if we were moving a floating selection, commit it to its owner
    // before starting a new marquee. commitFloating() always releases the floating
    // state, so a later deselect/tool switch cannot commit it a second time.
    if (this.floatingCanvas) {
      this.commitFloating(engine);
    }

    // Start new selection marquee
    this.isSelecting = true;
    this.startPt = pt;
    this.selection = {
      x: Math.round(pt.x),
      y: Math.round(pt.y),
      width: 0,
      height: 0
    };
    this.stopMarchingAnts();
    engine.renderOverlay();
  }

  onPointerMove(engine: CanvasEngine, pt: Point): void {
    this.activeEngine = engine;

    if (this.isSelecting && this.startPt) {
      const x = Math.min(this.startPt.x, pt.x);
      const y = Math.min(this.startPt.y, pt.y);
      const width = Math.abs(pt.x - this.startPt.x);
      const height = Math.abs(pt.y - this.startPt.y);

      this.selection = {
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height)
      };
      if (this.selection.width >= 2 && this.selection.height >= 2) {
        this.startMarchingAnts(engine);
      } else {
        this.stopMarchingAnts();
      }
      engine.renderOverlay();
    } else if (this.isMoving && this.moveStartPt && this.selection && this.floatingPos) {
      // Moving floating content is independent of the active layer's state.
      const dx = pt.x - this.moveStartPt.x;
      const dy = pt.y - this.moveStartPt.y;

      this.selection.x = Math.round(this.floatingPos.x + dx);
      this.selection.y = Math.round(this.floatingPos.y + dy);
      engine.renderOverlay();
    }
  }

  onPointerUp(engine: CanvasEngine): void {
    this.activeEngine = engine;

    if (this.isSelecting) {
      this.isSelecting = false;
      this.startPt = null;
      if (!this.selection || this.selection.width < 2 || this.selection.height < 2) {
        this.selection = null;
        this.stopMarchingAnts();
      } else {
        this.startMarchingAnts(engine);
      }
      engine.renderOverlay();
    } else if (this.isMoving) {
      this.isMoving = false;
      if (this.selection) {
        this.floatingPos = { x: this.selection.x, y: this.selection.y };
      }
      this.moveStartPt = null;
      engine.renderOverlay();
    }
  }

  private isPointInside(pt: Point, rect: SelectionRect): boolean {
    return (
      pt.x >= rect.x &&
      pt.x <= rect.x + rect.width &&
      pt.y >= rect.y &&
      pt.y <= rect.y + rect.height
    );
  }

  private startMarchingAnts(engine: CanvasEngine): void {
    this.activeEngine = engine;
    if (this.animFrameId !== null || typeof requestAnimationFrame === 'undefined') {
      return;
    }

    const tick = () => {
      if (!this.selection || this.selection.width <= 0 || this.selection.height <= 0) {
        this.animFrameId = null;
        return;
      }
      this.dashOffset = (this.dashOffset + 0.5) % 8;
      if (this.activeEngine && this.activeEngine.activeTool === this) {
        this.activeEngine.renderOverlay();
      }
      this.animFrameId = requestAnimationFrame(tick);
    };

    this.animFrameId = requestAnimationFrame(tick);
  }

  private stopMarchingAnts(): void {
    if (this.animFrameId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.animFrameId);
    }
    this.animFrameId = null;
  }

  /** Layers that can currently be modified. Mirrors BaseTool.getWritableActiveLayer without notifying. */
  private getOwnerLayer(engine: CanvasEngine): Layer | null {
    if (this.floatingOwnerId === null) return null;
    const layers = Array.isArray(engine.layers) ? engine.layers : [];
    return layers.find((layer) => layer.id === this.floatingOwnerId) ?? null;
  }

  private liftSelection(layer: Layer): void {
    if (!this.selection || this.selection.width <= 0 || this.selection.height <= 0) return;
    // Never lift pixels off a hidden or locked layer.
    if (!layer.visible || layer.locked) return;
    if (this.floatingCanvas) return;

    const width = Math.max(1, Math.round(this.selection.width));
    const height = Math.max(1, Math.round(this.selection.height));
    const x = Math.round(this.selection.x);
    const y = Math.round(this.selection.y);

    this.floatingCanvas = document.createElement('canvas');
    this.floatingCanvas.width = width;
    this.floatingCanvas.height = height;
    const fCtx = this.floatingCanvas.getContext('2d');
    if (!fCtx) {
      this.floatingCanvas = null;
      throw new Error('Failed to create 2D rendering context for floating selection canvas.');
    }

    // Copy selected pixels to floating canvas
    fCtx.drawImage(layer.canvas, x, y, width, height, 0, 0, width, height);

    // Snapshot the pixels being lifted so the float can be cancelled (undo, Esc)
    // without destroying content that was never committed.
    let backup: ImageData | null = null;
    try {
      backup = layer.ctx.getImageData(x, y, width, height);
    } catch {
      backup = null;
    }

    // Clear pixels from the owner layer; this removal is folded into the single
    // history entry produced when the floating content is committed.
    layer.ctx.save();
    layer.ctx.clearRect(x, y, width, height);
    layer.ctx.restore();
    layer.markDirty();

    this.floatingOwnerId = layer.id;
    this.floatingPos = { x, y };
    this.liftBackup = backup ? { data: backup, x, y } : null;
  }

  /**
   * Drops the floating pixels. The caller must decide whether they were applied to
   * the owner layer; this only releases references and animation state.
   */
  private releaseFloating(): void {
    this.floatingCanvas = null;
    this.floatingOwnerId = null;
    this.floatingPos = null;
    this.liftBackup = null;
  }

  /** Restore the owner layer's pre-lift pixels and drop the floating state. */
  private cancelFloating(engine: CanvasEngine): void {
    if (!this.floatingCanvas) return;
    const owner = this.getOwnerLayer(engine);
    const backup = this.liftBackup;
    this.releaseFloating();
    if (!owner || !backup) return;
    // The layer was resized under the float; the saved rectangle no longer maps 1:1.
    if (
      backup.x + backup.data.width > owner.canvas.width ||
      backup.y + backup.data.height > owner.canvas.height
    ) {
      return;
    }
    owner.ctx.putImageData(backup.data, backup.x, backup.y);
    owner.markDirty();
  }

  /**
   * Writes any floating pixels into their owner layer and releases the floating
   * state. Returns true when pixels were actually written.
   *
   * The floating state is always released, even when the owner layer no longer
   * exists (deleted, merged, flattened) — in that case the lifted pixels are safely
   * discarded instead of landing on the wrong layer. A layer that became hidden or
   * locked *after* the lift still receives its pixels back: they were legitimately
   * lifted while writable, and dropping them would silently destroy artwork.
   */
  private applyFloatingToOwner(engine: CanvasEngine): boolean {
    if (!this.floatingCanvas) return false;

    const canvas = this.floatingCanvas;
    const pos = this.selection;
    const owner = this.getOwnerLayer(engine);

    // Release first so that any later call (deselect, deactivate, history commit,
    // undo) sees no floating content and therefore cannot commit it twice.
    this.releaseFloating();

    if (!canvas || !pos || !owner) {
      return false;
    }

    owner.ctx.save();
    owner.ctx.drawImage(canvas, pos.x, pos.y);
    owner.ctx.restore();
    owner.markDirty();
    return true;
  }

  /** Commits floating pixels back to their owner layer, producing exactly one history entry. */
  public commitFloating(engine: CanvasEngine): boolean {
    if (!this.floatingCanvas) return false;

    const applied = this.applyFloatingToOwner(engine);
    engine.render();
    if (applied) {
      engine.commitHistory();
    }
    return applied;
  }

  /** Tear down marquee + floating state and redraw the overlay, applying no pixels. */
  private clearSelectionState(engine: CanvasEngine): void {
    this.releaseFloating();
    this.selection = null;
    this.isSelecting = false;
    this.isMoving = false;
    this.startPt = null;
    this.moveStartPt = null;
    this.stopMarchingAnts();
    this.activeEngine = engine;
    engine.overlayCtx.clearRect(0, 0, engine.width, engine.height);
  }

  public cut(engine: CanvasEngine): void {
    if (!this.selection || this.selection.width <= 0 || this.selection.height <= 0) return;

    if (this.floatingCanvas) {
      const fCtx = this.floatingCanvas.getContext('2d');
      if (!fCtx) {
        throw new Error('Failed to obtain 2D context from floating selection canvas during cut.');
      }
      SelectionTool.clipboardData = fCtx.getImageData(
        0, 0, this.floatingCanvas.width, this.floatingCanvas.height
      );
      // Pixels were already removed from the owner layer when lifted; dropping the
      // floating copy makes the cut permanent.
      this.releaseFloating();
    } else {
      const layer = this.getWritableActiveLayer(engine);
      if (!layer) return;
      const imgData = layer.ctx.getImageData(
        this.selection.x, this.selection.y, this.selection.width, this.selection.height
      );
      SelectionTool.clipboardData = imgData;
      layer.ctx.clearRect(this.selection.x, this.selection.y, this.selection.width, this.selection.height);
      layer.markDirty();
    }

    this.selection = null;
    this.isSelecting = false;
    this.isMoving = false;
    this.stopMarchingAnts();

    engine.overlayCtx.clearRect(0, 0, engine.width, engine.height);
    engine.render();
    engine.commitHistory();
  }

  public copy(engine: CanvasEngine): void {
    if (!this.selection || this.selection.width <= 0 || this.selection.height <= 0) return;

    if (this.floatingCanvas) {
      const fCtx = this.floatingCanvas.getContext('2d');
      if (!fCtx) {
        throw new Error('Failed to obtain 2D context from floating selection canvas during copy.');
      }
      SelectionTool.clipboardData = fCtx.getImageData(0, 0, this.floatingCanvas.width, this.floatingCanvas.height);
      return;
    }

    const layer = engine.getActiveLayer();
    if (!layer) return;
    SelectionTool.clipboardData = layer.ctx.getImageData(
      this.selection.x, this.selection.y, this.selection.width, this.selection.height
    );
  }

  public paste(engine: CanvasEngine): void {
    const clip = SelectionTool.clipboardData;
    if (!clip) return;
    const layer = this.getWritableActiveLayer(engine);
    if (!layer) return;

    // Commit any existing floating selection first (single history entry for it).
    this.deselect(engine);

    const floating = document.createElement('canvas');
    floating.width = clip.width;
    floating.height = clip.height;
    const fCtx = floating.getContext('2d');
    if (!fCtx) {
      throw new Error('Failed to create 2D rendering context for pasted floating selection.');
    }
    fCtx.putImageData(clip, 0, 0);

    const pasteX = Math.max(0, Math.min(20, engine.width - clip.width));
    const pasteY = Math.max(0, Math.min(20, engine.height - clip.height));

    this.floatingCanvas = floating;
    this.floatingOwnerId = layer.id;
    this.floatingPos = { x: pasteX, y: pasteY };
    this.selection = {
      x: pasteX,
      y: pasteY,
      width: clip.width,
      height: clip.height
    };

    this.startMarchingAnts(engine);
    engine.renderOverlay();
  }

  public deleteSelection(engine: CanvasEngine): void {
    if (!this.selection) return;

    if (this.floatingCanvas) {
      // Deleting a floating selection discards the lifted pixels permanently; the
      // owner layer was already cleared at lift time.
      this.releaseFloating();
    } else {
      const layer = this.getWritableActiveLayer(engine);
      if (!layer) return;
      layer.ctx.clearRect(this.selection.x, this.selection.y, this.selection.width, this.selection.height);
      layer.markDirty();
    }

    this.selection = null;
    this.isSelecting = false;
    this.isMoving = false;
    this.stopMarchingAnts();

    engine.overlayCtx.clearRect(0, 0, engine.width, engine.height);
    engine.render();
    engine.commitHistory();
  }

  public deselect(engine: CanvasEngine): void {
    // Commit (not discard) so the lifted pixels land back on their owner layer.
    // commitFloating() releases the floating state, so repeated deselect calls and
    // tool switches cannot produce duplicate history entries.
    if (this.floatingCanvas) {
      this.commitFloating(engine);
    }
    this.clearSelectionState(engine);
  }

  public renderOverlay(engine: CanvasEngine, ctx: CanvasRenderingContext2D): void {
    if (this.floatingCanvas && this.selection && this.getOwnerLayer(engine)) {
      ctx.save();
      ctx.drawImage(this.floatingCanvas, this.selection.x, this.selection.y);
      ctx.restore();
    }

    if (!this.selection || this.selection.width <= 0 || this.selection.height <= 0) {
      this.stopMarchingAnts();
      return;
    }

    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.lineDashOffset = -this.dashOffset;
    ctx.strokeStyle = '#2563EB';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(this.selection.x + 0.5, this.selection.y + 0.5, this.selection.width, this.selection.height);

    ctx.setLineDash([4, 4]);
    ctx.lineDashOffset = 4 - this.dashOffset;
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(this.selection.x + 0.5, this.selection.y + 0.5, this.selection.width, this.selection.height);
    ctx.restore();
  }

  public deactivate(engine: CanvasEngine): void {
    this.deselect(engine);
  }

  /**
   * Fold pending floating pixels into the layer stack in place, so a history
   * snapshot taken by an unrelated operation contains them exactly once and never
   * leaves a hole where the pixels were lifted from.
   */
  public flushTransientState(engine: CanvasEngine): void {
    if (!this.floatingCanvas) return;
    const applied = this.applyFloatingToOwner(engine);
    if (applied) {
      engine.render();
    }
  }

  /**
   * Undo/redo while floating cancels the float: the pre-lift pixels are restored and
   * no history entry is created. Returns true to signal the request was consumed.
   */
  public prepareForHistoryRestore(engine: CanvasEngine): boolean {
    if (!this.floatingCanvas) return false;
    this.cancelFloating(engine);
    this.selection = null;
    this.isMoving = false;
    this.moveStartPt = null;
    this.stopMarchingAnts();
    engine.render();
    return true;
  }

  /** A layer was deleted/merged/moved: drop floating content whose owner is gone. */
  public onLayersChanged(engine: CanvasEngine): void {
    if (!this.floatingCanvas) return;
    if (this.getOwnerLayer(engine)) return;
    // The owning layer is gone; discard the lifted pixels and their animation state.
    this.stopMarchingAnts();
    this.releaseFloating();
    this.isMoving = false;
    this.moveStartPt = null;
    engine.renderOverlay();
  }

  /** The document was replaced (new/open/reset): release every reference to the old document. */
  public onDocumentReplaced(engine: CanvasEngine): void {
    this.releaseFloating();
    this.selection = null;
    this.isSelecting = false;
    this.isMoving = false;
    this.startPt = null;
    this.moveStartPt = null;
    this.stopMarchingAnts();
    this.activeEngine = engine;
    engine.overlayCtx.clearRect(0, 0, engine.width, engine.height);
  }
}
