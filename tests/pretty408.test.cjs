const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

function createMapHarness(options = {}) {
  const requests = [];
  const lines = [];
  const shapes = [];
  const images = [];
  const textBoxes = [];
  const movedFiles = [];

  function makeTextRange(initialText = "") {
    let text = initialText;
    const style = {
      setFontFamily() { return style; },
      setFontSize() { return style; },
      setForegroundColor() { return style; },
      setBold() { return style; }
    };
    const paragraphStyle = {
      setParagraphAlignment() { return paragraphStyle; },
      setSpaceAbove() { return paragraphStyle; },
      setSpaceBelow() { return paragraphStyle; }
    };
    const paragraph = {
      getRange: () => ({ getTextStyle: () => style, getParagraphStyle: () => paragraphStyle })
    };
    return {
      setText(value) { text = value; },
      getText: () => text,
      getTextStyle: () => style,
      getParagraphs: () => [paragraph]
    };
  }

  function makeBorder(record) {
    const border = {
      getLineFill: () => ({
        setSolidFill(color) { record.borderColor = color; }
      }),
      setWeight(weight) { record.borderWeight = weight; },
      setDashStyle(dashStyle) { record.borderDashStyle = dashStyle; }
    };
    return border;
  }

  function makeFill(record) {
    return {
      setTransparent() { record.fill = "transparent"; },
      setSolidFill(color, alpha) { record.fill = { color, alpha }; }
    };
  }

  function makeSlide() {
    const slide = {
      getPageElements: () => [],
      insertImage(blob, left, top, width, height) {
        const record = {
          name: blob && blob.getName ? blob.getName() : "",
          left: left || 0,
          top: top || 0,
          width: width || 100,
          height: height || 100
        };
        images.push(record);
        const img = {
          getWidth: () => record.width,
          getHeight: () => record.height,
          setLeft(v) { record.left = v; return img; },
          setTop(v) { record.top = v; return img; },
          setWidth(v) { record.width = v; return img; },
          setHeight(v) { record.height = v; return img; }
        };
        return img;
      },
      insertLine(category, x1, y1, x2, y2) {
        const record = { category, x1, y1, x2, y2, color: "", weight: 0, dashStyle: null };
        lines.push(record);
        return {
          getLineFill: () => ({ setSolidFill(color) { record.color = color; } }),
          setWeight(w) { record.weight = w; },
          setDashStyle(ds) { record.dashStyle = ds; }
        };
      },
      insertShape(shapeType, left, top, width, height) {
        const record = { shapeType, left, top, width, height, fill: null, borderColor: "", borderWeight: 0, borderDashStyle: null, rotation: 0 };
        shapes.push(record);
        const shape = {
          getFill: () => makeFill(record),
          getBorder: () => makeBorder(record),
          setRotation(r) { record.rotation = r; return shape; }
        };
        return shape;
      },
      insertTextBox(text, left, top, width, height) {
        const record = { text, left, top, width, height, fill: null, alignment: null };
        textBoxes.push(record);
        const textObj = makeTextRange(text);
        return {
          getFill: () => makeFill(record),
          getBorder: () => makeBorder(record),
          setContentAlignment(align) { record.alignment = align; },
          getText: () => textObj
        };
      }
    };
    return slide;
  }

  const fakeSlide = makeSlide();
  const trashedFiles = [];
  const context = vm.createContext({
    console,
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "" }) },
    Logger: { log() {} },
    Utilities: {
      base64Decode: (s) => Buffer.from(s, "base64"),
      newBlob: (data, contentType, name) => ({
        getContentType: () => contentType || "image/png",
        getName: () => name || "blob",
        setName(n) { name = n; return this; }
      })
    },
    DriveApp: {
      getFileById: (id) => ({
        id,
        makeCopy: (name) => {
          let currentName = name;
          return {
            getId: () => "copied-408-slide-id",
            getUrl: () => "https://docs.google.com/presentation/d/copied-408-slide-id/edit",
            getName: () => currentName,
            setName(nextName) { currentName = nextName; },
            setTrashed(flag) { if (flag) trashedFiles.push("copied-408-slide-id"); }
          };
        },
        getParents: () => ({ hasNext: () => false }),
        moveTo() {}
      }),
      getFolderById: (id) => ({ id })
    },
    SlidesApp: {
      PredefinedLayout: { BLANK: "BLANK" },
      LineCategory: { STRAIGHT: "STRAIGHT" },
      DashStyle: { DASH: "DASH", DOT: "DOT", SOLID: "SOLID" },
      ShapeType: { RECTANGLE: "RECTANGLE", ELLIPSE: "ELLIPSE", TRIANGLE: "TRIANGLE", UP_ARROW: "UP_ARROW", DIAMOND: "DIAMOND", SQUARE: "SQUARE" },
      ContentAlignment: { MIDDLE: "MIDDLE" },
      ParagraphAlignment: { CENTER: "CENTER" },
      openById: () => ({
        getSlides: () => [{ remove() {} }],
        appendSlide: () => fakeSlide
      })
    }
  });
  context.globalThis = context;
  context.self = context;
  context.window = context;

  for (const file of ["UrlFetch.gs", "z.turf.gs", "z.proj4.gs", "Layers.gs", "Screening.gs", "Report.gs", "Main.gs", "Map.gs", "pretty_408.gs"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context);
  }

  context.moveDriveFileToFolder = (fileId, folderId) => {
    movedFiles.push({ fileId, folderId });
  };

  function jsonResponse(body, code = 200) {
    return {
      getResponseCode: () => code,
      getContentText: () => JSON.stringify(body),
      getBlob: () => ({
        getContentType: () => "application/json",
        setName() {}
      })
    };
  }

  function pngResponse(name = "image.png", code = 200) {
    let blobName = name;
    return {
      getResponseCode: () => code,
      getContentText: () => "",
      getBlob: () => ({
        getContentType: () => "image/png",
        getName: () => blobName,
        setName(n) { blobName = n; return this; }
      })
    };
  }

  context.UrlFetchApp = {
    fetch(url, req = {}) {
      requests.push({ url, payload: req.payload || null, method: req.method || "get" });
      if (url.includes("World_Imagery/MapServer/export")) {
        if (options.failAerial) return jsonResponse({ error: { message: "Aerial offline" } }, 503);
        return pngResponse("aerial.png");
      }
      if (url.includes("REMIS/cwldm/MapServer/export")) {
        if (options.failParcelExport) return jsonResponse({ error: { message: "Parcel map offline" } }, 503);
        return pngResponse("parcels.png");
      }
      if (url.includes("CPN/Corps_Project_Notebook/MapServer/export")) {
        return pngResponse("cpn.png");
      }
      if (url.includes("NLD/Public/MapServer/export")) {
        return pngResponse("nld.png");
      }
      if (url.includes("NID/National_Inventory_of_Dams_Public_Service/MapServer/export")) {
        return pngResponse("nid.png");
      }
      if (url.includes("REMIS/cwldm/MapServer/4")) {
        return jsonResponse({
          geometryType: "esriGeometryPolygon",
          drawingInfo: { renderer: { symbol: { type: "esriSFS", style: "esriSFSSolid", color: [38, 115, 0, 255], outline: { color: [110, 110, 110, 255], width: 0.7 } } } }
        });
      }
      if (url.includes("CPN/Corps_Project_Notebook/MapServer/0")) {
        return jsonResponse({
          geometryType: "esriGeometryPoint",
          drawingInfo: { renderer: { symbol: { type: "esriSMS", style: "esriSMSCircle", color: [0, 230, 169, 255], size: 6, outline: { color: [0, 115, 76, 255], width: 1 } } } }
        });
      }
      if (url.includes("CPN/Corps_Project_Notebook/MapServer/1")) {
        return jsonResponse({
          geometryType: "esriGeometryPolygon",
          drawingInfo: { renderer: { symbol: { type: "esriSFS", style: "esriSFSSolid", color: [158, 215, 194, 255], outline: { color: [0, 115, 76, 255], width: 0.7 } } } }
        });
      }
      if (url.includes("NLD/Public/MapServer/7")) {
        return jsonResponse({
          geometryType: "esriGeometryPolyline",
          drawingInfo: { renderer: { symbol: { type: "esriSLS", style: "esriSLSSolid", color: [255, 0, 0, 255], width: 2 } } }
        });
      }
      if (url.includes("NLD/Public/MapServer/10")) {
        return jsonResponse({
          geometryType: "esriGeometryPolyline",
          drawingInfo: { renderer: { symbol: { type: "esriSLS", style: "esriSLSSolid", color: [0, 112, 255, 255], width: 2 } } }
        });
      }
      if (url.includes("NLD/Public/MapServer/12")) {
        return jsonResponse({
          geometryType: "esriGeometryPolyline",
          drawingInfo: { renderer: { symbol: { type: "esriSLS", style: "esriSLSSolid", color: [115, 112, 39, 255], width: 2 } } }
        });
      }
      if (url.includes("NLD/Public/MapServer/16")) {
        return jsonResponse({
          geometryType: "esriGeometryPolygon",
          drawingInfo: { renderer: { symbol: { type: "esriSFS", style: "esriSFSSolid", color: [181, 39, 178, 147], outline: { color: [110, 110, 110, 255], width: 0.7 } } } }
        });
      }
      if (url.includes("NID/National_Inventory_of_Dams_Public_Service/MapServer/0")) {
        return jsonResponse({
          geometryType: "esriGeometryPoint",
          drawingInfo: { renderer: { symbol: { type: "esriSMS", style: "esriSMSCircle", color: [0, 112, 255, 255], size: 4, outline: { color: [0, 0, 0, 255], width: 0.7 } } } }
        });
      }
      if (url.includes("WVDOH.png") || url.includes("Boundaries/MapServer/export")) {
        return pngResponse("footer.png");
      }
      if (url === context.NEPA_LAYER_REGISTRY.section408.murService || url.startsWith(context.NEPA_LAYER_REGISTRY.section408.murService + "?")) {
        if (options.failMur) return jsonResponse({ error: { message: "MUR offline" } }, 500);
        return jsonResponse(options.murMetadata || { layers: [{ id: 8, name: "CAESAR_CREEK_408" }] });
      }
      if (url.includes("/server/rest/info")) {
        return jsonResponse({ currentVersion: 11.1 });
      }
      if (options.layerResponses && typeof options.layerResponses === "function") {
        const cleanUrl = String(url || "").split("?")[0];
        const custom = options.layerResponses(cleanUrl, req);
        if (custom) return jsonResponse(custom.body, custom.code || 200);
      }
      return jsonResponse({ objectIdFieldName: "OBJECTID", features: [] });
    },
    fetchAll(batch) {
      return batch.map((req) => {
        requests.push({ url: req.url, payload: req.payload || null, method: req.method || "post" });
        const cleanUrl = req.url.split("?")[0];
        if (cleanUrl.includes("World_Imagery/MapServer/export")) {
          if (options.failAerial) return jsonResponse({ error: { message: "Aerial offline" } }, 503);
          return pngResponse("aerial.png");
        }
        if (cleanUrl.includes("REMIS/cwldm/MapServer/export")) {
          if (options.failParcelExport) return jsonResponse({ error: { message: "Parcel map offline" } }, 503);
          return pngResponse("parcels.png");
        }
        if (cleanUrl.includes("CPN/Corps_Project_Notebook/MapServer/export")) {
          return pngResponse("cpn.png");
        }
        if (cleanUrl.includes("NLD/Public/MapServer/export")) {
          return pngResponse("nld.png");
        }
        if (cleanUrl.includes("NID/National_Inventory_of_Dams_Public_Service/MapServer/export")) {
          return pngResponse("nid.png");
        }
        if (cleanUrl.includes("WVDOH.png") || cleanUrl.includes("Boundaries/MapServer/export")) {
          return pngResponse("footer.png");
        }
        if (options.layerResponses && typeof options.layerResponses === "function") {
          const custom = options.layerResponses(cleanUrl, req);
          if (custom) return jsonResponse(custom.body, custom.code || 200);
        }
        return jsonResponse({ objectIdFieldName: "OBJECTID", features: [] });
      });
    }
  };

  return { context, requests, lines, shapes, images, textBoxes, movedFiles, trashedFiles };
}

