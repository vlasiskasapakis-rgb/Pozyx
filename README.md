# Pozyx positioning with real timestamps

Tracks Pozyx tags in 3D, records their positions with real date and time,
and logs event markers from a phone so everything can be synced later with
other apps.

| File | What it is |
| --- | --- |
| `pozyx_auto_positioning/pozyx_auto_positioning.ino` | Arduino sketch: measures the anchors, works out their positions, then streams tag positions over USB. |
| `pozyx_live_map.html` | Web page for the laptop: live 3D/top view, recording, replay, and export to CSV/JSON with real timestamps. |
| `sync_marker.html` | Phone page: tap a big button to log the exact time of an event. |
| `ar_editor.html` | Laptop page: upload poster images and place text, images and 3D models on them. |
| `ar_viewer.html` | Phone page: shows those overlays on the posters through the camera (AR) and records which poster you look at, and for how long. |
| `unity/PozyxReplay.cs` | Unity script: replays an exported session and turns looked-at images green (see `unity/README.md`). |
| `room_view.js` | The live map's Room view: the real space as a 3D model with the visitor as a figure. |
| `ar_scene.js` | Shared code that builds the AR overlays (used by the editor preview and the viewer). |
| `app/` | Digital Twins with accounts: each user signs in with email and sees only their own twins (AR images, visitor app, visitor behaviour, optional 3D model). See "Digital Twins (accounts)". |

## 1. Arduino sketch

1. Install the Pozyx Arduino library.
2. Place 3 or more anchors around the room, powered on. A1, A2 and A3 must not be in a straight line.
3. In the sketch, fill in `num_anchors`, the anchor IDs (in order A1, A2, ...), their heights in mm, and the tag IDs.
   With anchors at about the same height the sketch uses 2.5D (x, y at a fixed
   `tag_height`); 3D needs 4+ anchors at clearly different heights.
4. Upload. Press the red reset button to calibrate again whenever an anchor moves.

Coordinates: (0,0,0) is the floor below anchor A1, x points from A1 to A2,
A3 is on the positive y side, z is height. Units are mm on the Arduino and
meters in saved files. In Unity use (x, z, y).

Serial lines (115200 baud):

```
ANCHOR,<id>,<x>,<y>,<z>        anchor position (mm)
POS,<tag>,<x>,<y>,<z>,<ms>     tag position (mm) + Arduino time of the measurement
ERR,<tag>,<ms>                 failed measurement
CLOCK,<ms>                     Arduino time, used to link it to the laptop clock
```

`<ms>` is milliseconds since the Arduino started (it has no real clock).

## 2. Live map (laptop)

Open `pozyx_live_map.html` in Chrome or Edge (close the Arduino IDE Serial
Monitor first) and click **Connect Arduino**. **Demo** shows made-up data
without hardware.

Click **Record**, then **Stop**, then **Save CSV** or **Save JSON**. The page
uses the `CLOCK` lines to convert every position to the laptop's real clock,
correcting for USB delay and for the Arduino clock running slightly fast or
slow.

```
t,type,id,x,y,z,unix_ms,time
0,anchor,6A67,0,0,0.7,,
0.154,tag,6A77,1.52,0.83,1.21,1792935108195,2026-10-25T16:31:48.195+02:00
```

- `unix_ms`: real time of the measurement, milliseconds since 1970-01-01 UTC. Use this to sync.
- `time`: the same moment as local date and time.
- `t`: seconds since Record was pressed (used for replay).

**Open recording** replays a saved CSV or JSON file.

## 3. Sync marker (phone)

Open `sync_marker.html` on the phone and press **Tap** at the moment
something happens (start of a test, a jump, a drop). The time is taken from
the touch itself. An optional label is saved with each tap.

```
n,unix_ms,time,label
1,1792935802517,2026-10-25T16:03:22.517+02:00,start
```

The hosted copy on claude.ai also backs taps up to the account and has
**Save CSV**. Opened as a plain file, taps stay on the phone; use
**Copy CSV** to get them out.

## 4. Database (Supabase)

Both pages save to a Supabase database set in `pozyx_db.js`.

**Own server** (e.g. adaptech.aegean.gr): `deploy/install.sh` installs the pages and Supabase (database,
accounts, files) on one Ubuntu machine, empty and ready for new Digital Twins; see `deploy/README.md`.

1. Once: Supabase → **SQL Editor** → paste `supabase/schema.sql` → **Run**.
   Run it again after updates; it is safe to repeat.
2. Laptop: in the live map, click **New session** and give it a name.
3. Phone: tap **Refresh**, pick the same session, then tap during the test.
4. Laptop: **Record** / **Stop**. The recording uploads to the selected session
   (or click **Upload** to retry).

5. Later: **Saved sessions** → pick the session and a recording → **Replay**.
   The phone taps made during that recording appear as markers on the
   timeline, in a "Phone taps" list (click one to jump there), as a flash
   while playing, and as diamonds on the map where the tag was at each tap.

6. **Export JSON** (next to a recording, or in the replay bar) downloads the
   recording for Unity: positions at a fixed height (**Height in export**,
   default 1 m), anchors, looks and taps. See `unity/README.md`.
7. To clean up: in **Saved sessions**, **Delete** removes one recording;
   **Delete session** removes the session with all its recordings,
   positions and phone taps. Both ask first and cannot be undone.

