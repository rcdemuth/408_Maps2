/**
 * NEPA_CONFIG is the app’s central configuration and fallback values for Section 408 screening.
 */

var NEPA_DEFAULT_SLIDES_TEMPLATE_ID = "13m1ZHqUspX9tNUPey1M-ICbAxT7ue4L7kTwBTrzO5CY";
var NEPA_CONFIG = {
  outputFolderId: "",
  parentFolderId: "1FDVqpxH6MSIUdeFpA1Ykdw6XT_X10GQI",
  workspaceShareDomain: "wv.gov",
  slidesTemplateId: NEPA_DEFAULT_SLIDES_TEMPLATE_ID,
  reportTemplateId: "1YJyxfNveDfjd9YJV0aQSaypfnfE6R2NwjA30F2171Hk",
  projectName: "Section 408 Screening",
  stateProjectNumber: "",
  federalProjectNumber: "",
  projectType: "Other",
  mapFeatureLimit: null,
  pageContentOffsetX: 36,
  pageContentOffsetY: 36,
  mapWidthPt: 540,
  mapHeightPt: 622.8,
  layers: NEPA_LAYER_REGISTRY.layers,
  detailFields: NEPA_LAYER_REGISTRY.detailFields,
  colors: ["#2E86AB", "#F18F01", "#6A994E", "#C73E1D", "#6D597A", "#0081A7", "#BC6C25", "#7B2CBF", "#3A7D44", "#D1495B", "#386641", "#577590", "#A23B72", "#4D908E", "#F3722C", "#5C677D", "#9C6644", "#3D5A80"]
};

var NEPA_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
var NEPA_MAX_PROJECT_GEOJSON_BYTES = 10 * 1024 * 1024;
var NEPA_MAX_LINEAR_BUFFER_METERS = 100000;
var NEPA_PROJECT_TYPES = ["Bridge", "Small Structure", "Linear", "Other"];
var NEPA_LRS_URL = "https://gis.transportation.wv.gov/arcgis/rest/services/Roads_And_Highways/Publication_LRS/MapServer/exts/LRSServer";
var NEPA_LRS_NETWORK_LAYER_ID = 89;
var NEPA_WVDOH_MEASURES_API_URL = "https://gis.transportation.wv.gov/api/measures/";
var NEPA_WV_COUNTY_FOLDERS = {
  "01": "01-Barbour",
  "02": "02-Berkeley",
  "03": "03-Boone",
  "04": "04-Braxton",
  "05": "05-Brooke",
  "06": "06-Cabell",
  "07": "07-Calhoun",
  "08": "08-Clay",
  "09": "09-Doddridge",
  "10": "10-Fayette",
  "11": "11-Gilmer",
  "12": "12-Grant",
  "13": "13-Greenbrier",
  "14": "14-Hampshire",
  "15": "15-Hancock",
  "16": "16-Hardy",
  "17": "17-Harrison",
  "18": "18-Jackson",
  "19": "19-Jefferson",
  "20": "20-Kanawha",
  "21": "21-Lewis",
  "22": "22-Lincoln",
  "23": "23-Logan",
  "24": "24-McDowell",
  "25": "25-Marion",
  "26": "26-Marshall",
  "27": "27-Mason",
  "28": "28-Mercer",
  "29": "29-Mineral",
  "30": "30-Mingo",
  "31": "31-Monongalia",
  "32": "32-Monroe",
  "33": "33-Morgan",
  "34": "34-Nicholas",
  "35": "35-Ohio",
  "36": "36-Pendleton",
  "37": "37-Pleasants",
  "38": "38-Pocahontas",
  "39": "39-Preston",
  "40": "40-Putnam",
  "41": "41-Raleigh",
  "42": "42-Randolph",
  "43": "43-Ritchie",
  "44": "44-Roane",
  "45": "45-Summers",
  "46": "46-Taylor",
  "47": "47-Tucker",
  "48": "48-Tyler",
  "49": "49-Upshur",
  "50": "50-Wayne",
  "51": "51-Webster",
  "52": "52-Wetzel",
  "53": "53-Wirt",
  "54": "54-Wood",
  "55": "55-Wyoming"
};