test("shouldCreateSection408Map includes matching and clear districts without errors", () => {
  const h = createMapHarness();
  const makeAnalysis = (section408) => ({ results: section408 ? [section408] : [] });

  assert.equal(h.context.shouldCreateSection408Map(makeAnalysis(null)), false);
  assert.equal(h.context.shouldCreateSection408Map(makeAnalysis({ name: "Section 408 - USACE", status: "ERROR", districts: [{ name: "Huntington", matches: [], errors: [] }] })), false);
  assert.equal(h.context.shouldCreateSection408Map(makeAnalysis({ name: "Section 408 - USACE", status: "NO", districts: [{ name: "Huntington", matches: [], errors: [] }] })), true);
  assert.deepEqual(Array.from(h.context.getSection408MapDistricts_(makeAnalysis({
    name: "Section 408 - USACE",
    status: "YES",
    districts: [
      { name: "Huntington", matches: [{ name: "L1", features: [{}] }], errors: [] },
      { name: "Pittsburgh", matches: [], errors: [] }
    ]
  }))), ["Huntington", "Pittsburgh"]);
  assert.equal(h.context.shouldCreateSection408Map(makeAnalysis({
    name: "Section 408 - USACE",
    status: "YES",
    districts: [{ name: "Huntington", matches: [{ name: "L1", features: [{}] }], errors: [] }]
  })), true);
  assert.equal(h.context.shouldCreateSection408Map(makeAnalysis({
    name: "Section 408 - USACE",
    status: "NO",
    districts: [{ name: "Pittsburgh", matches: [], errors: ["timeout"] }]
  })), false);
});

