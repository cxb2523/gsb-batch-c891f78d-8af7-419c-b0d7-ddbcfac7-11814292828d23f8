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

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transpileTsToDataUrl } from './helpers/ts-loader.mjs';
import { installMockDom } from './helpers/mock-dom.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const WIDTH = 40;
const HEIGHT = 40;

// The lift happens when the user presses inside an existing marquee; the floating
// content is then dragged and finally released with a deselect (Esc) or a tool switch.
function dragSelection(tool, engine, from, to) {
  tool.onPointerDown(engine, from);
  tool.onPointerMove(engine, to);
  tool.onPointerUp(engine, to);
}

function makeMarquee(tool, engine, x0, y0, x1, y1) {
  tool.onPointerDown(engine, { x: x0, y: y0 });
  tool.onPointerMove(engine, { x: x1, y: y1 });
  tool.onPointerUp(engine, { x: x1, y: y1 });
}

function liftAndMove(tool, engine, grab, drop) {
  // First press inside the marquee lifts the pixels off their owner layer.
  tool.onPointerDown(engine, grab);
  tool.onPointerMove(engine, drop);
  tool.onPointerUp(engine, drop);
}

function fillRect(layer, x, y, w, h, color) {
  layer.ctx.save();
  layer.ctx.fillStyle = color;
  layer.ctx.fillRect(x, y, w, h);
  layer.ctx.restore();
}

function pixel(layer, x, y) {
  return layer.canvas._getPixel(x, y);
}

function isRed(px) {
  return px[0] === 255 && px[1] === 0 && px[2] === 0 && px[3] === 255;
}

function isTransparent(px) {
  return px && px[3] === 0;
}

