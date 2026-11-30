// Title of the viewer's collapsed "approach" section, named for the kind of task on screen (detectedContentType in
// shared/analysis-contract.json), so "Issues" shows for a code review instead of "Steps".
// Loaded as a plain <script> in the browser (global `SectionTitles`) and with require() in the Node tests.
(function exportSectionTitles(root) {
  /** Coding challenges and any task without its own title below. */
  const DEFAULT_TITLE = "Steps";
  const TITLES_BY_CONTENT_TYPE = {
    code_review: "Issues",
    code_fix: "What to fix",
    system_design: "Main parts",
    multiple_choice: "Why not the others",
  };

  /** Title of the approach section for an analysis of kind `contentType`. */
  function approachTitle(contentType) {
    return TITLES_BY_CONTENT_TYPE[contentType] || DEFAULT_TITLE;
  }

  const api = { approachTitle };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.SectionTitles = api;
  }
})(typeof window === "undefined" ? globalThis : window);
