const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const loggerMessages = [];
const context = vm.createContext({
  Logger: { log(message) { loggerMessages.push(String(message)); } },
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: () => ""
    })
  },
  NEPA_CONFIG: undefined,
  XmlService: { ContentTypes: { ELEMENT: 1, TEXT: 2, CDATA: 3 } }
});

for (const file of [
  "UrlFetch.gs",
  "z.turf.gs",
  "z.jsts.gs",
  "z.proj4.gs",
  "Layers.gs",
  "Main.gs",
  "y.togeojson.gs",
  "y.Boundary.gs",
  "Screening.gs",
  "Map.gs",
  "Report.gs",
  "pretty_408.gs"
]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
}

const KML_NS = "http://www.opengis.net/kml/2.2";
const GX_NS = "http://www.google.com/kml/ext/2.2";

function xmlElement(name, text = "", children = [], namespace = KML_NS, attributes = {}) {
  return {
    getName: () => name,
    getText: () => text,
    getNamespace: () => ({ getURI: () => namespace }),
    getChildren: () => children,
    getAttribute: (attributeName) =>
      Object.prototype.hasOwnProperty.call(attributes, attributeName)
        ? { getValue: () => attributes[attributeName] }
        : null
  };
}

function setKmlDocument(root) {
  context.XmlService = {
    ContentTypes: { ELEMENT: 1, TEXT: 2, CDATA: 3 },
    parse: () => ({ getRootElement: () => root })
  };
}

test("central layer registry supplies Section 408 screening layers", () => {
  assert.equal(context.NEPA_CONFIG.layers, context.NEPA_LAYER_REGISTRY.layers);
  assert.equal(context.NEPA_CONFIG.detailFields, context.NEPA_LAYER_REGISTRY.detailFields);
  assert.ok(context.NEPA_LAYER_REGISTRY.layers.some((l) => l.name === "USACE_Districts"));
  assert.ok(context.NEPA_LAYER_REGISTRY.layers.some((l) => l.name === "County"));
  assert.ok(context.NEPA_LAYER_REGISTRY.layers.some((l) => l.name === "Quarter Quad"));
  assert.ok(context.NEPA_LAYER_REGISTRY.section408);
});

test("normalizes doubled REST path separators without damaging HTTPS", () => {
  assert.equal(
    context.normalizeArcGisLayerUrl("https://example.org/arcgis/rest/services/x/MapServer//2/"),
    "https://example.org/arcgis/rest/services/x/MapServer/2"
  );
});

test("records and logs an unavailable screening layer with its expected location", () => {
  const layer = {
    name: "Missing source layer",
    longName: "NEPA\\screening\\unmapped\\Missing source layer",
    source: ""
  };
  const result = context.runScreeningLayer(layer, { features: [] }, {});

  assert.equal(result.status, "ERROR");
  assert.match(result.error, /No data source is configured/);
  assert.equal(
    result.expectedLocation,
    'long name "NEPA\\screening\\unmapped\\Missing source layer"; data source "not configured"'
  );
  assert.ok(loggerMessages.some((message) =>
    message.includes("Missing source layer") && message.includes(result.expectedLocation)
  ));
});

test("map warnings include the expected source location", () => {
  const warning = context.mapWarning({
    name: "Remote map layer",
    longName: "NEPA\\screening\\Remote map layer",
    source: "https://example.org/MapServer/0"
  }, "Service unavailable");

  assert.equal(warning.status, "WARNING");
  assert.match(warning.expectedLocation, /https:\/\/example\.org\/MapServer\/0/);
});

test("caps native marker dimensions at one-eighth inch and preserves rotation and anchors", () => {
  const hadSlidesApp = Object.prototype.hasOwnProperty.call(context, "SlidesApp");
  const originalSlidesApp = context.SlidesApp;
  const shapes = [];
  context.SlidesApp = {
    ShapeType: { TRIANGLE: "TRIANGLE", ELLIPSE: "ELLIPSE" }
  };
  const slide = {
    insertShape(type, left, top, width, height) {
      const shape = {
        type, left, top, width, height,
        setRotation(value) { this.rotation = value; },
        getFill() {
          return { setSolidFill(color, alpha) { shape.fill = { color, alpha }; } };
        },
        getBorder() {
          return {
            getLineFill() {
              return { setSolidFill(color) { shape.outlineColor = color; } };
            },
            setWeight(value) { shape.outlineWidth = value; }
          };
        }
      };
      shapes.push(shape);
      return shape;
    }
  };

  try {
    assert.equal(context.drawMapMarker(slide, { x: 20, y: 30 }, {
      shape: "TRIANGLE",
      color: "#704489",
      outlineColor: "#704489",
      outlineWidth: 0.4,
      rotation: 90,
      anchorX: 0.5,
      anchorY: 0.5
    }, 10, 100, 100), true);
    assert.equal(shapes[0].type, "TRIANGLE");
    assert.equal(shapes[0].width, 9);
    assert.equal(shapes[0].height, 9);
    assert.equal(shapes[0].left, context.pageContentX(15.5));
    assert.equal(shapes[0].top, context.pageContentY(25.5));
    assert.deepEqual(shapes[0].fill, { color: "#704489", alpha: undefined });
    assert.equal(shapes[0].outlineColor, "#704489");
    assert.equal(shapes[0].outlineWidth, 0.4);
    assert.equal(shapes[0].rotation, 90);
    assert.equal(context.drawMapMarker(slide, { x: 99, y: 50 }, {
      shape: "TRIANGLE",
      color: "#704489",
      anchorX: 0,
      anchorY: 0
    }, 10, 100, 100), true);
    assert.equal(shapes.length, 2);
    assert.ok(shapes[1].left + shapes[1].width <= context.pageContentX(100));
  } finally {
    if (hadSlidesApp) context.SlidesApp = originalSlidesApp;
    else delete context.SlidesApp;
  }
});

test("renders native polygon fills, dot patterns, and boundaries", () => {
  const lineColors = [];
  const lineWeights = [];
  const markerColors = [];
  const markerOutlineColors = [];
  const markerOutlineWidths = [];
  const hadSlidesApp = Object.prototype.hasOwnProperty.call(context, "SlidesApp");
  const originalSlidesApp = context.SlidesApp;
  context.SlidesApp = {
    LineCategory: { STRAIGHT: "STRAIGHT" },
    ShapeType: { ELLIPSE: "ELLIPSE" }
  };
  const slide = {
    insertShape() {
      return {
        getFill: () => ({ setSolidFill(color) { markerColors.push(color); } }),
        getBorder: () => ({
          getLineFill: () => ({
            setSolidFill(color) { markerOutlineColors.push(color); }
          }),
          setWeight(weight) { markerOutlineWidths.push(weight); }
        })
      };
    },
    insertLine() {
      return {
        getLineFill: () => ({ setSolidFill(color) { lineColors.push(color); } }),
        setWeight(weight) { lineWeights.push(weight); }
      };
    }
  };
  try {
    const drawn = { segments: 0, reachedLimit: false };
    context.drawGeoJsonGeometry(slide, {
      type: "Polygon",
      coordinates: [[[2, 2], [8, 2], [8, 8], [2, 8], [2, 2]]]
    }, [0, 0, 10, 10], 100, 100, {
      polygon: {
        fillColor: "#FF7100",
        fillAlpha: 100,
        outlineColor: "#000000",
        outlineWidth: 1.5
      }
    }, drawn);
    assert.ok(drawn.fillSegments > 0);
    assert.ok(drawn.segments > drawn.fillSegments);
    assert.ok(lineColors.some((color) => color !== "#FF7100"));
    assert.ok(lineWeights.includes(1.5));

    const dotStyle = {
      polygon: {
        fillAlpha: 0,
        outlineColor: "#730000",
        outlineWidth: 0.8,
        dotPattern: { spacing: 18, size: 1.5, color: "#730000" }
      }
    };
    assert.equal(context.mapLegendSymbolForStyle(dotStyle).kind, "polygon-dot");
    context.drawGeoJsonGeometry(slide, {
      type: "Polygon",
      coordinates: [[[2, 2], [8, 2], [8, 8], [2, 8], [2, 2]]]
    }, [0, 0, 10, 10], 100, 100, dotStyle, drawn);
    assert.ok(markerColors.length > 0);
    assert.ok(markerColors.every((color) => color === "#730000"));
    assert.ok(markerOutlineColors.every((color) => color === "#730000"));
    assert.ok(markerOutlineWidths.every((weight) => weight === 0.4));
    assert.ok(lineColors.includes("#730000"));
    assert.ok(lineWeights.includes(0.8));
  } finally {
    if (hadSlidesApp) context.SlidesApp = originalSlidesApp;
    else delete context.SlidesApp;
  }
});

