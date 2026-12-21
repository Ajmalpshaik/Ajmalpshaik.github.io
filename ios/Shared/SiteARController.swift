// Site AR on iPhone: ARKit tracks the phone, the camera finds the QR code on
// the floor (point 1), the person aims at the second mark (point 2), and the
// model's own two points are lined up with them at 1:1. The model hangs off an
// ARKit anchor at point 1, so it follows ARKit's corrections as it learns the
// site. Then the tiles round the phone stream in, as on the web page.

import ARKit
import AVFoundation
import Combine
import RealityKit
import UIKit
import Vision

@MainActor
final class SiteARController: ObservableObject {
    enum Step { case findQR, point2, aligned }

    @Published private(set) var step: Step = .findQR
    @Published private(set) var message = "Starting AR…"
    @Published private(set) var tiles = ""
    @Published private(set) var check: String?
    @Published private(set) var floorFound = false
    @Published private(set) var anchorKey: String

    /// marks on site may differ from the model by this much before the app warns
    static let apartWarn: Float = 0.05
    /// point 1 is taken once the QR code's centre is seen this many times in a row, within 2 cm
    static let steadySightings = 3

    let arView: ARView
    private let manifest: SiteManifest
    private let manifestURL: URL
    private let radius: Float
    private var anchor: SiteManifest.Anchor

    private let helpers = AnchorEntity(world: .zero)
    private let reticle: ModelEntity
    private let marker: ModelEntity
    private let model = Entity()          // the model, in its own metres
    private var pins = Entity()
    private var site: (arAnchor: ARAnchor, entity: AnchorEntity)?
    private var streamer: TileStreamer?
    private var updates: Cancellable?
    private var hit: SIMD3<Float>?
    private var h1: SIMD3<Float>?
    private var sightings: [SIMD3<Float>] = []
    private var qrBusy = false
    private var qrOther = false
    private var lastQR: TimeInterval = 0
    private var lastStream: TimeInterval = 0
    private var tracking = false
    private var blocked: String?

    private static let green = UIColor(red: 0.12, green: 0.48, blue: 0.23, alpha: 1)
    private static let blue = UIColor(red: 0.11, green: 0.31, blue: 0.85, alpha: 1)

    init(manifest: SiteManifest, manifestURL: URL, anchorKey: String, radius: Float) {
        self.manifest = manifest
        self.manifestURL = manifestURL
        self.anchorKey = anchorKey
        self.anchor = manifest.anchors[anchorKey]!
        self.radius = radius
        arView = ARView(frame: .zero, cameraMode: .ar, automaticallyConfigureSession: false)
        reticle = ModelEntity(mesh: .generatePlane(width: 0.14, depth: 0.14, cornerRadius: 0.07),
                              materials: [Self.flat(.white, 0.85)])
        marker = ModelEntity(mesh: .generatePlane(width: 0.2, depth: 0.2, cornerRadius: 0.1),
                             materials: [Self.flat(Self.green, 0.85)])
        marker.isEnabled = false
        reticle.isEnabled = false
        helpers.addChild(reticle)
        helpers.addChild(marker)
        arView.scene.addAnchor(helpers)
        makePins()
    }

    private static func flat(_ color: UIColor, _ opacity: Float) -> RealityKit.Material {
        var m = UnlitMaterial(color: color)
        m.blending = .transparent(opacity: .init(scale: opacity))
        return m
    }

    // the QR point (green) and the second mark (blue), so you can see they sit on the marks
    private func makePins() {
        pins.removeFromParent()
        pins = Entity()
        for (p, color) in [(anchor.p1, Self.green), (anchor.p2, Self.blue)] {
            let pin = ModelEntity(mesh: .generateBox(size: [0.05, 0.3, 0.05]), materials: [UnlitMaterial(color: color)])
            pin.position = SIMD3(p[0], p[1] + 0.15, p[2])
            pins.addChild(pin)
        }
        model.addChild(pins)
    }