Tables: `sessions`, `recordings`, `anchors`, `positions`, `taps`. Taps and
recordings carry the `session_id`; positions belong to a recording. See
`supabase/sync_examples.sql` for queries that line taps up with positions.

### Shared clock

Phone and laptop clocks can differ by seconds. Both pages measure their own
clock against the Supabase server (function `server_time_ms` in the schema)
and save every time corrected to it, so taps and positions line up. Each page
shows the measured difference. For recordings made before this, use
**Tap shift** in the replay to move the taps by hand.

## 5. AR posters

Needs the updated `supabase/schema.sql` (tables `ar_targets`, `ar_overlays`,
`ar_published`, `looks`, and the storage bucket `ar`).

**Editor (laptop)**: `ar_editor.html`
1. **Upload images**: the posters as printed. Recognition works best with
   detailed, high-contrast pictures (photos, illustrations), not plain shapes
   or mostly text.
   Each image is checked as a marker after upload: a score (0-100, Excellent
   to Unusable) from its feature points (detail, tracking, spread over the
   image, and what is left from far away), with tips to improve it.
   **Show feature points** draws the points and tints areas without detail.
   **🔊 Text read aloud on the phone** (under the image): a text for each image, category and
   language that the phone shows in a card under the picture (not over it in AR) and reads aloud
   with the phone's voice when the visitor points the camera at it. **✨ Write** (Gemini, from the
   picture and your notes), **🌐 Translate** into the other languages, **▶ Listen**. Saved as you
   type in `twins/<twin>/narration/narration.json` (no new table, no Publish needed; `narration.js`).
   **✨ Texts read aloud for all images…** (left, under the images) writes the missing ones for every
   image, category and language at once; texts already written are kept and given to Gemini.
2. Pick an image. There is one set of content per visitor category and language (the earlier
   **AI assisted** mode was taken out: its items stay in the database, hidden, and **Copy items
   from … AI assisted (earlier)** brings them into the content visitors see).
   **Visitor categories and languages are made by the curator**; there is no "Everyone" and no
   "All languages". **Categories…** adds (e.g. Children, Adults, Seniors), renames, switches on or off
   and deletes categories (tables `ar_audiences` / `tw_audiences`); a category's name is written in
   each of the space's languages (usual ones such as Children / Παιδιά / Bambini / Niños, Adults,
   Seniors, Families, Students… get them by themselves; a missing name is marked in red). **Languages…** adds the supported languages one by one (Ελληνικά,
   English, Italiano, Español; tables `ar_languages` / `tw_languages`), switches them on or off and
   deletes them (with their items). Every item belongs to one mode, one category and one language:
   pick them in the **Visitors** and **Language** bars before adding items (Add is off until both
   exist). Items made before categories or languages existed are given to the first ones added.
   **Copy items from** copies any other set of the image (mode · category · language), e.g. the
   Greek texts into Italian to translate them. A category or language switched off is not offered on
   phones; its items are kept.
   Then **Add text**, **Add image**, **Add 3D model** (`.glb`, or a `.gltf`
   with everything embedded), **Add audio** or **Add video** (MP4 or WebM).
   Audio shows as a round play button with an optional label, video as a
   screen; both have a player in the panel to check them, and a Loop option. Drag items into place and
   use the panel on the right for size, height above the poster and rotation.
   The 3D preview shows how it will look on the phone. Changes save by themselves.
   **◯ Mark** outlines part of the picture (a figure, a detail the narration talks about): pick
   Ellipse, Rectangle or Freehand and drag on the picture around it (Shift: circle or square). On the
   phone the outline lies on the painting; in the panel: line colour, a gentle pulse, **Dim the rest
   of the picture** (a spotlight on the marked part) and **Draw it again**. Marks belong to a category
   and language like the other items, and work in a walk's own AR too. Needs `supabase/marks.sql`
   (run by `deploy/update.sh`).
   **To the other languages: 🌐 This image / 🌐 All images** copies the items of the category and
   language shown to every other language of the space (same category), replacing what those
   languages had there. Texts stay in their language. Also in a walk's own AR.
3. **Publish to phone** after adding, removing or replacing posters (not
   needed after only moving or editing items).

**Viewer (phone)**: `ar_viewer.html`
1. Pick the session at the top (**Refresh** loads new ones), then **Start camera**. The phone
   shows the one set of content (a `visitor_mode` of 'ai' left from earlier is ignored, and set back
   on the next Publish). Statistics show AI assisted only for older looks that had it. The language and the visitor category are chosen on the start screen only (two lists: first the
   language, then **Who is visiting?** with the categories that have items in that language; when the space has only one of either it is chosen by
   itself) and cannot be changed once the camera is on. The phone shows exactly the items of that
   category and language; both are saved with every look (`audience`, `lang`).
2. Tap an audio button or a video to play it. A player bar appears with
   Play/Pause, Stop and a timeline; only one plays at a time, and switching
   mode or leaving the page pauses it.
3. Point the circle in the middle of the screen at a poster. While it stays
   on a poster, that counts as a look; glances under 0.3 s are ignored.
4. Each look is saved with start, end, length and mode, on the server clock,
   under the chosen session. Switching mode during a look ends it and starts a
   new one, so every look has one mode.

