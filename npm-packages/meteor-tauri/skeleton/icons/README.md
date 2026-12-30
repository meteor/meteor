# Desktop icons

The scaffold includes Meteor-branded PNG, macOS ICNS and Windows ICO files. `icon-source.png` contains the 1024 × 1024 source. The generated `tauri.conf.json` lists the icons Tauri includes in each artifact.

To use application artwork, run the app-local Tauri CLI from the Meteor app root with a square PNG or SVG, then commit the generated files in `src-tauri/icons/`.

```sh
npx tauri icon path/to/app-icon.png --output src-tauri/icons
```