test("sends custom dynamic-layer renderers with MapServer image exports", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  const hadSlidesApp = Object.prototype.hasOwnProperty.call(context, "SlidesApp");
  const originalSlidesApp = context.SlidesApp;
  const requests = [];
  context.UrlFetchApp = {
    fetch(url, options) {
      requests.push({ url, options });
      return {
        getResponseCode: () => 200,
        getBlob: () => ({
          getContentType: () => "image/png",
          setName() {}
        })
      };
    }
  };
  context.SlidesApp = {};

  try {
    context.insertArcGisMapImage({
      insertImage: () => ({
        setLeft() { return this; },
        setTop() { return this; },
        setWidth() { return this; },
        setHeight() { return this; }
      })
    }, "https://example.test/MapServer", 1, [0, 0, 1, 1], true, 0, 0, 100, 100, [{
      id: 1,
      source: { type: "mapLayer", mapLayerId: 1 },
      drawingInfo: { renderer: { type: "simple", symbol: { type: "esriSFS" } } }
    }]);
    assert.equal(requests[0].url, "https://example.test/MapServer/export");
    assert.equal(requests[0].options.method, "post");
    assert.equal(requests[0].options.payload.layers, "show:1");
    assert.deepEqual(JSON.parse(requests[0].options.payload.dynamicLayers), [{
      id: 1,
      source: { type: "mapLayer", mapLayerId: 1 },
      drawingInfo: { renderer: { type: "simple", symbol: { type: "esriSFS" } } }
    }]);

    context.insertArcGisMapImage({
      insertImage: () => ({
        setLeft() { return this; },
        setTop() { return this; },
        setWidth() { return this; },
        setHeight() { return this; }
      })
    }, "https://example.test/MapServer", null, [1, 2, 3, 4], true, 0, 0, 100, 100,
    null, "hide:35,36,37");
    assert.equal(requests[1].url, "https://example.test/MapServer/export");
    assert.equal(requests[1].options.method, "post");
    assert.equal(requests[1].options.payload.bbox, "1,2,3,4");
    assert.equal(requests[1].options.payload.bboxSR, "4326");
    assert.equal(requests[1].options.payload.imageSR, "3857");
    assert.equal(requests[1].options.payload.format, "png32");
    assert.equal(requests[1].options.payload.dpi, "180");
    assert.equal(requests[1].options.payload.transparent, "true");
    assert.equal(requests[1].options.payload.layers, "hide:35,36,37");
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
    if (hadSlidesApp) context.SlidesApp = originalSlidesApp;
    else delete context.SlidesApp;
  }
});