**Seeing what visitors see (live map)**
- Live: the "Visitor is viewing" box shows the poster the phone points at right
  now, drawn with the items of the mode it shows (Generic or AI assisted), how
  long, and the session. The phone reports this to the `ar_live` table on every
  change and every 5 s; the live map checks it every second.
- Replay: the same box shows what was being viewed at each moment. Look bars
  and the Looks list are coloured by mode (orange Generic, purple AI assisted). Replays in the live map show looks as bars under the
   timeline and in a "Looks" list.

### Markers from a phone photo (📷 Photo)

No photographer needed: in the AR editor on a phone, **📷 Photo** (next to *+ Add images*) opens the
back camera. After the shot, drag the 4 dots onto the picture's corners (just inside the frame; a
magnifier shows the corner being dragged), give it a name and press **Use this photo**. The editor
cuts the picture out and straightens it into a rectangle, as if photographed from the front, with
its true width:height worked out from the perspective (the phone's usual lens is assumed when the
photo alone can't tell). It is saved like an uploaded image (at most 1280 px) and its marker quality
is checked at once, so a poor shot can be taken again on the spot. **⟳ Turn** turns the photo, and
**Whole photo** keeps all of it. Sizes are not entered here: they come later from *Map the images*.
Tips: avoid reflections (step a little to the side of lamps and glass), fill the screen with the
picture, and keep it sharp.

### Text suggestions with Google Gemini (optional)

**✨ Suggest text** (next to *Add:*) asks for a few notes (title, artist, year, facts; optional) and sends
the image, the notes and the texts already written for the image (other categories or languages) to
Google Gemini. The answer is added as an ordinary text item for the chosen visitor category and language.
Gemini may search Google to recognise the work and check facts, but it can still be wrong: read every
draft before publishing.

- The first time it asks for a Gemini API key: free at [aistudio.google.com](https://aistudio.google.com)
  → *Get API key*. The key is kept only in that browser (localStorage `pozyx.gemini.key`), never in the
  database or this repository; change or remove it under *Tools → Gemini key…*.
- The model is the newest `gemini-…-flash` the key can use; another one with
  `localStorage.setItem('pozyx.gemini.model', '…')` in the browser console.
- **🌐 Translate** sends the selected text (or, with none selected, every text of the image for the chosen
  mode, category and language) to Gemini and puts the translations into each other switched-on language of
  the space, for the same category, at the same place, size and colours. A language that already has a text
  at exactly that place (an earlier translation) gets it replaced instead of a second one.
- **✨ Texts for all images…** (under the image list) fills every image at once: for each image, one request
  writes the missing texts for all the ticked visitor categories and languages together, following the
  instructions written in the dialog for every image (the same content in
  every language), only where the image has no text yet for the chosen mode. Written texts are kept and given
  to Gemini as facts, with the notes from ✨ Suggest text. Requests are spaced 4 s apart; at a per-minute limit
  it waits and tries again; when the day's limit is used up it stops, and starting again goes on where it
  stopped. About 15 minutes for 70 images.
- On the free tier Google may use what is sent to improve its products, and there are limits per minute
  and per day; when they are used up the editor says so.

### About the pictures: title, creator, year, what it shows

In the AR editor, **Tools → About the pictures** opens one table for all images, with four fields per
picture: title, creator, year and *what it shows* (the details worth looking at). They are entered once
per picture, in one language, and are not shown to visitors.

**✨ Fill in the empty fields with Gemini** looks at each picture once, searches the web, and fills in
only the fields that are still empty, so the curator's corrections stay. The ✨ on a row redoes that one
picture. A name or date that is not known for sure stays empty.

Gemini reads these fields when it writes the texts read aloud and the walks. It knows which work each
picture is, adds what it knows about the work and its creator, and must not contradict the curator.
When choosing the pictures of a walk Gemini also sees a small image of each (cheap); the narration and
the translations send no pictures for described images (only the text), so they use far fewer tokens.
Images with neither a title nor a description are still sent as pictures. When Gemini's free limit is
reached or it is busy, the walks page waits and tries the same model again instead of a weaker one, and
shows under the walk which Gemini model wrote it. Needs
`supabase/artwork.sql` (run by `deploy/update.sh`).



**The curator's description.** Under each picture in the same table there is a large field for the
curator's own description (story, context, technique, what to look at) and a tick **"Checked by the
curator"**. Gemini's ✨ fills a draft (never ticked). Once ticked, the read-aloud texts (AR editor) and the
walks are written only from these fields, with no facts of the AI's own; the walk dialog shows how many
pictures are checked. Database: `supabase/description.sql` (run by `deploy/update.sh`).

### Everything starts from the museum's facts
1. The curator fills **About the pictures** (title, creator, year and one description with everything: what it shows, the interesting things to see, story, technique)
   and ticks "checked". **📚 Sources…** keeps the museum's own books, catalogues and notes (PDF with
   text, .docx, .txt: only their text, in passages with their page, in `sources/` of the space's files);
   **✨ Fill in from the sources** has the AI of the curator's own computer (Ollama) find the passages about
   each picture (by title, creator, name; with a model that sees pictures, also by what it sees) and write
   title, creator, year and description only from them, with the pages used. No Gemini here.
2. **📖 Texts read aloud from About the pictures…** (AR editor, under the images) writes and translates the
   text read aloud for every chosen category and language, **only** from About the pictures and the
   curator's notes: no image is sent, nothing is searched, nothing is added from the model's knowledge.
   Pictures with nothing in About are left out; "Write again" replaces texts already written.
3. The walks are planned and written **without images**, from About the pictures and the texts read aloud
   (far fewer tokens).

The AR editor's **Tools → AI model…** chooses the same AI as the walks page (Gemini or a model of your own,
kept in the browser); every ✨ button of the editor uses it. A model of your own gets no Google Search.

### Walks with a model of your own (Ollama, e.g. Krikri)
On the walks page, **AI model…** chooses who writes the walks: Google Gemini (default) or a model of your own
with an API like OpenAI's: Ollama on the curator's computer (e.g. `ilsp/llama-krikri-8b-instruct:q8_0`) or a
partner's server. The model is chosen from the list of models the server has (Ollama: the downloaded ones); "sees pictures" is ticked by itself for models such as gemma3. Address, model, key and "sees pictures" are kept only in that browser.
For Ollama on Windows, once: `setx OLLAMA_ORIGINS "https://adaptech.aegean.gr"` and
`setx OLLAMA_CONTEXT_LENGTH "16384"`, then quit and open Ollama again. A model that does not see pictures
(Krikri) chooses and writes from "About the pictures" and the AR editor's texts only.
The AR editor's ✨ buttons still use Gemini.

### Painting sizes and distance (test)

In the AR editor, **Painting sizes** opens a table of all images: type each
painting's real width (and height, or leave it empty to work it out from the
picture's shape) in centimetres, as it hangs without the frame. Enter moves to
the next painting; it saves on its own (columns `width_m`, `height_m` of
`ar_targets`: run the updated `supabase/schema.sql` once).

The AR viewer then shows, while an image is recognised, how far the phone is
from it and at what angle ("1.42 m from MIRO_A2 · 12° to the side"). MindAR
measures the distance in image widths; times the real width gives meters,
averaged over about half a second. Tap the distance to calibrate this phone:
measure the real distance with a tape, enter it, and the phone keeps that
correction (enter 0 to undo).

Each look is saved with the distance during it (`looks.distance_avg_m`,
`distance_min_m`, `distance_max_m`, `view_angle_deg` = 0 straight on, and the
same angle split in two: `view_angle_h_deg` left/right, negative = from the
left and positive = from the right as you face the painting, and
`view_angle_v_deg` up/down, positive = phone above the painting's centre; run
the updated `supabase/schema.sql`). With the distance and the two angles the
phone's place in front of the painting is known: Route from looks uses it to
place a stop ("placed from the camera") when there is no fitting Pozyx
position, for upright paintings on walls. **Show the phone at every look**
(on by default) also draws an orange phone for each single look with a
distance, where the camera puts it: at its distance, side and height from
the painting, with a line to the painting and one down to the floor. With a
Pozyx recording this shows both at once, to compare the camera with Pozyx.
Looks saved from now on also keep the phone's movement during the look
(`looks.path`: distance and both angles 4 times a second; run the updated
`supabase/schema.sql`). The route draws it as a thin orange trail at each
phone, and **▶ Play** re-enacts it: at each stop a phone moves the way the
real one did (3 times faster, 1.5–8 s) before walking on. Older looks have no
movement and show exactly as before.

**Saved sessions** lists the session's AR looks under its recordings (with or
without a Pozyx recording), with **Show route** and **Export looks JSON**. The
looks file (`<session>_looks.json`, format `pozyx-looks`) has one entry per
look: image, mode, start/end (unix ms and local time), duration,
`distanceAvgM` / `distanceMinM` / `distanceMaxM`, `viewAngleDeg`,
`hasViewAngles` / `viewAngleHDeg` / `viewAngleVDeg` (-1 or false when not
measured) and `path`, the phone's movement during the look (`t` in seconds,
`distanceM`, `angleHDeg`, `angleVDeg`; empty for older looks). Only paintings with a size get one; older
looks simply have none. The replay's Looks table shows it (hover for closest
to farthest), Export JSON includes `distanceAvgM` / `distanceMinM` /
`distanceMaxM` / `viewAngleDeg` (-1 = not measured) and `hasViewAngles` / `viewAngleHDeg` / `viewAngleVDeg`, and Route from looks
shows "1.4 m away" per stop.

