// Site AR on iPhone: the start card and the AR screen.

import ARKit
import RealityKit
import SwiftUI

/// What both the app and the App Clip show. A QR link (from the Camera app, or
/// a universal link) picks the model and the QR point; with none, the sample.
struct SiteRoot: View {
    @State private var link = SiteLink.sample

    var body: some View {
        ContentView(link: link)
            .onOpenURL { url in if let l = SiteLink.parse(url) { link = l } }
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                if let url = activity.webpageURL, let l = SiteLink.parse(url) { link = l }
            }
    }
}

struct ContentView: View {
    let link: SiteLink.Parsed
    @State private var manifest: SiteManifest?
    @State private var problem: String?
    @State private var controller: SiteARController?

    private var anchorKey: String? {
        guard let m = manifest else { return nil }
        if let k = link.anchorKey, m.anchors[k] != nil { return k }
        return m.anchors.keys.sorted().first
    }

    var body: some View {
        Group {
            if let controller {
                ARScreen(controller: controller) { self.controller = nil }
            } else {
                startCard
            }
        }
        .task(id: link) { await load() }
    }

    private func load() async {
        controller = nil
        manifest = nil
        problem = nil
        do {
            var request = URLRequest(url: link.manifestURL)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            let (data, response) = try await URLSession.shared.data(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
            let m = try JSONDecoder().decode(SiteManifest.self, from: data)
            guard m.format == "site-ar-1" else { throw URLError(.cannotParseResponse) }
            manifest = m
            if m.anchors.isEmpty { problem = "This model has no QR point set, so it cannot be lined up on site." }
        } catch {
            problem = "The model list could not be loaded. Check your internet connection and scan again."
        }
    }

    private var startCard: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("SITE AR · TEST").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                Text(manifest?.name ?? "Model on site").font(.largeTitle.bold())
                Text("See the model at real size, 1:1, at its place on site. Only the part near you is loaded, and more loads as you walk.")
                    .foregroundStyle(.secondary)

                if let m = manifest, let key = anchorKey, let a = m.anchors[key] {
                    VStack(spacing: 6) {
                        fact("Model", String(format: "%d tiles · %.1f MB in all", m.totals.tiles, Double(m.totals.bytes) / 1_048_576))
                        fact("QR point", "\(key) · \(a.label)")
                        fact("Second mark", String(format: "%.2f m from the QR code", a.apart))
                        fact("Loads within", String(format: "%g m of you", link.radius ?? m.radius))
                    }
                    .padding(12)
                    .background(RoundedRectangle(cornerRadius: 14).fill(Color(.secondarySystemBackground)))
                }

                Text("On site:").bold()
                VStack(alignment: .leading, spacing: 6) {
                    Text("1. Stand next to the QR code on the floor. Tap Start AR.")
                    Text("2. Hold the phone over the QR code. Point 1 is set by itself.")
                    Text("3. Aim the ring at the second mark. Tap Set point 2.")
                    Text("4. The model lines up with the two marks. Walk slowly; nearby parts load as you go.")
                }

                Button {
                    if let m = manifest, let key = anchorKey {
                        controller = SiteARController(manifest: m, manifestURL: link.manifestURL, anchorKey: key,
                                                      radius: link.radius ?? m.radius)
                    }
                } label: {
                    Text("Start AR").font(.headline).frame(maxWidth: .infinity, minHeight: 50)
                }
                .buttonStyle(.borderedProminent)
                .tint(.black)
                .clipShape(Capsule())
                .disabled(manifest == nil || anchorKey == nil || !ARWorldTrackingConfiguration.isSupported)

                if let problem {
                    Text(problem).foregroundStyle(.red).font(.subheadline)
                } else if manifest == nil {
                    ProgressView("Loading…")
                } else if !ARWorldTrackingConfiguration.isSupported {
                    Text("This iPhone cannot run AR.").foregroundStyle(.red).font(.subheadline)
                }
            }
            .padding(22)
        }
    }

    private func fact(_ k: String, _ v: String) -> some View {
        HStack(alignment: .top) {
            Text(k).foregroundStyle(.secondary)
            Spacer()
            Text(v).bold().multilineTextAlignment(.trailing)
        }
        .font(.subheadline)
    }
}

struct ARScreen: View {
    @ObservedObject var controller: SiteARController
    let exit: () -> Void

    var body: some View {
        ZStack {
            ARContainer(arView: controller.arView).ignoresSafeArea()
            VStack(alignment: .leading, spacing: 8) {
                pill(controller.message)
                if !controller.tiles.isEmpty { pill(controller.tiles, small: true) }
                if let check = controller.check { pill(check, warn: true) }
                Spacer()
                HStack(spacing: 10) {
                    switch controller.step {
                    case .findQR:
                        button("Set point 1 here", main: false) { controller.setPoint1Here() }
                            .disabled(!controller.floorFound)
                    case .point2:
                        button("Set point 2", main: true) { controller.setPoint2() }
                            .disabled(!controller.floorFound)
                    case .aligned:
                        EmptyView()
                    }
                    if controller.step != .findQR {
                        button("Align again", main: false) { controller.alignAgain() }
                    }
                    button("Exit", main: false) { exit() }
                }
                .frame(maxWidth: .infinity)
            }
            .padding()
        }
        .onAppear { controller.start() }
        .onDisappear { controller.stop() }
        .statusBarHidden()
    }

    private func pill(_ text: String, small: Bool = false, warn: Bool = false) -> some View {
        Text(text)
            .font(small ? .caption.monospaced() : .subheadline.weight(.medium))
            .foregroundStyle(.white)
            .padding(.horizontal, small ? 12 : 14)
            .padding(.vertical, small ? 6 : 10)
            .background(RoundedRectangle(cornerRadius: 16).fill(warn ? Color.orange.opacity(0.9) : Color.black.opacity(0.7)))
    }

    private func button(_ title: String, main: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.subheadline.weight(.semibold)).padding(.horizontal, 18).frame(minHeight: 50)
        }
        .foregroundStyle(main ? Color.black : Color.white)
        .background(Capsule().fill(main ? Color.white : Color.black.opacity(0.72)))
    }
}

struct ARContainer: UIViewRepresentable {
    let arView: ARView
    func makeUIView(context: Context) -> ARView { arView }
    func updateUIView(_ uiView: ARView, context: Context) {}
}
