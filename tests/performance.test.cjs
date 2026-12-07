const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

function createPerfHarness() {
  const driveReads = [];
  const fetchCalls = [];
  const fetchAllBatches = [];
  const insertedImages = [];
  const createdTabs = [];

  const context = vm.createContext({
    console,
    Date,
    Math,
    Number,
    String,
    Object,
    Array,
    JSON,
    WeakMap,
    isFinite,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: () => ""
      })
    },
    XmlService: { ContentTypes: { ELEMENT: 1, TEXT: 2, CDATA: 3 } },
    Logger: { log() {} }
  });

  for (const file of [
    "UrlFetch.gs",
    "z.turf.gs",
    "z.jsts.gs",
    "z.proj4.gs",
    "Layers.gs",
    "y.togeojson.gs",
    "y.Boundary.gs",
    "Screening.gs",
    "Report.gs",
    "Main.gs",
    "Map.gs",
    "pretty_408.gs"
  ]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }

  context.fetchCalls = fetchCalls;
  context.fetchAllBatches = fetchAllBatches;
  context.driveReads = driveReads;
  context.insertedImages = insertedImages;
  context.createdTabs = createdTabs;
  return context;
}

test("logs URL Fetch attempts for batches, retries, and failed screening", () => {
  const ctx = createPerfHarness();
  const logs = [];
  const calls = [];
  ctx.Logger = { log: message => logs.push(String(message)) };
  ctx.UrlFetchApp = {
    fetch(url, options) {
      calls.push([url, options]);
      if (url === "retry") throw new Error("Request failed");
      return "response";
    },
    fetchAll(requests) {
      calls.push(requests);
      throw new Error("Batch failed");
    }
  };
  ctx.runNepaScreeningInternal_ = () => {
    const options = { method: "post" };
    assert.equal(ctx.nepaUrlFetch_("first", options), "response");
    assert.strictEqual(calls[0][1], options);
    assert.throws(() => ctx.nepaUrlFetchAll_(["a", "b", "c"]), /Batch failed/);
    ctx.nepaUrlFetch_("retry", {});
  };

  assert.throws(() => ctx.runNepaScreening({}), /Request failed/);
  assert.ok(logs.some(message => message ===
    "NEPA URL Fetch usage (this execution): 5 attempted requests; fetch calls: 2; fetchAll calls: 1."));
});

test("logs zero URL Fetch requests when screening fails before fetching", () => {
  const ctx = createPerfHarness();
  const logs = [];
  ctx.Logger = { log: message => logs.push(String(message)) };
  assert.throws(() => ctx.runNepaScreening({ preparedProjectGeoJson: {} }), /preprocessed ECZ/);
  assert.ok(logs.some(message => message.includes("0 attempted requests; fetch calls: 0; fetchAll calls: 0")));
});

test("shares the ArcGIS rate-limit pause budget across POST and GET fallbacks", () => {
  for (const getFirst of [false, true]) {
    const ctx = createPerfHarness();
    const waits = [];
    const methods = [];
    ctx.Utilities = { sleep: ms => waits.push(ms) };
    ctx.UrlFetchApp = { fetch(url, options) {
      methods.push(options.method);
      return { getResponseCode: () => 429, getContentText: () => "Too many requests" };
    } };
    const fetch = getFirst ? ctx.fetchArcGisRestResponseGetFirst : ctx.fetchArcGisRestResponse;
    assert.throws(() => fetch("https://example.test/MapServer/1/query", { f: "json" }, "json"), /HTTP 429/);
    assert.deepEqual(waits, [20000, 45000]);
    assert.deepEqual(methods, getFirst ? ["get", "get", "get", "post"] : ["post", "post", "post", "get"]);
  }
});

test("fetchSection408MurMetadata_ caches MUR service metadata across screening and pretty_408 map generation", () => {
  const ctx = createPerfHarness();
  let murFetchCount = 0;

  ctx.UrlFetchApp = {
    fetch(url) {
      ctx.fetchCalls.push(url);
      if (String(url).includes("MUR_Project_Locations")) {
        murFetchCount++;
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ layers: [{ id: 8, name: "MUR Project 1" }] })
        };
      }
      if (String(url).includes("/server/rest/info")) {
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ currentVersion: 11.1 })
        };
      }
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ objectIdFieldName: "OBJECTID", features: [] })
      };
    },
    fetchAll(batch) {
      ctx.fetchAllBatches.push(batch.map((r) => r.url));
      return batch.map(() => ({
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ objectIdFieldName: "OBJECTID", features: [] })
      }));
    }
  };

  const project = {
    features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [-81, 38] } }]
  };
  const district = { status: "YES", features: [{ properties: { district: "Huntington" } }] };
  const s408Result = ctx.runSection408Screening_(project, district);
  assert.equal(s408Result.status, "NO");
  assert.equal(murFetchCount, 1);

  const mapLayers = ctx.getSection408MapLayers_(["Huntington"], []);
  assert.equal(murFetchCount, 1);
  assert.ok(mapLayers.some((layer) => layer.name === "MUR Project 1" && layer.isMurLayer));
});

