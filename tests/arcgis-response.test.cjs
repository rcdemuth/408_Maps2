const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const context = vm.createContext({
  PropertiesService: { getScriptProperties: () => ({ getProperty: () => "" }) },
  Logger: { log() {} }
});
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "UrlFetch.gs"), "utf8"), context);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "z.proj4.gs"), "utf8"), context);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "Layers.gs"), "utf8"), context);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "Screening.gs"), "utf8"), context);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "Map.gs"), "utf8"), context);

test("reports the JSON parser error and response length for invalid ArcGIS responses", () => {
  const body = '{"features":[';
  const error = context.arcGisRestResponseError({
    getResponseCode: () => 200,
    getContentText: () => body
  }, "json");
  assert.match(error, /invalid JSON \(13 characters\)/);
  assert.match(error, /Unexpected end of JSON input/);
  assert.ok(error.includes(body));
});

test("screening queries request only configured fields without geometry", () => {
  const layer = context.NEPA_LAYER_REGISTRY.layers.find((item) => item.name === "USACE_Districts");
  const project = { features: [{ geometry: { type: "Point", coordinates: [-81, 38] } }] };
  const screening = context.arcGisProjectQueryTasks(layer, project, {});
  assert.equal(layer.screen, true);
  assert.equal(screening[0].payload.returnGeometry, "false");
  assert.equal(screening[0].payload.outFields, "district,symbol,OBJECTID");
  context.UrlFetchApp = { fetch: (_url, options) => {
    assert.equal(options.payload.outFields, "district,symbol,OBJECTID");
    return {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({
        features: [{ attributes: { OBJECTID: 1, district: "Huntington" } }]
      })
    };
  } };
  const result = context.runScreeningLayer(layer, project, {});
  assert.equal(result.status, "YES");
  assert.equal(result.features[0].properties.district, "Huntington");
});

test("ArcGIS queries requesting geometry with outSR 4326 set geometryPrecision=7, returnZ=false, and returnM=false", () => {
  const polyLayer = {
    name: "Test Poly Layer",
    source: "https://example.test/arcgis/rest/services/Test/MapServer/0"
  };
  const unmappedLayer = context.NEPA_LAYER_REGISTRY.layers.find((item) => item.name === "USACE_Districts");
  const project = {
    features: [{
      geometry: {
        type: "Polygon",
        coordinates: [[[-81.6, 38.3], [-81.5, 38.3], [-81.5, 38.4], [-81.6, 38.4], [-81.6, 38.3]]]
      }
    }]
  };

  // Screening query with returnGeometry: true
  const screeningWithGeom = context.arcGisProjectQueryTasks(polyLayer, project, { returnGeometry: true });
  assert.equal(screeningWithGeom[0].payload.outSR, "4326");
  assert.equal(screeningWithGeom[0].payload.returnGeometry, "true");
  assert.equal(screeningWithGeom[0].payload.geometryPrecision, "7");
  assert.equal(screeningWithGeom[0].payload.returnZ, "false");
  assert.equal(screeningWithGeom[0].payload.returnM, "false");

  // Screening query with returnGeometry: false omits geometry-specific params
  const screeningNoGeom = context.arcGisProjectQueryTasks(unmappedLayer, project, {});
  assert.equal(screeningNoGeom[0].payload.outSR, "4326");
  assert.equal(screeningNoGeom[0].payload.returnGeometry, "false");
  assert.equal(screeningNoGeom[0].payload.geometryPrecision, undefined);
  assert.equal(screeningNoGeom[0].payload.returnZ, undefined);
  assert.equal(screeningNoGeom[0].payload.returnM, undefined);

  // Extent query requesting geometry vs presence-only
  const bbox = [-81.6, 38.3, -81.5, 38.4];
  const extentWithGeom = context.arcGisExtentQueryTask(polyLayer, bbox, null, "");
  assert.equal(extentWithGeom.payload.outSR, "4326");
  assert.equal(extentWithGeom.payload.returnGeometry, "true");
  assert.equal(extentWithGeom.payload.geometryPrecision, "7");
  assert.equal(extentWithGeom.payload.returnZ, "false");
  assert.equal(extentWithGeom.payload.returnM, "false");

  const extentPresence = context.arcGisExtentQueryTask(polyLayer, bbox, 1, "", null, {
    returnGeometry: false,
    resultRecordCount: 1,
    outFields: "OBJECTID"
  });
  assert.equal(extentPresence.payload.returnGeometry, "false");
  assert.equal(extentPresence.payload.geometryPrecision, undefined);
  assert.equal(extentPresence.payload.returnZ, undefined);
  assert.equal(extentPresence.payload.returnM, undefined);
});