### 360° photos

`capture360.html` (open it on a phone) makes a 360° photo with the phone
camera: hold the phone upright and turn on the spot; the page shows orange
dots for about 30 directions and takes each photo by itself when the circle is
on a dot and the phone is still. It then joins them into one 2:1
("equirectangular") image on the phone: each photo is placed where the phone
pointed (from its motion sensors) and overlaps are blended. The camera's angle
of view is found automatically (the angle at which overlapping photos agree
best; a typical value when the scene is too plain to tell), and can be changed
if seams do not line up. **Look around** shows the result, **Save** keeps it in
the library (table `panoramas`, files under `panos/` in the "ar" bucket; run
the updated `supabase/schema.sql`), **Download** saves the JPG.

### Room scans (test site, `scan/`)

A separate test site for making a 3D model (GLB) of gallery rooms with a phone,
as a low-cost alternative to a full 3D model of the space. It does not change
the other pages.

- `scan/index.html` lists saved scans; `scan/view.html?demo=1` shows an
  example (made from simulated phone depth).
- `scan/scan.html` (Android phone with Chrome and ARCore depth; iPhones cannot
  do AR in a web page): walk slowly around the room pointing at every surface.
  The phone's AR gives its exact position and a depth map (how far everything
  is) several times a second, and, where the phone allows camera access, the
  colours. The page merges all the views into one surface (TSDF fusion in
  small cubes of 4, 6 or 8 cm, `scan/fusion.js`) and turns it into a coloured
  mesh (marching cubes), saved as GLB. Everything above a chosen height
  (2.5 m by default) is left out, so the room is open from above like a
  dollhouse. **Save** keeps it (table `room_scans`, files under `scans/<id>/`;
  run the updated `supabase/schema.sql`); **Download GLB** gives the file.
