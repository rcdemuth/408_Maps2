var properties = PropertiesService.getScriptProperties();
var NEPA_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
var NEPA_MAX_INLINE_GEOJSON_CHARS = 45000;
var NEPA_MAX_PROJECT_GEOJSON_BYTES = 10 * 1024 * 1024;
var NEPA_MAX_LINEAR_BUFFER_METERS = 100000;
var NEPA_LRS_URL = "https://gis.transportation.wv.gov/arcgis/rest/services/Roads_And_Highways/Publication_LRS/MapServer/exts/LRSServer";
var NEPA_LRS_NETWORK_LAYER_ID = 89;
//var NEPA_OUTPUT_SPREADSHEET = properties.getProperty(ECZ_OUTPUT_SPREADSHEET_ID);
var NEPA_OUTPUT_SPREADSHEET_ID = properties.getProperty('ECZ_OUTPUT_SPREADSHEET_ID');;
var NEPA_PROJECT_PARENT_FOLDER_ID = properties.getProperty('PARENT_FOLDER_ID');
var NEPA_COUNTIES = [
  "01-Barbour", "02-Berkeley", "03-Boone", "04-Braxton", "05-Brooke", "06-Cabell",
  "07-Calhoun", "08-Clay", "09-Doddridge", "10-Fayette", "11-Gilmer", "12-Grant",
  "13-Greenbrier", "14-Hampshire", "15-Hancock", "16-Hardy", "17-Harrison", "18-Jackson",
  "19-Jefferson", "20-Kanawha", "21-Lewis", "22-Lincoln", "23-Logan", "24-McDowell",
  "25-Marion", "26-Marshall", "27-Mason", "28-Mercer", "29-Mineral", "30-Mingo",
  "31-Monongalia", "32-Monroe", "33-Morgan", "34-Nicholas", "35-Ohio", "36-Pendleton",
  "37-Pleasants", "38-Pocahontas", "39-Preston", "40-Putnam", "41-Raleigh", "42-Randolph",
  "43-Ritchie", "44-Roane", "45-Summers", "46-Taylor", "47-Tucker", "48-Tyler",
  "49-Upshur", "50-Wayne", "51-Webster", "52-Wetzel", "53-Wirt", "54-Wood", "55-Wyoming",
  "00-Other"
];
var NEPA_WVDOH_MEASURES_API_URL = "https://gis.transportation.wv.gov/api/measures/";
var NEPA_SUBMISSIONS_SHEET_NAME = "Submissions";
var NEPA_SUBMISSION_HEADERS = [
  "Submitted at",
  "PM Email",
  "Submitter Email",
  "Project name",
  "State number",
  "Federal number",
  "Original file name",
  "Project type",
  "Modified GeoJSON",
  "Project Folder",
  "Timestamp Completed"
];
var NEPA_PROJECT_TYPES = ["Bridge", "Small Structure", "Linear", "Other"];
var NEPA_AUTHORIZED_GROUP_EMAIL = properties.getProperty('NEPA_GROUP');
var NEPA_EMAIL_LIST_SPREADSHEET_ID = properties.getProperty('NEPA_EMAILS');

function isUserAuthorized_() {
  if (typeof Session === "undefined") return true; 
  var userEmail = "";
  try {
    userEmail = Session.getActiveUser().getEmail();
  } catch (e) {}
  if (!userEmail) {
    try {
      userEmail = Session.getEffectiveUser().getEmail();
    } catch (e) {}
  }
  if (!userEmail) return false; 

  // 1. Primary check: Authorized emails spreadsheet
  var authorizedEmails = getAuthorizedEmails_();
  if (authorizedEmails && authorizedEmails.length) {
    var lower = userEmail.toLowerCase();
    for (var i = 0; i < authorizedEmails.length; i++) {
      if (authorizedEmails[i].toLowerCase() === lower) {
        return true;
      }
    }
  }

  // 2. Secondary fallback: Google Group
  if (typeof GroupsApp !== "undefined" && GroupsApp.getGroupByEmail) {
    try {
      var group = GroupsApp.getGroupByEmail(NEPA_AUTHORIZED_GROUP_EMAIL);
      if (group && group.hasUser(userEmail)) {
        return true;
      }
    } catch (e) {}
  }

  return false; 
}

function getAuthorizedEmails_() {
  if (typeof CacheService !== "undefined" && CacheService.getScriptCache) {
    try {
      var cached = CacheService.getScriptCache().get("nepa_authorized_emails");
      if (cached) return JSON.parse(cached);
    } catch (e) {}
  }

  var emails = [];
  if (typeof SpreadsheetApp !== "undefined") {
    try {
      var ss = SpreadsheetApp.openById(NEPA_EMAIL_LIST_SPREADSHEET_ID);
      var sheet = ss.getSheets()[0];
      var lastRow = sheet.getLastRow();
      if (lastRow >= 1) {
        var values = sheet.getRange(1, 2, lastRow, 1).getValues(); // Column B
        for (var i = 0; i < values.length; i++) {
          var val = String(values[i][0] || "").trim();
          if (val && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
            if (emails.indexOf(val) === -1) {
              emails.push(val);
            }
          }
        }
      }
    } catch (err) {
      if (typeof Logger !== "undefined") Logger.log("Authorized email list could not be read: " + (err.message || err));
    }
  }

  if (typeof CacheService !== "undefined" && CacheService.getScriptCache && emails.length) {
    try {
      CacheService.getScriptCache().put("nepa_authorized_emails", JSON.stringify(emails), 1800);
    } catch (e) {}
  }
  return emails;
}

