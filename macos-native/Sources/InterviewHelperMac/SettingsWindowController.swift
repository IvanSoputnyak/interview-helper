import AppKit
import InterviewHelperCore

enum UDKeys {
    static let promptUnlockEnabled = "IH.promptUnlockEnabled"
    static let customPromptText = "IH.customPromptText"
    static let hasShownMenuBarHint = "IH.hasShownMenuBarHint"
}

@MainActor
final class SettingsWindowController: NSWindowController {
    private let apiKeyField = NSSecureTextField()
    private let modelPopup = NSPopUpButton()
    private let effortPopup = NSPopUpButton()
    private let historySizeField = NSTextField()
    private static let historySizeFieldWidth: CGFloat = 80
    private static let contentWidth: CGFloat = 440

    init() {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: Self.contentWidth, height: 1),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.title = "Settings"
        super.init(window: window)
        setupUI()
        // Height follows the constraint chain so new rows can never overlap the Save button.
        if let content = window.contentView {
            window.setContentSize(NSSize(width: Self.contentWidth, height: content.fittingSize.height))
        }
        window.center()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    /// Reloads stored values each time so unsaved edits from a closed window never linger.
    func present() {
        loadValues()
        bringToFront()
    }

    @objc private func save() {
        do {
            try KeychainStore.saveAPIKey(apiKeyField.stringValue)
            let settings = ModelSettings(model: selectedModel(), reasoningEffort: selectedEffort())
            ModelSettings.save(settings)
            AIRouter.sendSettingsToServer(settings)
            QAStore.saveMaxItems(QAStore.maxItems(fromFieldText: historySizeField.stringValue))
            window?.close()
        } catch {
            NSAlert.show(title: "Could not save", message: error.localizedDescription)
        }
    }

    private func setupUI() {
        guard let content = window?.contentView else { return }
        let pad: CGFloat = 16

        func label(_ text: String) -> NSTextField {
            let field = NSTextField(labelWithString: text)
            field.translatesAutoresizingMaskIntoConstraints = false
            return field
        }

        let keyLabel = label("OpenAI API key (optional)")
        apiKeyField.translatesAutoresizingMaskIntoConstraints = false
        apiKeyField.placeholderString = "sk-…"
        apiKeyField.focusRingType = .default

        let modelLabel = label("Model (used by the phone too)")
        modelPopup.translatesAutoresizingMaskIntoConstraints = false
        modelPopup.addItems(withTitles: ModelSettings.modelChoices.map(\.label))

        let effortLabel = label("Reasoning effort (higher = better answers, slower, costlier)")
        effortPopup.translatesAutoresizingMaskIntoConstraints = false
        effortPopup.addItems(withTitles: ReasoningEffort.allCases.map(Self.effortTitle))

        let historyLabel = label("History size (Q&A rows kept, \(QAStore.minItems)–\(QAStore.maxItemsLimit))")
        historySizeField.translatesAutoresizingMaskIntoConstraints = false
        historySizeField.placeholderString = "\(QAStore.defaultMaxItems)"

        let hint = label("Not needed while make start runs: the server uses the key in .env. A key saved here stays in the Mac Keychain and is used only when the server is off. Screenshots are sent only to OpenAI.")
        // Labels stay on one line by default; this one is a few sentences.
        hint.cell?.wraps = true
        hint.preferredMaxLayoutWidth = Self.contentWidth - 2 * pad
        hint.font = NSFont.systemFont(ofSize: 11)
        hint.textColor = .secondaryLabelColor

        let saveButton = NSButton(title: "Save", target: self, action: #selector(save))
        saveButton.bezelStyle = .rounded
        saveButton.keyEquivalent = "\r"
        saveButton.translatesAutoresizingMaskIntoConstraints = false

        for view in [keyLabel, apiKeyField, modelLabel, modelPopup, effortLabel, effortPopup, historyLabel, historySizeField, hint, saveButton] {
            content.addSubview(view)
        }

        NSLayoutConstraint.activate([
            keyLabel.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: pad),
            keyLabel.topAnchor.constraint(equalTo: content.topAnchor, constant: pad),
            apiKeyField.leadingAnchor.constraint(equalTo: keyLabel.leadingAnchor),
            apiKeyField.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -pad),
            apiKeyField.topAnchor.constraint(equalTo: keyLabel.bottomAnchor, constant: 6),
            modelLabel.leadingAnchor.constraint(equalTo: keyLabel.leadingAnchor),
            modelLabel.topAnchor.constraint(equalTo: apiKeyField.bottomAnchor, constant: 12),
            modelPopup.leadingAnchor.constraint(equalTo: modelLabel.leadingAnchor),
            modelPopup.topAnchor.constraint(equalTo: modelLabel.bottomAnchor, constant: 6),
            hint.leadingAnchor.constraint(equalTo: keyLabel.leadingAnchor),
            hint.trailingAnchor.constraint(equalTo: apiKeyField.trailingAnchor),
            effortLabel.leadingAnchor.constraint(equalTo: keyLabel.leadingAnchor),
            effortLabel.topAnchor.constraint(equalTo: modelPopup.bottomAnchor, constant: 12),
            effortPopup.leadingAnchor.constraint(equalTo: keyLabel.leadingAnchor),
            effortPopup.topAnchor.constraint(equalTo: effortLabel.bottomAnchor, constant: 6),
            historyLabel.leadingAnchor.constraint(equalTo: keyLabel.leadingAnchor),
            historyLabel.topAnchor.constraint(equalTo: effortPopup.bottomAnchor, constant: 12),
            historySizeField.leadingAnchor.constraint(equalTo: keyLabel.leadingAnchor),
            historySizeField.widthAnchor.constraint(equalToConstant: Self.historySizeFieldWidth),
            historySizeField.topAnchor.constraint(equalTo: historyLabel.bottomAnchor, constant: 6),
            hint.topAnchor.constraint(equalTo: historySizeField.bottomAnchor, constant: 10),
            saveButton.topAnchor.constraint(equalTo: hint.bottomAnchor, constant: 14),
            saveButton.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -pad),
            saveButton.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -pad),
        ])
    }

    private func loadValues() {
        apiKeyField.stringValue = KeychainStore.loadAPIKey() ?? ""
        let settings = ModelSettings.load()
        modelPopup.selectItem(at: ModelSettings.modelChoices.firstIndex { $0.model == settings.model } ?? 0)
        effortPopup.selectItem(at: ReasoningEffort.allCases.firstIndex(of: settings.reasoningEffort) ?? 0)
        historySizeField.integerValue = QAStore.maxItems
    }

    private func selectedModel() -> String {
        ModelSettings.modelChoices[max(modelPopup.indexOfSelectedItem, 0)].model
    }

    private func selectedEffort() -> ReasoningEffort {
        ReasoningEffort.allCases[max(effortPopup.indexOfSelectedItem, 0)]
    }

    /// "Low (default, fastest)", "Medium", "High".
    private static func effortTitle(_ effort: ReasoningEffort) -> String {
        let name = effort.rawValue.capitalized
        return effort == .default ? "\(name) (default, fastest)" : name
    }
}