test("Map.gs radius extent and layout math produce an ~10-mile west-east bbox matching frame aspect ratio", () => {
  const h = createMapHarness();
  const layout = h.context.getNepaMapLayout();
  assert.equal(layout.width, 540);
  assert.equal(layout.height, 622.8);
  assert.ok(Math.abs(layout.frameRatio - 540 / 622.8) < 1e-9);

  const project = {
    type: "FeatureCollection",
    features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [-81.0, 38.5] } }]
  };
  const bufferCollection = h.context.createSection408BufferCollection_(project, 5);
  assert.equal(bufferCollection.features.length, 1);
  assert.equal(bufferCollection.features[0].geometry.type, "Polygon");

  const bufferBbox = h.context.geoJsonFeaturesBbox(bufferCollection.features);
  const extent = h.context.mapExtentForRadiusMiles(bufferBbox, 5);
  const centerLatRad = ((extent[1] + extent[3]) / 2) * Math.PI / 180;
  const widthMeters = (extent[2] - extent[0]) * Math.cos(centerLatRad) * 111320;
  const heightMeters = (extent[3] - extent[1]) * 111320;
  const widthMiles = widthMeters / h.context.NEPA_METERS_PER_MILE;

  assert.ok(widthMiles >= 10.0 && widthMiles <= 11.0, `Expected ~10.4 miles west-east, got ${widthMiles}`);
  assert.ok(Math.abs((widthMeters / heightMeters) - layout.frameRatio) < 1e-6);
  // All buffered coordinates fit strictly inside the calculated map bbox
  assert.ok(bufferBbox[0] > extent[0] && bufferBbox[2] < extent[2]);
  assert.ok(bufferBbox[1] > extent[1] && bufferBbox[3] < extent[3]);
});

test("createSection408BufferCollection_ dissolves multi-feature project boundaries using Turf v7", () => {
  const h = createMapHarness();
  const project = {
    type: "FeatureCollection",
    features: [
      { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [-81.0, 38.5] } },
      { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[-81.01, 38.5], [-80.99, 38.5]] } }
    ]
  };
  const bufferCollection = h.context.createSection408BufferCollection_(project, 5);
  assert.equal(bufferCollection.features.length, 1);
  assert.equal(bufferCollection.features[0].geometry.type, "Polygon");
});