test("retries MapServer image exports with GET after POST failure", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  const requests = [];
  let insertedImage = false;
  context.UrlFetchApp = {
    fetch(url, options) {
      requests.push({ url, options });
      if (options.method === "post") {
        return {
          getResponseCode: () => 405,
          getContentText: () => "POST method is unavailable"
        };
      }
      return {
        getResponseCode: () => 200,
        getBlob: () => ({
          getContentType: () => "image/png",
          setName() {}
        })
      };
    }
  };
  const slide = {
    insertImage() {
      insertedImage = true;
      return {
        setLeft() { return this; },
        setTop() { return this; },
        setWidth() { return this; },
        setHeight() { return this; }
      };
    }
  };

  try {
    context.insertArcGisMapImage(
      slide, "https://example.test/MapServer", 2, [0, 0, 1, 1],
      true, 0, 0, 100, 100
    );
    assert.deepEqual(requests.map((request) => request.options.method), ["post", "get"]);
    assert.equal(requests[0].url, "https://example.test/MapServer/export");
    assert.match(requests[1].url, /layers=show%3A2/);
    assert.equal(insertedImage, true);
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("requests ArcGIS layer metadata with POST", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  let request;
  context.UrlFetchApp = {
    fetch(url, options) {
      request = { url, options };
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ id: 1, geometryType: "esriGeometryPolygon" })
      };
    }
  };
  try {
    assert.equal(context.fetchArcGisMapLayerInfo("https://example.test/MapServer/1").id, 1);
    assert.equal(request.url, "https://example.test/MapServer/1");
    assert.equal(request.options.method, "post");
    assert.equal(request.options.payload.f, "json");
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("retries failed ArcGIS POST requests as GET and logs both methods", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  const requests = [];
  context.UrlFetchApp = {
    fetch(url, options) {
      requests.push({ url, options });
      if (options.method === "post") {
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ error: { message: "POST is unavailable" } })
        };
      }
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ features: [] })
      };
    }
  };
  try {
    const response = context.fetchArcGisRestResponse(
      "https://example.test/FeatureServer/0/query",
      { where: "name = 'A B'", f: "json" },
      "json"
    );
    assert.deepEqual(requests.map((request) => request.options.method), ["post", "get"]);
    assert.equal(requests[0].url, "https://example.test/FeatureServer/0/query");
    assert.match(requests[1].url, /where=name%20%3D%20'A%20B'/);
    assert.deepEqual(JSON.parse(response.getContentText()), { features: [] });
    assert.ok(loggerMessages.some((message) =>
      message.includes("ArcGIS POST request failed") && message.includes("retrying with GET")
    ));
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("tries GET first for NHD Mussel Streams and Airport Footprints queries", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  const urls = [
    "https://services.wvgis.wvu.edu/ArcGIS/rest/services/Inland_Waters/Mussel_Streams_NHD/MapServer/1/query",
    "https://geopub.epa.gov/arcgis/rest/services/NEPAssist/Transportation/MapServer/1/query"
  ];
  try {
    for (const url of urls) {
      const requests = [];
      context.UrlFetchApp = {
        fetch(requestUrl, options) {
          requests.push({ requestUrl, options });
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify({ features: [] })
          };
        }
      };

      context.fetchArcGisRestResponse(url, { where: "1=1", f: "json" }, "json");
      assert.deepEqual(requests.map((request) => request.options.method), ["get"]);
      assert.equal(requests[0].requestUrl, url + "?where=1%3D1&f=json");
    }
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("falls back to POST when a GET-preferred ArcGIS query fails", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  const requests = [];
  const url = "https://geopub.epa.gov/arcgis/rest/services/NEPAssist/Transportation/MapServer/1/query";
  context.UrlFetchApp = {
    fetch(requestUrl, options) {
      requests.push({ requestUrl, options });
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify(options.method === "get"
          ? { error: { message: "GET unavailable" } }
          : { features: [] })
      };
    }
  };
  try {
    const response = context.fetchArcGisRestResponse(url, { where: "1=1", f: "json" }, "json");
    assert.deepEqual(requests.map((request) => request.options.method), ["get", "post"]);
    assert.equal(requests[1].requestUrl, url);
    assert.deepEqual(
      Object.keys(requests[1].options.payload).sort(),
      ["f", "where"]
    );
    assert.equal(JSON.parse(response.getContentText()).features.length, 0);
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("logs successful ArcGIS queries with their result counts", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  const logStart = loggerMessages.length;
  context.UrlFetchApp = {
    fetch() {
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ features: [{ attributes: { id: 1 } }] })
      };
    }
  };
  try {
    context.fetchArcGisRestResponse(
      "https://example.test/FeatureServer/0/query",
      { where: "StreamGroup = '1'", f: "json" },
      "json"
    );
    assert.ok(loggerMessages.slice(logStart).some((message) =>
      message.includes("ArcGIS POST query succeeded") &&
      message.includes("1 feature(s) returned")
    ));
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("retries an ArcGIS service execution timeout with GET", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  const methods = [];
  context.UrlFetchApp = {
    fetch(_url, options) {
      methods.push(options.method);
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify(options.method === "post"
          ? { error: { message: "Error handling service request: Wait timeout for the request exceeded." } }
          : { features: [] })
      };
    }
  };
  try {
    const response = context.fetchArcGisRestResponse(
      "https://example.test/MapServer/1/query",
      { where: "1=1", f: "json" },
      "json"
    );
    assert.equal(JSON.parse(response.getContentText()).features.length, 0);
    assert.deepEqual(methods, ["post", "get"]);
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("requests configured screening attributes plus OBJECTID without geometry", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  let request;
  context.UrlFetchApp = {
    fetch(url, options) {
      request = { url, options };
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ features: [] })
      };
    }
  };
  try {
    context.queryLayerAgainstProject({
      name: "USACE_Districts",
      source: "https://example.test/MapServer/1",
      fields: ["district", "symbol"]
    }, {
      features: [{
        geometry: {
          type: "Polygon",
          coordinates: [[[-81, 38], [-80, 38], [-80, 39], [-81, 39], [-81, 38]]]
        }
      }]
    });
    assert.equal(request.options.payload.outFields, "district,symbol,OBJECTID");
    assert.equal(request.options.payload.returnGeometry, "false");
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("clips vector segments to the map viewport", () => {
  const clipped = context.clipMapSegment(
    { x: -5, y: 5 },
    { x: 15, y: 5 },
    10,
    10
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(clipped)),
    [{ x: 0, y: 5 }, { x: 10, y: 5 }]
  );
  assert.equal(
    context.clipMapSegment({ x: -5, y: -5 }, { x: -1, y: -1 }, 10, 10),
    null
  );
});

test("uses fill, outline, line, and point symbols that match map geometry", () => {
  const polygonOutline = context.mapLegendSymbolForGeometry("Polygon", "#123456", null);
  const polygonFill = context.mapLegendSymbolForGeometry("Polygon", "#123456", {
    type: "esriSFS",
    style: "esriSFSSolid",
    color: [12, 34, 56, 255],
    outline: { color: [1, 2, 3, 255], width: 1.5 }
  });
  const transparentPolygon = context.mapLegendSymbolForGeometry("Polygon", "#123456", {
    type: "esriSFS",
    style: "esriSFSNull",
    color: [12, 34, 56, 255],
    outline: { color: [1, 2, 3, 255], width: 1.5 }
  });
  const line = context.mapLegendSymbolForGeometry("MultiLineString", "#123456", {
    type: "esriSLS",
    color: [10, 20, 30, 255],
    width: 2
  });
  const point = context.mapLegendSymbolForGeometry("Point", "#123456", null);

  assert.equal(polygonOutline.kind, "polygon-outline");
  assert.equal(polygonFill.kind, "polygon-filled");
  assert.equal(polygonFill.color, "#0C2238");
  assert.equal(transparentPolygon.kind, "polygon-outline");
  assert.equal(transparentPolygon.color, "#010203");
  assert.deepEqual(JSON.parse(JSON.stringify(line)), {
    kind: "line", color: "#0A141E", weight: 2
  });
  assert.equal(point.kind, "point");
});

test("matches the reference map scale calculation", () => {
  const bbox = [-80.1, 38.9, -79.9, 39.1];
  const proj4Api = context.getMapProj4_();
  const centerLatitude = context.webMercatorYToLat_(
    (context.latToWebMercatorY_(bbox[1]) + context.latToWebMercatorY_(bbox[3])) / 2
  );
  const west = proj4Api("EPSG:4326", "EPSG:26917", [bbox[0], centerLatitude]);
  const east = proj4Api("EPSG:4326", "EPSG:26917", [bbox[2], centerLatitude]);
  const expected = Math.hypot(east[0] - west[0], east[1] - west[1]) / 7.5;
  assert.ok(Math.abs(context.calculateMapScaleMetersPerInch(bbox, 7.5) - expected) < 1e-10);
});

test("keeps point legend markers circular and centers labels beside them", () => {
  const hadSlidesApp = Object.prototype.hasOwnProperty.call(context, "SlidesApp");
  const originalSlidesApp = context.SlidesApp;
  const shapes = [];
  const textBoxes = [];
  const styleStub = {
    setFontFamily() { return this; },
    setFontSize() { return this; }
  };
  const slide = {
    insertShape(type, left, top, width, height) {
      shapes.push({ type, left, top, width, height });
      return {
        getFill: () => ({ setSolidFill() {}, setTransparent() {} }),
        getBorder: () => ({
          getLineFill: () => ({ setSolidFill() {} }),
          setWeight() {}
        })
      };
    },
    insertTextBox(text, left, top, width, height) {
      const box = { text, left, top, width, height, alignment: null };
      textBoxes.push(box);
      return {
        getFill: () => ({ setTransparent() {} }),
        setContentAlignment(alignment) { box.alignment = alignment; },
        getText: () => ({ getTextStyle: () => styleStub })
      };
    }
  };
  context.SlidesApp = {
    ShapeType: { RECTANGLE: "RECTANGLE", ELLIPSE: "ELLIPSE" },
    ContentAlignment: { MIDDLE: "MIDDLE" }
  };

  try {
    context.addMapLegend(slide, [{
      label: "Project Area",
      symbol: { kind: "polygon-outline", color: "#800080", outlineColor: "#800080", weight: 1.4 }
    }, {
      label: "Point layer",
      symbol: { kind: "point", color: "#123456", outlineColor: "#FFFFFF", weight: 0.5 }
    }], 540, 622.8);
    const marker = shapes.find((shape) => shape.type === "ELLIPSE");
    const legendPanel = shapes[0];
    const label = textBoxes.find((box) => box.text === "Point layer");
    assert.equal(legendPanel.height, 18);
    assert.deepEqual(textBoxes.map((box) => box.text), ["Project Area", "Point layer"]);
    assert.equal(marker.width, marker.height);
    assert.equal(marker.top + marker.height / 2, label.top + label.height / 2);
    assert.equal(label.alignment, "MIDDLE");
  } finally {
    if (hadSlidesApp) context.SlidesApp = originalSlidesApp;
    else delete context.SlidesApp;
  }
});

test("caps point symbols in the map legend at one-eighth inch", () => {
  const shapes = [];
  const slide = {
    insertShape(type, left, top, width, height) {
      const shape = { type, left, top, width, height };
      shapes.push(shape);
      return {
        getFill: () => ({ setSolidFill() {}, setTransparent() {} }),
        getBorder: () => ({
          getLineFill: () => ({ setSolidFill() {} }),
          setWeight() {}
        }),
        setRotation() {}
      };
    },
    insertTextBox() {
      return {
        getFill: () => ({ setTransparent() {} }),
        setContentAlignment() {},
        getText: () => ({
          getTextStyle: () => ({
            setFontFamily() { return this; },
            setFontSize() { return this; }
          })
        })
      };
    }
  };
  const hadSlidesApp = Object.prototype.hasOwnProperty.call(context, "SlidesApp");
  const originalSlidesApp = context.SlidesApp;
  context.SlidesApp = {
    ShapeType: {
      RECTANGLE: "RECTANGLE",
      PENTAGON: "PENTAGON",
      SNIP_2_SAME_RECTANGLE: "SNIP_2_SAME_RECTANGLE"
    },
    ContentAlignment: { MIDDLE: "MIDDLE" }
  };
  try {
    context.addMapLegend(slide, [{
      label: "Oversized point",
      symbol: {
        kind: "point",
        shape: "PENTAGON",
        color: "#123456",
        size: 22.5,
        width: 22.5,
        height: 22.5
      }
    }, {
      label: "Section 408 point",
      symbol: {
        kind: "point",
        shape: "SNIP_2_SAME_RECTANGLE",
        color: "#E600A9",
        width: 6,
        height: 9
      }
    }], 300, 300);
    assert.equal(shapes[1].type, "PENTAGON");
    assert.equal(shapes[1].width, 9);
    assert.equal(shapes[1].height, 9);
    assert.equal(shapes[2].type, "SNIP_2_SAME_RECTANGLE");
    assert.equal(shapes[2].width, 6);
    assert.equal(shapes[2].height, 9);
  } finally {
    if (hadSlidesApp) context.SlidesApp = originalSlidesApp;
    else delete context.SlidesApp;
  }
});

test("returns partial results when Section 408 map and report generation fail", () => {
  const functionNames = [
    "prepareEczBoundary",
    "analyzeNepaProject",
    "createSection408SlidesMap",
    "createNepaGoogleDoc"
  ];
  const originals = {};
  functionNames.forEach((name) => { originals[name] = context[name]; });
  let reportAttempted = false;

  try {
    context.prepareEczBoundary = () => ({
      type: "FeatureCollection",
      features: [],
      boundaryProcessing: { warnings: [], sourceFeatureCount: 0, selectedFeatureCount: 0 }
    });
    context.analyzeNepaProject = (project) => ({
      project,
      results: [{
        name: "Section 408 - USACE",
        status: "NO",
        districts: [{ name: "Huntington", matches: [], errors: [] }]
      }],
      metadata: {}
    });
    context.createSection408SlidesMap = () => { throw new Error("Slides unavailable"); };
    context.createNepaGoogleDoc = (_analysis, outputFolderId) => {
      reportAttempted = true;
      assert.equal(outputFolderId, "test-folder");
      throw new Error("Docs unavailable");
    };

    const result = context.runNepaScreening({
      projectGeoJson: { type: "FeatureCollection", features: [] },
      projectName: "Partial outputs",
      outputFolderId: "test-folder"
    });

    assert.equal(reportAttempted, true);
    assert.equal(result.report, null);
    assert.equal(result.section408Map.url, "");
    assert.ok(result.issues.some((issue) =>
      issue.displayName === "Section 408 Slides map generation" && issue.status === "ERROR"));
    assert.ok(result.issues.some((issue) =>
      issue.displayName === "Google Docs report generation" && issue.status === "ERROR"));
  } finally {
    functionNames.forEach((name) => { context[name] = originals[name]; });
  }
});

test("screens prepared web GeoJSON without running boundary repair", () => {
  const functionNames = [
    "prepareEczBoundary",
    "analyzeNepaProject",
    "createSection408SlidesMap",
    "createNepaGoogleDoc",
    "exportNepaFileAsPdf"
  ];
  const originals = {};
  functionNames.forEach((name) => { originals[name] = context[name]; });
  const projectGeoJson = {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      properties: { name: "Modified ECZ" },
      geometry: {
        type: "Polygon",
        coordinates: [[[-81, 39], [-80.9, 39], [-80.9, 39.1], [-81, 39.1], [-81, 39]]]
      }
    }]
  };
  let analyzedProject;
  let reportAnalysis;

  try {
    context.prepareEczBoundary = () => {
      throw new Error("Boundary repair must not run for prepared submissions.");
    };
    context.analyzeNepaProject = (project) => {
      analyzedProject = project;
      return {
        project,
        results: [{
          name: "Section 408 - USACE",
          status: "NO",
          districts: [{ name: "Huntington", matches: [], errors: [] }]
        }],
        metadata: {}
      };
    };
    context.createSection408SlidesMap = () => ({
      id: "map-id", url: "https://slides.example/s408", name: "Web project - Section 408 Map", warnings: []
    });
    context.createNepaGoogleDoc = (analysis) => {
      reportAnalysis = analysis;
      return { id: "report-id", url: "https://docs.example/report", name: "Web project - Section 408 Screening" };
    };
    context.exportNepaFileAsPdf = (file) => ({
      id: file.id + "-pdf",
      url: "https://drive.example/" + file.id + ".pdf",
      name: file.name + ".pdf"
    });

    const result = context.runNepaScreening({
      preparedProjectGeoJson: projectGeoJson,
      projectName: "Web project",
      stateProjectNumber: "S123",
      federalProjectNumber: "F456",
      projectType: "Bridge",
      outputFolderId: "folder-1"
    });

    assert.strictEqual(analyzedProject, projectGeoJson);
    assert.equal(reportAnalysis.stateProjectNumber, "S123");
    assert.equal(reportAnalysis.federalProjectNumber, "F456");
    assert.equal(result.boundaryProcessing.selectionRule,
      "Preprocessed GeoJSON ECZ supplied by the web form");
    assert.match(result.boundaryProcessing.processingSteps[0], /without ECZ selection or geometry repair/);
  } finally {
    functionNames.forEach((name) => { context[name] = originals[name]; });
  }
});

