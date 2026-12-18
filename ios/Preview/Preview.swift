import SwiftUI
import RuneView

@main
struct SudoLocoPreview: App {
    var body: some Scene {
        WindowGroup {
            VStack(spacing: 0) {
                Text("Preview · Sample data")
                    .font(.caption2.bold())
                    .padding(.vertical, 4)
                    .frame(maxWidth: .infinity)
                    .background(.regularMaterial)
                RuneHostView(factory: { sudoloco_preview_create_view() })
                    .ignoresSafeArea(.container, edges: [.horizontal, .bottom])
            }
        }
    }
}
