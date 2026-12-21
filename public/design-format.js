// Sections of a Design check answer (fields of systemDesign in shared/analysis-contract.json), in the order the
// phone shows them, and the same answer as plain text for the Mac app's History and Copy as text.
// Loaded as a plain <script> in the browser (global `DesignFormat`) and with require() in Node (server and tests).
(function exportDesignFormat(root) {
  const DESIGN_KIND = "design";
  /** Display order; folded sections start closed on the phone. The task itself (question) is not shown, as for coding. */
  const SECTIONS = [
    { key: "seen", title: "I see", folded: false },
    { key: "summary", title: "Verdict", folded: false },
    { key: "addNext", title: "Add next", folded: false },
    { key: "issues", title: "Issues", folded: false },
    { key: "stillToDo", title: "Still to do", folded: false },
    { key: "fullDesign", title: "Full design", folded: true },
    { key: "followUps", title: "Likely follow-ups", folded: true },
  ];
  /** The Mac app shows the verdict as the answer's summary, so its text leaves this section out. */
  const MAC_SUMMARY_KEY = "summary";
  const IMPROVE_LABEL = "Improve";
  const STRESS_TEST_LABEL = "Stress test";

  /** `{ key, title, folded, text }` for each section the answer has text for, in display order. */
  function designSections(answer) {
    return SECTIONS.map((section) => ({ ...section, text: (answer[section.key] || "").trim() })).filter(
      (section) => section.text,
    );
  }

  /** Every section but the verdict as "Title" lines followed by its text, sections apart by a blank line. */
  function designAsText(answer) {
    return designSections(answer)
      .filter((section) => section.key !== MAC_SUMMARY_KEY)
      .map((section) => `${section.title}\n${section.text}`)
      .join("\n\n");
  }

  /** Label of the button that re-checks the answer: a design answer is stress-tested, code is improved. */
  function improveLabel(kind) {
    return kind === DESIGN_KIND ? STRESS_TEST_LABEL : IMPROVE_LABEL;
  }

  const api = { DESIGN_KIND, SECTIONS, designAsText, designSections, improveLabel };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.DesignFormat = api;
  }
})(typeof window === "undefined" ? globalThis : window);