test("fetchArcGisQueryBatch parses each ArcGIS response only once across inspect, log, and fetchArcGisFeatures", () => {
  const ctx = createPerfHarness();
  const realParse = JSON.parse;
  let queryBodyParseCount = 0;

  ctx.JSON = {
    parse(text) {
      if (typeof text === "string" && text.includes('"marker":"single-parse-check"')) {
        queryBodyParseCount++;
      }
      return realParse(text);
    },
    stringify: JSON.stringify
  };

  ctx.UrlFetchApp = {
    fetchAll(batch) {
      return batch.map(() => ({
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          marker: "single-parse-check",
          objectIdFieldName: "OBJECTID",
          features: [{ attributes: { OBJECTID: 1 }, geometry: { x: -81, y: 38 } }]
        })
      }));
    }
  };

  const batchResult = ctx.fetchArcGisQueryBatch([{
    layer: { name: "Test Layer", source: "https://example.test/FeatureServer/0" },
    layerSource: "https://example.test/FeatureServer/0",
    payload: { f: "json" },
    mapKey: "k1"
  }]);

  assert.equal(queryBodyParseCount, 1);
  const features = ctx.fetchArcGisFeatures(
    batchResult[0].layerSource,
    batchResult[0].payload,
    100,
    batchResult[0].response,
    batchResult[0].parsedJson
  );
  assert.equal(features.features.length, 1);
  assert.equal(queryBodyParseCount, 1);
});

test("createMapGlyphTextBox scans slide page elements only once per template per slide", () => {
  const ctx = createPerfHarness();
  let getPageElementsCalls = 0;
  const duplicatedShapes = [];

  const templateShape = {
    duplicate() {
      const box = {
        setLeft() { return box; },
        setTop() { return box; },
        setWidth() { return box; },
        setHeight() { return box; },
        getText: () => ({ setText(v) { box.text = v; } }),
        setTitle() {},
        setDescription() {}
      };
      duplicatedShapes.push(box);
      return box;
    },
    getText: () => ({}),
    getTitle: () => ctx.NEPA_MAP_GLYPH_TEMPLATE_ALT_TEXT,
    getDescription: () => ""
  };

  const slide = {
    getPageElements() {
      getPageElementsCalls++;
      return [templateShape];
    }
  };

  for (let i = 0; i < 25; i++) {
    ctx.createMapGlyphTextBox(slide, "🐢", i * 5, 10, 12, 12);
  }

  assert.equal(getPageElementsCalls, 1);
  assert.equal(duplicatedShapes.length, 25);
});

