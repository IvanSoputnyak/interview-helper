import Foundation
import Testing
@testable import InterviewHelperCore

/// Each test gets its own throwaway UserDefaults suite (disk boundary), never `.standard`.
private func makeDefaults() -> UserDefaults {
    let suite = "ih-test-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defaults.removePersistentDomain(forName: suite)
    return defaults
}

@Suite("ModelSettings")
struct ModelSettingsTests {
    @Test func test_load_whenNothingStored_usesDefaultModel() {
        #expect(ModelSettings.load(from: makeDefaults()).model == OpenAIAnalyzer.defaultModel)
    }

    @Test func test_load_whenNothingStored_usesContractDefaultEffort() {
        #expect(ModelSettings.load(from: makeDefaults()).reasoningEffort.rawValue == AnalysisContract.defaultReasoningEffort)
    }

    @Test func test_load_whenEffortStored_returnsIt() {
        let defaults = makeDefaults()
        defaults.set("high", forKey: ModelSettings.reasoningEffortKey)
        #expect(ModelSettings.load(from: defaults).reasoningEffort == .high)
    }

    @Test func test_load_whenStoredEffortUnknown_usesDefaultEffort() {
        let defaults = makeDefaults()
        defaults.set("turbo", forKey: ModelSettings.reasoningEffortKey)
        #expect(ModelSettings.load(from: defaults).reasoningEffort == .default)
    }

    @Test func test_load_whenModelFromListStored_returnsIt() {
        let defaults = makeDefaults()
        defaults.set("gpt-6.2-sol", forKey: ModelSettings.modelKey)
        #expect(ModelSettings.load(from: defaults).model == "gpt-6.2-sol")
    }

    @Test func test_load_whenRetiredDefaultModelStored_usesCurrentDefault() {
        let defaults = makeDefaults()
        defaults.set("gpt-4.1-mini", forKey: ModelSettings.modelKey)
        #expect(ModelSettings.load(from: defaults).model == OpenAIAnalyzer.defaultModel)
    }

    @Test func test_load_whenModelTypedIntoOlderVersionIsNotOnList_usesDefault() {
        let defaults = makeDefaults()
        defaults.set("gpt-6-astra", forKey: ModelSettings.modelKey)
        #expect(ModelSettings.load(from: defaults).model == OpenAIAnalyzer.defaultModel)
    }

    @Test func test_save_whenModelIsDefault_removesStoredModel() {
        let defaults = makeDefaults()
        defaults.set("gpt-6.2-sol", forKey: ModelSettings.modelKey)
        ModelSettings.save(ModelSettings(model: OpenAIAnalyzer.defaultModel, reasoningEffort: .default), to: defaults)
        #expect(defaults.string(forKey: ModelSettings.modelKey) == nil)
    }

    @Test func test_save_whenEffortIsDefault_removesStoredEffort() {
        let defaults = makeDefaults()
        defaults.set("high", forKey: ModelSettings.reasoningEffortKey)
        ModelSettings.save(ModelSettings(model: OpenAIAnalyzer.defaultModel, reasoningEffort: .default), to: defaults)
        #expect(defaults.string(forKey: ModelSettings.reasoningEffortKey) == nil)
    }

    @Test func test_saveThenLoad_withChoicesFromTheLists_roundTrips() {
        let defaults = makeDefaults()
        let chosen = ModelSettings(model: "gpt-6.1-terra", reasoningEffort: .medium)
        ModelSettings.save(chosen, to: defaults)
        #expect(ModelSettings.load(from: defaults) == chosen)
    }

    @Test func test_modelChoices_startWithTheDefaultModel() {
        #expect(ModelSettings.modelChoices.first?.model == OpenAIAnalyzer.defaultModel)
    }

    @Test func test_modelChoices_matchTheContract() {
        #expect(ModelSettings.modelChoices.map(\.model) == AnalysisContract.modelChoices.map(\.model))
    }

    @Test func test_reasoningEfforts_matchTheContract() {
        #expect(ReasoningEffort.allCases.map(\.rawValue) == AnalysisContract.reasoningEfforts)
    }
}
