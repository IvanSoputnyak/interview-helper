// When the viewer offers Brute force (the simplest "try everything" version of the code on screen), and its messages.
// Loaded as a plain <script> in the browser (global `BruteForceFormat`) and with require() in Node (server and tests).
(function exportBruteForceFormat(root) {
  const SHOWN_BELOW_TEXT = "Brute force below.";
  const NO_BRUTE_FORCE_TEXT = "No separate brute-force version for this task.";

  /** Only an answer with code has a brute-force version (a design or multiple-choice answer has none). */
  function canBruteForce(answer) {
    return Boolean((answer.codeSnippet || "").trim());
  }

  /** Status line after Brute force; without code the model's summary says why there is no separate version. */
  function bruteForceResultText(bruteForce) {
    return canBruteForce(bruteForce) ? SHOWN_BELOW_TEXT : bruteForce.summary || NO_BRUTE_FORCE_TEXT;
  }

  const api = { bruteForceResultText, canBruteForce };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.BruteForceFormat = api;
  }
})(typeof window === "undefined" ? globalThis : window);
