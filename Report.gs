var NEPA_REPORT_FIELD_LABELS = {
  assessmentunitname: "Assessment Unit Name",
  barsid: "BARS No.",
  brnum: "Bridge Number",
  buffermile: "Buffer Mile",
  buffertype: "Buffer Type",
  cap_type: "Capture Type",
  d_des_tp: "Designation Type",
  featint: "Intersects",
  feattype: "Type",
  federal_land_access: "Federal Land Access",
  forestname: "Forest Name",
  gnis_name: "GNIS Name",
  histname: "Name",
  hu_10_name: "HUC 10 Name",
  hu_12_name: "HUC 12 Name",
  lengthft: "Length(ft)",
  lengthkm: "Length (km)",
  loc_own: "Local Owner",
  locname: "Location Name",
  objectid: "Object ID",
  quad_name: "Quarter Quad",
  reachcode: "Reach Code",
  rivername: "River Name",
  roosttype: "Roost Type",
  resourcetype: "Type",
  site_id: "Site ID",
  streamgroup: "Stream Group",
  system_name: "System Name",
  unit_nm: "Unit Name",
  wetland_type: "Wetland Type",
  widthft: "Width(ft)",
  wv_strname: "WV Stream Name",
  yrblt: "Year Built",
  hibernacul: "Hibernacula"
};

var NEPA_REPORT_ABBREVIATIONS = {
  bars: "BARS",
  dep: "DEP",
  epa: "EPA",
  fas: "FAS",
  ft: "ft",
  gnis: "GNIS",
  huc: "HUC",
  id: "ID",
  nbi: "NBI",
  nhd: "NHD",
  nps: "NPS",
  nfs: "NFS",
  shpo: "SHPO",
  usace: "USACE",
  usgs: "USGS",
  wv: "WV",
  wvdot: "WVDOT"
};

var NEPA_REPORT_TABLE_CELL_PAD_TOP_PT = 0;
var NEPA_REPORT_TABLE_CELL_PAD_BOTTOM_PT = 0;
var NEPA_REPORT_TABLE_CELL_PAD_LEFT_PT = 1.5;
var NEPA_REPORT_TABLE_CELL_PAD_RIGHT_PT = 1;
var NEPA_TABLE_PLACEHOLDER_PREFIX_ = "[[NEPA_TABLE_";
var NEPA_TABLE_PLACEHOLDER_SUFFIX_ = "]]";
var NEPA_BLANK_LINE_SENTINEL_ = "[[NEPA_BLANK_LINE]]";

function createNepaGoogleDoc(analysis, outputFolderId) {
  return buildNepaGoogleDoc_(analysis, outputFolderId, {
    title: "Section 408 Screening Report",
    fileSuffix: " - Section 408 Screening"
  });
}

function unlockNepaDriveFile_(fileId) {
  if (!fileId || typeof Drive === "undefined" || !Drive || !Drive.Files) return false;
  try {
    var file = Drive.Files.get(fileId, {
      supportsAllDrives: true,
      fields: "contentRestrictions"
    });
    var restrictions = (file && file.contentRestrictions) || [];
    if (!restrictions.some(function(item) { return item && item.readOnly; })) {
      return false;
    }
    Drive.Files.update(
      { contentRestrictions: [{ readOnly: false }] },
      fileId,
      null,
      { supportsAllDrives: true, fields: "id,contentRestrictions" }
    );
    return true;
  } catch (error) {
    Logger.log("Could not unlock copied Drive file " + fileId + ": " +
      (error && error.message ? error.message : String(error)));
    return false;
  }
}

function buildNepaGoogleDoc_(analysis, outputFolderId, options) {
  options = options || {};
  var projectName = analysis.projectName || NEPA_CONFIG.projectName;
  if (!NEPA_CONFIG.reportTemplateId) {
    throw new Error("Configure the Google Docs report template ID in Main.gs.");
  }

  var reportTitle = sanitizeDriveName(projectName + (options.fileSuffix || " - Section 408 Screening"));
  var templateFile = DriveApp.getFileById(NEPA_CONFIG.reportTemplateId);
  var reportFile = outputFolderId
    ? templateFile.makeCopy(reportTitle, DriveApp.getFolderById(outputFolderId))
    : templateFile.makeCopy(reportTitle);
  var docId = reportFile.getId();

  // Unlock the copied template file before inserting report content
  unlockNepaDriveFile_(docId);

  var initialDoc = Docs.Documents.get(docId, { includeTabsContent: true });
  var tab = initialDoc.tabs && initialDoc.tabs[0];
  if (!tab || !tab.tabProperties || !tab.tabProperties.tabId) {
    throw new Error("Google Docs did not return tab content for the report template.");
  }
  var tabId = tab.tabProperties.tabId;
  var availableWidth = getAvailableWidthFromTab_(tab);

  var builder = new NepaDocBuilder_(tabId, availableWidth);
  var results = getReportLayerResults(analysis.results);

  appendReportProjectHeader(builder, analysis, results, options);
  appendReportLayerResults(builder, results, options);

  // Pass 1: insert all text, headings, bullets, links, and table placeholders
  flushDocsBatchRequests_(docId, builder.requests);

  // Pass 2 & 3: replace placeholders with tables, then populate & style all tables
  if (builder.tables.length) {
    insertAndFormatReportTables_(docId, tabId, builder.tables);
  }

  // Pass 4: remove unintended double line breaks / empty table paragraphs,
  // then restore the single intentional blank line after the project info block.
  try {
    cleanupReportLineBreaks_(docId, tabId);
  } catch (cleanupError) {
    Logger.log("Report line-break cleanup skipped: " +
      (cleanupError && cleanupError.message ? cleanupError.message : String(cleanupError)));
    try {
      flushDocsBatchRequests_(docId, [{
        replaceAllText: {
          containsText: {
            text: NEPA_BLANK_LINE_SENTINEL_,
            matchCase: true
          },
          replaceText: ""
        }
      }]);
    } catch (sentinelError) {
      Logger.log("Could not clear blank-line sentinel: " +
        (sentinelError && sentinelError.message ? sentinelError.message : String(sentinelError)));
    }
  }

  if (typeof shareDriveResourceWithDomain_ === "function") {
    shareDriveResourceWithDomain_(reportFile);
  }

  return {
    id: docId,
    url: "https://docs.google.com/document/d/" + docId + "/edit",
    name: reportFile.getName()
  };
}

function getAvailableWidthFromTab_(tab) {
  var docStyle = tab.documentTab && tab.documentTab.documentStyle;
  if (!docStyle || !docStyle.pageSize || !docStyle.pageSize.width) return 522;
  var pageWidth = Number(docStyle.pageSize.width.magnitude || 612);
  var marginLeft = Number((docStyle.marginLeft && docStyle.marginLeft.magnitude) || 45);
  var marginRight = Number((docStyle.marginRight && docStyle.marginRight.magnitude) || 45);
  var available = pageWidth - marginLeft - marginRight;
  return isFinite(available) && available > 0 ? available : 522;
}