- `scan/center.html` (any phone, iPhone too): stand in the middle of the room,
  hold the phone at a known height (e.g. 1.40 m), aim at each floor corner
  (the downward tilt gives the distance, the heading the direction) and at the
  top of a wall (gives the height), then take a guided 360° photo from the
  same spot. The page builds a simple room (floor and walls, open from above)
  with the photo painted onto the walls and floor (`scan/center.js`).
- The viewer shows it in 3D with a height slider to look inside.

The scanned mesh has no named paintings yet, so the glow and routes from looks
cannot find paintings in it.

### Walls

The mapped model has no walls in its file, but both its preview and the twin's **3D space** draw them (tick
*Walls* to show or hide them; remembered per twin). With the room corners marked they follow the corners;
otherwise the pictures hanging on the same plane make a wall, as long as they reach plus 70 cm, and two
walls at a right angle are stretched to meet in their corner when it is within 3 m. They face into the
room (one-sided), so from outside the near walls do not hide what is inside. Routes ignore them.

### Correcting the positions by hand

After mapping, the twin's **3D space** tab shows *✥ Correct the picture positions* (or *Map the images* →
*Correct the positions on this computer*). Click a picture in the model (or choose it from the list) and
drag it along its own wall, or use the buttons: move 1/5/20 cm, out from or onto the wall, the height of
its middle above the floor, turn 1°/5°, *Square with the room*, and *All pictures on walls at this height*.
Arrow keys move 1 cm (Shift: 10 cm), `[` `]` turn 1°, Ctrl+Z undoes. *Save as this twin's 3D model* keeps
it. The changes are written into the map (`map.lock` keeps the model's turn and middle, so moving one
picture never moves the others; `fixedTurn` keeps a hand-made turn from being squared again).

## 6. Room view (3D model of the space)

The side panels fold away: click a panel's title (Room model, Tags, Anchors,
…) to close or open it, and the Room model's sections (Plan anchors, Compass,
Line up) open and close on their own. The page remembers this on each
computer. **Visitor is viewing** sits at the top of the side column.

In the live map, **Room view** shows your space as a 3D model (GLB, in meters)
with the visitor as a 1.7 m figure walking in it, the trail, the anchors and
phone taps; live and in replays. Needs the updated `supabase/schema.sql`
(table `room_model`).

1. **Upload GLB…** (stored in Supabase; loaded automatically afterwards).
   Up to 50 MB on the free plan; Draco and meshopt compressed GLBs work.
   Or **Upload FBX folder…**: pick the folder with the `.fbx` and its texture
   files (JPG, PNG, TGA, BMP; TIFF cannot be shown in browsers). The textures
   keep their file names, which the FBX refers to and which can light up.
   FBX units (often cm) are converted to meters; a Z-up model is stood
   upright automatically (the **Upright: Z-up** box changes it).
2. Line it up: **Align with A1 and A2…**, then click the floor directly below
   anchor A1 in the model, then below A2. Fine-tune with Move x / up / z, Turn
   and Scale (1 = the model is in meters). The page reports the A1–A2 distance
   in the model and as measured, to check the result.
   **Mirror → Flipped**: when you walk to one side of the room and the model
   shows you on the other side, tick it. The model flips over the A1 – A2
   line, and A1 and A2 stay where they are. This happens when anchor A3 is to
   the right of A1 → A2 (seen from above): Pozyx's own calibration cannot tell
   left from right. It is saved with the alignment (as a negative scale).
   **Detail** (High / Balanced / Light, saved per computer): Balanced and
   Light draw at normal sharpness and shrink textures to 2048 / 1024 px for
   laptops. The view only redraws when something changes, and objects that
   share a material are joined (the panel shows "N parts drawn as M").
3. Looked-at images light up: while the visitor looks at an AR image (live or
   in a replay), the parts of the model whose texture, material or object name
   contains the image's name as a whole part glow green ("MIRO_A2" matches
   `MIRO_A2.jpg`, `MIRO_A2.001`, `MIRO_A2_baseColor`, `Mat_MIRO_A2`, but not
   `MIRO_A20`; case, extensions and spaces/dashes do not matter). The Room
   model panel lists which AR images were found, and "Names in the model"
   shows the model's texture and material names to compare.