test("keeps Section 408 map warnings out of the report while returning them as process issues", () => {
  const functionNames = [
    "prepareEczBoundary",
    "analyzeNepaProject",
    "createSection408SlidesMap",
    "createNepaGoogleDoc",
    "exportNepaFileAsPdf"
  ];
  const originals = {};
  functionNames.forEach((name) => { originals[name] = context[name]; });
  let reportResults;

  try {
    context.prepareEczBoundary = () => ({
      type: "FeatureCollection",
      features: [],
      boundaryProcessing: { warnings: [], sourceFeatureCount: 0, selectedFeatureCount: 0 }
    });
    context.analyzeNepaProject = (project) => ({
      project,
      results: [{
        name: "Section 408 - USACE",
        status: "NO",
        districts: [{ name: "Huntington", matches: [], errors: [] }]
      }],
      metadata: {}
    });
    context.createSection408SlidesMap = () => ({
      id: "map-id",
      url: "https://slides.example/map",
      name: "Map",
      warnings: [{
        name: "Map layer: MUR Project 1",
        displayName: "Map layer: MUR Project 1",
        status: "WARNING",
        error: "Map service unavailable"
      }]
    });
    context.createNepaGoogleDoc = (analysis) => {
      reportResults = analysis.results.map((result) => result.name);
      return { id: "report-id", url: "https://docs.example/report", name: "Report" };
    };
    context.exportNepaFileAsPdf = (file) => ({
      id: file.id + "-pdf",
      url: "https://drive.example/" + file.id + ".pdf",
      name: file.name + ".pdf"
    });

    const result = context.runNepaScreening({
      projectGeoJson: { type: "FeatureCollection", features: [] },
      projectName: "Map warning test",
      outputFolderId: "test-folder"
    });

    assert.deepEqual(reportResults, ["Section 408 - USACE"]);
    assert.equal(result.screenedLayerCount, 1);
    assert.ok(result.issues.some((issue) => issue.name === "Map layer: MUR Project 1"));
    assert.equal(result.mapWarningCount, 1);
  } finally {
    functionNames.forEach((name) => { context[name] = originals[name]; });
  }
});

test("converts polygon exteriors and holes to Esri winding order", () => {
  const polygon = {
    type: "Polygon",
    coordinates: [
      [[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]],
      [[0.5, 0.5], [0.5, 1], [1, 1], [1, 0.5], [0.5, 0.5]]
    ]
  };
  const converted = context.geoJsonGeometryToEsri(polygon);
  assert.equal(converted.geometryType, "esriGeometryPolygon");
  assert.ok(context.signedRingArea(converted.geometry.rings[0]) < 0);
  assert.ok(context.signedRingArea(converted.geometry.rings[1]) > 0);
});

test("expands GeometryCollections into separate ArcGIS query geometries", () => {
  const output = [];
  context.collectArcGisQueryGeometries({
    type: "GeometryCollection",
    geometries: [
      { type: "Point", coordinates: [-80, 39] },
      { type: "LineString", coordinates: [[-80, 39], [-79.9, 39.1]] }
    ]
  }, output);
  assert.equal(output.length, 2);
  assert.equal(output[0].geometryType, "esriGeometryPoint");
  assert.equal(output[1].geometryType, "esriGeometryPolyline");
});