function flushDocsBatchRequests_(documentId, requests) {
  for (var offset = 0; offset < requests.length; offset += 500) {
    Docs.Documents.batchUpdate({ requests: requests.slice(offset, offset + 500) }, documentId);
  }
}

function NepaDocBuilder_(tabId, availableWidth) {
  this.tabId = tabId;
  this.availableWidth = availableWidth;
  this.index = 1;
  this.requests = [];
  this.tables = [];
}

NepaDocBuilder_.prototype.addParagraph = function(value, namedStyle, fontSize, bold, formatting) {
  formatting = formatting || {};
  var text = String(value === null || value === undefined ? "" : value);
  var line = text + "\n";
  var start = this.index;
  var end = start + line.length;

  this.requests.push({
    insertText: { location: { index: start, tabId: this.tabId }, text: line }
  });

  var weight = bold ? 700 : (formatting.weightedFontWeight || 400);
  var textStyle = {
    weightedFontFamily: { fontFamily: "Roboto", weight: weight },
    fontSize: { magnitude: fontSize || 10, unit: "PT" },
    bold: !!bold,
    underline: false
  };
  var fields = "weightedFontFamily,fontSize,bold,underline";
  if (formatting.linkUrl && text.length > 0) {
    textStyle.link = { url: formatting.linkUrl };
    fields += ",link";
  }
  this.requests.push({
    updateTextStyle: {
      range: { startIndex: start, endIndex: end, tabId: this.tabId },
      textStyle: textStyle,
      fields: fields
    }
  });
  if (text.length > 0 && Array.isArray(formatting.links)) {
    for (var li = 0; li < formatting.links.length; li++) {
      var linkSpec = formatting.links[li];
      if (!linkSpec || !linkSpec.url) continue;
      var linkStart = Math.max(0, Number(linkSpec.start) || 0);
      var linkEnd = Math.min(text.length, Number(linkSpec.end) || 0);
      if (linkEnd <= linkStart) continue;
      this.requests.push({
        updateTextStyle: {
          range: { startIndex: start + linkStart, endIndex: start + linkEnd, tabId: this.tabId },
          textStyle: {
            link: { url: linkSpec.url },
            underline: true
          },
          fields: "link,underline"
        }
      });
    }
  }
  if (text.length > 0 && formatting.boldPrefixLength && formatting.boldPrefixLength > 0 && formatting.boldPrefixLength <= text.length) {
    this.requests.push({
      updateTextStyle: {
        range: { startIndex: start, endIndex: start + formatting.boldPrefixLength, tabId: this.tabId },
        textStyle: {
          weightedFontFamily: { fontFamily: "Roboto", weight: formatting.prefixWeight || 700 },
          bold: true
        },
        fields: "weightedFontFamily,bold"
      }
    });
  }

  var indentStart = formatting.indentStart !== undefined ? formatting.indentStart : 0;
  var indentFirstLine = formatting.indentFirstLine !== undefined ? formatting.indentFirstLine : indentStart;
  this.requests.push({
    updateParagraphStyle: {
      range: { startIndex: start, endIndex: end, tabId: this.tabId },
      paragraphStyle: {
        lineSpacing: 100,
        spaceAbove: { magnitude: formatting.spacingBefore || 0, unit: "PT" },
        spaceBelow: { magnitude: formatting.spacingAfter || 0, unit: "PT" },
        indentStart: { magnitude: indentStart, unit: "PT" },
        indentFirstLine: { magnitude: indentFirstLine, unit: "PT" }
      },
      fields: "lineSpacing,spaceAbove,spaceBelow,indentStart,indentFirstLine"
    }
  });

  this.index = end;
};

NepaDocBuilder_.prototype.addBullet = function(value, indentStart, indentFirstLine, fontSize) {
  var text = String(value === null || value === undefined ? "" : value);
  var line = text + "\n";
  var start = this.index;
  var end = start + line.length;

  this.requests.push({
    insertText: { location: { index: start, tabId: this.tabId }, text: line }
  });
  this.requests.push({
    createParagraphBullets: {
      range: { startIndex: start, endIndex: end, tabId: this.tabId },
      bulletPreset: "BULLET_DISC_CIRCLE_SQUARE"
    }
  });
  this.requests.push({
    updateTextStyle: {
      range: { startIndex: start, endIndex: end, tabId: this.tabId },
      textStyle: {
        weightedFontFamily: { fontFamily: "Roboto", weight: 400 },
        fontSize: { magnitude: fontSize || 10, unit: "PT" },
        bold: false,
        underline: false
      },
      fields: "weightedFontFamily,fontSize,bold,underline"
    }
  });
  this.requests.push({
    updateParagraphStyle: {
      range: { startIndex: start, endIndex: end, tabId: this.tabId },
      paragraphStyle: {
        lineSpacing: 100,
        spaceAbove: { magnitude: 0, unit: "PT" },
        spaceBelow: { magnitude: 0, unit: "PT" },
        indentStart: { magnitude: indentStart, unit: "PT" },
        indentFirstLine: { magnitude: indentFirstLine, unit: "PT" }
      },
      fields: "lineSpacing,spaceAbove,spaceBelow,indentStart,indentFirstLine"
    }
  });

  this.index = end;
};

NepaDocBuilder_.prototype.addTable = function(rows, tableType, sourceRows) {
  var tableIndex = this.tables.length;
  var colWidths = reportTableColumnWidths(
    sourceRows || rows,
    tableType,
    true,
    this.availableWidth,
    10
  );
  this.tables.push({
    rows: rows,
    tableType: tableType,
    colWidths: colWidths
  });
  this.addParagraph(
    NEPA_TABLE_PLACEHOLDER_PREFIX_ + tableIndex + NEPA_TABLE_PLACEHOLDER_SUFFIX_,
    "NORMAL_TEXT",
    10,
    false
  );
};

function isEmptyBodyParagraphElement_(element) {
  if (!element || !element.paragraph || element.startIndex === undefined || element.endIndex === undefined) {
    return false;
  }
  var parts = element.paragraph.elements || [];
  if (!parts.length) return true;
  var combined = "";
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    if (!part.textRun) return false;
    combined += part.textRun.content || "";
  }
  return combined.replace(/\r?\n/g, "") === "";
}

