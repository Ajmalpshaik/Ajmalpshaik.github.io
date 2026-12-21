// Site AR: reads the .glb tiles that tools/make_site_ar_tiles.mjs writes.
//
// RealityKit cannot open glTF, and the tiles are simple, so this reads exactly
// what the tiler writes and nothing more: per mesh one triangle list with float
// positions and normals, 16- or 32-bit indices, and a plain base colour. No
// node transforms (the tiler writes none), textures or animation.
// Foundation only, so tools/ios checks can compile it on its own.

import Foundation
import simd

struct TilePart {
    var positions: [SIMD3<Float>]
    var normals: [SIMD3<Float>]
    var indices: [UInt32]
    /// glTF baseColorFactor: linear RGB, then alpha
    var color: SIMD4<Float>
}

enum GLBError: Error {
    case notGLB
    case unsupported(String)
}

enum GLB {
    static func parse(_ data: Data) throws -> [TilePart] {
        let bytes = [UInt8](data)
        func u32(_ o: Int) -> UInt32 {
            UInt32(bytes[o]) | UInt32(bytes[o + 1]) << 8 | UInt32(bytes[o + 2]) << 16 | UInt32(bytes[o + 3]) << 24
        }
        guard bytes.count >= 28, u32(0) == 0x4654_6C67, u32(4) == 2 else { throw GLBError.notGLB }
        let jsonLength = Int(u32(12))
        guard u32(16) == 0x4E4F_534A, 20 + jsonLength + 8 <= bytes.count else { throw GLBError.notGLB }
        let binHeader = 20 + jsonLength
        let binLength = Int(u32(binHeader))
        let binStart = binHeader + 8
        guard u32(binHeader + 4) == 0x004E_4942, binStart + binLength <= bytes.count else { throw GLBError.notGLB }

        let doc = try JSONDecoder().decode(Doc.self, from: Data(bytes[20..<(20 + jsonLength)]))

        func start(_ a: Doc.Accessor, stride: Int) throws -> Int {
            guard a.bufferView < doc.bufferViews.count else { throw GLBError.unsupported("bufferView") }
            let v = doc.bufferViews[a.bufferView]
            let s = binStart + (v.byteOffset ?? 0) + (a.byteOffset ?? 0)
            guard a.count >= 0, s + a.count * stride <= binStart + binLength else { throw GLBError.unsupported("accessor out of range") }
            return s
        }
        func float(_ o: Int) -> Float { Float(bitPattern: u32(o)) }
        func vec3(_ index: Int) throws -> [SIMD3<Float>] {
            let a = doc.accessors[index]
            guard a.componentType == 5126, a.type == "VEC3" else { throw GLBError.unsupported("VEC3 float") }
            let s = try start(a, stride: 12)
            return (0..<a.count).map { i in
                let o = s + i * 12
                return SIMD3(float(o), float(o + 4), float(o + 8))
            }
        }
        func indices(_ index: Int) throws -> [UInt32] {
            let a = doc.accessors[index]
            guard a.type == "SCALAR" else { throw GLBError.unsupported("index type") }
            switch a.componentType {
            case 5123:
                let s = try start(a, stride: 2)
                return (0..<a.count).map { i in UInt32(bytes[s + i * 2]) | UInt32(bytes[s + i * 2 + 1]) << 8 }
            case 5125:
                let s = try start(a, stride: 4)
                return (0..<a.count).map { i in u32(s + i * 4) }
            default:
                throw GLBError.unsupported("index component type")
            }
        }

        var parts: [TilePart] = []
        for mesh in doc.meshes {
            for prim in mesh.primitives {
                guard (prim.mode ?? 4) == 4 else { throw GLBError.unsupported("not triangles") }
                guard let p = prim.attributes["POSITION"], let n = prim.attributes["NORMAL"], let ix = prim.indices,
                      p < doc.accessors.count, n < doc.accessors.count, ix < doc.accessors.count else {
                    throw GLBError.unsupported("missing positions, normals or indices")
                }
                let positions = try vec3(p), normals = try vec3(n), idx = try indices(ix)
                guard positions.count == normals.count, idx.count % 3 == 0,
                      idx.allSatisfy({ Int($0) < positions.count }) else { throw GLBError.unsupported("broken mesh") }
                var color = SIMD4<Float>(1, 1, 1, 1)
                if let m = prim.material, let mats = doc.materials, m < mats.count,
                   let f = mats[m].pbrMetallicRoughness?.baseColorFactor, f.count == 4 {
                    color = SIMD4(f[0], f[1], f[2], f[3])
                }
                parts.append(TilePart(positions: positions, normals: normals, indices: idx, color: color))
            }
        }
        return parts
    }

    private struct Doc: Decodable {
        struct Accessor: Decodable {
            let bufferView: Int
            let byteOffset: Int?
            let componentType: Int
            let count: Int
            let type: String
        }
        struct View: Decodable { let byteOffset: Int?; let byteLength: Int }
        struct Primitive: Decodable {
            let attributes: [String: Int]
            let indices: Int?
            let material: Int?
            let mode: Int?
        }
        struct Mesh: Decodable { let primitives: [Primitive] }
        struct PBR: Decodable { let baseColorFactor: [Float]? }
        struct Material: Decodable { let pbrMetallicRoughness: PBR? }

        let accessors: [Accessor]
        let bufferViews: [View]
        let meshes: [Mesh]
        let materials: [Material]?
    }
}
