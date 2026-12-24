import SwiftUI
import WidgetKit

// MARK: - Time

let dayName: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter
}()

func text(_ date: Date, _ format: String) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_GB")
    formatter.dateFormat = format
    return formatter.string(from: date)
}

struct Moment: TimelineEntry {
    let date: Date
    let snapshot: Snapshot?

    /// Today as Brain knew it. Nil once the saved days have run out.
    var day: Snapshot.Day? { snapshot?.days.first { $0.date == dayName.string(from: date) } }
    /// What is left: all-day items stay, timed ones go when they end.
    var left: [Snapshot.Item] { (day?.items ?? []).filter { item in item.end.map { $0 > date } ?? true } }
    /// The timed item going on, or the next one.
    var next: Snapshot.Item? { left.filter { $0.start != nil }.min { $0.start! < $1.start! } }
    func isNow(_ item: Snapshot.Item) -> Bool {
        guard let start = item.start, let end = item.end else { return false }
        return start <= date && date < end
    }

    /// What is still to come over the saved days, each thing once.
    var ahead: [(day: Date, item: Snapshot.Item)] {
        var seen: Set<Snapshot.Item> = []
        let today = dayName.string(from: date)
        return (snapshot?.days ?? []).filter { $0.date >= today }.flatMap { day in
            day.items.compactMap { item in
                guard item.end.map({ $0 > date }) ?? true, seen.insert(item).inserted, let at = dayName.date(from: day.date) else { return nil }
                return (at, item)
            }
        }
    }
}

struct Provider: TimelineProvider {
    /// Whether the picture follows what starts and ends. Every moment is drawn and stored ahead
    /// of time within a small memory limit, so a widget asks only for the ones it needs.
    var events = false
    /// How often it changes by itself: the light on the dial moves, the card turns.
    var step: TimeInterval?

    func placeholder(in _: Context) -> Moment { Moment(date: .now, snapshot: .sample) }
    func getSnapshot(in context: Context, completion: @escaping (Moment) -> Void) {
        let saved = Store.read()
        completion(Moment(date: .now, snapshot: context.isPreview ? saved ?? .sample : saved))
    }
    func getTimeline(in _: Context, completion: @escaping (Timeline<Moment>) -> Void) {
        let snapshot = Store.read()
        completion(Timeline(entries: moments(snapshot, from: .now).map { Moment(date: $0, snapshot: snapshot) }, policy: .atEnd))
    }

    /// Every midnight, and what `events` and `step` add. The steps reach half a day ahead.
    /// Brain asks for a redraw when anything else changes.
    func moments(_ snapshot: Snapshot?, from now: Date) -> [Date] {
        var dates: Set<Date> = []
        for day in snapshot?.days ?? [] {
            guard let start = dayName.date(from: day.date), let next = Calendar.current.date(byAdding: .day, value: 1, to: start) else { continue }
            dates.formUnion([start, next])
            if events { for item in day.items { dates.formUnion([item.start, item.end].compactMap { $0 }) } }
        }
        if let step {
            let mark = (now.timeIntervalSinceReferenceDate / step).rounded(.down) * step
            dates.formUnion((1...Int(12 * 3600 / step)).map { Date(timeIntervalSinceReferenceDate: mark + Double($0) * step) })
        }
        return [now] + dates.filter { $0 > now }.sorted().prefix(70)
    }
}

// MARK: - Ink

