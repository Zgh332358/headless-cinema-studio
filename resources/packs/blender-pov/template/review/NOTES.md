# Real-Photo Visual Benchmark & Anti-CG Notes (CRITIC)

> Project: `yard-to-living-pov` (15 s / 450 frames, Backyard → Back Door → Living Room, late-afternoon sun: azimuth +36° left of +Y, elevation 26°).
> All measurements below were taken directly from the 4 real photographs stored in `review/reference/` (never synthetic/AI images). Every area owner must cross-check stills against these physical values before declaring v1/v2 ready.

## 1. Verified Reference Photo Set (`review/reference/`)

| File | Subject & Matched Frames | Resolution | Source & License |
|---|---|---|---|
| `ref_tree_canopy.jpg` | Backlit late-afternoon tree canopy, furrowed dark bark, translucent olive-gold foliage, undergrowth rim highlights (`f0001–f0180`) | 1280×720 | Pre-seeded Wikimedia Commons 500px CC import (existing benchmark) |
| `ref_backyard_house.jpg` | Ordinary suburban backyard lawn with dappled tree shadow, patchy soil/thatch, weathered wood fence, looking toward sided houses & rear decks in afternoon sun (`f0001–f0180`) | 1280×849 | Wikimedia Commons [`File:Typical_suburban_backyard.jpg`](https://commons.wikimedia.org/wiki/File:Typical_suburban_backyard.jpg) — CC BY-SA 3.0 |
| `ref_back_door.jpg` | Sunlit exterior concrete apron, grimy eaves/gutters, open glass-panel doorway looking straight into a dim unlit interior vestibule (`f0180–f0270`) | 1280×854 | Wikimedia Commons [`File:Tuusniemi_Parish_Hall_exterior_(2).jpg`](https://commons.wikimedia.org/wiki/File:Tuusniemi_Parish_Hall_exterior_(2).jpg) — CC0 |
| `ref_living_room.jpg` | Lived-in residential living room with warm medium-oak floor, afternoon sun patches + broad grazing window specular, dark shaded seating, warm neutral walls (`f0270–f0450`) | 1280×720 | Wikimedia Commons [`File:3_Bedroom_2_Bath_home_in_Ada,_OK._$148,006.jpg`](https://commons.wikimedia.org/wiki/File:3_Bedroom_2_Bath_home_in_Ada,_OK._$148,006.jpg) — CC BY-SA 4.0 |

---

## 2. Measured Photographic Facts (Ground Truth Numbers)

### A. Brightness Ratios & Dynamic Range
- **Outdoor Lawn Sun vs. Dappled Shade (`ref_backyard_house.jpg`)**:
  - Overall DR (`p95/p5`): `5.1 EV` (`p5=0.027`, `p50=0.185`, `p95=0.919`).
  - Direct sunlit grass (`lum=0.586`) vs. tree-shaded grass (`lum=0.229`): **`1.4–2.0 EV` drop** (sky dome fills shadows smoothly; shadows are never pitch black outdoors).
- **Exterior Patio Concrete vs. Open Doorway Interior (`ref_back_door.jpg`)**:
  - Overall DR (`p95/p5`): `6.4 EV` (`p5=0.010`, `p50=0.221`, `p95=0.873`).
  - Sunlit concrete (`RGB [172, 169, 167]`, `lum=0.502`) vs. shaded concrete under eave (`RGB [105, 110, 119]`, `lum=0.174`): **`1.53 EV` drop** AND **hue shift from warm neutral to cool blue-gray (`B > R`)** from blue sky bounce!
  - Sunlit concrete (`lum=0.502`) vs. unlit interior seen through open door (`RGB [58, 61, 59]`, `lum=0.068`, floor mat `<0.02`): **`2.9–4.5 EV` darker inside the opening**! Before the viewer's eye dark-adapts (`f0120–f0240`), the interior MUST read as a cool-warm dim pocket with only the direct sun wedge bright on the floor.
- **Dim Living Room & Afternoon Sun-Patch Contrast (`ref_living_room.jpg`)**:
  - Overall DR (`p95/p5`): **`9.0 EV`** (`p5=0.001`, `p50=0.040`, `p95=0.741`, `p99=0.996`).
  - Direct sun patch on oak floor (`RGB [168, 146, 140]`, `lum=0.425`, grazing peaks clipped near `1.0`) vs. shaded oak floor (`RGB [73, 50, 40]`, `lum=0.040`): **`3.4+ EV` contrast** across the floor alone!
  - Shaded warm drywall (`RGB [102, 77, 52]`, `lum=0.085`): softly lit solely by window sky bounce and floor sun-patch bounce — ceiling corners fall off naturally into deep muted umber-gray, zero archviz "even fill light".
- **Backlit Canopy & Foliage (`ref_tree_canopy.jpg`)**:
  - Overall DR (`p95/p5`): `7.5 EV`, mean saturation **`0.32`** (`p90=0.60`). Bark in shadow drops to near-black warm charcoal (`lum < 0.015`) with narrow warm amber rim light (`~3800K`).

### B. Material & Color Signatures
- **Grass Hue / Desaturation**: Real afternoon lawn in `ref_backyard_house.jpg` is **olive-yellow-straw**, NOT emerald CG green! Measured sunlit grass RGB is `[178, 206, 102]` (`R/G ≈ 0.86`, `sat ≈ 0.50`); shaded grass is `[95, 127, 58]`. Always mix 15–30% dry straw blades, bare earth patches (`[115, 98, 76]`), clover/weed variation, and translucent backlit tips.
- **Shadow Softness & Penumbra**: Afternoon sun (`0.53°` angular diameter, plus subtle sky haze) yields sharp shadows within `0.5 m` of contact points (fence posts, door trim, chair legs) and visibly soft penumbra `2–6 m` from canopy leaves (`ref_backyard_house.jpg`, `ref_back_door.jpg`).
- **Concrete, Siding & Wood Wear**: Real concrete patio slabs have aggregate speckle, subtle hairline cracks, darker moisture/moss banding along lawn edges, and scattered blown leaves (`ref_back_door.jpg`). Painted gutters/trim show vertical rainwater grime, joint seams, and chipped corners. Outdoor cedar/pine fencing weathers desaturated silver-ochre (`sat < 0.30`).
- **Glass Reflections**: Real exterior door and window glass (`ref_back_door.jpg`) exhibits crisp Fresnel reflections of the green lawn & blue sky at oblique angles (~8–25% reflectance), plus slight frame recessed depth — never invisible empty holes or solid black mirrors.
- **Hardwood Floor & Interior Restraint**: Real oak planks (`ref_living_room.jpg`) show a **broad, soft grazing specular reflection** (`roughness 0.24–0.40` with plank-by-plank roughness/hue variance), never wet-plastic mirror (`<0.10`) and never chalky matte (`>0.70`). Clutter stays restrained and plausible: one wrinkled throw/pillow, lived-in matte upholstery, tight contact shadows under every leg/baseboard.

---

## 3. Top 5 CG Giveaways to Avoid per Zone

### `LIGHT` (World HDRI, Sun, Sky & Exposure Discipline)
1. **Unmatched Sun Direction / Double Shadows**: HDRI sun disc conflicting with the Cycles Sun lamp (`L.SUN`: azimuth `+36°` left of `+Y`, elevation `26°`), creating two conflicting shadow edges on the house facade or living room floor.
2. **Flat Archviz Interior Fill / Fake Area Lights**: Sneaking bright window fill lamps or boosting ambient bounce so the living room looks flatly lit instead of preserving the real `3.4+ EV` sun-patch-to-shadow ratio (`ref_living_room.jpg`).
3. **Neon / Over-Warm Sunset Cast**: Making a `26°`-elevation late-afternoon sun look like saturated orange Mars light (`<3500K`) or sterile hospital white (`6500K`); target ~`4600–5200K` warm golden sun paired with cool blue sky fill (`~7500–9000K`) so concrete shadows shift visibly cooler (`B > R` per `ref_back_door.jpg`).
4. **Razor-Zero Sun Angle**: Leaving Sun angle at `0.0°` instead of physical `0.53°–0.85°`, causing laser-cut tree-leaf and window-mullion shadows with zero natural penumbra.
5. **Over-Bright Indoor Clamping / Missing Exposure Anchor**: Exterior clipped solid white at `EV` or interior crushed to noisy black mud; verify AgX midtones sit near `p50 ≈ 0.18–0.22` outdoors and `0.04–0.08` indoors after dark adaptation.

### `LAWN` (Terrain, Turf, Grass Blades, Clover & Worn Path)
1. **Radioactive Neon CG Green**: Saturated pure green (`sat > 0.65`, low red channel) instead of olive-yellow-straw (`RGB ~[178, 206, 102]` sunlit, `[95, 127, 58]` shaded).
2. **Golf-Green Carpet Uniformity**: Identical blade height/orientation with zero patchiness, zero dead thatch/straw blades, zero clover/weeds, and zero worn footpath depression along `L.WALK_OUT`.
3. **Floating Grass or Bald Concrete Seam**: Abrupt razor-straight edge where grass meets patio concrete (`Y = 3.4`) instead of organic overhanging blades, soil lip, and moss/dirt staining.
4. **Visible Procedural Noise Tiling**: Obvious repeating mottled blotches at 1–2 m scale from frame 1–120.
5. **Opaque Plastic Blades**: Zero translucency/subsurface scattering on grass blades, killing the backlit warm rim glow visible in `ref_tree_canopy.jpg` and `ref_backyard_house.jpg`.

### `TREES_YARD` (Hero Tree, Secondary Tree, Fence, Bushes & Yard Perimeter)
1. **Icosphere / Broccoli-Blob Canopy**: Clumped low-res spheres casting heavy circular blob shadows (`stills/greybox/sheet.jpg` f0001–f0180!) instead of broken multi-tier branches, fine twigs, and thousands of individual leaf cards casting lace-like dappled light (`ref_backyard_house.jpg`, `ref_tree_canopy.jpg`).
2. **Smooth Play-Doh Tree Trunk & Floating Root Flare**: Cylindrical trunk sticking straight out of flat grass without root buttresses, deep vertical bark fissures, lichen/moss, or fallen leaves/bare mulch at the base.
3. **Identical Uniform Fence Planks**: Perfectly aligned, clean freshly milled planks with identical color/height instead of weathered gray-ochre cedar variation (`sat < 0.30`), knot holes, slight warp/gap variance, and darkened moisture rot near soil contact.
4. **Flat Unlit Paper Leaves**: Single flat green shader without per-leaf hue/value jitter, glossy cuticle specular (`roughness 0.30–0.45`), and translucent warm yellow-olive backlight transmission.
5. **Empty Horizon Void Behind Fence**: Seeing bare HDRI seam or abrupt flat ground cutoff past `Y = 16.5` / `±X` fence lines instead of layered background tree silhouettes.

### `EXTERIOR` (Back Facade, Siding, Roof Eaves, Gutters, Concrete Patio & Patio Props)
1. **Showroom-Clean White Siding & Concrete**: Pure flat albedo (`>0.85` linear!) with zero clapboard overlap shadow, zero vertical drip grime under eaves/sills, zero concrete aggregate/staining/hairline cracks (`ref_back_door.jpg`).
2. **Razor-Sharp 90° Box Edges**: Unbeveled concrete slab corners, wall corners, fascia boards, and window frames catching fake infinite-sharp CG highlights.
3. **Black-Hole / Cardboard Windows**: Missing multi-pane sashes, mullions, recessed exterior sills, caulk/trim joints, or missing realistic glass Fresnel reflections (`ref_back_door.jpg`).
4. **Floating Foundation / Missing Ground Transition**: Siding terminating cleanly into air or grass without a concrete foundation stem wall, splash-zone dirt staining, expansion joint, or patio step shadow.
5. **Sterile Uninhabited Patio**: Empty flat concrete slab with zero subtle lived-in cues (subtle weathered patio furniture placement, stray fallen leaves near corners/wall base, hose/planter wear).

### `DOOR` (Open Back Door, Jamb, Threshold, Glass Pane, Hardware & Doormat)
1. **Floating Slab Without Jamb/Stop/Weatherstrip**: A plain plank sitting in a wall cutout with zero rabbeted door frame, hinges on `+X`, doorstop molding, latch strike plate, or weatherstripping.
2. **Toy-Scale or Missing Threshold Step**: Stepping from patio (`Z = -0.15`) to interior oak (`Z = 0.0`) with zero scuffed aluminum/oak sill nosing, concrete step riser wear, or drip cap (`f0180–f0270` is `<1 m` hero close-up!).
3. **Invisible or Mirror-Black Door Glass**: Glass insert lacking realistic thickness, subtle dust/smudge roughness variation (`0.03–0.08`), glazing bead molding, and outdoor sky/lawn Fresnel reflection (`ref_back_door.jpg`).
4. **Sterile Uniform Paint & Plastic Metal Hardware**: Zero fingerprint/scuff micro-roughness around the lever handle (`handle_z = 0.96`), zero anisotropic brushed brass/nickel sheen on hinges and deadbolt.
5. **Stiff Cardboard Doormat**: Flat textured rectangle instead of fibrous coir/woven mat (`MAT_IN`) with bevelled rubber edge, slight dirt darkening in the center tread zone, and tight floor contact.

### `SHELL` (Living Room Drywall, Oak Floor, Baseboards, Ceiling, Window Trim & Hallway)
1. **Mirror-Plastic or Chalky-Matte Hardwood Floor**: Oak planks lacking individual bevel grooves, wood-grain roughness variation (`0.24–0.40`), and broad grazing window reflection (`ref_living_room.jpg`).
2. **Missing Architectural Trim & Joints**: Walls meeting floor/ceiling at raw 90° intersections with zero baseboards (quarter-round shoe molding), zero interior window casing/sills, and zero ceiling corner shadow micro-imperfection.
3. **Over-Bright Pure White Drywall**: Albedo set above `0.78` linear (real matte off-white drywall sits ~`0.55–0.68` linear with subtle roller-stipple micro-bump and gentle tonal gradient toward corners).
4. **Light Leaks at Wall/Ceiling/Floor Seams**: Non-overlapping thin planes leaking bright exterior sun slivers through corners or behind baseboards.
5. **Flat Dead Hallway Cutout**: Far-wall hallway (`L.HALL`) rendered as a bright flat box instead of a genuinely receding dim interior space with depth, baseboard continuity, and soft bounce decay.

### `LIVING` (Rug, Coffee Table, Armchair, Sofa, Side Cabinet, Framed Art & Lived-In Props)
1. **Stiff Molded-Plastic Upholstery**: Perfectly taut, symmetrical sofa/armchair cushions with zero seam piping, zero subtle sit-creases, zero fabric micro-sheen (`Sheen Weight` + fine weave bump), and zero wrinkled throw/pillow (`ref_living_room.jpg`).
2. **Hovering Furniture & Thin Paper Rug**: Legs floating `3–10 mm` above the oak floor or rug, or a razor-thin zero-thickness rug lacking woven edge binding, subtle curl/thickness (`~11 mm`), and soft pile normal variation.
3. **Archviz Staging Clutter vs. Empty Void**: Either sterile empty table/walls or symmetrically arranged fake magazine stacks; keep lived-in restraint (1 mug/coaster, slightly angled book, slightly imperfect pillow, natural wall-art spacing with glass glazing reflection).
4. **Saturated Primary Colors / Matching Catalog Set**: Furniture fabrics and art frames all matching in crisp high saturation instead of muted lived-in earth/linen/walnut/charcoal tones (`mean_sat ≈ 0.35–0.45`).
5. **Walkway Obstruction or Scale Mismatch**: Coffee table/armchair clipping `L.WALK_IN` or mis-scaled seat heights (`seat_z = 0.43 m`, table `0.43 m`) breaking first-person `1.68 m` eye-height plausibility.
