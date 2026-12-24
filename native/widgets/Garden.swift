import SwiftUI
import WidgetKit

/// A tree from the Garden screen, branch for branch.
private struct Tree {
    let source: Snapshot.Tree
    let left: CGFloat
    let right: CGFloat
    let top: CGFloat

    init(_ source: Snapshot.Tree) {
        self.source = source
        let x = stride(from: 0, to: source.wood.count, by: 7).flatMap { [source.wood[$0], source.wood[$0 + 4]] } + stride(from: 0, to: source.fruit.count, by: 4).map { source.fruit[$0] }
        let y = stride(from: 5, to: source.wood.count, by: 7).map { source.wood[$0] } + stride(from: 1, to: source.fruit.count, by: 4).map { source.fruit[$0] }
        left = (x.min() ?? 0) - 6
        right = (x.max() ?? 0) + 6
        top = (y.min() ?? 0) - 6
    }

    func wood(_ at: CGPoint, _ scale: CGFloat) -> Path {
        var wood = Path()
        for i in stride(from: 0, to: source.wood.count, by: 7) {
            let n = source.wood[i..<(i + 7)].map { CGFloat($0) * scale }
            var branch = Path()
            branch.move(to: CGPoint(x: at.x + n[0], y: at.y + n[1]))
            branch.addQuadCurve(to: CGPoint(x: at.x + n[4], y: at.y + n[5]), control: CGPoint(x: at.x + n[2], y: at.y + n[3]))
            wood.addPath(branch.strokedPath(StrokeStyle(lineWidth: max(0.5, n[6] * 1.3), lineCap: .round)))
        }
        return wood
    }

    func fruit(_ at: CGPoint, _ scale: CGFloat, fresh: Bool) -> Path {
        var fruit = Path()
        for i in stride(from: 0, to: source.fruit.count, by: 4) where (source.fruit[i + 3] == 1) == fresh {
            // Small gardens on a small widget still need notes you can see.
            let r = max(fresh ? 1.9 : 1.3, CGFloat(source.fruit[i + 2]) * scale * 1.15)
            fruit.addEllipse(in: CGRect(x: at.x + CGFloat(source.fruit[i]) * scale - r, y: at.y + CGFloat(source.fruit[i + 1]) * scale - r, width: r * 2, height: r * 2))
        }
        return fruit
    }
}

private struct Grove: View {
    @Ink private var ink
    let trees: [Tree]

    var body: some View {
        GeometryReader { box in
            // Crowns may reach over each other a little: it is a grove, not a chart.
            let span = trees.map { $0.right - $0.left }.reduce(0, +) * (trees.count > 1 ? 0.86 : 1)
            let tall = trees.map { -$0.top }.max() ?? 1
            let scale = min(box.size.width / max(span, 1), (box.size.height - 2) / max(tall, 1), 1.1)
            let ground = box.size.height - 1
            let feet = trees.indices.map { i in
                let before = trees[..<i].map { $0.right - $0.left }.reduce(0, +) * 0.86
                return CGPoint(x: (box.size.width - span * scale) / 2 + (before - trees[i].left) * scale, y: ground)
            }
            Rectangle().fill(ink.track).frame(height: 1).offset(y: ground)
            ForEach(trees.indices, id: \.self) { i in
                trees[i].wood(feet[i], scale).fill(ink.faint.opacity(0.75))
                trees[i].fruit(feet[i], scale, fresh: false).fill(ink.tint(.init(area: trees[i].source.area, color: nil))).opacity(0.85)
                trees[i].fruit(feet[i], scale, fresh: true).fill(ink.accent).widgetAccentable()
            }
        }
        .accessibilityHidden(true)
    }
}

struct GardenView: View {
    @Ink private var ink
    let moment: Moment
    let family: WidgetFamily

    var body: some View {
        let garden = moment.snapshot?.garden ?? []
        // One tree fits a small widget: the one that grew most this week.
        let best = garden.max { ($0.fresh, $0.total) < ($1.fresh, $1.total) }
        let shown = family == .systemSmall ? best.map { [$0] } ?? [] : garden
        let total = shown.map(\.total).reduce(0, +)
        let fresh = shown.map(\.fresh).reduce(0, +)
        VStack(alignment: .leading, spacing: 9) {
            if shown.isEmpty {
                Text("Garden").font(.system(size: 18, design: .serif)).foregroundStyle(ink.hi)
                Note(moment.snapshot == nil ? "Open Brain to bring this up to date." : "Nothing planted yet.")
                Spacer(minLength: 0)
            } else {
                Grove(trees: shown.map(Tree.init))
                HStack(alignment: .firstTextBaseline) {
                    Text(family == .systemSmall ? shown[0].area.capitalized : "\(total) growing").font(.system(size: 15, design: .serif)).foregroundStyle(ink.hi)
                    Spacer(minLength: 4)
                    Text(fresh > 0 ? "\(fresh) new" : family == .systemSmall ? "\(total)" : "none new this week").font(.system(size: 11.5).monospacedDigit()).foregroundStyle(fresh > 0 ? ink.accent : ink.lo).widgetAccentable(fresh > 0)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}