function cleanupReportLineBreaks_(documentId, tabId) {
  var doc = Docs.Documents.get(documentId, { includeTabsContent: true });
  var tab = findTabById_(doc.tabs, tabId);
  var content = (tab.documentTab && tab.documentTab.body && tab.documentTab.body.content) || [];
  if (!content.length) return;

  var lastElement = content[content.length - 1];
  var bodyMaxEndIndex = lastElement && lastElement.endIndex !== undefined ? lastElement.endIndex : 0;
  var deleteRanges = [];
  var collapseRequests = [];

  for (var i = 0; i < content.length; i++) {
    var el = content[i];
    if (!isEmptyBodyParagraphElement_(el)) continue;

    var nextIsNonParagraph = i + 1 < content.length && !content[i + 1].paragraph;
    var isFinalTrailingNewline = el.endIndex >= bodyMaxEndIndex;

    // Skip the mandatory final trailing newline of the document body
    if (isFinalTrailingNewline) continue;

    // Google Docs forbids deleting the paragraph break immediately before a table/sectionBreak
    // via deleteContentRange, so collapse it to 1pt with zero spacing before deleting other lines.
    if (nextIsNonParagraph) {
      collapseRequests.push({
        updateTextStyle: {
          range: { startIndex: el.startIndex, endIndex: el.endIndex, tabId: tabId },
          textStyle: {
            weightedFontFamily: { fontFamily: "Roboto", weight: 400 },
            fontSize: { magnitude: 1, unit: "PT" }
          },
          fields: "weightedFontFamily,fontSize"
        }
      });
      collapseRequests.push({
        updateParagraphStyle: {
          range: { startIndex: el.startIndex, endIndex: el.endIndex, tabId: tabId },
          paragraphStyle: {
            lineSpacing: 100,
            spaceAbove: { magnitude: 0, unit: "PT" },
            spaceBelow: { magnitude: 0, unit: "PT" }
          },
          fields: "lineSpacing,spaceAbove,spaceBelow"
        }
      });
      continue;
    }

    deleteRanges.push({ startIndex: el.startIndex, endIndex: el.endIndex });
  }

  // Apply collapseRequests BEFORE deleteRequests while pre-deletion indices are still valid
  if (collapseRequests.length) {
    try {
      flushDocsBatchRequests_(documentId, collapseRequests);
    } catch (collapseError) {
      Logger.log("Skipped collapsing non-deletable table break: " +
        (collapseError && collapseError.message ? collapseError.message : String(collapseError)));
    }
  }

  deleteRanges.sort(function(a, b) { return b.startIndex - a.startIndex; });
  var deleteRequests = deleteRanges.map(function(rng) {
    return {
      deleteContentRange: {
        range: { startIndex: rng.startIndex, endIndex: rng.endIndex, tabId: tabId }
      }
    };
  });

  try {
    if (deleteRequests.length) {
      flushDocsBatchRequests_(documentId, deleteRequests);
    }
  } catch (deleteError) {
    Logger.log("Batch empty-paragraph deletion failed, retrying individually: " +
      (deleteError && deleteError.message ? deleteError.message : String(deleteError)));
    for (var dr = 0; dr < deleteRequests.length; dr++) {
      try {
        Docs.Documents.batchUpdate({ requests: [deleteRequests[dr]] }, documentId);
      } catch (singleDeleteError) {
        Logger.log("Skipped non-deletable empty paragraph: " +
          (singleDeleteError && singleDeleteError.message ? singleDeleteError.message : String(singleDeleteError)));
      }
    }
  }

  // Convert the sentinel line into a clean single blank line after removing double line breaks
  flushDocsBatchRequests_(documentId, [{
    replaceAllText: {
      containsText: {
        text: NEPA_BLANK_LINE_SENTINEL_,
        matchCase: true
      },
      replaceText: ""
    }
  }]);
}

