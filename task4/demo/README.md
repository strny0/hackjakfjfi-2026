# Demo (Level 5: AR on the real site)

> **Note (2026-12-08):** the hosted instance (kam-bagr.jastr.dev) and the file share (cloud.jastr.dev) were shut down after the hackathon. Crossed-out links below no longer work; run the app locally instead.

## On-site video

**[Watch the on-site video](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/ar-on-site.mp4)**, file in the repo: [`media/videos/ar-on-site.mp4`](../../media/videos/ar-on-site.mp4) (40 s, 1280x720, 9.1 MB). Full quality
(1080p) and the two raw phone screen recordings: ~~<https://cloud.jastr.dev/s/hackjakfjfi-upload>~~.

What the video shows: the phone screen next to a second camera that shows where the user stands, with the hackathon
survey data placed on a test site. In order: the app opens in the phone's browser, the whole survey on one map,
anchoring to the real site, walking to the nearest hotspot with live distance and direction, the H\*(10) rate drawn
on the ground with nuclide labels, the layer panel (dose rate, contours, dig pits, low-dose route), and the red
off-limits zone.
Procedure and the anchoring-error measurement: [../docs/field-test.md](../docs/field-test.md).

## Tabletop (Level 4)

The recording is [`../results/tabletop.mp4`](../results/tabletop.mp4) ([watch](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/tabletop.mp4)) (90 s, 1280x720, 7.4 MB): the survey in 3D on Google Photorealistic 3D Tiles at the original site, the layers per nuclide, our Gaussian-splat scan of the NTK forecourt with the dose on the ground, and that scan as an AR miniature on a real floor, recorded on a phone. An app walkthrough is in [`../../media/videos/app-demo.mp4`](../../media/videos/app-demo.mp4) ([watch](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/app-demo.mp4)).

## Judges' walkthrough

[Watch](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/judges-walkthrough.mp4) (3:32, 720p, 9.2 MB; in the repo as [`../../media/videos/judges-walkthrough.mp4`](../../media/videos/judges-walkthrough.mp4)): every step a judge needs, with captions: run the pipeline, the Level 0-3 files, import a dataset, layers, export deliverables, share to a phone, AR, tabletop.

## Live app

~~https://kam-bagr.jastr.dev/web/~~ (results of the provided dataset, nothing to install).

## Reproduce the demo

1. **Indoors, no GPS:** open ~~https://kam-bagr.jastr.dev/web/?site=room~~ on an Android phone with Chrome (the **Indoor test** card is selected), press **Start AR**.
   Put two tape marks 2 m apart, mark them with **Mark point** and the known points `A` and `B`. The data area (shrunk to 3 m) appears on the floor.
   Desktop check without a phone: `?xrsim=1&site=room`.
2. **Outdoors, anywhere:** open ~~https://kam-bagr.jastr.dev/web/?site=my-location~~ while standing where the data should appear
   (the data is centred on your GPS fix, rotation 0), press **Start AR**, walk, and mark two or more landmarks at least 5 m apart.
3. **At the FJFI statue, Prague (default site):** open ~~https://kam-bagr.jastr.dev/web/?site=fjfi~~ and press **Start AR**.
   Hotspot #1 (the maximum H\*(10), Co-60) is placed on the statue. Camera AR: **Align**, "I'm standing at" the statue,
   then aim the cross at the alternative anchor 8.8 m away to fix the heading. WebXR: **Mark point** walks you through
   the statue and the alternative anchor; the two points lock position and heading.
   **At NTK:** `?site=ntk` places the data in front of the building, with 8 predefined landmarks
   (`task4/config.yaml`, map in [../docs/img/ntk-landmarks.png](../docs/img/ntk-landmarks.png)).
4. **On a computer:** open `?mode=sim` (the Simulator), walk with WASD, `T` for the tabletop view.
   Automatic start: `?mode=sim&site=ntk&view=tabletop`.

iPhone and iPad have no WebXR in Safari: **Start AR** offers the Needle App Clip (WebXR over ARKit) or camera AR in Safari (`?mode=basic` forces camera AR); see [../README.md](../README.md#ar-on-site).
Your own results: see [../README.md](../README.md#viewing-the-results).