/// Brain's colours. When macOS fades a widget into the desktop it keeps only light and
/// opacity, so there the same roles become shades of white.
struct Inks {
    let scheme: ColorScheme
    let full: Bool
    var hi: Color { full ? Palette.inkHi(scheme) : .white }
    var lo: Color { full ? Palette.inkLo(scheme) : .white.opacity(0.72) }
    var faint: Color { full ? Palette.inkFaint(scheme) : .white.opacity(0.55) }
    var track: Color { full ? Palette.hair(scheme) : .white.opacity(0.16) }
    var accent: Color { full ? Palette.accent(scheme) : .white }
    /// A filled spot and the text on it. Faded or tinted, macOS may paint both alike, so there
    /// the spot is only a haze.
    var badge: Color { full ? Palette.accent(scheme) : .white.opacity(0.28) }
    var onAccent: Color { full ? Palette.void(scheme) : .white }
    func tint(_ tint: Snapshot.Tint) -> Color {
        guard full else { return .white.opacity(0.6) }
        if let color = tint.color, let hex = UInt32(color.dropFirst(), radix: 16) { return Color(hex: hex) }
        return Palette.area(tint.area, scheme)
    }
}

@propertyWrapper struct Ink: DynamicProperty {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetRenderingMode) private var mode
    var wrappedValue: Inks { Inks(scheme: scheme, full: mode == .fullColor) }
}

// MARK: - Parts

struct Note: View {
    @Ink private var ink
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text).font(.system(size: 12)).foregroundStyle(ink.lo).fixedSize(horizontal: false, vertical: true)
    }
}

/// Part of a ring, as fractions of the whole. It starts at the bottom and runs clockwise.
struct Arc: Shape {
    let from: Double
    let to: Double
    var inset: CGFloat = 0
    let width: CGFloat
    func path(in rect: CGRect) -> Path {
        let radius = min(rect.width, rect.height) / 2 - width / 2 - inset
        // Round ends reach past the angle, so the line stops short by as much.
        let cap = to - from >= 1 ? 0 : width / 2 / radius / (2 * .pi)
        let start = from + cap
        let end = max(start + 0.0005, to - cap)
        var path = Path()
        path.addArc(center: CGPoint(x: rect.midX, y: rect.midY), radius: radius, startAngle: .degrees(90 + start * 360), endAngle: .degrees(90 + end * 360), clockwise: false)
        return path.strokedPath(StrokeStyle(lineWidth: width, lineCap: .round))
    }
}

struct ItemRow: View {
    @Ink private var ink
    let item: Snapshot.Item
    let when: String
    var body: some View {
        HStack(spacing: 8) {
            Capsule().fill(ink.tint(item.tint)).frame(width: 3, height: 13)
            Text(item.title).font(.system(size: 12, weight: .medium)).foregroundStyle(ink.hi).lineLimit(1)
            Spacer(minLength: 4)
            Text(when).font(.system(size: 10.5).monospacedDigit()).foregroundStyle(ink.faint).layoutPriority(1)
        }
    }
}

// MARK: - Shown in the widget gallery before Brain has saved anything

extension Snapshot {
    static var sample: Snapshot {
        let at = { (hour: Int) in Calendar.current.date(bySettingHour: hour, minute: 0, second: 0, of: .now) }
        let today = dayName.string(from: .now)
        return Snapshot(
            days: [Day(
                date: today,
                items: [
                    Item(title: "Send the draft", start: nil, end: nil, area: "research", color: nil),
                    Item(title: "Lecture", start: at(10), end: at(12), area: "learning", color: nil),
                    Item(title: "Climbing", start: at(18), end: at(20), area: "health", color: nil),
                    Item(title: "Call home", start: at(21), end: at(22), area: "people", color: nil),
                ],
                habits: [
                    Habit(title: "Evening walk", area: "health", done: true, week: [true, true, false, true, true, true, true], streak: 4),
                    Habit(title: "Deep work", area: "research", done: true, week: [true, true, true, nil, nil, true, true], streak: 12),
                    Habit(title: "Read ten pages", area: "learning", done: false, week: [false, true, true, true, false, true, false], streak: 1),
                ]
            )],
            marks: [Mark(date: today, tints: [Tint(area: "research", color: nil), Tint(area: "health", color: nil)])],
            garden: [],
            cards: [Card(title: "Do the hard thing first", summary: "The rest of the day gets lighter.")],
            inbox: 3
        )
    }
}
