import Foundation

/// `reasoning.effort` sent to the Responses API; the choices and the default come from shared/analysis-contract.json.
public enum ReasoningEffort: String, CaseIterable, Sendable {
    case low
    case medium
    case high

    /// The contract default ("low": about twice as fast as the model's own default in our benchmarks).
    public static let `default` = ReasoningEffort(rawValue: AnalysisContract.defaultReasoningEffort) ?? .low
}

/// The user's model choices, persisted in UserDefaults and sent to the server (POST /api/settings), so one choice
/// applies to the phone and the Mac. Only non-default values are stored, so a future default change reaches everyone.
public struct ModelSettings: Equatable, Sendable {
    static let modelKey = "IH.openAIModel"
    static let reasoningEffortKey = "IH.reasoningEffort"

    /// Models offered in Settings, in order, with a short description each; the first is the default.
    public static let modelChoices: [(model: String, label: String)] =
        AnalysisContract.modelChoices.map { ($0.model, $0.label) }

    public let model: String
    public let reasoningEffort: ReasoningEffort

    public init(model: String, reasoningEffort: ReasoningEffort) {
        self.model = model
        self.reasoningEffort = reasoningEffort
    }

    public static func load(from defaults: UserDefaults = .standard) -> ModelSettings {
        ModelSettings(
            model: offeredModel(defaults.string(forKey: modelKey)),
            reasoningEffort: defaults.string(forKey: reasoningEffortKey).flatMap(ReasoningEffort.init(rawValue:))
                ?? .default
        )
    }

    public static func save(_ settings: ModelSettings, to defaults: UserDefaults = .standard) {
        let model = offeredModel(settings.model)
        if model == OpenAIAnalyzer.defaultModel {
            defaults.removeObject(forKey: modelKey)
        } else {
            defaults.set(model, forKey: modelKey)
        }

        if settings.reasoningEffort == .default {
            defaults.removeObject(forKey: reasoningEffortKey)
        } else {
            defaults.set(settings.reasoningEffort.rawValue, forKey: reasoningEffortKey)
        }
    }

    /// `stored` when it is on the list; otherwise (unset, retired, or a model typed into older versions) the default.
    static func offeredModel(_ stored: String?) -> String {
        let trimmed = stored?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return modelChoices.contains { $0.model == trimmed } ? trimmed : OpenAIAnalyzer.defaultModel
    }
}
