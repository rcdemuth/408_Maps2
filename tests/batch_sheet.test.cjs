const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

function createBatchHarness(initialRows, driveFilesById = {}) {
  const props = new Map();
  const triggers = [];
  const drivePermissions = [];
  const createdFolders = new Map();
  const createdFilesByFolder = new Map();
  const sheetRows = initialRows.map((row) => row.slice());

  const context = vm.createContext({
    Logger: { log() {} },
    XmlService: { getNamespace: () => ({}) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => props.set(k, String(v)),
        deleteProperty: (k) => props.delete(k)
      })
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => true,
        releaseLock() {}
      })
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => {
        const idx = triggers.indexOf(t);
        if (idx !== -1) triggers.splice(idx, 1);
      },
      newTrigger: (handlerName) => ({
        timeBased: () => ({
          after: (ms) => ({
            create: () => {
              const trigger = {
                id: "trig-" + (triggers.length + 1),
                handlerName,
                afterMs: ms,
                getHandlerFunction: () => handlerName
              };
              triggers.push(trigger);
              return trigger;
            }
          })
        })
      })
    },
    Utilities: {
      newBlob: (data, contentType, name) => ({
        data,
        contentType,
        name,
        getName: () => name,
        getContentType: () => contentType,
        getDataAsString: () => (typeof data === "string" ? data : Buffer.from(data).toString("utf8")),
        getBytes: () => (typeof data === "string" ? Array.from(Buffer.from(data, "utf8")) : data)
      }),
      unzip: (blob) => driveFilesById.__unzipped || []
    },
    Drive: {
      Permissions: {
        create(resource, fileId, opts) {
          drivePermissions.push({ resource, fileId, opts });
        }
      }
    },
    SpreadsheetApp: {
      openById: (id) => ({
        getName: () => "Batch Tracking Sheet",
        getUrl: () => "https://docs.google.com/spreadsheets/d/" + id + "/edit",
        getSheets: () => [mockSheet],
        getSheetByName: (name) => (name === "Section408" ? mockSheet : null)
      })
    },
    DriveApp: {
      Access: { DOMAIN_WITH_LINK: "DOMAIN_WITH_LINK" },
      Permission: { VIEW: "VIEW" },
      getFolderById: (rootId) => {
        function makeMockFolder(folderId, parentId) {
          return {
            id: folderId,
            parentId: parentId || null,
            getId: () => folderId,
            getUrl: () => "https://drive.google.com/drive/folders/" + folderId,
            getFoldersByName: (name) => {
              const matches = Array.from(createdFolders.values()).filter(
                (f) => f.parentId === folderId && f.name === name
              );
              let idx = 0;
              return {
                hasNext: () => idx < matches.length,
                next: () => matches[idx++]
              };
            },
            createFolder: (name) => {
              const id = "folder-" + (createdFolders.size + 1) + "-" + name;
              const folder = makeMockFolder(id, folderId);
              folder.name = name;
              folder.url = "https://drive.google.com/drive/folders/" + id;
              createdFolders.set(id, folder);
              createdFilesByFolder.set(id, []);
              return folder;
            },
            createFile: (arg1, arg2) => {
              const name = typeof arg1 === "string" ? arg1 : arg1.getName();
              const content = typeof arg1 === "string" ? arg2 : arg1.getDataAsString();
              const id = "file-" + name + "-" + Math.random().toString(36).slice(2, 7);
              const file = {
                id,
                name,
                content,
                url: "https://drive.google.com/file/d/" + id + "/view",
                getId: () => id,
                getUrl: () => "https://drive.google.com/file/d/" + id + "/view",
                getName: () => name
              };
              if (!createdFilesByFolder.has(folderId)) createdFilesByFolder.set(folderId, []);
              createdFilesByFolder.get(folderId).push(file);
              return file;
            }
          };
        }
        return createdFolders.get(rootId) || makeMockFolder(rootId, null);
      },
      getFileById: (fileId) => {
        const entry = driveFilesById[fileId];
        if (!entry) throw new Error("Drive file not found: " + fileId);
        return {
          getId: () => fileId,
          getName: () => entry.name,
          getBlob: () => ({
            getName: () => entry.name,
            getContentType: () => entry.mime || "application/octet-stream",
            getDataAsString: () => entry.content,
            getBytes: () => Array.from(Buffer.from(entry.content || "", "utf8"))
          })
        };
      }
    }
  });

  const mockSheet = {
    getName: () => "Section408",
    getDataRange: () => ({
      getValues: () => sheetRows.map((row) => row.slice())
    }),
    getRange: (rowOneBased, colOneBased) => ({
      setValue: (val) => {
        while (sheetRows.length < rowOneBased) sheetRows.push([]);
        const row = sheetRows[rowOneBased - 1];
        while (row.length < colOneBased) row.push("");
        row[colOneBased - 1] = val;
      }
    })
  };

  const files = [
    "UrlFetch.gs",
    "z.turf.gs",
    "z.proj4.gs",
    "Layers.gs",
    "Screening.gs",
    "Report.gs",
    "y.Boundary.gs",
    "y.togeojson.gs",
    "Main.gs",
    "Map.gs",
    "pretty_408.gs",
    "BatchSheet.gs"
  ];
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context);
  }

  return {
    context,
    sheetRows,
    triggers,
    drivePermissions,
    createdFolders,
    createdFilesByFolder
  };
}

