import SwiftUI
import RuneView

@main
struct SudoLocoPreview: App {
    var body: some Scene {
        WindowGroup {
            RuneHostView(factory: { sudoloco_preview_create_view() })
                .ignoresSafeArea()
                .overlay(alignment: .top) {
                    Text("Preview · Sample data")
                        .font(.caption2.bold()).padding(.horizontal, 10).padding(.vertical, 4)
                        .background(.regularMaterial, in: Capsule()).allowsHitTesting(false)
                }
        }
    }
}