test("falls back to object ID batches when an ArcGIS service rejects pagination", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  const requests = [];
  context.UrlFetchApp = {
    fetch(url, options) {
      requests.push({ url, method: options.method, payload: options.payload });
      let body;
      if (options.payload.resultOffset > 0) {
        body = { error: { message: "Pagination is not supported." } };
      } else if (options.payload.returnIdsOnly === "true") {
        body = { objectIdFieldName: "OBJECTID", objectIds: [11, 12] };
      } else if (options.payload.objectIds) {
        body = {
          objectIdFieldName: "OBJECTID",
          features: options.payload.objectIds.split(",").map((id) => ({
            attributes: { OBJECTID: Number(id), LABEL: `feature-${id}` }
          }))
        };
      } else if (options.payload.resultOffset === undefined) {
        body = {
          objectIdFieldName: "OBJECTID",
          exceededTransferLimit: true,
          features: [{ attributes: { OBJECTID: 11, LABEL: "feature-11" } }]
        };
      }
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify(body)
      };
    }
  };

  try {
    const result = context.fetchArcGisFeatures(
      "https://example.org/arcgis/rest/services/watersheds/MapServer/1",
      { where: "1=1", geometry: "{\"xmin\":0}", returnGeometry: "false", f: "json" },
      100
    );

    assert.deepEqual(Array.from(result.features, (feature) => feature.attributes.OBJECTID), [11, 12]);
    assert.equal(result.truncated, false);
    assert.equal(requests.length, 4);
    assert.equal(requests[0].payload.resultOffset, undefined);
    assert.equal(requests[1].payload.resultOffset, 1);
    assert.equal(requests[2].payload.returnIdsOnly, "true");
    assert.equal(requests[2].payload.geometry, "{\"xmin\":0}");
    assert.equal(requests[3].payload.objectIds, "11,12");
    assert.equal(requests[3].payload.resultOffset, undefined);
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("fetches small ArcGIS result sets in one request without pagination parameters", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  let requestCount = 0;
  let requestedPayload;
  context.UrlFetchApp = {
    fetch(url, options) {
      requestCount++;
      requestedPayload = options.payload;
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          features: Array.from({ length: 773 }, (_, index) => ({
            attributes: { OBJECTID: index + 1 }
          }))
        })
      };
    }
  };

  try {
    const result = context.fetchArcGisFeatures(
      "https://example.org/arcgis/rest/services/watersheds/MapServer/3",
      { where: "1=1", geometry: "{\"xmin\":0}", f: "json" },
      30000
    );
    assert.equal(result.features.length, 773);
    assert.equal(result.truncated, false);
    assert.equal(requestCount, 1);
    assert.equal(requestedPayload.resultOffset, undefined);
    assert.equal(requestedPayload.resultRecordCount, undefined);
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("queries quarter quadrangles from USGS 7.5-minute index by cell name without geometry", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  let request;
  context.UrlFetchApp = {
    fetch(url, options) {
      request = { url, options };
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          features: [{ attributes: { CELL_NAME: "Morgantown" } }]
        })
      };
    }
  };
  try {
    const layer = context.NEPA_CONFIG.layers.find((item) => item.name === "Quarter Quad");
    const result = context.queryArcGisExtent(layer, [-80.2, 39, -79.9, 39.2], 50);
    assert.equal(
      request.url,
      "https://carto.nationalmap.gov/arcgis/rest/services/map_indices/MapServer/10/query"
    );
    assert.equal(request.options.method, "post");
    assert.equal(request.options.payload.outFields, "CELL_NAME,OBJECTID");
    assert.equal(request.options.payload.returnGeometry, "false");
    assert.equal(request.options.payload.inSR, "4326");
    assert.equal(request.options.payload.outSR, "4326");
    assert.equal(result.features[0].properties.CELL_NAME, "Morgantown");
    assert.equal(context.propertyValue(result.features[0].properties, "cell_name"), "Morgantown");
    assert.equal(result.features[0].geometry, null);
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("does not request geometry for unmapped screening layers", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  let request;
  context.UrlFetchApp = {
    fetch(url, options) {
      request = { url, options };
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          features: [{ attributes: { district: "Huntington" } }]
        })
      };
    }
  };
  try {
    const result = context.queryArcGisExtent({
      name: "USACE_Districts",
      longName: "NEPA\\screening\\unmapped\\USACE_Districts",
      source: "https://example.test/MapServer/2",
      fields: ["district"]
    }, [-80.2, 39, -79.9, 39.2], 50);
    assert.equal(request.options.payload.returnGeometry, "false");
    assert.equal(request.options.payload.outSR, "4326");
    assert.equal(result.features[0].properties.district, "Huntington");
    assert.equal(result.features[0].geometry, null);
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("requests WGS84 output for unmapped screening requests, including GET fallback", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  const requests = [];
  context.UrlFetchApp = {
    fetch(url, options) {
      requests.push({ url, options });
      if (options.method === "post") {
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ error: { message: "POST unavailable" } })
        };
      }
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          features: [{ attributes: { district: "Huntington" } }]
        })
      };
    }
  };
  try {
    context.queryLayerAgainstProject({
      name: "USACE_Districts",
      longName: "NEPA\\screening\\unmapped\\USACE_Districts",
      source: "https://example.test/MapServer/2",
      fields: ["district"]
    }, {
      features: [{
        geometry: {
          type: "Polygon",
          coordinates: [[[-80.2, 39], [-79.9, 39], [-79.9, 39.2], [-80.2, 39.2], [-80.2, 39]]]
        }
      }]
    });
    assert.deepEqual(requests.map((request) => request.options.method), ["post", "get"]);
    assert.equal(requests[0].options.payload.outSR, "4326");
    assert.match(requests[1].url, /returnGeometry=false/);
    assert.match(requests[1].url, /outSR=4326/);
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
  }
});

test("screening map uses a 1:2000 minimum extent and zooms out for larger projects", () => {
  const originalWidth = context.NEPA_CONFIG.mapWidthPt;
  try {
    for (const width of [540, 360]) {
      context.NEPA_CONFIG.mapWidthPt = width;
      const bounds = context.mapExtentForProject([-81, 38, -80.99999, 38.00001]);
      const metersPerInch = context.calculateMapScaleMetersPerInch(bounds, width / 72);
      assert.ok(Math.abs(metersPerInch / 0.0254 - 2000) < 1);
    }
  } finally {
    context.NEPA_CONFIG.mapWidthPt = originalWidth;
  }
  const largeProject = [-81, 38, -80.9, 38.01];
  const bounds = context.mapExtentForProject(largeProject);
  const projectWidth = context.measureGroundBboxMeters_(largeProject).widthMeters;
  const mapWidth = context.calculateMapScaleMetersPerInch(bounds, originalWidth / 72) * originalWidth / 72;
  assert.ok(Math.abs(mapWidth / projectWidth - 1.5) < 0.001);
});

test("builds a map extent that includes the project bbox and keeps the page ratio", () => {
  const bounds = context.mapExtentForProject([-80.2, 38.9, -80.1, 39.0]);
  const sw = context.proj4("EPSG:4326", "EPSG:3857", [bounds[0], bounds[1]]);
  const ne = context.proj4("EPSG:4326", "EPSG:3857", [bounds[2], bounds[3]]);
  assert.ok(bounds[0] < -80.2 && bounds[1] < 38.9);
  assert.ok(bounds[2] > -80.1 && bounds[3] > 39.0);
  assert.ok(Math.abs((ne[0] - sw[0]) / (ne[1] - sw[1]) - 540 / 622.8) < 1e-9);
});

test("summarizes project positions and resolves WVDOH district by county", () => {
  const project = {
    features: [{
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[[-80, 39], [-79.9, 39], [-79.9, 39.1], [-80, 39.1], [-80, 39]]] }
    }]
  };
  const metadata = context.summarizeProject(project, [
    { name: "County", status: "YES", features: [{ properties: { COUNTY_NAME: "Monongalia" } }] },
    { name: "Quarter Quad", status: "YES", features: [{ properties: { QUAD_NAME: "Morgantown" } }] },
    { name: "USACE_Districts", status: "YES", features: [{ properties: { district: "Pittsburgh" } }] }
  ]);
  assert.equal(metadata.projectFeatureCount, 1);
  assert.ok(Math.abs(metadata.center[0] + 79.95) < 1e-9);
  assert.ok(Math.abs(metadata.center[1] - 39.05) < 1e-9);
  assert.deepEqual(Array.from(metadata.countyNames), ["Monongalia"]);
  assert.deepEqual(Array.from(metadata.wvdohDistrictNames), ["District 4"]);
  assert.deepEqual(Array.from(metadata.usaceDistrictNames), ["Pittsburgh"]);
  assert.deepEqual(Array.from(metadata.quadrangles), ["Morgantown"]);
});

test("selects the named ECZ boundary instead of a ROW polygon or label", () => {
  const selection = context.selectEczFeatures([
    { type: "Feature", properties: { name: "ROW" }, geometry: { type: "Polygon", coordinates: [] } },
    { type: "Feature", properties: { name: "ECZ Label" }, geometry: { type: "Point", coordinates: [-80, 39] } },
    { type: "Feature", properties: { name: "Environmental Control Zone" }, geometry: { type: "Polygon", coordinates: [] } }
  ]);
  assert.equal(selection.features.length, 1);
  assert.equal(selection.features[0].properties.name, "Environmental Control Zone");
});

test("converts a closed OpenRoads line ring to a polygon boundary", () => {
  const input = {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      properties: { name: "ECZ" },
      geometry: { type: "LineString", coordinates: [[-81, 39], [-80.9, 39], [-80.9, 39.1], [-81, 39.1], [-81, 39]] }
    }]
  };
  const result = context.prepareEczBoundary(input);
  assert.equal(result.features.length, 1);
  assert.equal(result.features[0].geometry.type, "Polygon");
  assert.equal(result.boundaryProcessing.processingSteps[0], "Converted 1 closed line ring(s) to polygon ring(s).");
});

test("rejects point-only ECZ input without inventing a buffer", () => {
  const input = {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      properties: { name: "ECZ" },
      geometry: { type: "Point", coordinates: [-81, 39] }
    }]
  };
  assert.throws(() => context.prepareEczBoundary(input), /only points.*cannot define a project area/i);
});

test("prefers root doc.kml and ignores KMZ metadata files", () => {
  const entry = (name, text) => ({
    getName: () => name,
    getBytes: () => [1, 2],
    getDataAsString: () => text
  });
  const zipContentTypes = [];
  context.Utilities = {
    newBlob: (bytes, contentType, name) => {
      zipContentTypes.push(contentType);
      return { bytes, contentType, name };
    },
    unzip: (blob) => {
      assert.equal(blob.contentType, "application/zip");
      return [
        entry("nested/doc.kml", "nested doc"),
        entry("project.kml", "root KML"),
        entry("__MACOSX/doc.kml", "metadata"),
        entry("doc.kml", "root doc")
      ];
    }
  };
  const uploadBlob = { getBytes: () => [1, 2] };
  assert.equal(context.extractKmlTextFromUpload(uploadBlob, "project.kmz"), "root doc");

  context.Utilities.unzip = () => [
    entry("nested/doc.kml", "nested doc"),
    entry("project.kml", "root KML")
  ];
  assert.equal(context.extractKmlTextFromUpload(uploadBlob, "project.kmz"), "root KML");
  assert.deepEqual(zipContentTypes, ["application/zip", "application/zip"]);
});

