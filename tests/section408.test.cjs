const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

function harness(options = {}) {
  const requests = [];
  const context = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "" }) },
    Logger: { log() {} },
    DocumentApp: { GlyphType: { BULLET: "bullet" } }
  });
  for (const file of ["UrlFetch.gs", "Layers.gs", "Screening.gs", "Report.gs"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context);
  }
  function response(body) {
    return { getResponseCode: () => 200, getContentText: () => JSON.stringify(body) };
  }
  function handleMockQueryRequest(rawUrl, request) {
    const url = String(rawUrl || "").split("?")[0];
    const reqRecord = Object.assign({ url: rawUrl }, request);
    requests.push(reqRecord);
    if (url === context.NEPA_LAYER_REGISTRY.section408.murService) {
      return response(options.murMetadata || { layers: [{ id: 8, name: "MUR Project" }] });
    }
    if (url.includes("/server/rest/info")) {
      return response({ currentVersion: 11.1 });
    }
    if (options.fail && String(rawUrl).includes(options.fail)) {
      return response({ error: { message: "Unavailable" } });
    }
    let features = [];
    if (options.districtLookup && url.includes("DistrictLocator")) {
      features = options.districtLookup.map((district, index) => ({
        attributes: { OBJECTID: index + 1, district }
      }));
    } else if (options.match && url.includes(options.match)) {
      const items = options.featuresList || (options.attributesList || [
        options.attributes || { OBJECTID: 7, NAME: "Test Project" }
      ]).map((attributes) => ({ attributes }));
      features = items;
    }
    const objectIdFieldName = url.includes("Public_408_Map_Viewer_WFL1/FeatureServer/1/query")
      ? "FID" : "OBJECTID";
    return response({ objectIdFieldName, features });
  }
  context.UrlFetchApp = {
    fetch(url, request) {
      return handleMockQueryRequest(url, request);
    },
    fetchAll(batch) {
      return batch.map((request) => handleMockQueryRequest(request.url, request));
    }
  };
  const project = {
    features: [{ type: "Feature", geometry: { type: "Point", coordinates: [-81, 38] } }]
  };
  const district = (names) => ({
    status: "YES", features: names.map((name) => ({ properties: { district: name } }))
  });
  return { context, project, district, requests };
}

function reportOutput(context, result) {
  const lines = [];
  const links = [];
  const builder = {
    addParagraph(text, _style, _size, _bold, formatting) {
      lines.push(text);
      if (formatting && Array.isArray(formatting.links)) {
        formatting.links.forEach((link) => {
          if (link && link.url) links.push(link.url);
        });
      }
      if (formatting && formatting.linkUrl) {
        links.push(formatting.linkUrl);
      }
    },
    addBullet(text) {
      lines.push(text);
    }
  };
  context.appendReportLayerResult(builder, result, false);
  return { lines, links };
}

test("screens Huntington layers and MUR within five miles and lists matching features", () => {
  const h = harness({ match: "Public_408_Map_Viewer_WFL1/FeatureServer/0" });
  const result = h.context.runSection408Screening_(h.project, h.district(["Huntington"]));
  assert.equal(result.status, "YES");
  assert.equal(result.districts[0].matches[0].features[0].properties.NAME, "Test Project");
  const queries = h.requests.filter((request) => request.payload && request.payload.geometry);
  assert.equal(queries.length, 12);
  assert.ok(queries.some((request) => request.url.includes("MUR_Project_Locations/FeatureServer/8/query")));
  assert.ok(queries.every((request) =>
    request.payload.distance === 5 && request.payload.units === "esriSRUnit_StatuteMile" &&
    request.payload.returnGeometry === "true" &&
    request.payload.geometryPrecision === "7"
  ));
  assert.ok(!queries.some((request) => request.url.includes("USACE_LRP_LPP_Buffers")));
  const report = reportOutput(h.context, result);
  assert.ok(report.lines.some((line) => line.includes("Send a letter to the Huntington District")));
  assert.ok(report.lines.some((line) => line.includes("Test Project")));
  assert.equal(report.links.length, 0);
});

