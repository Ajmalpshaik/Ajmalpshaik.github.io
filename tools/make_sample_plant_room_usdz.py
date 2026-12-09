#!/usr/bin/env python3
"""
Writes toolbox/ar-viewer/sample-plant-room.usdz, the USDZ twin of the AR
Viewer's FBX and IFC samples (tools/make_sample_fbx.py,
tools/make_sample_plant_room_ifc.py): the same plant room, the same sizes,
for its "Try the sample: USDZ" button and its browser check.

It is written with Pixar's own USD library, not three.js, so it arrives the way
a USDZ from another program does, with the cases the viewer has to get right:

- Binary USD (USDC, "crate") inside the package, as most programs write it.
- Centimetres (metersPerUnit 0.01) and Z up, where AR Quick Look and three.js
  work in metres with Y up.
- The slab has a tiled image texture with UVs, stored inside the package.
- The back wall has two materials on one mesh (a GeomSubset): block, and
  paint on the room side.
- The air handling unit is built once and referenced twice, the second copy
  mirrored (scale -1 in X). The stage is then flattened before it is packed,
  the way converters such as Reality Converter write a USDZ: each copy becomes
  its own meshes and the scale -1 stays on the copy. three.js 0.186's
  USDLoader cannot follow references inside a binary layer, so a USDZ that
  keeps them shows parts missing; the page's notes say so.
- See-through glass (opacity 0.3).
- Colours stored linear, as USD means them: the IFC sample's colours, so the
  three samples look the same. three.js 0.186 reads them as sRGB (too dark);
  the page corrects that, and the browser check holds it to it.

Run:   python3 tools/make_sample_plant_room_usdz.py
Needs: pip install usd-core   (only to regenerate the file)
"""

import os
import struct
import tempfile
import zlib

from pxr import Gf, Sdf, Usd, UsdGeom, UsdShade, UsdUtils, Vt

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "toolbox", "ar-viewer", "sample-plant-room.usdz")

CM = 100.0                      # sizes below are in metres, the file in centimetres
SITE = (128.016, 96.012, 0.0)   # metres; the FBX sample's (420 ft, 315 ft)
W, D, H, T = 8.0, 6.0, 3.2, 0.2

# box faces, counter-clockwise seen from outside (USD's default right-handed winding)
#   0 x0y0z0  1 x1y0z0  2 x1y1z0  3 x0y1z0  4 x0y0z1  5 x1y0z1  6 x1y1z1  7 x0y1z1
FACES = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (2, 3, 7, 6), (3, 0, 4, 7), (1, 2, 6, 5)]
#          bottom        top           front -Y      back +Y       left -X       right +X
NORMALS = [(0, 0, -1), (0, 0, 1), (0, -1, 0), (0, 1, 0), (-1, 0, 0), (1, 0, 0)]


def png(path, size=64, tile=16):
    """A grey floor-tile image: light tiles, darker joints."""
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            joint = x % tile in (0, tile - 1) or y % tile in (0, tile - 1)
            row += bytes((120, 120, 116) if joint else (176, 176, 170))
        rows.append(bytes(row))
    raw = zlib.compress(b"".join(rows), 9)

    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)
    with open(path, "wb") as fh:
        fh.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
                 + chunk(b"IDAT", raw) + chunk(b"IEND", b""))


