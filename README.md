# Section 408 Screening Web App

This Google Apps Script web app accepts project metadata and an ECZ boundary (via `.kml`/`.kmz` upload, map drawing, point-to-point roadway routing, or WVDOT Route ID builder), repairs/normalizes the ECZ geometry, previews it on a Leaflet confirmation map, and runs USACE Section 408 screening in one step. Outputs are saved to Google Drive and linked directly in the web UI:

- Section 408 Screening Report (Google Doc and PDF)
- Section 408 Map (Google Slides and PDF)
- Project Drive folder (named from the sanitized State Project Number)
- Immediate repaired `.kml` and `.kmz` downloads

## Apps Script setup

1. Deploy or push all `.gs` files, `Index.html`, and `appsscript.json` to your standalone Apps Script project (`clasp push` respects `.claspignore`).
2. Configure the template and parent Drive folder IDs at the top of `Main.gs`:
   - `parentFolderId`
   - `slidesTemplateId`
   - `reportTemplateId`
3. Deploy via **Deploy > New deployment > Web app**. Choose the access policy appropriate for your deployment.

## Boundary input and repair

- **Upload KML/KMZ:** Accepts `.kml` or `.kmz` uploads up to 10 MiB (`y.Boundary.gs`, with optional `y.togeojson.gs` fallback).
- **Draw on map:** Accepts drawn polygons for all project types (`Bridge`, `Small Structure`, `Linear`, `Other`), or centerlines for `Linear` projects.
- **Drop points & route / Route ID builder (`Linear` projects):** Resolves roadway centerlines via WVDOH Measures API, WVDOT LRS, or Google Maps Directions, then buffers linear geometries by at least 5 meters (default 15 meters) using Turf.js (`z.turf.gs`).
- **Repair:** `prepareEczBoundary` in `y.Boundary.gs` selects ECZ candidates, closes unclosed polygon rings, promotes matching closed lines, and applies JSTS (`z.jsts.gs`) union/polygonization/convex hull repair when needed.

## Section 408 screening and outputs

- `Layers.gs` defines metadata layers (`USACE_Districts`, `County`, `Quarter Quad`) and the Section 408 service endpoints (`murService`, `huntington`, `pittsburgh`).
- `Screening.gs` identifies the intersecting USACE district(s) and queries the applicable Huntington (including dynamically listed MUR layers) and Pittsburgh 5-mile buffer layers.
- `pretty_408.gs` and `Map.gs` compose the Section 408 Slides map (`" - Section 408 Map"`) when Section 408 district screening completes without district/layer errors.
- `Report.gs` generates the Section 408 Google Doc (`" - Section 408 Screening"`) and exports both the Google Doc and Google Slides map as PDFs (`reportPdf`, `section408MapPdf`).

## Files

- `Index.html`: Web form, Leaflet boundary preview/confirmation, and direct output links UI.
- `Main.gs`: `doGet()`, `prepareEczForConfirmation()`, `runSection408ScreeningWeb()`, routing helpers, KML/KMZ export helpers, and `runNepaScreening()`.
- `Layers.gs`: Metadata layers (`USACE_Districts`, `County`, `Quarter Quad`) and Section 408 layer catalog.
- `Screening.gs`: Project metadata queries, ArcGIS geometry/feature queries, and Section 408 screening logic.
- `Map.gs`: Map geometry/extent/legend/footer primitives and PNG helpers.
- `pretty_408.gs`: Section 408 Slides map composition.
- `Report.gs`: Section 408 Google Docs report builder and PDF export.
- `UrlFetch.gs`: `UrlFetchApp` counters and retry helpers.
- `y.Boundary.gs`, `y.togeojson.gs`, `z.jsts.gs`, `z.proj4.gs`, `z.turf.gs`: KML/KMZ parsing, geometry repair, projection, and Turf utilities.
- `appsscript.json`: Apps Script V8 runtime, Drive/Slides/Docs advanced services, and OAuth scopes.

## Running tests

Run the Node test suite locally:

```bash
node --test tests/*.test.cjs
```
