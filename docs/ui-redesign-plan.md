# UI redesign plan: FaceTime-style glass

Goal: a person on a phone can call, study and watch together without reading a row of text buttons, and
nothing ever covers a face unless they asked for it.

## What was wrong (demo screenshots and a two-person capture of 26 screens)

| Problem | Cause | Fix |
| --- | --- | --- |
| Pin, PiP, Mirror, Flip and Cam off sit on top of the face | Every option was drawn on the video | One small options button per video opens a sheet |
| Everything is text | No icon set | One icon family; words stay as tooltips and screen-reader names |
| Camera controls appear three times | Strip bar, tile and dock all had them | Camera lives in the dock; extras live in the video's sheet |
| "Fit: Fill" and "Audio-only" spill out of circles | Text in 44 px round buttons | List rows with an icon, a label and a switch |
| Stage tabs wrap; side panel and people list look unstyled | Their class names had no CSS | One segmented control; a proper panel with rows |
| Panel covers the page on phones with a stray × | Desktop panel reused on phones | Bottom sheet with a grabber and a scrim |
| Hangout chat is squeezed to nothing on phones | Stacked under the player | Chat opens as a sheet below the player |
| Tile footer wastes height and shifts as people speak | Badges appear and disappear | Name pill on the video; speaking is a green ring |
| Call video is not full screen | Footer bar under the picture | Full-bleed picture, floating controls that fade |

## System

- **Material:** blurred translucent glass for anything that floats (bars, dock, sheets, pills), with a solid
  fallback for reduced transparency. Content itself is never glass.
- **Colour:** Apple-style neutrals in light and dark; blue for the one main action, green for live or
  speaking, red for leave and errors. A control that is off is white with a slashed icon.
- **Type:** the system face, 16 px or larger in fields so iPhones do not zoom.
- **Touch:** main controls 44 px or larger; safe areas respected.
- **Motion:** sheets spring up, controls press in; reduced motion fades only.

## Order

1. Tokens, icons, `Sheet` and `MenuRow`. 2. Video tile and strip. 3. Call. 4. Study shell, tabs, panel,
canvas tools, page strip. 5. Hangout. 6. Home, join, settings. 7. Capture two people on phone and desktop in
both themes, list faults, fix, repeat. 8. Full test gate, push, check live.
