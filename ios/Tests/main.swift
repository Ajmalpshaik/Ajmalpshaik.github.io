// Checks for the parts of Site AR that do not need an iPhone: the manifest, the
// QR links and the .glb reader, against the model the website serves.
// Run (macOS):  swiftc -o /tmp/site-ar-check ios/Shared/SiteManifest.swift ios/Shared/GLB.swift ios/Tests/main.swift
//               /tmp/site-ar-check site-ar/m1077858

import Foundation

var failures = 0
func expect(_ ok: Bool, _ what: String) { if !ok { failures += 1; print("FAIL: \(what)") } }

let dir = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "site-ar/m1077858")
let manifest = try JSONDecoder().decode(SiteManifest.self, from: Data(contentsOf: dir.appendingPathComponent("manifest.json")))
expect(manifest.format == "site-ar-1", "manifest format")
expect(manifest.anchors["A1"] != nil, "model has QR point A1")

var tris = 0, parts = 0
for t in manifest.tiles {
    let got = try GLB.parse(Data(contentsOf: dir.appendingPathComponent(t.file)))
    var tileTris = 0
    for p in got {
        expect(p.positions.count == p.normals.count, "\(t.id): one normal per point")
        expect(p.indices.allSatisfy { Int($0) < p.positions.count }, "\(t.id): indices in range")
        expect((0...1).contains(p.color.w), "\(t.id): alpha 0 to 1")
        let outside = p.positions.filter { v in (0..<3).contains { a in v[a] < t.min[a] - 0.01 || v[a] > t.max[a] + 0.01 } }
        expect(outside.isEmpty, "\(t.id): \(outside.count) point(s) outside the tile's box")
        tileTris += p.indices.count / 3
    }
    expect(tileTris == t.tris, "\(t.id): \(tileTris) triangles, manifest says \(t.tris)")
    tris += tileTris
    parts += got.count
}
expect(tris == manifest.totals.tris, "all tiles: \(tris) triangles, manifest says \(manifest.totals.tris)")
expect((try? GLB.parse(Data("not a glb".utf8))) == nil, "rejects a file that is not a GLB")

// QR links
let a1 = SiteLink.parse(URL(string: "https://ajmalps.com/site-ar/?a=A1")!)
expect(a1?.anchorKey == "A1" && a1?.manifestURL.absoluteString == "https://ajmalps.com/site-ar/m1077858/manifest.json", "plain QR link")
let other = SiteLink.parse(URL(string: "https://ajmalps.com/site-ar/?a=B2&m=/site-ar/tower/manifest.json&r=15")!)
expect(other?.manifestURL.absoluteString == "https://ajmalps.com/site-ar/tower/manifest.json" && other?.radius == 15, "link with model and radius")
expect(SiteLink.parse(URL(string: "https://evil.example/site-ar/?a=A1")!) == nil, "refuses another website")
expect(SiteLink.parse(URL(string: "https://ajmalps.com/site-ar/?m=https://evil.example/x.json")!) == nil, "refuses a model on another website")
expect(SiteLink.parse(URL(string: "https://ajmalps.com/site-ar/?m=/site-ar/../secret.json")!) == nil, "refuses a path that climbs out")
expect(SiteLink.parse(URL(string: "http://ajmalps.com/site-ar/?a=A1")!) == nil, "refuses plain http")
expect(SiteLink.parse(URL(string: "https://ajmalps.com/site-ar/?r=500")!)?.radius == nil, "ignores a silly radius")

print(failures == 0 ? "site-ar ios checks passed: \(manifest.tiles.count) tiles, \(parts) meshes, \(tris) triangles" : "\(failures) failure(s)")
exit(failures == 0 ? 0 : 1)