4. **Route from looks (no Pozyx needed)**: rebuilds a visitor's walk only
   from the posters they scanned in the AR viewer. Choose the session (or
   "Looks without a session" for the last 24 hours) and click **Show route**.
   Each scanned poster is found in the model by its name, as for the glow
   (material, texture or object name, e.g. `MIRO_A2_MAT`); the visitor is put
   on the floor about a meter in front of it, on its open side, and the walk
   from one poster to the next goes around walls, partitions and cases (the
   shortest way over the floor of the model). The model shows numbered stops
   with how long each poster was looked at (a poster visited twice gets one
   marker with both numbers, e.g. "2 · 5"; labels never cover each other),
   and the panel lists the stops,
   the meters walked between them and posters not found in the model.
   Looks of the same poster less than 15 s apart count as one stop; glances
   under a second are left out. **Use Pozyx recordings when the session has
   them** (on by default): where the session's recordings cover the looks,
   each stop is put where the phone's tag really was during the look (the
   median position), and the walk to the next stop is the recorded track,
   with meters counted only for moves over 25 cm (so standing still adds
   nothing). The list marks those as **measured** and the rest as estimated.
   A poster missing from the model still gets a stop when Pozyx has its
   position. A Pozyx position more than 4 m from its poster, or with the
   poster out of view from there, is not used (the tag may have lost
   signal); that stop is placed in front of the poster and marked. **▶ Play** walks a dot along the route and
   lights up each poster as it gets there. It is an estimate: it shows the
   order and the likely way, not where the visitor really walked.
5. **Plan anchors (before installing)**: tick **Show anchor plan and
   coverage**. The page first reads the rooms of the model: spaces closed off
   by walls (and the wall above a door) at 2.2 m become Room 1, Room 2, …
   (biggest first). Lower partitions and display cases do not split a room;
   the outside of the building and spaces smaller than 3 m² are left out. Each
   room's floor is tinted in its own colour with its name on it.
   Choose the room to plan in the **Room** list (it shows the size), by
   clicking a room's name in the model, or with **Pick in model** and a click
   on its floor. ↻ reads the rooms again (after moving the model).
   The chosen room shows the proposed anchors (orange markers with their
   height) and its floor coloured by how many anchors a phone held at 1.3 m
   can see in a straight line: green 4 or more (good 3D), yellow 3 (2.5D only),
   red 2 or fewer. Walls, partitions and display cases in the model block the
   line, so the colours show where tracking will be weak.
   **Suggest layout** puts four anchors in the room's corners (square to its
   walls, also for turned or L-shaped rooms), alternating 2.7 m and 1.0 m (the
   height difference is what gives Pozyx its height reading without the
   ceiling), plus one at 2.7 m on a stand in the middle. Change a height in
   the list, or **Move** an anchor and click a wall or the floor in the model
   (on a wall it sits 25 cm out). Every room keeps its own plan (saved per
   computer and per model), and the last room you planned is chosen again.
   The panel warns when two anchors are more than 15 m apart. If the model
   has no closed rooms, the whole model is planned as one space.

## Analysis (visitor behaviour)

**Analysis** in the live map's top bar opens a summary of how visitors behaved,
for one session, the looks without a session, or **All sessions** together.
It uses the AR looks (and, for one session, its Pozyx recording):

- **Figures:** visit length, paintings looked at (of all published), number of
  looks, time spent looking, quick glances (under 2 s), engaged looks (10 s or
  more), typical and closest distance, share of AI assisted content, and the
  metres walked: in a twin's *Visitor behaviour* an estimate for the visit chosen, worked out like
  its route in the 3D space (in front of each picture looked at, where the camera put the phone, and
  around walls and cases from one to the next; the 3D model is loaded for it); in the live map, from
  the session's Pozyx recording.
- **What stood out:** longest look, most time, paintings the visitor came back
  to, the usual time between looks, from which side they looked, and how often
  they stepped closer during a look.
- **Timeline:** one row per painting, one bar per look (Generic or AI assisted).
- **Time at each painting** and **Where visitors stood**: every measured look as
  a dot at its distance and side in front of a painting, seen from above.
- **Paintings table** (also **Export CSV**): looks, total and average time,
  distance, closest, side, visits, came back, AI assisted.

Looks saved before distances existed still count; they just have no distance
or side.

## 7. Phone direction

