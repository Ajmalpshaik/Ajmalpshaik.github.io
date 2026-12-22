// Site AR: the model list the website serves, and the QR links that open it.
// Foundation only, so tools/ios checks can compile it on its own.

import Foundation

/// site-ar/<project>/manifest.json, written by tools/make_site_ar_tiles.mjs.
/// All points are model metres, Y up, the same space as the tiles.
struct SiteManifest: Decodable {
    struct Bounds: Decodable { let min: [Float]; let max: [Float] }
    struct Totals: Decodable { let tiles: Int; let bytes: Int; let tris: Int }
    /// One QR point: p1 is where the QR code's centre sits, p2 the second floor mark.
    struct Anchor: Decodable { let label: String; let p1: [Float]; let p2: [Float]; let apart: Float }
    struct Tile: Decodable { let id: String; let file: String; let min: [Float]; let max: [Float]; let bytes: Int; let tris: Int }

    let format: String
    let name: String
    let radius: Float
    let bounds: Bounds
    let totals: Totals
    let anchors: [String: Anchor]
    let tiles: [Tile]
}

/// A Site AR link, as printed in the QR code:
/// https://ajmalps.com/site-ar/?a=A1[&m=/site-ar/<project>/manifest.json][&r=10]
enum SiteLink {
    static let host = "ajmalps.com"
    static let defaultManifest = "/site-ar/m1077858/manifest.json"

    struct Parsed: Equatable {
        let manifestURL: URL
        let anchorKey: String?
        let radius: Float?
    }

    /// Only links to this website: a QR code cannot point the app at someone else's files.
    static func parse(_ url: URL) -> Parsed? {
        guard let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
              c.scheme == "https", c.host == host || c.host == "www." + host,
              c.path.hasPrefix("/site-ar") else { return nil }
        var q: [String: String] = [:]
        for item in c.queryItems ?? [] where q[item.name] == nil {
            if let v = item.value { q[item.name] = v }
        }
        let m = q["m"] ?? defaultManifest
        guard m.hasPrefix("/site-ar/"), !m.contains(".."), let manifestURL = URL(string: "https://\(host)\(m)") else { return nil }
        var radius: Float?
        if let r = q["r"].flatMap(Float.init), r >= 3, r <= 50 { radius = r }
        return Parsed(manifestURL: manifestURL, anchorKey: q["a"], radius: radius)
    }

    static var sample: Parsed {
        Parsed(manifestURL: URL(string: "https://\(host)\(defaultManifest)")!, anchorKey: nil, radius: nil)
    }
}
