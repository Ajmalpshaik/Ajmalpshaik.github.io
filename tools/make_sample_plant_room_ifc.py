#!/usr/bin/env python3
"""
Writes toolbox/ar-viewer/sample-plant-room.ifc, the IFC twin of the AR
Viewer's FBX sample (tools/make_sample_fbx.py): the same plant room, the same
sizes, for its "Try the sample: IFC" button and its browser check.

It is generated, not exported from Revit, so every line of it is ours to
publish. It is written the way a Revit IFC arrives, because those are the
cases the viewer has to get right:

- IFC2X3, Revit's default schema. Millimetres, Z up, and the site placed far
  from the origin the way shared coordinates put it.
- Every solid carries its colour as a surface style. Revit writes a material's
  Shading colour (Material Browser > Graphics > Shading) there, so these are
  the colours the AR Viewer has to show.
- The right wall has a real opening cut by an IfcOpeningElement, with the
  window in it. The opening's own box must not show in AR.
- One room (IfcSpace) that must not show either: Revit exports rooms as
  solid boxes.
- The air handling unit is one shared shape (a representation map on its type)
  used twice, the second copy mirrored, the way a mirrored family arrives.
  It has two colours: green casing, galvanised collar.
- The back wall has two layers in two colours.

Run:   python3 tools/make_sample_plant_room_ifc.py
Needs: pip install ifcopenshell   (0.9 or newer; only to regenerate the file)
"""

import os

import numpy as np
from ifcopenshell.api import aggregate, context, feature, geometry, project as proj, root, spatial, style, unit
from ifcopenshell.api.owner import settings as owner_settings

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "toolbox", "ar-viewer", "sample-plant-room.ifc")

MM = 1000.0                  # geometry is written in millimetres, placements in metres
SITE = (128.016, 96.012)     # metres; the FBX sample's (420 ft, 315 ft)
W, D, H, T = 8.0, 6.0, 3.2, 0.2   # room inside 8 x 6 m, 3.2 m to the slab, 200 mm walls

f = proj.create_file(version="IFC2X3")
# IFC2X3 stamps every object with who made it and with what
_org = f.createIfcOrganization(None, "ajmalps.com", None, None, None)
_user = f.createIfcPersonAndOrganization(f.createIfcPerson(None, None, "Sample"), _org)
_app = f.createIfcApplication(_org, "1", "make_sample_plant_room_ifc.py", "ajmalps-sample")
owner_settings.get_user = lambda _f: _user
owner_settings.get_application = lambda _f: _app
project =root.create_entity(f, ifc_class="IfcProject", name="AR Viewer sample plant room")
unit.assign_unit(f, units=[unit.add_si_unit(f, "LENGTHUNIT", "MILLI"),
                           unit.add_si_unit(f, "AREAUNIT"),
                           unit.add_si_unit(f, "VOLUMEUNIT")])
model_ctx = context.add_context(f, context_type="Model")
body = context.add_context(f, context_type="Model", context_identifier="Body",
                           target_view="MODEL_VIEW", parent=model_ctx)


def moved(x=0.0, y=0.0, z=0.0):
    m = np.eye(4)
    m[:3, 3] = (x, y, z)
    return m


site = root.create_entity(f, ifc_class="IfcSite", name="Default Site")
building = root.create_entity(f, ifc_class="IfcBuilding", name="Plant Room")
level = root.create_entity(f, ifc_class="IfcBuildingStorey", name="Level 00")
level.Elevation = 0.0
aggregate.assign_object(f, products=[site], relating_object=project)
aggregate.assign_object(f, products=[building], relating_object=site)
aggregate.assign_object(f, products=[level], relating_object=building)
geometry.edit_object_placement(f, product=site, matrix=moved(*SITE))
geometry.edit_object_placement(f, product=building, matrix=moved(*SITE))
geometry.edit_object_placement(f, product=level, matrix=moved(*SITE))