test("createNepaGoogleDoc excludes Screening Summary and Boundary selection and repair tabs", () => {
  const ctx = createPerfHarness();
  ctx.createdTabs = [];
  ctx.NEPA_CONFIG = Object.assign({}, ctx.NEPA_CONFIG, {
    reportTemplateId: "report-tpl-id"
  });
  assert.equal(typeof ctx.appendScreeningSummaryTab, "undefined");
  assert.equal(typeof ctx.appendBoundaryProcessingTab, "undefined");
  assert.equal(typeof ctx.createReportSummaryRows, "undefined");

  function makeBody() {
    const children = [];
    const textStyle = () => ({
      setFontFamily() { return this; },
      setFontSize() { return this; },
      setBold() { return this; },
      setUnderline() { return this; }
    });
    const makePara = (txt) => ({
      text: txt,
      getType: () => "PARAGRAPH",
      asParagraph() { return this; },
      setText(v) { this.text = v; },
      getText() { return this.text; },
      setHeading() {},
      setLineSpacing() {},
      setSpacingBefore() {},
      setSpacingAfter() {},
      setIndentStart() {},
      setIndentFirstLine() {},
      editAsText: textStyle
    });
    return {
      clear() { children.length = 0; },
      setMarginLeft() {},
      setMarginRight() {},
      getNumChildren: () => children.length,
      getChild: (i) => children[i],
      removeChild: (c) => { const idx = children.indexOf(c); if (idx >= 0) children.splice(idx, 1); },
      getPageWidth: () => 612,
      getMarginLeft: () => 54,
      getMarginRight: () => 54,
      appendParagraph(txt) { const p = makePara(txt); children.push(p); return p; },
      appendListItem() {
        return {
          setGlyphType() { return this; },
          setIndentStart() { return this; },
          setIndentFirstLine() { return this; },
          setLineSpacing() { return this; },
          setSpacingBefore() { return this; },
          setSpacingAfter() { return this; },
          editAsText: textStyle
        };
      },
      appendTable(rows) {
        const makeCell = () => ({
          setPaddingTop() {},
          setPaddingBottom() {},
          setPaddingLeft() {},
          setPaddingRight() {},
          setVerticalAlignment() {},
          editAsText: textStyle,
          getNumChildren: () => 1,
          getChild: () => ({
            getType: () => "PARAGRAPH",
            asParagraph: () => makePara("")
          })
        });
        return {
          setBorderWidth() {},
          setAttributes() {},
          setColumnWidth() {},
          getNumRows: () => rows.length,
          getRow: () => ({ getCell: makeCell })
        };
      }
    };
  }

  const mainBody = makeBody();
  ctx.Utilities = {
    newBlob: (data, contentType, name) => ({ data, contentType, name })
  };
  ctx.DriveApp = {
    getFolderById: (id) => ({ getId: () => id }),
    getFileById: () => ({ makeCopy: (name) => ({ getId: () => "doc-1", getName: () => name }) })
  };
  ctx.moveDriveFileToFolder = () => {};
  ctx.DocumentApp = {
    ParagraphHeading: { TITLE: "TITLE", HEADING1: "HEADING1", HEADING2: "HEADING2" },
    ElementType: { PARAGRAPH: "PARAGRAPH", TABLE: "TABLE" },
    VerticalAlignment: { CENTER: "CENTER" },
    GlyphType: { BULLET: "BULLET" },
    openById: () => ({
      getId: () => "doc-1",
      getUrl: () => "https://docs.example/doc-1",
      getName: () => "Report",
      getBody: () => mainBody,
      saveAndClose() {}
    })
  };
  ctx.Docs = {
    Documents: {
      batchUpdate(req) {
        if (req.requests[0] && req.requests[0].addDocumentTab) {
          ctx.createdTabs.push(req.requests[0].addDocumentTab.tabProperties.title);
          return { replies: [{ addDocumentTab: { tabProperties: { tabId: "extra-tab" } } }] };
        }
        return {};
      },
      get: () => ({
        tabs: [
          { tabProperties: { tabId: "main-tab" }, documentTab: { body: { content: [] } } }
        ]
      })
    }
  };

  ctx.createNepaGoogleDoc({
    projectName: "Section 408 Project",
    metadata: { countyNames: ["Kanawha"], center: [-81.5, 38.3] },
    results: [{ name: "Section 408 - USACE", status: "NO", features: [], districts: [] }]
  }, "folder-id");

  assert.deepEqual(ctx.createdTabs, []);
});

test("simplifyScreenPath_ and drawPolygonScanLines viewport culling reduce redundant vector segments", () => {
  const ctx = createPerfHarness();
  const drawnLines = [];
  const slide = {
    insertLine(_cat, x1, y1, x2, y2) {
      drawnLines.push({ x1, y1, x2, y2 });
      return { getLineFill: () => ({ setSolidFill() {} }), setWeight() {}, setDashStyle() {} };
    }
  };
  ctx.SlidesApp = { LineCategory: { STRAIGHT: "STRAIGHT" }, DashStyle: { DASH: "DASH" } };
  ctx.NEPA_CONFIG = Object.assign({}, ctx.NEPA_CONFIG, { pageContentOffsetX: 0, pageContentOffsetY: 0 });

  const denseLine = [];
  for (let i = 0; i <= 100; i++) {
    denseLine.push([i * 0.2, 50]);
  }
  const drawn = { segments: 0, reachedLimit: false };
  ctx.drawMapPath(slide, denseLine, false, [0, 0, 100, 100], 100, 100, { color: "#000000", width: 1 }, drawn);
  assert.ok(drawnLines.length < 20, "Expected sub-pixel vertices to collapse from 100 down to <= 12 segments");
  assert.equal(drawnLines[0].x1, 0);
  assert.equal(drawnLines[drawnLines.length - 1].x2, 20);

  const lineCountBefore = drawnLines.length;
  const giantDrawn = { segments: 0, reachedLimit: false };
  ctx.drawPolygonScanLines(
    slide,
    [[[-100, -100], [200, -100], [200, 200], [-100, 200], [-100, -100]]],
    [0, 0, 1, 1],
    100,
    100,
    0,
    10,
    "#FF0000",
    1,
    giantDrawn
  );
  assert.ok(drawnLines.length - lineCountBefore <= 11);
});