test("createSection408SlidesMap plots aerial imagery, dashed 5-mile buffer outline, and district geometries", async () => {
  const h = createMapHarness({
    layerResponses: (url) => {
      if (url.includes("REMIS/cwldm/FeatureServer/4")) {
        return { body: { objectIdFieldName: "OBJECTID", features: [{ attributes: { OBJECTID: 3 } }] } };
      }
      if (url.includes("USACE_LRP_LPP_Buffers/FeatureServer/0")) {
        return {
          body: {
            objectIdFieldName: "OBJECTID",
            features: [{
              attributes: { OBJECTID: 1, LFPP_Name: "Pittsburgh Buffer Poly" },
              geometry: { rings: [[[-80.05, 40.0], [-80.02, 40.0], [-80.02, 40.02], [-80.05, 40.02], [-80.05, 40.0]]] }
            }]
          }
        };
      }
      if (url.includes("Corps_Project_Notebook/FeatureServer/0")) {
        return {
          body: {
            objectIdFieldName: "OBJECTID",
            features: [{
              attributes: { OBJECTID: 2, Name: "CPN Point", ProjectID: "P-1" },
              geometry: { x: -80.03, y: 40.01 }
            }]
          }
        };
      }
      return { body: { objectIdFieldName: "OBJECTID", features: [] } };
    }
  });

  const analysis = {
    projectName: "Route 19 Culvert",
    stateProjectNumber: "S123",
    federalProjectNumber: "F456",
    project: {
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        properties: {},
        geometry: {
          type: "Polygon",
          coordinates: [[[-80.01, 40.0], [-80.00, 40.0], [-80.00, 40.01], [-80.01, 40.01], [-80.01, 40.0]]]
        }
      }]
    },
    metadata: {
      bbox: [-80.01, 40.0, -80.00, 40.01],
      countyNames: ["Monongalia"]
    },
    results: [{
      name: "Section 408 - USACE",
      status: "NO",
      districts: [{ name: "Pittsburgh", matches: [], errors: [] }]
    }]
  };

  const result = await h.context.createSection408SlidesMap(analysis, "folder-408");
  assert.equal(result.id, "copied-408-slide-id");
  assert.deepEqual(Array.from(result.districts), ["Pittsburgh"]);
  assert.equal(result.warnings.length, 0);
  assert.deepEqual(h.movedFiles, [{ fileId: "copied-408-slide-id", folderId: "folder-408" }]);

  // Aerial basemap requested using the 10-mile bbox
  const aerialReq = h.requests.find((r) => r.url.includes("World_Imagery/MapServer/export"));
  assert.ok(aerialReq);
  assert.equal(aerialReq.payload.bbox, result.bbox.join(","));

  // MapServer-backed layers use presence-only queries; FeatureServer-only layers fetch geometry.
  const queryReqs = h.requests.filter((r) => r.url.includes("/query"));
  assert.equal(queryReqs.length, 5);
  assert.ok(!queryReqs.some((r) => r.url.includes("MUR_Project_Locations")));
  const parcelQuery = queryReqs.find((r) => r.url.includes("REMIS/cwldm/FeatureServer/4"));
  const cpnPointQuery = queryReqs.find((r) => r.url.includes("Corps_Project_Notebook/FeatureServer/0"));
  const cpnAreaQuery = queryReqs.find((r) => r.url.includes("Corps_Project_Notebook/FeatureServer/1"));
  for (const presenceReq of [parcelQuery, cpnPointQuery, cpnAreaQuery]) {
    assert.equal(presenceReq.payload.returnGeometry, "false");
    assert.equal(presenceReq.payload.outFields, "OBJECTID");
    assert.equal(presenceReq.payload.resultRecordCount, 1);
  }
  assert.ok(queryReqs.filter((r) => r !== parcelQuery && r !== cpnPointQuery && r !== cpnAreaQuery).every((r) => {
    const geom = JSON.parse(r.payload.geometry);
    return r.payload.geometryType === "esriGeometryEnvelope" &&
      r.payload.returnGeometry === "true" &&
      Math.abs(geom.xmin - result.bbox[0]) < 1e-9 &&
      Math.abs(geom.xmax - result.bbox[2]) < 1e-9;
  }));
  const parcelExport = h.requests.find((r) => r.url.includes("REMIS/cwldm/MapServer/export"));
  assert.ok(parcelExport);
  assert.equal(parcelExport.payload.layers, "show:4");
  assert.equal(parcelExport.payload.bbox, result.bbox.join(","));
  assert.equal(parcelExport.payload.bboxSR, "4326");
  assert.equal(parcelExport.payload.imageSR, "3857");
  assert.equal(parcelExport.payload.size, "1350,1557");
  assert.equal(parcelExport.payload.dpi, "180");
  assert.equal(parcelExport.payload.transparent, "true");
  const cpnPointExport = h.requests.find((r) =>
    r.url.includes("CPN/Corps_Project_Notebook/MapServer/export") && r.payload.layers === "show:0"
  );
  assert.ok(cpnPointExport);
  assert.ok(h.images.filter((image) =>
    image.name === "nepa-map-layer.png" && image.width === 540 && image.height === 622.8
  ).length >= 3);
  assert.ok(h.shapes.some((shape) =>
    shape.fill && shape.fill.color === "#267300" && shape.borderColor === "#6E6E6E"
  ));
  assert.ok(h.shapes.some((shape) =>
    shape.fill && shape.fill.color === "#00E6A9" && shape.borderColor === "#00734C"
  ));

  // 5-mile buffer was drawn as dashed yellow lines (no fill)
  const bufferLines = h.lines.filter((line) => line.color === "#FFFF00" && line.dashStyle === "DASH");
  assert.ok(bufferLines.length >= 64);
  const bufferLegendSwatch = h.shapes.find((s) => s.borderColor === "#FFFF00" && s.fill === "transparent");
  assert.ok(bufferLegendSwatch);
  assert.equal(bufferLegendSwatch.borderDashStyle, "DASH");

  // Project area was drawn as solid magenta lines (#FF00FF, weight 1.8) with matching legend swatch
  const projectLines = h.lines.filter((line) => line.color === "#FF00FF");
  assert.equal(projectLines.length, 4);
  assert.ok(projectLines.every((line) => line.weight === 1.8 && line.dashStyle === null));
  const projectLegendSwatch = h.shapes.find((s) => s.borderColor === "#FF00FF" && s.fill === "transparent");
  assert.ok(projectLegendSwatch);

  // Footer includes Section 408 title + district
  assert.ok(h.textBoxes.some((box) => box.text.includes("Section 408 Map - Pittsburgh District (5-Mile Buffer)")));
  // Legend includes Project Area, Buffer, and only the layers with returned features
  assert.ok(h.textBoxes.some((box) => box.text === "Project Area"));
  assert.ok(h.textBoxes.some((box) => box.text === "5-Mile Section 408 Buffer"));
  assert.ok(h.textBoxes.some((box) => box.text === "LRP LPP Buffers - Federal Projects"));
  assert.ok(h.textBoxes.some((box) => box.text === "Corps Project Notebook - point"));
  assert.ok(h.textBoxes.some((box) => box.text === "Land Parcel Area"));
  assert.ok(!h.textBoxes.some((box) => box.text === "LRP LPP Buffers - Non-Federal Projects"));
  assert.ok(!h.textBoxes.some((box) => box.text === "Corps Project Notebook - area"));
});

