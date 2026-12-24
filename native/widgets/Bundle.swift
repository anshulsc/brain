import SwiftUI
import WidgetKit

private struct Paper: View {
    @Environment(\.colorScheme) private var scheme
    let loud: Bool
    var body: some View { loud ? Palette.accent(scheme) : Palette.base(scheme) }
}

private struct Sized<Content: View>: View {
    @Environment(\.widgetFamily) private var family
    var loud = false
    @ViewBuilder let content: (WidgetFamily) -> Content
    var body: some View { content(family).containerBackground(for: .widget) { Paper(loud: loud) } }
}

/// The light on the dial moves this often.
private let quarter: TimeInterval = 900
private let hour: TimeInterval = 3600

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "today", provider: Provider(events: true, step: quarter)) { moment in
            Sized { TodayView(moment: moment, family: $0) }
        }
        .configurationDisplayName("Today")
        .description("Your day as a dial, and what comes next.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct MonthWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "month", provider: Provider(events: true)) { moment in
            Sized { MonthView(moment: moment, family: $0) }
        }
        .configurationDisplayName("Month")
        .description("The month in your calendars’ colours.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct HabitsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "habits", provider: Provider()) { moment in
            Sized { HabitsView(moment: moment, family: $0) }
        }
        .configurationDisplayName("Habits")
        .description("Today’s habits, and how the week went.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct GardenWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "garden", provider: Provider()) { moment in
            Sized { GardenView(moment: moment, family: $0) }
        }
        .configurationDisplayName("Garden")
        .description("Everything you know, growing. This week’s notes glow.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct CardWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "card", provider: Provider(step: hour)) { moment in
            Sized(loud: true) { CardView(moment: moment, family: $0) }
        }
        .configurationDisplayName("Morning card")
        .description("One of your pinned cards, a different one each hour.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

@main
struct BrainWidgets: WidgetBundle {
    var body: some Widget {
        TodayWidget()
        MonthWidget()
        HabitsWidget()
        GardenWidget()
        CardWidget()
    }
}
