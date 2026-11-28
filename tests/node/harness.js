// Shared helpers for the State size-state tests.
//
// The test file is executed in a fresh child process per test case (see
// run-tests.js), which gives every test an isolated module registry, DOM
// globals and emglvis mock with zero cross-test leakage.
//
// No test framework and no new dependencies: only Node built-ins.

const path = require("path");
const Module = require("module");

const dom = require("./mock-dom");
dom.installGlobals();

const mockEmglvis = require("./mock-emglvis");

const indexPath = path.resolve(__dirname, "..", "..", "src", "index.js");

// intercept the LFS-only "./glvis" dependency with the controllable mock
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "./glvis" && parent && parent.filename === indexPath) {
    return mockEmglvis;
  }
  return originalLoad.call(this, request, parent, isMain);
};

const glvis = require(indexPath);

function assert(condition, message) {
  if (!condition) {
    throw new Error(`assertion failed: ${message}`);
  }
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `assertion failed: ${message} — expected ${JSON.stringify(
        expected
      )}, got ${JSON.stringify(actual)}`
    );
  }
}

async function flushTurns(n) {
  for (let i = 0; i < n; i++) {
    await Promise.resolve();
  }
}

function newState(width, height, canvas) {
  const div = new dom.MockElement("div");
  div.id = "test-div";
  return new glvis.State(div, width, height, canvas);
}

function pixelSize(logicalW, logicalH, dpr) {
  return [Math.floor(logicalW * dpr), Math.floor(logicalH * dpr)];
}

module.exports = {
  glvis,
  dom,
  mockEmglvis,
  flushTurns,
  assert,
  assertEqual,
  newState,
  pixelSize,
};