test("startSection408SheetBatch queues rows, creates staggered timers, writes Drive folder URLs & error logs back to sheet, and supports GeoJSON/Drive ID/Link inputs", () => {
  const samplePoly = {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      properties: { name: "Row 2 Boundary" },
      geometry: {
        type: "Polygon",
        coordinates: [[[-81.6, 38.3], [-81.59, 38.3], [-81.59, 38.31], [-81.6, 38.31], [-81.6, 38.3]]]
      }
    }]
  };
  const sampleLine = {
    type: "LineString",
    coordinates: [[-81.6, 38.3], [-81.595, 38.305]]
  };

  const h = createBatchHarness(
    [
      ["Project Name", "Project Type", "State Number", "Federal Number", "Buffer Distance (m)", "Boundary"],
      ["Row 1 Raw GeoJSON", "Bridge", "S320-1", "FED-1", "", JSON.stringify(samplePoly)],
      ["Row 2 Drive ID GeoJSON", "Linear", "S320-2", "", "25", "1AbCdEfGhIjKlMnOpQrStUvWxYz"],
      ["Row 3 Invalid Drive Link", "Other", "S320-ERR", "", "", "https://drive.google.com/file/d/missing_file_id_1234567/view"]
    ],
    {
      "1AbCdEfGhIjKlMnOpQrStUvWxYz": {
        name: "corridor.geojson",
        mime: "application/geo+json",
        content: JSON.stringify(sampleLine)
      }
    }
  );

  // Stub runNepaScreening for deterministic fast batch testing
  const screeningCalls = [];
  h.context.runNepaScreening = (req) => {
    screeningCalls.push(req);
    const hasMap = req.stateProjectNumber === "S320-1";
    const warnings = req.stateProjectNumber === "S320-2"
      ? [{ name: "Section 408 Slides map generation", displayName: "Section 408 Map", status: "WARNING", error: "Minor legend wrap" }]
      : [];
    return {
      report: { id: "doc-" + req.stateProjectNumber, url: "https://docs.google.com/document/d/doc-" + req.stateProjectNumber + "/edit" },
      section408Map: hasMap ? { id: "map-" + req.stateProjectNumber, url: "https://docs.google.com/presentation/d/map-" + req.stateProjectNumber + "/edit", warnings: [] } : null,
      errorCount: 0,
      issues: warnings
    };
  };

  // Start batch
  const initialStatus = h.context.startSection408SheetBatch({
    spreadsheetUrlOrId: "https://docs.google.com/spreadsheets/d/1BatchSheetId1234567890/edit",
    delaySeconds: 30
  });

  assert.equal(initialStatus.status, "RUNNING");
  assert.equal(initialStatus.counts.total, 3);
  assert.equal(initialStatus.counts.queued, 3);
  // First execution timer scheduled
  assert.equal(h.triggers.length, 1);
  assert.equal(h.triggers[0].handlerName, "processNextSection408BatchRow");
  assert.equal(h.triggers[0].afterMs, 1000);

  // Header row had output columns appended
  const headers = h.sheetRows[0];
  const colStatus = headers.indexOf("Section 408 Status");
  const colFolder = headers.indexOf("Drive Folder URL");
  const colReport = headers.indexOf("Report URL");
  const colMap = headers.indexOf("Map URL");
  const colErrorLog = headers.indexOf("Error Log URL");
  assert.ok(colStatus >= 0 && colFolder >= 0 && colReport >= 0 && colMap >= 0 && colErrorLog >= 0);

  // Timer 1 executes Row 1 (Raw GeoJSON Polygon)
  const afterRow1 = h.context.processNextSection408BatchRow();
  assert.equal(afterRow1.status, "RUNNING");
  assert.equal(afterRow1.counts.complete, 1);
  assert.equal(h.sheetRows[1][colStatus], "COMPLETE");
  assert.ok(h.sheetRows[1][colFolder].startsWith("https://drive.google.com/drive/folders/"));
  assert.ok(h.sheetRows[1][colReport].includes("doc-S320-1"));
  assert.ok(h.sheetRows[1][colMap].includes("map-S320-1"));
  // Next row timer scheduled at 30 seconds
  assert.equal(h.triggers.length, 1);
  assert.equal(h.triggers[0].afterMs, 30000);

  // Timer 2 executes Row 2 (Drive ID Linear GeoJSON buffered by 25m + warning generates error log file in folder)
  const afterRow2 = h.context.processNextSection408BatchRow();
  assert.equal(afterRow2.status, "RUNNING");
  assert.equal(afterRow2.counts.warnings, 1);
  assert.equal(screeningCalls[1].preparedProjectGeoJson.features[0].geometry.type, "Polygon");
  assert.equal(h.sheetRows[2][colStatus], "COMPLETE WITH WARNINGS");
  assert.ok(h.sheetRows[2][colFolder].includes("S320-2"));
  assert.ok(h.sheetRows[2][colErrorLog].startsWith("https://drive.google.com/file/d/"));
  assert.equal(h.triggers.length, 1);
  assert.equal(h.triggers[0].afterMs, 30000);

  // Timer 3 executes Row 3 (Missing Drive file -> creates output folder, places error log inside, writes links to Sheet, stops triggers)
  const afterRow3 = h.context.processNextSection408BatchRow();
  assert.equal(afterRow3.status, "COMPLETED");
  assert.equal(afterRow3.counts.error, 1);
  assert.equal(h.triggers.length, 0);
  assert.equal(h.sheetRows[3][colStatus], "ERROR");
  assert.ok(h.sheetRows[3][colFolder].includes("S320-ERR"));
  assert.ok(h.sheetRows[3][colErrorLog].startsWith("https://drive.google.com/file/d/"));

  // Confirm error log file actually resides inside Row 3's Drive folder with FATAL ERROR details & wv.gov share permission
  const row3FolderId = Array.from(h.createdFolders.keys()).find((id) => id.includes("S320-ERR"));
  const row3Files = h.createdFilesByFolder.get(row3FolderId);
  assert.equal(row3Files.length, 1);
  assert.match(row3Files[0].name, /Error Log\.txt$/);
  assert.match(row3Files[0].content, /Drive file not found/);
  assert.ok(h.drivePermissions.some((p) => p.fileId === row3Files[0].id && p.resource.domain === "wv.gov" && p.resource.role === "reader"));
  assert.ok(h.drivePermissions.some((p) => p.fileId === row3FolderId && p.resource.domain === "wv.gov" && p.resource.role === "reader"));

  // Confirm 20-Kanawha county folder was created once under primary Section 408 folder and holds S320-1, S320-2, and S320-ERR
  const countyFolders = Array.from(h.createdFolders.values()).filter((f) => f.name === "20-Kanawha");
  assert.equal(countyFolders.length, 1);
  assert.equal(countyFolders[0].parentId, "1FDVqpxH6MSIUdeFpA1Ykdw6XT_X10GQI");
  assert.equal(h.createdFolders.get(row3FolderId).parentId, countyFolders[0].id);
});

test("cancelSection408SheetBatch clears scheduled triggers and halts remaining queued rows", () => {
  const samplePoly = JSON.stringify({
    type: "Polygon",
    coordinates: [[[-81.6, 38.3], [-81.59, 38.3], [-81.59, 38.31], [-81.6, 38.31], [-81.6, 38.3]]]
  });
  const h = createBatchHarness([
    ["Project Name", "State Number", "Raw GeoJSON"],
    ["Project A", "S-A", samplePoly]
  ]);

  h.context.startSection408SheetBatch({ spreadsheetUrlOrId: "sheet-id-1234567890" });
  assert.equal(h.triggers.length, 1);
  const cancelled = h.context.cancelSection408SheetBatch();
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(cancelled.cancelled, true);
  assert.equal(h.triggers.length, 0);
});