# ------------------------------------------------------------------- colours
def surface(name, rgb, transparency=0.0):
    s = style.add_style(f, name=name)
    style.add_surface_style(f, style=s, ifc_class="IfcSurfaceStyleRendering", attributes={
        "SurfaceColour": {"Name": None, "Red": rgb[0], "Green": rgb[1], "Blue": rgb[2]},
        "Transparency": transparency, "ReflectanceMethod": "NOTDEFINED"})
    return s


S = {
    "concrete": surface("Concrete - Cast-in-Place Gray", (0.62, 0.62, 0.60)),
    "block":    surface("Masonry - Concrete Block", (0.80, 0.70, 0.55)),
    "paint":    surface("Paint - Off White", (0.93, 0.92, 0.88)),
    "frame":    surface("Aluminium - Dark Grey", (0.20, 0.21, 0.23)),
    "glass":    surface("Glass", (0.55, 0.70, 0.78), 0.7),
    "ahu":      surface("Metal - Painted - Green", (0.30, 0.55, 0.38)),
    "collar":   surface("Galvanised Steel", (0.78, 0.80, 0.82)),
    "duct":     surface("Supply Air - Blue", (0.30, 0.55, 0.85)),
}


# ------------------------------------------------------------------ geometry
def box(x0, y0, z0, x1, y1, z1):
    """An axis-aligned block, corners in metres relative to the level."""
    dx, dy, dz = x1 - x0, y1 - y0, z1 - z0
    prof = f.createIfcRectangleProfileDef(
        "AREA", None, f.createIfcAxis2Placement2D(f.createIfcCartesianPoint((dx * MM / 2, dy * MM / 2))),
        dx * MM, dy * MM)
    pos = f.createIfcAxis2Placement3D(f.createIfcCartesianPoint((x0 * MM, y0 * MM, z0 * MM)))
    return f.createIfcExtrudedAreaSolid(prof, pos, f.createIfcDirection((0.0, 0.0, 1.0)), dz * MM)


def styled(parts):
    for item, st in parts:
        if st is not None:
            style.assign_item_style(f, item=item, style=st)
    return [p[0] for p in parts]


def element(ifc_class, name, parts, tag, at=(0.0, 0.0), contained=True):
    e = root.create_entity(f, ifc_class=ifc_class, name=f"{name}:{tag}")
    e.Tag = str(tag)
    rep = f.createIfcShapeRepresentation(body, "Body", "SweptSolid", styled(parts))
    geometry.edit_object_placement(f, product=e, matrix=moved(SITE[0] + at[0], SITE[1] + at[1]))
    geometry.assign_representation(f, product=e, representation=rep)
    if contained:
        spatial.assign_container(f, products=[e], relating_structure=level)
    return e


element("IfcSlab", "Floor:Generic 250mm", [(box(-T, -T, -0.25, W + T, D + T, 0), S["concrete"])], 312101)
# back wall: 185 mm block with a 15 mm painted layer on the room side
element("IfcWallStandardCase", "Basic Wall:Generic 200mm Block + Paint",
        [(box(-T, D + 0.015, 0, W + T, D + T, H), S["block"]),
         (box(-T, D, 0, W + T, D + 0.015, H), S["paint"])], 312102)
element("IfcWallStandardCase", "Basic Wall:Generic 200mm Block", [(box(-T, 0, 0, 0, D, H), S["block"])], 312103)
right = element("IfcWallStandardCase", "Basic Wall:Generic 200mm Block",
                [(box(W, 0, 0, W + T, D, H), S["block"])], 312104)
# the window opening in the right wall, 2 m wide, sill at 0.9 m, head at 2.4 m
hole = element("IfcOpeningElement", "Opening", [(box(W - 0.05, 2.0, 0.9, W + T + 0.05, 4.0, 2.4), None)],
               312105, contained=False)