test("createSection408SlidesMap deduplicates shared layers across clear districts and fails closed on aerial failure", async () => {
  const analysis = {
    projectName: "Dual District",
    project: {
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [-80.5, 39.5] } }]
    },
    metadata: { bbox: [-80.5, 39.5, -80.5, 39.5], countyNames: ["Braxton"] },
    results: [{
      name: "Section 408 - USACE",
      status: "NO",
      districts: [
        { name: "Huntington", matches: [], errors: [] },
        { name: "Pittsburgh", matches: [], errors: [] }
      ]
    }]
  };

  const okHarness = createMapHarness();
  const okResult = await okHarness.context.createSection408SlidesMap(analysis, "folder-dual");
  // The shared parcel layer is exported once; its presence check has no geometry.
  const queryReqs = okHarness.requests.filter((r) => r.url.includes("/query"));
  assert.equal(queryReqs.length, 14);
  assert.equal(queryReqs.find((r) => r.url.includes("REMIS/cwldm/FeatureServer/4")).payload.returnGeometry, "false");
  assert.equal(okHarness.requests.filter((r) => r.url.includes("REMIS/cwldm/MapServer/export")).length, 1);
  assert.ok(!okHarness.textBoxes.some((box) => box.text === "Land Parcel Area"));
  assert.equal(okResult.warnings.length, 0);

  const failHarness = createMapHarness({ failAerial: true });
  assert.throws(
    () => failHarness.context.createSection408SlidesMap(analysis, "folder-dual"),
    /Aerial imagery basemap/
  );
  assert.equal(failHarness.movedFiles.length, 0);
  assert.deepEqual(failHarness.trashedFiles, ["copied-408-slide-id"]);
});

test("fails closed without publishing when the parcel map export fails", () => {
  const h = createMapHarness({
    failParcelExport: true,
    layerResponses: (url) => url.includes("REMIS/cwldm/FeatureServer/4")
      ? { body: { objectIdFieldName: "OBJECTID", features: [{ attributes: { OBJECTID: 1 } }] } }
      : null
  });
  assert.throws(
    () => h.context.createSection408SlidesMap({
      projectName: "Project",
      project: { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [-80.5, 39.5] } }] },
      metadata: { bbox: [-80.5, 39.5, -80.5, 39.5], countyNames: [] },
      results: [{ name: "Section 408 - USACE", status: "YES", districts: [{ name: "Pittsburgh", matches: [{ name: "Land Parcel Area", features: [{}] }], errors: [] }] }]
    }, "folder"),
    /Land Parcel Area/
  );
  const parcelQuery = h.requests.find((request) => request.url.includes("REMIS/cwldm/FeatureServer/4/query"));
  assert.equal(parcelQuery.payload.returnGeometry, "false");
  assert.equal(h.movedFiles.length, 0);
  assert.deepEqual(h.trashedFiles, ["copied-408-slide-id"]);
});

test("runNepaScreening generates and exports the Section 408 report and map when features match", () => {
  const h = createMapHarness();
  const pdfSources = [];
  let section408Called = 0;

  h.context.prepareEczBoundary = (raw) => Object.assign({}, raw, {
    boundaryProcessing: { warnings: [], features: 1 }
  });
  h.context.analyzeNepaProject = (project) => ({
    project,
    metadata: { bbox: [-81, 38, -81, 38], countyNames: ["Kanawha"] },
    results: [{
      name: "Section 408 - USACE",
      status: "YES",
      districts: [{ name: "Huntington", matches: [{ name: "Land Parcel Area", features: [{}] }], errors: [] }]
    }]
  });
  h.context.createNepaProjectFolder = () => ({ id: "folder-1", url: "folder-url", name: "S1" });
  h.context.createSection408SlidesMap = () => {
    section408Called++;
    return { id: "s408-map-id", url: "s408-map-url", warnings: [] };
  };
  h.context.createNepaGoogleDoc = () => ({ id: "doc-id", url: "doc-url" });
  h.context.exportNepaFileAsPdf = (file) => {
    pdfSources.push(file.id);
    return { id: "pdf-" + file.id };
  };

  const outputs = [];
  const out = h.context.runNepaScreening({
    projectGeoJson: {
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [-81, 38] } }]
    },
    projectName: "Test Project",
    stateProjectNumber: "S1",
    onOutput: (kind, file) => outputs.push({ kind, id: file.id })
  });

  assert.equal(section408Called, 1);
  assert.equal(out.section408Map.id, "s408-map-id");
  assert.equal(out.report.id, "doc-id");
  assert.deepEqual(pdfSources, ["doc-id", "s408-map-id"]);
  assert.ok(outputs.some((o) => o.kind === "section408Map" && o.id === "s408-map-id"));
  assert.ok(outputs.some((o) => o.kind === "reportPdf" && o.id === "pdf-doc-id"));
  assert.ok(outputs.some((o) => o.kind === "section408MapPdf" && o.id === "pdf-s408-map-id"));
});