var MAINTENANCE_MESSAGE = "Sorry, the script is taking a break to archive completed jobs. Please come back at 4am.";

// Maintenance runs 12:45 AM to 3:15 AM Eastern.
function isMaintenanceWindow_(now) {
  var date = now || new Date();
  var hour = Number(Utilities.formatDate(date, "America/New_York", "H"));
  var minute = Number(Utilities.formatDate(date, "America/New_York", "m"));
  var minutesOfDay = hour * 60 + minute;
  return minutesOfDay >= 45 && minutesOfDay <= 3 * 60 + 15;
}

function assertNotInMaintenance_() {
  if (isMaintenanceWindow_()) {
    throw new Error(MAINTENANCE_MESSAGE);
  }
}

function getAuthorizedEmails() {
  assertNotInMaintenance_();
  if (!isUserAuthorized_()) {
    throw new Error("Access restricted: You must be a member of " + NEPA_AUTHORIZED_GROUP_EMAIL + " to use this tool.");
  }
  return getAuthorizedEmails_();
}

function doGet() {
  if (isMaintenanceWindow_()) {
    return HtmlService.createHtmlOutput(
      "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width, initial-scale=1'><style>" +
      "body { font-family: Arial, sans-serif; background: #fff; margin: 0; padding: 40px 16px; color: #1f2933; }" +
      ".card { max-width: 600px; margin: 40px auto; border: 1px solid #d9e1e8; border-radius: 8px; padding: 32px; }" +
      "h1 { color: #b45309; font-size: 22px; margin-top: 0; }" +
      "</style></head><body><div class='card'><h1>Taking a Break</h1><p>" + MAINTENANCE_MESSAGE + "</p></div></body></html>")
      .setTitle("ECZ Screening - Maintenance");
  }
  if (!isUserAuthorized_()) {
    var userEmail = "";
    try { userEmail = Session.getActiveUser().getEmail(); } catch (e) {}
    var deniedHtml = "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width, initial-scale=1'><style>" +
      "body { font-family: Arial, sans-serif; background: #f4f6f8; margin: 0; padding: 40px 16px; color: #1f2933; }" +
      ".card { max-width: 600px; margin: 40px auto; background: #fff; border: 1px solid #d9e1e8; border-radius: 8px; padding: 32px; box-shadow: 0 2px 4px rgba(0,0,0,0.05); }" +
      "h1 { color: #8d1a12; font-size: 22px; margin-top: 0; }" +
      "p { line-height: 1.6; color: #52616b; }" +
      "</style></head><body>" +
      "<div class='card'>" +
      "<h1>Access Restricted</h1>" +
      "<p>You do not have permission to access the ECZ Screening tool. This application is restricted to members of <strong>DOT DD Env_Sec_GIS_Data</strong> (<code>" + NEPA_AUTHORIZED_GROUP_EMAIL + "</code>)." +
      (userEmail ? "<br><br>Signed in as: <strong>" + userEmail + "</strong>" : "") +
      "</p>" +
      "<p>If you require access, please contact your administrator to be added to the group.</p>" +
      "</div></body></html>";
    return HtmlService.createHtmlOutput(deniedHtml)
      .setTitle("Access Restricted - ECZ Screening");
  }

  var template = HtmlService.createTemplateFromFile("Index");
  template.authorizedEmails = getAuthorizedEmails_();
  return template.evaluate()
    .setTitle("DOH NEPA Screening Tool")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

function prepareEczForConfirmation(formData) {
  assertNotInMaintenance_();
  return prepareEczForConfirmation_(formData);
}

function prepareEczForConfirmation_(formData) {
  if (!isUserAuthorized_()) {
    throw new Error("Access restricted: You must be a member of " + NEPA_AUTHORIZED_GROUP_EMAIL + " to use this tool.");
  }
  if (!formData || typeof formData !== "object") {
    throw new Error("The upload form did not provide project information.");
  }

  var email = String(formData.email || "").trim();
  var projectName = String(formData.projectName || "").trim();
  var projectType = String(formData.projectType || "").trim();
  var stateNumber = String(formData.stateNumber || "").trim();
  var federalNumber = String(formData.federalNumber || "").trim();
  var county = String(formData.county || "").trim();
  var bufferDistanceMeters = formData.bufferDistanceMeters === undefined ||
      formData.bufferDistanceMeters === null || String(formData.bufferDistanceMeters).trim() === ""
    ? 15
    : Number(formData.bufferDistanceMeters);
  var fileName = String(formData.fileName || "").trim();
  var fileBase64 = String(formData.fileBase64 || "");
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error("Enter a valid email address.");
  }
  if (!projectName) throw new Error("Enter a project name.");
  if (NEPA_PROJECT_TYPES.indexOf(projectType) === -1) {
    throw new Error("Choose Bridge, Small Structure, Linear, or Other as the project type.");
  }
  if (!stateNumber) throw new Error("Enter a state number.");
  if (projectName.length > 200 || stateNumber.length > 80 || federalNumber.length > 80) {
    throw new Error("Project name and project numbers must be within their maximum lengths.");
  }
  if (projectType === "Linear" && (!isFinite(bufferDistanceMeters) ||
      bufferDistanceMeters < 5 || bufferDistanceMeters > NEPA_MAX_LINEAR_BUFFER_METERS)) {
    throw new Error("Enter a linear buffer distance of at least 5 and no more than 100000 meters.");
  }
  validateProjectCounty(county);

  var rawFeatureCollection;
  if (formData.boundarySource === "route") {
    if (projectType !== "Linear") throw new Error("Route/milepoint input is only available for Linear projects.");
    var routeId = buildWvRouteId_(formData.route);
    rawFeatureCollection = fetchRouteSegmentGeoJson_(routeId, formData.route.beginMeasure, formData.route.endMeasure);
    fileName = "Route " + routeId + " " + Number(formData.route.beginMeasure) + "-" + Number(formData.route.endMeasure);
  } else if (formData.boundarySource === "route_points") {
    if (projectType !== "Linear") throw new Error("Point-to-point routing is only available for Linear projects.");
    rawFeatureCollection = parseSubmittedProjectGeoJson_(formData.projectGeoJson);
    fileName = fileName || "Routed centerline.geojson";
  } else if (formData.boundarySource === "draw") {
    rawFeatureCollection = parseSubmittedProjectGeoJson_(formData.projectGeoJson);
    fileName = "Drawn ECZ.geojson";
  } else {
    if (!/\.kml$|\.kmz$/i.test(fileName)) throw new Error("Choose a .kml or .kmz file.");
    if (!fileBase64 || fileBase64.length > Math.ceil(NEPA_MAX_UPLOAD_BYTES * 4 / 3) + 16) {
      throw new Error("The upload is empty or exceeds the 10 MiB file limit.");
    }
    var fileBytes;
    try {
      fileBytes = Utilities.base64Decode(fileBase64);
    } catch (error) {
      throw new Error("The uploaded file could not be decoded: " + (error.message || error));
    }
    if (!fileBytes.length || fileBytes.length > NEPA_MAX_UPLOAD_BYTES) {
      throw new Error("The upload is empty or exceeds the 10 MiB file limit.");
    }
    var contentType = /\.kml$/i.test(fileName)
      ? "application/vnd.google-earth.kml+xml"
      : "application/vnd.google-earth.kmz";
    var upload = Utilities.newBlob(fileBytes, contentType, fileName);
    var kmlText = extractKmlFromKmz_(upload);
    rawFeatureCollection = kmlToGeoJson_(kmlText);
  }

  if (formData.boundarySource === "draw" && projectType !== "Linear") {
    validateDrawnPolygonBoundary_(rawFeatureCollection);
  }
  var hasLineGeometry = rawFeatureCollection.features.some(function(f) {
  return f.geometry && (f.geometry.type === "LineString" || f.geometry.type === "MultiLineString");
  });
  if (projectType === "Linear" && hasLineGeometry) {
    rawFeatureCollection = bufferLinearBoundary_(rawFeatureCollection, bufferDistanceMeters);
  }
  var project = prepareEczBoundary_(rawFeatureCollection);
  if (projectType === "Linear") {
    project.boundaryProcessing.processingSteps.unshift(
      "Buffered the selected centerline by " + bufferDistanceMeters + " meters with Turf.js."
    );
  }

  var downloads = getRepairedEczDownloads_(project, projectName || "Repaired_ECZ");

  return {
    preparedGeoJson: {
      type: project.type,
      features: project.features
    },
    boundaryProcessing: project.boundaryProcessing,
    summary: {
      email: email,
      projectName: projectName,
      projectType: projectType,
      stateNumber: stateNumber,
      federalNumber: federalNumber,
      county: county,
      fileName: fileName,
      bufferDistanceMeters: projectType === "Linear" ? bufferDistanceMeters : ""
    },
    downloads: downloads
  };
}