test("createSection408SlidesMap batches Section 408 vectors and markers via Slides.Presentations.batchUpdate", () => {
  const ctx = createPerfHarness();
  ctx.NEPA_CONFIG = Object.assign({}, ctx.NEPA_CONFIG, {
    slidesTemplateId: "tpl-id",
    mapWidthPt: 540,
    mapHeightPt: 622.8,
    pageContentOffsetX: 18,
    pageContentOffsetY: 18
  });

  const restRequests = [];
  let vectorSlidesAppLines = 0;
  let saveCount = 0;

  const makeParagraphStyle = () => ({
    setParagraphAlignment() { return this; },
    setSpaceAbove() { return this; },
    setSpaceBelow() { return this; }
  });
  const makeTextRange = () => ({
    setText() { return this; },
    setFontFamily() { return this; },
    setFontSize() { return this; },
    setBold() { return this; },
    setForegroundColor() { return this; },
    getTextStyle() { return this; },
    getParagraphs: () => [{
      getRange: () => ({
        getTextStyle: () => makeTextRange(),
        getParagraphStyle: () => makeParagraphStyle()
      })
    }]
  });

  const templateElements = [
    {
      getObjectId: () => "tpl-offscreen",
      getTitle: () => ctx.NEPA_MAP_GLYPH_TEMPLATE_ALT_TEXT,
      getDescription: () => "",
      getText: () => makeTextRange(),
      duplicate: () => ({})
    },
    {
      getObjectId: () => "tpl-legend",
      getTitle: () => ctx.NEPA_MAP_LEGEND_GLYPH_TEMPLATE_ALT_TEXT,
      getDescription: () => "",
      getText: () => makeTextRange(),
      duplicate() {
        const box = {
          setLeft() { return box; },
          setTop() { return box; },
          setWidth() { return box; },
          setHeight() { return box; },
          setTitle() {},
          setDescription() {},
          setContentAlignment() {},
          getFill: () => ({ setTransparent() {}, setSolidFill() {} }),
          getBorder: () => ({ getLineFill: () => ({ setSolidFill() {} }), setWeight() {}, setDashStyle() {} }),
          getText: () => makeTextRange()
        };
        return box;
      }
    }
  ];

  let inLegendOrFooter = false;
  const makeSlide = () => ({
    getObjectId: () => "s408-slide",
    getPageElements: () => templateElements,
    insertImage() {
      const img = {
        getWidth: () => 100,
        getHeight: () => 50,
        setLeft() { return img; },
        setTop() { return img; },
        setWidth() { return img; },
        setHeight() { return img; }
      };
      return img;
    },
    insertShape() {
      inLegendOrFooter = true;
      return {
        getFill: () => ({ setTransparent() {}, setSolidFill() {} }),
        getBorder: () => ({ getLineFill: () => ({ setSolidFill() {} }), setWeight() {}, setDashStyle() {} }),
        setRotation() { return this; }
      };
    },
    insertLine() {
      if (!inLegendOrFooter) vectorSlidesAppLines++;
      return { getLineFill: () => ({ setSolidFill() {} }), setWeight() {}, setDashStyle() {} };
    },
    insertTextBox() {
      return {
        getFill: () => ({ setTransparent() {}, setSolidFill() {} }),
        getBorder: () => ({ getLineFill: () => ({ setSolidFill() {} }), setWeight() {} }),
        setContentAlignment() {},
        getText: () => makeTextRange()
      };
    }
  });

  const makePres = () => {
    const slide = makeSlide();
    return {
      getId: () => "s408-map-id",
      getSlides: () => [slide],
      getSlideById: () => slide,
      saveAndClose() { saveCount++; }
    };
  };

  ctx.DriveApp = {
    getFolderById: (id) => ({ getId: () => id }),
    getFileById: () => ({
      makeCopy: (name) => ({
        getId: () => "s408-map-id",
        getUrl: () => "https://slides.example/s408",
        getName: () => name
      })
    })
  };
  ctx.SlidesApp = {
    PredefinedLayout: { BLANK: "BLANK" },
    ShapeType: { RECTANGLE: "RECTANGLE", ELLIPSE: "ELLIPSE", TRIANGLE: "TRIANGLE", UP_ARROW: "UP_ARROW" },
    LineCategory: { STRAIGHT: "STRAIGHT" },
    DashStyle: { DASH: "DASH", DOT: "DOT", SOLID: "SOLID" },
    ContentAlignment: { MIDDLE: "MIDDLE" },
    ParagraphAlignment: { CENTER: "CENTER" },
    openById: () => makePres()
  };
  ctx.Slides = {
    Presentations: {
      get: () => ({ slides: [] }),
      batchUpdate(body) {
        restRequests.push(...body.requests);
        return {};
      }
    }
  };
  ctx.createSection408BufferCollection_ = () => ({
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [[[-81.05, 37.98], [-80.95, 37.98], [-80.95, 38.07], [-81.05, 38.07], [-81.05, 37.98]]]
      }
    }]
  });
  ctx.moveDriveFileToFolder = () => {};
  const handleMapUrlFetch = (url) => {
    if (url.includes("/export") || url.includes("WVDOH.png")) {
      let name = "";
      return {
        getResponseCode: () => 200,
        getContentText: () => "",
        getBlob: () => ({
          getContentType: () => "image/png",
          getName: () => name,
          setName(n) { name = n; return this; }
        })
      };
    }
    if (url.includes("MUR_Project_Locations") && !url.includes("/query")) {
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ layers: [{ id: 8, name: "MUR Project 1" }] })
      };
    }
    return {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({
        objectIdFieldName: "OBJECTID",
        geometryType: url.includes("Public_408_Map_Viewer_WFL1/FeatureServer/0") ? "esriGeometryPolygon" : "esriGeometryPoint",
        features: url.includes("Public_408_Map_Viewer_WFL1/FeatureServer/0")
          ? [{ attributes: { OBJECTID: 1 }, geometry: { rings: [[[-81.05, 38.0], [-80.95, 38.0], [-80.95, 38.05], [-81.05, 38.05], [-81.05, 38.0]]] } }]
          : []
      })
    };
  };
  ctx.UrlFetchApp = {
    fetch: (url) => handleMapUrlFetch(url),
    fetchAll: (batch) => batch.map((r) => handleMapUrlFetch(r.url))
  };

  ctx.createSection408SlidesMap({
    projectName: "S408 REST Map",
    project: {
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        properties: {},
        geometry: { type: "Point", coordinates: [-81.0, 38.02] }
      }]
    },
    metadata: { bbox: [-81.1, 37.95, -80.9, 38.1], countyNames: ["Kanawha"] },
    results: [{
      name: "Section 408 - USACE",
      status: "NO",
      districts: [{ name: "Huntington", matches: [], errors: [] }]
    }]
  }, "folder-id");

  assert.equal(vectorSlidesAppLines, 0);
  assert.ok(restRequests.some((r) => r.createLine));
  assert.ok(restRequests.some((r) => r.createShape));
  assert.ok(saveCount >= 2);
});