test("KML conversion preserves altitude and closes an unclosed polygon ring", () => {
  const coordinates = xmlElement("coordinates",
    "-81,39,10 -80.9,39,11 -80.9,39.1,12");
  const linearRing = xmlElement("LinearRing", "", [coordinates]);
  const outer = xmlElement("outerBoundaryIs", "", [linearRing]);
  const polygon = xmlElement("Polygon", "", [outer]);
  const placemark = xmlElement("Placemark", "", [
    xmlElement("name", "ECZ"),
    polygon
  ]);
  const folder = xmlElement("Folder", "", [xmlElement("name", "Project"), placemark]);
  setKmlDocument(xmlElement("kml", "", [folder]));

  const result = context.kmlToGeoJson("<kml/>");
  const ring = result.features[0].geometry.coordinates[0];
  assert.equal(ring.length, 4);
  assert.deepEqual(Array.from(ring[0]), [-81, 39, 10]);
  assert.deepEqual(Array.from(ring[3]), [-81, 39, 10]);
  assert.equal(result.features[0].properties.__kmlPath, "Project / ECZ");
  assert.match(result.conversionWarnings[0], /closed an unclosed polygon ring/);
});

test("promotes standalone LinearRings and direct rings in CAD-style polygons", () => {
  const ring = () => xmlElement("LinearRing", "", [
    xmlElement("coordinates", "0,0 1,0 1,1")
  ]);
  const standalone = xmlElement("Placemark", "", [xmlElement("name", "ring"), ring()]);
  const malformedPolygon = xmlElement("Polygon", "", [ring()]);
  const polygonPlacemark = xmlElement("Placemark", "", [xmlElement("name", "polygon"), malformedPolygon]);
  setKmlDocument(xmlElement("kml", "", [standalone, polygonPlacemark]));

  const result = context.kmlToGeoJson("<kml/>");
  assert.equal(result.features.length, 2);
  assert.ok(result.features.every((feature) => feature.geometry.type === "Polygon"));
  assert.ok(result.features.every((feature) => feature.geometry.coordinates[0].length === 4));
});

test("converts gx:Track coordinates and timestamps", () => {
  const track = xmlElement("Track", "", [
    xmlElement("when", "2026-01-01T00:00:00Z"),
    xmlElement("coord", "-81 39 100", [], GX_NS),
    xmlElement("when", "2026-01-01T00:00:01Z"),
    xmlElement("coord", "-80.9 39.1 101", [], GX_NS)
  ], GX_NS);
  const placemark = xmlElement("Placemark", "", [xmlElement("name", "GPS track"), track]);
  setKmlDocument(xmlElement("kml", "", [placemark]));

  const result = context.kmlToGeoJson("<kml/>");
  assert.equal(result.features[0].geometry.type, "LineString");
  assert.deepEqual(Array.from(result.features[0].geometry.coordinates[0]), [-81, 39, 100]);
  assert.deepEqual(Array.from(result.features[0].properties.coordTimes), [
    "2026-01-01T00:00:00Z",
    "2026-01-01T00:00:01Z"
  ]);
});

test("extracts OpenRoads description-table fields and nearest folder layer", () => {
  const description = xmlElement("description",
    "<table><tr><td>DGN ID</td><td><b>ORD-12</b> &amp; 3</td></tr></table>");
  const line = xmlElement("LineString", "", [
    xmlElement("coordinates", "-81,39 -80.9,39")
  ]);
  const placemark = xmlElement("Placemark", "", [
    xmlElement("name", "Boundary"),
    description,
    line
  ]);
  const folder = xmlElement("Folder", "", [xmlElement("name", "Design Level"), placemark]);
  setKmlDocument(xmlElement("kml", "", [folder]));

  const result = context.kmlToGeoJson("<kml/>");
  assert.equal(result.features[0].properties["DGN ID"], "ORD-12 & 3");
  assert.equal(result.features[0].properties.Layer, "Design Level");
});

test("fails explicitly instead of silently dropping malformed coordinate tuples", () => {
  const line = xmlElement("LineString", "", [xmlElement("coordinates", "-81,39 invalid,40")]);
  setKmlDocument(xmlElement("kml", "", [
    xmlElement("Placemark", "", [xmlElement("name", "broken line"), line])
  ]));
  assert.throws(() => context.kmlToGeoJson("<kml/>"), /broken line.*Invalid numeric value/);
});

test("uses the DOM/toGeoJSON backup when native KML parsing fails", () => {
  const originalXmlDom = context.XmlDom;
  const originalToGeoJSON = context.toGeoJSON;
  try {
    setKmlDocument(xmlElement("kml", "", [
      xmlElement("Placemark", "", [xmlElement("name", "Model-only"), xmlElement("Model")])
    ]));
    context.XmlDom = {
      parse: (xml) => ({ xml }),
      clearCaches() {}
    };
    context.toGeoJSON = {
      kml: () => ({
        type: "FeatureCollection",
        features: [{
          type: "Feature",
          properties: { name: "Recovered ECZ" },
          geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1]]] }
        }]
      })
    };

    const result = context.kmlToGeoJson("<kml/>");
    assert.equal(result.features[0].geometry.coordinates[0].length, 4);
    assert.equal(result.features[0].properties.__kmlPath, "Recovered ECZ");
    assert.match(result.conversionWarnings[0], /Used the toGeoJSON DOM fallback/);
  } finally {
    context.XmlDom = originalXmlDom;
    context.toGeoJSON = originalToGeoJSON;
  }
});

test("snaps near-closed ECZ line endpoints to an exact polygon closure", () => {
  const result = context.prepareEczBoundary({
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      properties: { name: "ECZ" },
      geometry: {
        type: "LineString",
        coordinates: [[-81, 39], [-80.9, 39], [-80.9, 39.1], [-80.999999995, 39]]
      }
    }]
  });
  const ring = result.features[0].geometry.coordinates[0];
  assert.deepEqual(Array.from(ring[0]), Array.from(ring[ring.length - 1]));
  assert.equal(result.features[0].geometry.type, "Polygon");
});

test("project folder names replace slashes with carets and drop illegal characters", () => {
  assert.equal(context.sanitizeProjectFolderName("S310/A:B*?\\C|<>\"1"), "S310^AB^C1");
  assert.equal(context.sanitizeProjectFolderName("  "), "Section 408 Screening");
});

test("doGet serves Index HTML template with Section 408 Screening Tool title", () => {
  const hadHtmlService = Object.prototype.hasOwnProperty.call(context, "HtmlService");
  const originalHtmlService = context.HtmlService;
  const calls = [];
  const metaTags = [];
  let titleValue = "";
  const output = {
    setTitle(t) { titleValue = t; return output; },
    addMetaTag(k, v) { metaTags.push([k, v]); return output; }
  };
  context.HtmlService = {
    createTemplateFromFile(name) {
      calls.push(name);
      return { evaluate: () => output };
    }
  };
  try {
    const res = context.doGet();
    assert.deepEqual(calls, ["Index"]);
    assert.equal(titleValue, "Section 408 Screening Tool");
    assert.deepEqual(metaTags, [["viewport", "width=device-width, initial-scale=1"]]);
    assert.strictEqual(res, output);
  } finally {
    if (hadHtmlService) context.HtmlService = originalHtmlService;
    else delete context.HtmlService;
  }
});