test("requests the selected fields for each Section 408 layer", () => {
  const h = harness();
  const result = h.context.runSection408Screening_(h.project, h.district(["Huntington", "Pittsburgh"]));
  assert.equal(result.status, "NO");
  const expected = {
    "Public_408_Map_Viewer_WFL1/FeatureServer/0": "Name,OBJECTID",
    "Public_408_Map_Viewer_WFL1/FeatureServer/1": "ID,gnis_name,FID",
    "Floodwall%20and%20Levee%20Buffers/FeatureServer/0": "*",
    "Corps_Project_Notebook/FeatureServer/0": "Name,ProjectID,OBJECTID",
    "Corps_Project_Notebook/FeatureServer/1": "Name,ProjectID,OBJECTID",
    "NLD/Public/MapServer/10": "Closure_ID,Closure_Name,OBJECTID",
    "NLD/Public/MapServer/7": "ALIGN_ID,ALIGN_TYPE,OBJECTID",
    "NLD/Public/MapServer/12": "FLOODWALL_ID,COMMUNITY_NAMES,SPONSORS,OBJECTID",
    "NLD/Public/MapServer/16": "LEVEED_ID,COMMUNITY_NAMES,LEVEED_AREA_METHOD,OBJECTID",
    "National_Inventory_of_Dams_Public_Service/FeatureServer/0": "NIDID,NAME,OBJECTID",
    "REMIS/cwldm/FeatureServer/4": "LANDPARCELIDPK,OBJECTID",
    "USACE_LRP_LPP_Buffers/FeatureServer/0": "LFPP_Name,OBJECTID",
    "USACE_LRP_LPP_Buffers/FeatureServer/1": "LFPP_Name,OBJECTID",
    "MUR_Project_Locations/FeatureServer/8": "*"
  };
  const queries = h.requests.filter((request) => request.payload && request.payload.geometry);
  assert.equal(queries.length, Object.keys(expected).length);
  for (const [source, fields] of Object.entries(expected)) {
    const request = queries.find((item) => item.url.includes(source));
    assert.ok(request, source);
    assert.equal(request.payload.outFields, fields, source);
  }
});

test("reports only selected fields, matching attribute names case-insensitively", () => {
  const h = harness({
    match: "Corps_Project_Notebook/FeatureServer/0",
    attributes: {
      OBJECTID: 7, NAME: "Project A", projectid: "P-34", other: "Not requested"
    }
  });
  const result = h.context.runSection408Screening_(h.project, h.district(["Pittsburgh"]));
  assert.equal(result.status, "YES");
  const report = reportOutput(h.context, result);
  const detail = report.lines.find((line) => line.includes("P-34"));
  assert.ok(detail.includes("Project A"));
  assert.ok(detail.includes("P-34"));
  assert.ok(!detail.includes("Not requested"));
  assert.ok(!detail.includes("Object ID"));
});

test("groups land parcel features by the first ID component without listing individual parcels", () => {
  const attributesList = Array.from({ length: 732 }, (_, index) => ({
    OBJECTID: index + 1, LANDPARCELIDPK: "BSABBF-LP-" + (index + 1)
  }));
  attributesList.push(
    { OBJECTID: 733, landparcelidpk: "OTHER-LP-1" },
    { OBJECTID: 734, LANDPARCELIDPK: "OTHER-LP-1" },
    { OBJECTID: 735, LANDPARCELIDPK: null },
    { OBJECTID: 736, LANDPARCELIDPK: "-LP-2" }
  );
  const h = harness({ match: "REMIS/cwldm/FeatureServer/4", attributesList });
  const result = h.context.runSection408Screening_(h.project, h.district(["Pittsburgh"]));
  assert.equal(result.status, "YES");
  const lines = reportOutput(h.context, result).lines;
  assert.ok(lines.includes("BSABBF: 732 parcels"));
  assert.ok(lines.includes("OTHER: 2 parcels"));
  assert.ok(lines.includes("Unknown (missing or invalid LANDPARCELIDPK): 2 parcels"));
  assert.ok(!lines.some((line) => line.includes("BSABBF-LP-")));
});

test("keeps distinct features with identical selected fields and deduplicates overlapping searches", () => {
  const h = harness({
    match: "USACE_LRP_LPP_Buffers/FeatureServer/0",
    attributesList: [{ OBJECTID: 1, LFPP_Name: "Project" }, { OBJECTID: 2, LFPP_Name: "Project" }]
  });
  h.project.features.push(h.project.features[0]);
  const result = h.context.runSection408Screening_(h.project, h.district(["Pittsburgh"]));
  assert.equal(result.status, "YES");
  assert.equal(result.features.length, 2);
  const lines = reportOutput(h.context, result).lines.filter((line) => line.includes("Lfpp Name: Project"));
  assert.equal(lines.length, 2);
  assert.ok(lines.every((line) => !line.includes("Object ID")));
});

test("uses FID to distinguish Section 10 waterways with identical selected fields", () => {
  const h = harness({
    match: "Public_408_Map_Viewer_WFL1/FeatureServer/1",
    attributesList: [{ FID: 1, ID: 42, gnis_name: "River" }, { FID: 2, ID: 42, gnis_name: "River" }]
  });
  h.project.features.push(h.project.features[0]);
  const result = h.context.runSection408Screening_(h.project, h.district(["Huntington"]));
  assert.equal(result.status, "YES");
  assert.equal(result.features.length, 2);
  const lines = reportOutput(h.context, result).lines.filter((line) => line.includes("River"));
  assert.equal(lines.length, 2);
  assert.ok(lines.every((line) => !line.includes("Fid:")));
});