function confirmEczSubmission(submissionData) {
  assertNotInMaintenance_();
  return confirmEczSubmission_(submissionData);
}

function confirmEczSubmission_(submissionData) {
  if (!isUserAuthorized_()) {
    throw new Error("Access restricted: You must be a member of " + NEPA_AUTHORIZED_GROUP_EMAIL + " to use this tool.");
  }
  if (!submissionData || !submissionData.summary || !submissionData.preparedGeoJson) {
    throw new Error("Invalid confirmation data.");
  }

  var summary = submissionData.summary;
  var geoJsonText = typeof submissionData.preparedGeoJson === "string"
    ? submissionData.preparedGeoJson
    : JSON.stringify(submissionData.preparedGeoJson);

  var sheetResult = appendEczSubmission_({
    email: summary.email,
    projectName: summary.projectName,
    projectType: summary.projectType,
    stateNumber: summary.stateNumber,
    federalNumber: summary.federalNumber,
    county: summary.county,
    fileName: summary.fileName,
    bufferDistanceMeters: summary.bufferDistanceMeters,
    geoJsonText: geoJsonText
  });

  var formUrl = "";
  if (typeof ScriptApp !== "undefined" && ScriptApp.getService) {
    try {
      formUrl = ScriptApp.getService().getUrl();
    } catch (e) {}
  }

  return {
    rowNumber: sheetResult.rowNumber,
    sheetName: sheetResult.sheetName,
    formUrl: formUrl,
    warnings: sheetResult.warnings,
    screening: sheetResult.screening
  };
}

