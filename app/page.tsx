'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import PenModel from '@/models/pen.model';
import LineModel from '@/models/line.model';
import ToolsCard from '@/components/ToolsCard';
import { Tools } from '@/enums/Tools';
import EllipseModel from '@/models/ellipse.model';
import ArrowModel from '@/models/arrow.model';
import PolygonModel from '@/models/polygon.model';
import TextModel from '@/models/text.model';
import PropertiesCard from '@/components/properties-card';
import { StrokeVariant } from '@/enums/StrokeVariant';
import { FillColor, StrokeColor } from '@/enums/Colors';
import { ArrowHeads } from '@/enums/ArrowHeads';
import { Fonts } from '@/enums/Fonts';
import SelectionService from '@/services/selection.service';
import Store from '@/store/Store';
import { Cursors } from '@/enums/Cursors';
import EraserService from '@/services/eraser.service';
import MoveService from '@/services/move.service';
import { SelectionResize } from '@/enums/SelectionResize';
import ResizeService from '@/services/resize.service';
import ImageModel from '@/models/image.model';
import UndoRedoCard from '@/components/UndoRedoCard';
import UndoRedoService from '@/services/undo.redo.service';
import IconCard from '@/components/IconCard';
import ExportCard from '@/components/export/ExportCard';
import DarkSwitch from '@/components/theme-switch/Switch';
import { useTheme } from '@/providers/ThemeProvider';
import { Theme } from '@/enums/Theme';
import ActionsService from '@/services/actions.service';
import GithubCard from '@/components/GithubCard';
import CanvasService from '@/services/canvas.service';
// import { useSocket } from '@/providers/SocketProvider';