test("retains all LRH BufferedFeatures attributes", () => {
  const h = harness({
    match: "Floodwall%20and%20Levee%20Buffers/FeatureServer/0",
    attributes: { OBJECTID: 7, BUFF_DIST: 5, AnalysisArea: "Area A", extra: "Extra" }
  });
  const result = h.context.runSection408Screening_(h.project, h.district(["Huntington"]));
  assert.equal(result.status, "YES");
  const detail = reportOutput(h.context, result).lines.find((line) => line.includes("Area A"));
  assert.ok(detail.includes("5"));
  assert.ok(detail.includes("7"));
  assert.ok(detail.includes("Extra"));
});

test("reports only Pittsburgh map links for a clear Pittsburgh screening", () => {
  const h = harness();
  const result = h.context.runSection408Screening_(h.project, h.district(["LRP"]));
  assert.equal(result.status, "NO");
  const pittsburghQueries = h.requests.filter((request) => request.payload && request.payload.geometry);
  assert.equal(pittsburghQueries.length, 5);
  const report = reportOutput(h.context, result);
  assert.ok(report.lines.some((line) => line.includes("No 408 concerns within 5 miles")));
  assert.deepEqual(report.links, [
    "https://lrp.maps.arcgis.com/apps/dashboards/88c5a93c88b44fa9a6729234ff5e0c37#",
    "https://geospatial.sec.usace.army.mil/arcgis/apps/experiencebuilder/experience/?id=539d92557af94da98311fec802cbdbe4"
  ]);
});

test("handles both districts and queries shared layers once", () => {
  const h = harness();
  const result = h.context.runSection408Screening_(h.project, h.district(["LRH", "Pittsburgh"]));
  assert.equal(result.status, "NO");
  const queries = h.requests.filter((request) => request.payload && request.payload.geometry);
  assert.equal(queries.length, 14);
  const report = reportOutput(h.context, result);
  assert.equal(report.links.length, 3);
  assert.equal(report.links[0], "https://experience.arcgis.com/experience/8c23108a0d9c4aa0bf2d430f3463c562/page/408-Viewer?views=Layers");
  assert.ok(report.lines.includes("Huntington District"));
  assert.ok(report.lines.includes("Pittsburgh District"));
});

test("reports a match in one district and only the other district's map links", () => {
  const h = harness({ match: "Public_408_Map_Viewer_WFL1/FeatureServer/0" });
  const result = h.context.runSection408Screening_(h.project, h.district(["Huntington", "Pittsburgh"]));
  const report = reportOutput(h.context, result);
  assert.equal(result.status, "YES");
  assert.ok(report.lines.some((line) => line.includes("Send a letter to the Huntington District")));
  assert.equal(report.links.length, 2);
  assert.ok(report.links.every((url) => !url.includes("8c23108a0d9c4aa0bf2d430f3463c562")));
});

test("incomplete layer or district results never produce a clear finding", () => {
  const h = harness({ fail: "USACE_LRP_LPP_Buffers/FeatureServer/0" });
  const result = h.context.runSection408Screening_(h.project, h.district(["Pittsburgh"]));
  assert.equal(result.status, "ERROR");
  const report = reportOutput(h.context, result);
  assert.ok(report.lines.some((line) => line.includes("CHECK MANUALLY")));
  assert.ok(!report.lines.some((line) => line.includes("No 408 concerns")));
  assert.equal(report.links.length, 0);
  assert.equal(h.context.runSection408Screening_(h.project, { status: "ERROR" }).status, "ERROR");
  assert.equal(h.context.runSection408Screening_(h.project, h.district([""])).status, "ERROR");
});

test("preserves found features but flags incomplete MUR metadata", () => {
  const h = harness({
    murMetadata: { layers: [] },
    match: "Public_408_Map_Viewer_WFL1/FeatureServer/0"
  });
  const result = h.context.runSection408Screening_(h.project, h.district(["Huntington"]));
  assert.equal(result.status, "ERROR");
  const report = reportOutput(h.context, result);
  assert.ok(report.lines.some((line) => line.includes("CHECK MANUALLY")));
  assert.ok(report.lines.some((line) => line.includes("Test Project")));
  assert.ok(report.lines.some((line) => line.includes("Send a letter to the Huntington District")));
});

