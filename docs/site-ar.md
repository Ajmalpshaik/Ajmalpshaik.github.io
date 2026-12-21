# Site AR (test)

A hidden page, `/site-ar/`, that shows an IFC model at 1:1 at its real place on
site, on an Android phone in Chrome. It is opened only by scanning a QR code: no
page links to it, it is not in the sitemap, and it asks search engines not to
list it. That hides it; it does not lock it. The repository is public, so
anything under `site-ar/` can be found. Use sample or non-confidential models
until the page has real protection.

## How it works

1. `tools/make_site_ar_tiles.mjs` reads the IFC once, on a computer, and cuts it
   into small `.glb` tiles on a grid (4 m by default), plus `manifest.json`.
   The phone never downloads or reads the IFC.
2. Each QR code stands on a known model point (point 1). A second floor mark a
   few metres away (point 2) gives the direction. In AR the person aims at the
   QR code and taps Set point 1, then at the second mark and taps Set point 2.
   The model's two points are lined up with the two marks, at 1:1. If the marks
   on site are more than 5% off the model distance, the page says so.
3. Tiles within 10 m of the phone load, nearest first; tiles more than 14 m
   away are dropped. The phone only ever holds the part of the model round it.

GPS is not used: a phone's GPS is 5 to 10 m off, which is too far for 1:1. The
QR code and the second mark do the placing. Phone AR drifts slowly as you walk;
past 20 to 30 m, go to the next QR code and align again.

## Your own model

```bash
npm i --no-save web-ifc@0.0.78
node tools/make_site_ar_tiles.mjs path/to/model.ifc site-ar/<project> \
  --name "Project name" --anchor "A1|Level 1, grid A/1|x1,y1,z1|x2,y2,z2"
python3 tools/make_site_ar_qr.py site-ar/<project>
```

Anchor points are in the IFC's own coordinates, in metres, Z up: the same
coordinates the IFC was exported with from Revit. Put points 1 and 2 on the
floor, at least 3 m apart. One `--anchor` per QR code. The QR sheet prints at
A4, 100%, with the code 120 mm wide.

## Limits

- AR works in Chrome on Android phones with Google Play Services for AR.
  iPhone Safari has no web AR (WebXR) yet; there the page shows a 3D preview.
- The QR code is not read by the camera in AR. The person aims at its centre.
- Big models: export only what is needed, or the tiles get heavy. Keep tiles
  under about 1 MB each.
- For a large real project, the tiles should go on cloud storage (Cloudflare R2
  or AWS S3), not in this repository: GitHub Pages limits file and site size.