test("createSection408SlidesMap layers MapServer PNG exports beneath all FeatureServer vectors", async () => {
  const drawEvents = [];
  const h = createMapHarness({
    murMetadata: {
      layers: [
        { id: 8, name: "CAESAR_CREEK_408_POINT", geometryType: "esriGeometryPoint" },
        { id: 9, name: "TAPPAN_LAKE_408", geometryType: "esriGeometryPolyline" }
      ]
    },
    layerResponses: (url) => {
      if (url.includes("Floodwall%20and%20Levee%20Buffers/FeatureServer/0")) {
        return {
          body: {
            objectIdFieldName: "OBJECTID",
            features: [{
              attributes: { OBJECTID: 10 },
              geometry: { rings: [[[-81.06, 38.44], [-81.04, 38.44], [-81.04, 38.46], [-81.06, 38.46], [-81.06, 38.44]]] }
            }]
          }
        };
      }
      if (url.includes("Public_408_Map_Viewer_WFL1/FeatureServer/0")) {
        return {
          body: {
            objectIdFieldName: "OBJECTID",
            features: [{ attributes: { OBJECTID: 11 }, geometry: { paths: [[[-81.07, 38.44], [-81.03, 38.45]]] } }]
          }
        };
      }
      if (url.includes("Public_408_Map_Viewer_WFL1/FeatureServer/1")) {
        return {
          body: {
            objectIdFieldName: "OBJECTID",
            features: [{ attributes: { OBJECTID: 1 }, geometry: { paths: [[[-81.08, 38.44], [-81.02, 38.46]]] } }]
          }
        };
      }
      if (url.includes("MUR_Project_Locations/FeatureServer/8")) {
        return {
          body: {
            objectIdFieldName: "OBJECTID",
            features: [{ attributes: { OBJECTID: 2 }, geometry: { x: -81.05, y: 38.45 } }]
          }
        };
      }
      if (
        url.includes("REMIS/cwldm/FeatureServer/4") ||
        url.includes("NLD/Public/MapServer") ||
        url.includes("CPN/Corps_Project_Notebook/FeatureServer") ||
        url.includes("National_Inventory_of_Dams_Public_Service/FeatureServer/0")
      ) {
        return { body: { objectIdFieldName: "OBJECTID", features: [{ attributes: { OBJECTID: 3 } }] } };
      }
      return { body: { objectIdFieldName: "OBJECTID", features: [] } };
    }
  });

  const baseSlide = h.context.SlidesApp.openById().appendSlide();
  const origInsertImage = baseSlide.insertImage.bind(baseSlide);
  const origInsertLine = baseSlide.insertLine.bind(baseSlide);
  const origInsertShape = baseSlide.insertShape.bind(baseSlide);
  baseSlide.insertImage = (blob, ...rest) => {
    drawEvents.push("img:" + (blob && blob.sourceTag ? blob.sourceTag : (blob && blob.getName ? blob.getName() : "other")));
    return origInsertImage(blob, ...rest);
  };
  baseSlide.insertLine = (...args) => {
    const rec = { kind: "line", color: "" };
    drawEvents.push(rec);
    const l = origInsertLine(...args);
    const origFill = l.getLineFill();
    l.getLineFill = () => ({ setSolidFill(c) { rec.color = c; origFill.setSolidFill(c); } });
    return l;
  };
  baseSlide.insertShape = (...args) => {
    const rec = { kind: "shape", color: "" };
    drawEvents.push(rec);
    const s = origInsertShape(...args);
    const origFill = s.getFill();
    s.getFill = () => ({
      setTransparent() { origFill.setTransparent(); },
      setSolidFill(c, a) { rec.color = c; origFill.setSolidFill(c, a); }
    });
    return s;
  };

  h.context.addNepaMapFooter = () => {};
  h.context.addMapLegend = () => {};
  h.context.drawMapViewportFrame = () => {};
  h.context.drawMapScaleStrip = () => {};
  function tagExportResponse(url, payload, resItem) {
    if (String(url).split("?")[0].endsWith("/export")) {
      const tag = `${url}?layers=${payload && payload.layers || ""}`;
      const origBlob = resItem.getBlob();
      return {
        getResponseCode: resItem.getResponseCode,
        getContentText: resItem.getContentText,
        getBlob: () => Object.assign(origBlob, { sourceTag: tag })
      };
    }
    return resItem;
  }
  const origFetch = h.context.UrlFetchApp.fetch;
  h.context.UrlFetchApp.fetch = (url, req = {}) => tagExportResponse(url, req.payload, origFetch(url, req));
  const origFetchAll = h.context.UrlFetchApp.fetchAll;
  h.context.UrlFetchApp.fetchAll = (batch) => {
    const res = origFetchAll(batch);
    return batch.map((req, idx) => tagExportResponse(req.url, req.payload, res[idx]));
  };

  await h.context.createSection408SlidesMap({
    projectName: "Section 408 ZOrder",
    project: {
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [-81.05, 38.45] } }]
    },
    metadata: { bbox: [-81.06, 38.44, -81.04, 38.46], countyNames: ["Kanawha"] },
    results: [{ name: "Section 408 - USACE", status: "NO", districts: [{ name: "Huntington", matches: [], errors: [] }] }]
  }, "out-folder");

  const aerialPngIdx = drawEvents.findIndex((e) => typeof e === "string" && e.includes("World_Imagery/MapServer"));
  const parcelPngIdx = drawEvents.findIndex((e) => typeof e === "string" && e.includes("REMIS/cwldm/MapServer"));
  const nldLinePngIdx = drawEvents.findIndex((e) => typeof e === "string" && e.includes("NLD/Public/MapServer") && e.includes("layers=show:10"));
  const nidPointPngIdx = drawEvents.findIndex((e) => typeof e === "string" && e.includes("National_Inventory_of_Dams_Public_Service/MapServer"));
  const lastMapServerPngIdx = drawEvents.reduce((max, e, idx) => (typeof e === "string" && e.startsWith("img:https://") ? idx : max), -1);
  const lrhBufferDrawIdx = drawEvents.findIndex((e) =>
    e === "img:nepa-polygon-pattern.png" || e === "img:nepa-polygon-fill.png" || (e && e.kind === "line" && e.color === "#FF6D00")
  );
  const envEnhLineIdx = drawEvents.findIndex((e) => e && e.kind === "line" && e.color === "#00FFCC");
  const sec10LineIdx = drawEvents.findIndex((e) => e && e.kind === "line" && e.color === "#00BFFF");
  const murPointIdx = drawEvents.findIndex((e) => e && e.kind === "shape" && e.color === "#18FFFF");
  assert.equal(aerialPngIdx, 0);
  assert.ok(parcelPngIdx > aerialPngIdx);
  assert.ok(nldLinePngIdx > parcelPngIdx);
  assert.ok(nidPointPngIdx > nldLinePngIdx);
  assert.ok(lrhBufferDrawIdx > lastMapServerPngIdx);
  assert.ok(envEnhLineIdx > lrhBufferDrawIdx && sec10LineIdx > envEnhLineIdx);
  assert.ok(murPointIdx > sec10LineIdx);
});

