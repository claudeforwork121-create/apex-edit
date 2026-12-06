# Reference style: Operator Drewski and TheRussianBadger (Arma 3)

Charles's quality target. Watched Dec 5, 2026 by sampling 1080p frames through the whole runtime (about every 45–90 s):
- OperatorDrewski, "I Turned Arma 3 Into a Manhunt 100 Miles Behind Enemy Lines" (1:21:46, watch?v=PDTZsGvNjao)
- TheRussianBadger, "this game ruins your life and sends you to jail | Arma 3" (50:15, watch?v=JXp-DzcXXuE)

## What the footage is
Both are mostly Arma 3 gameplay captured in-engine. The polish comes from the shots and the edit.

**Drewski**
- Records whole multiplayer sessions server-side (10 Hz, 1–1.5 GB RPT logs). His "Drewski Replay Tools" (mission recorder, replay converter, viewer setup) turns them into a replay mission, which he then films with free cameras.
- Shots seen:
  - cameras locked rigidly to a weapon while the character runs
  - fixed cameras riding on moving vehicles
  - low tracking shots, silhouettes against the sky
  - map/UI screens, thermal and drone feeds

**Badger**
- Shots seen:
  - staged cinematic close-ups of characters (shallow depth of field, soft key light, warm daylight grade)
  - a "presenter" character at a whiteboard or TV
  - miniature tabletop scenes (soldiers and props on a map, cash, ammo)
  - gameplay in between

## Looks to support (effects and grades)
- Night vision:
  - dual/quad-tube binocular vignette (mask shape), blue-white phosphor or green tint
  - grain, slight bloom on lights, star field
- Thermal: white-hot or black-hot greyscale, scan lines, reticle and HUD overlays.
- Emergency red grade (red smoke / alarm look), with crushed blacks.
- Night exteriors: sodium street lights with halo bloom, teal-black shadows, fog glow.
- Daylight: warm, slightly desaturated military greens, haze.

## Edit vocabulary
- **Word-by-word captions:** heavy bold sans, white with a thick dark outline. A per-speaker colour (yellow, cyan, magenta, red) for quoted voices. Short punchy groups of 1–4 words.
- **Kinetic title words:** huge condensed bold words ("FACTORY", "TAXES", "IVAS") slammed in over the scene, sometimes masked behind characters.
- **Pop-up cards:** screenshots such as Steam reviews, scaled in with a quick ease, with a drop shadow.
- **Monospace typewriter text:** transcripts and radio calls typed out line by line, coloured per speaker.
- **Cutaways:** quick real-world clips or images (meme cutaways), hard cuts, zoom punch-ins.

## 3D layer requirements this implies
- Rigid bone attachment for cameras and props (camera on a rifle while running; prop in a hand), plus vehicle-mounted fixed cameras. Done: `parentBone`/`keepLevel` on scene objects.
- Character posing (bones), mocap/FBX animation playback, holding the last frame.
- Depth of field with focus tracking, soft shadows, HDRI lighting, bloom, filmic tone mapping. Path-traced export for hero shots.
- Full-resolution PBR textures, auto-matched from texture folders. Done.
