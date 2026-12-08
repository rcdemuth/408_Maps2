var NEPA_BATCH_STATE_PROPERTY = "NEPA_SECTION408_SHEET_BATCH_STATE";
var NEPA_BATCH_TRIGGER_HANDLER = "processNextSection408BatchRow";
var NEPA_BATCH_DEFAULT_DELAY_SECONDS = 45;
var NEPA_BATCH_MIN_DELAY_SECONDS = 15;
var NEPA_BATCH_MAX_DELAY_SECONDS = 3600;

function extractGoogleDriveId_(value) {
  var text = String(value === null || value === undefined ? "" : value).trim();
  if (!text) return "";
  var pathMatch = text.match(/\/(?:spreadsheets|document|presentation|file|folders)\/d\/([a-zA-Z0-9_-]{15,})/);
  if (pathMatch) return pathMatch[1];
  var foldersMatch = text.match(/\/drive\/(?:u\/\d+\/)?folders\/([a-zA-Z0-9_-]{15,})/);
  if (foldersMatch) return foldersMatch[1];
  var paramMatch = text.match(/[?&]id=([a-zA-Z0-9_-]{15,})/);
  if (paramMatch) return paramMatch[1];
  if (/^[a-zA-Z0-9_-]{15,}$/.test(text)) return text;
  return "";
}