test("rejects incomplete feature pages and incomplete object-ID batches", () => {
  const h = harness();
  const response = (body) => ({
    getResponseCode: () => 200, getContentText: () => JSON.stringify(body)
  });
  h.context.fetchArcGisRestResponse = () => response({ exceededTransferLimit: true, features: [] });
  assert.throws(() => h.context.fetchArcGisFeatures("https://example.test/FeatureServer/0", {}, 5),
    /incomplete feature set/);
  h.context.fetchArcGisRestResponse = (_url, payload) => payload.returnIdsOnly
    ? response({ objectIdFieldName: "OBJECTID", objectIds: [1, 2] })
    : response({ features: [{ attributes: { OBJECTID: 1 } }] });
  assert.throws(() => h.context.fetchArcGisFeaturesByObjectIds("https://example.test/FeatureServer/0", {}, 5),
    /omitted requested features/);
  h.context.fetchArcGisRestResponse = (_url, payload) => payload.returnIdsOnly
    ? response({ objectIdFieldName: "OBJECTID", objectIds: [1, 2] })
    : response({ features: [{ attributes: { objectid: 1 } }, { attributes: { objectid: 2 } }] });
  assert.equal(h.context.fetchArcGisFeaturesByObjectIds("https://example.test/FeatureServer/0", {}, 5).features.length, 2);
});

test("analysis uses its existing district result for Section 408", () => {
  const h = harness({ districtLookup: ["Pittsburgh"] });
  const districtLayer = h.context.NEPA_LAYER_REGISTRY.layers.find((layer) => layer.name === "USACE_Districts");
  h.context.NEPA_CONFIG = { layers: [districtLayer] };
  const analysis = h.context.analyzeNepaProject(h.project);
  const result = analysis.results.find((item) => item.name === "Section 408 - USACE");
  assert.equal(result.status, "NO");
  assert.equal(result.districts[0].name, "Pittsburgh");
  assert.equal(h.requests.filter((request) => request.url.includes("DistrictLocator")).length, 1);
});

test("NLD Public Closure Structures lists details when fewer than 5 and only total count when 5 or more", () => {
  const hSmall = harness({
    match: "NLD/Public/MapServer/10",
    attributesList: [
      { OBJECTID: 1, Closure_ID: "CS-1", Closure_Name: "Gate A" },
      { OBJECTID: 2, Closure_ID: "CS-2", Closure_Name: "Gate B" },
      { OBJECTID: 3, Closure_ID: "CS-3", Closure_Name: "Gate C" },
      { OBJECTID: 4, Closure_ID: "CS-4", Closure_Name: "Gate D" }
    ]
  });
  const smallResult = hSmall.context.runSection408Screening_(hSmall.project, hSmall.district(["Huntington"]));
  const smallLines = reportOutput(hSmall.context, smallResult).lines;
  assert.ok(smallLines.some((line) => line.includes("Closure ID: CS-1; Closure Name: Gate A")));
  assert.ok(smallLines.some((line) => line.includes("Closure ID: CS-4; Closure Name: Gate D")));
  assert.ok(!smallLines.some((line) => line.includes("closure structures present")));

  const hLarge = harness({
    match: "NLD/Public/MapServer/10",
    attributesList: Array.from({ length: 5 }, (_, idx) => ({
      OBJECTID: idx + 1,
      Closure_ID: "CS-" + (idx + 1),
      Closure_Name: "Gate " + (idx + 1)
    }))
  });
  const largeResult = hLarge.context.runSection408Screening_(hLarge.project, hLarge.district(["Huntington"]));
  const largeLines = reportOutput(hLarge.context, largeResult).lines;
  assert.ok(largeLines.includes("5 closure structures present"));
  assert.ok(!largeLines.some((line) => line.includes("CS-1")));
});

test("NLD Public Alignment Lines lists unique alignment types and counts without IDs", () => {
  const attributesList = [
    ...Array.from({ length: 31 }, (_, idx) => ({
      OBJECTID: idx + 1,
      ALIGN_ID: "FW-" + (idx + 1),
      ALIGN_TYPE: "Floodwalls"
    })),
    ...Array.from({ length: 4 }, (_, idx) => ({
      OBJECTID: 100 + idx,
      ALIGN_ID: "LV-" + (idx + 1),
      ALIGN_TYPE: "Levee"
    }))
  ];
  const h = harness({ match: "NLD/Public/MapServer/7", attributesList });
  const result = h.context.runSection408Screening_(h.project, h.district(["Huntington"]));
  const lines = reportOutput(h.context, result).lines;
  assert.ok(lines.includes("Floodwalls - 31"));
  assert.ok(lines.includes("Levee - 4"));
  assert.ok(!lines.some((line) => line.includes("FW-1") || line.includes("ALIGN_ID")));
});