//
/*
function runEczGeoJsonConversion_(formData) {
  var prep = prepareEczForConfirmation_(formData);
  var confirmed = confirmEczSubmission_({
    summary: prep.summary,
    preparedGeoJson: prep.preparedGeoJson
  });

  if (confirmed.warnings && confirmed.warnings.length) {
    prep.boundaryProcessing.warnings = prep.boundaryProcessing.warnings.concat(confirmed.warnings);
  }
  return {
    rowNumber: confirmed.rowNumber,
    sheetName: confirmed.sheetName,
    boundaryProcessing: prep.boundaryProcessing,
    formUrl: confirmed.formUrl,
    downloads: prep.downloads
  };
}
*/

function fetchWvdohMeasures(path) {
  var key = "wvdoh_m_" + String(path || "").replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 200);
  if (typeof CacheService !== "undefined" && CacheService.getScriptCache) {
    try {
      var cached = CacheService.getScriptCache().get(key);
      if (cached) return JSON.parse(cached);
    } catch (e) {}
  }

  var url = NEPA_WVDOH_MEASURES_API_URL + String(path || "");
  var response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) {
    throw new Error("The WVDOH measures API returned HTTP " + response.getResponseCode() + ".");
  }
  var content = response.getContentText();
  try {
    var data = JSON.parse(content);
    if (typeof CacheService !== "undefined" && CacheService.getScriptCache && content.length < 100000) {
      try {
        CacheService.getScriptCache().put(key, content, 21600); // cache for 6 hours
      } catch (e) {}
    }
    return data;
  } catch (error) {
    throw new Error("The WVDOH measures API returned an unreadable response.");
  }
}

function buildWvRouteId_(route) {
  if (!route || typeof route !== "object") throw new Error("Enter route information.");
  var full = String(route.routeId || "").trim().toUpperCase();
  if (full) {
    if (!/^[A-Z0-9]{4,40}$/.test(full)) throw new Error("The route ID contains invalid characters.");
    return full;
  }
  throw new Error("Select a route using the Route ID builder dropdowns.");
}

function fetchRouteSegmentGeoJson_(routeId, beginMeasure, endMeasure) {
  var begin = Number(beginMeasure);
  var end = Number(endMeasure);
  if (!isFinite(begin) || !isFinite(end) || begin < 0 || end < 0) {
    throw new Error("Enter valid beginning and ending mile points.");
  }
  if (begin === end) throw new Error("Beginning and ending mile points must differ.");
  var locations = [{ routeId: routeId, fromMeasure: Math.min(begin, end), toMeasure: Math.max(begin, end) }];
  var url = NEPA_LRS_URL + "/networkLayers/" + NEPA_LRS_NETWORK_LAYER_ID + "/measureToGeometry" +
    "?f=json&outSR=4326&temporalViewDate=&gdbVersion=" +
    "&locations=" + encodeURIComponent(JSON.stringify(locations));
  var response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) {
    throw new Error("The WVDOT LRS service returned HTTP " + response.getResponseCode() + ".");
  }
  var data;
  try {
    data = JSON.parse(response.getContentText());
  } catch (error) {
    throw new Error("The WVDOT LRS service returned an unreadable response.");
  }
  if (data.error) throw new Error("WVDOT LRS error: " + (data.error.message || "request failed"));
  var location = data.locations && data.locations[0];
  if (!location || location.status !== "esriLocatingOK" || !location.geometry) {
    throw new Error("No route geometry was found for route " + routeId + " between those mile points (" +
      (location && location.status || "no result") + ").");
  }
  var paths = location.geometry.paths ||
    (location.geometry.type === "polyline" && location.geometry.paths) || [];
  paths = paths.map(function(path) {
    return path.map(function(point) { return [point[0], point[1]]; });
  }).filter(function(path) { return path.length >= 2; });
  if (!paths.length) throw new Error("The WVDOT LRS service returned no line geometry.");
  return {
    type: "FeatureCollection",
    features: paths.map(function(path) {
      return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: path } };
    })
  };
}

function calculateRouteFromPoints(points) {
  if (!Array.isArray(points) || points.length < 2) {
    throw new Error("Select at least two points on the map.");
  }
  points.forEach(function(pt, idx) {
    if (!Array.isArray(pt) || pt.length < 2 || !isFinite(pt[0]) || !isFinite(pt[1])) {
      throw new Error("Point " + (idx + 1) + " has invalid coordinates.");
    }
  });

  // 1. If 2 points, try WVDOT LRS first for official state route centerline & mile points
  if (points.length === 2) {
    try {
      var lrsResult = tryWvdotLrsRoute_(points[0], points[1]);
      if (lrsResult && lrsResult.features && lrsResult.features.length) {
        return lrsResult;
      }
    } catch (err) {
      // Fall through to Google Directions within Google Workspace
    }
  }

  // 2. Fall back to Google Maps DirectionFinder within the Google Apps Script ecosystem
  return routeViaGoogleDirections_(points);
}