def boxes_mesh(stage, path, boxes, origin=SITE, uv_metres=None):
    """One mesh from several boxes given in metres; points in centimetres."""
    mesh = UsdGeom.Mesh.Define(stage, path)
    pts, counts, index, st, normals = [], [], [], [], []
    for (x0, y0, z0, x1, y1, z1) in boxes:
        base = len(pts)
        for (x, y, z) in [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
                          (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]:
            pts.append(Gf.Vec3f((x + origin[0]) * CM, (y + origin[1]) * CM, (z + origin[2]) * CM))
        for face, n in zip(FACES, NORMALS):
            counts.append(4)
            index.extend(base + k for k in face)
            normals.extend([Gf.Vec3f(*n)] * 4)     # one per face corner: hard edges, as converters write them
            if uv_metres:   # planar UVs from plan position: one tile image per uv_metres
                for k in face:
                    p = pts[base + k]
                    st.append(Gf.Vec2f(p[0] / CM / uv_metres, p[1] / CM / uv_metres))
    mesh.CreatePointsAttr(Vt.Vec3fArray(pts))
    mesh.CreateFaceVertexCountsAttr(Vt.IntArray(counts))
    mesh.CreateFaceVertexIndicesAttr(Vt.IntArray(index))
    mesh.CreateSubdivisionSchemeAttr(UsdGeom.Tokens.none)
    mesh.CreateNormalsAttr(Vt.Vec3fArray(normals))
    mesh.SetNormalsInterpolation(UsdGeom.Tokens.faceVarying)
    if st:
        UsdGeom.PrimvarsAPI(mesh).CreatePrimvar("st", Sdf.ValueTypeNames.TexCoord2fArray,
                                                UsdGeom.Tokens.faceVarying).Set(Vt.Vec2fArray(st))
    return mesh


def linear(c):
    """A colour as picked on screen (sRGB, as the IFC and FBX samples give it) in the
    linear value USD stores: Pixar's preview shader lights diffuseColor as it stands."""
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def material(stage, name, rgb, opacity=1.0, texture=None):
    mat = UsdShade.Material.Define(stage, f"/PlantRoom/Materials/{name}")
    sh = UsdShade.Shader.Define(stage, f"/PlantRoom/Materials/{name}/Surface")
    sh.CreateIdAttr("UsdPreviewSurface")
    sh.CreateInput("roughness", Sdf.ValueTypeNames.Float).Set(0.8)
    sh.CreateInput("metallic", Sdf.ValueTypeNames.Float).Set(0.0)
    if opacity < 1:
        sh.CreateInput("opacity", Sdf.ValueTypeNames.Float).Set(opacity)
    if texture:
        reader = UsdShade.Shader.Define(stage, f"/PlantRoom/Materials/{name}/StReader")
        reader.CreateIdAttr("UsdPrimvarReader_float2")
        reader.CreateInput("varname", Sdf.ValueTypeNames.Token).Set("st")
        tex = UsdShade.Shader.Define(stage, f"/PlantRoom/Materials/{name}/Image")
        tex.CreateIdAttr("UsdUVTexture")
        tex.CreateInput("file", Sdf.ValueTypeNames.Asset).Set(texture)
        tex.CreateInput("wrapS", Sdf.ValueTypeNames.Token).Set("repeat")
        tex.CreateInput("wrapT", Sdf.ValueTypeNames.Token).Set("repeat")
        tex.CreateInput("st", Sdf.ValueTypeNames.Float2).ConnectToSource(reader.ConnectableAPI(), "result")
        sh.CreateInput("diffuseColor", Sdf.ValueTypeNames.Color3f).ConnectToSource(tex.ConnectableAPI(), "rgb")
    else:
        sh.CreateInput("diffuseColor", Sdf.ValueTypeNames.Color3f).Set(Gf.Vec3f(*(linear(c) for c in rgb)))
    mat.CreateSurfaceOutput().ConnectToSource(sh.ConnectableAPI(), "surface")
    return mat


def bind(prim, mat):
    UsdShade.MaterialBindingAPI.Apply(prim.GetPrim()).Bind(mat)


with tempfile.TemporaryDirectory() as tmp:
    png(os.path.join(tmp, "floor_tiles.png"))
    layer = os.path.join(tmp, "plant_room.usdc")
    stage = Usd.Stage.CreateNew(layer)
    UsdGeom.SetStageUpAxis(stage, UsdGeom.Tokens.z)
    UsdGeom.SetStageMetersPerUnit(stage, 0.01)
    room = UsdGeom.Xform.Define(stage, "/PlantRoom")
    stage.SetDefaultPrim(room.GetPrim())

    M = {
        "tiles": material(stage, "Floor_Tiles", None, texture="floor_tiles.png"),
        "block": material(stage, "Masonry_Concrete_Block", (0.80, 0.70, 0.55)),
        "paint": material(stage, "Paint_Off_White", (0.93, 0.92, 0.88)),
        "glass": material(stage, "Glass", (0.55, 0.70, 0.78), opacity=0.3),
        "ahu": material(stage, "Metal_Painted_Green", (0.30, 0.55, 0.38)),
        "collar": material(stage, "Galvanised_Steel", (0.78, 0.80, 0.82)),
        "duct": material(stage, "Supply_Air_Blue", (0.30, 0.55, 0.85)),
    }

    bind(boxes_mesh(stage, "/PlantRoom/Floor", [(-T, -T, -0.25, W + T, D + T, 0)], uv_metres=0.6), M["tiles"])

    # back wall: block, with its room-side face (front, -Y) painted. Every face is in a
    # GeomSubset, the way converters write a mesh with two materials (three.js 0.186
    # leaves out faces that are in no subset)
    back = boxes_mesh(stage, "/PlantRoom/BackWall", [(-T, D, 0, W + T, D + T, H)])
    bind(back, M["block"])
    for name, faces, mat in (("RoomSide", [2], M["paint"]), ("Block", [0, 1, 3, 4, 5], M["block"])):
        bind(UsdGeom.Subset.CreateGeomSubset(back, name, UsdGeom.Tokens.face, Vt.IntArray(faces),
                                             UsdShade.Tokens.materialBind, UsdGeom.Tokens.partition), mat)

    bind(boxes_mesh(stage, "/PlantRoom/LeftWall", [(-T, 0, 0, 0, D, H)]), M["block"])
    bind(boxes_mesh(stage, "/PlantRoom/RightWall", [(W, 0, 0, W + T, 2.0, H), (W, 4.0, 0, W + T, D, H),
                                                     (W, 2.0, 0, W + T, 4.0, 0.9), (W, 2.0, 2.4, W + T, 4.0, H)]),
         M["block"])
    bind(boxes_mesh(stage, "/PlantRoom/Window", [(W + 0.08, 2.0, 0.9, W + 0.12, 4.0, 2.4)]), M["glass"])

    # the air handling unit, built once at the origin (corner at 0,0,0) and referenced twice
    UsdGeom.Xform.Define(stage, "/PlantRoom/Library")
    stage.GetPrimAtPath("/PlantRoom/Library").SetSpecifier(Sdf.SpecifierClass)
    UsdGeom.Xform.Define(stage, "/PlantRoom/Library/AHU")
    bind(boxes_mesh(stage, "/PlantRoom/Library/AHU/Casing", [(0, 0, 0, 2.4, 1.2, 1.6)], origin=(0, 0, 0)), M["ahu"])
    bind(boxes_mesh(stage, "/PlantRoom/Library/AHU/Collar", [(2.4, 0.3, 0.9, 2.9, 0.9, 1.4)], origin=(0, 0, 0)),
         M["collar"])
    for name, x, sx in (("AHU_1", 0.6, 1.0), ("AHU_2", 7.4, -1.0)):
        copy = UsdGeom.Xform.Define(stage, f"/PlantRoom/{name}")
        copy.GetPrim().GetReferences().AddInternalReference("/PlantRoom/Library/AHU")
        copy.AddTranslateOp().Set(Gf.Vec3d((SITE[0] + x) * CM, (SITE[1] + 3.8) * CM, SITE[2] * CM))
        if sx < 0:
            copy.AddScaleOp().Set(Gf.Vec3f(sx, 1.0, 1.0))

    bind(boxes_mesh(stage, "/PlantRoom/SupplyDuct", [(1.0, 4.1, 2.6, 7.0, 4.7, 3.0), (3.3, 4.1, 1.4, 3.8, 4.7, 2.6),
                                                     (4.2, 4.1, 1.4, 4.7, 4.7, 2.6)]), M["duct"])
    # flatten: references resolved into plain prims, and the library (a class, never drawn) left out
    flat = stage.Flatten()
    edit = Sdf.BatchNamespaceEdit()
    edit.Add("/PlantRoom/Library", Sdf.Path.emptyPath)
    if not flat.Apply(edit):
        raise SystemExit("could not remove the library prim")
    flat_path = os.path.join(tmp, "plant_room_flat.usdc")
    flat.Export(flat_path)
    if os.path.exists(OUT):
        os.remove(OUT)
    if not UsdUtils.CreateNewUsdzPackage(Sdf.AssetPath(flat_path), OUT):
        raise SystemExit("packaging the USDZ failed")

print(f"wrote {os.path.relpath(OUT, ROOT)} ({os.path.getsize(OUT):,} bytes)")