test("NLD Public Floodwalls groups unique communities per sponsor without floodwall IDs", () => {
  const h = harness({
    match: "NLD/Public/MapServer/12",
    attributesList: [
      {
        OBJECTID: 1,
        FLOODWALL_ID: "3302070034",
        COMMUNITY_NAMES: "Ceredo city, Huntington city, Wayne County",
        SPONSORS: "City of Huntington"
      },
      {
        OBJECTID: 2,
        FLOODWALL_ID: "3302070049",
        COMMUNITY_NAMES: "Cabell County, Huntington city",
        SPONSORS: "City of Huntington"
      },
      {
        OBJECTID: 3,
        FLOODWALL_ID: "3302070099",
        COMMUNITY_NAMES: "Kenova city, Wayne County",
        SPONSORS: "Town of Kenova"
      }
    ]
  });
  const result = h.context.runSection408Screening_(h.project, h.district(["Huntington"]));
  const lines = reportOutput(h.context, result).lines;
  assert.ok(lines.includes(
    "Sponsor: City of Huntington, Serving - Cabell County, Ceredo city, Huntington city, Wayne County"
  ));
  assert.ok(lines.includes(
    "Sponsor: Town of Kenova, Serving - Kenova city, Wayne County"
  ));
  assert.ok(!lines.some((line) => line.includes("3302070034") || line.includes("3302070049")));
});

test("NLD Public Leveed Areas groups unique communities per Levee Method without leveed IDs", () => {
  const h = harness({
    match: "NLD/Public/MapServer/16",
    attributesList: [
      {
        OBJECTID: 1,
        LEVEED_ID: "3306000007",
        COMMUNITY_NAMES: "Ceredo city, Huntington city, Wayne County",
        LEVEED_AREA_METHOD: null
      },
      {
        OBJECTID: 2,
        LEVEED_ID: "3306000006",
        COMMUNITY_NAMES: "Cabell County, Huntington city",
        LEVEED_AREA_METHOD: ""
      },
      {
        OBJECTID: 3,
        LEVEED_ID: "3306000010",
        COMMUNITY_NAMES: "Point Pleasant city, Mason County",
        LEVEED_AREA_METHOD: "Automated Polygon"
      }
    ]
  });
  const result = h.context.runSection408Screening_(h.project, h.district(["Huntington"]));
  const lines = reportOutput(h.context, result).lines;
  assert.ok(lines.includes(
    "Levee Method: —, Serving - Cabell County, Ceredo city, Huntington city, Wayne County"
  ));
  assert.ok(lines.includes(
    "Levee Method: Automated Polygon, Serving - Mason County, Point Pleasant city"
  ));
  assert.ok(!lines.some((line) => line.includes("3306000007") || line.includes("3306000006")));
});

test("isolates /server/ requests from fetchAll, warms session cookie, sleeps 400ms sequentially, and keeps /dls/ + AGOL in fetchAll with f=json", () => {
  const logs = [];
  const sleeps = [];
  const fetchCalls = [];
  const fetchAllBatches = [];
  const context = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "" }) },
    Logger: { log: (msg) => logs.push(String(msg)) },
    Utilities: { sleep: (ms) => sleeps.push(ms) },
    DocumentApp: { GlyphType: { BULLET: "bullet" } }
  });
  for (const file of ["UrlFetch.gs", "Layers.gs", "Screening.gs", "Report.gs"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context);
  }
  context.UrlFetchApp = {
    fetch(url, options) {
      fetchCalls.push({ url, options });
      if (url === context.NEPA_USACE_SERVER_INFO_URL_) {
        return {
          getResponseCode: () => 200,
          getAllHeaders: () => ({ "Set-Cookie": ["session=abc123xyz; Path=/; HttpOnly", "AWSALB=node1; Path=/"] }),
          getContentText: () => JSON.stringify({ currentVersion: 11.1 })
        };
      }
      if (url === context.NEPA_LAYER_REGISTRY.section408.murService) {
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ layers: [{ id: 8, name: "MUR Project" }] })
        };
      }
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ objectIdFieldName: "OBJECTID", features: [] })
      };
    },
    fetchAll(batch) {
      fetchAllBatches.push(batch);
      return batch.map((req) => ({
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ objectIdFieldName: "OBJECTID", features: [] })
      }));
    }
  };

  const project = {
    features: [{ type: "Feature", geometry: { type: "Point", coordinates: [-81, 38] } }]
  };
  const district = { status: "YES", features: [{ properties: { district: "Huntington" } }] };
  const result = context.runSection408Screening_(project, district);
  assert.equal(result.status, "NO");

  // No /server/ URLs in any fetchAll batch; /dls/ and ArcGIS Online remain in fetchAll with f=json
  const batchedUrls = fetchAllBatches.flat().map((r) => r.url);
  assert.ok(!batchedUrls.some((u) => u.includes("geospatial.sec.usace.army.mil/server/")));
  assert.ok(batchedUrls.some((u) => u.includes("/dls/rest/services/NLD/Public/MapServer/")));
  assert.ok(batchedUrls.some((u) => u.includes("/dls/rest/services/NID/National_Inventory_of_Dams_Public_Service/")));
  assert.ok(batchedUrls.some((u) => u.includes("services8.arcgis.com/")));
  assert.ok(fetchAllBatches.flat().every((r) => !String(r.url).includes("f=pbf") &&
    !String(r.url).includes("resultType=tile") &&
    !String(r.url).includes("quantizationParameters") &&
    (!r.payload || r.payload.f === "json")));

  // Warmup handshake executed before any /server/ query, captured session cookie, and 3 sequential /server/ calls slept 400ms between requests
  const warmupIdx = fetchCalls.findIndex((c) => c.url === "https://geospatial.sec.usace.army.mil/server/rest/info?f=json");
  const firstServerQueryIdx = fetchCalls.findIndex((c) => c.url.includes("/server/rest/services/"));
  assert.ok(warmupIdx >= 0 && firstServerQueryIdx > warmupIdx);
  assert.equal(fetchCalls[warmupIdx].options.method, "get");
  const serverQueries = fetchCalls.filter((c) => c.url.includes("/server/rest/services/"));
  assert.equal(serverQueries.length, 3);
  assert.deepEqual(sleeps, [400, 400]);
  serverQueries.forEach((call) => {
    assert.equal(call.options.method, "post");
    assert.ok(call.url.includes("?f=json"));
    assert.equal(call.options.payload.f, "json");
    assert.equal(call.options.headers.Accept, "application/json, text/plain, */*");
    assert.equal(call.options.headers.Referer,
      "https://geospatial.sec.usace.army.mil/arcgis/apps/experiencebuilder/experience/?id=539d92557af94da98311fec802cbdbe4");
    assert.equal(call.options.headers.Cookie, "session=abc123xyz; AWSALB=node1");
  });
  assert.ok(logs.some((m) => m.includes("succeeded directly") && m.includes("HTTP 200")));
});

