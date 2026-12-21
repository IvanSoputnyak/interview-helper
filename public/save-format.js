// Text for the viewer's Save button: Save answers at once; an answer not explained yet is explained afterwards.
// Loaded as a plain <script> in the browser (global `SaveFormat`) and with require() in the Node tests.
(function exportSaveFormat(root) {
  /** Status line after Save, from the server's reply `{ updated, explaining }`. */
  function saveResultText({ updated, explaining }) {
    const saved = updated ? "Saved copy updated." : "Saved.";
    return explaining ? `${saved} Adding the explanation…` : saved;
  }

  /** Status line once the explanation started after Save is stored or has failed ("saved:explained"). */
  function savedExplainedText({ explained, error }) {
    return explained ? "Saved with the explanation." : `Saved, but the explanation failed: ${error}`;
  }

  const api = { saveResultText, savedExplainedText };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.SaveFormat = api;
  }
})(typeof window === "undefined" ? globalThis : window);
