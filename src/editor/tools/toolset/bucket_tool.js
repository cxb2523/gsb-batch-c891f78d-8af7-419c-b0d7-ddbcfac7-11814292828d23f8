import Color from "color";
import { BaseTool } from "../base_tool.js";
import { getPartFromCoords, getUV } from "../../layers/texture_utils.js";
import { getUVMap } from "../../model/uv.js";

const TRANSPARENT_COLOR = new Color("#000000").alpha(0);

class BucketTool extends BaseTool {
  constructor(config) {
    super(config, {
      id: "bucket",
      icon: "bucket",
      name: "Paint Bucket [G]",
      description: "Simple tool for filling large closed areas with a specific color.\nUse the left mouse button to fill, and the right mouse button to erase.",
      providesColor: true, // Whether or not drawing with this tool adds to recent colors.
      desktopLayout: true,
      mobileLayout: true,
    });
  }

  cursor = { x: 0, y: 0 };
  // Transient erase state for right-click erasing. Only lives for the
  // duration of a single stroke (down -> up); never written to the config,
  // so it cannot leak into later strokes or override the manual toggle.
  _eraseActive = false;

  down(toolData) {
    this._checkErase(toolData);

    const texture = toolData.texture;
    const point = toolData.getCoords();
    const color = this._isErasing() ? () => TRANSPARENT_COLOR : this.config.getColor.bind(this.config);
    const old_color = toolData.texture.getPixel({ x: point.x, y: point.y });

    this.cursor = point;

    switch (this.config.get("fillStyle")) {
      case "replace-color":
        this.draw_replace_color(texture, color, old_color);
        break;
      case "fill-face-connected":
        this.draw_face(texture, point, color, old_color, toolData.variant, false);
        break;
      case "fill-face-replace":
        this.draw_face(texture, point, color, old_color, toolData.variant, true);
        break;
      case "fill-cube-replace":
        this.draw_cube(texture, point, color, old_color, toolData.variant, true);
        break;
      case "fill-cube-connected":
      default:
        this.draw_cube(texture, point, color, old_color, toolData.variant, false);
        break;
    }

    return texture.toTexture();
  }

  move(toolData) {
    this._checkErase(toolData);
    const texture = toolData.texture;
    return texture.toTexture();
  }

  up() {
    super.up();
    this._eraseActive = false;
  }

  onDeselect() {
    // Tool was switched (possibly mid-stroke); drop any transient erase state.
    this._eraseActive = false;
  }