function getNepaLayer(name) {
  for (var i = 0; i < NEPA_CONFIG.layers.length; i++) {
    if (NEPA_CONFIG.layers[i].name === name) return NEPA_CONFIG.layers[i];
  }
  return null;
}

function doGet() {
  return HtmlService.createTemplateFromFile("Index")
    .evaluate()
    .setTitle("Section 408 Screening Tool")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

function prepareEczForConfirmation(formData) {
  return prepareEczForConfirmation_(formData);
}

function prepareEczForConfirmation_(formData) {
  if (!formData || typeof formData !== "object") {
    throw new Error("The upload form did not provide project information.");
  }

  var projectName = String(formData.projectName || "").trim();
  var projectType = String(formData.projectType || "").trim();
  var stateNumber = String(formData.stateNumber || "").trim();
  var federalNumber = String(formData.federalNumber || "").trim();
  var bufferDistanceMeters = formData.bufferDistanceMeters === undefined ||
      formData.bufferDistanceMeters === null || String(formData.bufferDistanceMeters).trim() === ""
    ? 15
    : Number(formData.bufferDistanceMeters);
  var fileName = String(formData.fileName || "").trim();
  var fileBase64 = String(formData.fileBase64 || "");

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

  var rawFeatureCollection;
  var conversionWarnings = [];
  if (formData.boundarySource === "route") {
    if (projectType !== "Linear") {
      throw new Error("Route/milepoint input is only available for Linear projects.");
    }
    var routeId = buildWvRouteId_(formData.route);
    rawFeatureCollection = fetchRouteSegmentGeoJson_(routeId, formData.route.beginMeasure, formData.route.endMeasure);
    fileName = "Route " + routeId + " " + Number(formData.route.beginMeasure) + "-" + Number(formData.route.endMeasure);
  } else if (formData.boundarySource === "route_points") {
    if (projectType !== "Linear") {
      throw new Error("Point-to-point routing is only available for Linear projects.");
    }
    rawFeatureCollection = parseSubmittedProjectGeoJson_(formData.projectGeoJson);
    fileName = fileName || "Routed centerline.geojson";
  } else if (formData.boundarySource === "draw") {
    rawFeatureCollection = parseSubmittedProjectGeoJson_(formData.projectGeoJson);
    fileName = "Drawn ECZ.geojson";
  } else {
    if (!/\.kml$|\.kmz$/i.test(fileName)) {
      throw new Error("Choose a .kml or .kmz file.");
    }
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
    var kmlText = extractKmlFromKmz(upload);
    rawFeatureCollection = kmlToGeoJson(kmlText);
    if (Array.isArray(rawFeatureCollection.conversionWarnings)) {
      conversionWarnings = rawFeatureCollection.conversionWarnings.slice();
    }
  }

  if (formData.boundarySource === "draw" && projectType !== "Linear") {
    validateDrawnPolygonBoundary_(rawFeatureCollection);
  }
  var hasLineGeometry = rawFeatureCollection.features.some(function(feature) {
    return feature && feature.geometry &&
      (feature.geometry.type === "LineString" || feature.geometry.type === "MultiLineString");
  });
  var bufferedLinear = false;
  if (projectType === "Linear" && hasLineGeometry) {
    rawFeatureCollection = bufferLinearBoundary_(rawFeatureCollection, bufferDistanceMeters);
    bufferedLinear = true;
  }

  var project = prepareEczBoundary(rawFeatureCollection);
  if (bufferedLinear) {
    project.boundaryProcessing.processingSteps.unshift(
      "Buffered the selected centerline by " + bufferDistanceMeters + " meters with Turf.js."
    );
  }
  if (conversionWarnings.length) {
    conversionWarnings.forEach(function(warning) {
      project.boundaryProcessing.warnings.push("KML conversion: " + warning);
    });
  }

  var downloads = getRepairedEczDownloads_(project, projectName || "Repaired_ECZ");

  return {
    preparedGeoJson: {
      type: project.type,
      features: project.features
    },
    boundaryProcessing: project.boundaryProcessing,
    summary: {
      projectName: projectName,
      projectType: projectType,
      stateNumber: stateNumber,
      federalNumber: federalNumber,
      fileName: fileName,
      bufferDistanceMeters: bufferedLinear ? bufferDistanceMeters : ""
    },
    downloads: downloads
  };
}

function runSection408ScreeningWeb(submissionData) {
  if (!submissionData || !submissionData.summary || !submissionData.preparedGeoJson) {
    throw new Error("Invalid screening submission data.");
  }
  var summary = submissionData.summary;
  return runNepaScreening({
    preparedProjectGeoJson: submissionData.preparedGeoJson,
    projectName: summary.projectName,
    stateProjectNumber: summary.stateNumber,
    federalProjectNumber: summary.federalNumber,
    projectType: summary.projectType,
    boundaryProcessing: submissionData.boundaryProcessing
  });
}

function bufferLinearBoundary_(featureCollection, distanceMeters) {
  if (!isFinite(distanceMeters) || distanceMeters < 5 || distanceMeters > NEPA_MAX_LINEAR_BUFFER_METERS) {
    throw new Error("Enter a linear buffer distance of at least 5 and no more than 100000 meters.");
  }
  var turfApi = getTurfApi();
  var bufferedFeatures = [];
  (featureCollection.features || []).forEach(function(feature) {
    if (!feature || !feature.geometry) return;
    var geomType = feature.geometry.type;
    if (geomType === "LineString" || geomType === "MultiLineString") {
      var buffered = turfApi.buffer(feature, distanceMeters, { units: "meters", steps: 16 });
      if (buffered && buffered.type === "FeatureCollection" && Array.isArray(buffered.features)) {
        buffered.features.forEach(function(item) {
          if (item && item.geometry) bufferedFeatures.push(item);
        });
      } else if (buffered && buffered.geometry) {
        buffered.properties = Object.assign({}, feature.properties || {}, buffered.properties || {});
        bufferedFeatures.push(buffered);
      }
    } else {
      bufferedFeatures.push(feature);
    }
  });
  if (!bufferedFeatures.length) {
    throw new Error("Buffering the linear boundary produced no polygon geometry.");
  }
  return {
    type: "FeatureCollection",
    features: bufferedFeatures
  };
}

function getRepairedEczFileBaseName_(projectName) {
  var cleaned = String(projectName || "Repaired_ECZ")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return cleaned || "Repaired_ECZ";
}

function escapeXmlText_(value) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatKmlCoordinateList_(coords) {
  return (coords || []).map(function(coord) {
    return coord.slice(0, 3).join(",");
  }).join(" ");
}

function geometryToKmlString_(geometry) {
  if (!geometry || !geometry.type) return "";
  if (geometry.type === "Point") {
    return "<Point><coordinates>" + formatKmlCoordinateList_([geometry.coordinates]) + "</coordinates></Point>";
  }
  if (geometry.type === "MultiPoint") {
    return "<MultiGeometry>" + (geometry.coordinates || []).map(function(pt) {
      return "<Point><coordinates>" + formatKmlCoordinateList_([pt]) + "</coordinates></Point>";
    }).join("") + "</MultiGeometry>";
  }
  if (geometry.type === "LineString") {
    return "<LineString><tessellate>1</tessellate><coordinates>" +
      formatKmlCoordinateList_(geometry.coordinates) + "</coordinates></LineString>";
  }
  if (geometry.type === "MultiLineString") {
    return "<MultiGeometry>" + (geometry.coordinates || []).map(function(line) {
      return "<LineString><tessellate>1</tessellate><coordinates>" +
        formatKmlCoordinateList_(line) + "</coordinates></LineString>";
    }).join("") + "</MultiGeometry>";
  }
  if (geometry.type === "Polygon") {
    var rings = geometry.coordinates || [];
    if (!rings.length) return "";
    var outer = "<outerBoundaryIs><LinearRing><coordinates>" +
      formatKmlCoordinateList_(rings[0]) + "</coordinates></LinearRing></outerBoundaryIs>";
    var inners = rings.slice(1).map(function(ring) {
      return "<innerBoundaryIs><LinearRing><coordinates>" +
        formatKmlCoordinateList_(ring) + "</coordinates></LinearRing></innerBoundaryIs>";
    }).join("");
    return "<Polygon><tessellate>1</tessellate>" + outer + inners + "</Polygon>";
  }
  if (geometry.type === "MultiPolygon") {
    return "<MultiGeometry>" + (geometry.coordinates || []).map(function(polyRings) {
      return geometryToKmlString_({ type: "Polygon", coordinates: polyRings });
    }).join("") + "</MultiGeometry>";
  }
  if (geometry.type === "GeometryCollection") {
    return "<MultiGeometry>" + (geometry.geometries || []).map(geometryToKmlString_).join("") + "</MultiGeometry>";
  }
  return "";
}

function geoJsonToKml_(geoJson, documentName) {
  var features = geoJson && geoJson.type === "FeatureCollection"
    ? (geoJson.features || [])
    : geoJson && geoJson.type === "Feature"
      ? [geoJson]
      : [];
  var docTitle = escapeXmlText_(documentName || "Repaired ECZ");
  var placemarks = features.map(function(feature, index) {
    if (!feature || !feature.geometry) return "";
    var name = (feature.properties && feature.properties.name) || ("ECZ " + (index + 1));
    var geomKml = geometryToKmlString_(feature.geometry);
    if (!geomKml) return "";
    return "<Placemark><name>" + escapeXmlText_(name) + "</name>" +
      "<Style><LineStyle><color>ffff00ff</color><width>2</width></LineStyle>" +
      "<PolyStyle><color>40ff00ff</color></PolyStyle></Style>" +
      geomKml + "</Placemark>";
  }).join("");

  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<kml xmlns="http://www.opengis.net/kml/2.2">\n' +
    '<Document><name>' + docTitle + '</name>' + placemarks + '</Document>\n' +
    '</kml>';
}

function createKmzBlobFromKml_(kmlText, baseName) {
  if (typeof Utilities === "undefined" || !Utilities ||
      typeof Utilities.newBlob !== "function" || typeof Utilities.zip !== "function") {
    return null;
  }
  var docBlob = Utilities.newBlob(kmlText, "application/vnd.google-earth.kml+xml", "doc.kml");
  return Utilities.zip([docBlob], (baseName || "Repaired_ECZ") + ".kmz");
}

function getRepairedEczDownloads_(project, projectName) {
  var baseName = getRepairedEczFileBaseName_(projectName);
  var kmlText = geoJsonToKml_(project, baseName);
  var kmlDataUri = "";
  if (typeof Utilities !== "undefined" && Utilities &&
      typeof Utilities.newBlob === "function" && typeof Utilities.base64Encode === "function") {
    var kmlBlob = Utilities.newBlob(kmlText, "application/vnd.google-earth.kml+xml", baseName + ".kml");
    kmlDataUri = "data:application/vnd.google-earth.kml+xml;base64," +
      Utilities.base64Encode(kmlBlob.getBytes());
  } else {
    kmlDataUri = "data:application/vnd.google-earth.kml+xml;charset=utf-8," + encodeURIComponent(kmlText);
  }
  var kmzBlob = createKmzBlobFromKml_(kmlText, baseName);
  var kmzDataUri = kmzBlob && typeof Utilities.base64Encode === "function"
    ? "data:application/vnd.google-earth.kmz;base64," + Utilities.base64Encode(kmzBlob.getBytes())
    : "";
  return {
    kmlFileName: baseName + ".kml",
    kmlDataUri: kmlDataUri,
    kmzFileName: baseName + ".kmz",
    kmzDataUri: kmzDataUri
  };
}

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
        CacheService.getScriptCache().put(key, content, 21600);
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

  if (points.length === 2) {
    try {
      var lrsResult = tryWvdotLrsRoute_(points[0], points[1]);
      if (lrsResult && lrsResult.features && lrsResult.features.length) {
        return lrsResult;
      }
    } catch (err) {
      // Fall through to Google Directions
    }
  }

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

// Runs the Section 408 screening process based on GeoJSON or KMZ/KML input.
function runNepaScreening(request) {
  try {
    return runNepaScreeningInternal_(request);
  } finally {
    logNepaUrlFetchUsage_();
  }
}

function runNepaScreeningInternal_(request) {
  request = request || {};
  if (typeof request === "string") request = { kmzFileId: request };
  var project;
  var boundaryProcessing;
  if (request.preparedProjectGeoJson) {
    var preparedProject = normalizePreparedEczGeoJson(request.preparedProjectGeoJson, request.boundaryProcessing);
    project = preparedProject.project;
    boundaryProcessing = preparedProject.boundaryProcessing;
  } else if (request.projectGeoJson) {
    var prepared = prepareEczBoundary(request.projectGeoJson);
    project = prepared;
    boundaryProcessing = prepared.boundaryProcessing;
  } else {
    var input = request.uploadBlob || request.kmzBlob || request.kmzFileId;
    if (!input || (typeof input === "string" && /^REPLACE_WITH_/.test(input))) {
      throw new Error("Provide a KML/KMZ file upload or a Drive file ID.");
    }
    var kmlText = request.kmlText || extractKmlFromKmz(input);
    var rawFeatureCollection = kmlToGeoJson(kmlText);
    var boundary = prepareEczBoundary(rawFeatureCollection);
    project = boundary;
    boundaryProcessing = boundary.boundaryProcessing;
    (rawFeatureCollection.conversionWarnings || []).forEach(function(warning) {
      boundaryProcessing.warnings.push("KML conversion: " + warning);
    });
  }

  var execContext = {};
  try {
    var projectName = request.projectName || NEPA_CONFIG.projectName;
    var projectType = request.projectType || NEPA_CONFIG.projectType;
    var analysis;
    var analysisStartedAt = Date.now();
    try {
      analysis = analyzeNepaProject(project, execContext, { projectType: projectType });
    } catch (error) {
      var analysisIssue = createNepaProcessIssue(
        "Section 408 screening analysis",
        error,
        "Configured ArcGIS layers in Layers.gs",
        "ERROR"
      );
      var fallbackResults = [analysisIssue];
      var fallbackMetadata = null;
      try {
        fallbackMetadata = summarizeProject(project, []);
      } catch (metadataError) {
        fallbackResults.push(createNepaProcessIssue(
          "Project metadata",
          metadataError,
          "Normalized project boundary geometry",
          "ERROR"
        ));
      }
      analysis = {
        project: project,
        results: fallbackResults,
        metadata: fallbackMetadata
      };
    } finally {
      Logger.log("Section 408 timing: Screening analysis: " + (Date.now() - analysisStartedAt) + " ms");
    }
    analysis.projectName = projectName;
    analysis.stateProjectNumber = request.stateProjectNumber || NEPA_CONFIG.stateProjectNumber;
    analysis.federalProjectNumber = request.federalProjectNumber || NEPA_CONFIG.federalProjectNumber;
    analysis.projectType = projectType;
    analysis.boundaryProcessing = boundaryProcessing;

    var outputFolderId = request.outputFolderId || NEPA_CONFIG.outputFolderId;
    var projectFolder = null;
    if (!outputFolderId && (analysis.stateProjectNumber || projectName)) {
      try {
        projectFolder = createNepaProjectFolder(
          analysis.stateProjectNumber || projectName,
          NEPA_CONFIG.parentFolderId,
          { countyNames: analysis.metadata && analysis.metadata.countyNames }
        );
        outputFolderId = projectFolder.id;
      } catch (error) {
        boundaryProcessing.warnings.push("Project folder was not created: " + (error.message || String(error)));
        Logger.log("Project folder error: " + (error.message || error));
      }
    }
    if (projectFolder && request.onOutput) request.onOutput("folder", projectFolder);

    var section408Map = null;
    if (typeof shouldCreateSection408Map === "function" && shouldCreateSection408Map(analysis)) {
      var section408MapStartedAt = Date.now();
      try {
        section408Map = createSection408SlidesMap(analysis, outputFolderId);
      } catch (error) {
        var section408MapIssue = createNepaProcessIssue(
          "Section 408 Slides map generation",
          error,
          (error && error.expectedLocation) ||
            "Google Slides service, ArcGIS Section 408 layers, the template configured in Main.gs, and the output Drive folder",
          "ERROR"
        );
        section408Map = { id: "", url: "", name: "", warnings: [section408MapIssue] };
      } finally {
        Logger.log("Section 408 timing: Map: " + (Date.now() - section408MapStartedAt) + " ms");
      }
      if (section408Map && section408Map.id && section408Map.url && request.onOutput) {
        request.onOutput("section408Map", section408Map);
      }
    }

    var reportResults = analysis.results.slice();
    if (section408Map && Array.isArray(section408Map.warnings)) {
      section408Map.warnings.forEach(function(warning) { analysis.results.push(warning); });
    }

    var report = null;
    var reportStartedAt = Date.now();
    try {
      var reportAnalysis = Object.assign({}, analysis, { results: reportResults });
      report = createNepaGoogleDoc(reportAnalysis, outputFolderId);
    } catch (error) {
      analysis.results.push(createNepaProcessIssue(
        "Google Docs report generation",
        error,
        "Google Docs service and the output Drive folder",
        "ERROR"
      ));
    } finally {
      Logger.log("Section 408 timing: Report: " + (Date.now() - reportStartedAt) + " ms");
    }
    if (report && report.id && report.url && request.onOutput) request.onOutput("report", report);

    var pdfs = [];
    function recordPdfStep(label, step) {
      var startedAt = Date.now();
      try {
        return step();
      } catch (error) {
        analysis.results.push(createNepaProcessIssue(
          label, error, "Google Docs/Drive services and the output Drive folder", "WARNING"
        ));
        return null;
      } finally {
        Logger.log("Section 408 timing: " + label + ": " + (Date.now() - startedAt) + " ms");
      }
    }

    var pdfFiles = {};
    [
      ["Report PDF", report, "reportPdf"],
      ["Section 408 Map PDF", section408Map && section408Map.id ? section408Map : null, "section408MapPdf"]
    ].forEach(function(entry) {
      if (!entry[1]) return;
      var pdf = recordPdfStep(entry[0], function() {
        return exportNepaFileAsPdf(entry[1], outputFolderId);
      });
      if (pdf) {
        pdfs.push(pdf);
        pdfFiles[entry[2]] = pdf;
        if (pdf.id && request.onOutput) request.onOutput(entry[2], pdf);
      }
    });

    var mapWarningCount = section408Map && Array.isArray(section408Map.warnings)
      ? section408Map.warnings.length
      : 0;
    var output = {
      report: report,
      section408Map: section408Map,
      pdfFiles: pdfFiles,
      screenedLayerCount: reportResults.length,
      errorCount: analysis.results.filter(function(result) { return result.status === "ERROR"; }).length,
      mapWarningCount: mapWarningCount,
      issues: analysis.results.filter(function(result) {
        return result.status === "ERROR" || result.status === "WARNING";
      }).map(function(result) {
        return {
          name: result.name,
          displayName: result.displayName || result.name,
          status: result.status,
          error: result.error || "",
          expectedLocation: result.expectedLocation || ""
        };
      }),
      projectFolder: projectFolder,
      pdfs: pdfs,
      boundaryProcessing: boundaryProcessing
    };
    Logger.log("Section 408 screening completed. Report: " +
      (report ? report.url : "not created") +
      (section408Map && section408Map.url ? " Section 408 Map: " + section408Map.url : ""));
    return output;
  } finally {
    if (typeof releaseNepaExecutionContext_ === "function") {
      releaseNepaExecutionContext_(execContext);
    }
    execContext = null;
  }
}

function normalizePreparedEczGeoJson(input, existingProcessing) {
  var featureCollection;
  if (input && input.type === "FeatureCollection" &&
      Array.isArray(input.features)) {
    featureCollection = input;
  } else if (input && input.type === "Feature") {
    featureCollection = { type: "FeatureCollection", features: [input] };
  } else if (input && typeof input.type === "string" &&
      input.type !== "FeatureCollection" && input.type !== "Feature") {
    featureCollection = {
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: input }]
    };
  } else {
    throw new Error("The submitted preprocessed ECZ must be a GeoJSON Feature, FeatureCollection, or Geometry.");
  }
  if (!featureCollection.features.length) {
    throw new Error("The submitted preprocessed ECZ contains no features.");
  }
  featureCollection.features.forEach(function(feature, index) {
    if (!feature || feature.type !== "Feature" || !feature.geometry ||
        typeof feature.geometry.type !== "string") {
      throw new Error("Preprocessed ECZ feature " + (index + 1) +
        " must be a GeoJSON Feature with a geometry.");
    }
  });
  var geometryTypes = uniqueValues(featureCollection.features.map(function(feature) {
    return feature.geometry.type;
  }));
  var boundaryProcessing = existingProcessing && typeof existingProcessing === "object"
    ? {
        sourceFeatureCount: existingProcessing.sourceFeatureCount || featureCollection.features.length,
        selectedFeatureCount: existingProcessing.selectedFeatureCount || featureCollection.features.length,
        selectedNames: Array.isArray(existingProcessing.selectedNames) ? existingProcessing.selectedNames.slice() : [],
        selectionRule: existingProcessing.selectionRule || "Preprocessed GeoJSON ECZ supplied by the web form",
        inputGeometryTypes: Array.isArray(existingProcessing.inputGeometryTypes)
          ? existingProcessing.inputGeometryTypes.slice()
          : geometryTypes,
        outputGeometryType: existingProcessing.outputGeometryType || geometryTypes.join(", "),
        processingSteps: Array.isArray(existingProcessing.processingSteps)
          ? existingProcessing.processingSteps.slice()
          : ["Used the supplied GeoJSON ECZ geometry."],
        warnings: Array.isArray(existingProcessing.warnings) ? existingProcessing.warnings.slice() : []
      }
    : {
        sourceFeatureCount: featureCollection.features.length,
        selectedFeatureCount: featureCollection.features.length,
        selectedNames: featureCollection.features.map(function(feature, index) {
          var properties = feature.properties || {};
          return properties.name || "Feature " + (index + 1);
        }),
        selectionRule: "Preprocessed GeoJSON ECZ supplied by the web form",
        inputGeometryTypes: geometryTypes,
        outputGeometryType: geometryTypes.join(", "),
        processingSteps: ["Used the supplied GeoJSON without ECZ selection or geometry repair."],
        warnings: []
      };
  return {
    project: featureCollection,
    boundaryProcessing: boundaryProcessing
  };
}