function tryWvdotLrsRoute_(pt1, pt2) {
  var locations = [
    { geometry: { x: pt1[0], y: pt1[1] } },
    { geometry: { x: pt2[0], y: pt2[1] } }
  ];
  var url = NEPA_LRS_URL + "/networkLayers/" + NEPA_LRS_NETWORK_LAYER_ID + "/geometryToMeasure" +
    "?f=json&inSR=4326&tolerance=100&locations=" + encodeURIComponent(JSON.stringify(locations));
  var response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) return null;
  var data;
  try {
    data = JSON.parse(response.getContentText());
  } catch (err) {
    return null;
  }
  if (!data.locations || data.locations.length < 2) return null;
  var loc1 = data.locations[0];
  var loc2 = data.locations[1];
  if (!loc1.results || !loc1.results.length || !loc2.results || !loc2.results.length) return null;

  var candidates1 = {};
  loc1.results.forEach(function(r) { candidates1[r.routeId] = r.measure; });
  var commonRouteId = null;
  var m1 = 0, m2 = 0;
  for (var i = 0; i < loc2.results.length; i++) {
    var r2 = loc2.results[i];
    if (candidates1[r2.routeId] !== undefined) {
      commonRouteId = r2.routeId;
      m1 = candidates1[commonRouteId];
      m2 = r2.measure;
      break;
    }
  }
  if (!commonRouteId || Math.abs(m1 - m2) < 0.0001) return null;

  var geoJson = fetchRouteSegmentGeoJson_(commonRouteId, Math.min(m1, m2), Math.max(m1, m2));
  geoJson.routeId = commonRouteId;
  geoJson.fromMeasure = Math.min(m1, m2);
  geoJson.toMeasure = Math.max(m1, m2);
  geoJson.source = "WVDOT LRS";
  return geoJson;
}

function routeViaGoogleDirections_(points) {
  if (typeof Maps === "undefined" || !Maps.newDirectionFinder) {
    throw new Error("Google Maps routing service is not available.");
  }
  var start = points[0];
  var end = points[points.length - 1];
  var finder = Maps.newDirectionFinder()
    .setOrigin(start[1], start[0])
    .setDestination(end[1], end[0])
    .setMode(Maps.DirectionFinder.Mode.DRIVING);
  for (var i = 1; i < points.length - 1; i++) {
    finder.addWaypoint(points[i][1], points[i][0]);
  }
  var res = finder.getDirections();
  if (!res || res.status !== "OK" || !res.routes || !res.routes.length) {
    throw new Error("Could not find a driving route between the selected points (" + (res && res.status || "no route") + ").");
  }
  var overview = res.routes[0].overview_polyline && res.routes[0].overview_polyline.points;
  if (!overview) {
    throw new Error("The routing service did not return route coordinates.");
  }
  var coords = decodeGooglePolyline(overview);
  return {
    type: "FeatureCollection",
    source: "Google Directions",
    summary: res.routes[0].summary || "Road Route",
    features: [{
      type: "Feature",
      properties: {
        summary: res.routes[0].summary || "Road Route"
      },
      geometry: {
        type: "LineString",
        coordinates: coords
      }
    }]
  };
}

function decodeGooglePolyline(encoded) {
  var points = [];
  var index = 0, len = encoded.length;
  var lat = 0, lng = 0;
  while (index < len) {
    var b, shift = 0, result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    var dlat = ((result & 1) ? ~(result >> 1) : (result >> 1));
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    var dlng = ((result & 1) ? ~(result >> 1) : (result >> 1));
    lng += dlng;

    points.push([lng * 1e-5, lat * 1e-5]);
  }
  return points;
}

function parseSubmittedProjectGeoJson_(value) {
  var projectGeoJson = value;
  if (typeof projectGeoJson === "string") {
    if (projectGeoJson.length > NEPA_MAX_PROJECT_GEOJSON_BYTES) {
      throw new Error("The drawn GeoJSON exceeds the 10 MiB processing limit.");
    }
    try {
      projectGeoJson = JSON.parse(projectGeoJson);
    } catch (error) {
      throw new Error("The drawn project boundary is not valid GeoJSON.");
    }
  } else if (projectGeoJson) {
    var serialized = JSON.stringify(projectGeoJson);
    if (serialized.length > NEPA_MAX_PROJECT_GEOJSON_BYTES) {
      throw new Error("The drawn GeoJSON exceeds the 10 MiB processing limit.");
    }
  }
  if (!projectGeoJson || projectGeoJson.type !== "FeatureCollection" ||
      !Array.isArray(projectGeoJson.features) || !projectGeoJson.features.length) {
    throw new Error("Draw a project boundary on the map before submitting.");
  }
  projectGeoJson.features.forEach(function(feature) {
    if (!feature || feature.type !== "Feature" || !feature.geometry) {
      throw new Error("The drawn boundary must contain GeoJSON features with geometry.");
    }
    validateSubmittedGeometry_(feature.geometry);
  });
  return projectGeoJson;
}

function validateSubmittedGeometry_(geometry) {
  var supportedTypes = ["Point", "MultiPoint", "LineString", "MultiLineString",
    "Polygon", "MultiPolygon", "GeometryCollection"];
  if (!geometry || supportedTypes.indexOf(geometry.type) === -1) {
    throw new Error("The drawn boundary contains an unsupported GeoJSON geometry.");
  }
  if (geometry.type === "GeometryCollection") {
    if (!Array.isArray(geometry.geometries) || !geometry.geometries.length) {
      throw new Error("The drawn boundary contains an empty geometry collection.");
    }
    geometry.geometries.forEach(validateSubmittedGeometry_);
    return;
  }
  validateSubmittedCoordinateTree(geometry.coordinates);
}