function normalizeSheetHeaderKey_(value) {
  return String(value === null || value === undefined ? "" : value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function findMatchingHeaderIndex_(normalizedHeaders, aliases) {
  for (var a = 0; a < aliases.length; a++) {
    var idx = normalizedHeaders.indexOf(aliases[a]);
    if (idx !== -1) return idx;
  }
  return -1;
}

function ensureSheetOutputColumns_(sheet, headerRow) {
  var headers = (headerRow || []).map(function(cell) {
    return String(cell === null || cell === undefined ? "" : cell).trim();
  });
  var normalized = headers.map(normalizeSheetHeaderKey_);

  var inputColumns = {
    projectName: findMatchingHeaderIndex_(normalized, ["project_name", "project", "name"]),
    projectType: findMatchingHeaderIndex_(normalized, ["project_type", "type"]),
    stateNumber: findMatchingHeaderIndex_(normalized, ["state_number", "state_no", "state_project_number", "state_id", "state"]),
    federalNumber: findMatchingHeaderIndex_(normalized, ["federal_number", "federal_no", "federal_project_number", "federal_id", "federal"]),
    bufferDistance: findMatchingHeaderIndex_(normalized, [
      "buffer_distance", "buffer_distance_m", "buffer_distance_meters", "buffer_meters", "buffer"
    ]),
    driveLink: findMatchingHeaderIndex_(normalized, [
      "drive_link", "drive_url", "file_link", "file_url", "kmz_link", "kml_link", "kmz_kml_link", "geojson_link"
    ]),
    driveFileId: findMatchingHeaderIndex_(normalized, [
      "drive_file_id", "file_id", "kmz_file_id", "kml_file_id", "geojson_file_id"
    ]),
    rawGeoJson: findMatchingHeaderIndex_(normalized, ["raw_geojson", "geojson", "project_geojson"]),
    boundary: findMatchingHeaderIndex_(normalized, [
      "boundary", "boundary_file", "boundary_input", "kmz_kml_geojson", "kml_kmz_geojson", "input"
    ])
  };

  if (inputColumns.projectName === -1 && inputColumns.stateNumber === -1) {
    throw new Error("The spreadsheet header row must include at least 'Project Name' or 'State Number'.");
  }
  if (inputColumns.driveLink === -1 && inputColumns.driveFileId === -1 &&
      inputColumns.rawGeoJson === -1 && inputColumns.boundary === -1) {
    throw new Error(
      "The spreadsheet header row must include a boundary column such as 'Drive Link', 'Drive File ID', 'Raw GeoJSON', or 'Boundary'."
    );
  }

  var outputSpecs = [
    { key: "status", title: "Section 408 Status", aliases: ["section_408_status", "408_status", "status"] },
    { key: "folderUrl", title: "Drive Folder URL", aliases: ["drive_folder_url", "drive_folder", "folder_url", "output_folder_url", "folder_link"] },
    { key: "reportUrl", title: "Report URL", aliases: ["report_url", "report_link"] },
    { key: "mapUrl", title: "Map URL", aliases: ["map_url", "map_link", "section_408_map_url"] },
    { key: "errorLogUrl", title: "Error Log URL", aliases: ["error_log_url", "error_log", "log_url"] },
    { key: "errorSummary", title: "Errors", aliases: ["errors", "error", "screening_errors", "notes"] },
    { key: "lastUpdated", title: "Last Updated", aliases: ["last_updated", "updated_at"] }
  ];

  var outputColumns = {};
  var appendedTitles = [];
  outputSpecs.forEach(function(spec) {
    var existingIdx = findMatchingHeaderIndex_(normalized, spec.aliases);
    if (existingIdx !== -1) {
      outputColumns[spec.key] = existingIdx;
    } else {
      var newIdx = headers.length;
      headers.push(spec.title);
      normalized.push(normalizeSheetHeaderKey_(spec.title));
      outputColumns[spec.key] = newIdx;
      appendedTitles.push({ colOneBased: newIdx + 1, title: spec.title });
    }
  });

  if (appendedTitles.length && sheet && typeof sheet.getRange === "function") {
    appendedTitles.forEach(function(col) {
      sheet.getRange(1, col.colOneBased).setValue(col.title);
    });
  }

  return {
    input: inputColumns,
    output: outputColumns
  };
}

function cellValueAt_(row, zeroBasedIdx) {
  if (zeroBasedIdx < 0 || !row || zeroBasedIdx >= row.length) return "";
  var val = row[zeroBasedIdx];
  return val === null || val === undefined ? "" : String(val).trim();
}

function parseBatchGeoJsonText_(text, sourceLabel) {
  var parsed;
  try {
    parsed = JSON.parse(String(text || ""));
  } catch (error) {
    throw new Error((sourceLabel || "GeoJSON input") + " is not valid JSON: " + (error.message || String(error)));
  }
  var normalized = normalizePreparedEczGeoJson(parsed);
  var fc = normalized.project;
  fc.features.forEach(function(feature) {
    validateSubmittedGeometry_(feature.geometry);
  });
  return fc;
}

function loadBoundaryFromSheetRow_(rowJob) {
  var rawGeoJsonText = String(rowJob.rawGeoJson || "").trim();
  var driveRef = String(rowJob.driveFileId || rowJob.driveLink || "").trim();
  var genericBoundary = String(rowJob.boundary || "").trim();

  var effectiveRawGeoJson = "";
  var effectiveDriveId = "";
  if (rawGeoJsonText) {
    effectiveRawGeoJson = rawGeoJsonText;
  } else if (driveRef) {
    effectiveDriveId = extractGoogleDriveId_(driveRef);
    if (!effectiveDriveId) {
      throw new Error("Could not extract a valid Google Drive file ID from '" + driveRef + "'.");
    }
  } else if (genericBoundary) {
    if (/^[\[{]/.test(genericBoundary)) {
      effectiveRawGeoJson = genericBoundary;
    } else {
      effectiveDriveId = extractGoogleDriveId_(genericBoundary);
      if (!effectiveDriveId) {
        throw new Error("Boundary cell is neither valid GeoJSON nor a valid Google Drive file URL/ID.");
      }
    }
  } else {
    throw new Error("Row is missing a boundary source (Drive Link, Drive File ID, or Raw GeoJSON).");
  }

  var rawFeatureCollection;
  var conversionWarnings = [];
  var sourceDescription = "";

  if (effectiveRawGeoJson) {
    rawFeatureCollection = parseBatchGeoJsonText_(effectiveRawGeoJson, "Raw GeoJSON cell");
    sourceDescription = "Raw GeoJSON cell";
  } else {
    var driveFile = DriveApp.getFileById(effectiveDriveId);
    var blob = driveFile.getBlob();
    var fileName = String(driveFile.getName() || "").trim() || ("Drive_" + effectiveDriveId);
    var mime = String((blob && blob.getContentType && blob.getContentType()) || "").toLowerCase();
    sourceDescription = "Drive file '" + fileName + "' (" + effectiveDriveId + ")";

    var isGeoJsonFile = /\.(geojson|json)$/i.test(fileName) ||
      mime.indexOf("json") !== -1 ||
      mime.indexOf("geo+json") !== -1;

    var textPreview = "";
    if (!/\.kmz$/i.test(fileName) && mime.indexOf("zip") === -1) {
      try {
        textPreview = String(blob.getDataAsString("UTF-8") || "").trim();
      } catch (e) {
        textPreview = "";
      }
      if (!isGeoJsonFile && /^[\[{]/.test(textPreview)) {
        isGeoJsonFile = true;
      }
    }

    if (isGeoJsonFile) {
      var geoJsonString = textPreview || blob.getDataAsString("UTF-8");
      rawFeatureCollection = parseBatchGeoJsonText_(geoJsonString, sourceDescription);
    } else {
      var effectiveUploadName = fileName;
      if (!/\.kml$|\.kmz$/i.test(effectiveUploadName)) {
        effectiveUploadName = /^</.test(textPreview) ? fileName + ".kml" : fileName + ".kmz";
      }
      var kmlText = extractKmlTextFromUpload(blob, effectiveUploadName);
      rawFeatureCollection = kmlToGeoJson(kmlText);
      if (Array.isArray(rawFeatureCollection.conversionWarnings)) {
        conversionWarnings = rawFeatureCollection.conversionWarnings.slice();
      }
    }
  }

  var projectType = rowJob.projectType || "Other";
  var hasLineGeometry = (rawFeatureCollection.features || []).some(function(feature) {
    return feature && feature.geometry &&
      (feature.geometry.type === "LineString" || feature.geometry.type === "MultiLineString");
  });

  var bufferedLinear = false;
  var bufferMeters = rowJob.bufferDistanceMeters;
  if (projectType === "Linear" && hasLineGeometry) {
    if (bufferMeters === undefined || bufferMeters === null || bufferMeters === "") {
      bufferMeters = 15;
    } else {
      bufferMeters = Number(bufferMeters);
    }
    rawFeatureCollection = bufferLinearBoundary_(rawFeatureCollection, bufferMeters);
    bufferedLinear = true;
  }

  var project = prepareEczBoundary(rawFeatureCollection);
  if (bufferedLinear) {
    project.boundaryProcessing.processingSteps.unshift(
      "Buffered the selected centerline by " + bufferMeters + " meters with Turf.js."
    );
  }
  conversionWarnings.forEach(function(warning) {
    project.boundaryProcessing.warnings.push("KML conversion: " + warning);
  });
  project.boundaryProcessing.sourceDescription = sourceDescription;
  return project;
}

function writeBatchRowErrorLogFile_(folderId, filePrefix, logLines, summaryText) {
  if (!folderId) return null;
  var folder = DriveApp.getFolderById(folderId);
  var safePrefix = sanitizeDriveName(filePrefix || "Section 408 Screening");
  var logFileName = safePrefix + " - Error Log.txt";
  var body = [
    "Section 408 Batch Screening Log",
    "Timestamp: " + new Date().toISOString(),
    summaryText ? ("Summary: " + summaryText) : "",
    "----------------------------------------"
  ].concat(logLines || []).filter(function(line) { return line !== ""; }).join("\n") + "\n";

  var file = folder.createFile(logFileName, body, "text/plain");
  if (typeof shareDriveResourceWithDomain_ === "function") {
    shareDriveResourceWithDomain_(file);
  }
  return {
    id: file.getId(),
    url: file.getUrl(),
    name: file.getName()
  };
}

function writeBatchRowToSheet_(sheet, outputColumns, rowNumber, valuesByKey) {
  if (!sheet || !outputColumns) return;
  Object.keys(outputColumns).forEach(function(key) {
    if (!Object.prototype.hasOwnProperty.call(valuesByKey, key)) return;
    var colIdx = outputColumns[key];
    if (colIdx === undefined || colIdx < 0) return;
    sheet.getRange(rowNumber, colIdx + 1).setValue(valuesByKey[key]);
  });
}

function deleteBatchTriggers_() {
  if (typeof ScriptApp === "undefined" || !ScriptApp || typeof ScriptApp.getProjectTriggers !== "function") {
    return;
  }
  var triggers = ScriptApp.getProjectTriggers() || [];
  triggers.forEach(function(trigger) {
    if (trigger && typeof trigger.getHandlerFunction === "function" &&
        trigger.getHandlerFunction() === NEPA_BATCH_TRIGGER_HANDLER) {
      ScriptApp.deleteTrigger(trigger);
    }
  });
}

function scheduleNextBatchTrigger_(delayMs) {
  if (typeof ScriptApp === "undefined" || !ScriptApp || typeof ScriptApp.newTrigger !== "function") {
    return false;
  }
  deleteBatchTriggers_();
  ScriptApp.newTrigger(NEPA_BATCH_TRIGGER_HANDLER)
    .timeBased()
    .after(Math.max(1000, Number(delayMs) || 1000))
    .create();
  return true;
}

function readBatchState_() {
  var raw = PropertiesService.getScriptProperties().getProperty(NEPA_BATCH_STATE_PROPERTY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (error) {
    return null;
  }
}

function writeBatchState_(state) {
  if (!state) {
    PropertiesService.getScriptProperties().deleteProperty(NEPA_BATCH_STATE_PROPERTY);
    return;
  }
  PropertiesService.getScriptProperties().setProperty(NEPA_BATCH_STATE_PROPERTY, JSON.stringify(state));
}

function withBatchScriptLock_(fn) {
  if (typeof LockService !== "undefined" && LockService && typeof LockService.getScriptLock === "function") {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(15000)) {
      throw new Error("Could not acquire the batch scheduler lock; try again shortly.");
    }
    try {
      return fn();
    } finally {
      lock.releaseLock();
    }
  }
  return fn();
}

function startSection408SheetBatch(options) {
  options = options || {};
  var rawSheetInput = String(options.spreadsheetUrlOrId || options.spreadsheetId || "").trim();
  var spreadsheetId = extractGoogleDriveId_(rawSheetInput);
  if (!spreadsheetId) {
    throw new Error("Enter a valid Google Sheet URL or spreadsheet ID.");
  }

  var delaySeconds = options.delaySeconds !== undefined && options.delaySeconds !== ""
    ? Number(options.delaySeconds)
    : NEPA_BATCH_DEFAULT_DELAY_SECONDS;
  if (!isFinite(delaySeconds) || delaySeconds < NEPA_BATCH_MIN_DELAY_SECONDS || delaySeconds > NEPA_BATCH_MAX_DELAY_SECONDS) {
    throw new Error(
      "Delay between scheduled executions must be between " +
        NEPA_BATCH_MIN_DELAY_SECONDS + " and " + NEPA_BATCH_MAX_DELAY_SECONDS + " seconds."
    );
  }

  var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  var requestedTab = String(options.sheetName || "").trim();
  var sheet = requestedTab ? spreadsheet.getSheetByName(requestedTab) : spreadsheet.getSheets()[0];
  if (!sheet) {
    throw new Error(requestedTab
      ? "Sheet tab '" + requestedTab + "' was not found in that spreadsheet."
      : "The spreadsheet contains no sheets.");
  }

  var values = sheet.getDataRange().getValues();
  if (!values || values.length < 2) {
    throw new Error("The sheet must contain a header row and at least one project row.");
  }

  var columns = ensureSheetOutputColumns_(sheet, values[0]);
  var reprocessCompleted = options.reprocessCompleted === true;
  var jobs = [];

  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var projectName = cellValueAt_(row, columns.input.projectName);
    var stateNumber = cellValueAt_(row, columns.input.stateNumber);
    var federalNumber = cellValueAt_(row, columns.input.federalNumber);
    var rawType = cellValueAt_(row, columns.input.projectType);
    var bufferRaw = cellValueAt_(row, columns.input.bufferDistance);
    var driveLink = cellValueAt_(row, columns.input.driveLink);
    var driveFileId = cellValueAt_(row, columns.input.driveFileId);
    var rawGeoJson = cellValueAt_(row, columns.input.rawGeoJson);
    var boundary = cellValueAt_(row, columns.input.boundary);
    var existingStatus = cellValueAt_(row, columns.output.status);

    var isBlankRow = !projectName && !stateNumber && !driveLink && !driveFileId && !rawGeoJson && !boundary;
    if (isBlankRow) continue;
    if (!reprocessCompleted && /^COMPLETE$/i.test(existingStatus)) continue;

    jobs.push({
      rowNumber: r + 1,
      projectName: projectName || stateNumber || ("Row " + (r + 1)),
      projectType: NEPA_PROJECT_TYPES.indexOf(rawType) !== -1 ? rawType : (rawType || "Other"),
      stateNumber: stateNumber || projectName || ("Row_" + (r + 1)),
      federalNumber: federalNumber,
      bufferDistanceMeters: bufferRaw,
      driveLink: driveLink,
      driveFileId: driveFileId,
      rawGeoJson: rawGeoJson,
      boundary: boundary,
      status: "QUEUED",
      folderUrl: "",
      reportUrl: "",
      mapUrl: "",
      errorLogUrl: "",
      errorSummary: "",
      updatedAt: ""
    });
  }

  if (!jobs.length) {
    throw new Error("No pending project rows were found in the selected sheet.");
  }

  var batchState = {
    batchId: "s408_batch_" + Date.now(),
    spreadsheetId: spreadsheetId,
    spreadsheetName: typeof spreadsheet.getName === "function" ? spreadsheet.getName() : spreadsheetId,
    spreadsheetUrl: typeof spreadsheet.getUrl === "function"
      ? spreadsheet.getUrl()
      : ("https://docs.google.com/spreadsheets/d/" + spreadsheetId + "/edit"),
    sheetName: sheet.getName(),
    outputColumns: columns.output,
    delaySeconds: delaySeconds,
    status: "RUNNING",
    cancelled: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    jobs: jobs
  };

  withBatchScriptLock_(function() {
    jobs.forEach(function(job) {
      writeBatchRowToSheet_(sheet, columns.output, job.rowNumber, {
        status: "QUEUED",
        errorSummary: ""
      });
    });
    writeBatchState_(batchState);
    if (!options.deferTrigger) {
      scheduleNextBatchTrigger_(1000);
    }
  });

  return formatPublicBatchStatus_(batchState);
}

function processNextSection408BatchRow() {
  return runSection408SheetBatchStep();
}

function runSection408SheetBatchStep() {
  var claim = withBatchScriptLock_(function() {
    var state = readBatchState_();
    if (!state || state.cancelled || state.status === "CANCELLED" || state.status === "COMPLETED") {
      deleteBatchTriggers_();
      return null;
    }
    var nextIndex = -1;
    for (var i = 0; i < (state.jobs || []).length; i++) {
      if (state.jobs[i].status === "QUEUED") {
        nextIndex = i;
        break;
      }
    }
    if (nextIndex === -1) {
      state.status = "COMPLETED";
      state.updatedAt = new Date().toISOString();
      writeBatchState_(state);
      deleteBatchTriggers_();
      return null;
    }
    state.jobs[nextIndex].status = "RUNNING";
    state.jobs[nextIndex].updatedAt = new Date().toISOString();
    state.updatedAt = state.jobs[nextIndex].updatedAt;
    writeBatchState_(state);
    return {
      batchId: state.batchId,
      spreadsheetId: state.spreadsheetId,
      sheetName: state.sheetName,
      outputColumns: state.outputColumns,
      delaySeconds: state.delaySeconds,
      jobIndex: nextIndex,
      job: JSON.parse(JSON.stringify(state.jobs[nextIndex]))
    };
  });

  if (!claim) {
    return getSection408SheetBatchStatus();
  }

  var rowResult = executeSection408BatchJob_(claim.job);

  withBatchScriptLock_(function() {
    var sheet = null;
    try {
      var ss = SpreadsheetApp.openById(claim.spreadsheetId);
      sheet = claim.sheetName ? ss.getSheetByName(claim.sheetName) : ss.getSheets()[0];
    } catch (sheetError) {
      Logger.log("Could not open spreadsheet to update batch row " + claim.job.rowNumber + ": " +
        (sheetError && sheetError.message ? sheetError.message : String(sheetError)));
    }

    if (sheet) {
      writeBatchRowToSheet_(sheet, claim.outputColumns, claim.job.rowNumber, {
        status: rowResult.status,
        folderUrl: rowResult.folderUrl,
        reportUrl: rowResult.reportUrl,
        mapUrl: rowResult.mapUrl,
        errorLogUrl: rowResult.errorLogUrl,
        errorSummary: rowResult.errorSummary,
        lastUpdated: rowResult.updatedAt
      });
    }

    var latest = readBatchState_();
    if (latest && latest.batchId === claim.batchId && latest.jobs[claim.jobIndex]) {
      latest.jobs[claim.jobIndex] = Object.assign({}, latest.jobs[claim.jobIndex], rowResult);
      latest.updatedAt = rowResult.updatedAt;
      var hasMore = latest.jobs.some(function(item) { return item.status === "QUEUED"; });
      if (latest.cancelled) {
        latest.status = "CANCELLED";
        deleteBatchTriggers_();
      } else if (hasMore) {
        latest.status = "RUNNING";
        scheduleNextBatchTrigger_((Number(latest.delaySeconds) || NEPA_BATCH_DEFAULT_DELAY_SECONDS) * 1000);
      } else {
        latest.status = "COMPLETED";
        deleteBatchTriggers_();
      }
      writeBatchState_(latest);
    }
  });

  return getSection408SheetBatchStatus();
}

function executeSection408BatchJob_(job) {
  var logs = [];
  var projectFolder = null;
  var report = null;
  var section408Map = null;
  var errorLogFile = null;
  var fatalError = "";
  var issueMessages = [];
  var noMappingProtocolOnly = false;
  var statusText = "COMPLETE";

  function logStep(msg) {
    var line = "[" + new Date().toISOString() + "] " + msg;
    logs.push(line);
    Logger.log("Batch Row " + job.rowNumber + " (" + job.projectName + "): " + msg);
  }

  try {
    logStep("Starting Section 408 batch row execution.");
    if (NEPA_PROJECT_TYPES.indexOf(job.projectType) === -1) {
      throw new Error(
        "Invalid Project Type '" + job.projectType + "'. Expected one of: " + NEPA_PROJECT_TYPES.join(", ") + "."
      );
    }

    projectFolder = createNepaProjectFolder(job.stateNumber || job.projectName, NEPA_CONFIG.parentFolderId);
    logStep("Created output Drive folder (shared with wv.gov): " + projectFolder.url);

    var project = loadBoundaryFromSheetRow_(job);
    logStep("Loaded boundary from " + (project.boundaryProcessing && project.boundaryProcessing.sourceDescription || "row input") + ".");

    if (project.boundaryProcessing && Array.isArray(project.boundaryProcessing.warnings)) {
      project.boundaryProcessing.warnings.forEach(function(w) {
        issueMessages.push("Boundary Warning: " + w);
        logStep("Boundary Warning: " + w);
      });
    }

    var screeningOutput = runNepaScreening({
      preparedProjectGeoJson: { type: project.type, features: project.features },
      projectName: job.projectName,
      stateProjectNumber: job.stateNumber,
      federalProjectNumber: job.federalNumber,
      projectType: job.projectType,
      boundaryProcessing: project.boundaryProcessing,
      outputFolderId: projectFolder.id
    });

    report = screeningOutput.report || null;
    section408Map = screeningOutput.section408Map || null;
    logStep("Completed runNepaScreening. Errors=" + screeningOutput.errorCount +
      ", Issues=" + (screeningOutput.issues ? screeningOutput.issues.length : 0));

    if (Array.isArray(screeningOutput.issues)) {
      screeningOutput.issues.forEach(function(issue) {
        var text = "[" + (issue.status || "ISSUE") + "] " + (issue.displayName || issue.name || "Issue") +
          (issue.error ? ": " + issue.error : "");
        issueMessages.push(text);
        logStep(text);
      });
    }

    noMappingProtocolOnly = !section408Map && screeningOutput.errorCount === 0 &&
      issueMessages.length === 0;
    if (screeningOutput.errorCount > 0 && !report) {
      statusText = "ERROR";
    } else if (screeningOutput.errorCount > 0 || issueMessages.length > 0) {
      statusText = "COMPLETE WITH WARNINGS";
    } else {
      statusText = "COMPLETE";
    }
  } catch (error) {
    fatalError = error && error.message ? String(error.message) : String(error);
    statusText = "ERROR";
    issueMessages.push("[ERROR] " + fatalError);
    logStep("FATAL ERROR: " + fatalError);

    if (!projectFolder) {
      try {
        projectFolder = createNepaProjectFolder(job.stateNumber || job.projectName, NEPA_CONFIG.parentFolderId);
        logStep("Created error output Drive folder: " + projectFolder.url);
      } catch (folderErr) {
        logStep("Failed to create error output Drive folder: " +
          (folderErr && folderErr.message ? folderErr.message : String(folderErr)));
      }
    }
  }

  if (projectFolder && projectFolder.id && (fatalError || issueMessages.length > 0)) {
    try {
      errorLogFile = writeBatchRowErrorLogFile_(
        projectFolder.id,
        job.projectName || job.stateNumber,
        logs,
        fatalError || issueMessages.join(" | ")
      );
      logStep("Saved error log file: " + errorLogFile.url);
    } catch (logFileError) {
      issueMessages.push("Could not write Error Log file: " +
        (logFileError && logFileError.message ? logFileError.message : String(logFileError)));
    }
  }

  return {
    status: statusText,
    folderUrl: projectFolder && projectFolder.url ? projectFolder.url : "",
    reportUrl: report && report.url ? report.url : "",
    mapUrl: section408Map && section408Map.url
      ? section408Map.url
      : (noMappingProtocolOnly ? "Skipped (district has no mapping protocol)" : ""),
    errorLogUrl: errorLogFile && errorLogFile.url ? errorLogFile.url : "",
    errorSummary: issueMessages.join(" | "),
    updatedAt: new Date().toISOString()
  };
}

function formatPublicBatchStatus_(state) {
  if (!state) return null;
  var counts = { total: 0, queued: 0, running: 0, complete: 0, warnings: 0, error: 0 };
  var jobs = (state.jobs || []).map(function(job) {
    counts.total++;
    if (job.status === "QUEUED") counts.queued++;
    else if (job.status === "RUNNING") counts.running++;
    else if (job.status === "COMPLETE") counts.complete++;
    else if (job.status === "COMPLETE WITH WARNINGS") counts.warnings++;
    else if (job.status === "ERROR") counts.error++;
    return {
      rowNumber: job.rowNumber,
      projectName: job.projectName,
      stateNumber: job.stateNumber,
      projectType: job.projectType,
      status: job.status,
      folderUrl: job.folderUrl || "",
      reportUrl: job.reportUrl || "",
      mapUrl: job.mapUrl || "",
      errorLogUrl: job.errorLogUrl || "",
      errorSummary: job.errorSummary || "",
      updatedAt: job.updatedAt || ""
    };
  });
  return {
    batchId: state.batchId,
    spreadsheetId: state.spreadsheetId,
    spreadsheetName: state.spreadsheetName,
    spreadsheetUrl: state.spreadsheetUrl,
    sheetName: state.sheetName,
    delaySeconds: state.delaySeconds,
    status: state.status,
    cancelled: !!state.cancelled,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    counts: counts,
    jobs: jobs
  };
}

function getSection408SheetBatchStatus() {
  return formatPublicBatchStatus_(readBatchState_());
}

function cancelSection408SheetBatch() {
  return withBatchScriptLock_(function() {
    deleteBatchTriggers_();
    var state = readBatchState_();
    if (!state) return null;
    state.cancelled = true;
    state.status = "CANCELLED";
    state.updatedAt = new Date().toISOString();
    writeBatchState_(state);
    return formatPublicBatchStatus_(state);
  });
}