test("createSection408SlidesMap lowers export DPI when extent exceeds NLD layer minScale", async () => {
  const h = createMapHarness({
    layerResponses: (url) => {
      if (url.includes("NLD/Public/MapServer")) {
        return { body: { objectIdFieldName: "OBJECTID", features: [{ attributes: { OBJECTID: 1 } }] } };
      }
      return { body: { objectIdFieldName: "OBJECTID", features: [] } };
    }
  });

  await h.context.createSection408SlidesMap({
    projectName: "Wide Corridor",
    project: {
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates: [[-82.6, 37.3], [-78.2, 40.3]] }
      }]
    },
    metadata: { bbox: [-82.6, 37.3, -78.2, 40.3], countyNames: ["Kanawha"] },
    results: [{ name: "Section 408 - USACE", status: "NO", districts: [{ name: "Huntington", matches: [], errors: [] }] }]
  }, "out-folder");

  const nldFloodwallExport = h.requests.find((r) =>
    r.url.includes("NLD/Public/MapServer/export") && r.payload.layers === "show:12"
  );
  const nldAlignmentExport = h.requests.find((r) =>
    r.url.includes("NLD/Public/MapServer/export") && r.payload.layers === "show:7"
  );
  assert.ok(nldFloodwallExport);
  assert.ok(nldAlignmentExport);
  assert.ok(Number(nldFloodwallExport.payload.dpi) < 180, `Expected DPI < 180, got ${nldFloodwallExport.payload.dpi}`);
  assert.equal(nldAlignmentExport.payload.dpi, "180");
});

test("prefetchMapImageBatch_ excludes USACE /server/ MapServer exports from fetchAll and fails over to district proxy on 503", () => {
  const h = createMapHarness();
  const fetchAllBatches = [];
  const fetchCalls = [];
  const sleeps = [];
  h.context.Utilities = Object.assign({}, h.context.Utilities, { sleep: (ms) => sleeps.push(ms) });

  const pngBlob = (name) => ({
    getResponseCode: () => 200,
    getContentText: () => "",
    getBlob: () => ({
      getContentType: () => "image/png",
      getName: () => name,
      setName() { return this; }
    })
  });

  h.context.UrlFetchApp = {
    fetch(url, req = {}) {
      fetchCalls.push({ url, req });
      if (url === h.context.NEPA_USACE_SERVER_INFO_URL_) {
        return {
          getResponseCode: () => 200,
          getAllHeaders: () => ({ "Set-Cookie": "session=map123; Path=/" }),
          getContentText: () => JSON.stringify({ currentVersion: 11.1 })
        };
      }
      if (url.startsWith("https://geospatial.sec.usace.army.mil/server/")) {
        return { getResponseCode: () => 503, getContentText: () => "<html>503</html>" };
      }
      if (url.startsWith("https://lrp.maps.arcgis.com/sharing/proxy?")) {
        return pngBlob("proxy-parcel.png");
      }
      return { getResponseCode: () => 500, getContentText: () => "Unexpected: " + url };
    },
    fetchAll(batch) {
      fetchAllBatches.push(batch);
      return batch.map(() => pngBlob("parallel.png"));
    }
  };

  const results = h.context.prefetchMapImageBatch_([
    {
      kind: "arcgisExport",
      key: "aerial",
      serviceUrl: "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer",
      params: { bbox: "-80,40,-79,41", f: "image" }
    },
    {
      kind: "arcgisExport",
      key: "parcel",
      serviceUrl: "https://geospatial.sec.usace.army.mil/server/rest/services/REMIS/cwldm/MapServer",
      districtHint: ["Pittsburgh"],
      params: { bbox: "-80,40,-79,41", layers: "show:4", f: "image" }
    },
    {
      kind: "arcgisExport",
      key: "cpn",
      serviceUrl: "https://geospatial.sec.usace.army.mil/server/rest/services/CPN/Corps_Project_Notebook/MapServer",
      districtHint: ["Pittsburgh"],
      params: { bbox: "-80,40,-79,41", layers: "show:1", f: "image" }
    }
  ]);

  assert.equal(fetchAllBatches.length, 1);
  assert.equal(fetchAllBatches[0].length, 1);
  assert.ok(!fetchAllBatches[0][0].url.includes("geospatial.sec.usace.army.mil/server/"));
  assert.ok(!results.aerial.error && results.aerial.response.getResponseCode() === 200);
  assert.ok(!results.parcel.error && results.parcel.response.getResponseCode() === 200);
  assert.ok(!results.cpn.error && results.cpn.response.getResponseCode() === 200);
  assert.ok(sleeps.includes(400));
  assert.ok(fetchCalls.some((c) => c.url.startsWith("https://lrp.maps.arcgis.com/sharing/proxy?")));
});