test("uses jittered exponential backoff (never instant POST->GET) on 503/502/504/HTML and fails over to LRH and LRP proxies", () => {
  for (const districtCase of [
    {
      district: "Huntington",
      expectedProxy: "https://lrh-geo.maps.arcgis.com/sharing/proxy",
      expectedOrigin: "https://experience.arcgis.com",
      expectedReferer: "https://experience.arcgis.com/experience/8c23108a0d9c4aa0bf2d430f3463c562/page/408-Viewer?views=Screening"
    },
    {
      district: "Pittsburgh",
      expectedProxy: "https://lrp.maps.arcgis.com/sharing/proxy",
      expectedOrigin: "https://lrp.maps.arcgis.com",
      expectedReferer: "https://lrp.maps.arcgis.com/apps/dashboards/88c5a93c88b44fa9a6729234ff5e0c37"
    }
  ]) {
    const sleeps = [];
    const calls = [];
    const logs = [];
    const context = vm.createContext({
      PropertiesService: { getScriptProperties: () => ({ getProperty: () => "" }) },
      Logger: { log: (msg) => logs.push(String(msg)) },
      Utilities: { sleep: (ms) => sleeps.push(ms) }
    });
    for (const file of ["UrlFetch.gs", "Layers.gs", "Screening.gs"]) {
      vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context);
    }
    context.UrlFetchApp = {
      fetch(url, options) {
        calls.push({ url, options });
        if (url === context.NEPA_USACE_SERVER_INFO_URL_) {
          return {
            getResponseCode: () => 200,
            getAllHeaders: () => ({ "Set-Cookie": "session=sticky1; Path=/" }),
            getContentText: () => JSON.stringify({ currentVersion: 11.1 })
          };
        }
        if (url.startsWith("https://geospatial.sec.usace.army.mil/server/")) {
          // Direct server returns HTTP 503 HTML error page
          return {
            getResponseCode: () => 503,
            getContentText: () => "<html><body><h1>503 Service Unavailable</h1></body></html>"
          };
        }
        if (url.startsWith(districtCase.expectedProxy + "?")) {
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify({
              objectIdFieldName: "OBJECTID",
              features: [{ attributes: { OBJECTID: 99, LANDPARCELIDPK: "PROXY-1" } }]
            })
          };
        }
        return { getResponseCode: () => 500, getContentText: () => "Unexpected URL: " + url };
      }
    };

    // 1. Short query (< 1800 chars): fails over to proxy GET
    const shortRes = context.fetchArcGisRestResponse(
      "https://geospatial.sec.usace.army.mil/server/rest/services/REMIS/cwldm/FeatureServer/4/query",
      { where: "1=1", f: "json" },
      "json",
      null,
      null,
      [districtCase.district]
    );
    assert.equal(JSON.parse(shortRes.getContentText()).features[0].attributes.LANDPARCELIDPK, "PROXY-1");
    const directCalls = calls.filter((c) => c.url.includes("FeatureServer/4/query") && !c.url.includes("/sharing/proxy"));
    assert.equal(directCalls.length, 4); // 1 initial + 3 retries
    assert.ok(directCalls.every((c) => c.options.method === "post")); // no instant POST -> GET fallback
    assert.equal(sleeps.length, 3);
    assert.ok(sleeps[0] >= 1000 && sleeps[0] < 1500);
    assert.ok(sleeps[1] >= 2000 && sleeps[1] < 2500);
    assert.ok(sleeps[2] >= 4000 && sleeps[2] < 4500);

    const proxyGetCall = calls.find((c) => c.url.startsWith(districtCase.expectedProxy + "?"));
    assert.ok(proxyGetCall);
    assert.equal(proxyGetCall.options.method, "get");
    assert.ok(proxyGetCall.url.includes("f=json"));
    assert.equal(proxyGetCall.options.headers.Origin, districtCase.expectedOrigin);
    assert.equal(proxyGetCall.options.headers.Referer, districtCase.expectedReferer);
    assert.equal(proxyGetCall.options.headers.Cookie, undefined);
    assert.ok(logs.some((m) => m.includes("proxy failover")));

    // 2. Large geometry payload (>= 1800 chars): fails over to proxy POST with form payload
    calls.length = 0;
    sleeps.length = 0;
    const hugeGeometry = JSON.stringify({
      rings: [Array.from({ length: 120 }, (_, i) => [-81 + i * 0.001, 38 + (i % 2) * 0.001])]
    });
    const longRes = context.fetchArcGisRestResponse(
      "https://geospatial.sec.usace.army.mil/server/rest/services/REMIS/cwldm/FeatureServer/4/query",
      { where: "1=1", geometry: hugeGeometry, f: "json" },
      "json",
      null,
      null,
      [districtCase.district]
    );
    assert.equal(JSON.parse(longRes.getContentText()).features[0].attributes.LANDPARCELIDPK, "PROXY-1");
    const proxyPostCall = calls.find((c) => c.url.startsWith(districtCase.expectedProxy + "?"));
    assert.ok(proxyPostCall);
    assert.equal(proxyPostCall.options.method, "post");
    assert.equal(proxyPostCall.url,
      districtCase.expectedProxy + "?https://geospatial.sec.usace.army.mil/server/rest/services/REMIS/cwldm/FeatureServer/4/query?f=json");
    assert.equal(proxyPostCall.options.payload.f, "json");
    assert.equal(proxyPostCall.options.payload.geometry, hugeGeometry);
    assert.equal(proxyPostCall.options.headers.Origin, districtCase.expectedOrigin);
    assert.equal(proxyPostCall.options.headers.Referer, districtCase.expectedReferer);
  }
});

