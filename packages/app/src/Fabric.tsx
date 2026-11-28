import { ErasePipeline, EraserBrush } from '@erase2d/fabric';
import * as fabric from 'fabric';
import { useCallback, useEffect, useRef } from 'react';
import { Canvas } from '../src/Canvas';
import { useIsTransparentWorker } from '../src/useIsTransparentWorker';
import { useStore } from './Store';

export default function FabricPage() {
  const { canvas: ref, tool, removeFullyErased, setActiveObject } = useStore();
  const isTransparent = useIsTransparentWorker();
  /**
   * One serial/cancelable commit→detect→remove chain per canvas.
   * Survives tool changes (so pending chains can be canceled explicitly)
   * and is disposed together with the canvas.
   */
  const pipelineRef = useRef<ErasePipeline | null>(null);
  const workerRef = useRef<typeof isTransparent>(isTransparent);
  workerRef.current = isTransparent;

  const onLoad = useCallback(
    (canvas: fabric.Canvas) => {
      canvas.setDimensions({
        width: window.innerWidth,
        height: window.innerHeight,
      });
      canvas.setViewportTransform(
        fabric.util.createTranslateMatrix(canvas.width / 2, canvas.height / 2),
      );

      const eraser = (canvas.freeDrawingBrush = new EraserBrush(canvas));
      eraser.width = 30;

      const group = 'deep';
      const rect = new fabric.Rect({
        width: 500,
        height: 200,
        fill: 'blue',
        erasable: true,
        clipPath: new fabric.Circle({
          left: -150,
          top: -50,
          radius: 50,
          inverted: true,
        }),
      });
      const circle = new fabric.Circle({
        radius: 50,
        fill: 'magenta',
        erasable: true,
      });
      const objects = [
        new fabric.Rect({
          width: 100,
          height: 100,
          fill: 'blue',
          erasable: true,
        }),
        new fabric.Rect({
          width: 100,
          height: 100,
          left: 50,
          top: 50,
          fill: 'magenta',
          erasable: false,
        }),
        new fabric.Circle({
          radius: 200,
          /*opacity: 0.8,*/ fill: 'rgba(255,255,0,0.4)',
          erasable: false,
        }),
        new fabric.Rect({
          width: 100,
          height: 100,
          left: 100,
          top: 100,
          fill: 'red',
          erasable: false,
          opacity: 0.8,
        }),
        new fabric.Rect({
          width: 100,
          height: 100,
          left: 0,
          top: 100,
          fill: 'red',
          erasable: false,
        }),
        new fabric.Circle({
          radius: 50,
          left: 100,
          top: 100,
          fill: 'cyan',
          erasable: true,
          shadow: new fabric.Shadow({
            offsetX: 20,
            offsetY: 20,
            color: 'rgba(255,0,0,0.3)',
          }),
        }),
        new fabric.Group(
          [
            new fabric.Circle({
              radius: 50,
              left: 0,
              top: 100,
              fill: 'cyan',
              clipPath: new fabric.Circle({
                radius: 50,
                left: -25,
                top: -25,
              }),
            }),
          ],
          {
            erasable: !!group,
            subTargetCheck: true,
            interactive: true,
            clipPath: new fabric.Circle({
              radius: 50,
              left: 25,
              top: 25,
            }),
          },
        ),
      ];

      const img = document.createElement('img');
      img.src = 'https://cdn.viva.org.uk/wp-content/uploads/2020/08/Horses.jpg';
      canvas.backgroundImage = new fabric.FabricImage(img, { erasable: false });

      canvas.add(
        rect,
        ...(!!group
          ? [
              new fabric.Group(objects, {
                erasable: group,
                subTargetCheck: true,
                interactive: true,
              }),
            ]
          : objects),
        circle,
      );

      const animate = (toState: number) => {
        rect.animate(
          { scaleX: Math.max(toState, 0.1) * 2 },
          {
            onChange: () => {
              rect.setCoords();
              canvas.renderAll();
            },
            onComplete: () => animate(Number(!toState)),
            duration: 1000,
            easing: toState
              ? fabric.util.ease.easeInOutQuad
              : fabric.util.ease.easeInOutSine,
          },
        );
      };
      animate(1);
    },
    [ref],
  );

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) {
      return;
    }
    const brush = (canvas.freeDrawingBrush =
      tool === 'draw'
        ? new fabric.PencilBrush(canvas)
        : new EraserBrush(canvas));
    brush.width = 30;
    brush instanceof EraserBrush && (brush.inverted = tool === 'undo');
    canvas.isDrawingMode = tool !== 'select';
    return canvas.on(
      'path:created',
      ({ path }) => tool === 'draw' && (path.erasable = true),
    );
  }, [ref, tool]);

  // create (and dispose) the pipeline together with the canvas
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) {
      return;
    }
    const pipeline = new ErasePipeline(canvas);
    pipelineRef.current = pipeline;
    return () => {
      // unmount: abort every pending detection; no stale removal may land
      pipeline.dispose();
      pipelineRef.current = null;
    };
  }, [ref]);

  // switching tools invalidates any chain that has not finished yet
  useEffect(() => {
    const pipeline = pipelineRef.current;
    pipeline?.cancel();
    return () => pipeline?.cancel();
  }, [tool]);

  useEffect(() => {
    const canvas = ref.current;
    if (
      !canvas ||
      !removeFullyErased ||
      (tool !== 'erase' && tool !== 'undo') ||
      !(canvas.freeDrawingBrush instanceof EraserBrush)
    ) {
      return;
    }
    const eraser = canvas.freeDrawingBrush;
    const pipeline = pipelineRef.current;

    // a new stroke supersedes whatever is still in flight: its commit and
    // its detections are aborted and their results can never remove anything
    const offStart = eraser.on('start', () => {
      pipeline?.cancel();
    });

    const offEnd = eraser.on('end', (e) => {
      // stop the brush from committing itself; the pipeline owns the
      // atomic commit → detection → removal chain
      e.preventDefault();
      const { path, targets } = e.detail;
      if (!targets.length) {
        return;
      }
      pipeline?.run({
        targets,
        commit: (signal) => eraser.commit({ path, targets }, signal),
        // worker (re)creation, timeout and main-thread fallback live in the
        // hook; the pipeline only supplies its cancelation signal
        check: (object, signal) =>
          workerRef.current(object, signal),
      });
    });

    return () => {
      offStart();
      offEnd();
    };
  }, [ref, tool, removeFullyErased]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) {
      return;
    }
    const disposers = (
      ['selection:created', 'selection:updated', 'selection:cleared'] as const
    ).map((ev) =>
      canvas.on(ev, () => setActiveObject(canvas.getActiveObject())),
    );
    return () => disposers.forEach((d) => d());
  }, [ref, tool]);

  return <Canvas ref={ref} onLoad={onLoad} />;
}