function insertAndFormatReportTables_(documentId, tabId, tableSpecs) {
  // Pass 2: replace placeholders with empty tables in reverse index order
  var docAfterPass1 = Docs.Documents.get(documentId, { includeTabsContent: true });
  var tab1 = findTabById_(docAfterPass1.tabs, tabId);
  var content1 = (tab1.documentTab && tab1.documentTab.body && tab1.documentTab.body.content) || [];
  var bodyEnd1 = content1.length ? content1[content1.length - 1].endIndex : 2;
  var placeholders = [];

  content1.forEach(function(element) {
    if (!element.paragraph || element.startIndex === undefined) return;
    var text = "";
    (element.paragraph.elements || []).forEach(function(part) {
      if (part.textRun) text += part.textRun.content || "";
    });
    var match = text.trim().match(/^\[\[NEPA_TABLE_(\d+)\]\]$/);
    if (match) {
      placeholders.push({
        specIndex: Number(match[1]),
        startIndex: element.startIndex,
        endIndex: Math.max(element.startIndex, element.endIndex - 1)
      });
    }
  });

  placeholders.sort(function(a, b) { return b.startIndex - a.startIndex; });
  var insertRequests = [];
  placeholders.forEach(function(ph) {
    var spec = tableSpecs[ph.specIndex];
    if (!spec || !spec.rows.length || !spec.rows[0].length || ph.endIndex <= ph.startIndex) return;
    insertRequests.push({
      deleteContentRange: {
        range: { startIndex: ph.startIndex, endIndex: ph.endIndex, tabId: tabId }
      }
    });
    insertRequests.push({
      insertTable: {
        rows: spec.rows.length,
        columns: spec.rows[0].length,
        location: { index: ph.startIndex, tabId: tabId }
      }
    });
  });
  flushDocsBatchRequests_(documentId, insertRequests);

  // Pass 3: populate cells + apply column widths, borders, and padding in reverse order
  var docAfterPass2 = Docs.Documents.get(documentId, { includeTabsContent: true });
  var tab2 = findTabById_(docAfterPass2.tabs, tabId);
  var content2 = (tab2.documentTab && tab2.documentTab.body && tab2.documentTab.body.content) || [];
  var docTables = content2.filter(function(el) { return !!el.table; });
  var validSpecs = tableSpecs.filter(function(spec) {
    return !!(spec && spec.rows && spec.rows.length && spec.rows[0] && spec.rows[0].length);
  });

  var cellPadPt = {
    top: { magnitude: NEPA_REPORT_TABLE_CELL_PAD_TOP_PT, unit: "PT" },
    bottom: { magnitude: NEPA_REPORT_TABLE_CELL_PAD_BOTTOM_PT, unit: "PT" },
    left: { magnitude: NEPA_REPORT_TABLE_CELL_PAD_LEFT_PT, unit: "PT" },
    right: { magnitude: NEPA_REPORT_TABLE_CELL_PAD_RIGHT_PT, unit: "PT" }
  };
  var zeroPadPt = { magnitude: 0, unit: "PT" };
  var formatRequests = [];

  for (var t = docTables.length - 1; t >= 0; t--) {
    var element = docTables[t];
    var spec = validSpecs[t];
    if (!spec) continue;
    var table = element.table;
    var rows = spec.rows;
    var rowCount = rows.length;
    var colCount = rows[0].length;
    var tableStart = element.startIndex;

    // 1. Column widths
    if (spec.colWidths) {
      spec.colWidths.forEach(function(width, colIdx) {
        formatRequests.push({
          updateTableColumnProperties: {
            tableStartLocation: { index: tableStart, tabId: tabId },
            columnIndices: [colIdx],
            tableColumnProperties: {
              widthType: "FIXED_WIDTH",
              width: { magnitude: width, unit: "PT" }
            },
            fields: "widthType,width"
          }
        });
      });
    }

    // 2. Borders & cell padding
    var hasIndent = rows[0][0] === "" && rows[0][1] !== "";
    var dataColumns = [];
    for (var c = 0; c < colCount; c++) {
      if (hasIndent && c === 0) continue;
      dataColumns.push(c);
    }

    var baseCellStyle = reportTableInvisibleBorders();
    baseCellStyle.paddingTop = cellPadPt.top;
    baseCellStyle.paddingBottom = cellPadPt.bottom;
    baseCellStyle.paddingLeft = cellPadPt.left;
    baseCellStyle.paddingRight = cellPadPt.right;
    baseCellStyle.contentAlignment = "MIDDLE";
    formatRequests.push(reportTableCellStyleRequest(
      tableStart, tabId, 0, 0, rowCount, colCount,
      baseCellStyle,
      "borderTop,borderBottom,borderLeft,borderRight,paddingTop,paddingBottom,paddingLeft,paddingRight,contentAlignment"
    ));
    formatRequests.push(reportTableCellStyleRequest(
      tableStart, tabId, 0, 0, 1, colCount,
      reportTableBorderStyle(0.5, ["borderTop"]), "borderTop"
    ));
    formatRequests.push(reportTableCellStyleRequest(
      tableStart, tabId, 0, 0, 1, colCount,
      reportTableBorderStyle(1, ["borderBottom"]), "borderBottom"
    ));

    if (hasIndent) {
      var indentStyle = reportTableInvisibleBorders();
      indentStyle.paddingLeft = zeroPadPt;
      indentStyle.paddingRight = zeroPadPt;
      formatRequests.push(reportTableCellStyleRequest(
        tableStart, tabId, 0, 0, rowCount, 1,
        indentStyle, "borderTop,borderBottom,borderLeft,borderRight,paddingLeft,paddingRight"
      ));
      if (dataColumns.length) {
        formatRequests.push(reportTableCellStyleRequest(
          tableStart, tabId, 0, dataColumns[0], rowCount, 1,
          reportTableInvisibleBorders(), "borderLeft"
        ));
      }
    }

    reportTableDataColumnGroups(dataColumns).forEach(function(group) {
      var runStart = -1;
      for (var r = 1; r <= rowCount; r++) {
        var hasValues = r < rowCount;
        if (hasValues && runStart === -1) runStart = r;
        if ((!hasValues || r === rowCount) && runStart !== -1) {
          var rowSpan = r - runStart;
          for (var gci = 0; gci < group.length - 1; gci++) {
            formatRequests.push(reportTableCellStyleRequest(
              tableStart, tabId, runStart, group[gci], rowSpan, 1,
              reportTableBorderStyle(0.5, ["borderRight"]), "borderRight"
            ));
          }
          runStart = -1;
        }
      }
    });

    // 3. Populate and style cells in reverse row/column order
    for (var r = rowCount - 1; r >= 0; r--) {
      var docRow = table.tableRows[r];
      for (var c = colCount - 1; c >= 0; c--) {
        var cellText = String(rows[r][c] === null || rows[r][c] === undefined ? "" : rows[r][c]);
        var cell = docRow.tableCells[c];
        var cellStart = cell.content[0].startIndex;
        var isHeaderRow = r === 0;
        var fontSize = 10;
        var fontWeight = isHeaderRow ? 700 : 400;

        if (cellText.length > 0) {
          formatRequests.push({
            insertText: { location: { index: cellStart, tabId: tabId }, text: cellText }
          });
        }
        formatRequests.push({
          updateTextStyle: {
            range: { startIndex: cellStart, endIndex: cellStart + cellText.length + 1, tabId: tabId },
            textStyle: {
              weightedFontFamily: { fontFamily: "Roboto", weight: fontWeight },
              fontSize: { magnitude: fontSize, unit: "PT" },
              bold: isHeaderRow,
              underline: false
            },
            fields: "weightedFontFamily,fontSize,bold,underline"
          }
        });
        formatRequests.push({
          updateParagraphStyle: {
            range: { startIndex: cellStart, endIndex: cellStart + cellText.length + 1, tabId: tabId },
            paragraphStyle: {
              lineSpacing: 100,
              spaceAbove: { magnitude: 0, unit: "PT" },
              spaceBelow: { magnitude: 0, unit: "PT" }
            },
            fields: "lineSpacing,spaceAbove,spaceBelow"
          }
        });
      }
    }
  }

  flushDocsBatchRequests_(documentId, formatRequests);
}

function findTabById_(tabs, tabId) {
  for (var i = 0; i < (tabs || []).length; i++) {
    if (tabs[i].tabProperties && tabs[i].tabProperties.tabId === tabId) return tabs[i];
    if (tabs[i].childTabs) {
      var found = findTabById_(tabs[i].childTabs, tabId);
      if (found) return found;
    }
  }
  return tabs && tabs[0];
}

function appendReportProjectHeader(builder, analysis, results, options) {
  options = options || {};
  var projectName = analysis.projectName || NEPA_CONFIG.projectName;
  builder.addParagraph(options.title || "Section 408 Screening Report", "NORMAL_TEXT", 12, true);
  builder.addParagraph("Project Name: " + projectName, "NORMAL_TEXT", 12, true);
  if (analysis.stateProjectNumber) {
    builder.addParagraph("State Number: " + analysis.stateProjectNumber, "NORMAL_TEXT", 12, true);
  }
  if (analysis.federalProjectNumber) {
    builder.addParagraph("Federal Number: " + analysis.federalProjectNumber, "NORMAL_TEXT", 12, true);
  }

  var metadata = analysis.metadata || {};
  appendProjectInformationLine(builder, "County", metadata.countyNames);
  appendProjectInformationLine(builder, "WVDOH District", metadata.wvdohDistrictNames);
  appendProjectInformationLine(builder, "Quarter Quad", metadata.quadrangles);
  appendProjectInformationLine(builder, "USACE District", metadata.usaceDistrictNames);
  appendProjectInformationLine(builder, "Project Type", analysis.projectType);
  appendProjectCenterLines(builder, metadata.center);

  // Mark the intentional blank line between the basic project information block and the report data below it
  builder.addParagraph(NEPA_BLANK_LINE_SENTINEL_, "NORMAL_TEXT", 10, false);
}