The AR viewer reads the phone's own orientation sensors (compass-based) about
5 times a second while the camera runs and saves where the back camera points
(table `phone_pose`: heading 0-360° from north, pitch up/down, roll) on the
server clock, under the session. The live map shows it live (via `ar_live`)
and in replays: in the Room view the phone is drawn where the tag was measured
(at its height), turned like the real phone (direction, tilt, roll), with a
view cone from its camera; **Show** switches to the person holding it (a 1.7 m
figure about 35 cm behind the phone) or both. The top and 3D views draw an
arrow on the first tag (the phone's tag).

Set up once: in Room view → **Compass**, hold the phone (AR viewer running) at
A1 with its back camera pointing at A2 and click **Phone points along A1 → A2
now** (or type the compass bearing of A1 → A2).
If the arrow points backwards, click **Arrow points backwards: turn 180°**.
More reliable: **set up by pointing at anchors**. While the phone's tag is
tracked, stand a few meters from an anchor, point the back camera at it,
choose it in the list and click **Phone points at this anchor now**; then do
the same for a second anchor at least 45° to the side. This works out the
compass bearing and whether the room turns the other way: Pozyx's own
calibration cannot tell left from right, so when anchor A3 is to the right of
A1 → A2 (seen from above) its y axis is mirrored; the page then turns the
arrow the other way (**Turns the other way**, saved with the setup).
Exports include `xAxisHeading`, `compassReversed` and `orientation`; Unity
uses them (see `unity/README.md`).
Indoor compasses can be off by 10-30° near metal and electronics.

## Digital Twins (accounts)

`app/index.html` (on GitHub Pages: `https://<user>.github.io/Pozyx/app/`) is the version for several
users, without Pozyx: positions come only from the AR camera (distance and angle to each painting).

- **Sign in with email and password.** Each user sees only the Digital Twins they made; the database
  enforces it (row-level security), not just the page.
- **A Digital Twin** is a space with its own AR images and content. Its page has:
  - **AR content**: the AR editor, inside the twin (`ar_editor.html?twin=<id>`). Above it, for a new twin,
    **Getting started** ticks off the steps (categories, languages, images, content, publish, first visit)
    until all are done (or Hide). In the editor: **Coverage** shows how many items each image has for every
    category and language (a dash: those visitors see nothing there; click to go there); pictures, 3D
    models, sounds and videos can be dropped onto the image, posters onto the image list; **Undo**
    (Ctrl+Z) takes back moves and changes of items and brings back deleted items (their file is removed a
    minute later).
  - **Visitor app**: the link and a QR code for visitors' phones (`ar_viewer.html?twin=<id>`). Visitors
    need no account. Each phone is a *visit*, from opening the app until 2 hours without use, or until the visitor chooses another language or visitor category (each visit has one language and one category, so their data stay apart). The live
    map, sessions and phone direction (Pozyx) are not used.
  - **Visitor behaviour**: the analysis of all visits or one visit, CSV and JSON export, delete a visit;
    with visitor categories, a filter shows one category's visits only (e.g. Children).
    A time filter (today, last 7 or 30 days, from–to) applies to everything shown and exported. For all
    visits, charts come first (`app/dashboard.js`): visits per day, who visited (categories and
    languages) and the categories side by side (average visit, images per visit, average look).
  - **3D space** (optional): upload a GLB or an FBX folder, then see the route of a visit, with the phone
    placed at each look from the camera's distance and angle.
    No 3D model? **Map the images** (`app/map.html?id=<twin>`, Android phone with Chrome): the phone's AR
    follows where it is while you aim at the floor, then at each AR image in the editor's order (optionally
    the room's corners). On Mark the camera picture is searched for that image with the visitor app's
    recognition (the twin's published file), which gives its exact place and angle (`app/recognize.js`);
    Pictures that are not published to phones cannot be marked (Skip them).
    **Continue mapping**: the progress is kept on the phone after every Mark (and the saved model keeps its
    map). Continuing starts by recognising a picture marked before; its place then and now ties the new AR
    session to the earlier map (a turn about the vertical and a shift), so the rest can be mapped in another
    room or on another day. Join with a picture near the ones still to do: a small error in the turn grows
    with distance.
    **360° photos**: while mapping, "360° here" in the middle of a room shows dots around you; pointing the
    camera at each and holding still keeps that camera picture with the exact place and direction the
    phone's AR gives it. If the phone corrects its place with a jump (or loses it and finds it again) the dots
    are put around you again; "Dots here" does the same by hand. On Finish they are put together into an equirectangular photo (`pano.js`
    `stitchPosed`), lined up with the map, one per room, kept under `room/panos/` with the twin.
    The 3D space then has a **3D / 360°** switch (`app/pano_route.js`): you stand where the photo was taken
    and look around, with the route, its stops, the phone of each look and the picture looked at drawn
    into the photo; Play follows the visitor from room to room, and the rings on the floor go to the other
    rooms' photos. From that it builds a simple model without walls: a floor and
    each picture at its real size, named like the AR image, so routes work as with a full model. The size
    can be typed in at each Mark (or afterwards in "Sizes"); it is saved to the AR editor's "Painting
    sizes" too, so the visitor app's distance uses it. Walls are lined up with the x and z axes automatically. Exhibits on a table, a stand or
    tilted keep their angle (from the recognition) and are drawn on a stand; the phone of each look is then placed correctly for
    them too, not only for upright paintings.
  - **Settings**: rename or delete the twin.
  - **🚶 Walks** (`app/walks.html?id=<twin>`, link at the right of the tabs): narrated tours from picture
    to picture. The AR editor and the visitor app are not changed by it.
    - **✨ New walk with Gemini**: write the theme ("a walk for children about the animals in Chagall's
      paintings, about 15 minutes") and choose the visitor category. Gemini sees the twin's AR images,
      what the AR editor says about them and, with a 3D model of the space, where each hangs; it chooses
      the pictures that fit and an order that tells a story without walking back and forth. Then it
      writes, in the twin's first language, an introduction, for each stop the text **here** (in front of
      the picture) and the **bridge** to the next picture, and an ending, and translates them into the
      twin's other languages.
    - **Where the next picture is** is worked out from the 3D model, never guessed: the walk around walls
      and cases (`room_view.js` `showRoute(..., { geometry: true })`), its length, and the side seen from
      the visitor standing in front of the picture (ahead, left, right, behind; same or opposite wall),
      in `walks.js` `hintsFrom`. Gemini is given these facts to put into words. Without a 3D model the
      bridge describes what the next picture looks like instead.
    - Everything can be changed by hand: texts in each language, the order (↑ ↓), pictures added or taken
      out (the directions follow the new order; ✨ Write the narration again rewrites the texts for it).
      The 3D panel draws the walk with numbered stops. Tick **On visitors' phones** and **Save**.
    - Walks are kept in one file, `twins/<twin>/walks/walks.json` in the `ar` bucket (no new table: nothing
      to run in Supabase).
    - **Its own recognition file**: on Save the page makes a MindAR file with only the walk's pictures
      (`walks/mind/<walk>_<time>.mind`, as "Publish to phone" does for all of them), so phones download and
      start much less (6 pictures of 30: about a fifth). Reordering keeps it; adding or taking out a
      picture, or replacing an image in the AR editor, makes it again on the next Save (until then the
      list says "Pictures changed: Save again" and phones use the published file). Pictures outside the
      walk are then not recognised during it. Any AR image can be in a walk, published or not.
    - **The pictures' AR content** (texts, images, sounds, videos, 3D models placed in the AR editor) appears
      on each painting during the walk too, as in the visitor app: the set for the mode chosen for the
      visitor app, the walk's visitor category (else the content for everyone) and language (else the
      content for all languages). Sounds and videos play with a tap. **Show the pictures' AR content**
      turns it off for one walk. Very close pictures get "just above / below / right next to it" instead
      of meters.
    - **Several visitor categories**: tick the categories under **For** (in the walk and in **✨ New walk
      with Gemini**). The pictures and their order are the same; each category has its own narration
      (Gemini writes one for each, **Texts for** switches between them) and its own AR content on the
      pictures. Visitors choose their category on the start screen, as they choose the language. In
      `walks.json` the texts of `audience` are in the walk's fields and the others in `alt[<category>]`
      (`walks.js` `switchAudience`).
    - **A walk's own AR**: **✏️ AR** on each stop (or **✏️ This walk's AR…**) opens the AR editor for that
      walk only (`ar_editor.html?twin=<id>&walk=<id>`). **Copy the AR editor's content** copies the items of
      the walk's pictures into it (every category and language); then add, move or delete them freely. They
      are kept as `mode = 'walk:<walk id>'` rows in `ar_overlays`, so the AR editor's content never changes.
      A picture with items of its own shows those in the walk, the others the AR editor's;
      **↺ This picture as in the AR editor** deletes a picture's own items. Deleting the walk deletes them,
      and the AR editor's **Delete all items** leaves them. Needs `supabase/walk_ar.sql` once (the server's
      `deploy/update.sh` runs it; on Supabase cloud, paste it into the SQL editor).
    - **Visitors** open the walk's link or QR code (`walk.html?twin=<id>&walk=<id>`), choose a language
      and start the camera. The phone shows which picture to find next (its thumbnail, the bridge text
      and e.g. "≈ 5 m · on your left"); when the camera recognises it (the twin's published file, as in
      the visitor app), the text for that stop opens. Texts run as subtitles above a small card, one short piece at a
      time while the phone's own voice reads it (🔊 turns the voice off; ↻ again; ☰ the whole text in
      the card), so the picture stays in view. Another picture of the walk offers to jump there; a picture not in the walk only
      says so; any stop can be skipped. The progress is kept on the phone for 3 hours.
    - **Visitors on this walk** (walks page, under the QR code): per visitor category (or all, with the
      categories side by side) and period: how many started, how many reached the end, the median time
      to the end; per picture: how many found it, skipped it, the median time spent there and how many
      went no further. The phone records only what happens on the walk (start, arrive, leave, skip,
      finish), with a random id per walk and nothing personal. Needs `supabase/walk_stats.sql` (run by
      `deploy/update.sh`; on the Supabase cloud, run it once in the SQL editor).