test("addMapLegend places all 4 font glyphs using Legend_Box_No_Padding_DO_NOT_RESIZE with zero resizing and 7pt font", () => {
  const ctx = createPerfHarness();
  const insertedTextBoxes = [];
  const duplicatedLegendGlyphs = [];
  const makeParagraphStyle = () => ({
    setParagraphAlignment(v) { this.paragraphAlignment = v; return this; },
    setSpaceAbove(v) { this.spaceAbove = v; return this; },
    setSpaceBelow(v) { this.spaceBelow = v; return this; }
  });
  const makeTextRange = (record) => ({
    setText(v) { record.text = v; return this; },
    setFontFamily(v) { record.fontFamily = v; return this; },
    setFontSize(v) { record.fontSize = v; return this; },
    setBold(v) { record.bold = v; return this; },
    setForegroundColor(v) { record.color = v; return this; },
    getTextStyle() { return this; },
    getParagraphs: () => [{
      getRange: () => ({
        getTextStyle: () => makeTextRange(record),
        getParagraphStyle: () => makeParagraphStyle()
      })
    }]
  });

  const legendTemplate = {
    getObjectId: () => "tpl-legend",
    getTitle: () => ctx.NEPA_MAP_LEGEND_GLYPH_TEMPLATE_ALT_TEXT,
    getDescription: () => "",
    getText: () => makeTextRange({}),
    duplicate() {
      const boxRecord = {
        width: 12,
        height: 12,
        padding: 0,
        resized: false,
        setLeft(v) { boxRecord.left = v; return this; },
        setTop(v) { boxRecord.top = v; return this; },
        getWidth: () => boxRecord.width,
        getHeight: () => boxRecord.height,
        setWidth() { boxRecord.resized = true; return this; },
        setHeight() { boxRecord.resized = true; return this; },
        setTitle() {},
        setDescription() {},
        setContentAlignment() {},
        getFill: () => ({ setTransparent() {}, setSolidFill() {} }),
        getBorder: () => ({ getLineFill: () => ({ setSolidFill() {} }), setWeight() {}, setDashStyle() {} }),
        getText: () => makeTextRange(boxRecord)
      };
      duplicatedLegendGlyphs.push(boxRecord);
      return boxRecord;
    }
  };

  const slide = {
    getPageElements: () => [legendTemplate],
    insertShape: () => ({
      getFill: () => ({ setTransparent() {}, setSolidFill() {} }),
      getBorder: () => ({ getLineFill: () => ({ setSolidFill() {} }), setWeight() {}, setDashStyle() {} })
    }),
    insertTextBox(text) {
      const rec = { text };
      insertedTextBoxes.push(rec);
      return {
        getFill: () => ({ setTransparent() {} }),
        setContentAlignment() {},
        getText: () => makeTextRange(rec)
      };
    }
  };

  ctx.SlidesApp = {
    ShapeType: { RECTANGLE: "RECTANGLE" },
    ContentAlignment: { MIDDLE: "MIDDLE" },
    ParagraphAlignment: { CENTER: "CENTER" }
  };

  const glyphEntries = [
    {
      label: "LWCF Projects",
      symbol: { kind: "glyph-point", glyph: "🏞︎", fontFamily: "Noto Sans Symbols 2", color: "#4169E1", bold: true }
    },
    {
      label: "USGS Cemeteries",
      symbol: { kind: "glyph-point", glyph: "🪦", fontFamily: "Noto Sans Symbols 2", color: "#007AC2", bold: true }
    },
    {
      label: "Cemeteries Point",
      symbol: { kind: "glyph-point", glyph: "🪦", fontFamily: "Noto Sans Symbols 2", color: "#E600A9", bold: true }
    },
    {
      label: "High Box Turtle Crossing Risk",
      symbol: { kind: "glyph-line", glyph: "🐢", fontFamily: "Noto Emoji", color: "#FF7100", bold: true }
    }
  ];

  ctx.addMapLegend(slide, glyphEntries, 300, 300);

  assert.equal(duplicatedLegendGlyphs.length, 4);
  assert.deepEqual(insertedTextBoxes.map((b) => b.text), glyphEntries.map((e) => e.label));
  duplicatedLegendGlyphs.forEach((box, idx) => {
    assert.equal(box.resized, false);
    assert.equal(box.padding, 0);
    assert.equal(box.fontSize, 7);
    assert.equal(box.text, glyphEntries[idx].symbol.glyph);
    const cell = ctx.mapLegendCellForIndex(idx, 4, 3);
    const rowY = 300 - (8 + 2 * 10) + 4 + cell.row * 10;
    const x = 7 + cell.column * 100;
    assert.equal(box.left, ctx.pageContentX(x + (10 - 12) / 2));
    assert.equal(box.top, ctx.pageContentY(rowY + (10 - 12) / 2));
  });
});

