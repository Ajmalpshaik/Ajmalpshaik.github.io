# Site AR for iPhone

The iPhone version of `/site-ar/`. iPhone Safari has no web AR, so this is a
small native app plus an App Clip, the part an iPhone opens straight from the
QR code without installing anything. It reads the same `manifest.json` and
tiles from the website as the Android page.

On site:

1. Scan the QR code with the iPhone Camera. The App Clip opens.
2. Tap Start AR and hold the phone over the QR code. The camera finds the code
   and sets point 1 by itself, at the centre of the code on the floor. If it
   does not, aim the ring at the centre and tap Set point 1 here.
3. Aim the ring at the second mark and tap Set point 2. The model lines up with
   both marks at 1:1, and the app warns if the marks are more than 5% off the
   model distance.
4. Walk slowly. Tiles within 10 m load, nearest first; tiles left far behind
   are dropped.

Point 2 stays a tap: a 12 cm code alone gives the direction only to a few
degrees, which is tens of centimetres out at 10 m.

## What you need

- A Mac with Xcode 16 or newer, and an iPhone with iOS 16 or newer.
- An Apple Developer Program membership (paid, yearly) for the App Clip,
  TestFlight and the App Store. A free Apple ID can run the full app on your
  own iPhone from Xcode for 7 days at a time, but not the App Clip.

## Build and run

```bash
brew install xcodegen
cd ios
xcodegen generate
open SiteAR.xcodeproj
```

In `project.yml`, set `DEVELOPMENT_TEAM` to your team ID (Xcode › Settings ›
Accounts), and change the bundle IDs if `com.ajmalps.sitear` is taken. Run
`xcodegen generate` again after any change to `project.yml`. Choose the
SiteAR scheme and your iPhone, then Run.

Without a QR link the app opens the published model. Universal links and the
App Clip need the next part.

## Opening from the QR code (App Clip)

1. App Store Connect: create the app with bundle ID `com.ajmalps.sitear`,
   upload a build (Xcode › Product › Archive), and add an App Clip experience
   for `https://ajmalps.com/site-ar/`.
2. Website: publish `apple-app-site-association.json` from this folder at
   `https://ajmalps.com/.well-known/apple-app-site-association` (no `.json`
   ending), with `TEAMID` replaced by your team ID. GitHub Pages skips folders
   that start with a dot, so the site also needs a `_config.yml` with
   `include: [".well-known"]`.
3. Test with TestFlight: App Clips can be tried there before release.

## Checks

`.github/workflows/ios.yml` runs on a GitHub macOS machine whenever `ios/` or
`site-ar/` changes. It reads the published model's tiles with the app's own reader
(`Tests/main.swift`) and builds the app and the App Clip for a device,
unsigned. It proves the code builds; only a real iPhone on site shows whether
AR lines up.
