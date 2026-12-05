# Demo (Level 5: AR on the real site)

## On-site video

**[TODO: add video link after field test]**

What the video shows: **[TODO: describe after recording]** (phone screen, plus a second camera showing where the operator stands, if available).
Procedure and the anchoring-error measurement: [../docs/field-test.md](../docs/field-test.md).

## Tabletop (Level 4)

The recording is [`../results/tabletop.mp4`](../results/tabletop.mp4) (40 s, 1280x720, 7.9 MB).

## Live app

https://kam-bagr.jastr.dev/web/ (results of the provided dataset, nothing to install).

## Reproduce the demo

1. **Indoors, no GPS:** open https://kam-bagr.jastr.dev/web/?site=room on an Android phone with Chrome, mode **AR (phone)**, press **Start AR**.
   Put two tape marks 2 m apart, mark them with **Mark point** and the known points `A` and `B`. The data area (shrunk to 3 m) appears on the floor.
   Desktop check without a phone: `?xrsim=1&site=room`.
2. **Outdoors, anywhere:** open the app, choose **Site > Here (my location)** while standing where the data should appear,
   choose **AR (phone)**, press **Start AR**, walk, and mark two or more landmarks at least 5 m apart.
3. **At NTK, Prague:** choose **Site > ntk**. The data is placed in front of the building; the site has 8 predefined landmarks
   (`task4/config.yaml`, map in [../docs/img/ntk-landmarks.png](../docs/img/ntk-landmarks.png)).
4. **On a computer:** mode **Simulator**, walk with WASD, `T` for the tabletop view.
   Automatic start: `?mode=sim&site=ntk&view=tabletop`.

iPhone and iPad have no WebXR and use the camera fallback (`?mode=basic` forces it); see [../README.md](../README.md#ar-on-site).
Your own results: see [../README.md](../README.md#viewing-the-results).
