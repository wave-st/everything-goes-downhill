# Art direction

A premium toy box on a sunny winter morning: calm, hazy mountains behind,
chunky and slightly silly characters in front. Everything is made in code.
Reading the track at 150 km/h always beats decoration.

## Light

- Low, warm sun from the front left (`SUN` in `src/render/atmosphere.ts`), cool
  blue sky light, and a soft fill from behind the camera, because players see
  most things from their shaded side.
- Shadows are blue, never grey or black.
- Haze is cool, and warm towards the sun. It is set once for every material with
  fog, so new objects get it for free. Things further than `FOG_FAR` are hidden.
- Colours go through `NeutralToneMapping`. The sky, mountains and clouds skip it
  and use screen colours directly.
- No real-time shadows and no full-screen effects. Tree, rock and kicker shadows
  are baked into one texture on the snow; racers share one mesh of soft shadows.

## Palette

| Use | Colours |
|-----|---------|
| Snow | near-white, blue in shade and along the piste edge |
| Sky and haze | `PALETTE` in `atmosphere.ts` |
| Kickers | orange with white chevrons; yellow and navy flags beside them |
| Piste edge | red flags on the left, blue on the right |
| Trees and rocks | blue-green with snow; dark blue-grey, mostly bare |
| Boost | hot pink to violet trail, with thin yellow streaks |
| HUD | navy, cream, coral and sunny yellow (`src/style.css`) |

Orange on the ground means "jump here". Don't use it for anything else there.
Saturated colours belong to racers and things that matter in the race.

## Shapes

- Scenery is low-poly with crisp facets. Characters are smooth and rounded.
- Characters have a big head, a big jacket and backpack, short legs and long skis.
  Their silhouette from behind matters most: that is what players see.
- Exaggerate poses. A carve, a tuck and a jump must differ at thumbnail size.
- An obstacle looks as big as its collision size. Snow and kickers are drawn at
  the height the sim uses.

## Materials and cost

- Lambert or Basic materials, colours baked into vertices. A texture needs a
  reason, stays small and has mipmaps.
- One racer is one skinned mesh with about 4,400 triangles. Racers share the
  shape; an `Outfit` in `skierModel.ts` only changes the colours.
- Repeated things are instanced per stretch of track, with a simpler shape for
  far away. Put both shapes in `mesh.userData.shapes` so that they are freed.
- A texture used only inside `onBeforeCompile` must also be a property of its
  material (like `shadeMap` on the snow), or `disposeTree` won't find it.
- Budget with six racers: 100 draw calls and 150,000 triangles. The most seen on
  the current track is 56 and about 141,000, so new objects must stay cheap or
  replace something. Look at forest density first when triangles are needed.
