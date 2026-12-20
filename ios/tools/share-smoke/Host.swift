import SwiftUI
import UIKit

// Synthetic host only, mounted in a disposable copy. The extension is unchanged.
struct FixtureHost: View {
    @State private var show = false
    var body: some View {
        Button("Send fixture") { show = true }
            .sheet(isPresented: $show) { SharePresenter() }
    }
}

struct SharePresenter: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> UIActivityViewController {
        let recipe = ProcessInfo.processInfo.arguments.contains("-recipe")
        let caption = recipe ? "Lemon toast recipe\nIngredients: 2 slices bread, 1 tbsp butter, 1 lemon\nSteps: 1. Toast bread. 2. Spread butter." : "Workout: squats 3x10, lunges 3x12, push-ups 3x8"
        let url = URL(string: recipe ? "https://www.instagram.com/reel/FixtureRecipe\(UUID().uuidString.prefix(8))/" : "https://x.com/fixture/status/1000000000\(Int.random(in: 1000000...9999999))")!
        if ProcessInfo.processInfo.arguments.contains("-photo") {
            let img = UIGraphicsImageRenderer(size: CGSize(width: 375, height: 680)).image { ctx in
                UIColor.white.setFill()
                ctx.fill(CGRect(x: 0, y: 0, width: 375, height: 680))
                for (i, line) in ["Leg workout","Squats 3x10","Lunges 3x12","Calf raises 3x15"].enumerated() {
                    (line as NSString).draw(at: CGPoint(x: 30, y: 130+i*55), withAttributes: [.font: UIFont.systemFont(ofSize: 26), .foregroundColor: UIColor.black])
                }
            }
            return UIActivityViewController(activityItems: [URL(string: "https://example.invalid/leg-\(UUID())")!, img], applicationActivities: nil)
        }
        return UIActivityViewController(activityItems: [url, caption], applicationActivities: nil)
    }
    func updateUIViewController(_ ui: UIActivityViewController, context: Context) {}
}