    // ---------------------------------------------------------------- session
    func start() {
        guard ARWorldTrackingConfiguration.isSupported else {
            blocked = "This iPhone cannot run AR."
            updateMessage()
            return
        }
        if AVCaptureDevice.authorizationStatus(for: .video) == .denied {
            blocked = "AR needs the camera. Allow it in Settings › Site AR › Camera."
            updateMessage()
            return
        }
        let config = ARWorldTrackingConfiguration()
        config.planeDetection = [.horizontal]
        arView.session.run(config, options: [.resetTracking, .removeExistingAnchors])
        updates = arView.scene.subscribe(to: SceneEvents.Update.self) { [weak self] _ in self?.tick() }
    }

    func stop() {
        updates?.cancel()
        updates = nil
        streamer?.clear()
        streamer = nil
        arView.session.pause()
    }

    private func tick() {
        guard let frame = arView.session.currentFrame else { return }
        if case .normal = frame.camera.trackingState { tracking = true } else { tracking = false }
        let centre = CGPoint(x: arView.bounds.midX, y: arView.bounds.midY)
        hit = tracking ? floorPoint(centre) : nil
        if floorFound != (hit != nil) { floorFound = hit != nil }
        if let h = hit, step != .aligned {
            reticle.isEnabled = true
            reticle.position = h + SIMD3(0, 0.002, 0)
        } else {
            reticle.isEnabled = false
        }
        let now = frame.timestamp
        if step == .findQR, tracking, !qrBusy, now - lastQR > 0.25 {
            lastQR = now
            findQR(in: frame)
        }
        if step == .aligned, let s = streamer, now - lastStream > 0.4 {
            lastStream = now
            s.update(model.convert(position: arView.cameraTransform.translation, from: nil))
        }
        updateMessage()
    }

    private func floorPoint(_ point: CGPoint) -> SIMD3<Float>? {
        arView.raycast(from: point, allowing: .estimatedPlane, alignment: .horizontal).first?.worldTransform.position
    }

    // ---------------------------------------------------------------- point 1: the QR code
    private struct Sighting {
        let link: SiteLink.Parsed
        let corners: [CGPoint]   // normalised camera-image points, top-left origin
    }