function appendReportLayerResults(builder, results, options) {
  results.forEach(function(result) {
    try {
      appendReportLayerResult(builder, result, options);
    } catch (error) {
      appendReportFailure(builder, reportLayerDisplayName(result), error);
    }
  });
}

function appendReportFailure(builder, label, error) {
  var detail = error && error.message ? error.message : String(error);
  Logger.log("Could not add report details for " + label + ": " + detail);
  try {
    builder.addParagraph(
      "REPORT ERROR - " + label + ": " + reportErrorMessage(detail),
      "NORMAL_TEXT",
      10,
      false,
      { indentStart: 14.4 }
    );
  } catch (markerError) {
    Logger.log("Could not add the report error marker for " + label + ": " +
      (markerError && markerError.message ? markerError.message : markerError));
  }
}

function appendReportLayerResult(builder, result, options) {
  if (result.name === "Section 408 - USACE") {
    appendSection408Report_(builder, result, options);
    return;
  }
  var label = reportLayerDisplayName(result);
  appendReportResultHeading(builder, label, result.status, (result.features || []).length);
  if (result.status === "ERROR" || result.status === "WARNING") {
    builder.addParagraph(
      (result.status === "ERROR" ? "CHECK MANUALLY: " : "WARNING: ") +
        reportErrorMessage(result.error),
      "NORMAL_TEXT",
      10,
      false,
      { indentStart: 14.4 }
    );
    return;
  }
  if (result.status === "NO") return;
  if (result.truncated) {
    builder.addParagraph(
      "The query reached its record limit; the result list may be incomplete.",
      "NORMAL_TEXT",
      10,
      false,
      { indentStart: 14.4 }
    );
  }
  appendFeatureDetails(builder, result);
}

function formatSection408DistanceSuffix_(feature) {
  if (!feature || typeof feature.distanceMiles !== "number" || !isFinite(feature.distanceMiles)) {
    return "";
  }
  return " - " + Math.max(0, feature.distanceMiles).toFixed(2) + " miles";
}

function getMinimumSection408DistanceMiles_(features) {
  var minDistance = null;
  (features || []).forEach(function(feature) {
    if (!feature || typeof feature.distanceMiles !== "number" || !isFinite(feature.distanceMiles)) return;
    var val = Math.max(0, feature.distanceMiles);
    if (minDistance === null || val < minDistance) minDistance = val;
  });
  return minDistance;
}

function appendSection408Report_(builder, result, options) {
  appendReportResultHeading(builder, "Section 408 - USACE", result.status, 0);
  builder.addParagraph(
    "DISCLAIMER: NO EMAILS ARE SENT FOR 408 SCREENINGS",
    "NORMAL_TEXT", 10, true, { indentStart: 14.4 }
  );
  if (result.status === "ERROR") {
    builder.addParagraph(
      "CHECK MANUALLY: Section 408 screening is incomplete. " + reportErrorMessage(result.error),
      "NORMAL_TEXT", 10, false, { indentStart: 14.4 }
    );
  }
  (result.districts || []).forEach(function(district) {
    var matches = district.matches || [];
    var errors = district.errors || [];
    builder.addParagraph(district.name + " District", "NORMAL_TEXT", 10, true, { indentStart: 14.4 });
    if (district.hasMappingProtocol === false) {
      builder.addParagraph(
        district.name + " District does not have a Section 408 mapping protocol. Mapping process skipped.",
        "NORMAL_TEXT", 10, false, { indentStart: 14.4 }
      );
      if (district.email) {
        builder.addParagraph(
          "Send Section 408 coordination email to: " + district.email +
            (district.contactNote ? " (" + district.contactNote + ")" : ""),
          "NORMAL_TEXT", 10, false, { indentStart: 14.4 }
        );
      } else {
        builder.addParagraph(
          "Confirm the " + district.name + " District Section 408 email recipient via USACE HQ Section 408 (HQ-Section408@usace.army.mil).",
          "NORMAL_TEXT", 10, false, { indentStart: 14.4 }
        );
      }
      return;
    }
    if (matches.length) {
      builder.addParagraph(
        "Features present within 5 miles. Send a letter to the " + district.name + " District.",
        "NORMAL_TEXT", 10, false, { indentStart: 14.4 }
      );
      matches.forEach(function(match) {
        builder.addParagraph(match.name + ":", "NORMAL_TEXT", 10, true, { indentStart: 23.4 });
        if (match.name === "Land Parcel Area") {
          var parcelGroups = Object.create(null);
          match.features.forEach(function(feature) {
            var parcelId = propertyValue(feature.properties || {}, "LANDPARCELIDPK");
            var group = parcelId === null || parcelId === undefined
              ? "" : String(parcelId).split("-")[0].trim();
            group = group || "Unknown (missing or invalid LANDPARCELIDPK)";
            if (!parcelGroups[group]) parcelGroups[group] = { count: 0, features: [] };
            parcelGroups[group].count++;
            parcelGroups[group].features.push(feature);
          });
          Object.keys(parcelGroups).sort().forEach(function(group) {
            var entry = parcelGroups[group];
            var count = entry.count;
            var minDist = getMinimumSection408DistanceMiles_(entry.features);
            var distText = minDist !== null
              ? (count === 1 ? " - " + minDist.toFixed(2) + " miles" : " - nearest " + minDist.toFixed(2) + " miles")
              : "";
            builder.addBullet(group + ": " + count + (count === 1 ? " parcel" : " parcels") + distText, 32.4, 23.4, 10);
          });
          return;
        }
        if (match.name === "NLD Public - Closure Structures" && match.features.length >= 5) {
          var minClosureDist = getMinimumSection408DistanceMiles_(match.features);
          var closureDistText = minClosureDist !== null ? " - nearest " + minClosureDist.toFixed(2) + " miles" : "";
          builder.addBullet(match.features.length + " closure structures present" + closureDistText, 32.4, 23.4, 10);
          return;
        }
        if (match.name === "NLD Public - Alignment Lines") {
          appendSection408AlignmentLineCounts_(builder, match.features);
          return;
        }
        if (match.name === "NLD Public - Floodwalls") {
          appendSection408GroupedCommunities_(builder, match.features, "SPONSORS", "Sponsor", true);
          return;
        }
        if (match.name === "NLD Public - Leveed Areas") {
          appendSection408GroupedCommunities_(builder, match.features, "LEVEED_AREA_METHOD", "Levee Method", false);
          return;
        }
        match.features.forEach(function(feature, index) {
          var properties = feature.properties || {};
          var fields = match.fields || Object.keys(properties).filter(function(key) {
            return properties[key] !== null && properties[key] !== undefined &&
              String(properties[key]).trim() !== "";
          });
          var details = fields.map(function(key) {
            var value = propertyValue(properties, key);
            value = value && typeof value === "object" ? JSON.stringify(value) : reportCellValue(value);
            return reportHeaderLabel(key) + ": " + value;
          });
          var baseLabel = details.length ? details.join("; ") : "Feature " + (index + 1);
          builder.addBullet(baseLabel + formatSection408DistanceSuffix_(feature), 32.4, 23.4, 10);
        });
      });
    } else if (!errors.length) {
      if (district.name === "Huntington") {
        var hPrefix = "No 408 concerns within 5 miles, print map from: ";
        var hLinkText = "Huntington District Public 408 Viewer";
        var hLinkUrl = "https://experience.arcgis.com/experience/8c23108a0d9c4aa0bf2d430f3463c562/page/408-Viewer?views=Layers";
        builder.addParagraph(hPrefix + hLinkText, "NORMAL_TEXT", 10, false, {
          indentStart: 14.4,
          links: [{
            start: hPrefix.length,
            end: hPrefix.length + hLinkText.length,
            url: hLinkUrl
          }]
        });
        builder.addParagraph("Huntington District Instructions:", "NORMAL_TEXT", 10, false, { indentStart: 14.4 });
        builder.addParagraph("HAHA Good Luck", "NORMAL_TEXT", 10, false, { indentStart: 23.4 });
      } else {
        var pPrefix = "No 408 concerns within 5 miles, print maps from: ";
        var pLink1Text = "Pittsburgh District Local Protection Project Buffer Map";
        var pLink1Url = "https://lrp.maps.arcgis.com/apps/dashboards/88c5a93c88b44fa9a6729234ff5e0c37#";
        var pMiddle = " AND ";
        var pLink2Text = "The USACE Civil Works Map";
        var pLink2Url = "https://geospatial.sec.usace.army.mil/arcgis/apps/experiencebuilder/experience/?id=539d92557af94da98311fec802cbdbe4";
        var pLink1Start = pPrefix.length;
        var pLink1End = pLink1Start + pLink1Text.length;
        var pLink2Start = pLink1End + pMiddle.length;
        var pLink2End = pLink2Start + pLink2Text.length;
        builder.addParagraph(
          pPrefix + pLink1Text + pMiddle + pLink2Text,
          "NORMAL_TEXT",
          10,
          false,
          {
            indentStart: 14.4,
            links: [
              { start: pLink1Start, end: pLink1End, url: pLink1Url },
              { start: pLink2Start, end: pLink2End, url: pLink2Url }
            ]
          }
        );
        builder.addParagraph("USACE Civil Works Map Instructions:", "NORMAL_TEXT", 10, false, { indentStart: 14.4 });
        builder.addParagraph(
          "Toggle off - Corps Projects, National Channel Framework, and National Levee Database",
          "NORMAL_TEXT", 10, false, { indentStart: 23.4 }
        );
        builder.addParagraph(
          "Toggle on - Civil Works Land Data Migration -> Land Parcel Line and Land Parcel Areas",
          "NORMAL_TEXT", 10, false, { indentStart: 23.4 }
        );
      }
    }
  });
}