describe('SelectionTool floating selection ownership & lifecycle', () => {
  let CanvasEngine;
  let SelectionTool;
  let Layer;
  let dom;
  let engine;
  let tool;

  before(async () => {
    dom = installMockDom();

    const engineMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/engine/CanvasEngine.ts'))
    );
    CanvasEngine = engineMod.CanvasEngine;

    const selectionMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/engine/tools/SelectionTool.ts'))
    );
    SelectionTool = selectionMod.SelectionTool;

    const layerMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/engine/Layer.ts'))
    );
    Layer = layerMod.Layer;
  });

  after(() => {
    dom.restore();
  });

  beforeEach(() => {
    engine = new CanvasEngine(dom.documentMock.createElement('div'), WIDTH, HEIGHT);
    tool = new SelectionTool();
    engine.setTool(tool);

    // Paint a red 10x10 block on the second layer ("Layer 1", index 1).
    const paintLayer = engine.layers[1];
    fillRect(paintLayer, 5, 5, 10, 10, '#ff0000');
    paintLayer.markDirty();
    engine.commitHistory();

    // Marquee spanning (5,5)-(15,15).
    makeMarquee(tool, engine, 5, 5, 15, 15);
  });

  test('normal marquee drag commits pixels to the original layer at the moved position', () => {
    const owner = engine.layers[1];

    // Grab inside the marquee, drag by (+10, +10).
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });

    assert.equal(tool.hasFloatingSelection(), true, 'pixels should be floating after lift');
    assert.equal(tool.getFloatingOwnerId(), owner.id, 'floating content must be bound to the source layer');
    // Source was cleared while floating.
    assert.ok(isTransparent(pixel(owner, 6, 6)), 'source pixels are cleared while floating');

    const historyBeforeCommit = engine.history.history.length;
    // Escape / Deselect commits floating pixels back to their owner.
    tool.deselect(engine);

    assert.equal(tool.hasFloatingSelection(), false, 'floating state cleared after commit');
    assert.ok(isRed(pixel(owner, 16, 16)), 'moved pixels land on the original layer');
    assert.ok(isTransparent(pixel(owner, 6, 6)), 'old position stays cleared');
    assert.equal(
      engine.history.history.length,
      historyBeforeCommit + 1,
      'commit produces exactly one history entry'
    );
  });

  test('dragging without a release (still moving) has not committed yet, and commits once on release', () => {
    const owner = engine.layers[1];
    tool.onPointerDown(engine, { x: 6, y: 6 });
    tool.onPointerMove(engine, { x: 16, y: 16 });

    // Still mid-drag: no history churn while the pointer is held.
    assert.equal(tool.hasFloatingSelection(), true);
    const midDragHistory = engine.history.history.length;
    assert.equal(midDragHistory, 2, 'lift alone never commits history');

    tool.onPointerUp(engine, { x: 16, y: 16 });
    assert.equal(engine.history.history.length, midDragHistory, 'pointer up does not commit either');

    tool.deselect(engine);
    assert.equal(engine.history.history.length, midDragHistory + 1, 'one entry upon commit');
    assert.ok(isRed(pixel(owner, 16, 16)));
  });

  test('switching the active layer before commit still writes back to the original layer', () => {
    const owner = engine.layers[1];
    const other = engine.layers[0];

    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });
    engine.setActiveLayerIndex(0); // active layer is now the Background

    tool.deselect(engine);

    assert.ok(isRed(pixel(owner, 16, 16)), 'pixels must be written to the original owner layer');
    assert.equal(engine.getActiveLayer(), other);
    assert.ok(
      !isRed(pixel(other, 16, 16)),
      'the newly active layer must not receive the floating pixels'
    );
  });

  test('deleting the owning layer discards floating content without throwing', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });
    assert.equal(tool.hasFloatingSelection(), true);
    const historyAfterDeleteBase = engine.history.history.length;
    assert.doesNotThrow(() => engine.deleteLayer(1));
    assert.ok(!engine.layers.includes(owner), 'owner layer is gone');

    assert.equal(tool.hasFloatingSelection(), false, 'floating content is discarded');
    assert.equal(tool.getFloatingOwnerId(), null, 'owner reference is released');
    assert.equal(tool.hasActiveAnimationFrame(), false, 'marching-ants animation frame is cancelled');

    // Any later commit/deselect must be a no-op rather than resurrecting pixels.
    const historyAfterDelete = engine.history.history.length;
    assert.doesNotThrow(() => tool.deselect(engine));
    assert.doesNotThrow(() => tool.commitFloating(engine));
    assert.equal(engine.history.history.length, historyAfterDelete, 'no stray history entries after discard');
    assert.ok(historyAfterDelete >= historyAfterDeleteBase);
  });

  test('a hidden layer cannot lift pixels', () => {
    const owner = engine.layers[1];
    owner.visible = false;

    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });

    assert.equal(tool.hasFloatingSelection(), false, 'hidden layer must not lift pixels');
    assert.ok(isRed(pixel(owner, 6, 6)), 'hidden layer content is untouched');
  });

  test('a locked layer cannot lift pixels', () => {
    const owner = engine.layers[1];
    owner.locked = true;

    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });

    assert.equal(tool.hasFloatingSelection(), false, 'locked layer must not lift pixels');
    assert.ok(isRed(pixel(owner, 6, 6)), 'locked layer content is untouched');
  });

  test('a layer hidden after lifting still receives its floating pixels (no data loss)', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });

    owner.visible = false;
    tool.deselect(engine);

    assert.equal(tool.hasFloatingSelection(), false);
    assert.ok(isRed(pixel(owner, 16, 16)), 'lifted pixels return to the owner layer');
  });

  test('switching tools commits floating content exactly once', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });

    const historyBeforeSwitch = engine.history.history.length;
    engine.setTool('brush');

    assert.equal(tool.hasFloatingSelection(), false, 'floating content is finalized on tool switch');
    assert.ok(isRed(pixel(owner, 16, 16)), 'pixels are committed to the owner layer');
    assert.equal(
      engine.history.history.length,
      historyBeforeSwitch + 1,
      'tool switch adds exactly one history entry for the floating move'
    );

    // Switching away again or deselecting the (now inactive) tool must not resubmit.
    engine.setTool('brush');
    assert.equal(engine.history.history.length, historyBeforeSwitch + 1);
  });

  test('repeated deselect calls never double-commit', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });

    const before = engine.history.history.length;
    tool.deselect(engine);
    tool.deselect(engine);
    tool.deactivate(engine);

    assert.equal(engine.history.history.length, before + 1, 'only one history entry for the move');
    assert.ok(isRed(pixel(owner, 16, 16)));
  });

  test('undo while floating cancels the float, restores pixels, and adds no history entry', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });
    assert.equal(tool.hasFloatingSelection(), true);
    assert.ok(isTransparent(pixel(owner, 6, 6)), 'source pixel is cleared while floating');

    const historyLength = engine.history.history.length;
    const indexBefore = engine.history.currentIndex;
    engine.undo();

    assert.equal(tool.hasFloatingSelection(), false, 'floating state is cancelled on undo');
    assert.equal(tool.getFloatingOwnerId(), null);
    assert.equal(engine.history.history.length, historyLength, 'undo does not push new history');
    assert.equal(
      engine.history.currentIndex,
      indexBefore,
      'undo is consumed by cancelling the float rather than stepping back'
    );
    // The lift is fully reversed: original pixels are back and nothing landed at the drop site.
    assert.ok(isRed(pixel(owner, 6, 6)), 'pre-lift pixels are restored in place');
    assert.ok(isTransparent(pixel(owner, 16, 16)), 'nothing is written at the moved position');
  });

  test('replacing the document safely drops floating content', () => {
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });
    assert.equal(tool.hasFloatingSelection(), true);

    const replacement = new Layer(WIDTH, HEIGHT, 'Replacement');
    assert.doesNotThrow(() => engine.setDocumentState(WIDTH, HEIGHT, [replacement]));

    assert.equal(tool.hasFloatingSelection(), false);
    assert.equal(tool.getFloatingOwnerId(), null);
    assert.equal(tool.selection, null);
    assert.equal(tool.hasActiveAnimationFrame(), false, 'animation frame cleaned up on document replace');
  });

  test('new document via initDefaultDocument drops floating content', () => {
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });
    assert.equal(tool.hasFloatingSelection(), true);

    assert.doesNotThrow(() => engine.initDefaultDocument());
    assert.equal(tool.hasFloatingSelection(), false);
    assert.equal(tool.getFloatingOwnerId(), null);
    assert.equal(tool.hasActiveAnimationFrame(), false);
  });

  test('flatten folds floating pixels into their owner before collapsing the stack', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });
    assert.equal(tool.hasFloatingSelection(), true);

    engine.flatten();

    assert.equal(tool.hasFloatingSelection(), false);
    assert.equal(engine.layers.length, 1);
    assert.ok(isRed(pixel(engine.layers[0], 16, 16)), 'flattened document contains the moved pixels');
  });

  test('committing after the active layer changes does not duplicate history', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });
    engine.setActiveLayerIndex(0);

    const before = engine.history.history.length;
    tool.commitFloating(engine);
    assert.equal(tool.hasFloatingSelection(), false);
    assert.equal(engine.history.history.length, before + 1);
    assert.ok(isRed(pixel(owner, 16, 16)));

    // A following deselect must not add another entry.
    tool.deselect(engine);
    assert.equal(engine.history.history.length, before + 1);
  });

  test('moving the owner layer keeps floating content bound to it', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });

    const before = engine.history.history.length;
    engine.moveLayer(1, 0); // owner moves to the bottom of the stack

    // The layer move itself folds the floating pixels into their owner in one entry.
    assert.equal(tool.hasFloatingSelection(), false);
    assert.equal(engine.history.history.length, before + 1);
    assert.ok(isRed(pixel(owner, 16, 16)), 'pixels still committed to the moved owner layer');
    assert.equal(engine.layers[0].id, owner.id);
  });

  test('cutting a floating selection captures the pixels and keeps the owner cleared', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });

    tool.cut(engine);

    assert.equal(tool.hasFloatingSelection(), false);
    assert.equal(tool.selection, null);
    assert.ok(SelectionTool.clipboardData, 'cut populates the clipboard');
    assert.ok(isTransparent(pixel(owner, 16, 16)), 'cut does not write pixels back');
    assert.ok(isTransparent(pixel(owner, 6, 6)), 'source remains cleared');
  });

  test('deleting a floating selection discards the lifted pixels', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });

    tool.deleteSelection(engine);

    assert.equal(tool.hasFloatingSelection(), false);
    assert.equal(tool.selection, null);
    assert.ok(isTransparent(pixel(owner, 6, 6)));
    assert.ok(isTransparent(pixel(owner, 16, 16)));
  });

  test('clicking outside the marquee commits the float, then starts a new marquee', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });
    assert.equal(tool.hasFloatingSelection(), true);

    const before = engine.history.history.length;
    // Press far outside the marquee: commit, then begin a fresh selection.
    tool.onPointerDown(engine, { x: 30, y: 30 });

    assert.equal(tool.hasFloatingSelection(), false, 'float committed before new marquee');
    assert.equal(engine.history.history.length, before + 1);
    assert.ok(isRed(pixel(owner, 16, 16)));
    assert.ok(tool.selection && tool.selection.width === 0, 'new marquee started');
  });

  test('floating drag continues to work when the active layer is switched mid-drag', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });

    // Second grab on the floating content while a different layer is active.
    engine.setActiveLayerIndex(0);
    tool.onPointerDown(engine, { x: 16, y: 16 });
    tool.onPointerMove(engine, { x: 21, y: 21 });
    tool.onPointerUp(engine, { x: 21, y: 21 });
    tool.deselect(engine);

    assert.equal(tool.hasFloatingSelection(), false);
    assert.ok(isRed(pixel(owner, 21, 21)), 'second move lands on the original owner layer');
  });

  test('copy then paste re-binds floated pixels to the paste target layer', () => {
    const owner = engine.layers[1];
    liftAndMove(tool, engine, { x: 6, y: 6 }, { x: 16, y: 16 });

    tool.copy(engine);
    assert.ok(SelectionTool.clipboardData, 'copy captures floating pixels');

    // Paste onto the Background layer (now active); this commits the previous float first.
    engine.setActiveLayerIndex(0);
    engine.setTool('select');
    const selectTool = engine.activeTool;
    assert.ok(selectTool instanceof SelectionTool);

    const historyBeforePaste = engine.history.history.length;
    selectTool.paste(engine);

    assert.equal(selectTool.hasFloatingSelection(), true, 'pasted content floats');
    assert.equal(selectTool.getFloatingOwnerId(), engine.layers[0].id, 'owned by the paste target');

    // Committing the paste target writes into the background, not the source layer.
    selectTool.deselect(engine);
    assert.equal(engine.history.history.length, historyBeforePaste + 2, 'previous commit + paste commit');
    assert.ok(isRed(pixel(owner, 16, 16)), 'original float committed to its own owner');
    assert.ok(isRed(pixel(engine.layers[0], 20, 20)), 'pasted pixels live on the paste target layer');
  });
});
