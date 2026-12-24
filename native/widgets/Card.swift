import SwiftUI
import WidgetKit

/// A pinned card on a solid coral ground: the one loud widget, for the one line you wanted to see.
struct CardView: View {
    @Ink private var ink
    let moment: Moment
    let family: WidgetFamily

    var body: some View {
        let cards = moment.snapshot?.cards ?? []
        // The ground goes when macOS fades the widget, and the words turn light with it.
        let words = ink.full ? ink.onAccent : ink.hi
        let small = family == .systemSmall
        VStack(alignment: .leading, spacing: 6) {
            if cards.isEmpty {
                Text("Pin a card").font(.system(size: 24, design: .serif))
                Text(moment.snapshot == nil ? "Open Brain to bring this up to date." : "Pin a note in Brain and it shows here.").font(.system(size: 12)).opacity(0.8)
            } else {
                let index = Int(moment.date.timeIntervalSinceReferenceDate / 3600) % cards.count
                let card = cards[index]
                Text(card.title).font(.system(size: small ? 24 : 30, weight: .medium, design: .serif)).lineSpacing(-2).lineLimit(small ? 5 : 3).minimumScaleFactor(0.6)
                if !card.summary.isEmpty, !small || card.title.count < 24 {
                    Text(card.summary).font(.system(size: 12.5)).opacity(0.8).lineLimit(2)
                }
                Spacer(minLength: 0)
                if cards.count > 1, cards.count <= 12 {
                    HStack(spacing: 4) {
                        ForEach(cards.indices, id: \.self) { i in Capsule().frame(width: i == index ? 12 : 4, height: 4).opacity(i == index ? 1 : 0.35) }
                    }
                }
            }
        }
        .foregroundStyle(words)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}