function appendSection408AlignmentLineCounts_(builder, features) {
  var counts = Object.create(null);
  (features || []).forEach(function(feature) {
    var properties = feature.properties || {};
    var rawType = propertyValue(properties, "ALIGN_TYPE");
    var typeLabel = rawType === null || rawType === undefined || String(rawType).trim() === ""
      ? "Unknown"
      : String(rawType).trim().replace(/\s+/g, " ");
    var key = typeLabel.toLowerCase();
    if (!counts[key]) counts[key] = { label: typeLabel, count: 0, features: [] };
    counts[key].count++;
    counts[key].features.push(feature);
  });
  Object.keys(counts)
    .sort(function(a, b) { return counts[a].label.localeCompare(counts[b].label); })
    .forEach(function(key) {
      var entry = counts[key];
      var minDist = getMinimumSection408DistanceMiles_(entry.features);
      var distText = minDist !== null
        ? (entry.count === 1 ? " - " + minDist.toFixed(2) + " miles" : " - nearest " + minDist.toFixed(2) + " miles")
        : "";
      builder.addBullet(entry.label + " - " + entry.count + distText, 32.4, 23.4, 10);
    });
}

function appendSection408GroupedCommunities_(builder, features, groupField, labelPrefix, splitOnSemicolon) {
  var groups = Object.create(null);
  (features || []).forEach(function(feature) {
    var properties = feature.properties || {};
    var rawGroup = propertyValue(properties, groupField);
    var groupText = reportCellValue(rawGroup).trim();
    var groupValues = splitOnSemicolon && groupText !== "—"
      ? groupText.split(/\s*;\s*/).filter(function(item) { return item.length > 0; })
      : [groupText];
    if (!groupValues.length) groupValues = ["—"];

    var rawCommunities = propertyValue(properties, "COMMUNITY_NAMES");
    var communityList = rawCommunities === null || rawCommunities === undefined
      ? []
      : String(rawCommunities).split(/[,;]+/);

    groupValues.forEach(function(value) {
      var label = value.replace(/\s+/g, " ").trim() || "—";
      var key = label.toLowerCase();
      if (!groups[key]) groups[key] = { label: label, communities: Object.create(null), features: [] };
      groups[key].features.push(feature);
      communityList.forEach(function(community) {
        var cleaned = String(community || "").replace(/\s+/g, " ").trim();
        if (!cleaned || cleaned === "—" || cleaned === "-") return;
        var communityKey = cleaned.toLowerCase();
        if (!groups[key].communities[communityKey]) groups[key].communities[communityKey] = cleaned;
      });
    });
  });

  Object.keys(groups)
    .sort(function(a, b) { return groups[a].label.localeCompare(groups[b].label); })
    .forEach(function(key) {
      var group = groups[key];
      var communities = Object.keys(group.communities)
        .map(function(communityKey) { return group.communities[communityKey]; })
        .sort(function(a, b) { return a.localeCompare(b); });
      var servingText = communities.length ? communities.join(", ") : "—";
      var minDist = getMinimumSection408DistanceMiles_(group.features);
      var distText = minDist !== null ? " - nearest " + minDist.toFixed(2) + " miles" : "";
      builder.addBullet(labelPrefix + ": " + group.label + ", Serving - " + servingText + distText, 32.4, 23.4, 10);
    });
}

function appendReportResultHeading(builder, label, status, featureCount) {
  var suffix = status ? " - " + status : "";
  if (status === "YES" && featureCount > 0) {
    suffix += " - " + featureCount + " intersecting feature" + (featureCount === 1 ? "" : "s");
  }
  builder.addParagraph(label + suffix, "NORMAL_TEXT", 10, false, {
    boldPrefixLength: label.length,
    prefixWeight: 700
  });
}