test("MapServer export parameters and drawn vector/raster coordinates align in EPSG:3857 without edge drift", () => {
  const ctx = createPerfHarness();
  const layout = ctx.getNepaMapLayout();
  const extent = ctx.mapExtentForRadiusMiles([-81.05, 38.45, -80.95, 38.55], 5);
  const exportParams = ctx.createArcGisExportParams_(extent, true, "1", null, null);

  assert.equal(exportParams.bboxSR, "4326");
  assert.equal(exportParams.imageSR, "3857");
  const [exportW, exportH] = exportParams.size.split(",").map(Number);
  assert.ok(Math.abs((exportW / exportH) - (layout.width / layout.height)) < 1e-9);

  const sw = ctx.mapCoordinateToSlide([extent[0], extent[1]], extent, layout.width, layout.height);
  const ne = ctx.mapCoordinateToSlide([extent[2], extent[3]], extent, layout.width, layout.height);
  const centerCoord = [
    (extent[0] + extent[2]) / 2,
    ctx.webMercatorYToLat_((ctx.latToWebMercatorY_(extent[1]) + ctx.latToWebMercatorY_(extent[3])) / 2)
  ];
  const centerPt = ctx.mapCoordinateToSlide(centerCoord, extent, layout.width, layout.height);
  assert.ok(Math.abs(sw.x - 0) < 0.05);
  assert.ok(Math.abs(sw.y - layout.height) < 0.05);
  assert.ok(Math.abs(ne.x - layout.width) < 0.05);
  assert.ok(Math.abs(ne.y - 0) < 0.05);
  assert.ok(Math.abs(centerPt.x - layout.width / 2) < 1e-6);
  assert.ok(Math.abs(centerPt.y - layout.height / 2) < 1e-6);

  const roundTrip = ctx.slidePointToLonLat_(123.4, 512.7, extent, layout.width, layout.height);
  const backToSlide = ctx.mapCoordinateToSlide(roundTrip, extent, layout.width, layout.height);
  assert.ok(Math.abs(backToSlide.x - 123.4) < 1e-6);
  assert.ok(Math.abs(backToSlide.y - 512.7) < 1e-6);

  const fitted = ctx.fitMapExtentBbox(-81.0, 38.5, 16093.44, layout.width, layout.height);
  const metersPerInch = ctx.calculateMapScaleMetersPerInch(fitted, layout.width / 72);
  const scaleSpanMeters = metersPerInch * (layout.width / 72);
  assert.ok(Math.abs(scaleSpanMeters - 16093.44) < 0.01);
});

