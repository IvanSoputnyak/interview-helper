import Foundation
import InterviewHelperCore

/// The app's AI work: through the server on this Mac (it uses the default key in .env, so nothing needs typing), or
/// OpenAI directly with the key saved in Settings when "Use my own OpenAI key" is on. See `LocalServer.route`.
@MainActor
enum AIRouter {
    static func analyze(
        screenshotJPEG: Data,
        prompt: String,
        settings: ModelSettings,
        onRetry: @escaping RetryObserver
    ) async throws -> ScreenAnalysis {
        try await LocalServer.route(
            LocalServer.analyzeRequest(screenshotJPEG: screenshotJPEG, prompt: prompt),
            parse: LocalServer.parseAnalysis,
            useOwnKey: OwnAPIKey.isOn()
        ) { apiKey in
            try await OpenAIAnalyzer.analyze(
                screenshotJPEG: screenshotJPEG,
                prompt: prompt,
                apiKey: apiKey,
                model: settings.model,
                reasoningEffort: settings.reasoningEffort,
                onRetry: onRetry
            )
        }
    }

    static func improve(
        current: ScreenAnalysis,
        settings: ModelSettings,
        onRetry: @escaping RetryObserver
    ) async throws -> ScreenAnalysis {
        try await LocalServer.route(LocalServer.improveRequest(analysisId: current.id), parse: LocalServer.parseAnalysis, useOwnKey: OwnAPIKey.isOn()) { apiKey in
            try await OpenAIAnalyzer.improve(
                current: current,
                apiKey: apiKey,
                model: settings.model,
                reasoningEffort: settings.reasoningEffort,
                onRetry: onRetry
            )
        }
    }

    static func explain(
        current: ScreenAnalysis,
        settings: ModelSettings,
        onRetry: @escaping RetryObserver
    ) async throws -> String {
        try await LocalServer.route(LocalServer.explainRequest(analysisId: current.id), parse: LocalServer.parseExplanation, useOwnKey: OwnAPIKey.isOn()) { apiKey in
            try await OpenAIAnalyzer.explain(
                current: current,
                apiKey: apiKey,
                model: settings.model,
                reasoningEffort: settings.reasoningEffort,
                onRetry: onRetry
            )
        }
    }

    /// Tells the server the model and effort chosen in Settings, so the phone uses them too. If the server is not
    /// running, nothing is lost: it is sent again at the next launch and the next Save.
    static func sendSettingsToServer(_ settings: ModelSettings) {
        Task {
            _ = try? await URLSession.shared.data(for: LocalServer.settingsRequest(settings))
        }
    }
}