function reportLayerDisplayName(result) {
  return String(result.displayName || result.name || "");
}

function reportCellValue(value) {
  return value === null || value === undefined || String(value).trim() === "" ? "—" : String(value);
}

function appendProjectCenterLines(builder, center) {
  if (!center || center.length < 2) return;
  builder.addParagraph("ECZ Center Latitude: " + formatReportCoordinate(center[1]), "NORMAL_TEXT", 11, false);
  builder.addParagraph("ECZ Center Longitude: " + formatReportCoordinate(center[0]), "NORMAL_TEXT", 11, false);
}

function formatReportCoordinate(value) {
  var number = Number(value);
  if (!isFinite(number)) return String(value);
  return number.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
}

function getReportLayerResults(results) {
  var projectInformationLayers = ["County", "Quarter Quad", "USACE_Districts"];
  return results.filter(function(result) {
    return projectInformationLayers.indexOf(result.name) === -1;
  });
}

function appendProjectInformationLine(builder, label, values) {
  if (values === null || values === undefined) return;
  var list = Array.isArray(values) ? values : [values];
  list = list.filter(function(value) {
    return value !== null && value !== undefined && String(value).trim() !== "";
  });
  if (list.length) builder.addParagraph(label + " - " + list.join(", "), "NORMAL_TEXT", 11, false);
}

function reportHeaderLabel(fieldName) {
  var field = String(fieldName || "").trim();
  var mapped = NEPA_REPORT_FIELD_LABELS[field.toLowerCase()];
  if (mapped) return mapped;
  return field
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .split(/\s+/)
    .map(function(word) {
      var lower = word.toLowerCase();
      return NEPA_REPORT_ABBREVIATIONS[lower] ||
        (word ? lower.charAt(0).toUpperCase() + lower.slice(1) : "");
    })
    .join(" ");
}

function reportErrorMessage(error) {
  var message = String(error || "Screening could not be completed.");
  return message.replace(/https?:\/\/\S+?:(?=\s)/g, "the configured service:");
}

function appendReportTable(builder, rows, tableType) {
  var tableRows = rows.map(function(row) {
    return [""].concat(row);
  });
  builder.addTable(tableRows, tableType, rows);
}

function appendFeatureDetails(builder, result) {
  var configLayer = getNepaLayer(result.name);
  var fields = configLayer && configLayer.fields
    ? configLayer.fields
    : NEPA_CONFIG.detailFields[result.name];
  if (!fields || !fields.length) return;

  var maxRows = 500;
  if (fields.length === 1) {
    var featureCount = Math.min(result.features.length, maxRows);
    for (var featureIndex = 0; featureIndex < featureCount; featureIndex++) {
      var value = propertyValue(result.features[featureIndex].properties || {}, fields[0]);
      builder.addBullet(reportCellValue(value), 23.4, 14.4, 10);
    }
    if (result.features.length > maxRows) {
      builder.addParagraph(
        "Feature list limited to " + maxRows + " of " + result.features.length + " returned features.",
        "NORMAL_TEXT", 10, false, { indentStart: 14.4 }
      );
    }
    return;
  }

  var tableRows = [fields];
  var featureCount = Math.min(result.features.length, maxRows);
  for (var i = 0; i < featureCount; i++) {
    var properties = result.features[i].properties || {};
    tableRows.push(fields.map(function(field) {
      return reportCellValue(propertyValue(properties, field));
    }));
  }
  tableRows[0] = tableRows[0].map(function(field) { return reportHeaderLabel(field); });
  if (tableRows.length > 1) appendReportTable(builder, tableRows, result.name);
  if (result.features.length > maxRows) {
    builder.addParagraph(
      "Detail table limited to " + maxRows + " of " + result.features.length + " returned features.",
      "NORMAL_TEXT", 10, false, { indentStart: 14.4 }
    );
  }
}

function measureRobotoTextWidthPt_(text, fontSizePt, isBold) {
  var str = String(text === null || text === undefined ? "" : text);
  if (!str.length) return 0;
  var ems = 0;
  var narrowChars = "ilI1.,'!|:;()[]/-";
  var wideChars = "MW@%&mw";
  for (var i = 0; i < str.length; i++) {
    var ch = str.charAt(i);
    if (narrowChars.indexOf(ch) !== -1) ems += 0.28;
    else if (ch === " ") ems += 0.26;
    else if (wideChars.indexOf(ch) !== -1) ems += 0.82;
    else if (ch >= "A" && ch <= "Z" || ch >= "0" && ch <= "9") ems += 0.60;
    else ems += 0.50;
  }
  return ems * (Number(fontSizePt) || 10) * (isBold ? 1.07 : 1.0);
}

function reportTableColumnWidths(rows, tableType, includeIndent, maxTableWidth, fontSizePt) {
  if (!rows.length || !rows[0].length) return [];
  maxTableWidth = Number(maxTableWidth);
  if (!isFinite(maxTableWidth) || maxTableWidth <= 0) maxTableWidth = 522;
  var effectiveFontPt = Number(fontSizePt) || 10;
  var fontScale = effectiveFontPt / 10;

  var columnCount = rows[0].length;
  var widths = [];
  var minimumWidths = [];
  var minColPt = Math.max(22, 26 * fontScale);
  var cellHorizontalPad = (NEPA_REPORT_TABLE_CELL_PAD_LEFT_PT + NEPA_REPORT_TABLE_CELL_PAD_RIGHT_PT) + 4 * fontScale;

  for (var columnIndex = 0; columnIndex < columnCount; columnIndex++) {
    var maxDataWidth = 0;
    var maxHeaderWidth = 0;
    for (var rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      var value = rows[rowIndex][columnIndex];
      var lines = String(value === null || value === undefined ? "" : value).split(/\r?\n/);
      for (var lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        if (rowIndex === 0) {
          maxHeaderWidth = Math.max(
            maxHeaderWidth,
            measureRobotoTextWidthPt_(lines[lineIndex], effectiveFontPt, true)
          );
        } else {
          maxDataWidth = Math.max(
            maxDataWidth,
            measureRobotoTextWidthPt_(lines[lineIndex], effectiveFontPt, false)
          );
        }
      }
    }
    var headerColWidth = Math.max(minColPt, Math.ceil((maxHeaderWidth + cellHorizontalPad) * 10) / 10);
    var dataColWidth = Math.max(minColPt, Math.ceil((maxDataWidth + cellHorizontalPad) * 10) / 10);
    widths.push(Math.max(headerColWidth, dataColWidth));
    minimumWidths.push(headerColWidth);
  }

  if (includeIndent) {
    widths.unshift(14.4);
    minimumWidths.unshift(14.4);
  }
  var totalWidth = widths.reduce(function(sum, width) { return sum + width; }, 0);
  if (totalWidth > maxTableWidth) {
    var minimumTotal = minimumWidths.reduce(function(sum, width) { return sum + width; }, 0);
    if (minimumTotal >= maxTableWidth) {
      if (includeIndent) {
        var dataWidth = maxTableWidth - 14.4;
        var minimumDataWidth = minimumTotal - 14.4;
        var dataScale = minimumDataWidth > 0 ? dataWidth / minimumDataWidth : 0;
        widths = minimumWidths.map(function(width, index) {
          return index === 0 ? 14.4 : Math.max(16, width * dataScale);
        });
      } else {
        var scale = maxTableWidth / minimumTotal;
        widths = minimumWidths.map(function(width) { return Math.max(16, width * scale); });
      }
    } else {
      var availableForContent = maxTableWidth - minimumTotal;
      var naturalContentWidth = totalWidth - minimumTotal;
      var contentScale = naturalContentWidth > 0 ? Math.min(1, availableForContent / naturalContentWidth) : 0;
      widths = widths.map(function(width, index) {
        return minimumWidths[index] + (width - minimumWidths[index]) * contentScale;
      });
    }
    if (widths.some(function(width) { return !isFinite(width) || width <= 0; })) {
      throw new Error("Could not determine valid report table column widths.");
    }
  }
  return widths;
}

