// Text for the viewer's long-question buttons: Capture saves the shared screen, "Analyze N screens" sends them all.
// Loaded as a plain <script> in the browser (global `CapturesFormat`) and with require() in the Node tests.
(function exportCapturesFormat(root) {
  /** "1 screen" or "N screens". */
  function screensText(count) {
    return `${count} ${count === 1 ? "screen" : "screens"}`;
  }

  /** Label of the button that analyzes the `count` saved screens together. */
  function analyzeCapturesLabel(count) {
    return `Analyze ${screensText(count)}`;
  }

  /** Label of the button that checks the design on the `count` saved screens together. */
  function designCapturesLabel(count) {
    return `Design check ${screensText(count)}`;
  }

  /** Status line after Capture, from the server's reply `{ count, saved }`. */
  function captureResultText({ count, saved }) {
    if (!saved) {
      return "Same as the last saved screen: scroll first.";
    }
    return `Saved screen ${count}. Scroll, then Capture again or Analyze.`;
  }

  const api = { analyzeCapturesLabel, captureResultText, designCapturesLabel };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.CapturesFormat = api;
  }
})(typeof window === "undefined" ? globalThis : window);