function validateSubmittedCoordinateTree(coordinates) {
  if (!Array.isArray(coordinates) || !coordinates.length) {
    throw new Error("The drawn boundary contains an invalid coordinate structure.");
  }
  if (typeof coordinates[0] === "number" || typeof coordinates[1] === "number") {
    if (coordinates.length < 2 || coordinates.length > 3 ||
        typeof coordinates[0] !== "number" || typeof coordinates[1] !== "number" ||
        !isFinite(coordinates[0]) || !isFinite(coordinates[1]) ||
        coordinates[0] < -180 || coordinates[0] > 180 ||
        coordinates[1] < -90 || coordinates[1] > 90 ||
        (coordinates.length === 3 &&
          (typeof coordinates[2] !== "number" || !isFinite(coordinates[2])))) {
      throw new Error("Drawn coordinates must be finite WGS 84 longitude/latitude values.");
    }
    return;
  }
  coordinates.forEach(validateSubmittedCoordinateTree);
}

function validateDrawnPolygonBoundary_(featureCollection) {
  var validPolygon = featureCollection.features.every(function(feature) {
    return feature && feature.type === "Feature" && feature.geometry &&
      (feature.geometry.type === "Polygon" || feature.geometry.type === "MultiPolygon");
  });
  if (!validPolygon) throw new Error("Draw polygons for non-linear project types.");
}

function removePreviousSpreadsheetRestriction_(spreadsheet) {
  var fileId = spreadsheet.getId();
  var file = Drive.Files.get(fileId, {
    supportsAllDrives: true,
    fields: "contentRestrictions"
  });
  var restrictions = file.contentRestrictions || [];
  var appRestriction = restrictions.some(function(restriction) {
    return restriction.readOnly && restriction.reason === "Locked after submission";
  });
  if (!appRestriction) return;
  if (restrictions.some(function(restriction) {
    return restriction.readOnly && restriction.reason !== "Locked after submission";
  })) {
    throw new Error("Cannot remove the previous submission lock without affecting another Drive content restriction.");
  }
  Drive.Files.update({ contentRestrictions: [{ readOnly: false }] }, fileId, null, {
    supportsAllDrives: true,
    fields: "contentRestrictions"
  });
}

function removePreviousSubmissionSheetProtection_(sheet) {
  var protections = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
  for (var i = 0; i < protections.length; i++) {
    if (protections[i].getDescription() === "Submissions locked") {
      protections[i].remove();
    }
  }
}

function validateProjectCounty(county) {
  if (NEPA_COUNTIES.indexOf(county) === -1) {
    throw new Error("Choose a valid project county.");
  }
}

