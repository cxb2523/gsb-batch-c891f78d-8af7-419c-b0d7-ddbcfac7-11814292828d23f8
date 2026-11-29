/**
 * bhop_ascent - renderer
 *
 * A tiny WebGL renderer. Draws the pad course as extruded boxes with a simple
 * directional + ambient lighting model, plus a sky gradient. It only reads
 * snapshots; it never mutates simulation state.
 */
(function (root) {
  'use strict';

  function createRenderer(canvas, course) {
    var gl = canvas.getContext('webgl', { antialias: true, alpha: false }) ||
             canvas.getContext('experimental-webgl', { antialias: true, alpha: false });
    if (!gl) return null;

    var vsSource = [
      'attribute vec3 aPos;',
      'attribute vec3 aNormal;',
      'attribute vec3 aColor;',
      'uniform mat4 uViewProj;',
      'uniform vec3 uCenter;',
      'uniform float uHalfExtent;',
      'varying vec3 vNormal;',
      'varying vec3 vColor;',
      'varying float vHeight;',
      'void main() {',
      '  vec4 clip = uViewProj * vec4(aPos, 1.0);',
      '  gl_Position = clip;',
      '  vNormal = aNormal;',
      '  vColor = aColor;',
      '  vHeight = aPos.y - uCenter.y;',
      '}'
    ].join('\n');

    var fsSource = [
      'precision mediump float;',
      'varying vec3 vNormal;',
      'varying vec3 vColor;',
      'varying float vHeight;',
      'uniform vec3 uLightDir;',
      'uniform vec3 uFogColor;',
      'uniform float uFogNear;',
      'uniform float uFogFar;',
      'uniform float uCamDist;',
      'void main() {',
      '  vec3 n = normalize(vNormal);',
      '  float diff = max(dot(n, uLightDir), 0.0);',
      '  float shade = 0.36 + 0.64 * diff;',
      '  vec3 col = vColor * shade;',
      '  // faint rim on top faces',
      '  if (n.y > 0.5) col += vColor * 0.10;',
      '  float fog = clamp((uCamDist - uFogNear) / (uFogFar - uFogNear), 0.0, 0.82);',
      '  gl_FragColor = vec4(mix(col, uFogColor, fog), 1.0);',
      '}'
    ].join('\n');

    var vs = compile(gl, gl.VERTEX_SHADER, vsSource);
    var fs = compile(gl, gl.FRAGMENT_SHADER, fsSource);
    var program = gl.createProgram();
    if (!vs || !fs) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;

    // Fullscreen gradient sky, drawn first with depth writes off.
    var skyVs = compile(gl, gl.VERTEX_SHADER, [
      'attribute vec2 aPos;',
      'varying vec2 vUv;',
      'void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 1.0, 1.0); }'
    ].join('\n'));
    var skyFs = compile(gl, gl.FRAGMENT_SHADER, [
      'precision mediump float;',
      'varying vec2 vUv;',
      'uniform vec2 uHorizon;',
      'void main() {',
      '  float t = clamp(vUv.y, 0.0, 1.0);',
      '  vec3 bottom = vec3(0.035, 0.045, 0.075);',
      '  vec3 mid = vec3(0.075, 0.105, 0.17);',
      '  vec3 top = vec3(0.02, 0.03, 0.06);',
      '  vec3 col = t < 0.5 ? mix(bottom, mid, t * 2.0) : mix(mid, top, (t - 0.5) * 2.0);',
      '  float glow = exp(-pow((vUv.x - uHorizon.x) * 2.2, 2.0) - pow((vUv.y - uHorizon.y) * 3.5, 2.0));',
      '  col += vec3(0.10, 0.20, 0.34) * glow * 0.7;',
      '  gl_FragColor = vec4(col, 1.0);',
      '}'
    ].join('\n'));
    var skyProgram = gl.createProgram();
    if (!skyVs || !skyFs) return null;
    gl.attachShader(skyProgram, skyVs);
    gl.attachShader(skyProgram, skyFs);
    gl.linkProgram(skyProgram);
    if (!gl.getProgramParameter(skyProgram, gl.LINK_STATUS)) return null;
    var skyPosLoc = gl.getAttribLocation(skyProgram, 'aPos');
    var skyHorizonLoc = gl.getUniformLocation(skyProgram, 'uHorizon');
    var skyBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, skyBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

    gl.useProgram(program);

    var loc = {
      aPos: gl.getAttribLocation(program, 'aPos'),
      aNormal: gl.getAttribLocation(program, 'aNormal'),
      aColor: gl.getAttribLocation(program, 'aColor'),
      uViewProj: gl.getUniformLocation(program, 'uViewProj'),
      uCenter: gl.getUniformLocation(program, 'uCenter'),
      uHalfExtent: gl.getUniformLocation(program, 'uHalfExtent'),
      uLightDir: gl.getUniformLocation(program, 'uLightDir'),
      uFogColor: gl.getUniformLocation(program, 'uFogColor'),
      uFogNear: gl.getUniformLocation(program, 'uFogNear'),
      uFogFar: gl.getUniformLocation(program, 'uFogFar'),
      uCamDist: gl.getUniformLocation(program, 'uCamDist')
    };

    var mesh = buildCourseMesh(gl, course);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clearColor(0.05, 0.06, 0.09, 1.0);
    gl.uniform3f(loc.uLightDir, 0.42, 0.82, 0.38);
    gl.uniform3f(loc.uFogColor, 0.05, 0.06, 0.09);

    function compile(glc, type, src) {
      var sh = glc.createShader(type);
      glc.shaderSource(sh, src);
      glc.compileShader(sh);
      if (!glc.getShaderParameter(sh, glc.COMPILE_STATUS)) {
        // eslint-disable-next-line no-console
        console.error(glc.getShaderInfoLog(sh));
        return null;
      }
      return sh;
    }

    function resize() {
      var dpr = Math.min(root.devicePixelRatio || 1, 2);
      var w = Math.floor(canvas.clientWidth * dpr);
      var h = Math.floor(canvas.clientHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
    }

    return {
      gl: gl,
      resize: resize,
      draw: function (camera, viewMatrix, projectionMatrix) {
        resize();
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

        // Sky first: depth test off, write nothing.
        gl.useProgram(skyProgram);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
        gl.bindBuffer(gl.ARRAY_BUFFER, skyBuf);
        gl.enableVertexAttribArray(skyPosLoc);
        gl.vertexAttribPointer(skyPosLoc, 2, gl.FLOAT, false, 0, 0);
        gl.uniform2f(skyHorizonLoc, 0.5 + Math.sin(camera.yaw || 0) * 0.06, 0.62);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(true);

        gl.useProgram(program);
        var viewProj = mat4Multiply(projectionMatrix, viewMatrix);
        gl.uniformMatrix4fv(loc.uViewProj, false, viewProj);
        gl.uniform3f(loc.uCenter, camera.x, camera.y, camera.z);
        var camDist = Math.max(0, camera.distanceToCourse || 0);
        gl.uniform1f(loc.uCamDist, camDist);
        gl.uniform1f(loc.uFogNear, 900);
        gl.uniform1f(loc.uFogFar, 4200);

        bindAttribute(mesh.positions, loc.aPos, 3);
        bindAttribute(mesh.normals, loc.aNormal, 3);
        bindAttribute(mesh.colors, loc.aColor, 3);
        gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
      }
    };

    function bindAttribute(buffer, location, size) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
    }
  }

  function buildCourseMesh(gl, course) {
    var positions = [];
    var normals = [];
    var colors = [];
    for (var i = 0; i < course.boxes.length; i++) {
      var box = course.boxes[i];
      var pad = course.pads[i];
      var c = pad.color || [0.2, 0.7, 0.9];
      var tintTop = [c[0] * 1.06, c[1] * 1.06, c[2] * 1.06];
      var tintSide = [c[0] * 0.72, c[1] * 0.72, c[2] * 0.72];
      var tintBottom = [c[0] * 0.4, c[1] * 0.4, c[2] * 0.4];
      addBox(positions, normals, colors, box.min, box.max, tintTop, tintSide, tintBottom);
    }
    return {
      positions: upload(gl, positions),
      normals: upload(gl, normals),
      colors: upload(gl, colors),
      count: positions.length / 3
    };
  }

  function upload(gl, arr) {
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(arr), gl.STATIC_DRAW);
    return buf;
  }

  function addQuad(pos, nor, col, a, b, c, d, n, color) {
    // two triangles a-b-c, a-c-d, all CCW when viewed from outside
    push(pos, a); push(pos, b); push(pos, c);
    push(pos, a); push(pos, c); push(pos, d);
    for (var i = 0; i < 6; i++) { push(nor, n); push(col, color); }
  }

  function push(arr, v) {
    arr.push(v[0], v[1], v[2]);
  }

  function addBox(pos, nor, col, min, max, top, side, bottom) {
    var x0 = min.x, y0 = min.y, z0 = min.z;
    var x1 = max.x, y1 = max.y, z1 = max.z;
    // top (+Y)
    addQuad(pos, nor, col,
      [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], top);
    // bottom (-Y)
    addQuad(pos, nor, col,
      [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], bottom);
    // +Z
    addQuad(pos, nor, col,
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], side);
    // -Z
    addQuad(pos, nor, col,
      [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], side);
    // +X
    addQuad(pos, nor, col,
      [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], side);
    // -X
    addQuad(pos, nor, col,
      [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], side);
  }

  // -------------------------------------------------------------------------
  // Minimal mat4 helpers (column-major, as WebGL expects)
  // -------------------------------------------------------------------------
  function mat4Identity() {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }

  function mat4Multiply(a, b) {
    // returns a * b
    var out = new Float32Array(16);
    for (var c = 0; c < 4; c++) {
      for (var r = 0; r < 4; r++) {
        var sum = 0;
        for (var k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
        out[c * 4 + r] = sum;
      }
    }
    return out;
  }

  function mat4Perspective(fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2);
    var nf = 1 / (near - far);
    var out = new Float32Array(16);
    out[0] = f / aspect;
    out[5] = f;
    out[10] = (far + near) * nf;
    out[11] = -1;
    out[14] = 2 * far * near * nf;
    return out;
  }

  function mat4LookAt(eye, target, up) {
    var zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    var zl = Math.hypot(zx, zy, zz) || 1;
    zx /= zl; zy /= zl; zz /= zl;
    var xx = up[1] * zz - up[2] * zy;
    var xy = up[2] * zx - up[0] * zz;
    var xz = up[0] * zy - up[1] * zx;
    var xl = Math.hypot(xx, xy, xz) || 1;
    xx /= xl; xy /= xl; xz /= xl;
    var yx = zy * xz - zz * xy;
    var yy = zz * xx - zx * xz;
    var yz = zx * xy - zy * xx;
    var out = new Float32Array(16);
    out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
    out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
    out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
    out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
    out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
    out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
    out[15] = 1;
    return out;
  }

  var api = {
    createRenderer: createRenderer,
    mat4Identity: mat4Identity,
    mat4Multiply: mat4Multiply,
    mat4Perspective: mat4Perspective,
    mat4LookAt: mat4LookAt
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  root.BhopRender = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
