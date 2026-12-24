import SwiftUI
import WidgetKit

private let stale = "Open Brain to bring this up to date."

private extension Snapshot.Habit {
    var tint: Snapshot.Tint { .init(area: area, color: nil) }
}

/// One piece of ring for each habit due today. It fills as they are done.
private struct HabitRing: View {
    @Ink private var ink
    let habits: [Snapshot.Habit]

    var body: some View {
        // Done ones first, so the ring fills from one side like a gauge.
        let ordered = habits.filter(\.done) + habits.filter { !$0.done }
        let done = habits.filter(\.done).count
        let gap = habits.count > 1 ? 0.012 : 0
        ZStack {
            ForEach(Array(ordered.enumerated()), id: \.offset) { index, habit in
                let share = 1 / Double(ordered.count)
                // From the top: half a turn past where an arc starts.
                Arc(from: 0.5 + Double(index) * share + gap, to: 0.5 + Double(index + 1) * share - gap, width: 13)
                    .fill(habit.done ? ink.tint(habit.tint) : ink.track)
            }
            VStack(spacing: 1) {
                Text("\(done)").font(.system(size: 40, design: .serif)).foregroundStyle(ink.hi).frame(height: 38)
                Text(done == habits.count ? "all done" : "of \(habits.count)").font(.system(size: 12)).foregroundStyle(ink.lo)
            }
        }
    }
}

struct HabitsView: View {
    @Ink private var ink
    let moment: Moment
    let family: WidgetFamily

    var body: some View {
        let habits = moment.day?.habits ?? []
        if habits.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text("Habits").font(.system(size: 18, design: .serif)).foregroundStyle(ink.hi)
                Note(moment.day == nil ? stale : "No habits due today.")
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        } else if family == .systemSmall {
            HabitRing(habits: habits)
        } else {
            week(habits)
        }
    }

    private func week(_ habits: [Snapshot.Habit]) -> some View {
        // What is still to do comes first, so it is never the part that is cut off.
        let ordered = habits.filter { !$0.done } + habits.filter(\.done)
        let done = habits.filter(\.done).count
        return Grid(alignment: .leading, horizontalSpacing: 9, verticalSpacing: 0) {
            GridRow {
                Text("\(done) of \(habits.count) today").font(.system(size: 14, design: .serif)).foregroundStyle(ink.hi)
                    .frame(maxWidth: .infinity, alignment: .leading)
                ForEach(0..<7, id: \.self) { index in
                    Text(text(moment.date.addingTimeInterval(Double(index - 6) * 86_400), "EEEEE")).font(.system(size: 10)).foregroundStyle(index == 6 ? ink.accent : ink.faint).frame(width: 14)
                }
                Text("streak").font(.system(size: 10)).foregroundStyle(ink.faint).frame(width: 34, alignment: .trailing)
            }
            .frame(height: 22)
            ForEach(Array(ordered.prefix(5).enumerated()), id: \.offset) { _, habit in
                GridRow {
                    Text(habit.title).font(.system(size: 12, weight: .medium)).foregroundStyle(habit.done ? ink.lo : ink.hi).lineLimit(1)
                    ForEach(Array(habit.week.enumerated()), id: \.offset) { index, done in
                        ZStack {
                            if done == true {
                                Circle().fill(ink.tint(habit.tint)).frame(width: 12)
                            } else if done == false {
                                Circle().strokeBorder(index == 6 ? ink.accent : ink.track, lineWidth: 1.5).frame(width: 12)
                            } else {
                                Circle().fill(ink.track).frame(width: 3)
                            }
                        }
                        .frame(width: 14)
                    }
                    Text(habit.streak > 0 ? "\(habit.streak)" : "").font(.system(size: 13, design: .serif).monospacedDigit()).foregroundStyle(ink.hi).frame(width: 34, alignment: .trailing)
                }
                .frame(height: 23)
            }
            Spacer(minLength: 0)
        }
    }
}