  draw_replace_color(texture, color, old_color) {
    const width = texture.canvas.width;
    const height = texture.canvas.height;
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        if (this.colorsMatch(texture.getPixel({ x, y }), old_color)) {
          texture.putPixel({ x, y }, color());
        }
      }
    }
  }

  // Fills the face under the given point. The face bounds come from the
  // model UV map (texture_utils), so no coordinates are hardcoded here.
  // `replace` fills the whole face; otherwise only connected matching pixels.
  draw_face(texture, point, color, old_color, variant, replace) {
    const part = getPartFromCoords(variant, point);
    if (!part) { return; }

    const face = getUV(variant, part);

    if (replace) {
      for (let x = face.x; x < face.x + face.width; x++) {
        for (let y = face.y; y < face.y + face.height; y++) {
          texture.putPixel({ x, y }, color());
        }
      }
      return;
    }

    const queue = [point];
    const visited = new Set();

    while (queue.length > 0) {
      const current = queue.pop();
      if (current.x < face.x || current.x >= face.x + face.width) continue;
      if (current.y < face.y || current.y >= face.y + face.height) continue;

      const key = `${current.x},${current.y}`;
      if (visited.has(key)) continue;
      visited.add(key);

      if (!this.colorsMatch(texture.getPixel(current), old_color)) continue;

      texture.putPixel(current, color());

      queue.push({ x: current.x + 1, y: current.y });
      queue.push({ x: current.x - 1, y: current.y });
      queue.push({ x: current.x, y: current.y + 1 });
      queue.push({ x: current.x, y: current.y - 1 });
    }
  }

  // Fills the cube under the given point. The cube's face rectangles come
  // from the model UV map (texture_utils), so no coordinates are hardcoded
  // here. `replace` fills the whole cube; otherwise only connected matching
  // pixels, flooding across the cube's faces.
  draw_cube(texture, point, color, old_color, variant, replace) {
    const part = getPartFromCoords(variant, point);
    if (!part) { return; }

    // Part keys look like "head_base_front"; strip the face to address the cube.
    const cube = part.split("_").slice(0, -1).join("_");
    const faces = getUVMap(variant, cube);
    const rects = Object.values(faces).map(face => this._normalizeRect(face));

    if (replace) {
      rects.forEach(rect => {
        for (let x = rect.x; x < rect.x + rect.width; x++) {
          for (let y = rect.y; y < rect.y + rect.height; y++) {
            texture.putPixel({ x, y }, color());
          }
        }
      });
      return;
    }

    // Derive the cube layout (used by the UV edge wrapping below) from the
    // face rectangles.
    const front = this._normalizeRect(faces.front);
    const top = this._normalizeRect(faces.top);
    const box = [front.width, front.height, top.height, front.x - top.height, top.y];

    this.draw_box_uv(box, texture, point, color, old_color, rects);
  }

  draw_box_uv([box_width, box_height, box_depth, offset_x, offset_y], texture, point, color, old_color, bounds) {
    if (!this._inBounds(point.x, point.y, bounds)) { return; }

    const queue = [point];
    const visited = new Set();
    const width = texture.canvas.width;
    const height = texture.canvas.height;
    let queue_length;
    let previous_queue_length;

    for (let i = 0; i<((box_width*box_height*2)+(box_width*box_depth*2)+(box_height*box_depth*2)); i++) {
      queue_length = queue.length;
      for (let j = 0; j < queue_length; j++) {
        const { x, y } = queue[j];
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        if (!this._inBounds(x, y, bounds)) continue;
        if (visited.has(`${x},${y}`)) continue;
        visited.add(`${x},${y}`);

        // The lines below limit the bucket tool from spilling over to other limbs and parts of the cube that aren't physically connected
        this.UV(x+1<=width&&!((x==(offset_x+box_depth+box_width-1)&&y>=offset_y&&y<=(offset_y+box_depth-1))||(x==(offset_x+box_depth+(box_width*2)-1)&&y>=offset_y&&y<=(offset_y+box_depth-1))||(x==(offset_x+(box_depth*2)+(box_width*2)-1)&&y>=(offset_y+box_depth)&&y<=(offset_y+box_depth+box_height-1))), { x: x + 1, y },texture,old_color,queue);
        this.UV(x-1>=0&&!((x==(offset_x+box_depth)&&y>=(offset_y)&&y<=(offset_y+box_depth-1))||(x==(offset_x+box_depth+box_width)&&y>=(offset_y)&&y<=(offset_y+box_depth-1))||(x==offset_x&&y>=(offset_y+box_depth)&&y<=(offset_y+box_depth+box_height-1))), { x: x - 1, y },texture,old_color,queue);
        this.UV(y+1<=height&&!((y==(offset_y+box_depth-1)&&x>=(offset_x+box_depth+box_width)&&x<=(offset_x+box_depth+(box_width*2)-1))||(y==(offset_y+box_depth+box_height-1)&&x>=offset_x&&x<=(offset_x+(box_width*2)+(box_depth*2)-1))), { x, y: y + 1 },texture,old_color,queue);
        this.UV(y-1>=0&&!((y==offset_y&&x>=(offset_x+box_depth)&&x<=(offset_x+box_depth+box_width*2))||(y==(offset_y+box_depth)&&x>=offset_x&&x<=(offset_x+box_depth-1))||(y==(offset_y+box_depth)&&x>=(offset_x+box_depth+box_width)&&x<=(offset_x+(box_depth*2)+(box_width*2)-1))), { x, y: y - 1 },texture,old_color,queue);

        // Left-Right UV
        this.UV(x==offset_x&&y>=(offset_y+box_depth)&&y<=(offset_y+box_depth+box_height-1), { x: (offset_x+(box_depth*2)+(box_width*2)-1), y },texture,old_color,queue);
        this.UV(x==(offset_x+(box_depth*2)+(box_width*2)-1)&&y>=(offset_y+box_depth)&&y<=(offset_y+box_depth+box_height-1), { x: offset_x, y },texture,old_color,queue);
        // 1st Top UV
        this.UV(x>=offset_x&&x<=(offset_x+box_depth)&&y==(offset_y+box_depth), { x: (offset_x+box_depth), y: (offset_y+(x-offset_x)) },texture,old_color,queue);
        this.UV(y>=offset_y&&y<=(offset_y+box_depth-1)&&x==(offset_x+box_depth), { x: (offset_x+(y-offset_y)), y: (offset_y+box_depth) },texture,old_color,queue);
        // 2nd Top UV
        this.UV(x>=(offset_x+box_depth+box_width)&&x<=(offset_x+(box_depth*2)+box_width-1)&&y==(offset_y+box_depth), { x: (offset_x+box_depth+box_width-1), y: (offset_y+((offset_x+(box_depth*2)+box_width-1)-x)) },texture,old_color,queue);
        this.UV(y>=offset_y&&y<=(offset_y+box_depth)&&x==(offset_x+box_depth+box_width-1), { x: (offset_x+((offset_y+(box_depth*2)+box_width-1)-y)), y: (offset_y+box_depth) },texture,old_color,queue);
        // 3rd Top UV
        this.UV(y==(offset_y+box_depth)&&x>=(offset_x+(box_depth*2)+box_width)&&x<=(offset_x+(box_depth*2)+(box_width*2)), { x: (offset_x*2+box_depth*3+box_width*2-x-1), y: offset_y },texture,old_color,queue);
        this.UV(y==offset_y&&x>=(offset_x+box_depth)&&x<=(offset_x+box_depth+box_width-1), { x: ((offset_x*2)+(box_depth*3)+(box_width*2)-x-1), y: (offset_y+box_depth) },texture,old_color,queue);
        // 1st Bottom UV
        this.UV(y==(offset_y+box_depth+box_height-1)&&x>=offset_x&&x<=(offset_x+box_depth-1), { x: (offset_x+box_depth+box_width), y: (offset_y+(x-offset_x)) },texture,old_color,queue);
        this.UV(x==(offset_x+box_depth+box_width)&&y>=offset_y&&y<=(offset_y+box_depth-1), { x: (offset_x+(y-offset_y)), y: (offset_y+box_depth+box_height-1) },texture,old_color,queue);
        // 2nd Bottom UV
        this.UV(y==(offset_y+box_depth+box_height-1)&&x>=(offset_x+box_depth)&&x<=(offset_x+box_depth+box_width-1), { x: (x+(box_width)), y: (offset_y+box_depth-1) },texture,old_color,queue);
        this.UV(y==(offset_y+box_depth-1)&&x>=(offset_x+box_depth+box_width)&&x<=(offset_x+box_depth+(box_width*2)-1), { x: (x-(box_width)), y: (offset_y+box_depth+box_height-1) },texture,old_color,queue);
        // 3rd Bottom UV
        this.UV(y==(offset_y+box_depth+box_height-1)&&x>=(offset_x+box_depth+box_width)&&x<=(offset_x+(box_depth*2)+box_width-1), { x: (x+(box_width)), y: (offset_y+box_depth-1) },texture,old_color,queue);
        this.UV(x==(offset_x+box_depth+box_width*2-1)&&y>=offset_y&&y<=(offset_y+box_depth-1), { x: (offset_x+box_depth*2+box_width+(offset_y-y-1)), y: (offset_y+box_depth+box_height-1) },texture,old_color,queue);
        // 4th Bottom UV
        this.UV(y==(offset_y+box_depth+box_height-1)&&x>=(offset_x+box_depth*2+box_width)&&x<=(offset_x+(box_depth*2)+(box_width*2)-1), { x: (offset_x*2 + box_depth*3 + box_width*3 - x - 1), y: offset_y },texture,old_color,queue);
        this.UV(y==offset_y&&x>=(offset_x+box_depth+box_width)&&x<=(offset_x+box_depth+box_width*2-1), { x: (offset_x*2 + box_depth*3 + box_width*3 - x - 1), y: (offset_y+box_depth+box_height-1) },texture,old_color,queue);
      }
      if (previous_queue_length === queue.length){
        break;
      }
      previous_queue_length = queue.length;
    }
    for (let i = 0; i < queue.length; i++) {
      if (!this._inBounds(queue[i].x, queue[i].y, bounds)) continue;
      texture.putPixel({ x:queue[i].x, y:queue[i].y }, color());
    }
  }

  _normalizeRect([x, y, width, height]) {
    if (width < 0) {
      x += width;
      width *= -1;
    }
    if (height < 0) {
      y += height;
      height *= -1;
    }
    return { x, y, width, height };
  }

  _inBounds(x, y, rects) {
    return rects.some(rect => (
      x >= rect.x && x < rect.x + rect.width &&
      y >= rect.y && y < rect.y + rect.height
    ));
  }



  colorsMatch(c1, c2) {
    const tolerance = 0.01*255;
    const alpha_tolerance = 0.05;
    return (
      c1 && c2 &&
      c1.red()-tolerance <= c2.red() && c1.red()+tolerance >= c2.red() &&
      c1.green()-tolerance <= c2.green() && c1.green()+tolerance >= c2.green() &&
      c1.blue()-tolerance <= c2.blue() && c1.blue()+tolerance >= c2.blue() &&
      c1.alpha()-alpha_tolerance <= c2.alpha() && c1.alpha()+alpha_tolerance >= c2.alpha()
    );
  }

  UV(area,move_to,texture,old_color,queue){
    if (area&&this.colorsMatch(texture.getPixel(move_to), old_color)&&!queue.includes(move_to)) {
      queue.push(move_to);
    }
  }

  _isErasing() {
    return this._eraseActive || this.config.get("bucketErase", false);
  }

  _checkErase(toolData) {
    // Right mouse button erases for the duration of this stroke only.
    if (toolData.button === 2) {
      this._eraseActive = true;
    }
  }
}

export default BucketTool;