test("prepareEczForConfirmation handles KML upload, enforces Linear >= 5m buffer, and emits KML/KMZ downloads", () => {
  const hadUtilities = Object.prototype.hasOwnProperty.call(context, "Utilities");
  const originalUtilities = context.Utilities;
  const hadXmlService = Object.prototype.hasOwnProperty.call(context, "XmlService");
  const originalXmlService = context.XmlService;

  const sampleKml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    '<Placemark><name>ECZ</name><Polygon><outerBoundaryIs><LinearRing>',
    '<coordinates>-81.6,38.3 -81.59,38.3 -81.59,38.31 -81.6,38.31 -81.6,38.3</coordinates>',
    '</LinearRing></outerBoundaryIs></Polygon></Placemark>',
    '</kml>'
  ].join("");

  const coordinates = xmlElement("coordinates",
    "-81.6,38.3 -81.59,38.3 -81.59,38.31 -81.6,38.31 -81.6,38.3");
  const polygon = xmlElement("Polygon", "", [
    xmlElement("outerBoundaryIs", "", [xmlElement("LinearRing", "", [coordinates])])
  ]);
  setKmlDocument(xmlElement("kml", "", [
    xmlElement("Placemark", "", [xmlElement("name", "ECZ"), polygon])
  ]));

  context.Utilities = {
    base64Decode: (b64) => Array.from(Buffer.from(b64, "base64")),
    base64Encode: (bytes) => Buffer.from(bytes).toString("base64"),
    newBlob: (data, contentType, name) => ({
      data,
      contentType,
      name,
      getName: () => name,
      getContentType: () => contentType,
      getDataAsString: () => typeof data === "string" ? data : Buffer.from(data).toString("utf8"),
      getBytes: () => typeof data === "string" ? Array.from(Buffer.from(data, "utf8")) : data
    }),
    zip: (blobs, name) => ({
      getName: () => name,
      getBytes: () => Array.from(Buffer.from("PKZIP:" + blobs.map((b) => b.getName()).join(",")))
    })
  };

  try {
    assert.throws(() => context.prepareEczForConfirmation({
      projectName: "Buffer Check",
      projectType: "Linear",
      stateNumber: "S123",
      bufferDistanceMeters: 4,
      boundarySource: "upload",
      fileName: "boundary.kml",
      fileBase64: Buffer.from(sampleKml).toString("base64")
    }), /at least 5 and no more than 100000 meters/);

    const prepared = context.prepareEczForConfirmation({
      projectName: "Elk River Bridge",
      projectType: "Bridge",
      stateNumber: "S320-79-12.34",
      federalNumber: "STBG-0079(123)D",
      boundarySource: "upload",
      fileName: "ecz.kml",
      fileBase64: Buffer.from(sampleKml).toString("base64")
    });

    assert.equal(prepared.preparedGeoJson.type, "FeatureCollection");
    assert.equal(prepared.preparedGeoJson.features.length, 1);
    assert.equal(prepared.preparedGeoJson.features[0].geometry.type, "Polygon");
    assert.equal(prepared.summary.projectName, "Elk River Bridge");
    assert.equal(prepared.summary.stateNumber, "S320-79-12.34");
    assert.equal(prepared.downloads.kmlFileName, "Elk_River_Bridge.kml");
    assert.equal(prepared.downloads.kmzFileName, "Elk_River_Bridge.kmz");
    assert.ok(prepared.downloads.kmlDataUri.startsWith("data:application/vnd.google-earth.kml+xml;base64,"));
    assert.ok(prepared.downloads.kmzDataUri.startsWith("data:application/vnd.google-earth.kmz;base64,"));
    const decodedKml = Buffer.from(prepared.downloads.kmlDataUri.split(",")[1], "base64").toString("utf8");
    assert.match(decodedKml, /<Polygon>/);
  } finally {
    if (hadUtilities) context.Utilities = originalUtilities;
    else delete context.Utilities;
    if (hadXmlService) context.XmlService = originalXmlService;
    else delete context.XmlService;
  }
});

test("prepareEczForConfirmation handles drawn Polygon, buffered Linear polyline, route LRS ID builder, and route_points", () => {
  const hadUrlFetchApp = Object.prototype.hasOwnProperty.call(context, "UrlFetchApp");
  const originalUrlFetchApp = context.UrlFetchApp;
  const hadUtilities = Object.prototype.hasOwnProperty.call(context, "Utilities");
  const originalUtilities = context.Utilities;
  context.Utilities = {
    base64Encode: (bytes) => Buffer.from(bytes).toString("base64"),
    newBlob: (data, contentType, name) => ({
      getName: () => name,
      getBytes: () => typeof data === "string" ? Array.from(Buffer.from(data, "utf8")) : data
    }),
    zip: (blobs, name) => ({
      getName: () => name,
      getBytes: () => Array.from(Buffer.from("PKZIP:" + blobs.length))
    })
  };

  let lrsRequestUrl = "";
  context.UrlFetchApp = {
    fetch(url) {
      lrsRequestUrl = url;
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          locations: [{
            status: "esriLocatingOK",
            geometry: {
              paths: [[[-81.6, 38.3], [-81.59, 38.305]]]
            }
          }]
        })
      };
    }
  };

  try {
    // 1) Drawn polygon
    const drawnPoly = context.prepareEczForConfirmation({
      projectName: "Drawn Poly",
      projectType: "Other",
      stateNumber: "S1",
      boundarySource: "draw",
      projectGeoJson: {
        type: "FeatureCollection",
        features: [{
          type: "Feature",
          properties: {},
          geometry: {
            type: "Polygon",
            coordinates: [[[-81.6, 38.3], [-81.59, 38.3], [-81.59, 38.31], [-81.6, 38.31], [-81.6, 38.3]]]
          }
        }]
      }
    });
    assert.equal(drawnPoly.preparedGeoJson.features[0].geometry.type, "Polygon");

    // 2) Drawn polyline with Linear buffer >= 5m
    const drawnLinear = context.prepareEczForConfirmation({
      projectName: "Drawn Line",
      projectType: "Linear",
      stateNumber: "S2",
      bufferDistanceMeters: 15,
      boundarySource: "draw",
      projectGeoJson: {
        type: "FeatureCollection",
        features: [{
          type: "Feature",
          properties: {},
          geometry: { type: "LineString", coordinates: [[-81.6, 38.3], [-81.59, 38.305]] }
        }]
      }
    });
    assert.equal(drawnLinear.preparedGeoJson.features[0].geometry.type, "Polygon");
    assert.equal(drawnLinear.summary.bufferDistanceMeters, 15);
    assert.match(drawnLinear.boundaryProcessing.processingSteps[0], /Buffered the selected centerline by 15 meters/);

    // 3) Route ID builder + LRS query
    const routeResult = context.prepareEczForConfirmation({
      projectName: "Route 60 Overlay",
      projectType: "Linear",
      stateNumber: "S3",
      bufferDistanceMeters: 10,
      boundarySource: "route",
      route: {
        routeId: "203006000",
        beginMeasure: "1.5",
        endMeasure: "2.5"
      }
    });
    assert.match(lrsRequestUrl, /203006000/);
    assert.equal(routeResult.preparedGeoJson.features[0].geometry.type, "Polygon");

    // 4) Route points GeoJSON
    const routePoints = context.prepareEczForConfirmation({
      projectName: "Point Routed",
      projectType: "Linear",
      stateNumber: "S4",
      bufferDistanceMeters: 8,
      boundarySource: "route_points",
      projectGeoJson: {
        type: "FeatureCollection",
        features: [{
          type: "Feature",
          properties: {},
          geometry: { type: "LineString", coordinates: [[-81.6, 38.3], [-81.59, 38.305]] }
        }]
      }
    });
    assert.equal(routePoints.preparedGeoJson.features[0].geometry.type, "Polygon");
    assert.equal(routePoints.summary.bufferDistanceMeters, 8);
  } finally {
    if (hadUrlFetchApp) context.UrlFetchApp = originalUrlFetchApp;
    else delete context.UrlFetchApp;
    if (hadUtilities) context.Utilities = originalUtilities;
    else delete context.Utilities;
  }
});

test("runSection408ScreeningWeb screens prepared GeoJSON and returns doc, map, PDFs, folder, and issues without legacy outputs", () => {
  const functionNames = [
    "analyzeNepaProject",
    "createNepaProjectFolder",
    "createSection408SlidesMap",
    "createNepaGoogleDoc",
    "exportNepaFileAsPdf"
  ];
  const originals = {};
  functionNames.forEach((name) => { originals[name] = context[name]; });

  try {
    context.analyzeNepaProject = (project) => ({
      project,
      results: [{
        name: "Section 408 - USACE",
        status: "YES",
        districts: [{ name: "Huntington", matches: [{ layerName: "Levees", features: [{}] }], errors: [] }]
      }],
      metadata: { countyNames: ["Kanawha"] }
    });
    context.createNepaProjectFolder = (stateNum) => ({
      id: "folder-" + stateNum,
      url: "https://drive.google.com/drive/folders/folder-" + stateNum,
      name: stateNum
    });
    context.createSection408SlidesMap = (analysis) => ({
      id: "s408-slides-1",
      url: "https://docs.google.com/presentation/d/s408-slides-1/edit",
      name: analysis.projectName + " - Section 408 Map",
      warnings: []
    });
    context.createNepaGoogleDoc = (analysis) => ({
      id: "s408-doc-1",
      url: "https://docs.google.com/document/d/s408-doc-1/edit",
      name: analysis.projectName + " - Section 408 Screening"
    });
    context.exportNepaFileAsPdf = (file) => ({
      id: file.id + "-pdf",
      url: "https://drive.google.com/file/d/" + file.id + "-pdf/view",
      name: file.name + ".pdf"
    });

    const out = context.runSection408ScreeningWeb({
      summary: {
        projectName: "Kanawha Bridge",
        projectType: "Bridge",
        stateNumber: "S320-60-1.00",
        federalNumber: "NHPP-0060(001)"
      },
      preparedGeoJson: {
        type: "FeatureCollection",
        features: [{
          type: "Feature",
          properties: { name: "ECZ" },
          geometry: {
            type: "Polygon",
            coordinates: [[[-81.6, 38.3], [-81.59, 38.3], [-81.59, 38.31], [-81.6, 38.31], [-81.6, 38.3]]]
          }
        }]
      },
      boundaryProcessing: {
        selectionRule: "ECZ",
        processingSteps: ["Validated polygon"],
        warnings: []
      }
    });

    assert.equal(out.report.name, "Kanawha Bridge - Section 408 Screening");
    assert.equal(out.section408Map.name, "Kanawha Bridge - Section 408 Map");
    assert.equal(out.pdfFiles.reportPdf.id, "s408-doc-1-pdf");
    assert.equal(out.pdfFiles.section408MapPdf.id, "s408-slides-1-pdf");
    assert.equal(out.projectFolder.id, "folder-S320-60-1.00");
    assert.deepEqual(out.issues, []);
    assert.equal(out.map, undefined);
    assert.equal(out.abbreviatedReport, undefined);
  } finally {
    functionNames.forEach((name) => { context[name] = originals[name]; });
  }
});

