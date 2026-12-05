# Demo (Level 5: AR on the real site)

## On-site video

**[TODO: add video link after field test]**

What the video shows: **[TODO: describe after recording]** (phone screen, plus a second camera showing where the operator stands, if available).
Procedure and the anchoring-error measurement: [../docs/field-test.md](../docs/field-test.md).

## Tabletop (Level 4)

The recording is [`../results/tabletop.mp4`](../results/tabletop.mp4) (70 s, 1280x720, 7.9 MB): the survey in 3D on Google Photorealistic 3D Tiles at the original site, the layers per nuclide, then our Gaussian-splat scan of the NTK forecourt with the dose on the ground. An app walkthrough is in [`../../media/videos/app-demo.mp4`](../../media/videos/app-demo.mp4).

## Live app

https://kam-bagr.jastr.dev/web/ (results of the provided dataset, nothing to install).

## Reproduce the demo

1. **Indoors, no GPS:** open https://kam-bagr.jastr.dev/web/?site=room on an Android phone with Chrome (the **Indoor test** card is selected), press **Start AR**.
   Put two tape marks 2 m apart, mark them with **Mark point** and the known points `A` and `B`. The data area (shrunk to 3 m) appears on the floor.
   Desktop check without a phone: `?xrsim=1&site=room`.
2. **Outdoors, anywhere:** open https://kam-bagr.jastr.dev/web/?site=my-location while standing where the data should appear
   (the data is centred on your GPS fix, rotation 0), press **Start AR**, walk, and mark two or more landmarks at least 5 m apart.
3. **At the FJFI statue, Prague (default site):** open https://kam-bagr.jastr.dev/web/?site=fjfi and press **Start AR**.
   Hotspot #1 (the maximum H\*(10), Co-60) is placed on the statue. Camera AR: **Align**, "I'm standing at" the statue,
   then aim the cross at the alternative anchor 8.8 m away to fix the heading. WebXR: **Mark point** walks you through
   the statue and the alternative anchor; the two points lock position and heading.
   **At NTK:** `?site=ntk` places the data in front of the building, with 8 predefined landmarks
   (`task4/config.yaml`, map in [../docs/img/ntk-landmarks.png](../docs/img/ntk-landmarks.png)).
4. **On a computer:** open `?mode=sim` (the Simulator), walk with WASD, `T` for the tabletop view.
   Automatic start: `?mode=sim&site=ntk&view=tabletop`.

iPhone and iPad have no WebXR in Safari: **Start AR** offers the Needle App Clip (WebXR over ARKit) or camera AR in Safari (`?mode=basic` forces camera AR); see [../README.md](../README.md#ar-on-site).
Your own results: see [../README.md](../README.md#viewing-the-results).