function sanitizeProjectFolderName(value) {
  return String(value || "")
    .replace(/[\\/]/g, "^")
    .replace(/[\u0000-\u001f:*?"<>|]/g, "")
    .replace(/[\u2013\u2014]/g, "-")
    .trim()
    .toLowerCase() || "nepa screening";
}

function createNepaProjectFolder_(submission, warnings) {
  validateProjectCounty(submission.county);
  warnings = warnings || [];
  var baseName = getRepairedEczFileBaseName_(submission.projectName);
  var geoJson = JSON.parse(submission.geoJsonText);
  var kmlText = geoJsonToKml_(geoJson, baseName);
  var kmlBlob = Utilities.newBlob(kmlText, "application/vnd.google-earth.kml+xml", baseName + ".kml");
  var kmzBlob = createKmzBlobFromKml_(kmlText, baseName);
  if (!kmzBlob) throw new Error("KMZ creation is unavailable.");
  var parentFolder = DriveApp.getFolderById(NEPA_PROJECT_PARENT_FOLDER_ID);
  var matches = parentFolder.getFoldersByName(submission.county);
  var countyFolder = matches.hasNext() ? matches.next() : parentFolder.createFolder(submission.county);
  if (matches.hasNext()) {
    throw new Error("Multiple county folders named " + submission.county + " exist in the project parent folder.");
  }
  var folderName = sanitizeProjectFolderName(submission.stateNumber) + "-" +
    sanitizeProjectFolderName(submission.projectName);
  var projectFolder = countyFolder.createFolder(folderName);
  try {
    projectFolder.createFile(kmlBlob);
    projectFolder.createFile(kmzBlob);
  } catch (error) {
    throw new Error("Unable to save the ECZ files in project folder " + projectFolder.getId() +
      ": " + (error.message || error));
  }
  try {
    exportGeoJsonToShapefile_(geoJson, sanitizeProjectFolderName(submission.projectName), projectFolder.getId());
  } catch (error) {
    var warning = "Shapefile ZIP was not created: " + (error.message || String(error));
    warnings.push(warning);
    Logger.log(warning);
  }
  return projectFolder;
}

function appendEczSubmission_(submission) {
  var submitterEmail = "";
  try {
    submitterEmail = String(Session.getActiveUser().getEmail() || "").trim();
  } catch (e) {}
  if (!submitterEmail) {
    throw new Error("Unable to identify your Google account. Sign in with an account that exposes its email and try again.");
  }
  validateProjectCounty(submission.county);

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error("Another submission is being saved. Please try again.");
  var spreadsheet;
  var sheet;
  var timestampStr;
  var sheetResult;
  try {
    spreadsheet = SpreadsheetApp.openById(NEPA_OUTPUT_SPREADSHEET_ID) //getEczOutputSpreadsheet_();
    removePreviousSpreadsheetRestriction_(spreadsheet);
    sheet = spreadsheet.getSheetByName(NEPA_SUBMISSIONS_SHEET_NAME);
    if (!sheet) {
      var sheets = spreadsheet.getSheets();
      if (sheets.length === 1 && sheets[0].getLastRow() === 0) {
        sheet = sheets[0];
        sheet.setName(NEPA_SUBMISSIONS_SHEET_NAME);
      } else {
        sheet = spreadsheet.insertSheet(NEPA_SUBMISSIONS_SHEET_NAME);
      }
    }
    removePreviousSubmissionSheetProtection_(sheet);
    ensureSubmissionHeaders_(sheet, NEPA_SUBMISSION_HEADERS);
    var geoJsonSheetValue = getGeoJsonSpreadsheetValue_(submission, spreadsheet);
    var warnings = [];
    var projectFolder = createNepaProjectFolder_(submission, warnings);
    timestampStr = new Date().toISOString();
    var values = [
      timestampStr,
      sheetSafeText_(submission.email),
      sheetSafeText_(submitterEmail),
      sheetSafeText_(submission.projectName),
      sheetSafeText_(submission.stateNumber),
      sheetSafeText_(submission.federalNumber),
      sheetSafeText_(submission.fileName),
      sheetSafeText_(submission.projectType),
      sheetSafeText_(geoJsonSheetValue),
      sheetSafeText_(projectFolder.getId())
    ];
    
    var rowNumber;
    try {
      ensureSheetColumnCapacity_(sheet, values.length);
      rowNumber = sheet.getLastRow() + 1;
      sheet.getRange(rowNumber, 1, 1, values.length).setNumberFormat("@");
      sheet.getRange(rowNumber, 1, 1, values.length).setValues([values]);
      SpreadsheetApp.flush();
    } catch (error) {
      throw new Error("Unable to confirm the sheet row for project folder " + projectFolder.getId() +
        ": " + (error.message || error));
    }
    sheetResult = {
      rowNumber: rowNumber,
      spreadsheetUrl: spreadsheet.getUrl(),
      sheetName: sheet.getName(),
      warnings: warnings
    };
  } finally {
    lock.releaseLock();
  }

  sheetResult.screening = sendScreeningWebhook_(timestampStr, rowNumber);
  return sheetResult;
}

function sendScreeningWebhook_(timestampStr, rowNumber) {
  try {
    var backendUrl = properties.getProperty("BACKEND_URL");
    var webhookSecret = properties.getProperty("WEBHOOK_SECRET");
    if (!backendUrl || !webhookSecret) {
      throw new Error("The screening webhook is not configured.");
    }

    var signatureBytes = Utilities.computeHmacSha256Signature(timestampStr, webhookSecret);
    var signatureHex = signatureBytes.map(function(byte) {
      var value = (byte < 0 ? byte + 256 : byte).toString(16);
      return value.length === 1 ? "0" + value : value;
    }).join("");
    var response = UrlFetchApp.fetch(backendUrl, {
      method: "post",
      contentType: "application/json",
      payload: JSON.stringify({ timestamp: timestampStr, signature: signatureHex }),
      headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() },
      followRedirects: false,
      muteHttpExceptions: true
    });
    var responseCode = response.getResponseCode();
    if (responseCode === 302 || responseCode === 303 || responseCode === 307) {
      var headers = response.getHeaders();
      var redirectUrl = headers.Location || headers.location;
      if (!redirectUrl) throw new Error("The screening webhook redirect has no destination.");
      response = UrlFetchApp.fetch(redirectUrl, {
        method: "get",
        headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() },
        followRedirects: false,
        muteHttpExceptions: true
      });
      responseCode = response.getResponseCode();
    }
    if (responseCode < 200 || responseCode >= 300) {
      throw new Error("The screening webhook returned HTTP " + responseCode + ".");
    }
    var result;
    try {
      result = JSON.parse(response.getContentText());
    } catch (error) {
      throw new Error("The screening webhook returned an invalid response.");
    }
    if (!result || result.status !== "success") {
      throw new Error(result && typeof result.message === "string" && result.message
        ? result.message : "The screening webhook did not accept the request.");
    }
    if (result.rowNumber !== rowNumber) {
      throw new Error("The screening webhook did not confirm the submitted row.");
    }
    return { status: "accepted" };
  } catch (error) {
    var message = error && error.message ? error.message : String(error);
    console.error("Screening webhook failed: " + message);
    return { status: "failed", message: message };
  }
}