test("arcGisProjectQueryTasks caches Esri geometry serialization across layers", () => {
  const ctx = createPerfHarness();
  let stringifyGeomCalls = 0;
  const realStringify = JSON.stringify;
  ctx.JSON = {
    parse: JSON.parse,
    stringify(val) {
      if (val && typeof val === "object" && (val.rings || val.paths || typeof val.x === "number")) {
        stringifyGeomCalls++;
      }
      return realStringify(val);
    }
  };

  const project = {
    features: [{
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [[[-81.5, 38.2], [-81.4, 38.2], [-81.4, 38.3], [-81.5, 38.3], [-81.5, 38.2]]]
      }
    }]
  };

  for (let i = 0; i < 15; i++) {
    ctx.arcGisProjectQueryTasks(
      { name: "Layer " + i, source: "https://example.test/FeatureServer/" + i },
      project,
      {}
    );
  }
  assert.equal(stringifyGeomCalls, 1);
});

test("fetchArcGisFeaturesByObjectIds batches >1000 object IDs with UrlFetchApp.fetchAll and validates completeness", () => {
  const ctx = createPerfHarness();
  const objectIds = Array.from({ length: 1200 }, (_, i) => i + 1);
  ctx.UrlFetchApp = {
    fetch(url, options) {
      assert.equal(options.payload.returnIdsOnly, "true");
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ objectIdFieldName: "OBJECTID", objectIds })
      };
    },
    fetchAll(batch) {
      ctx.fetchAllBatches.push(batch.map((req) => req.url));
      return batch.map((req) => {
        const ids = String(req.payload.objectIds).split(",").map(Number);
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({
            features: ids.map((id) => ({ attributes: { OBJECTID: id } }))
          })
        };
      });
    }
  };

  const out = ctx.fetchArcGisFeaturesByObjectIds("https://example.test/MapServer/0", { f: "json" }, 5000);
  assert.equal(out.features.length, 1200);
  assert.equal(out.truncated, false);
  assert.equal(ctx.fetchAllBatches.length, 1);
  assert.equal(ctx.fetchAllBatches[0].length, 2);
});