    private func findQR(in frame: ARFrame) {
        qrBusy = true
        let buffer = frame.capturedImage
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let request = VNDetectBarcodesRequest()
            request.symbologies = [.qr]
            try? VNImageRequestHandler(cvPixelBuffer: buffer, orientation: .up).perform([request])
            let found: Sighting? = (request.results ?? []).lazy.compactMap { (o: VNBarcodeObservation) -> Sighting? in
                guard let text = o.payloadStringValue, let url = URL(string: text), let link = SiteLink.parse(url) else { return nil }
                // Vision puts the origin bottom-left; ARKit's image points start top-left
                let corners = [o.topLeft, o.topRight, o.bottomRight, o.bottomLeft].map { CGPoint(x: $0.x, y: 1 - $0.y) }
                return Sighting(link: link, corners: corners)
            }.first
            Task { @MainActor in self?.saw(found, in: frame) }
        }
    }

    private func saw(_ s: Sighting?, in frame: ARFrame) {
        qrBusy = false
        guard step == .findQR, let s else { return }
        qrOther = s.link.manifestURL != manifestURL
        if qrOther { return }
        // a QR code for another point of the same model: switch to that point
        if let key = s.link.anchorKey, key != anchorKey, let a = manifest.anchors[key] {
            anchorKey = key
            anchor = a
            sightings = []
            makePins()
        }
        // the centre is the mean of the four corners on the floor: right even when
        // the code is seen at a slant, where the middle of its picture is not
        var corners: [SIMD3<Float>] = []
        for c in s.corners {
            let query = frame.raycastQuery(from: c, allowing: .estimatedPlane, alignment: .horizontal)
            guard let r = arView.session.raycast(query).first else { return }
            corners.append(r.worldTransform.position)
        }
        let centre = corners.reduce(SIMD3<Float>(repeating: 0), +) / Float(corners.count)
        sightings.append(centre)
        if sightings.count > Self.steadySightings { sightings.removeFirst() }
        marker.isEnabled = true
        marker.position = centre + SIMD3(0, 0.003, 0)
        let mean = sightings.reduce(SIMD3<Float>(repeating: 0), +) / Float(sightings.count)
        if sightings.count == Self.steadySightings, sightings.allSatisfy({ simd_distance($0, mean) < 0.02 }) {
            setPoint1(mean)
        }
    }

    /// if the code is not found: aim the ring at the QR centre and set it by hand
    func setPoint1Here() {
        guard step == .findQR, let h = hit else { return }
        setPoint1(h)
    }

    private func setPoint1(_ p: SIMD3<Float>) {
        h1 = p
        sightings = []
        marker.isEnabled = true
        marker.position = p + SIMD3(0, 0.003, 0)
        step = .point2
        let haptic = UINotificationFeedbackGenerator()
        haptic.notificationOccurred(.success)
    }

    // ---------------------------------------------------------------- point 2 and alignment
    func setPoint2() {
        guard step == .point2, let h1, let h2 = hit else { return }
        let marks = SIMD2(h2.x - h1.x, h2.z - h1.z)
        guard simd_length(marks) >= 0.5 else { return }      // too close to point 1 to give a direction
        let p1 = SIMD3(anchor.p1[0], anchor.p1[1], anchor.p1[2])
        let mdl = SIMD2(anchor.p2[0] - anchor.p1[0], anchor.p2[2] - anchor.p1[2])
        // turn about the vertical so the model's p1 -> p2 runs along the marks' direction
        let yaw = atan2f(marks.x, marks.y) - atan2f(mdl.x, mdl.y)

        let arAnchor = ARAnchor(name: "site", transform: simd_float4x4(translation: h1))
        arView.session.add(anchor: arAnchor)
        let entity = AnchorEntity(anchor: arAnchor)
        model.transform = Transform(matrix: simd_float4x4(simd_quatf(angle: yaw, axis: SIMD3(0, 1, 0)))
                                    * simd_float4x4(translation: -p1))
        entity.addChild(model)
        arView.scene.addAnchor(entity)
        site = (arAnchor, entity)

        let s = TileStreamer(manifest: manifest, manifestURL: manifestURL, parent: model, radius: radius)
        s.onChange = { [weak self, weak s] in
            guard let self, let s else { return }
            if self.tiles != s.summary { self.tiles = s.summary }
        }
        streamer = s
        marker.isEnabled = false
        step = .aligned

        let measured = simd_length(marks)
        let off = (measured - anchor.apart) / anchor.apart
        check = abs(off) > Self.apartWarn
            ? String(format: "Check the marks: %.2f m apart on site, %.2f m in the model. Tap Align again to redo.", measured, anchor.apart)
            : nil
        lastStream = 0
    }

    func alignAgain() {
        streamer?.clear()
        streamer = nil
        if let site {
            site.entity.removeFromParent()
            arView.session.remove(anchor: site.arAnchor)
        }
        model.removeFromParent()
        site = nil
        h1 = nil
        sightings = []
        marker.isEnabled = false
        check = nil
        tiles = ""
        step = .findQR
    }

    // ---------------------------------------------------------------- words on screen
    private func updateMessage() {
        let text: String
        if let blocked {
            text = blocked
        } else if !tracking {
            text = "Move the phone slowly so it can see the floor."
        } else {
            switch step {
            case .findQR:
                if qrOther { text = "This QR code is for another model. Scan it with the Camera app instead." }
                else if !sightings.isEmpty { text = "QR code found. Hold still…" }
                else if hit == nil { text = "Point the phone at the floor near the QR code." }
                else { text = "Hold the phone over the QR code. Point 1 is set by itself." }
            case .point2:
                text = String(format: "Aim the ring at the second mark, %.2f m away. Tap Set point 2.", anchor.apart)
            case .aligned:
                text = "Aligned. Green pin: QR code. Blue pin: second mark. Walk slowly."
            }
        }
        if message != text { message = text }
    }
}

private extension simd_float4x4 {
    init(translation t: SIMD3<Float>) {
        self = matrix_identity_float4x4
        columns.3 = SIMD4(t.x, t.y, t.z, 1)
    }
    var position: SIMD3<Float> { SIMD3(columns.3.x, columns.3.y, columns.3.z) }
}
