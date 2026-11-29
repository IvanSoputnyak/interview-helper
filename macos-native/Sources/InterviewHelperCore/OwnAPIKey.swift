import Foundation

/// "Use my own OpenAI key" in Settings, off by default. Off: the app's AI work goes through the server on this Mac,
/// which uses the default key in .env. On: the app calls OpenAI with the key saved in the Keychain. Turning it off
/// deletes no key, so turning it back on needs no retyping.
public enum OwnAPIKey {
    static let useOwnKeyKey = "IH.useOwnAPIKey"

    public static func isOn(in defaults: UserDefaults = .standard) -> Bool {
        defaults.bool(forKey: useOwnKeyKey)
    }

    public static func setOn(_ isOn: Bool, in defaults: UserDefaults = .standard) {
        defaults.set(isOn, forKey: useOwnKeyKey)
    }
}