**Set up once in Supabase:**

1. SQL Editor: run `supabase/accounts.sql` (after `schema.sql`). It adds the tables `twins`, `tw_targets`,
   `tw_overlays`, `tw_published`, `tw_looks`, `tw_room`, their access rules, and the rules for the files
   under `twins/<twin id>/` in the `ar` bucket.
2. Authentication → Sign In / Providers → Email: on. Either turn **Confirm email** off (accounts work
   right away), or keep it on: Supabase's built-in email sends only a few emails an hour, which is fine for
   a handful of users (for more, add your own SMTP under Authentication → Emails).
3. Authentication → URL Configuration: **Site URL** `https://<user>.github.io/Pozyx/app/` and the same
   under **Redirect URLs**, so the confirmation and password emails come back to the app.

## Syncing tips

- Both files use the same `unix_ms`, so rows can be matched directly.
- Each device stamps with its own clock. Keep automatic time on for the phone
  and the laptop. On Windows, click Settings → Time & language → Date & time →
  **Sync now** before a session.
- To measure any remaining offset, tap the phone button at the instant you
  drop the tag on the floor. The impact shows as a sharp change in z; the gap
  between it and the tap is the clock offset.

## Languages of the pages

Every page (Digital Twins, the twin's page, AR editor, visitor app, Map the images) is shown in Greek,
English, Italian or Spanish: the language picker at the top, or the browser's language at first (kept
in localStorage `pozyx.lang`, shared by all pages). `i18n.js` translates the English texts of the page
as they appear, from the dictionary `i18n_dict.js` (English text -> el / it / es; `{}` is a value put in
at run time). A text not in the dictionary stays in English: add it there. The visitor's language is
also the language of the AR content shown and is saved with each look (`lang`); the visitor behaviour
tab can filter by it.

