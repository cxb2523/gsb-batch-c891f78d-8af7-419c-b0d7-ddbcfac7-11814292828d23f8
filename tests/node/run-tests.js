// Runs every test case in its own fresh Node child process, so module
// state, the emglvis mock and the DOM globals can never leak between tests.
// Usage: node tests/node/run-tests.js
// No dependencies beyond Node built-ins.

const path = require("path");
const { spawnSync } = require("child_process");

const testFile = path.resolve(__dirname, "test-state-size.js");
const { tests } = require(testFile);

let passed = 0;
let failed = 0;

for (const t of tests) {
  const result = spawnSync(process.execPath, [testFile, t.name], {
    encoding: "utf8",
  });
  const lastLine = result.stdout.trim().split(/\r?\n/).pop();
  const ok = result.status === 0 && lastLine === "PASS";
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${t.name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${t.name}`);
    if (result.stdout) {
      console.log(
        result.stdout
          .split("\n")
          .map((l) => `        ${l}`)
          .join("\n")
      );
    }
    if (result.stderr) {
      console.log(
        result.stderr
          .split("\n")
          .filter(Boolean)
          .filter((l) => !/^\s+at\s/.test(l))
          .map((l) => `        ${l}`)
          .join("\n")
      );
    }
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exitCode = 1;
}
