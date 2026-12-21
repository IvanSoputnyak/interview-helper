import AppKit
import InterviewHelperCore
import os

/// Renders `ResultsViewState` (which holds the rules) and runs the model requests it allows.
@MainActor
final class ResultsWindowController: NSWindowController, NSWindowDelegate, NSTextViewDelegate {
    private enum ScrollTarget {
        case top
        case explanation
    }

    private let scrollView = NSTextView.scrollableTextView()
    private var textView: NSTextView { scrollView.documentView as! NSTextView }
    private let historyButton = NSButton(title: "History", target: nil, action: nil)
    private let solutionButton = NSButton(title: "Hide solution", target: nil, action: nil)
    private let explainButton = NSButton(title: "Explain simply", target: nil, action: nil)
    private let improveButton = NSButton(title: "Improve", target: nil, action: nil)
    private var state = ResultsViewState()
    private static let log = Logger(subsystem: KeychainStore.service, category: "History")
    /// Bumped whenever History shows something new, so a slow reply for an earlier page is dropped.
    private var historyGeneration = 0
    /// The saved task History shows and its screenshots, so "Copy as text" can copy it; nil on any other page.
    private var openSavedTask: (task: SavedTask, screens: [Int: NSImage])?
    private let textFont = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
    private let headingFont = NSFont.monospacedSystemFont(ofSize: 13, weight: .bold)

    init() {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 600, height: 640),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Interview Helper"
        window.minSize = NSSize(width: 520, height: 360)
        window.center()
        window.setFrameAutosaveName("InterviewHelperResults")
        super.init(window: window)
        window.delegate = self
        setupUI()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func showAnalysis(_ analysis: ScreenAnalysis) {
        state.show(analysis)
        render(scrollTo: .top)
        bringToFront()
    }

    /// Latest analysis if there is one this session, otherwise saved history.
    func showLatest() {
        if let analysis = state.analysis {
            showAnalysis(analysis)
        } else {
            showHistory()
        }
    }

    /// Saved tasks from the server (each opens its detail), then the Mac's own recent captures.
    @objc func showHistory() {
        // "Show results" returns to the latest analysis.
        state.showHistory()
        updateButtons()
        bringToFront()
        showSavedTaskList()
    }

    private func showSavedTaskList() {
        let page = startHistoryPage()
        renderHistory(HistoryPage.lines(saved: .loading, recent: QAStore.list()))
        Task { @MainActor in
            let saved = await loadSavedTaskList()
            guard isCurrentHistoryPage(page) else { return }
            renderHistory(HistoryPage.lines(saved: saved, recent: QAStore.list()))
        }
    }

    private func loadSavedTaskList() async -> SavedTasksState {
        do {
            let (data, response) = try await URLSession.shared.data(for: SavedTasks.listRequest())
            return .loaded(try SavedTasks.parseList(data, response: response))
        } catch where LocalServer.isNotRunning(error) {
            return .serverNotRunning
        } catch {
            return .failed(error.localizedDescription)
        }
    }

    private func showSavedTask(id: String) {
        let page = startHistoryPage()
        renderHistory(HistoryPage.detailLoadingLines())
        Task { @MainActor in
            do {
                let (data, response) = try await URLSession.shared.data(for: SavedTasks.taskRequest(id: id))
                let task = try SavedTasks.parseTask(data, response: response)
                let screens = await loadScreens(of: task)
                guard isCurrentHistoryPage(page) else { return }
                openSavedTask = (task, screens)
                renderHistory(HistoryPage.detailLines(task), screens: screens)
            } catch {
                guard isCurrentHistoryPage(page) else { return }
                NSAlert.show(title: "Could not open the saved task", message: error.localizedDescription)
                showSavedTaskList()
            }
        }
    }

    /// The task's screenshots by number (1-based). A screen that cannot be loaded is left out, so the rest of the
    /// task still opens; the page shows "(Screen n could not be shown.)" in its place.
    private func loadScreens(of task: SavedTask) async -> [Int: NSImage] {
        var images: [Int: NSImage] = [:]
        for number in task.screens.indices.map({ $0 + 1 }) {
            images[number] = await loadScreen(id: task.id, number: number)
        }
        return images
    }

    private func loadScreen(id: String, number: Int) async -> NSImage? {
        do {
            let (data, response) = try await URLSession.shared.data(for: SavedTasks.screenRequest(id: id, number: number))
            return NSImage(data: try SavedTasks.parseScreen(data, response: response))
        } catch {
            Self.log.error("Saved screen \(number, privacy: .public) of \(id, privacy: .public) could not be loaded: \(error.localizedDescription, privacy: .public)")
            return nil
        }
    }

