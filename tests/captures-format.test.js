const test = require("node:test");
const assert = require("node:assert/strict");

const { analyzeCapturesLabel, captureResultText, designCapturesLabel } = require("../public/captures-format");

test("the analyze button names one saved screen in the singular", () => {
  assert.equal(analyzeCapturesLabel(1), "Analyze 1 screen");
});

test("the analyze button names several saved screens in the plural", () => {
  assert.equal(analyzeCapturesLabel(3), "Analyze 3 screens");
});

test("a saved screen says which number it is and what to do next", () => {
  assert.equal(captureResultText({ count: 2, saved: true }), "Saved screen 2. Scroll, then Capture again or Analyze.");
});

test("a screen that was not saved says to scroll first", () => {
  assert.equal(captureResultText({ count: 2, saved: false }), "Same as the last saved screen: scroll first.");
});

test("the design check button names one saved screen in the singular", () => {
  assert.equal(designCapturesLabel(1), "Design check 1 screen");
});

test("the design check button names several saved screens in the plural", () => {
  assert.equal(designCapturesLabel(6), "Design check 6 screens");
});