feature.add_feature(f, feature=hole, element=right)
element("IfcWindow", "Fixed:2000 x 1500mm",
        [(box(W + 0.05, 2.0, 0.9, W + 0.15, 2.05, 2.4), S["frame"]),
         (box(W + 0.05, 3.95, 0.9, W + 0.15, 4.0, 2.4), S["frame"]),
         (box(W + 0.05, 2.05, 0.9, W + 0.15, 3.95, 0.95), S["frame"]),
         (box(W + 0.05, 2.05, 2.35, W + 0.15, 3.95, 2.4), S["frame"]),
         (box(W + 0.08, 2.05, 0.95, W + 0.12, 3.95, 2.35), S["glass"])], 312106)

# the room, which Revit exports as a solid box when rooms are switched on
room = root.create_entity(f, ifc_class="IfcSpace", name="001")
room.LongName = "Plant Room"
geometry.edit_object_placement(f, product=room, matrix=moved(*SITE))
geometry.assign_representation(f, product=room, representation=f.createIfcShapeRepresentation(
    body, "Body", "SweptSolid", [box(0, 0, 0, W, D, H)]))
aggregate.assign_object(f, products=[room], relating_object=level)

# air handling unit, 2.4 x 1.2 x 1.6 m with an outlet collar: one shape on the type, used
# twice. Its origin is one corner, so the mirrored copy lands beside the first.
ahu_type = root.create_entity(f, ifc_class="IfcUnitaryEquipmentType", name="AHU:Packaged 5000 L/s")
ahu_type.PredefinedType = "AIRHANDLER"
shape = f.createIfcShapeRepresentation(body, "Body", "SweptSolid", styled([
    (box(0, 0, 0, 2.4, 1.2, 1.6), S["ahu"]),
    (box(2.4, 0.3, 0.9, 2.9, 0.9, 1.4), S["collar"])]))
rmap = f.createIfcRepresentationMap(f.createIfcAxis2Placement3D(f.createIfcCartesianPoint((0.0, 0.0, 0.0))), shape)
ahu_type.RepresentationMaps = [rmap]
for tag, x, mirrored in ((312108, 0.6, False), (312109, 7.4, True)):
    device = root.create_entity(f, ifc_class="IfcEnergyConversionDevice", name=f"AHU:Packaged 5000 L/s:{tag}")
    device.Tag = str(tag)
    # a mirror is a left-handed operator: X turned round, Y and Z kept
    op = f.createIfcCartesianTransformationOperator3D(
        f.createIfcDirection((-1.0, 0.0, 0.0)) if mirrored else None,
        f.createIfcDirection((0.0, 1.0, 0.0)) if mirrored else None,
        f.createIfcCartesianPoint((0.0, 0.0, 0.0)), 1.0,
        f.createIfcDirection((0.0, 0.0, 1.0)) if mirrored else None)
    item = f.createIfcMappedItem(rmap, op)
    geometry.edit_object_placement(f, product=device, matrix=moved(SITE[0] + x, SITE[1] + 3.8))
    geometry.assign_representation(f, product=device, representation=f.createIfcShapeRepresentation(
        body, "Body", "MappedRepresentation", [item]))
    spatial.assign_container(f, products=[device], relating_structure=level)
    rel = root.create_entity(f, ifc_class="IfcRelDefinesByType")
    rel.RelatedObjects = [device]
    rel.RelatingType = ahu_type

# supply duct 600 x 400 mm along the room under the slab, with two drops to the units
element("IfcFlowSegment", "Rectangular Duct:Supply 600x400",
        [(box(1.0, 4.1, 2.6, 7.0, 4.7, 3.0), S["duct"]),
         (box(3.3, 4.1, 1.4, 3.8, 4.7, 2.6), S["duct"]),
         (box(4.2, 4.1, 1.4, 4.7, 4.7, 2.6), S["duct"])], 312110)

f.write(OUT)
print(f"wrote {os.path.relpath(OUT, ROOT)} ({os.path.getsize(OUT):,} bytes, "
      f"{len(f.by_type('IfcProduct'))} products)")