test("degrades gracefully when all /server/ retries and proxy failovers fail with 503, flagging layer as Temporarily unavailable (HTTP 503)", () => {
  const sleeps = [];
  const context = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "" }) },
    Logger: { log() {} },
    Utilities: { sleep: (ms) => sleeps.push(ms) },
    DocumentApp: { GlyphType: { BULLET: "bullet" } }
  });
  for (const file of ["UrlFetch.gs", "Layers.gs", "Screening.gs", "Report.gs"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context);
  }
  context.UrlFetchApp = {
    fetch(url) {
      if (url === context.NEPA_USACE_SERVER_INFO_URL_) {
        return { getResponseCode: () => 503, getContentText: () => "<html>503</html>" };
      }
      if (url.includes("REMIS/cwldm")) {
        return { getResponseCode: () => 503, getContentText: () => "<html>503 Service Unavailable</html>" };
      }
      if (url === context.NEPA_LAYER_REGISTRY.section408.murService) {
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ layers: [{ id: 8, name: "MUR" }] }) };
      }
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ objectIdFieldName: "OBJECTID", features: [] })
      };
    },
    fetchAll(batch) {
      return batch.map((req) => {
        if (req.url.includes("DistrictLocator")) {
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify({
              objectIdFieldName: "OBJECTID",
              features: [{ attributes: { OBJECTID: 1, district: "Huntington" } }]
            })
          };
        }
        if (req.url.includes("NLD/Public/MapServer/16")) {
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify({
              objectIdFieldName: "OBJECTID",
              features: [{ attributes: { OBJECTID: 5, COMMUNITY_NAMES: "Charleston", LEVEED_AREA_METHOD: "Levee" } }]
            })
          };
        }
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ objectIdFieldName: "OBJECTID", features: [] })
        };
      });
    }
  };

  const districtLayer = context.NEPA_LAYER_REGISTRY.layers.find((l) => l.name === "USACE_Districts");
  context.NEPA_CONFIG = { layers: [districtLayer], detailFields: {} };
  const analysis = context.analyzeNepaProject({
    features: [{ type: "Feature", geometry: { type: "Point", coordinates: [-81, 38] } }]
  });
  const s408 = analysis.results.find((item) => item.name === "Section 408 - USACE");
  assert.equal(s408.status, "ERROR");
  assert.ok(s408.error.includes("Land Parcel Area: Temporarily unavailable (HTTP 503)"));
  // Other layers still completed cleanly
  assert.ok(s408.districts[0].matches.some((m) => m.name === "NLD Public - Leveed Areas"));

  const report = reportOutput(context, s408);
  assert.ok(report.lines.some((line) => line.includes("CHECK MANUALLY:") && line.includes("Land Parcel Area: Temporarily unavailable (HTTP 503)")));
  assert.ok(report.lines.some((line) => line.includes("NLD Public - Leveed Areas:")));
});