export type Mouse = {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  down: boolean;
  cursor: Cursors;
  resizeState: SelectionResize;
  cursorState: 'move' | 'resize' | 'none';
};
export default function Home() {
  const { theme } = useTheme();

  const parentRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const mouseRef = useRef<Mouse>({
    x: 0,
    y: 0,
    prevX: 0,
    prevY: 0,
    down: false,
    cursor: Cursors.DEFAULT,
    resizeState: SelectionResize.None,
    cursorState: 'none',
  });

  const [selectedTool, setSelectedTool] = useState<Tools>(Tools.Pen);
  const [selectedShapeType, setSelectedShapeType] = useState<
    | Tools.Pen
    | Tools.Line
    | Tools.Polygon
    | Tools.Ellipse
    | Tools.Arrow
    | Tools.Text
    | Tools.Image
    | null
  >(null);

  const [selectedStrokeColor, setSelectedStrokeColor] = useState<StrokeColor>(
    theme === Theme.Dark ? StrokeColor.White : StrokeColor.Black
  );
  const [selectedStrokeWidth, setSelectedStrokeWidth] = useState<number>(3);
  const [selectedStrokeVariant, setSelectedStrokeVariant] = useState<StrokeVariant>(
    StrokeVariant.Solid
  );

  //shape controls
  const [selectedFillColor, setSelectedFillColor] = useState<FillColor>(FillColor.Transparent);
  const [selectedShapeSides, setSelectedShapeSides] = useState<number>(4);
  const [selectedShapeRotation, setSelectedShapeRotation] = useState<number>(45);

  //arrow head controls
  const [selectedLeftArrowHead, setSelectedLeftArrowHead] = useState<ArrowHeads>(ArrowHeads.Line);
  const [selectedRightArrowHead, setSelectedRightArrowHead] = useState<ArrowHeads>(
    ArrowHeads.Arrow
  );

  //text controls
  const [selectedFontSize, setSelectedFontSize] = useState<number>(30);
  const [selectedFontFamily, setSelectedFontFamily] = useState<string>(Fonts.Arial);

  // const { socket, sendMsg } = useSocket();

  /**
   * @description Cancels the shape currently being drawn, if any, without
   * leaving a partial entry in the store or the undo/redo history. Move and
   * resize gestures are not cancelled here; their snapshots are remapped so the
   * gesture can safely continue.
   */
  const discardInProgressShape = useCallback(() => {
    if (!mouseRef.current.down) return;

    switch (selectedTool) {
      case Tools.Pen:
        PenModel.discardCurrentPen();
        break;
      case Tools.Line:
        LineModel.discardCurrentLine();
        break;
      case Tools.Polygon:
        PolygonModel.discardCurrentPolygon();
        break;
      case Tools.Ellipse:
        EllipseModel.discardCurrentEllipse();
        break;
      case Tools.Arrow:
        ArrowModel.discardCurrentArrow();
        break;
      default:
        // Select/Text/Image/Eraser have no shape being drawn.
        return;
    }

    // End the interrupted stroke. Otherwise the next frame would treat the last
    // completed shape as the one in progress and overwrite it.
    mouseRef.current.down = false;
  }, [selectedTool]);

  /**
   * @description Rebuilds the canvas bitmap for the current window size and
   * pixel ratio, then remaps existing shapes and the undo/redo history onto the
   * new coordinate base. A mid-gesture drag/resize snapshot is remapped too and
   * the in-progress half-shape is dropped so it is never written to history.
   * Repeated calls with an unchanged size are cheap no-ops.
   */
  const rebuildCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const { rebuilt, hadPrevious, scaleX, scaleY } = CanvasService.resize(canvas);
    if (!rebuilt) return;

    if (hadPrevious && (scaleX !== 1 || scaleY !== 1)) {
      // One identity set shared by the store and the history prevents shapes
      // referenced from both places from being scaled twice.
      const visited = new Set<object>();
      Store.scaleAllShapes(scaleX, scaleY, visited);
      UndoRedoService.scaleAllShapes(scaleX, scaleY, visited);
      MoveService.scaleInProgress(scaleX, scaleY);
      ResizeService.scaleInProgress(scaleX, scaleY);
      TextModel.scaleHtmlText(parentRef.current, scaleX, scaleY);
    }

    // Drop a shape that is still being drawn: its coordinates belong to the old
    // base and its history event would reference an unconfirmed half-shape.
    discardInProgressShape();

    if (offscreenRef.current) {
      CanvasService.syncOffscreen(canvas, offscreenRef.current);
    }
  }, [discardInProgressShape]);

  const detectSelectedShape = useCallback(() => {
    const allShapes = Store.allShapes;
    const selectedShape = allShapes.find((shape) => shape.isSelected);

    if (!selectedShape) {
      setSelectedShapeType(null);
      return;
    }

    switch (selectedShape.constructor) {
      case PenModel:
        setSelectedShapeType(Tools.Pen);
        break;
      case LineModel:
        setSelectedShapeType(Tools.Line);
        break;
      case EllipseModel:
        setSelectedShapeType(Tools.Ellipse);
        break;
      case ArrowModel:
        setSelectedShapeType(Tools.Arrow);
        break;
      case PolygonModel:
        setSelectedShapeType(Tools.Polygon);
        break;
      case TextModel:
        setSelectedShapeType(Tools.Text);
        break;
      case ImageModel:
        setSelectedShapeType(Tools.Image);
        break;
      default:
        setSelectedShapeType(null);
    }
  }, []);

  const draw = useCallback(
    (canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, drawFn: () => void) => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      //filter all empty shapes except that is selected
      Store.filterEmptyShapes(selectedTool);
      UndoRedoService.filterEmptyShapes(selectedTool);

      //draw all shapes
      Store.drawAllShapes(ctx);

      detectSelectedShape();

      drawFn();
    },
    [detectSelectedShape, selectedTool]
  );

  const keyDownHandler = useCallback(
    (e: KeyboardEvent) => {
      //handle tool selection from 1 to 9
      if (
        //do not change tool if any text input is focused
        !(
          selectedTool === Tools.Text &&
          TextModel.isAnyTextFocused(parentRef.current as HTMLElement)
        )
      ) {
        Object.values(Tools).forEach((tool, index) => {
          if (e.key === (index + 1).toString()) setSelectedTool(tool);
        });
      }

      //do not handle undo redo if any text input is focused
      if (TextModel.isAnyTextFocused(parentRef.current as HTMLElement)) return;

      //handle undo redo
      if (e.key === 'z' && e.ctrlKey) {
        e.preventDefault();
        UndoRedoService.undo(selectedTool);
      } else if (e.key === 'y' && e.ctrlKey) {
        UndoRedoService.redo(selectedTool);
      }

      //handle copy
      if (e.key === 'c' && e.ctrlKey) {
        ActionsService.copySelectedShape();
      }

      //handle delete
      if (e.key === 'Delete') {
        ActionsService.deleteSelectedShape();
      }
    },
    [selectedTool]
  );

  const pasteImageHandler = useCallback((e: ClipboardEvent) => {
    ImageModel.pasteImage(setSelectedTool, parentRef, e);
  }, []);

  useEffect(() => {
    // Build (or reuse) the canvas for the current window size and pixel ratio.
    rebuildCanvas();

    let animateId: number;

    const canvas = canvasRef.current as HTMLCanvasElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    //offscreen canvas
    const offscreenCanvas = document.createElement('canvas');
    offscreenRef.current = offscreenCanvas;
    CanvasService.syncOffscreen(canvas, offscreenCanvas);
    const offscreenCtx = offscreenCanvas.getContext('2d');

    if (!offscreenCtx) return;

    const animate = () => {
      animateId = requestAnimationFrame(animate);

      // Cheap no-op unless the window size or the device pixel ratio changed.
      // Running it per frame handles pixel-ratio changes (e.g. moving between
      // monitors) that do not emit a window resize event.
      rebuildCanvas();

      //conversion to HTML or canvas happen before drawing anything else
      if (selectedTool === Tools.Text) {
        TextModel.convertToHtml(parentRef.current as HTMLElement);
      } else {
        TextModel.convertToCanvas(parentRef.current as HTMLElement);
      }

      //clear all selections if the selected tool is not select before drawing anything
      if (selectedTool !== Tools.Select) {
        SelectionService.clearAllSelections();
      }

      switch (selectedTool) {
        case Tools.Select:
          mouseRef.current.cursor = Cursors.DEFAULT;
          draw(
            canvas,
            offscreenCtx,
            SelectionService.drawSelectionBoxes.bind(null, offscreenCtx, mouseRef)
          );
          MoveService.moveSelectedShape(mouseRef);
          ResizeService.resizeSelectedShape(mouseRef);
          break;
        case Tools.Pen:
          draw(
            canvas,
            offscreenCtx,
            PenModel.drawCurrentPen.bind(
              null,
              mouseRef,
              selectedStrokeColor,
              selectedStrokeWidth,
              selectedStrokeVariant
            )
          );
          mouseRef.current.cursor = Cursors.CROSSHAIR;
          break;
        case Tools.Line:
          draw(
            canvas,
            offscreenCtx,
            LineModel.drawCurrentLine.bind(
              null,
              mouseRef,
              selectedStrokeColor,
              selectedStrokeWidth,
              selectedStrokeVariant
            )
          );
          mouseRef.current.cursor = Cursors.CROSSHAIR;
          break;
        case Tools.Ellipse:
          draw(
            canvas,
            offscreenCtx,
            EllipseModel.drawCurrentEllipse.bind(
              null,
              mouseRef,
              selectedStrokeColor,
              selectedStrokeWidth,
              selectedStrokeVariant,
              selectedFillColor
            )
          );
          mouseRef.current.cursor = Cursors.CROSSHAIR;
          break;
        case Tools.Polygon:
          draw(
            canvas,
            offscreenCtx,
            PolygonModel.drawCurrentPolygon.bind(
              null,
              mouseRef,
              selectedStrokeColor,
              selectedStrokeWidth,
              selectedStrokeVariant,
              selectedShapeSides,
              selectedShapeRotation,
              selectedFillColor
            )
          );
          mouseRef.current.cursor = Cursors.CROSSHAIR;
          break;
        case Tools.Arrow:
          draw(
            canvas,
            offscreenCtx,
            ArrowModel.drawCurrentArrow.bind(
              null,
              mouseRef,
              selectedStrokeColor,
              selectedStrokeWidth,
              selectedStrokeVariant,
              selectedLeftArrowHead,
              selectedRightArrowHead
            )
          );
          mouseRef.current.cursor = Cursors.CROSSHAIR;
          break;
        case Tools.Text:
          draw(
            canvas,
            offscreenCtx,
            TextModel.drawCurrentText.bind(
              null,
              mouseRef,
              parentRef,
              selectedFontSize,
              selectedStrokeColor,
              selectedFontFamily,
              Store.allShapes.length
            )
          );
          mouseRef.current.cursor = Cursors.TEXT;
          break;
        case Tools.Image:
          draw(
            canvas,
            offscreenCtx,
            ImageModel.openFileChooser.bind(ImageModel, setSelectedTool, parentRef)
          );
          break;
        case Tools.Eraser:
          draw(
            canvas,
            offscreenCtx,
            EraserService.drawEraser.bind(null, mouseRef, offscreenCtx, theme)
          );
          mouseRef.current.cursor = Cursors.NONE;
          break;
      }

      canvas.style.cursor = mouseRef.current.cursor;

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(offscreenCanvas, 0, 0);
    };

    animate();

    //rebuild the backing bitmap when the window (and therefore the canvas) is resized
    window.addEventListener('resize', rebuildCanvas);

    //change theme of existing shapes
    Store.changeTheme(theme, parentRef.current as HTMLElement);
    UndoRedoService.changeTheme(theme);

    document.addEventListener('keydown', keyDownHandler);
    document.addEventListener('paste', pasteImageHandler);
    return () => {
      window.cancelAnimationFrame(animateId);
      window.removeEventListener('resize', rebuildCanvas);
      offscreenRef.current = null;
      document.removeEventListener('keydown', keyDownHandler);
      document.removeEventListener('paste', pasteImageHandler);
    };
  }, [
    draw,
    rebuildCanvas,
    selectedStrokeColor,
    selectedStrokeVariant,
    selectedStrokeWidth,
    selectedTool,
    selectedShapeType,
    selectedFillColor,
    selectedShapeSides,
    selectedShapeRotation,
    selectedLeftArrowHead,
    selectedRightArrowHead,
    selectedFontSize,
    selectedFontFamily,
    keyDownHandler,
    pasteImageHandler,
    theme,
  ]);

  const throttle = (callback: Function, delay: number) => {
    let previousCall = new Date().getTime();
    return function (this: any) {
      const time = new Date().getTime();
      if (time - previousCall >= delay) {
        previousCall = time;
        callback.apply(this, arguments);
      }
    };
  };

  /*
  useEffect(() => {
    if (socket) {
      socket.onmessage = (event) => {
        console.log(event.data);
        mouseRef.current = {
          ...mouseRef.current,
          ...JSON.parse(event.data).payload.mouseRef.current,
        };
      };
    }
  }, [socket]);
  */

  const handleMouseMove = throttle(
    (e: React.MouseEvent<HTMLCanvasElement> | MouseEvent) => {
      if (!canvasRef.current) return;

      const canvas = canvasRef.current;
      const rect = canvas.getBoundingClientRect();
      mouseRef.current = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        prevX: mouseRef.current.x,
        prevY: mouseRef.current.y,
        down: mouseRef.current.down,
        cursor: mouseRef.current.cursor,
        resizeState: mouseRef.current.resizeState,
        cursorState: mouseRef.current.cursorState,
      };
      /*
      sendMsg({
        userId: '123',
        socketId: '123',
        userName: 'Ijlal',
        payload: {
          mouseRef: {
            current: mouseRef.current,
          },
        },
      });
      */
    },
    selectedTool === Tools.Eraser ? 0 : 5
  );

  const handleMouseDown = () => {
    mouseRef.current.down = true;
    /*
    sendMsg({
      userId: '123',
      socketId: '123',
      userName: 'Ijlal',
      payload: {
        mouseRef: {
          current: {
            ...mouseRef.current,
            down: true,
          },
        },
      },
    });
    */
  };

  const handleMouseUp = () => {
    mouseRef.current.down = false;
    mouseRef.current.cursorState = 'none';
    /*
    sendMsg({
      userId: '123',
      socketId: '123',
      userName: 'Ijlal',
      payload: {
        mouseRef: {
          current: {
            ...mouseRef.current,
            down: false,
            cursorState: 'none',
          },
        },
      },
    });
    */
  };

  const onTouchMove = throttle(
    (e: React.TouchEvent<HTMLCanvasElement>) => {
      if (!canvasRef.current) return;

      const canvas = canvasRef.current;
      const rect = canvas.getBoundingClientRect();
      mouseRef.current = {
        x: e.touches[0].clientX - rect.left,
        y: e.touches[0].clientY - rect.top,
        prevX: mouseRef.current.x,
        prevY: mouseRef.current.y,
        down: mouseRef.current.down,
        cursor: mouseRef.current.cursor,
        resizeState: mouseRef.current.resizeState,
        cursorState: mouseRef.current.cursorState,
      };
    },
    selectedTool === Tools.Eraser ? 0 : 5
  );

  const onTouchStart = () => {
    mouseRef.current.down = true;
  };

  const onTouchEnd = () => {
    mouseRef.current.down = false;
    mouseRef.current.cursorState = 'none';
  };

  // THIS IS TO PREVENT SCROLLING ON TOUCH DEVICES (SWIPE DOWN TO REFRESH)
  useEffect(() => {
    // Function to prevent default behavior
    const preventDefault = (e: any) => e.preventDefault();

    // Attach event listeners when the canvas is touched
    const onTouchStartGlobal = () => {
      document.addEventListener('touchmove', preventDefault, { passive: false });
      document.addEventListener('touchend', onTouchEndGlobal, { passive: false });
    };

    // Remove event listeners when touch interaction ends
    const onTouchEndGlobal = () => {
      document.removeEventListener('touchmove', preventDefault);
      document.removeEventListener('touchend', onTouchEndGlobal);
    };

    // Attach these handlers to the canvas
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.addEventListener('touchstart', onTouchStartGlobal, { passive: false });
    }

    // Cleanup function to remove global event listeners
    return () => {
      if (canvas) {
        canvas.removeEventListener('touchstart', onTouchStartGlobal);
      }
      document.removeEventListener('touchmove', preventDefault);
      document.removeEventListener('touchend', onTouchEndGlobal);
    };
  }, []);

  const getCanvasData = useCallback(() => {
    return canvasRef.current?.toDataURL();
  }, []);

  return (
    <div className={`${theme} h-full bg-white relative overflow-hidden`} ref={parentRef}>
      {![Tools.Eraser, Tools.Image].includes(selectedTool) &&
        ((selectedTool === Tools.Select && selectedShapeType !== null) ||
          (selectedTool !== Tools.Select && selectedShapeType === null)) && (
          <PropertiesCard
            selectedTool={selectedTool}
            selectedShapeType={selectedShapeType}
            selectedStrokeColor={selectedStrokeColor}
            setSelectedStrokeColor={(color) => {
              setSelectedStrokeColor(color as StrokeColor);
            }}
            selectedStrokeWidth={selectedStrokeWidth}
            setSelectedStrokeWidth={setSelectedStrokeWidth}
            selectedStrokeVariant={selectedStrokeVariant}
            setSelectedStrokeVariant={(variant) => {
              setSelectedStrokeVariant(variant as StrokeVariant);
            }}
            selectedFillColor={selectedFillColor}
            setSelectedFillColor={(color) => {
              setSelectedFillColor(color as FillColor);
            }}
            selectedShapeSides={selectedShapeSides}
            setSelectedShapeSides={setSelectedShapeSides}
            selectedShapeRotation={selectedShapeRotation}
            setSelectedShapeRotation={setSelectedShapeRotation}
            selectedLeftArrowHead={selectedLeftArrowHead}
            setSelectedLeftArrowHead={(arrowHead) => {
              setSelectedLeftArrowHead(arrowHead as ArrowHeads);
            }}
            selectedRightArrowHead={selectedRightArrowHead}
            setSelectedRightArrowHead={(arrowHead) => {
              setSelectedRightArrowHead(arrowHead as ArrowHeads);
            }}
            selectedFontSize={selectedFontSize}
            setSelectedFontSize={setSelectedFontSize}
            selectedFontFamily={selectedFontFamily}
            setSelectedFontFamily={setSelectedFontFamily}
          />
        )}
      <UndoRedoCard />
      <ToolsCard onToolSelect={setSelectedTool} selectedTool={selectedTool} />
      <IconCard />
      <GithubCard />
      <ExportCard getCanvasData={getCanvasData} />
      <DarkSwitch />

      <canvas
        style={{
          background: theme === Theme.Dark ? '#21242c' : '#f9fafb',
        }}
        className={'h-full w-full'}
        ref={canvasRef}
        onMouseMove={handleMouseMove}
        onMouseDown={handleMouseDown}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onTouchMove={onTouchMove}
        onTouchStart={() => {
          onTouchStart();
        }}
        onTouchEnd={onTouchEnd}
      />
    </div>
  );
}
