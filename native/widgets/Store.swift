import Foundation

/// What Brain last knew, written by the helper and read by the widgets.
/// The shape is `WidgetSnapshot` in shared/ipc/widgets.ts.
struct Snapshot: Codable {
    /// A life area, or the colour of the calendar an event came from.
    struct Tint: Codable, Hashable {
        let area: String?
        let color: String?
    }
    struct Item: Codable, Hashable {
        let title: String
        /// Both missing for something that lasts all day.
        let start: Date?
        let end: Date?
        let area: String?
        let color: String?
        var tint: Tint { Tint(area: area, color: color) }
    }
    struct Habit: Codable, Hashable {
        let title: String
        let area: String?
        let done: Bool
        /// Seven days ending with this one. Nil on a day it was not due.
        let week: [Bool?]
        let streak: Int
    }
    struct Day: Codable {
        let date: String
        let items: [Item]
        let habits: [Habit]
    }
    struct Mark: Codable {
        let date: String
        let tints: [Tint]
    }
    struct Tree: Codable {
        let area: String
        let total: Int
        let fresh: Int
        /// Seven numbers a branch, four a note: see WidgetTree in shared/ipc/widgets.ts.
        let wood: [Double]
        let fruit: [Double]
    }
    struct Card: Codable {
        let title: String
        let summary: String
    }
    let days: [Day]
    let marks: [Mark]
    let garden: [Tree]
    let cards: [Card]
    let inbox: Int

    static func decode(_ data: Data) throws -> Snapshot {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(Snapshot.self, from: data)
    }
}

enum Store {
    /// The shared folder. Its name carries the signing team, so it is read from this
    /// program's own signature (scripts/build-native-helpers.mjs) instead of written twice.
    static let file: URL? = {
        guard let task = SecTaskCreateFromSelf(nil),
              let groups = SecTaskCopyValueForEntitlement(task, "com.apple.security.application-groups" as CFString, nil) as? [String],
              let group = groups.first else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?
            .appendingPathComponent("widgets.json")
    }()

    static func read() -> Snapshot? {
        guard let file, let data = try? Data(contentsOf: file) else { return nil }
        return try? Snapshot.decode(data)
    }
}