    private func deleteSavedTask(id: String) {
        let confirmed = NSAlert.show(
            title: "Delete this saved task?",
            message: "Its screenshots and answer are removed from this Mac.",
            buttons: ["Delete", "Cancel"]
        )
        guard confirmed else { return }
        Task { @MainActor in
            do {
                let (data, response) = try await URLSession.shared.data(for: SavedTasks.deleteRequest(id: id))
                try SavedTasks.parseDelete(data, response: response)
            } catch {
                NSAlert.show(title: "Could not delete the saved task", message: error.localizedDescription)
            }
            guard state.isShowingHistory else { return }
            showSavedTaskList()
        }
    }

    /// Puts the open saved task on the clipboard as plain text and shows "Copied ✓" without moving the page.
    private func copySavedTask(id: String) {
        guard state.isShowingHistory, let open = openSavedTask, open.task.id == id else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(HistoryPage.copiedText(open.task), forType: .string)
        let scrollOrigin = scrollView.contentView.bounds.origin
        renderHistory(HistoryPage.detailLines(open.task, copied: true), screens: open.screens)
        scrollView.contentView.scroll(to: scrollOrigin)
        scrollView.reflectScrolledClipView(scrollView.contentView)
    }

    /// Links in the History text: open a saved task, go back to the list, copy or delete it.
    func textView(_ textView: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
        guard let url = link as? URL, let target = HistoryLink(url: url) else { return false }
        switch target {
        case .open(let id):
            showSavedTask(id: id)
        case .back:
            showSavedTaskList()
        case .delete(let id):
            deleteSavedTask(id: id)
        case .copy(let id):
            copySavedTask(id: id)
        }
        return true
    }

    private func startHistoryPage() -> Int {
        openSavedTask = nil
        historyGeneration += 1
        return historyGeneration
    }

    /// Still on that page: nothing newer was shown in History, and the window did not switch to an analysis.
    private func isCurrentHistoryPage(_ page: Int) -> Bool {
        page == historyGeneration && state.isShowingHistory
    }

    private func renderHistory(_ lines: [HistoryLine], screens: [Int: NSImage] = [:]) {
        let text = NSMutableAttributedString()
        for line in lines {
            text.append(attributedLine(line, screens: screens))
            text.append(NSAttributedString(string: "\n\n", attributes: baseAttributes))
        }
        textView.textStorage?.setAttributedString(text)
        // Plain analysis text set later must not inherit a link or bold font from the last History line.
        textView.typingAttributes = baseAttributes
        textView.scrollToBeginningOfDocument(nil)
    }

    private var baseAttributes: [NSAttributedString.Key: Any] {
        [.font: textFont, .foregroundColor: NSColor.textColor]
    }

    private func attributedLine(_ line: HistoryLine, screens: [Int: NSImage]) -> NSAttributedString {
        switch line {
        case .heading(let title):
            return NSAttributedString(string: title, attributes: [.font: headingFont, .foregroundColor: NSColor.textColor])
        case .text(let body):
            return NSAttributedString(string: body, attributes: baseAttributes)
        case .link(let label, let target):
            return NSAttributedString(string: label, attributes: [.font: textFont, .link: target.url])
        case .screen(let number):
            guard let image = screens[number] else {
                return NSAttributedString(string: "(Screen \(number) could not be shown.)", attributes: baseAttributes)
            }
            return NSAttributedString(attachment: fittedAttachment(image))
        }
    }

    /// The screenshot scaled down to the text width (never up), keeping its proportions.
    private func fittedAttachment(_ image: NSImage) -> NSTextAttachment {
        let insets = textView.textContainerInset.width * 2 + (textView.textContainer?.lineFragmentPadding ?? 0) * 2
        let availableWidth = max(textView.bounds.width - insets, 1)
        let scale = min(1, availableWidth / max(image.size.width, 1))
        let attachment = NSTextAttachment()
        attachment.image = image
        attachment.bounds = CGRect(x: 0, y: 0, width: image.size.width * scale, height: image.size.height * scale)
        return attachment
    }

    @objc private func toggleSolution() {
        state.toggleSolution()
        render(scrollTo: .top)
    }

