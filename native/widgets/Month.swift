import SwiftUI
import WidgetKit

private struct MonthGrid: View {
    @Ink private var ink
    let moment: Moment

    var body: some View {
        let calendar = { var c = Calendar.current; c.firstWeekday = 2; return c }()
        let month = calendar.dateInterval(of: .month, for: moment.date)!
        let lead = (calendar.component(.weekday, from: month.start) + 5) % 7
        let count = calendar.range(of: .day, in: .month, for: moment.date)!.count
        let marks = Dictionary((moment.snapshot?.marks ?? []).map { ($0.date, $0.tints) }) { first, _ in first }
        let today = calendar.component(.day, from: moment.date)
        VStack(alignment: .leading, spacing: 5) {
            Text(text(moment.date, "MMMM")).font(.system(size: 17, design: .serif)).foregroundStyle(ink.hi)
            Grid(horizontalSpacing: 0, verticalSpacing: 0) {
                ForEach(0..<((lead + count + 6) / 7), id: \.self) { week in
                    GridRow {
                        ForEach(0..<7, id: \.self) { column in
                            let day = week * 7 + column - lead + 1
                            let shown = day >= 1 && day <= count
                            let date = calendar.date(byAdding: .day, value: day - 1, to: month.start)!
                            VStack(spacing: 1) {
                                Text(shown ? "\(day)" : " ")
                                    .font(.system(size: 10.5, weight: day == today ? .semibold : .regular).monospacedDigit())
                                    .foregroundStyle(day == today ? ink.onAccent : day < today ? ink.faint : ink.hi)
                                    .frame(width: 17, height: 14)
                                    .background { if day == today { Capsule().fill(ink.badge) } }
                                HStack(spacing: 1.5) {
                                    ForEach(Array((shown ? marks[dayName.string(from: date)] ?? [] : []).enumerated()), id: \.offset) { _, tint in
                                        Circle().fill(ink.tint(tint)).frame(width: 3, height: 3)
                                    }
                                }
                                .frame(height: 3).opacity(day < today ? 0.5 : 1)
                            }
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                        }
                    }
                }
            }
        }
    }
}

struct MonthView: View {
    @Ink private var ink
    let moment: Moment
    let family: WidgetFamily

    private func when(_ day: Date, _ item: Snapshot.Item) -> String {
        let calendar = Calendar.current
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: moment.date), to: day).day ?? 0
        let name = days == 0 ? "Today" : days == 1 ? "Tomorrow" : text(day, "EEEE")
        return item.start.map { "\(name), \(text($0, "HH:mm"))" } ?? name
    }

    var body: some View {
        if family == .systemSmall {
            MonthGrid(moment: moment)
        } else {
            HStack(alignment: .top, spacing: 22) {
                MonthGrid(moment: moment).frame(width: 150)
                let ahead = moment.ahead
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(ahead.prefix(4).enumerated()), id: \.offset) { _, next in
                        HStack(spacing: 8) {
                            Capsule().fill(ink.tint(next.item.tint)).frame(width: 3, height: 25)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(next.item.title).font(.system(size: 12, weight: .medium)).foregroundStyle(ink.hi).lineLimit(1)
                                Text(when(next.day, next.item)).font(.system(size: 10.5).monospacedDigit()).foregroundStyle(ink.lo).lineLimit(1)
                            }
                        }
                    }
                    if ahead.isEmpty { Note(moment.day == nil ? "Open Brain to bring this up to date." : "A clear week ahead.") }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
    }
}
