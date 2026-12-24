import SwiftUI
import WidgetKit

/// The day as a ring of 24 hours: noon at the top, midnight at the bottom. Events are arcs in
/// their own colour, and a light goes round with the time, the way the sun does.
struct Dial: View {
    @Ink private var ink
    let moment: Moment
    /// On its own the dial also says which day it is.
    var alone = false

    /// Where a time falls on the ring. Read off the clock, so a day with 23 or 25 hours still fits.
    private func place(_ date: Date) -> Double {
        let start = Calendar.current.startOfDay(for: moment.date)
        if date <= start { return 0 }
        guard Calendar.current.isDate(date, inSameDayAs: start) else { return 1 }
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return Double(parts.hour! * 60 + parts.minute!) / 1440
    }

    private struct Stretch { let item: Snapshot.Item; let from: Double; let to: Double; let lane: Int }

    /// Things that overlap sit side by side, up to two deep.
    private var stretches: [Stretch] {
        var free = [0.0, 0.0]
        return (moment.day?.items ?? []).compactMap { item in
            guard let start = item.start, let end = item.end else { return nil }
            let from = place(start), to = max(from + 1.0 / 96, place(end))
            let lane = free[0] <= from ? 0 : 1
            free[lane] = max(free[lane], to)
            return Stretch(item: item, from: from, to: to, lane: lane)
        }
    }

    var body: some View {
        GeometryReader { box in
            let size = min(box.size.width, box.size.height)
            let width = size * 0.062
            let now = place(moment.date)
            let turn = (now + 0.25) * 2 * .pi
            let reach = size / 2 - width / 2
            ZStack {
                // The waking hours are a little brighter than the night.
                Arc(from: 0, to: 1, width: width).fill(ink.track.opacity(0.55))
                Arc(from: 7.0 / 24, to: 22.0 / 24, width: width).fill(ink.track)
                ForEach(Array(stretches.enumerated()), id: \.offset) { _, stretch in
                    Arc(from: stretch.from, to: stretch.to, inset: CGFloat(stretch.lane) * (width + 2), width: width)
                        .fill(ink.tint(stretch.item.tint))
                        .opacity(stretch.to <= now ? 0.4 : 1)
                }
                ForEach([(0, "0"), (6, "6"), (12, "12"), (18, "18")], id: \.0) { hour, label in
                    let angle = (Double(hour) / 24 + 0.25) * 2 * .pi
                    Text(label).font(.system(size: size * 0.062).monospacedDigit()).foregroundStyle(ink.faint)
                        .offset(x: cos(angle) * (reach - width * 2.7), y: sin(angle) * (reach - width * 2.7))
                }
                Group {
                    Circle().fill(ink.accent.opacity(0.28)).frame(width: width * 2.5)
                    Circle().fill(ink.accent).frame(width: width * 1.35)
                    Circle().fill(ink.onAccent).frame(width: width * 0.42)
                }
                .offset(x: cos(turn) * reach, y: sin(turn) * reach)
                .widgetAccentable()
                centre(size).frame(width: size * 0.56, height: size * 0.5)
            }
            .frame(width: size, height: size)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func line(_ text: String, _ size: CGFloat, _ color: Color) -> some View {
        Text(text).font(.system(size: size)).foregroundStyle(color).lineLimit(2).multilineTextAlignment(.center)
    }

    @ViewBuilder private func centre(_ size: CGFloat) -> some View {
        let unit = size / 138
        VStack(spacing: 1) {
            if let next = moment.next, let start = next.start, let end = next.end {
                let now = moment.isNow(next)
                if now { line("until", 10 * unit, ink.accent) }
                Text(text(now ? end : start, "HH:mm")).font(.system(size: 21 * unit, design: .serif)).foregroundStyle(ink.hi)
                line(next.title, 11 * unit, ink.lo)
            } else if !alone, moment.day != nil {
                Text("Free").font(.system(size: 26 * unit, design: .serif)).foregroundStyle(ink.hi)
                line("from here on", 11 * unit, ink.lo)
            } else {
                Text(text(moment.date, "d")).font(.system(size: 34 * unit, design: .serif)).foregroundStyle(ink.hi)
                line(moment.day == nil ? "Open Brain" : text(moment.date, "EEEE"), 11 * unit, ink.lo)
            }
        }
    }
}

struct TodayView: View {
    @Ink private var ink
    let moment: Moment
    let family: WidgetFamily

    /// The dial already names the next thing.
    private var rest: [Snapshot.Item] {
        var left = moment.left
        if let next = moment.next, let index = left.firstIndex(of: next) { left.remove(at: index) }
        return left
    }

    private func rows(_ items: [Snapshot.Item], _ limit: Int) -> some View {
        let shown = items.count > limit ? limit - 1 : items.count
        return VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(items.prefix(shown).enumerated()), id: \.offset) { _, item in
                ItemRow(item: item, when: item.start.map { text($0, "HH:mm") } ?? "All day")
            }
            if items.count > shown { Note("\(items.count - shown) more") }
        }
    }

    /// What starts tomorrow. Tonight's train is still tonight's.
    private var tomorrow: [Snapshot.Item] {
        let calendar = Calendar.current
        guard let next = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: moment.date)) else { return [] }
        let items = moment.snapshot?.days.first { $0.date == dayName.string(from: next) }?.items ?? []
        return items.filter { $0.start.map { $0 >= next } ?? true }
    }

    private var inbox: String? {
        guard let count = moment.snapshot?.inbox, count > 0 else { return nil }
        return "\(count) to sort"
    }

    var body: some View {
        switch family {
        case .systemSmall:
            Dial(moment: moment, alone: true)
        case .systemMedium:
            HStack(spacing: 20) {
                Dial(moment: moment).aspectRatio(1, contentMode: .fit)
                VStack(alignment: .leading, spacing: 0) {
                    Text(text(moment.date, "EEEE")).font(.system(size: 12)).foregroundStyle(ink.lo)
                    Text(text(moment.date, "d MMMM")).font(.system(size: 22, design: .serif)).foregroundStyle(ink.hi).lineLimit(1).minimumScaleFactor(0.8)
                    Spacer(minLength: 8)
                    if moment.day == nil {
                        Note("Open Brain to bring this up to date.")
                    } else if rest.isEmpty {
                        Note(inbox ?? "Nothing else today.")
                    } else {
                        rows(rest, 3)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        default:
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .top, spacing: 20) {
                    Dial(moment: moment).frame(width: 148, height: 148)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(text(moment.date, "d")).font(.system(size: 58, design: .serif)).foregroundStyle(ink.hi).frame(height: 54)
                        Text(text(moment.date, "EEEE")).font(.system(size: 15, design: .serif)).foregroundStyle(ink.hi)
                        Text(text(moment.date, "MMMM")).font(.system(size: 13)).foregroundStyle(ink.lo)
                        Spacer()
                        if let inbox { Note(inbox) }
                    }
                    .frame(maxWidth: .infinity, maxHeight: 148, alignment: .topLeading)
                }
                if moment.day == nil { Note("Open Brain to bring this up to date.") }
                if !rest.isEmpty { rows(rest, tomorrow.isEmpty ? 6 : 3) }
                if !tomorrow.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Tomorrow").font(.system(size: 13, design: .serif)).foregroundStyle(ink.lo)
                        rows(tomorrow, 5 - min(rest.count, 3))
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}