    @objc private func explainOrToggleExplanation() {
        if state.toggleCachedExplanation() {
            render(scrollTo: state.isExplanationVisible ? .explanation : .top)
            return
        }
        guard let current = state.analysis else { return }
        perform(.explain) { [weak self] settings, onRetry in
            let text = try await AIRouter.explain(current: current, settings: settings, onRetry: onRetry)
            guard let self, self.state.receiveExplanation(text, for: current), !self.state.isShowingHistory else { return }
            self.render(scrollTo: .explanation)
        }
    }

    @objc private func improve() {
        guard let current = state.analysis else { return }
        perform(.improve) { [weak self] settings, onRetry in
            let improved = try await AIRouter.improve(current: current, settings: settings, onRetry: onRetry)
            QAStore.upsert(QARecord.from(improved))
            // A newer capture may have arrived meanwhile; history is updated either way, the view only if still current.
            guard let self, self.state.isCurrent(current) else { return }
            self.showAnalysis(improved)
        }
    }

    /// Runs one model request with the busy/retry UI and a failure alert; ignores clicks while another is running.
    private func perform(
        _ action: ResultsViewState.PendingAction,
        request: @escaping @MainActor (ModelSettings, @escaping RetryObserver) async throws -> Void
    ) {
        guard state.canStartRequest else { return }
        let settings = ModelSettings.load()
        state.begin(action)
        updateButtons()
        Task { @MainActor in
            defer {
                state.finishRequest()
                updateButtons()
            }
            do {
                try await request(settings) { event in
                    self.state.noteRetry(event)
                    self.updateButtons()
                }
            } catch {
                NSAlert.show(title: action.failureTitle, message: error.localizedDescription)
            }
        }
    }

    private func render(scrollTo target: ScrollTarget) {
        guard let text = state.analysisText else { return }
        textView.string = text
        switch target {
        case .top:
            textView.scrollToBeginningOfDocument(nil)
        case .explanation:
            scrollToExplanationHeading()
        }
        updateButtons()
    }

    /// Puts the "Explained simply" heading at the top of the visible area (the explanation is appended below the solution).
    private func scrollToExplanationHeading() {
        let range = (textView.string as NSString).range(of: ResultsText.explanationHeading)
        guard range.location != NSNotFound,
              let layoutManager = textView.layoutManager,
              let container = textView.textContainer
        else {
            return
        }
        layoutManager.ensureLayout(for: container)
        let glyphs = layoutManager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
        let headingRect = layoutManager.boundingRect(forGlyphRange: glyphs, in: container)
        textView.scroll(NSPoint(x: 0, y: headingRect.minY + textView.textContainerOrigin.y))
    }

    private func updateButtons() {
        solutionButton.title = state.solutionButtonTitle
        solutionButton.isEnabled = state.canToggleSolution
        explainButton.title = state.explainButtonTitle
        explainButton.isEnabled = state.canStartRequest
        improveButton.title = state.improveButtonTitle
        improveButton.isEnabled = state.canStartRequest
    }

    private func setupUI() {
        guard let content = window?.contentView else { return }
        scrollView.borderType = .noBorder
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        textView.isEditable = false
        textView.isSelectable = true
        textView.font = textFont
        textView.delegate = self
        textView.textContainerInset = NSSize(width: 10, height: 10)

        let actions: [(NSButton, Selector)] = [
            (historyButton, #selector(showHistory)),
            (solutionButton, #selector(toggleSolution)),
            (explainButton, #selector(explainOrToggleExplanation)),
            (improveButton, #selector(improve)),
        ]
        for (button, action) in actions {
            button.target = self
            button.action = action
            button.bezelStyle = .rounded
            button.translatesAutoresizingMaskIntoConstraints = false
        }
        updateButtons()

        for view in [scrollView, historyButton, solutionButton, explainButton, improveButton] {
            content.addSubview(view)
        }
        NSLayoutConstraint.activate([
            scrollView.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 12),
            scrollView.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -12),
            scrollView.topAnchor.constraint(equalTo: content.topAnchor, constant: 12),
            scrollView.bottomAnchor.constraint(equalTo: improveButton.topAnchor, constant: -10),
            historyButton.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 12),
            historyButton.centerYAnchor.constraint(equalTo: improveButton.centerYAnchor),
            solutionButton.leadingAnchor.constraint(equalTo: historyButton.trailingAnchor, constant: 8),
            solutionButton.centerYAnchor.constraint(equalTo: improveButton.centerYAnchor),
            improveButton.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -12),
            improveButton.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -12),
            explainButton.trailingAnchor.constraint(equalTo: improveButton.leadingAnchor, constant: -8),
            explainButton.centerYAnchor.constraint(equalTo: improveButton.centerYAnchor),
        ])
    }
}