function reportTableDataColumnGroups(dataColumns) {
  var groups = [];
  dataColumns.forEach(function(columnIndex) {
    var group = groups.length ? groups[groups.length - 1] : null;
    if (!group || group[group.length - 1] + 1 !== columnIndex) {
      group = [];
      groups.push(group);
    }
    group.push(columnIndex);
  });
  return groups;
}

function reportTableCellStyleRequest(startIndex, tabId, rowIndex, columnIndex, rowSpan, columnSpan,
                                     tableCellStyle, fields) {
  return {
    updateTableCellStyle: {
      tableRange: {
        tableCellLocation: {
          tableStartLocation: { index: startIndex, tabId: tabId },
          rowIndex: rowIndex,
          columnIndex: columnIndex
        },
        rowSpan: rowSpan,
        columnSpan: columnSpan
      },
      tableCellStyle: tableCellStyle,
      fields: fields
    }
  };
}

function reportTableBorderStyle(width, borderNames) {
  var style = {};
  borderNames.forEach(function(name) {
    style[name] = {
      color: { color: { rgbColor: { red: 0, green: 0, blue: 0 } } },
      width: { magnitude: width, unit: "PT" },
      dashStyle: "SOLID"
    };
  });
  return style;
}

function reportTableInvisibleBorders() {
  var invisible = {
    color: { color: { rgbColor: { red: 1, green: 1, blue: 1 } } },
    width: { magnitude: 0, unit: "PT" },
    dashStyle: "SOLID"
  };
  return {
    borderTop: invisible,
    borderBottom: invisible,
    borderLeft: invisible,
    borderRight: invisible
  };
}

function shareDriveResourceWithDomain_(resourceOrId, domain) {
  var shareDomain = String(
    domain || (typeof NEPA_CONFIG !== "undefined" && NEPA_CONFIG && NEPA_CONFIG.workspaceShareDomain) || "wv.gov"
  ).trim();
  if (!shareDomain || !resourceOrId) return { shared: false, domain: shareDomain };

  var resourceId = typeof resourceOrId === "string"
    ? resourceOrId
    : (typeof resourceOrId.getId === "function" ? resourceOrId.getId() : "");
  if (!resourceId) return { shared: false, domain: shareDomain };

  if (typeof Drive !== "undefined" && Drive && Drive.Permissions &&
      typeof Drive.Permissions.create === "function") {
    try {
      Drive.Permissions.create(
        {
          type: "domain",
          role: "reader",
          domain: shareDomain,
          allowFileDiscovery: false
        },
        resourceId,
        {
          supportsAllDrives: true,
          sendNotificationEmail: false
        }
      );
      return { shared: true, domain: shareDomain, method: "Drive.Permissions.create" };
    } catch (driveError) {
      Logger.log("Drive.Permissions.create domain share warning for " + resourceId + ": " +
        (driveError && driveError.message ? driveError.message : String(driveError)));
    }
  }

  try {
    var target = typeof resourceOrId === "string"
      ? (DriveApp.getFileById(resourceId) || DriveApp.getFolderById(resourceId))
      : resourceOrId;
    if (target && typeof target.setSharing === "function" &&
        typeof DriveApp !== "undefined" && DriveApp.Access && DriveApp.Permission) {
      target.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW);
      return { shared: true, domain: shareDomain, method: "DriveApp.setSharing" };
    }
  } catch (driveAppError) {
    Logger.log("DriveApp domain share warning for " + resourceId + ": " +
      (driveAppError && driveAppError.message ? driveAppError.message : String(driveAppError)));
  }

  return { shared: false, domain: shareDomain };
}

function moveDriveFileToFolder(fileId, folderId) {
  if (!folderId) return;
  DriveApp.getFileById(fileId).moveTo(DriveApp.getFolderById(folderId));
}

function sanitizeDriveName(name) {
  return String(name || "Section 408 Screening").replace(/[\\/:*?"<>|]/g, "_").trim();
}

function exportNepaFileAsPdf(file, outputFolderId) {
  if (!file || !file.id) throw new Error("Cannot export PDF because the source file ID is missing.");
  var blob = null;
  var lastError = null;
  for (var attempt = 0; attempt < 2; attempt++) {
    try {
      blob = DriveApp.getFileById(file.id).getAs("application/pdf");
      if (blob && blob.getBytes && blob.getBytes().length) break;
      blob = null;
      throw new Error("Google Drive returned an empty PDF blob.");
    } catch (error) {
      lastError = error;
      if (attempt === 0 && typeof Utilities !== "undefined" && Utilities.sleep) {
        Utilities.sleep(750);
      }
    }
  }
  if (!blob) {
    throw new Error("PDF export failed after retry: " +
      (lastError && lastError.message ? lastError.message : String(lastError)));
  }
  blob.setName(sanitizeDriveName(file.name || "Section 408 Screening").replace(/\.pdf$/i, "") + ".pdf");
  var pdf = outputFolderId
    ? DriveApp.getFolderById(outputFolderId).createFile(blob)
    : DriveApp.createFile(blob);
  if (!pdf || !pdf.getId()) throw new Error("Google Drive did not create the exported PDF.");
  shareDriveResourceWithDomain_(pdf);
  Logger.log("Section 408 PDF exported: " + pdf.getName());
  return { id: pdf.getId(), url: pdf.getUrl(), name: pdf.getName() };
}