/*
function getEczOutputSpreadsheet_() {
    var spreadsheetId = NEPA_OUTPUT_SPREADSHEET_ID ||
    properties.getProperty(NEPA_OUTPUT_SPREADSHEET_PROPERTY);
  if (spreadsheetId) return SpreadsheetApp.openById(spreadsheetId);

  var spreadsheet = SpreadsheetApp.create("ECZ GeoJSON Submissions");
  properties.setProperty(NEPA_OUTPUT_SPREADSHEET_PROPERTY, spreadsheet.getId());
  return spreadsheet;
}
*/
function ensureSubmissionHeaders_(sheet, headers) {
  var lastRow;
  try {
    lastRow = sheet.getLastRow();
  } catch (error) {
    throw new Error("Unable to read the Submissions sheet. Check the web app's executing account, spreadsheet access, and Apps Script authorization: " + (error.message || error));
  }
  if (lastRow === 0) {
    ensureSheetColumnCapacity_(sheet, headers.length);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    return;
  }

  var maxCols = sheet.getMaxColumns();
  if (maxCols >= 9) {
    var checkCols = Math.min(maxCols, headers.length);
    var firstRow = sheet.getRange(1, 1, 1, checkCols).getValues()[0];
    if (firstRow[8] === "Buffer distance (m)") {
      sheet.deleteColumn(9);
    }
  }

  var existing = sheet.getRange(1, 1, 1, Math.min(sheet.getMaxColumns(), NEPA_SUBMISSION_HEADERS.length)).getValues()[0];
  for (var i = 0; i < 7; i++) {
    if (String(existing[i] || "").trim().toLowerCase() !== NEPA_SUBMISSION_HEADERS[i].toLowerCase()) {
      throw new Error("The configured output sheet has a different header layout; use a blank Submissions sheet.");
    }
  }
  if (String(existing[7] || "").trim().toLowerCase() !== NEPA_SUBMISSION_HEADERS[7].toLowerCase()) {
    if (existing[7] && !/^Modified GeoJSON(?: \(part 1\))?$/i.test(existing[7])) {
      throw new Error("The configured output sheet has an unexpected column after its submission fields.");
    }
    sheet.insertColumnBefore(8);
  }

  var fixedHeaders = sheet.getRange(1, 1, 1, Math.min(sheet.getMaxColumns(), NEPA_SUBMISSION_HEADERS.length)).getValues()[0];
  for (var fixedColumn = 8; fixedColumn < 10; fixedColumn++) {
    var existingHeader = String(fixedHeaders[fixedColumn] || "").trim();
    var expectedHeader = NEPA_SUBMISSION_HEADERS[fixedColumn];
    var legacyGeoJsonHeader = fixedColumn === 8 && /^Modified GeoJSON \(part 1\)$/i.test(existingHeader);
    if (existingHeader && existingHeader.toLowerCase() !== expectedHeader.toLowerCase() && !legacyGeoJsonHeader) {
      throw new Error("The configured output sheet has a different header layout; use a blank Submissions sheet.");
    }
  }
  var appHeaders = headers.slice(0, 10);
  ensureSheetColumnCapacity_(sheet, appHeaders.length);
  var headersNeedUpdate = appHeaders.some(function(header, index) {
    return fixedHeaders[index] !== header;
  });
  if (headersNeedUpdate) sheet.getRange(1, 1, 1, appHeaders.length).setValues([appHeaders]);
}

function ensureSheetColumnCapacity_(sheet, requiredColumns) {
  var currentColumns = sheet.getMaxColumns();
  if (currentColumns < requiredColumns) {
    sheet.insertColumnsAfter(currentColumns, requiredColumns - currentColumns);
  }
}

function getGeoJsonSpreadsheetValue_(submission, spreadsheet) {
  var geoJsonText = String(submission.geoJsonText || "");
  if (geoJsonText.length <= NEPA_MAX_INLINE_GEOJSON_CHARS) return geoJsonText;
  if (typeof DriveApp === "undefined" || !DriveApp.createFile) {
    throw new Error("The prepared GeoJSON is too large for the spreadsheet and Google Drive is unavailable.");
  }

  var projectName = String(submission.projectName || "ECZ")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .trim()
    .slice(0, 120) || "ECZ";
  var fileName = projectName + " - Modified ECZ.geojson";
  var driveFile;

  try {
    var outputFolders = DriveApp.getFileById && spreadsheet
      ? DriveApp.getFileById(spreadsheet.getId()).getParents()
      : null;
    driveFile = outputFolders && outputFolders.hasNext()
      ? outputFolders.next().createFile(fileName, geoJsonText, "application/geo+json")
      : DriveApp.createFile(fileName, geoJsonText, "application/geo+json");
  } catch (error) {
    throw new Error("Unable to save the oversized GeoJSON to Google Drive: " + (error.message || error));
  }
  return driveFile.getUrl();
}

function sheetSafeText_(value) {
  var text = String(value || "");
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

/**
 * Run this function once from the Apps Script editor to trigger 
 * the OAuth consent screen for all required scopes.
 */
function authorizeApp() {
  try {
    // 1. https://www.googleapis.com/auth/userinfo.email
    var email = Session.getActiveUser().getEmail();
    
    // 2. https://www.googleapis.com/auth/groups
    GroupsApp.getGroups();
    
    // 3. https://www.googleapis.com/auth/drive
    DriveApp.getRootFolder();
    
    // 4. https://www.googleapis.com/auth/spreadsheets
    var ss = SpreadsheetApp; 
    
    // 5. https://www.googleapis.com/auth/script.external_request
    UrlFetchApp.fetch("https://www.google.com", { muteHttpExceptions: true });

    Logger.log("Success! You have authorized all necessary scopes for: " + email);
  } catch (error) {
    Logger.log("Authorization check threw an error, but if you saw the consent screen, you are good to go! Error: " + error.message);
  }
}