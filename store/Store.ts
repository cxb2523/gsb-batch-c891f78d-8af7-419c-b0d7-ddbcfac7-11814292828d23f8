import PenModel from '@/models/pen.model';
import LineModel from '@/models/line.model';
import EllipseModel from '@/models/ellipse.model';
import ArrowModel from '@/models/arrow.model';
import PolygonModel from '@/models/polygon.model';
import TextModel from '@/models/text.model';
import { Tools } from '@/enums/Tools';
import BaseModel from '@/models/base.model';
import ImageModel from '@/models/image.model';
import { Theme } from '@/enums/Theme';
import ThemeService from '@/services/theme.service';

export type Shape =
  | PenModel
  | LineModel
  | EllipseModel
  | ArrowModel
  | PolygonModel
  | TextModel
  | ImageModel;

class Store {
  static allShapes: Shape[] = [];

  /**
   * True while the canvas is being rebuilt after a viewport change. Interaction code checks this
   * flag to avoid writing half finished gestures captured with the old coordinate basis into the
   * undo/redo history.
   */
  static isCanvasResizing = false;

  static getFilter(shape: Shape) {
    //get all filters for shapes
    switch (shape.constructor) {
      case PenModel:
        const pen = shape as PenModel;
        return pen.path.length > 1;
      case LineModel:
      case EllipseModel:
      case ArrowModel:
      case PolygonModel:
        const line = shape as BaseModel;
        return line.x1 !== line.x2 || line.y1 !== line.y2;
      case TextModel:
        const text = shape as TextModel;
        return text.text.length > 0;
      case ImageModel:
        const image = shape as ImageModel;
        return image.x1 !== image.x2 || image.y1 !== image.y2;
      default:
        return false;
    }
  }

  static filterEmptyShapes(selectedTool: Tools) {
    //filter all empty shapes except that is selected

    for (let i = this.allShapes.length - 1; i >= 0; i--) {
      const shape = this.allShapes[i];
      let condition = false;

      const filter = this.getFilter(shape);

      switch (shape.constructor) {
        case PenModel:
          condition = selectedTool === Tools.Pen || filter;
          break;
        case LineModel:
          condition = selectedTool === Tools.Line || filter;
          break;
        case EllipseModel:
          condition = selectedTool === Tools.Ellipse || filter;
          break;
        case ArrowModel:
          condition = selectedTool === Tools.Arrow || filter;
          break;
        case PolygonModel:
          condition = selectedTool === Tools.Polygon || filter;
          break;
        case TextModel:
          condition = selectedTool === Tools.Text || filter;
          break;
        case ImageModel:
          condition = selectedTool === Tools.Image || filter;
          break;
        default:
          condition = false;
      }

      if (!condition) {
        this.allShapes.splice(i, 1);
      }
    }
  }

  static drawAllShapes(ctx: CanvasRenderingContext2D) {
    //draw all shapes
    this.allShapes.forEach((shape) => {
      switch (shape.constructor) {
        case PenModel:
          PenModel.drawStoredPen(ctx, shape as PenModel);
          break;
        case LineModel:
          LineModel.drawStoredLine(ctx, shape as LineModel);
          break;
        case EllipseModel:
          EllipseModel.drawStoredEllipse(ctx, shape as EllipseModel);
          break;
        case ArrowModel:
          ArrowModel.drawStoredArrow(ctx, shape as ArrowModel);
          break;
        case PolygonModel:
          PolygonModel.drawStoredPolygon(ctx, shape as PolygonModel);
          break;
        case TextModel:
          TextModel.drawStoredText(ctx, shape as TextModel);
          break;
        case ImageModel:
          ImageModel.drawStoredImage(ctx, shape as ImageModel);
          break;
        default:
          break;
      }
    });
  }

  /**
   * @description Scales a shape into a new canvas coordinate space.
   * Every shape object is registered in `visited` so that objects shared between
   * the store and the undo/redo stacks (a CREATE event holds a live reference to
   * the shape in the store) are only transformed once.
   * @param shape The shape to scale
   * @param sx Horizontal scale factor
   * @param sy Vertical scale factor
   * @param sizeScale Scale factor used for sizes that cannot be scaled per axis (font size)
   * @param visited Set of already transformed objects
   */
  static scaleShape(
    shape: Shape,
    sx: number,
    sy: number,
    sizeScale: number,
    visited: WeakSet<object>
  ) {
    if (!shape || visited.has(shape)) return;
    visited.add(shape);

    switch (shape.constructor) {
      case PenModel: {
        //the bounding box of a pen stores path indexes, only the path holds coordinates
        const pen = shape as PenModel;
        pen.path.forEach((point) => {
          point.x *= sx;
          point.y *= sy;
        });
        pen.strokeWidth *= sizeScale;
        break;
      }
      case LineModel:
      case EllipseModel:
      case ArrowModel:
      case PolygonModel: {
        const baseShape = shape as BaseModel;
        baseShape.x1 *= sx;
        baseShape.y1 *= sy;
        baseShape.x2 *= sx;
        baseShape.y2 *= sy;
        baseShape.strokeWidth *= sizeScale;
        break;
      }
      case TextModel: {
        const text = shape as TextModel;
        text.x *= sx;
        text.y *= sy;
        text.fontSize *= sizeScale;
        break;
      }
      case ImageModel: {
        //x1/y1 is the top left corner and x2/y2 is the width/height of the image
        const image = shape as ImageModel;
        image.x1 *= sx;
        image.y1 *= sy;
        image.x2 *= sx;
        image.y2 *= sy;
        break;
      }
      default:
        break;
    }
  }

  /**
   * @description Scales every stored shape into the new canvas coordinate space.
   * @param sx Horizontal scale factor
   * @param sy Vertical scale factor
   * @param sizeScale Scale factor used for sizes that cannot be scaled per axis
   * @param visited Objects that were already transformed
   */
  static scaleAllShapes(
    sx: number,
    sy: number,
    sizeScale: number,
    visited: WeakSet<object> = new WeakSet<object>()
  ) {
    this.allShapes.forEach((shape) => this.scaleShape(shape, sx, sy, sizeScale, visited));
  }

  static changeTheme(theme: Theme, parentDiv: HTMLElement) {
    //change all shapes themes
    this.allShapes.forEach((shape) => {
      ThemeService.changeShapesTheme(shape, theme);
    });
    TextModel.changeHtmlTextTheme(parentDiv, theme);
  }
}

export default Store;
