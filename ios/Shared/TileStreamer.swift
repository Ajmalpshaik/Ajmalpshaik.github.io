// Site AR: keeps the tiles near the phone in the scene, as the web page does.
// Tiles within `radius` of the phone load, nearest first, a few at a time;
// tiles more than radius + 4 m away are dropped, so a step back and forth at
// the edge does not fetch the same tile again and again.

import RealityKit
import UIKit

@MainActor
final class TileStreamer {
    static let dropMargin: Float = 4
    static let maxLoads = 3

    private enum Slot {
        case loading
        case ready(Entity)
        case failed
    }

    private let tiles: [SiteManifest.Tile]
    private let manifestURL: URL
    private let parent: Entity
    private let radius: Float
    private var slots: [String: Slot] = [:]
    private var busy = 0
    private var here: SIMD3<Float>?
    private var generation = 0
    private var bytes = 0
    var onChange: () -> Void = {}

    init(manifest: SiteManifest, manifestURL: URL, parent: Entity, radius: Float) {
        self.tiles = manifest.tiles
        self.manifestURL = manifestURL
        self.parent = parent
        self.radius = radius
    }

    var summary: String {
        var ready = 0, loading = 0, failed = 0
        for slot in slots.values {
            switch slot {
            case .ready: ready += 1
            case .loading: loading += 1
            case .failed: failed += 1
            }
        }
        var text = String(format: "Tiles %d of %d loaded · %.2f MB", ready, tiles.count, Double(bytes) / 1_048_576)
        if loading > 0 { text += " · loading \(loading)" }
        if failed > 0 { text += " · weak signal, retrying" }
        return text
    }

    /// `p`: where the phone is, in model metres
    func update(_ p: SIMD3<Float>) {
        here = p
        for t in tiles {
            if case .ready(let e)? = slots[t.id], distance(t, p) > radius + Self.dropMargin {
                e.removeFromParent()
                slots[t.id] = nil
                bytes -= t.bytes
            }
        }
        pump()
    }

    func clear() {
        generation += 1
        for case .ready(let e) in slots.values { e.removeFromParent() }
        slots = [:]
        busy = 0
        bytes = 0
        here = nil
        onChange()
    }

    // flat distance from the phone to the tile's box
    private func distance(_ t: SiteManifest.Tile, _ p: SIMD3<Float>) -> Float {
        let dx = max(t.min[0] - p.x, 0, p.x - t.max[0])
        let dz = max(t.min[2] - p.z, 0, p.z - t.max[2])
        return (dx * dx + dz * dz).squareRoot()
    }

    private func pump() {
        guard let p = here else { return }
        let need = tiles
            .filter { slots[$0.id] == nil && distance($0, p) <= radius }
            .sorted { distance($0, p) < distance($1, p) }
        for t in need where busy < Self.maxLoads { load(t) }
        onChange()
    }

    private func load(_ t: SiteManifest.Tile) {
        guard let url = URL(string: t.file, relativeTo: manifestURL)?.absoluteURL else { slots[t.id] = .failed; return }
        slots[t.id] = .loading
        busy += 1
        let gen = generation
        Task {
            var entity: Entity?
            do {
                let (data, response) = try await URLSession.shared.data(from: url)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
                let parts = try await Task.detached(priority: .userInitiated) { try GLB.parse(data) }.value
                entity = try Self.makeEntity(parts)
            } catch {
                entity = nil
            }
            guard gen == generation else { return }       // cleared while loading
            busy -= 1
            if let entity {
                if case .loading? = slots[t.id] {
                    parent.addChild(entity)
                    slots[t.id] = .ready(entity)
                    bytes += t.bytes
                }
            } else {
                slots[t.id] = .failed
                // try again later, if the signal comes back
                Task {
                    try? await Task.sleep(nanoseconds: 5_000_000_000)
                    guard gen == generation, case .failed? = slots[t.id] else { return }
                    slots[t.id] = nil
                    pump()
                }
            }
            pump()
        }
    }

    static func makeEntity(_ parts: [TilePart]) throws -> Entity {
        let root = Entity()
        for part in parts where !part.indices.isEmpty {
            var d = MeshDescriptor(name: "part")
            d.positions = MeshBuffers.Positions(part.positions)
            d.normals = MeshBuffers.Normals(part.normals)
            d.primitives = .triangles(part.indices)
            let mesh = try MeshResource.generate(from: [d])
            root.addChild(ModelEntity(mesh: mesh, materials: [material(part.color)]))
        }
        return root
    }

    // glTF colours are linear; UIColor wants sRGB
    private static func srgb(_ c: Float) -> CGFloat {
        let v = c <= 0.0031308 ? 12.92 * c : 1.055 * powf(c, 1 / 2.4) - 0.055
        return CGFloat(min(max(v, 0), 1))
    }

    private static func material(_ c: SIMD4<Float>) -> RealityKit.Material {
        var m = PhysicallyBasedMaterial()
        m.baseColor = .init(tint: UIColor(red: srgb(c.x), green: srgb(c.y), blue: srgb(c.z), alpha: 1))
        m.roughness = 0.9
        m.metallic = 0.0
        m.faceCulling = .none
        if c.w < 1 { m.blending = .transparent(opacity: .init(scale: c.w)) }
        return m
    }
}