test("screening queries use minimal outFields and returnGeometry flags for Section 408 project metadata layers", () => {
  const ctx = createPerfHarness();
  const project = {
    features: [{
      type: "Feature",
      properties: {},
      geometry: { type: "Point", coordinates: [-81.5, 38.3] }
    }]
  };

  const getLayer = (name) => ctx.NEPA_LAYER_REGISTRY.layers.find((l) => l.name === name);

  const countyTask = ctx.arcGisProjectQueryTasks(getLayer("County"), project, {})[0];
  assert.equal(countyTask.payload.returnGeometry, "false");
  assert.equal(countyTask.payload.outFields, "county_name,OBJECTID");

  const usaceTask = ctx.arcGisProjectQueryTasks(getLayer("USACE_Districts"), project, {})[0];
  assert.equal(usaceTask.payload.returnGeometry, "false");
  assert.equal(usaceTask.payload.outFields, "district,symbol,OBJECTID");

  const qqTask = ctx.arcGisProjectQueryTasks(getLayer("Quarter Quad"), project, {})[0];
  assert.equal(qqTask.payload.returnGeometry, "false");
  assert.equal(qqTask.payload.outFields, "CELL_NAME,OBJECTID");

  const summary = ctx.summarizeProject(project, [
    { name: "County", status: "YES", features: [{ properties: { county_name: "KANAWHA" } }] },
    { name: "Quarter Quad", status: "YES", features: [{ properties: { CELL_NAME: "Charleston West" } }] },
    { name: "USACE_Districts", status: "YES", features: [{ properties: { district: "Huntington" } }] }
  ]);
  assert.deepEqual(Array.from(summary.quadrangles), ["Charleston West"]);
  assert.deepEqual(Array.from(summary.countyNames), ["Kanawha"]);
  assert.deepEqual(Array.from(summary.usaceDistrictNames), ["Huntington"]);
});

test("addNepaMapFooter omits county name from central info box on Section 408 Map", () => {
  const ctx = createPerfHarness();
  ctx.NEPA_CONFIG = Object.assign({}, ctx.NEPA_CONFIG, {
    mapWidthPt: 540,
    mapHeightPt: 622.8,
    pageContentOffsetX: 18,
    pageContentOffsetY: 18
  });
  ctx.SlidesApp = {
    ShapeType: { RECTANGLE: "RECTANGLE" },
    LineCategory: { STRAIGHT: "STRAIGHT" },
    ContentAlignment: { MIDDLE: "MIDDLE" }
  };
  ctx.addCountyInset = () => {};
  ctx.drawMapNorthArrow = () => {};
  const textBoxes = [];
  const makeParagraph = () => ({
    getRange: () => ({
      getTextStyle() {
        const s = { setFontSize() { return s; }, setBold() { return s; }, setFontFamily() { return s; } };
        return s;
      }
    })
  });
  const slide = {
    insertShape() {
      return {
        getFill: () => ({ setTransparent() {}, setSolidFill() {} }),
        getBorder: () => ({ getLineFill: () => ({ setSolidFill() {} }), setWeight() {} })
      };
    },
    insertLine() {
      return { getLineFill: () => ({ setSolidFill() {} }), setWeight() {} };
    },
    insertImage() {
      const img = { getWidth: () => 100, getHeight: () => 50, setLeft() { return img; }, setTop() { return img; }, setWidth() { return img; }, setHeight() { return img; } };
      return img;
    },
    insertTextBox(text) {
      textBoxes.push(text);
      const lineCount = String(text).split("\n").length;
      return {
        getFill: () => ({ setTransparent() {} }),
        setContentAlignment() {},
        getText: () => ({
          getTextStyle() {
            const s = { setFontFamily() { return s; }, setFontSize() { return s; }, setBold() { return s; } };
            return s;
          },
          getParagraphs: () => Array.from({ length: lineCount }, makeParagraph)
        })
      };
    }
  };
  const prefetchedAssets = {
    footerLogo: {
      response: {
        getResponseCode: () => 200,
        getBlob: () => ({ getContentType: () => "image/png" })
      }
    }
  };
  const analysis = {
    projectName: "Elk River Bridge Replacement",
    stateProjectNumber: "S320-79-12.34",
    federalProjectNumber: "STBG-0079(123)D",
    metadata: { countyNames: ["Kanawha"] }
  };

  ctx.addNepaMapFooter(slide, analysis, [], "Section 408 Map - Huntington District (5-Mile Buffer)", prefetchedAssets);
  assert.equal(
    textBoxes[0],
    "Elk River Bridge Replacement\nState Project No. S320-79-12.34\nFederal Project No. STBG-0079(123)D\nSection 408 Map - Huntington District (5-Mile Buffer)"
  );
  assert.equal(textBoxes[1], "KANAWHA COUNTY");
});