test("skips Section 408 map creation for unmapped districts while mapping only supported districts", () => {
  const h = createMapHarness();
  const makeAnalysis = (districts) => ({
    results: [{ name: "Section 408 - USACE", status: districts.some((d) => d.hasMappingProtocol === false) ? "NO MAPPING PROTOCOL" : "NO", districts }]
  });

  assert.equal(h.context.shouldCreateSection408Map(makeAnalysis([
    { name: "Baltimore", hasMappingProtocol: false, matches: [], errors: [] }
  ])), false);

  assert.deepEqual(Array.from(h.context.getSection408MapDistricts_(makeAnalysis([
    { name: "Huntington", hasMappingProtocol: true, matches: [], errors: [] },
    { name: "Baltimore", hasMappingProtocol: false, matches: [], errors: [] }
  ]))), ["Huntington"]);
});

test("shares generated folders, Doc reports, Slides maps, and PDFs for viewing across wv.gov", () => {
  const h = createMapHarness();
  const drivePermCalls = [];
  const driveAppSharings = [];

  h.context.Drive = {
    Permissions: {
      create(resource, fileId, opts) {
        drivePermCalls.push({ resource, fileId, opts });
      }
    }
  };
  const subfoldersByParent = new Map();
  function makeFolder(id, parentId) {
    return {
      getId: () => id,
      getUrl: () => "https://drive.google.com/drive/folders/" + id,
      getFoldersByName: (name) => {
        const children = (subfoldersByParent.get(id) || []).filter((f) => f._name === name);
        let idx = 0;
        return {
          hasNext: () => idx < children.length,
          next: () => children[idx++]
        };
      },
      createFolder: (name) => {
        const child = makeFolder("folder-" + name, id);
        child._name = name;
        if (!subfoldersByParent.has(id)) subfoldersByParent.set(id, []);
        subfoldersByParent.get(id).push(child);
        return child;
      },
      createFile: (blob) => ({
        getId: () => "pdf-id-1",
        getUrl: () => "https://drive.google.com/file/d/pdf-id-1/view",
        getName: () => blob.getName()
      }),
      setSharing: (access, perm) => driveAppSharings.push({ id, parentId, access, perm })
    };
  }
  h.context.DriveApp.getFolderById = (id) => makeFolder(id, null);
  h.context.DriveApp.Access = { DOMAIN_WITH_LINK: "DOMAIN_WITH_LINK" };
  h.context.DriveApp.Permission = { VIEW: "VIEW" };

  // 1. Folder sharing via createNepaProjectFolder (creates 20-Kanawha county subfolder + S320-1 inside it)
  const folder = h.context.createNepaProjectFolder("S320-1", "parent-1");
  assert.equal(folder.id, "folder-S320-1");
  assert.equal(folder.countyFolderName, "20-Kanawha");
  assert.equal((subfoldersByParent.get("folder-20-Kanawha") || []).length, 1);

  // 2. PDF export sharing via exportNepaFileAsPdf
  const origGetFileById = h.context.DriveApp.getFileById;
  h.context.DriveApp.getFileById = (id) => {
    const base = origGetFileById(id);
    return Object.assign({}, base, {
      getAs: () => ({
        name: "Report.pdf",
        getName: () => "Report.pdf",
        setName(n) { this.name = n; },
        getBytes: () => [1, 2, 3]
      })
    });
  };
  const pdf = h.context.exportNepaFileAsPdf({ id: "doc-1", name: "Report" }, "folder-S320-1");
  assert.equal(pdf.id, "pdf-id-1");

  assert.equal(drivePermCalls.length, 3);
  assert.deepEqual(
    drivePermCalls.map((c) => [c.fileId, c.resource.type, c.resource.role, c.resource.domain, c.opts.sendNotificationEmail]),
    [
      ["folder-20-Kanawha", "domain", "reader", "wv.gov", false],
      ["folder-S320-1", "domain", "reader", "wv.gov", false],
      ["pdf-id-1", "domain", "reader", "wv.gov", false]
    ]
  );

  // 3. Reuses existing 20-Kanawha folder and falls back to DriveApp DOMAIN_WITH_LINK + VIEW when Drive advanced service is unavailable
  delete h.context.Drive;
  h.context.createNepaProjectFolder("S320-2", "parent-1");
  assert.equal(driveAppSharings.length, 1);
  assert.deepEqual(driveAppSharings[0], {
    id: "folder-S320-2",
    parentId: "folder-20-Kanawha",
    access: "DOMAIN_WITH_LINK",
    perm: "VIEW"
  });
});