test("uses Primary Section 408 Folder ID, resolves all 55 WV counties across dash types, and removes Screen Another Project link", () => {
  assert.equal(context.NEPA_CONFIG.parentFolderId, "1FDVqpxH6MSIUdeFpA1Ykdw6XT_X10GQI");

  const expectedCounties = [
    ["01", "01-Barbour"], ["02", "02-Berkeley"], ["03", "03-Boone"], ["04", "04-Braxton"],
    ["05", "05-Brooke"], ["06", "06-Cabell"], ["07", "07-Calhoun"], ["08", "08-Clay"],
    ["09", "09-Doddridge"], ["10", "10-Fayette"], ["11", "11-Gilmer"], ["12", "12-Grant"],
    ["13", "13-Greenbrier"], ["14", "14-Hampshire"], ["15", "15-Hancock"], ["16", "16-Hardy"],
    ["17", "17-Harrison"], ["18", "18-Jackson"], ["19", "19-Jefferson"], ["20", "20-Kanawha"],
    ["21", "21-Lewis"], ["22", "22-Lincoln"], ["23", "23-Logan"], ["24", "24-McDowell"],
    ["25", "25-Marion"], ["26", "26-Marshall"], ["27", "27-Mason"], ["28", "28-Mercer"],
    ["29", "29-Mineral"], ["30", "30-Mingo"], ["31", "31-Monongalia"], ["32", "32-Monroe"],
    ["33", "33-Morgan"], ["34", "34-Nicholas"], ["35", "35-Ohio"], ["36", "36-Pendleton"],
    ["37", "37-Pleasants"], ["38", "38-Pocahontas"], ["39", "39-Preston"], ["40", "40-Putnam"],
    ["41", "41-Raleigh"], ["42", "42-Randolph"], ["43", "43-Ritchie"], ["44", "44-Roane"],
    ["45", "45-Summers"], ["46", "46-Taylor"], ["47", "47-Tucker"], ["48", "48-Tyler"],
    ["49", "49-Upshur"], ["50", "50-Wayne"], ["51", "51-Webster"], ["52", "52-Wetzel"],
    ["53", "53-Wirt"], ["54", "54-Wood"], ["55", "55-Wyoming"]
  ];
  assert.equal(Object.keys(context.NEPA_WV_COUNTY_FOLDERS).length, 55);
  for (const [code, folderName] of expectedCounties) {
    assert.equal(context.resolveWvCountyFolderName_("S3" + code + "-19-1.00"), folderName);
  }

  // Treats all dash variants uniformly and extracts last 2 digits before first dash
  assert.equal(context.resolveWvCountyFolderName_("U324\u201352-1.2"), "24-McDowell");
  assert.equal(context.resolveWvCountyFolderName_("U324\u201452\u20141.2"), "24-McDowell");
  assert.equal(context.resolveWvCountyFolderName_("S306\u221264-10.5"), "06-Cabell");
  assert.equal(context.resolveWvCountyFolderName_("S355\uFF0D1-0.1"), "55-Wyoming");
  assert.equal(context.resolveWvCountyFolderName_("S301 - 12.3"), "01-Barbour");
  assert.equal(context.resolveWvCountyFolderName_("S399-1-0.0"), "");
  assert.equal(context.resolveWvCountyFolderName_("S300-1-0.0"), "");
  assert.equal(context.resolveWvCountyFolderName_("Bridge-Project", ["McDowell"]), "24-McDowell");
  assert.equal(context.resolveWvCountyFolderName_("MultiCounty-1", ["Kanawha", "Putnam"]), "");

  // Creates county subfolder when empty, skips trashed ones, reuses active county subfolder, and shares with wv.gov
  const hadDriveApp = "DriveApp" in context;
  const origDriveApp = context.DriveApp;
  const hadDrive = "Drive" in context;
  const origDrive = context.Drive;
  try {
    const foldersById = new Map();
    const childrenByParent = new Map();
    const permCreates = [];
    let seq = 1;

    function makeFolderNode(id, name, parentId, trashed = false) {
      const node = {
        _id: id,
        _name: name,
        _parentId: parentId,
        _trashed: trashed,
        getId: () => id,
        getUrl: () => "https://drive.google.com/drive/folders/" + id,
        isTrashed: () => node._trashed,
        getFoldersByName: (searchName) => {
          const matches = (childrenByParent.get(id) || []).filter((c) => c._name === searchName);
          let idx = 0;
          return {
            hasNext: () => idx < matches.length,
            next: () => matches[idx++]
          };
        },
        createFolder: (childName) => {
          const child = makeFolderNode("id-" + (seq++), childName, id, false);
          if (!childrenByParent.has(id)) childrenByParent.set(id, []);
          childrenByParent.get(id).push(child);
          return child;
        }
      };
      foldersById.set(id, node);
      return node;
    }

    const root = makeFolderNode("1FDVqpxH6MSIUdeFpA1Ykdw6XT_X10GQI", "Primary408", null, false);
    // Add a trashed 24-McDowell folder to ensure it is skipped and a fresh active one is created
    const trashedMcDowell = makeFolderNode("trashed-mcdowell", "24-McDowell", root._id, true);
    childrenByParent.set(root._id, [trashedMcDowell]);

    context.DriveApp = {
      Access: { DOMAIN_WITH_LINK: "DOMAIN_WITH_LINK" },
      Permission: { VIEW: "VIEW" },
      getFolderById: (id) => foldersById.get(id)
    };
    context.Drive = {
      Permissions: {
        create: (res, fileId, opts) => permCreates.push({ res, fileId, opts })
      }
    };

    const first = context.createNepaProjectFolder("U324\u201452-1.0", context.NEPA_CONFIG.parentFolderId);
    assert.equal(first.countyFolderName, "24-McDowell");
    const activeMcDowellFolders = (childrenByParent.get(root._id) || []).filter((c) => c._name === "24-McDowell" && !c._trashed);
    assert.equal(activeMcDowellFolders.length, 1);
    assert.equal(foldersById.get(first.id)._parentId, activeMcDowellFolders[0]._id);

    // Second project in McDowell County reuses active 24-McDowell folder
    const second = context.createNepaProjectFolder("S324-16-2.0", context.NEPA_CONFIG.parentFolderId);
    assert.equal(foldersById.get(second.id)._parentId, activeMcDowellFolders[0]._id);
    assert.equal((childrenByParent.get(root._id) || []).filter((c) => c._name === "24-McDowell" && !c._trashed).length, 1);

    // Non-county project falls back directly under Primary 408 folder
    const noCounty = context.createNepaProjectFolder("S399-0-0.0", context.NEPA_CONFIG.parentFolderId);
    assert.equal(noCounty.countyFolderName, "");
    assert.equal(foldersById.get(noCounty.id)._parentId, root._id);

    // Index.html has removed Screen Another Project link and includes batch sharing note
    const indexHtml = fs.readFileSync(path.join(__dirname, "..", "Index.html"), "utf8");
    assert.doesNotMatch(indexHtml, /Screen Another Project/);
    assert.doesNotMatch(indexHtml, /submit-another-link/);
    assert.match(indexHtml, /id="batch-sharing-note"/);
    assert.match(indexHtml, /KMZs should be placed in a Google Drive folder with visibility to all members of/i);
    assert.match(indexHtml, /editable by anyone on the wv\.gov domain/i);
  } finally {
    if (hadDriveApp) context.DriveApp = origDriveApp;
    else delete context.DriveApp;
    if (hadDrive) context.Drive = origDrive;
    else delete context.Drive;
  }
});