test("lists project border distance in miles to two decimal places for each identified 408 feature and includes NO EMAILS disclaimer", () => {
  // Project boundary: polygon covering [-81.01, 38.00] to [-81.00, 38.01]
  // Feature 1: Point ~4.07 miles east of east edge (-81.00, 38.005)
  // Using spherical delta: dLon = dMiles / (3958.761316 * cos(38.005 deg)) * 180/pi
  const cosLat = Math.cos(38.005 * (Math.PI / 180));
  const degPerMileLon = 180 / (Math.PI * 3958.761316 * cosLat);
  const damLon = -81.0 + 4.07 * degPerMileLon;

  const h = harness({
    match: "National_Inventory_of_Dams_Public_Service/FeatureServer/0",
    featuresList: [
      {
        attributes: { OBJECTID: 1, NIDID: "WV001", NAME: "Beaver Dam" },
        geometry: { x: damLon, y: 38.005 }
      },
      {
        attributes: { OBJECTID: 2, NIDID: "WV002", NAME: "Adjacent Dam" },
        geometry: { x: -81.005, y: 38.005 } // Inside project polygon => 0.00 miles
      }
    ]
  });
  const polyProject = {
    features: [{
      type: "Feature",
      geometry: {
        type: "Polygon",
        coordinates: [[[-81.01, 38.0], [-81.0, 38.0], [-81.0, 38.01], [-81.01, 38.01], [-81.01, 38.0]]]
      }
    }]
  };

  const result = h.context.runSection408Screening_(polyProject, h.district(["Huntington"]));
  assert.equal(result.status, "YES");

  const nidFeatures = result.districts[0].matches[0].features;
  assert.equal(nidFeatures.length, 2);
  // Nearest sorted first
  assert.equal(nidFeatures[0].properties.NAME, "Adjacent Dam");
  assert.equal(nidFeatures[0].distanceMiles, 0);
  assert.equal(nidFeatures[1].properties.NAME, "Beaver Dam");
  assert.ok(Math.abs(nidFeatures[1].distanceMiles - 4.07) < 0.01);

  const report = reportOutput(h.context, result);
  assert.ok(report.lines.includes("DISCLAIMER: NO EMAILS ARE SENT FOR 408 SCREENINGS"));
  assert.ok(report.lines.some((line) => line.includes("Adjacent Dam") && line.endsWith(" - 0.00 miles")));
  assert.ok(report.lines.some((line) => line.includes("Beaver Dam") && line.endsWith(" - 4.07 miles")));

  const indexHtml = fs.readFileSync(path.join(__dirname, "..", "Index.html"), "utf8");
  assert.ok(indexHtml.includes("NO EMAILS ARE SENT FOR 408 SCREENINGS"));
});

test("skips Section 408 mapping queries for unmapped districts (e.g. Baltimore/Louisville) and states email recipient in report", () => {
  const h = harness();
  const result = h.context.runSection408Screening_(h.project, h.district(["Baltimore"]));
  assert.equal(result.status, "NO MAPPING PROTOCOL");
  assert.equal(result.districts.length, 1);
  assert.equal(result.districts[0].name, "Baltimore");
  assert.equal(result.districts[0].hasMappingProtocol, false);
  // Zero Section 408 ArcGIS queries executed for an unmapped district
  const queries = h.requests.filter((request) => request.payload && request.payload.geometry);
  assert.equal(queries.length, 0);

  const report = reportOutput(h.context, result);
  assert.ok(report.lines.includes("DISCLAIMER: NO EMAILS ARE SENT FOR 408 SCREENINGS"));
  assert.ok(report.lines.some((line) => line.includes("does not have a Section 408 mapping protocol") && line.includes("Mapping process skipped")));
  assert.ok(report.lines.some((line) => line.includes("nab-regulatory@usace.army.mil")));

  // Louisville also skips queries cleanly and outputs official LRL email
  const hLrl = harness();
  const lrlResult = hLrl.context.runSection408Screening_(hLrl.project, hLrl.district(["Louisville"]));
  assert.equal(lrlResult.status, "NO MAPPING PROTOCOL");
  assert.equal(hLrl.requests.filter((r) => r.payload && r.payload.geometry).length, 0);
  const lrlReport = reportOutput(hLrl.context, lrlResult);
  assert.ok(lrlReport.lines.some((line) => line.includes("LRL.Sec408@usace.army.mil")));
});