function createNepaProcessIssue(phase, error, expectedLocation, status) {
  var message = error && error.message ? String(error.message) : String(error);
  var issue = {
    name: "Process - " + phase,
    displayName: phase,
    status: status,
    features: [],
    error: message,
    expectedLocation: expectedLocation
  };
  Logger.log("Section 408 process " + status.toLowerCase() + " during " + phase +
    " (expected at " + expectedLocation + "): " + message);
  return issue;
}

function sanitizeProjectFolderName(stateProjectNumber) {
  var name = String(stateProjectNumber || "")
    .replace(/[\\/]/g, "^")
    .replace(/[\u0000-\u001f:*?"<>|]/g, "")
    .trim();
  return name || "Section 408 Screening";
}

function normalizeWvCountyKey_(name) {
  return String(name || "")
    .replace(/\s+county$/i, "")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
}

function resolveWvCountyFolderName_(stateProjectNumber, fallbackCountyNames) {
  var raw = String(stateProjectNumber || "").trim();
  if (raw) {
    var dashMatch = raw.match(/[-–—−\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/);
    if (dashMatch && dashMatch.index > 0) {
      var beforeFirstDash = raw.slice(0, dashMatch.index).trim();
      var digitsMatch = beforeFirstDash.match(/(\d{2})$/);
      if (digitsMatch && NEPA_WV_COUNTY_FOLDERS[digitsMatch[1]]) {
        return NEPA_WV_COUNTY_FOLDERS[digitsMatch[1]];
      }
    }
  }

  if (Array.isArray(fallbackCountyNames) && fallbackCountyNames.length === 1) {
    var targetKey = normalizeWvCountyKey_(fallbackCountyNames[0]);
    if (targetKey) {
      var codes = Object.keys(NEPA_WV_COUNTY_FOLDERS);
      for (var i = 0; i < codes.length; i++) {
        var folderName = NEPA_WV_COUNTY_FOLDERS[codes[i]];
        var countyPart = folderName.replace(/^\d{2}-/, "");
        if (normalizeWvCountyKey_(countyPart) === targetKey) {
          return folderName;
        }
      }
    }
  }
  return "";
}

function getOrCreateSection408CountyFolder_(parentFolderId, countyFolderName) {
  if (!parentFolderId || !countyFolderName) return null;
  var lock = null;
  var hasLock = false;
  if (typeof LockService !== "undefined" && LockService && typeof LockService.getScriptLock === "function") {
    try {
      lock = LockService.getScriptLock();
      hasLock = Boolean(lock && typeof lock.tryLock === "function" && lock.tryLock(10000));
    } catch (e) {
      lock = null;
      hasLock = false;
    }
  }
  try {
    var rootFolder = DriveApp.getFolderById(parentFolderId);
    if (typeof rootFolder.getFoldersByName === "function") {
      var existing = rootFolder.getFoldersByName(countyFolderName);
      while (existing && typeof existing.hasNext === "function" && existing.hasNext()) {
        var candidate = existing.next();
        if (!candidate || (typeof candidate.isTrashed === "function" && candidate.isTrashed())) {
          continue;
        }
        return candidate;
      }
    }
    var created = rootFolder.createFolder(countyFolderName);
    if (typeof shareDriveResourceWithDomain_ === "function") {
      shareDriveResourceWithDomain_(created);
    }
    return created;
  } finally {
    if (hasLock && lock && typeof lock.releaseLock === "function") {
      try {
        lock.releaseLock();
      } catch (e) {}
    }
  }
}

function createNepaProjectFolder(stateProjectNumber, parentFolderId, options) {
  var name = sanitizeProjectFolderName(stateProjectNumber);
  var opts = options || {};
  var countyFolderName = "";
  var folder;
  if (parentFolderId) {
    var targetParent = null;
    countyFolderName = resolveWvCountyFolderName_(stateProjectNumber, opts.countyNames);
    if (countyFolderName) {
      targetParent = getOrCreateSection408CountyFolder_(parentFolderId, countyFolderName);
    }
    if (!targetParent) {
      targetParent = DriveApp.getFolderById(parentFolderId);
    }
    folder = targetParent.createFolder(name);
  } else {
    folder = DriveApp.createFolder(name);
  }
  if (typeof shareDriveResourceWithDomain_ === "function") {
    shareDriveResourceWithDomain_(folder);
  }
  return {
    id: folder.getId(),
    url: folder.getUrl(),
    name: name,
    countyFolderName: countyFolderName || ""
  };
}