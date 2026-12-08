// ===== Source: ArcGis.gs =====
var NEPA_ARCGIS_PAGE_SIZE = 1000;
var NEPA_SECTION408_MUR_METADATA_CACHE = {};
var NEPA_PARSED_JSON_RESPONSE_CACHE = typeof WeakMap === "function" ? new WeakMap() : null;
var NEPA_ESRI_GEOMETRY_CACHE = typeof WeakMap === "function" ? new WeakMap() : null;

function appendObjectIdToOutFields_(fields, objectIdField) {
  var out = [];
  var seen = {};
  (fields || []).forEach(function(field) {
    var trimmed = String(field || "").trim();
    if (!trimmed) return;
    var key = trimmed.toLowerCase();
    if (!seen[key]) {
      seen[key] = true;
      out.push(trimmed);
    }
  });
  var oid = String(objectIdField || "OBJECTID").trim();
  if (oid && !seen[oid.toLowerCase()]) {
    out.push(oid);
  }
  return out.join(",");
}

function layerScreeningOutFields_(layer) {
  if (!layer) return "*";
  if (layer.queryOutFields) return layer.queryOutFields;
  if (Array.isArray(layer.fields) && layer.fields.length) {
    return appendObjectIdToOutFields_(layer.fields, layer.objectIdField);
  }
  return "*";
}

function layerMapVectorOutFields_(layer) {
  if (!layer) return "*";
  if (layer.queryOutFields) return layer.queryOutFields;
  var oidField = (layer && layer.objectIdField) || "OBJECTID";
  var symbology = typeof NEPA_LAYER_REGISTRY !== "undefined" &&
    NEPA_LAYER_REGISTRY && NEPA_LAYER_REGISTRY.mapSymbology
    ? NEPA_LAYER_REGISTRY.mapSymbology[String(layer.name || "")]
    : null;
  if (symbology) {
    return symbology.field
      ? appendObjectIdToOutFields_([symbology.field], oidField)
      : oidField;
  }
  return oidField;
}

function getLayerSourceLocation(layer) {
  var source = layer && layer.source !== null && layer.source !== undefined
    ? String(layer.source).trim()
    : "";
  return source || "not configured";
}

function describeExpectedLayerLocation(layer) {
  var longName = layer && layer.longName ? String(layer.longName) : "not provided";
  return "long name \"" + longName + "\"; data source \"" + getLayerSourceLocation(layer) + "\"";
}

function requireLayerSource(layer) {
  var source = getLayerSourceLocation(layer);
  if (source === "not configured") throw new Error("No data source is configured for this layer.");
  return source;
}

function queryLayerAgainstProject(layer, project, options, execContext) {
  options = options || {};
  var layerSource = requireLayerSource(layer);
  var resultFeatures = [];
  var seen = {};
  var queryTasks = arcGisProjectQueryTasks(layer, project, options, layerSource);
  if (queryTasks.length > 1 &&
      typeof UrlFetchApp !== "undefined" &&
      typeof UrlFetchApp.fetchAll === "function" &&
      fetchArcGisRestResponse === NEPA_DEFAULT_FETCH_ARCGIS_REST_FN_) {
    var batchTasks = queryTasks.map(function(queryTask) {
      return {
        layer: layer,
        layerSource: queryTask.layerSource,
        payload: queryTask.payload
      };
    });
    var fetchedTasks = fetchArcGisQueryBatch(batchTasks);
    for (var b = 0; b < fetchedTasks.length; b++) {
      var fetchedTask = fetchedTasks[b];
      if (fetchedTask.error) throw new Error(fetchedTask.error);
      var batchQueried = fetchArcGisFeatures(
        fetchedTask.layerSource,
        fetchedTask.payload,
        options.recordLimit,
        fetchedTask.response,
        fetchedTask.parsedJson,
        layer && layer.requestHeaders
      );
      for (var bf = 0; bf < batchQueried.features.length; bf++) {
        var batchFeature = batchQueried.features[bf];
        var batchKey = arcGisFeatureKey(batchFeature);
        if (!seen[batchKey]) {
          seen[batchKey] = true;
          resultFeatures.push(arcGisFeatureToGeoJson(batchFeature));
        }
      }
    }
    return { features: resultFeatures, truncated: false };
  }

  for (var g = 0; g < queryTasks.length; g++) {
    var queryTask = queryTasks[g];
    var queried = fetchArcGisFeatures(
      queryTask.layerSource, queryTask.payload, options.recordLimit, null, null, layer && layer.requestHeaders
    );
    for (var f = 0; f < queried.features.length; f++) {
      var feature = queried.features[f];
      var key = arcGisFeatureKey(feature);
      if (!seen[key]) {
        seen[key] = true;
        resultFeatures.push(arcGisFeatureToGeoJson(feature));
      }
    }
  }
  return { features: resultFeatures, truncated: false };
}

function arcGisProjectQueryTasks(layer, project, options, layerSource) {
  options = options || {};
  layerSource = layerSource || requireLayerSource(layer);
  var queryGeometries = [];
  for (var i = 0; i < project.features.length; i++) {
    collectArcGisQueryGeometries(project.features[i].geometry, queryGeometries);
  }
  var returnGeometry = options.returnGeometry === true || layer.returnGeometry === true;
  var outFields = options.outFields || layerScreeningOutFields_(layer);
  var returnGeometryFlag = returnGeometry ? "true" : "false";
  var tasks = new Array(queryGeometries.length);
  for (var g = 0; g < queryGeometries.length; g++) {
    var queryGeometry = queryGeometries[g];
    var payload = {
      where: options.where || "1=1",
      geometry: queryGeometry.geometryJson || JSON.stringify(queryGeometry.geometry),
      geometryType: queryGeometry.geometryType,
      inSR: "4326",
      outSR: "4326",
      spatialRel: "esriSpatialRelIntersects",
      outFields: outFields,
      returnGeometry: returnGeometryFlag,
      f: "json"
    };
    if (returnGeometry) {
      payload.returnZ = "false";
      payload.returnM = "false";
      if (String(payload.outSR) === "4326") {
        payload.geometryPrecision = "7";
      }
    }
    if (options.distanceMiles) {
      payload.distance = options.distanceMiles;
      payload.units = "esriSRUnit_StatuteMile";
    }
    tasks[g] = { layerSource: layerSource, payload: payload };
  }
  return tasks;
}

function queryArcGisExtent(layer, bbox, limit, whereClause) {
  var hasLimit = typeof limit === "number" && isFinite(limit) && limit > 0;
  var layerSource = requireLayerSource(layer);
  var queryTask = arcGisExtentQueryTask(layer, bbox, hasLimit ? limit : null, whereClause, layerSource);
  var result = fetchArcGisFeatures(layerSource, queryTask.payload, hasLimit ? limit : null, null, null, layer && layer.requestHeaders);
  return { features: result.features.map(arcGisFeatureToGeoJson), truncated: result.truncated };
}

function arcGisExtentQueryTask(layer, bbox, limit, whereClause, layerSource, options) {
  layerSource = layerSource || requireLayerSource(layer);
  options = options || {};
  var endpoint = {
    xmin: bbox[0], ymin: bbox[1], xmax: bbox[2], ymax: bbox[3],
    spatialReference: { wkid: 4326 }
  };
  var returnGeometryFlag = options.returnGeometry === undefined
    ? layer.returnGeometry === false || isUnmappedScreeningLayer(layer)
      ? "false"
      : "true"
    : options.returnGeometry ? "true" : "false";
  var payload = {
    where: whereClause || "1=1",
    geometry: JSON.stringify(endpoint),
    geometryType: "esriGeometryEnvelope",
    inSR: "4326",
    outSR: "4326",
    spatialRel: "esriSpatialRelIntersects",
    outFields: options.outFields || layerScreeningOutFields_(layer),
    returnGeometry: returnGeometryFlag,
    f: "json"
  };
  if (returnGeometryFlag === "true") {
    payload.returnZ = "false";
    payload.returnM = "false";
    if (String(payload.outSR) === "4326") {
      payload.geometryPrecision = "7";
    }
  }
  if (options.resultRecordCount) payload.resultRecordCount = options.resultRecordCount;
  return { layerSource: layerSource, payload: payload, limit: limit };
}

function arcGisExtentBatchKey(layer, bbox, whereClause) {
  return JSON.stringify([
    getLayerSourceLocation(layer),
    bbox,
    whereClause || ""
  ]);
}

function queryArcGisExtentBatchForMap(mapLayers, bbox, limit) {
  var cache = {};
  if (typeof UrlFetchApp === "undefined" ||
      typeof UrlFetchApp.fetchAll !== "function") return cache;
  var tasks = [];
  var hasLimit = typeof limit === "number" && isFinite(limit) && limit > 0;
  var allDistrictHints = (mapLayers || []).map(function(l) { return l && l.district; }).filter(Boolean);
  mapLayers.forEach(function(layer) {
    var mapServicePresenceQuery = layer.mapServiceUrl &&
      !layer.mapAsVector &&
      !isNativeMapVectorLayer(layer) &&
      !layer.mapServiceDefaultRenderer &&
      NEPA_MAP_ALWAYS_LEGEND_LAYERS.indexOf(layer.name) === -1;
    var parsedServer = !layer.mapAsVector && !layer.mapServiceUrl && typeof parseMapServerLayer === "function"
      ? parseMapServerLayer(layer.source)
      : null;
    var mapServerExportPresenceOnly = !!(parsedServer && parsedServer.layerId !== null);
    var presenceOnly = mapServicePresenceQuery || !!layer.mapPresenceOnly || mapServerExportPresenceOnly;
    if (layer.mapExportLayers ||
        layer.mapServiceUrl && !layer.mapAsVector && !isNativeMapVectorLayer(layer) && !presenceOnly ||
        !/^https?:\/\//i.test(String(layer.source || ""))) return;
    var whereClauses = [layer.mapWhere || ""];
    var taskOutFields = presenceOnly
      ? (layer.objectIdField || "OBJECTID")
      : layerMapVectorOutFields_(layer);
    var layerDistrictHint = layer && layer.district ? [layer.district] : allDistrictHints;
    whereClauses.forEach(function(whereClause) {
      var queryLimit = presenceOnly ? 1 : (hasLimit ? limit : null);
      var queryTask = arcGisExtentQueryTask(
        layer,
        bbox,
        queryLimit,
        whereClause,
        null,
        presenceOnly
          ? { returnGeometry: false, resultRecordCount: 1, outFields: taskOutFields }
          : { outFields: taskOutFields }
      );
      tasks.push({
        layer: layer,
        layerSource: queryTask.layerSource,
        payload: queryTask.payload,
        headers: layer.requestHeaders || null,
        districtHint: layerDistrictHint,
        limit: queryTask.limit,
        presenceOnly: presenceOnly,
        mapKey: arcGisExtentBatchKey(layer, bbox, whereClause)
      });
    });
  });
  if (!tasks.length) return cache;

  fetchArcGisQueryBatch(tasks).forEach(function(fetchedTask) {
    if (fetchedTask.error) {
      cache[fetchedTask.mapKey] = { error: fetchedTask.error };
      return;
    }
    try {
      if (fetchedTask.presenceOnly) {
        var featureSet = fetchedTask.parsedJson || parseArcGisJsonResponse_(fetchedTask.response);
        if (!Array.isArray(featureSet.features) ||
            (!featureSet.features.length && featureSet.exceededTransferLimit)) {
          throw new Error("ArcGIS presence query returned an incomplete feature set for " +
            fetchedTask.layerSource + ".");
        }
        cache[fetchedTask.mapKey] = {
          features: featureSet.features.slice(0, 1).map(arcGisFeatureToGeoJson),
          truncated: false
        };
        return;
      }
      var queried = fetchArcGisFeatures(
        fetchedTask.layerSource,
        fetchedTask.payload,
        fetchedTask.limit,
        fetchedTask.response,
        fetchedTask.parsedJson,
        fetchedTask.headers || (fetchedTask.layer && fetchedTask.layer.requestHeaders),
        fetchedTask.districtHint
      );
      cache[fetchedTask.mapKey] = {
        features: queried.features.map(arcGisFeatureToGeoJson),
        truncated: queried.truncated
      };
    } catch (error) {
      cache[fetchedTask.mapKey] = { error: error.message || String(error) };
    }
  });
  return cache;
}

function isNativeMapVectorLayer(layer) {
  return !!(layer && (layer.nativeMarkerFill || layer.nativePolygonPattern));
}

function queryArcGisExtentWithBatch(cache, layer, bbox, limit, whereClause, execContext) {
  var key = arcGisExtentBatchKey(layer, bbox, whereClause);
  var result = cache && cache[key];
  if (!result) return queryArcGisExtent(layer, bbox, limit, whereClause, execContext);
  if (result.error) throw new Error(result.error);
  return result;
}

function isUnmappedScreeningLayer(layer) {
  var pathParts = String(layer && layer.longName || "")
    .split(/[\\/]+/)
    .filter(function(part) { return part.length > 0; });
  return pathParts.some(function(part) {
    return part.toLowerCase() === "unmapped";
  });
}


var NEPA_ARCGIS_RATE_LIMIT_MAX_RETRIES = 2;
var NEPA_ARCGIS_RATE_LIMIT_WAIT_MS = [20000, 45000];

var NEPA_USACE_SERVER_HOST_PATTERN_ = /^https?:\/\/geospatial\.sec\.usace\.army\.mil\/server(?:\/|$)/i;
var NEPA_USACE_SERVER_INFO_URL_ = "https://geospatial.sec.usace.army.mil/server/rest/info?f=json";
var NEPA_USACE_SERVER_REFERER_ = "https://geospatial.sec.usace.army.mil/arcgis/apps/experiencebuilder/experience/?id=539d92557af94da98311fec802cbdbe4";
var NEPA_USACE_SERVER_ACCEPT_ = "application/json, text/plain, */*";
var NEPA_USACE_SERVER_SEQ_DELAY_MS_ = 400;
var NEPA_TRANSIENT_BACKOFF_MAX_RETRIES_ = 3;
var NEPA_USACE_PROXY_BY_DISTRICT_ = {
  huntington: {
    name: "LRH",
    proxyUrl: "https://lrh-geo.maps.arcgis.com/sharing/proxy",
    origin: "https://experience.arcgis.com",
    referer: "https://experience.arcgis.com/experience/8c23108a0d9c4aa0bf2d430f3463c562/page/408-Viewer?views=Screening"
  },
  pittsburgh: {
    name: "LRP",
    proxyUrl: "https://lrp.maps.arcgis.com/sharing/proxy",
    origin: "https://lrp.maps.arcgis.com",
    referer: "https://lrp.maps.arcgis.com/apps/dashboards/88c5a93c88b44fa9a6729234ff5e0c37"
  }
};
var NEPA_USACE_SERVER_SESSION_ = { warmed: false, cookie: "" };

function isUsaceEnterpriseServerUrl_(url) {
  return NEPA_USACE_SERVER_HOST_PATTERN_.test(String(url || "").trim());
}

function nepaSleep_(ms) {
  if (ms > 0 && typeof Utilities !== "undefined" && Utilities && typeof Utilities.sleep === "function") {
    Utilities.sleep(ms);
  }
}

function computeJitteredExponentialBackoffMs_(attemptIndex) {
  var attempt = Math.max(0, Number(attemptIndex) || 0);
  return Math.pow(2, attempt) * 1000 + Math.floor(Math.random() * 500);
}

function isHtmlResponseText_(text) {
  return typeof text === "string" && text.trim().charAt(0) === "<";
}

function isTransientHttpStatus_(statusCode) {
  return statusCode === 429 || statusCode === 502 || statusCode === 503 || statusCode === 504;
}

function isTransientResponseFailure_(result) {
  if (!result || !result.error) return false;
  if (result.isTransient || result.isHtml || isTransientHttpStatus_(result.statusCode)) return true;
  return /\bHTTP\s*(429|502|503|504)\b/i.test(String(result.error));
}

function isNonFallbackHttpTransientFailure_(result) {
  if (!result || !result.error) return false;
  if (result.statusCode === 502 || result.statusCode === 503 || result.statusCode === 504 || result.isHtml) {
    return true;
  }
  return /\bHTTP\s*(502|503|504)\b/i.test(String(result.error));
}

function extractCookieHeaderFromResponse_(response) {
  if (!response) return "";
  var headers = typeof response.getAllHeaders === "function"
    ? response.getAllHeaders()
    : (typeof response.getHeaders === "function" ? response.getHeaders() : null);
  if (!headers || typeof headers !== "object") return "";
  var cookieValues = [];
  Object.keys(headers).forEach(function(key) {
    if (String(key).toLowerCase() !== "set-cookie") return;
    var rawVal = headers[key];
    var list = Array.isArray(rawVal) ? rawVal : [rawVal];
    list.forEach(function(entry) {
      if (!entry) return;
      var pair = String(entry).split(";")[0].trim();
      if (pair && pair.indexOf("=") !== -1) {
        cookieValues.push(pair);
      }
    });
  });
  return cookieValues.join("; ");
}

function warmUsaceEnterpriseSession_(forceRefresh) {
  if (!forceRefresh && NEPA_USACE_SERVER_SESSION_.warmed) {
    return NEPA_USACE_SERVER_SESSION_;
  }
  NEPA_USACE_SERVER_SESSION_.warmed = true;
  NEPA_USACE_SERVER_SESSION_.cookie = "";
  if (typeof UrlFetchApp === "undefined" || typeof UrlFetchApp.fetch !== "function") {
    return NEPA_USACE_SERVER_SESSION_;
  }
  try {
    var infoResponse = nepaUrlFetch_(NEPA_USACE_SERVER_INFO_URL_, {
      method: "get",
      muteHttpExceptions: true,
      headers: {
        Accept: NEPA_USACE_SERVER_ACCEPT_,
        Referer: NEPA_USACE_SERVER_REFERER_
      }
    });
    var cookie = extractCookieHeaderFromResponse_(infoResponse);
    if (cookie) {
      NEPA_USACE_SERVER_SESSION_.cookie = cookie;
    }
    var status = infoResponse && typeof infoResponse.getResponseCode === "function"
      ? infoResponse.getResponseCode()
      : "unknown";
    Logger.log("USACE enterprise session warmup completed (HTTP " + status +
      (cookie ? ", session cookie captured" : ", no session cookie returned") + ").");
  } catch (error) {
    Logger.log("USACE enterprise session warmup failed: " + (error.message || String(error)));
  }
  return NEPA_USACE_SERVER_SESSION_;
}

function buildUsaceEnterpriseDirectHeaders_(baseHeaders) {
  var headers = {};
  if (baseHeaders && typeof baseHeaders === "object") {
    Object.keys(baseHeaders).forEach(function(key) {
      headers[key] = baseHeaders[key];
    });
  }
  if (!headers.Accept) headers.Accept = NEPA_USACE_SERVER_ACCEPT_;
  if (!headers.Referer) headers.Referer = NEPA_USACE_SERVER_REFERER_;
  if (NEPA_USACE_SERVER_SESSION_.cookie && !headers.Cookie) {
    headers.Cookie = NEPA_USACE_SERVER_SESSION_.cookie;
  }
  return headers;
}

function ensureUrlQueryParam_(url, paramName, paramValue) {
  var str = String(url || "");
  var pattern = new RegExp("([?&])" + paramName + "=[^&]*", "i");
  if (pattern.test(str)) return str;
  return str + (str.indexOf("?") === -1 ? "?" : "&") +
    encodeURIComponent(paramName) + "=" + encodeURIComponent(String(paramValue));
}

function ensureArcGisPayloadFormat_(payload, responseType) {
  var copy = {};
  if (payload && typeof payload === "object") {
    Object.keys(payload).forEach(function(key) {
      copy[key] = payload[key];
    });
  }
  copy.f = responseType === "image" ? (copy.f || "image") : "json";
  return copy;
}

function resolveUsaceDistrictProxy_(districtHint) {
  var hints = Array.isArray(districtHint)
    ? districtHint
    : districtHint ? [districtHint] : [];
  var hasHuntington = false;
  var hasPittsburgh = false;
  for (var i = 0; i < hints.length; i++) {
    var raw = hints[i] && typeof hints[i] === "object" ? hints[i].name : hints[i];
    var text = String(raw || "").toUpperCase();
    if (text.indexOf("HUNTINGTON") !== -1 || text === "LRH") hasHuntington = true;
    if (text.indexOf("PITTSBURGH") !== -1 || text === "LRP") hasPittsburgh = true;
  }
  if (hasPittsburgh && !hasHuntington) {
    return NEPA_USACE_PROXY_BY_DISTRICT_.pittsburgh;
  }
  return NEPA_USACE_PROXY_BY_DISTRICT_.huntington;
}

function buildUsaceProxyRequest_(proxyConfig, targetUrl, payloadCopy, responseType) {
  var formatValue = responseType === "image" ? (payloadCopy.f || "image") : "json";
  var baseTargetUrl = String(targetUrl || "").split("?")[0];
  var encodedQuery = encodeArcGisRestQuery(payloadCopy);
  var targetGetUrl = baseTargetUrl + (encodedQuery ? "?" + encodedQuery : "");
  var fullGetProxyUrl = proxyConfig.proxyUrl + "?" + targetGetUrl;
  var headers = {
    Accept: NEPA_USACE_SERVER_ACCEPT_,
    Origin: proxyConfig.origin,
    Referer: proxyConfig.referer
  };
  if (fullGetProxyUrl.length < 1800) {
    return {
      method: "get",
      url: fullGetProxyUrl,
      options: {
        method: "get",
        muteHttpExceptions: true,
        headers: headers
      }
    };
  }
  var targetPostUrl = ensureUrlQueryParam_(baseTargetUrl, "f", formatValue);
  return {
    method: "post",
    url: proxyConfig.proxyUrl + "?" + targetPostUrl,
    options: {
      method: "post",
      payload: payloadCopy,
      muteHttpExceptions: true,
      headers: headers
    }
  };
}

function formatUsaceServerExhaustionMessage_(url, directResult, proxyResult, proxyConfig) {
  var lastStatus = (proxyResult && proxyResult.statusCode) ||
    (directResult && directResult.statusCode) || 0;
  var directError = directResult && directResult.error ? directResult.error : "";
  var proxyError = proxyResult && proxyResult.error ? proxyResult.error : "";
  if (lastStatus === 503 || /\bHTTP\s*503\b/i.test(directError + " " + proxyError)) {
    return "Temporarily unavailable (HTTP 503)";
  }
  if (lastStatus === 502 || lastStatus === 504 ||
      /\bHTTP\s*(502|504)\b/i.test(directError + " " + proxyError)) {
    return "Temporarily unavailable (HTTP " + (lastStatus || 503) + ")";
  }
  if ((directResult && directResult.isHtml) || (proxyResult && proxyResult.isHtml)) {
    return "Temporarily unavailable (HTTP " + (lastStatus || 503) + ")";
  }
  return "ArcGIS REST request failed for " + url +
    (directError ? ". Direct request failed: " + directError : "") +
    (proxyError ? "; " + proxyConfig.name + " proxy failed: " + proxyError : "");
}

function fetchUsaceEnterpriseServerResponse_(url, payload, responseType, allowArcGisError, requestHeaders, districtHint) {
  warmUsaceEnterpriseSession_(false);
  var payloadCopy = ensureArcGisPayloadFormat_(payload, responseType);
  var formatValue = responseType === "image" ? (payloadCopy.f || "image") : "json";
  var directUrl = ensureUrlQueryParam_(url, "f", formatValue);
  var directHeaders = buildUsaceEnterpriseDirectHeaders_(requestHeaders);
  var directOptions = {
    method: "post",
    payload: payloadCopy,
    muteHttpExceptions: true,
    headers: directHeaders
  };

  var directAttempts = 1;
  var directResult = tryFetchArcGisRestResponse(directUrl, directOptions, responseType, allowArcGisError);
  for (var retryIndex = 0;
      directResult.error &&
      isTransientResponseFailure_(directResult) &&
      retryIndex < NEPA_TRANSIENT_BACKOFF_MAX_RETRIES_;
      retryIndex++) {
    var waitMs = computeJitteredExponentialBackoffMs_(retryIndex);
    Logger.log("USACE /server/ direct request failed for " + directUrl +
      " (attempt " + directAttempts + ", " + directResult.error +
      "); retrying in " + waitMs + " ms.");
    nepaSleep_(waitMs);
    directAttempts++;
    directResult = tryFetchArcGisRestResponse(directUrl, directOptions, responseType, allowArcGisError);
  }

  if (!directResult.error) {
    Logger.log("USACE /server/ query succeeded directly for " + String(url).split("?")[0] +
      " (attempts: " + directAttempts + ", HTTP " + (directResult.statusCode || 200) + ").");
    logSuccessfulArcGisQuery("POST", directUrl, payloadCopy, directResult.response, directResult.json);
    return directResult.response;
  }

  // Non-transient direct errors (e.g., explicit "POST is unavailable" or HTTP 405, never 503/502/504/HTML)
  if (!isTransientResponseFailure_(directResult) &&
      /POST is unavailable|Wait timeout|HTTP\s*(400|405|501)\b/i.test(String(directResult.error))) {
    var queryStr = encodeArcGisRestQuery(payloadCopy);
    var fallbackGetUrl = String(url).split("?")[0] + "?" + queryStr;
    var fallbackGetResult = tryFetchArcGisRestResponse(fallbackGetUrl, {
      method: "get",
      muteHttpExceptions: true,
      headers: directHeaders
    }, responseType, allowArcGisError);
    if (!fallbackGetResult.error) {
      Logger.log("USACE /server/ query succeeded directly via GET fallback for " +
        String(url).split("?")[0] + " (HTTP " + (fallbackGetResult.statusCode || 200) + ").");
      logSuccessfulArcGisQuery("GET", fallbackGetUrl, payloadCopy, fallbackGetResult.response, fallbackGetResult.json);
      return fallbackGetResult.response;
    }
  }

  var proxyConfig = resolveUsaceDistrictProxy_(districtHint);
  var proxyReq = buildUsaceProxyRequest_(proxyConfig, url, payloadCopy, responseType);
  Logger.log("USACE /server/ direct retries exhausted for " + String(url).split("?")[0] +
    " after " + directAttempts + " attempt(s) (" + directResult.error +
    "); failing over to " + proxyConfig.name + " proxy (" + proxyReq.method.toUpperCase() + ").");

  var proxyAttempts = 1;
  var proxyResult = tryFetchArcGisRestResponse(proxyReq.url, proxyReq.options, responseType, allowArcGisError);
  var maxProxyRetries = 2;
  for (var pRetry = 0;
      proxyResult.error &&
      isTransientResponseFailure_(proxyResult) &&
      pRetry < maxProxyRetries;
      pRetry++) {
    var proxyWaitMs = computeJitteredExponentialBackoffMs_(pRetry);
    Logger.log("USACE " + proxyConfig.name + " proxy failed for " + String(url).split("?")[0] +
      " (attempt " + proxyAttempts + ", " + proxyResult.error +
      "); retrying in " + proxyWaitMs + " ms.");
    nepaSleep_(proxyWaitMs);
    proxyAttempts++;
    proxyResult = tryFetchArcGisRestResponse(proxyReq.url, proxyReq.options, responseType, allowArcGisError);
  }

  if (!proxyResult.error) {
    Logger.log("USACE /server/ query succeeded via " + proxyConfig.name + " proxy failover (" +
      proxyReq.method.toUpperCase() + ") for " + String(url).split("?")[0] +
      " (direct attempts: " + directAttempts + ", proxy attempts: " + proxyAttempts +
      ", HTTP " + (proxyResult.statusCode || 200) + ").");
    logSuccessfulArcGisQuery(proxyReq.method.toUpperCase(), url, payloadCopy, proxyResult.response, proxyResult.json);
    return proxyResult.response;
  }

  Logger.log("USACE /server/ query failed directly (" + directAttempts + " attempt(s): " +
    directResult.error + ") and via " + proxyConfig.name + " proxy (" + proxyAttempts +
    " attempt(s): " + proxyResult.error + ") for " + String(url).split("?")[0] + ".");
  throw new Error(formatUsaceServerExhaustionMessage_(url, directResult, proxyResult, proxyConfig));
}

/**
 * Returns true when an ArcGIS REST error indicates request throttling or
 * an API request-unit quota ceiling (such as Esri's 6,000 units/minute limit).
 */
function isArcGisRateLimitError_(errorMessage) {
  var text = String(errorMessage || "");
  return /\bHTTP\s*429\b|too many requests|quota exceeded|rate limit|throttl/i.test(text);
}

/**
 * Pauses execution before retrying rate-limited ArcGIS requests.
 * Uses a 20s pause on the first retry and 45s on the second (65s total)
 * so a 60-second ArcGIS Online quota window can reset without wasting time
 * when a sliding window clears early.
 */
function pauseForArcGisRateLimit_(attemptIndex, errorMessage, contextLabel) {
  var defaultWaitMs = NEPA_ARCGIS_RATE_LIMIT_WAIT_MS[
    Math.min(attemptIndex, NEPA_ARCGIS_RATE_LIMIT_WAIT_MS.length - 1)
  ] || 20000;
  var waitMs = defaultWaitMs;
  var retryAfterMatch = String(errorMessage || "").match(/retry after\s+(\d+)\s*sec/i);
  if (retryAfterMatch) {
    var suggestedMs = Number(retryAfterMatch[1]) * 1000;
    if (isFinite(suggestedMs) && suggestedMs > 0 && suggestedMs < defaultWaitMs) {
      waitMs = Math.max(5000, suggestedMs);
    }
  }
  Logger.log("ArcGIS rate limit reached" +
    (contextLabel ? " (" + contextLabel + ")" : "") +
    "; pausing " + Math.round(waitMs / 1000) + "s before retry " +
    (attemptIndex + 1) + " of " + NEPA_ARCGIS_RATE_LIMIT_MAX_RETRIES + ".");
  nepaSleep_(waitMs);
}

function fetchArcGisRestResponse(url, payload, responseType, allowArcGisError, requestHeaders, districtHint) {
  if (isUsaceEnterpriseServerUrl_(url)) {
    return fetchUsaceEnterpriseServerResponse_(
      url, payload, responseType, allowArcGisError, requestHeaders, districtHint
    );
  }
  if (isGetPreferredArcGisQuery(url, payload)) {
    return fetchArcGisRestResponseGetFirst(url, payload, responseType, allowArcGisError, requestHeaders);
  }

  var postOptions = {
    method: "post",
    payload: payload,
    muteHttpExceptions: true
  };
  if (requestHeaders) postOptions.headers = requestHeaders;
  var postResult = tryFetchArcGisRestResponse(url, postOptions, responseType, allowArcGisError);
  var rateLimitAttempt = 0;
  var transientAttempt = 0;
  while (postResult.error) {
    if (isArcGisRateLimitError_(postResult.error) && !postResult.isHtml &&
        rateLimitAttempt < NEPA_ARCGIS_RATE_LIMIT_MAX_RETRIES) {
      pauseForArcGisRateLimit_(rateLimitAttempt, postResult.error, url);
      rateLimitAttempt++;
      postResult = tryFetchArcGisRestResponse(url, postOptions, responseType, allowArcGisError);
      continue;
    }
    if (isNonFallbackHttpTransientFailure_(postResult) &&
        transientAttempt < NEPA_TRANSIENT_BACKOFF_MAX_RETRIES_) {
      var waitMs = computeJitteredExponentialBackoffMs_(transientAttempt);
      Logger.log("ArcGIS POST transient error for " + url + " (" + postResult.error +
        "); retrying in " + waitMs + " ms.");
      nepaSleep_(waitMs);
      transientAttempt++;
      postResult = tryFetchArcGisRestResponse(url, postOptions, responseType, allowArcGisError);
      continue;
    }
    break;
  }
  if (!postResult.error) {
    logSuccessfulArcGisQuery("POST", url, payload, postResult.response, postResult.json);
    return postResult.response;
  }

  // Never do an immediate zero-delay POST -> GET fallback on HTTP 502/503/504 or HTML error responses.
  if (isNonFallbackHttpTransientFailure_(postResult)) {
    Logger.log("ArcGIS POST request failed for " + url + " after retries: " + postResult.error);
    throw new Error("ArcGIS REST request failed for " + url + ": " + postResult.error);
  }

  Logger.log("ArcGIS POST request failed for " + url + ": " +
    postResult.error + "; retrying with GET.");

  var query = encodeArcGisRestQuery(payload);
  var getUrl = url + (url.indexOf("?") === -1 ? "?" : "&") + query;
  var getOptions = {
    method: "get",
    muteHttpExceptions: true
  };
  if (requestHeaders) getOptions.headers = requestHeaders;
  var getResult = tryFetchArcGisRestResponse(getUrl, getOptions, responseType, allowArcGisError);
  while (getResult.error) {
    if (isArcGisRateLimitError_(getResult.error) && !getResult.isHtml &&
        rateLimitAttempt < NEPA_ARCGIS_RATE_LIMIT_MAX_RETRIES) {
      pauseForArcGisRateLimit_(rateLimitAttempt, getResult.error, getUrl);
      rateLimitAttempt++;
      getResult = tryFetchArcGisRestResponse(getUrl, getOptions, responseType, allowArcGisError);
      continue;
    }
    if (isNonFallbackHttpTransientFailure_(getResult) &&
        transientAttempt < NEPA_TRANSIENT_BACKOFF_MAX_RETRIES_) {
      var getWaitMs = computeJitteredExponentialBackoffMs_(transientAttempt);
      Logger.log("ArcGIS GET transient error for " + getUrl + " (" + getResult.error +
        "); retrying in " + getWaitMs + " ms.");
      nepaSleep_(getWaitMs);
      transientAttempt++;
      getResult = tryFetchArcGisRestResponse(getUrl, getOptions, responseType, allowArcGisError);
      continue;
    }
    break;
  }
  if (!getResult.error) {
    logSuccessfulArcGisQuery("GET", url, payload, getResult.response, getResult.json);
    return getResult.response;
  }

  Logger.log("ArcGIS GET request failed for " + getUrl + ": " + getResult.error);
  throw new Error("ArcGIS REST request failed for " + url +
    ". POST request failed: " + postResult.error +
    "; GET request failed: " + getResult.error);
}

function isGetPreferredArcGisQuery(url, payload) {
  var queryUrl = String(url).split("?")[0].replace(/\/+$/, "").toLowerCase();
  var isPreferredEndpoint = queryUrl === "https://services.wvgis.wvu.edu/arcgis/rest/services/" +
      "inland_waters/mussel_streams_nhd/mapserver/1/query" ||
    queryUrl === "https://geopub.epa.gov/arcgis/rest/services/" +
      "nepassist/transportation/mapserver/1/query";
  if (!isPreferredEndpoint) return false;
  if (payload && encodeArcGisRestQuery(payload).length > 1800) return false;
  return true;
}

function fetchArcGisRestResponseGetFirst(url, payload, responseType, allowArcGisError, requestHeaders) {
  var query = encodeArcGisRestQuery(payload);
  var getUrl = url + (url.indexOf("?") === -1 ? "?" : "&") + query;
  var getOptions = {
    method: "get",
    muteHttpExceptions: true
  };
  if (requestHeaders) getOptions.headers = requestHeaders;
  var getResult = tryFetchArcGisRestResponse(getUrl, getOptions, responseType, allowArcGisError);
  var rateLimitAttempt = 0;
  var transientAttempt = 0;
  while (getResult.error) {
    if (isArcGisRateLimitError_(getResult.error) && !getResult.isHtml &&
        rateLimitAttempt < NEPA_ARCGIS_RATE_LIMIT_MAX_RETRIES) {
      pauseForArcGisRateLimit_(rateLimitAttempt, getResult.error, getUrl);
      rateLimitAttempt++;
      getResult = tryFetchArcGisRestResponse(getUrl, getOptions, responseType, allowArcGisError);
      continue;
    }
    if (isNonFallbackHttpTransientFailure_(getResult) &&
        transientAttempt < NEPA_TRANSIENT_BACKOFF_MAX_RETRIES_) {
      var waitMs = computeJitteredExponentialBackoffMs_(transientAttempt);
      nepaSleep_(waitMs);
      transientAttempt++;
      getResult = tryFetchArcGisRestResponse(getUrl, getOptions, responseType, allowArcGisError);
      continue;
    }
    break;
  }
  if (!getResult.error) {
    logSuccessfulArcGisQuery("GET", url, payload, getResult.response, getResult.json);
    return getResult.response;
  }

  Logger.log("ArcGIS GET request failed for " + getUrl +
    ": " + getResult.error + "; retrying with POST.");
  var postOptions = {
    method: "post",
    payload: payload,
    muteHttpExceptions: true
  };
  if (requestHeaders) postOptions.headers = requestHeaders;
  var postResult = tryFetchArcGisRestResponse(url, postOptions, responseType, allowArcGisError);
  while (postResult.error) {
    if (isArcGisRateLimitError_(postResult.error) && !postResult.isHtml &&
        rateLimitAttempt < NEPA_ARCGIS_RATE_LIMIT_MAX_RETRIES) {
      pauseForArcGisRateLimit_(rateLimitAttempt, postResult.error, url);
      rateLimitAttempt++;
      postResult = tryFetchArcGisRestResponse(url, postOptions, responseType, allowArcGisError);
      continue;
    }
    if (isNonFallbackHttpTransientFailure_(postResult) &&
        transientAttempt < NEPA_TRANSIENT_BACKOFF_MAX_RETRIES_) {
      var postWaitMs = computeJitteredExponentialBackoffMs_(transientAttempt);
      nepaSleep_(postWaitMs);
      transientAttempt++;
      postResult = tryFetchArcGisRestResponse(url, postOptions, responseType, allowArcGisError);
      continue;
    }
    break;
  }
  if (!postResult.error) {
    logSuccessfulArcGisQuery("POST", url, payload, postResult.response, postResult.json);
    return postResult.response;
  }

  Logger.log("ArcGIS POST request failed for " + url + ": " + postResult.error);
  throw new Error("ArcGIS REST request failed for " + url +
    ". GET request failed: " + getResult.error +
    "; POST request failed: " + postResult.error);
}

function buildArcGisBatchRequests_(queryTasks) {
  return queryTasks.map(function(task) {
    return {
      layer: task.layer,
      layerSource: task.layerSource,
      payload: task.payload,
      headers: task.headers || (task.layer && task.layer.requestHeaders) || null,
      districtHint: task.districtHint || (task.layer && task.layer.district) || null,
      screeningCase: task.screeningCase,
      mapKey: task.mapKey,
      presenceOnly: task.presenceOnly,
      meta: task.meta,
      candidates: arcGisQueryCandidates(task.layer, task.layerSource, task.payload),
      candidateIndex: 0,
      rateLimitRetries: 0,
      transientRetries: 0,
      failures: []
    };
  });
}

function executeUsaceServerBatchTasks_(serverRequests) {
  if (!serverRequests || !serverRequests.length) return serverRequests || [];
  warmUsaceEnterpriseSession_(false);
  for (var i = 0; i < serverRequests.length; i++) {
    if (i > 0) nepaSleep_(NEPA_USACE_SERVER_SEQ_DELAY_MS_);
    var request = serverRequests[i];
    var candidate = request.candidates && request.candidates[0];
    var queryUrl = candidate
      ? candidate.queryUrl
      : normalizeArcGisLayerUrl(request.layerSource) + "/query";
    var effectiveLayerSource = candidate ? candidate.layerSource : request.layerSource;
    try {
      var response = fetchUsaceEnterpriseServerResponse_(
        queryUrl,
        request.payload,
        "json",
        null,
        request.headers,
        request.districtHint
      );
      request.response = response;
      request.parsedJson = parseArcGisJsonResponse_(response);
      request.layerSource = effectiveLayerSource;
    } catch (error) {
      request.error = error.message || String(error);
    }
  }
  return serverRequests;
}

function completeArcGisQueryBatch_(requests, preFetchedFirstResponses) {
  var pending = requests.slice();
  var firstPassResponses = Array.isArray(preFetchedFirstResponses) ? preFetchedFirstResponses : null;

  while (pending.length) {
    var responses;
    if (firstPassResponses) {
      responses = firstPassResponses;
      firstPassResponses = null;
    } else {
      var fetchRequests = new Array(pending.length);
      for (var p = 0; p < pending.length; p++) {
        var req = pending[p];
        fetchRequests[p] = arcGisFetchRequest(req.candidates[req.candidateIndex], req.payload, req.headers);
      }
      try {
        responses = nepaUrlFetchAll_(fetchRequests);
      } catch (error) {
        var batchError = error.message || String(error);
        Logger.log("ArcGIS fetchAll batch failed: " + batchError);
        pending.forEach(function(request) {
          request.error = "ArcGIS fetchAll batch failed: " + batchError;
        });
        break;
      }
      if (!Array.isArray(responses) || responses.length !== pending.length) {
        var responseCountError = "ArcGIS fetchAll returned an unexpected number of responses.";
        Logger.log(responseCountError);
        pending.forEach(function(request) { request.error = responseCountError; });
        break;
      }
    }

    var retry = [];
    var rateLimitedRetry = [];
    var transientRetry = [];
    var firstRateLimitError = "";
    for (var i = 0; i < pending.length; i++) {
      var request = pending[i];
      var candidate = request.candidates[request.candidateIndex];
      var response = responses[i];
      var inspected = inspectArcGisRestResponse_(response, "json");
      var responseError = inspected.error;
      if (!responseError) {
        request.response = response;
        request.parsedJson = inspected.json;
        request.layerSource = candidate.layerSource;
        logSuccessfulArcGisQuery(candidate.method.toUpperCase(),
          candidate.queryUrl, request.payload, response, inspected.json);
        continue;
      }

      if (isArcGisRateLimitError_(responseError) && !inspected.isHtml &&
          (request.rateLimitRetries || 0) < NEPA_ARCGIS_RATE_LIMIT_MAX_RETRIES) {
        request.rateLimitRetries = (request.rateLimitRetries || 0) + 1;
        if (!firstRateLimitError) firstRateLimitError = responseError;
        rateLimitedRetry.push(request);
        retry.push(request);
        continue;
      }

      if (isNonFallbackHttpTransientFailure_(inspected)) {
        if ((request.transientRetries || 0) < NEPA_TRANSIENT_BACKOFF_MAX_RETRIES_) {
          request.transientRetries = (request.transientRetries || 0) + 1;
          transientRetry.push(request);
          retry.push(request);
          continue;
        }
        request.failures.push(candidate.method.toUpperCase() + " " +
          candidate.queryUrl + ": " + responseError);
        request.error = "ArcGIS REST request failed for " + candidate.queryUrl +
          ". " + request.failures.join("; ");
        Logger.log(request.error);
        continue;
      }

      request.failures.push(candidate.method.toUpperCase() + " " +
        candidate.queryUrl + ": " + responseError);
      request.candidateIndex++;
      if (request.candidateIndex < request.candidates.length) {
        var nextCandidate = request.candidates[request.candidateIndex];
        Logger.log("ArcGIS " + candidate.method.toUpperCase() +
          " request failed for " + candidate.queryUrl + ": " +
          responseError + "; retrying with " + nextCandidate.method.toUpperCase() +
          " at " + nextCandidate.queryUrl + ".");
        retry.push(request);
      } else {
        request.error = "ArcGIS REST request failed for " + candidate.queryUrl +
          ". " + request.failures.join("; ");
        Logger.log(request.error);
      }
    }
    if (rateLimitedRetry.length) {
      var maxAttemptIndex = 0;
      for (var rl = 0; rl < rateLimitedRetry.length; rl++) {
        var attemptIdx = Math.max(0, (rateLimitedRetry[rl].rateLimitRetries || 1) - 1);
        if (attemptIdx > maxAttemptIndex) maxAttemptIndex = attemptIdx;
      }
      pauseForArcGisRateLimit_(
        maxAttemptIndex,
        firstRateLimitError,
        rateLimitedRetry.length + " rate-limited request" + (rateLimitedRetry.length === 1 ? "" : "s")
      );
    } else if (transientRetry.length) {
      var maxTransientAttempt = 0;
      for (var tr = 0; tr < transientRetry.length; tr++) {
        var trAttempt = Math.max(0, (transientRetry[tr].transientRetries || 1) - 1);
        if (trAttempt > maxTransientAttempt) maxTransientAttempt = trAttempt;
      }
      var batchWaitMs = computeJitteredExponentialBackoffMs_(maxTransientAttempt);
      Logger.log("ArcGIS transient batch failure for " + transientRetry.length +
        " request(s); retrying in " + batchWaitMs + " ms.");
      nepaSleep_(batchWaitMs);
    }
    pending = retry;
  }

  return requests;
}

function fetchArcGisQueryBatch(queryTasks) {
  if (!queryTasks || !queryTasks.length) return [];
  var allRequests = buildArcGisBatchRequests_(queryTasks);
  var parallelRequests = [];
  var serverRequests = [];
  for (var i = 0; i < allRequests.length; i++) {
    var req = allRequests[i];
    if (isUsaceEnterpriseServerUrl_(req.layerSource)) {
      serverRequests.push(req);
    } else {
      parallelRequests.push(req);
    }
  }
  if (parallelRequests.length) {
    completeArcGisQueryBatch_(parallelRequests, null);
  }
  if (serverRequests.length) {
    executeUsaceServerBatchTasks_(serverRequests);
  }
  return allRequests;
}

function runCombinedArcGisAndExtraBatch_(queryTasks, extraItems) {
  var allRequests = buildArcGisBatchRequests_(queryTasks || []);
  var extras = extraItems || [];
  if (!allRequests.length && !extras.length) {
    return { arcGisResults: [], extraItems: [] };
  }
  var parallelRequests = [];
  var serverRequests = [];
  for (var idx = 0; idx < allRequests.length; idx++) {
    if (isUsaceEnterpriseServerUrl_(allRequests[idx].layerSource)) {
      serverRequests.push(allRequests[idx]);
    } else {
      parallelRequests.push(allRequests[idx]);
    }
  }
  if (!extras.length) {
    if (parallelRequests.length) completeArcGisQueryBatch_(parallelRequests, null);
    if (serverRequests.length) executeUsaceServerBatchTasks_(serverRequests);
    return {
      arcGisResults: allRequests,
      extraItems: []
    };
  }
  if (parallelRequests.length || extras.length) {
    var combinedFetchRequests = new Array(parallelRequests.length + extras.length);
    for (var i = 0; i < parallelRequests.length; i++) {
      var req = parallelRequests[i];
      combinedFetchRequests[i] = arcGisFetchRequest(req.candidates[0], req.payload, req.headers);
    }
    for (var e = 0; e < extras.length; e++) {
      combinedFetchRequests[parallelRequests.length + e] = extras[e].request;
    }
    var responses;
    try {
      responses = nepaUrlFetchAll_(combinedFetchRequests);
      if (!Array.isArray(responses) || responses.length !== combinedFetchRequests.length) {
        var countError = "ArcGIS fetchAll returned an unexpected number of responses.";
        Logger.log(countError);
        for (var aj = 0; aj < parallelRequests.length; aj++) parallelRequests[aj].error = countError;
        for (var ej = 0; ej < extras.length; ej++) extras[ej].error = countError;
      } else {
        for (var ek = 0; ek < extras.length; ek++) {
          extras[ek].response = responses[parallelRequests.length + ek];
        }
        if (parallelRequests.length) {
          completeArcGisQueryBatch_(parallelRequests, responses.slice(0, parallelRequests.length));
        }
      }
    } catch (error) {
      var batchError = error.message || String(error);
      Logger.log("ArcGIS combined fetchAll batch failed: " + batchError);
      for (var ai = 0; ai < parallelRequests.length; ai++) {
        parallelRequests[ai].error = "ArcGIS fetchAll batch failed: " + batchError;
      }
      for (var ei = 0; ei < extras.length; ei++) {
        extras[ei].error = "ArcGIS fetchAll batch failed: " + batchError;
      }
    }
  }
  if (serverRequests.length) {
    executeUsaceServerBatchTasks_(serverRequests);
  }
  return { arcGisResults: allRequests, extraItems: extras };
}

function arcGisQueryCandidates(layer, layerSource, payload) {
  var layerSources = [layerSource];
  if (isShpoFeatureServerLayer(layerSource)) {
    var mapLayerSource = layer.mapServiceUrl && layer.mapServiceLayerId !== undefined
      ? String(layer.mapServiceUrl).replace(/\/+$/, "") + "/" + layer.mapServiceLayerId
      : String(layerSource).replace(/\/FeatureServer\/(\d+)\/?$/i, "/MapServer/$1");
    layerSources = [mapLayerSource, layerSource];
  }

  var candidates = [];
  layerSources.forEach(function(source) {
    var queryUrl = normalizeArcGisLayerUrl(source) + "/query";
    var methods = isShpoFeatureServerLayer(layerSource)
      ? ["post", "get"]
      : isGetPreferredArcGisQuery(queryUrl, payload) ? ["get", "post"] : ["post", "get"];
    methods.forEach(function(method) {
      candidates.push({
        layerSource: source,
        queryUrl: queryUrl,
        method: method
      });
    });
  });
  return candidates;
}

function isShpoFeatureServerLayer(layerSource) {
  return /\/services\/society\/wv_shpo_public\/featureserver\/\d+\/?$/i
    .test(String(layerSource || "").replace(/\/+$/, ""));
}

function arcGisFetchRequest(candidate, payload, headers) {
  if (candidate.method === "post") {
    var postReq = {
      url: candidate.queryUrl,
      method: "post",
      payload: payload,
      muteHttpExceptions: true
    };
    if (headers) postReq.headers = headers;
    return postReq;
  }
  var query = encodeArcGisRestQuery(payload);
  var getReq = {
    url: candidate.queryUrl + (candidate.queryUrl.indexOf("?") === -1 ? "?" : "&") + query,
    method: "get",
    muteHttpExceptions: true
  };
  if (headers) getReq.headers = headers;
  return getReq;
}

function parseArcGisJsonResponse_(response) {
  if (NEPA_PARSED_JSON_RESPONSE_CACHE && response &&
      (typeof response === "object" || typeof response === "function") &&
      NEPA_PARSED_JSON_RESPONSE_CACHE.has(response)) {
    return NEPA_PARSED_JSON_RESPONSE_CACHE.get(response);
  }
  var parsed = JSON.parse(response.getContentText());
  if (NEPA_PARSED_JSON_RESPONSE_CACHE && response &&
      (typeof response === "object" || typeof response === "function") &&
      parsed && typeof parsed === "object") {
    try {
      NEPA_PARSED_JSON_RESPONSE_CACHE.set(response, parsed);
    } catch (error) {}
  }
  return parsed;
}

function logSuccessfulArcGisQuery(method, url, payload, response, parsedJson) {
  if (!/\/query$/i.test(String(url).split("?")[0])) return;
  var content = parsedJson || parseArcGisJsonResponse_(response);
  var count = Array.isArray(content.features)
    ? content.features.length
    : Array.isArray(content.objectIds) ? content.objectIds.length : null;
  var summary = count === null
    ? "query completed successfully"
    : count + " feature(s) returned";
  Logger.log("ArcGIS " + method + " query succeeded for " +
    String(url).split("?")[0] + ": " + summary + ".");
}

function tryFetchArcGisRestResponse(url, options, responseType, allowArcGisError) {
  try {
    var response = nepaUrlFetch_(url, options);
    var inspected = inspectArcGisRestResponse_(response, responseType, allowArcGisError);
    return inspected.error
      ? {
        error: inspected.error,
        statusCode: inspected.statusCode,
        isHtml: inspected.isHtml,
        isTransient: inspected.isTransient
      }
      : { response: response, json: inspected.json, statusCode: inspected.statusCode };
  } catch (error) {
    return { error: error.message || String(error), statusCode: 0, isHtml: false, isTransient: false };
  }
}

function inspectArcGisRestResponse_(response, responseType, allowArcGisError) {
  var status = response.getResponseCode();
  if (status < 200 || status >= 300) {
    var errText = typeof response.getContentText === "function" ? response.getContentText() : "";
    var errHtml = isHtmlResponseText_(errText);
    return {
      error: "HTTP " + status + ": " + errText.slice(0, 300),
      json: null,
      statusCode: status,
      isHtml: errHtml,
      isTransient: isTransientHttpStatus_(status) || errHtml
    };
  }

  if (responseType === "image") {
    var contentType = response.getBlob().getContentType() || "";
    if (contentType.indexOf("image/") !== 0) {
      var imgErrText = typeof response.getContentText === "function" ? response.getContentText() : "";
      var imgErrHtml = isHtmlResponseText_(imgErrText);
      return {
        error: "HTTP " + status + " returned " + (contentType || "an unknown content type") +
          " instead of an image: " + imgErrText.slice(0, 300),
        json: null,
        statusCode: status,
        isHtml: imgErrHtml,
        isTransient: isTransientHttpStatus_(status) || imgErrHtml
      };
    }
    return { error: "", json: null, statusCode: status, isHtml: false, isTransient: false };
  }

  var content;
  var responseText = response.getContentText();
  var bodyIsHtml = isHtmlResponseText_(responseText);
  try {
    content = JSON.parse(responseText);
  } catch (error) {
    return {
      error: "HTTP " + status + " returned invalid JSON (" +
        responseText.length + " characters): " + (error.message || String(error)) +
        "; response begins: " + responseText.slice(0, 300),
      json: null,
      statusCode: status,
      isHtml: bodyIsHtml,
      isTransient: isTransientHttpStatus_(status) || bodyIsHtml
    };
  }
  if (!content || typeof content !== "object") {
    return {
      error: "HTTP " + status + " returned a non-object JSON response.",
      json: null,
      statusCode: status,
      isHtml: false,
      isTransient: isTransientHttpStatus_(status)
    };
  }
  if (NEPA_PARSED_JSON_RESPONSE_CACHE && response &&
      (typeof response === "object" || typeof response === "function")) {
    try {
      NEPA_PARSED_JSON_RESPONSE_CACHE.set(response, content);
    } catch (cacheError) {}
  }
  if (content.error) {
    if (allowArcGisError && allowArcGisError(content.error)) {
      return { error: "", json: content, statusCode: status, isHtml: false, isTransient: false };
    }
    return {
      error: "HTTP " + status + " returned an ArcGIS error: " +
        (content.error.message || JSON.stringify(content.error)) + " " +
        JSON.stringify(content.error.details || []),
      json: content,
      statusCode: status,
      isHtml: false,
      isTransient: isTransientHttpStatus_(status)
    };
  }
  return { error: "", json: content, statusCode: status, isHtml: false, isTransient: false };
}

function arcGisRestResponseError(response, responseType, allowArcGisError) {
  return inspectArcGisRestResponse_(response, responseType, allowArcGisError).error;
}

function encodeArcGisRestQuery(payload) {
  return Object.keys(payload).filter(function(key) {
    return payload[key] !== null && payload[key] !== undefined;
  }).map(function(key) {
    return encodeURIComponent(key) + "=" + encodeURIComponent(String(payload[key]));
  }).join("&");
}

function fetchArcGisFeatures(layerUrl, payload, recordLimit, firstResponse, firstResponseJson, requestHeaders, districtHint) {
  var url = normalizeArcGisLayerUrl(layerUrl) + "/query";
  var features = [];
  var seen = {};
  var objectIdField = "";
  var offset = 0;
  var hasExplicitLimit = typeof recordLimit === "number" && isFinite(recordLimit) && recordLimit > 0;
  var maxFeatures = hasExplicitLimit ? recordLimit : Infinity;
  var truncated = false;
  var prevExceededTransferLimit = false;
  var expectedServerPageSize = 0;

  for (var page = 0; features.length < maxFeatures; page++) {
    var pagePayload = {};
    Object.keys(payload).forEach(function(key) { pagePayload[key] = payload[key]; });
    if (page > 0) {
      pagePayload.resultOffset = offset;
      pagePayload.resultRecordCount = hasExplicitLimit
        ? Math.min(NEPA_ARCGIS_PAGE_SIZE, maxFeatures - features.length)
        : (expectedServerPageSize || NEPA_ARCGIS_PAGE_SIZE);
    }
    var response = page === 0 && firstResponse
      ? firstResponse
      : fetchArcGisRestResponse(url, pagePayload, "json", function(error) {
        var message = (error.message || "") + " " + JSON.stringify(error.details || []);
        return page > 0 && /pagination is not supported/i.test(message);
      }, requestHeaders, districtHint);
    var status = response.getResponseCode();
    if (status < 200 || status >= 300) {
      throw new Error("ArcGIS query failed for " + layerUrl + " (HTTP " + status + "): " + response.getContentText().slice(0, 500));
    }
    var json = page === 0 && firstResponse && firstResponseJson
      ? firstResponseJson
      : parseArcGisJsonResponse_(response);
    if (json.error) {
      var errorMessage = json.error.message || JSON.stringify(json.error);
      var errorDetails = JSON.stringify(json.error.details || []);
      if (page > 0 && /pagination is not supported/i.test(errorMessage + " " + errorDetails)) {
        return fetchArcGisFeaturesByObjectIds(layerUrl, payload, hasExplicitLimit ? maxFeatures : null, requestHeaders, districtHint);
      }
      throw new Error("ArcGIS query failed for " + layerUrl + ": " +
        errorMessage + " " + errorDetails);
    }
    if (!Array.isArray(json.features) ||
        (!json.features.length && json.exceededTransferLimit)) {
      throw new Error("ArcGIS query returned an incomplete feature set for " + layerUrl + ".");
    }
    objectIdField = json.objectIdFieldName || objectIdField;
    var pageFeatures = json.features;
    if (!pageFeatures.length) {
      if (prevExceededTransferLimit) {
        throw new Error("ArcGIS pagination returned an empty page after exceededTransferLimit for " + layerUrl + "; refusing an incomplete dataset.");
      }
      break;
    }

    if (page === 0 && json.exceededTransferLimit && pageFeatures.length > 0 && !pagePayload.resultRecordCount) {
      expectedServerPageSize = Math.min(NEPA_ARCGIS_PAGE_SIZE, pageFeatures.length);
    }

    var added = 0;
    var duplicates = 0;
    var pageSize = pagePayload.resultRecordCount || expectedServerPageSize || NEPA_ARCGIS_PAGE_SIZE;
    var pageExceededLimit = false;
    for (var i = 0; i < pageFeatures.length; i++) {
      var id = objectIdField && pageFeatures[i].attributes
        ? propertyValue(pageFeatures[i].attributes, objectIdField)
        : null;
      var key = id !== null && id !== undefined
        ? "id:" + id
        : JSON.stringify(pageFeatures[i].attributes || pageFeatures[i]);
      if (!seen[key]) {
        seen[key] = true;
        if (hasExplicitLimit && features.length >= maxFeatures) {
          pageExceededLimit = true;
          continue;
        }
        features.push(pageFeatures[i]);
        added++;
      } else {
        duplicates++;
      }
    }
    if (added === 0) {
      throw new Error("ArcGIS pagination repeated results for " + layerUrl + "; refusing an incomplete dataset.");
    }
    if (duplicates > 0 && objectIdField) {
      throw new Error("ArcGIS pagination returned overlapping or misaligned pages for " + layerUrl + "; refusing an incomplete dataset.");
    }
    if (prevExceededTransferLimit && expectedServerPageSize > 0 && json.exceededTransferLimit &&
        pageFeatures.length < expectedServerPageSize) {
      throw new Error("ArcGIS pagination returned an unexpectedly short intermediate page for " + layerUrl + "; possible missing records.");
    }
    offset += pageFeatures.length;
    prevExceededTransferLimit = !!json.exceededTransferLimit;
    if (hasExplicitLimit && (pageExceededLimit || features.length >= maxFeatures)) {
      truncated = pageExceededLimit || !!json.exceededTransferLimit || pageFeatures.length >= pageSize;
      break;
    }
    if (json.exceededTransferLimit === false) break;
    if (!json.exceededTransferLimit && pageFeatures.length < pageSize) break;
  }
  return { features: features, truncated: truncated };
}

function fetchArcGisFeaturesByObjectIds(layerUrl, payload, maxFeatures, requestHeaders, districtHint) {
  var url = normalizeArcGisLayerUrl(layerUrl) + "/query";
  var idPayload = {};
  Object.keys(payload).forEach(function(key) { idPayload[key] = payload[key]; });
  idPayload.returnIdsOnly = "true";
  idPayload.returnGeometry = "false";
  delete idPayload.outFields;
  delete idPayload.geometryPrecision;
  delete idPayload.returnZ;
  delete idPayload.returnM;

  var idResponse = fetchArcGisRestResponse(url, idPayload, "json", null, requestHeaders, districtHint);
  var idStatus = idResponse.getResponseCode();
  if (idStatus < 200 || idStatus >= 300) {
    throw new Error("ArcGIS object ID query failed for " + layerUrl + " (HTTP " + idStatus + "): " +
      idResponse.getContentText().slice(0, 500));
  }
  var idJson = parseArcGisJsonResponse_(idResponse);
  if (idJson.error) {
    throw new Error("ArcGIS object ID query failed for " + layerUrl + ": " +
      (idJson.error.message || JSON.stringify(idJson.error)) + " " +
      JSON.stringify(idJson.error.details || []));
  }
  if (!idJson.objectIds || !idJson.objectIds.length || !idJson.objectIdFieldName) {
    if (idJson.objectIds && !idJson.objectIds.length) return { features: [], truncated: false };
    throw new Error("ArcGIS object ID query returned no object IDs or object ID field for " + layerUrl + ".");
  }

  var uniqueIds = [];
  var seenRequestId = {};
  for (var u = 0; u < idJson.objectIds.length; u++) {
    var oid = idJson.objectIds[u];
    var oidKey = String(oid);
    if (!seenRequestId[oidKey]) {
      seenRequestId[oidKey] = true;
      uniqueIds.push(oid);
    }
  }
  var hasLimit = typeof maxFeatures === "number" && isFinite(maxFeatures) && maxFeatures > 0;
  var truncated = hasLimit && uniqueIds.length > maxFeatures;
  var objectIds = truncated ? uniqueIds.slice(0, maxFeatures) : uniqueIds;
  var features = [];
  var seen = {};
  var batchSize = NEPA_ARCGIS_PAGE_SIZE;

  function verifyAndCollectChunk_(chunkIds, chunkJson) {
    if (chunkJson.error) {
      throw new Error("ArcGIS object ID query failed for " + layerUrl + ": " +
        (chunkJson.error.message || JSON.stringify(chunkJson.error)) + " " +
        JSON.stringify(chunkJson.error.details || []));
    }
    if (!Array.isArray(chunkJson.features) || chunkJson.exceededTransferLimit) {
      return { retrySplit: chunkIds.length > 1 && Array.isArray(chunkJson.features) && chunkJson.features.length > 0 && chunkIds.length > chunkJson.features.length };
    }
    var chunkFeatures = chunkJson.features;
    var chunkFoundIds = {};
    for (var cf = 0; cf < chunkFeatures.length; cf++) {
      var cid = chunkFeatures[cf].attributes
        ? propertyValue(chunkFeatures[cf].attributes, idJson.objectIdFieldName)
        : null;
      if (cid !== null && cid !== undefined) chunkFoundIds[String(cid)] = true;
      var ckey = cid !== null && cid !== undefined
        ? "id:" + cid
        : JSON.stringify(chunkFeatures[cf].attributes || chunkFeatures[cf]);
      if (!seen[ckey]) {
        seen[ckey] = true;
        features.push(chunkFeatures[cf]);
      }
    }
    for (var rc = 0; rc < chunkIds.length; rc++) {
      if (!chunkFoundIds[String(chunkIds[rc])]) {
        throw new Error("ArcGIS object ID query omitted requested features for " + layerUrl + ".");
      }
    }
    return { retrySplit: false };
  }

  function fetchChunkWithSubSplit_(chunkIds) {
    var queryPayload = {};
    Object.keys(payload).forEach(function(key) { queryPayload[key] = payload[key]; });
    queryPayload.objectIds = chunkIds.join(",");
    var response = fetchArcGisRestResponse(url, queryPayload, "json", null, requestHeaders, districtHint);
    var status = response.getResponseCode();
    if (status < 200 || status >= 300) {
      throw new Error("ArcGIS object ID query failed for " + layerUrl + " (HTTP " + status + "): " +
        response.getContentText().slice(0, 500));
    }
    var json = parseArcGisJsonResponse_(response);
    var statusCheck = verifyAndCollectChunk_(chunkIds, json);
    if (statusCheck.retrySplit) {
      var subBatchSize = Math.max(1, Math.min(Math.floor(chunkIds.length / 2), json.features.length));
      for (var s = 0; s < chunkIds.length; s += subBatchSize) {
        fetchChunkWithSubSplit_(chunkIds.slice(s, s + subBatchSize));
      }
      return;
    }
    if (!Array.isArray(json.features) || json.exceededTransferLimit) {
      throw new Error("ArcGIS object ID query returned an incomplete feature set for " + layerUrl + ".");
    }
  }

  if (objectIds.length > batchSize &&
      typeof UrlFetchApp !== "undefined" &&
      typeof UrlFetchApp.fetchAll === "function" &&
      fetchArcGisRestResponse === NEPA_DEFAULT_FETCH_ARCGIS_REST_FN_) {
    var oidTasks = [];
    for (var bStart = 0; bStart < objectIds.length; bStart += batchSize) {
      var chunkIds = objectIds.slice(bStart, bStart + batchSize);
      var chunkPayload = {};
      Object.keys(payload).forEach(function(key) { chunkPayload[key] = payload[key]; });
      chunkPayload.objectIds = chunkIds.join(",");
      oidTasks.push({
        layer: requestHeaders ? { requestHeaders: requestHeaders } : {},
        headers: requestHeaders || null,
        districtHint: districtHint || null,
        layerSource: layerUrl,
        payload: chunkPayload,
        meta: { chunkIds: chunkIds }
      });
    }
    var fetchedOidTasks = fetchArcGisQueryBatch(oidTasks);
    for (var t = 0; t < fetchedOidTasks.length; t++) {
      var fetchedOidTask = fetchedOidTasks[t];
      if (fetchedOidTask.error) throw new Error(fetchedOidTask.error);
      var chunkJson = fetchedOidTask.parsedJson || parseArcGisJsonResponse_(fetchedOidTask.response);
      var requestedChunkIds = fetchedOidTask.meta.chunkIds;
      var batchCheck = verifyAndCollectChunk_(requestedChunkIds, chunkJson);
      if (batchCheck.retrySplit) {
        var subBatchSize = Math.max(1, Math.min(Math.floor(requestedChunkIds.length / 2), chunkJson.features.length));
        for (var sb = 0; sb < requestedChunkIds.length; sb += subBatchSize) {
          fetchChunkWithSubSplit_(requestedChunkIds.slice(sb, sb + subBatchSize));
        }
        continue;
      }
      if (!Array.isArray(chunkJson.features) || chunkJson.exceededTransferLimit) {
        throw new Error("ArcGIS object ID query returned an incomplete feature set for " + layerUrl + ".");
      }
    }
    return { features: features, truncated: truncated };
  }

  for (var start = 0; start < objectIds.length; start += batchSize) {
    fetchChunkWithSubSplit_(objectIds.slice(start, start + batchSize));
  }
  return { features: features, truncated: truncated };
}


function spatialBboxesIntersect(first, second) {
  return first[0] <= second[2] && first[2] >= second[0] &&
    first[1] <= second[3] && first[3] >= second[1];
}

function isValidSpatialBbox(bbox) {
  return Array.isArray(bbox) && bbox.length === 4 &&
    bbox.every(function(value) { return typeof value === "number" && isFinite(value); }) &&
    bbox[0] <= bbox[2] && bbox[1] <= bbox[3];
}

function expandCoordinatesBbox_(coordinates, bbox) {
  if (!Array.isArray(coordinates) || !coordinates.length) return;
  if (typeof coordinates[0] === "number" && typeof coordinates[1] === "number") {
    var x = coordinates[0];
    var y = coordinates[1];
    if (x < bbox[0]) bbox[0] = x;
    if (y < bbox[1]) bbox[1] = y;
    if (x > bbox[2]) bbox[2] = x;
    if (y > bbox[3]) bbox[3] = y;
    return;
  }
  for (var i = 0; i < coordinates.length; i++) {
    expandCoordinatesBbox_(coordinates[i], bbox);
  }
}

function expandGeometryBbox_(geometry, bbox) {
  if (!geometry) return;
  if (geometry.type === "GeometryCollection") {
    var geometries = geometry.geometries || [];
    for (var i = 0; i < geometries.length; i++) {
      expandGeometryBbox_(geometries[i], bbox);
    }
    return;
  }
  expandCoordinatesBbox_(geometry.coordinates, bbox);
}

function getGeoJsonGeometryBbox_(geometry) {
  if (!geometry) return null;
  var bbox = [Infinity, Infinity, -Infinity, -Infinity];
  expandGeometryBbox_(geometry, bbox);
  return isFinite(bbox[0]) ? bbox : null;
}

function geoJsonFeaturesBbox(features) {
  return computeProjectBounds_(features).bbox;
}

function computeProjectBounds_(features) {
  var bbox = [Infinity, Infinity, -Infinity, -Infinity];
  var featureBboxes = new Array(features.length);
  for (var i = 0; i < features.length; i++) {
    var fb = getGeoJsonGeometryBbox_(features[i].geometry);
    featureBboxes[i] = fb;
    if (!fb) continue;
    if (fb[0] < bbox[0]) bbox[0] = fb[0];
    if (fb[1] < bbox[1]) bbox[1] = fb[1];
    if (fb[2] > bbox[2]) bbox[2] = fb[2];
    if (fb[3] > bbox[3]) bbox[3] = fb[3];
  }
  if (!isFinite(bbox[0])) throw new Error("Cannot compute bounds for an empty project geometry.");
  return { bbox: bbox, featureBboxes: featureBboxes };
}

function pointInLinearRing_(x, y, ring) {
  var inside = false;
  for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    var xi = ring[i][0], yi = ring[i][1];
    var xj = ring[j][0], yj = ring[j][1];
    if ((xi === x && yi === y) || (xj === x && yj === y)) return true;
    var intersect = ((yi > y) !== (yj > y)) &&
      (x <= (xj - xi) * (y - yi) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonRings_(x, y, rings) {
  if (!rings || !rings.length || !pointInLinearRing_(x, y, rings[0])) return false;
  for (var h = 1; h < rings.length; h++) {
    if (pointInLinearRing_(x, y, rings[h])) return false;
  }
  return true;
}

function pointCoordinatesIntersectProjectFeature_(lon, lat, projectFeature, turfApi) {
  var geom = projectFeature && projectFeature.geometry;
  if (!geom) return false;
  if (geom.type === "Polygon") {
    return pointInPolygonRings_(lon, lat, geom.coordinates);
  }
  if (geom.type === "MultiPolygon") {
    for (var p = 0; p < geom.coordinates.length; p++) {
      if (pointInPolygonRings_(lon, lat, geom.coordinates[p])) return true;
    }
    return false;
  }
  if (geom.type === "Point") {
    return geom.coordinates[0] === lon && geom.coordinates[1] === lat;
  }
  return turfApi.booleanIntersects({
    type: "Feature",
    properties: {},
    geometry: { type: "Point", coordinates: [lon, lat] }
  }, projectFeature);
}

function getTurfApi() {
  if (typeof turf === "undefined" || !turf.booleanIntersects || !turf.buffer) {
    throw new Error("A Turf.js library exposing booleanIntersects and buffer is required.");
  }
  return turf;
}

function normalizeArcGisLayerUrl(url) {
  return String(url).replace(/\/{2,}/g, "/").replace(":/", "://").replace(/\/+$/, "");
}

function getCachedEsriGeometryEntry_(geometry) {
  if (NEPA_ESRI_GEOMETRY_CACHE && geometry && typeof geometry === "object" &&
      NEPA_ESRI_GEOMETRY_CACHE.has(geometry)) {
    return NEPA_ESRI_GEOMETRY_CACHE.get(geometry);
  }
  var esri = geoJsonGeometryToEsri(geometry);
  var entry = {
    geometry: esri.geometry,
    geometryType: esri.geometryType,
    geometryJson: JSON.stringify(esri.geometry)
  };
  if (NEPA_ESRI_GEOMETRY_CACHE && geometry && typeof geometry === "object") {
    try { NEPA_ESRI_GEOMETRY_CACHE.set(geometry, entry); } catch (cacheError) {}
  }
  return entry;
}

function collectArcGisQueryGeometries(geometry, output) {
  if (!geometry) throw new Error("The project KML contains a feature without geometry.");
  if (geometry.type === "GeometryCollection") {
    var items = geometry.geometries || [];
    for (var i = 0; i < items.length; i++) collectArcGisQueryGeometries(items[i], output);
    return;
  }
  output.push(getCachedEsriGeometryEntry_(geometry));
}

function geoJsonGeometryToEsri(geometry) {
  var type = geometry.type;
  var coordinates = geometry.coordinates;
  if (type === "Point") {
    return {
      geometry: { x: coordinates[0], y: coordinates[1], spatialReference: { wkid: 4326 } },
      geometryType: "esriGeometryPoint"
    };
  }
  if (type === "MultiPoint") {
    return {
      geometry: { points: coordinates, spatialReference: { wkid: 4326 } },
      geometryType: "esriGeometryMultipoint"
    };
  }
  if (type === "LineString" || type === "MultiLineString") {
    return {
      geometry: { paths: type === "LineString" ? [coordinates] : coordinates, spatialReference: { wkid: 4326 } },
      geometryType: "esriGeometryPolyline"
    };
  }
  if (type === "Polygon" || type === "MultiPolygon") {
    var polygons = type === "Polygon" ? [coordinates] : coordinates;
    var rings = [];
    polygons.forEach(function(polygon) {
      polygon.forEach(function(ring, index) {
        var copy = ring.map(function(point) { return point.slice(0, 2); });
        var wantCounterClockwise = index > 0;
        if ((signedRingArea(copy) > 0) !== wantCounterClockwise) copy.reverse();
        rings.push(copy);
      });
    });
    return {
      geometry: { rings: rings, spatialReference: { wkid: 4326 } },
      geometryType: "esriGeometryPolygon"
    };
  }
  throw new Error("Unsupported GeoJSON project geometry type: " + type);
}

function signedRingArea(ring) {
  var area = 0;
  for (var i = 0; i < ring.length - 1; i++) {
    area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return area / 2;
}

function arcGisFeatureKey(feature) {
  var attributes = feature.attributes || {};
  if (Object.prototype.hasOwnProperty.call(attributes, "OBJECTID")) return "id:" + attributes.OBJECTID;
  if (Object.prototype.hasOwnProperty.call(attributes, "objectid")) return "id:" + attributes.objectid;
  if (Object.prototype.hasOwnProperty.call(attributes, "FID")) return "id:" + attributes.FID;
  if (Object.prototype.hasOwnProperty.call(attributes, "fid")) return "id:" + attributes.fid;
  if (Object.prototype.hasOwnProperty.call(attributes, "OID")) return "id:" + attributes.OID;
  if (Object.prototype.hasOwnProperty.call(attributes, "oid")) return "id:" + attributes.oid;
  for (var key in attributes) {
    if (Object.prototype.hasOwnProperty.call(attributes, key) &&
        /^(objectid|fid|oid)$/i.test(key)) {
      return "id:" + attributes[key];
    }
  }
  return JSON.stringify(attributes);
}

function arcGisFeatureToGeoJson(feature) {
  return {
    type: "Feature",
    properties: feature.attributes || {},
    geometry: arcGisGeometryToGeoJson(feature.geometry)
  };
}

function normalizeCoordRingForGeoJson_(rawRing) {
  if (!Array.isArray(rawRing) || rawRing.length < 3) {
    throw new Error("Invalid ArcGIS polygon ring geometry: expected at least 3 coordinates.");
  }
  var cleaned = [];
  for (var i = 0; i < rawRing.length; i++) {
    var pt = rawRing[i];
    if (!Array.isArray(pt) || pt.length < 2) {
      throw new Error("Invalid ArcGIS polygon coordinate.");
    }
    var x = Number(pt[0]);
    var y = Number(pt[1]);
    if (!isFinite(x) || !isFinite(y)) {
      throw new Error("ArcGIS polygon ring contains non-finite coordinates.");
    }
    if (!cleaned.length || cleaned[cleaned.length - 1][0] !== x || cleaned[cleaned.length - 1][1] !== y) {
      cleaned.push([x, y]);
    }
  }
  if (cleaned.length > 1 &&
      cleaned[0][0] === cleaned[cleaned.length - 1][0] &&
      cleaned[0][1] === cleaned[cleaned.length - 1][1]) {
    cleaned.pop();
  }
  if (cleaned.length < 3) {
    throw new Error("Invalid ArcGIS polygon ring geometry: fewer than 3 distinct vertices.");
  }
  cleaned.push([cleaned[0][0], cleaned[0][1]]);
  return cleaned;
}

function findRingInteriorPoint_(ring) {
  var ysSeen = {};
  var ys = [];
  for (var i = 0; i < ring.length - 1; i++) {
    var y = ring[i][1];
    var yKey = String(y);
    if (!ysSeen[yKey]) {
      ysSeen[yKey] = true;
      ys.push(y);
    }
  }
  ys.sort(function(a, b) { return a - b; });
  var midIndex = Math.floor((ys.length - 1) / 2);
  var order = [midIndex];
  for (var d = 1; d < ys.length - 1; d++) {
    if (midIndex - d >= 0) order.push(midIndex - d);
    if (midIndex + d < ys.length - 1) order.push(midIndex + d);
  }
  for (var oi = 0; oi < order.length; oi++) {
    var idx = order[oi];
    if (idx < 0 || idx + 1 >= ys.length) continue;
    var scanY = (ys[idx] + ys[idx + 1]) / 2;
    if (scanY <= ys[idx] || scanY >= ys[idx + 1]) continue;
    var xs = [];
    for (var j = 0; j < ring.length - 1; j++) {
      var a = ring[j];
      var b = ring[j + 1];
      if ((a[1] <= scanY && b[1] > scanY) || (b[1] <= scanY && a[1] > scanY)) {
        xs.push(a[0] + (scanY - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
      }
    }
    if (xs.length >= 2) {
      xs.sort(function(a, b) { return a - b; });
      return [(xs[0] + xs[1]) / 2, scanY];
    }
  }
  var sx = 0, sy = 0;
  for (var k = 0; k < ring.length - 1; k++) {
    sx += ring[k][0];
    sy += ring[k][1];
  }
  var denom = Math.max(1, ring.length - 1);
  return [sx / denom, sy / denom];
}

function pointInCoordRing_(pt, ring) {
  var px = pt[0], py = pt[1];
  var inside = false;
  for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    var xi = ring[i][0], yi = ring[i][1];
    var xj = ring[j][0], yj = ring[j][1];
    if (((yi > py) !== (yj > py)) &&
        (px < (xj - xi) * (py - yi) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function normalizeEsriRingsToGeoJson_(rawRings) {
  if (!Array.isArray(rawRings) || !rawRings.length) {
    throw new Error("ArcGIS polygon geometry has no rings.");
  }
  var entries = rawRings.map(function(rawRing, index) {
    var coords = normalizeCoordRingForGeoJson_(rawRing);
    var area = signedRingArea(coords);
    var absArea = Math.abs(area);
    if (!isFinite(absArea) || absArea <= 1e-18) {
      throw new Error("Invalid ArcGIS polygon ring geometry: zero or degenerate area.");
    }
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (var i = 0; i < coords.length - 1; i++) {
      var x = coords[i][0], y = coords[i][1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return {
      index: index,
      coords: coords,
      signedArea: area,
      absArea: absArea,
      minX: minX,
      minY: minY,
      maxX: maxX,
      maxY: maxY,
      interiorPt: findRingInteriorPoint_(coords),
      depth: 0,
      polygonIdx: -1
    };
  });

  if (entries.length === 1) {
    var singleRing = entries[0].coords.slice();
    if (entries[0].signedArea < 0) singleRing.reverse();
    return { type: "Polygon", coordinates: [singleRing] };
  }

  entries.sort(function(a, b) { return b.absArea - a.absArea; });
  var polygons = [];
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    var pt = entry.interiorPt;
    var parentEntry = null;
    for (var p = i - 1; p >= 0; p--) {
      var candidate = entries[p];
      if (pt[0] < candidate.minX - 1e-12 || pt[0] > candidate.maxX + 1e-12 ||
          pt[1] < candidate.minY - 1e-12 || pt[1] > candidate.maxY + 1e-12) {
        continue;
      }
      if (pointInCoordRing_(pt, candidate.coords)) {
        parentEntry = candidate;
        break;
      }
    }
    entry.depth = parentEntry ? parentEntry.depth + 1 : 0;
    if ((entry.depth % 2) === 0) {
      var outer = entry.coords.slice();
      if (entry.signedArea < 0) outer.reverse();
      entry.polygonIdx = polygons.length;
      polygons.push([outer]);
    } else {
      var hole = entry.coords.slice();
      if (entry.signedArea > 0) hole.reverse();
      if (!parentEntry || parentEntry.polygonIdx < 0) {
        throw new Error("Invalid ArcGIS polygon ring geometry: orphan interior hole.");
      }
      polygons[parentEntry.polygonIdx].push(hole);
    }
  }
  return polygons.length === 1
    ? { type: "Polygon", coordinates: polygons[0] }
    : { type: "MultiPolygon", coordinates: polygons };
}

function arcGisGeometryToGeoJson(geometry) {
  if (!geometry) return null;
  if (geometry.x !== undefined && geometry.y !== undefined) {
    var x = Number(geometry.x);
    var y = Number(geometry.y);
    if (!isFinite(x) || !isFinite(y)) {
      throw new Error("ArcGIS point geometry contains non-finite coordinates.");
    }
    return { type: "Point", coordinates: [x, y] };
  }
  if (geometry.points) {
    if (!Array.isArray(geometry.points) || !geometry.points.length) {
      throw new Error("ArcGIS multipoint geometry has no coordinates.");
    }
    return { type: "MultiPoint", coordinates: geometry.points };
  }
  if (geometry.paths) {
    if (!Array.isArray(geometry.paths) || !geometry.paths.length) {
      throw new Error("ArcGIS polyline geometry has no paths.");
    }
    return geometry.paths.length === 1
      ? { type: "LineString", coordinates: geometry.paths[0] }
      : { type: "MultiLineString", coordinates: geometry.paths };
  }
  if (geometry.rings) {
    return normalizeEsriRingsToGeoJson_(geometry.rings);
  }
  throw new Error("ArcGIS returned an unsupported geometry.");
}

function bboxPolygon(bbox) {
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [[
        [bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[2], bbox[3]],
        [bbox[0], bbox[3]], [bbox[0], bbox[1]]
      ]]
    }
  };
}

// ===== Source: Analysis.gs =====
var NEPA_DOHDISTRICTS = {
  Boone: 1, Clay: 1, Kanawha: 1, Mason: 1, Putnam: 1,
  Cabell: 2, Lincoln: 2, Logan: 2, Mingo: 2, Wayne: 2,
  Calhoun: 3, Jackson: 3, Pleasants: 3, Ritchie: 3, Roane: 3, Wirt: 3, Wood: 3,
  Doddridge: 4, Harrison: 4, Marion: 4, Monongalia: 4, Preston: 4, Taylor: 4,
  Berkeley: 5, Grant: 5, Hampshire: 5, Hardy: 5, Jefferson: 5, Mineral: 5, Morgan: 5,
  Brooke: 6, Hancock: 6, Marshall: 6, Ohio: 6, Tyler: 6, Wetzel: 6,
  Barbour: 7, Braxton: 7, Gilmer: 7, Lewis: 7, Upshur: 7, Webster: 7,
  Pendleton: 8, Pocahontas: 8, Randolph: 8, Tucker: 8,
  Fayette: 9, Greenbrier: 9, Monroe: 9, Nicholas: 9, Summers: 9,
  McDowell: 10, Mercer: 10, Raleigh: 10, Wyoming: 10
};

function releaseNepaExecutionContext_(execContext) {
  if (!execContext) return;
  Object.keys(execContext).forEach(function(k) {
    execContext[k] = null;
    delete execContext[k];
  });
}

function analyzeNepaProject(project, parentExecContext, options) {
  var resultSlots = [];
  var screeningCases = [];
  var layers = (NEPA_CONFIG && NEPA_CONFIG.layers) || [];
  for (var i = 0; i < layers.length; i++) {
    var layer = layers[i];
    if (!layer || !layer.screen) continue;
    if (isBatchableArcGisLayer(layer)) {
      addScreeningCase(resultSlots, screeningCases, layer, {
        distanceMiles: layer.distanceMiles || 0,
        bufferMiles: 0
      });
    } else {
      resultSlots.push({
        result: runScreeningLayer(layer, project, {
          distanceMiles: layer.distanceMiles || 0,
          bufferMiles: 0
        }, parentExecContext)
      });
    }
  }

  var batch1StartedAt = Date.now();
  var queryTasks = [];
  screeningCases.forEach(function(screeningCase) {
    try {
      screeningCase.queryTasks = arcGisProjectQueryTasks(
        screeningCase.layer,
        project,
        screeningCase.options
      );
      screeningCase.features = [];
      screeningCase.seenFeatures = {};
      screeningCase.queryTasks.forEach(function(queryTask) {
        queryTasks.push({
          layer: screeningCase.layer,
          layerSource: queryTask.layerSource,
          payload: queryTask.payload,
          screeningCase: screeningCase
        });
      });
    } catch (error) {
      screeningCase.error = error.message || String(error);
    }
  });

  var fetchedTasks = fetchArcGisQueryBatch(queryTasks);
  fetchedTasks.forEach(function(fetchedTask) {
    var screeningCase = fetchedTask.screeningCase;
    if (fetchedTask.error) {
      screeningCase.error = fetchedTask.error;
      return;
    }
    try {
      var queried = fetchArcGisFeatures(
        fetchedTask.layerSource,
        fetchedTask.payload,
        screeningCase.options.recordLimit,
        fetchedTask.response,
        fetchedTask.parsedJson
      );
      for (var featureIndex = 0; featureIndex < queried.features.length; featureIndex++) {
        var feature = queried.features[featureIndex];
        var key = arcGisFeatureKey(feature);
        if (!screeningCase.seenFeatures[key]) {
          screeningCase.seenFeatures[key] = true;
          screeningCase.features.push(arcGisFeatureToGeoJson(feature));
        }
      }
      screeningCase.truncated = screeningCase.truncated || queried.truncated;
    } catch (error) {
      screeningCase.error = error.message || String(error);
    }
  });

  screeningCases.forEach(function(screeningCase) {
    screeningCase.result = screeningResultFromBatchCase(screeningCase);
  });
  var results = resultSlots.map(function(slot) {
    return slot.screeningCase ? slot.screeningCase.result : slot.result;
  });
  Logger.log("Section 408 timing: Metadata layers batch: " + (Date.now() - batch1StartedAt) + " ms");

  var postBatchStartedAt = Date.now();
  var postPrefetch = prefetchPostBatchScreeningData_(project, results);
  results.push(runSection408Screening_(
    project,
    findResultByName(results, "USACE_Districts"),
    postPrefetch.section408
  ));
  Logger.log("Section 408 timing: Section 408 layers batch: " + (Date.now() - postBatchStartedAt) + " ms");

  var metadata = summarizeProject(project, results);
  return { project: project, results: results, metadata: metadata };
}

function prefetchPostBatchScreeningData_(project, results) {
  var prefetched = { section408: null };
  if (typeof UrlFetchApp === "undefined" || typeof UrlFetchApp.fetchAll !== "function") {
    return prefetched;
  }

  var canPrefetchSection408 = runSection408Screening_ === NEPA_DEFAULT_SECTION408_FN_ &&
    fetchSection408MurMetadata_ === NEPA_DEFAULT_MUR_META_FN_ &&
    fetchArcGisRestResponse === NEPA_DEFAULT_FETCH_ARCGIS_REST_FN_;
  if (!canPrefetchSection408) return prefetched;

  var districtResult = findResultByName(results, "USACE_Districts");
  if (!districtResult || districtResult.status !== "YES" ||
      districtResult.truncated || !districtResult.features || !districtResult.features.length ||
      !project || !Array.isArray(project.features) || !project.features.length) {
    return prefetched;
  }

  var section408Prep = prepareSection408Execution_(project, districtResult, { deferMurFetch: true });
  var waveATasks = section408Prep && section408Prep.staticTasks.length
    ? section408Prep.staticTasks.slice()
    : [];
  var extraItems = [];
  if (section408Prep && section408Prep.needsMurMetadataFetch) {
    var normalizedMurUrl = normalizeArcGisLayerUrl(section408Prep.murService);
    extraItems.push({
      kind: "murMetadata",
      normalizedUrl: normalizedMurUrl,
      serviceUrl: section408Prep.murService,
      request: {
        url: normalizedMurUrl,
        method: "post",
        payload: { f: "json" },
        muteHttpExceptions: true
      }
    });
  }

  if (!waveATasks.length && !extraItems.length) {
    return prefetched;
  }

  var waveAResult = runCombinedArcGisAndExtraBatch_(waveATasks, extraItems);
  var section408Fetched = waveAResult.arcGisResults.slice();

  var murItem = null;
  for (var ei = 0; ei < waveAResult.extraItems.length; ei++) {
    if (waveAResult.extraItems[ei].kind === "murMetadata") {
      murItem = waveAResult.extraItems[ei];
      break;
    }
  }
  if (murItem) {
    try {
      if (murItem.error) throw new Error(murItem.error);
      var murMetadata = parseSection408MurMetadataResponse_(murItem.normalizedUrl, murItem.response);
      NEPA_SECTION408_MUR_METADATA_CACHE[murItem.normalizedUrl] = murMetadata;
      appendSection408MurTargets_(section408Prep, murMetadata);
    } catch (murErr) {
      try {
        var fallbackMeta = fetchSection408MurMetadata_(murItem.serviceUrl);
        appendSection408MurTargets_(section408Prep, fallbackMeta);
      } catch (fallbackMurErr) {
        if (section408Prep.huntingtonDistrict) {
          section408Prep.huntingtonDistrict.errors.push(
            "MUR project layers: " + (fallbackMurErr.message || String(fallbackMurErr))
          );
        }
      }
    }
  }

  var murTasks = buildSection408TargetTasks_(section408Prep, section408Prep.murTargetKeys || []);
  if (murTasks.length) {
    var waveBResults = fetchArcGisQueryBatch(murTasks);
    for (var bi = 0; bi < waveBResults.length; bi++) {
      section408Fetched.push(waveBResults[bi]);
    }
  }

  prefetched.section408 = { prep: section408Prep, fetchedTasks: section408Fetched };
  return prefetched;
}

function normalizeSection408District_(value) {
  var name = String(value || "").trim().toUpperCase();
  if (name.indexOf("HUNTINGTON") !== -1 || name === "LRH") return "Huntington";
  if (name.indexOf("PITTSBURGH") !== -1 || name === "LRP") return "Pittsburgh";
  return "";
}

function cleanUsaceDistrictName_(raw) {
  var text = String(raw || "").trim().replace(/\s+/g, " ");
  if (!text) return "";
  text = text.replace(/\s+District$/i, "").trim();
  return text ? titleCase(text) : "";
}

function resolveSection408District_(raw, symbol) {
  var contacts = (typeof NEPA_LAYER_REGISTRY !== "undefined" && NEPA_LAYER_REGISTRY &&
    NEPA_LAYER_REGISTRY.section408DistrictContacts) || {};
  var rawText = String(raw || "").trim();
  var symbolText = String(symbol || "").trim().toUpperCase();
  if (!rawText && !symbolText) return null;

  var mappedName = normalizeSection408District_(rawText) || normalizeSection408District_(symbolText);
  if (mappedName) {
    var mappedContact = contacts[mappedName] || {};
    return {
      name: mappedName,
      symbol: mappedContact.symbol || (mappedName === "Huntington" ? "LRH" : "LRP"),
      hasMappingProtocol: true,
      email: mappedContact.email || "",
      contactNote: mappedContact.contactNote || ""
    };
  }

  var cleanedRaw = cleanUsaceDistrictName_(rawText);
  var contactKeys = Object.keys(contacts);
  for (var i = 0; i < contactKeys.length; i++) {
    var entry = contacts[contactKeys[i]];
    if (!entry) continue;
    var entryUpperName = String(entry.name || contactKeys[i]).toUpperCase();
    var entryUpperSymbol = String(entry.symbol || "").toUpperCase();
    if ((cleanedRaw && cleanedRaw.toUpperCase() === entryUpperName) ||
        (rawText && rawText.toUpperCase().indexOf(entryUpperName) !== -1) ||
        (symbolText && entryUpperSymbol && symbolText === entryUpperSymbol)) {
      return {
        name: entry.name || contactKeys[i],
        symbol: entry.symbol || symbolText,
        hasMappingProtocol: entry.hasMappingProtocol === true,
        email: entry.email || "",
        contactNote: entry.contactNote || ""
      };
    }
  }

  var fallbackName = cleanedRaw || symbolText;
  if (!fallbackName) return null;
  return {
    name: fallbackName,
    symbol: symbolText,
    hasMappingProtocol: false,
    email: "",
    contactNote: ""
  };
}

function haversineMiles_(coordA, coordB) {
  var toRad = Math.PI / 180;
  var dLat = (coordB[1] - coordA[1]) * toRad;
  var dLon = (coordB[0] - coordA[0]) * toRad;
  var lat1 = coordA[1] * toRad;
  var lat2 = coordB[1] * toRad;
  var sinDLat = Math.sin(dLat / 2);
  var sinDLon = Math.sin(dLon / 2);
  var a = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return 3958.761316 * c;
}

function pointToSegmentMiles_(pt, segA, segB) {
  var ax = segA[0], ay = segA[1];
  var bx = segB[0], by = segB[1];
  var px = pt[0], py = pt[1];
  var cosLat = Math.cos(((ay + by + py) / 3) * (Math.PI / 180));
  if (Math.abs(cosLat) < 1e-6) cosLat = 1e-6;
  var abx = (bx - ax) * cosLat;
  var aby = by - ay;
  var abLenSq = abx * abx + aby * aby;
  if (abLenSq <= 1e-24) return haversineMiles_(pt, segA);
  var apx = (px - ax) * cosLat;
  var apy = py - ay;
  var t = (apx * abx + apy * aby) / abLenSq;
  if (t <= 0) return haversineMiles_(pt, segA);
  if (t >= 1) return haversineMiles_(pt, segB);
  var proj = [ax + t * (bx - ax), ay + t * (by - ay)];
  return haversineMiles_(pt, proj);
}

function orient2d_(p, q, r) {
  var val = (q[1] - p[1]) * (r[0] - q[0]) - (q[0] - p[0]) * (r[1] - q[1]);
  if (Math.abs(val) <= 1e-13) return 0;
  return val > 0 ? 1 : 2;
}

function onSegment2d_(p, q, r) {
  return q[0] <= Math.max(p[0], r[0]) + 1e-12 && q[0] >= Math.min(p[0], r[0]) - 1e-12 &&
    q[1] <= Math.max(p[1], r[1]) + 1e-12 && q[1] >= Math.min(p[1], r[1]) - 1e-12;
}

function segmentsIntersect2d_(p1, q1, p2, q2) {
  if (Math.max(p1[0], q1[0]) < Math.min(p2[0], q2[0]) - 1e-12 ||
      Math.max(p2[0], q2[0]) < Math.min(p1[0], q1[0]) - 1e-12 ||
      Math.max(p1[1], q1[1]) < Math.min(p2[1], q2[1]) - 1e-12 ||
      Math.max(p2[1], q2[1]) < Math.min(p1[1], q1[1]) - 1e-12) {
    return false;
  }
  var o1 = orient2d_(p1, q1, p2);
  var o2 = orient2d_(p1, q1, q2);
  var o3 = orient2d_(p2, q2, p1);
  var o4 = orient2d_(p2, q2, q1);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment2d_(p1, p2, q1)) return true;
  if (o2 === 0 && onSegment2d_(p1, q2, q1)) return true;
  if (o3 === 0 && onSegment2d_(p2, p1, q2)) return true;
  if (o4 === 0 && onSegment2d_(p2, q1, q2)) return true;
  return false;
}

function pointOnSegmentExact_(pt, segA, segB) {
  return orient2d_(segA, pt, segB) === 0 && onSegment2d_(segA, pt, segB);
}

function pointInRing2d_(pt, ring) {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  var inside = false;
  for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    var a = ring[i];
    var b = ring[j];
    if (pointOnSegmentExact_(pt, b, a)) return true;
    var xi = a[0], yi = a[1];
    var xj = b[0], yj = b[1];
    var intersect = ((yi > pt[1]) !== (yj > pt[1])) &&
      (pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonRings2d_(pt, rings) {
  if (!Array.isArray(rings) || !rings.length) return false;
  if (!pointInRing2d_(pt, rings[0])) return false;
  for (var h = 1; h < rings.length; h++) {
    var hole = rings[h];
    if (!Array.isArray(hole) || hole.length < 3) continue;
    // On a hole boundary still counts as touching the polygon border
    var onHoleBoundary = false;
    for (var i = 0; i < hole.length - 1; i++) {
      if (pointOnSegmentExact_(pt, hole[i], hole[i + 1])) {
        onHoleBoundary = true;
        break;
      }
    }
    if (!onHoleBoundary && pointInRing2d_(pt, hole)) return false;
  }
  return true;
}

function extractDistancePrimitives_(geoJsonOrGeom, out) {
  out = out || { points: [], segments: [], polygons: [] };
  if (!geoJsonOrGeom) return out;
  if (Array.isArray(geoJsonOrGeom.features)) {
    for (var i = 0; i < geoJsonOrGeom.features.length; i++) {
      extractDistancePrimitives_(geoJsonOrGeom.features[i], out);
    }
    return out;
  }
  if (geoJsonOrGeom.type === "Feature") {
    return extractDistancePrimitives_(geoJsonOrGeom.geometry, out);
  }
  var geom = geoJsonOrGeom;
  var type = geom.type;
  var coords = geom.coordinates;
  if (type === "GeometryCollection" && Array.isArray(geom.geometries)) {
    for (var gi = 0; gi < geom.geometries.length; gi++) {
      extractDistancePrimitives_(geom.geometries[gi], out);
    }
    return out;
  }
  if (type === "Point" && Array.isArray(coords) && coords.length >= 2) {
    out.points.push([Number(coords[0]), Number(coords[1])]);
  } else if (type === "MultiPoint" && Array.isArray(coords)) {
    for (var pi = 0; pi < coords.length; pi++) {
      if (Array.isArray(coords[pi]) && coords[pi].length >= 2) {
        out.points.push([Number(coords[pi][0]), Number(coords[pi][1])]);
      }
    }
  } else if (type === "LineString" && Array.isArray(coords)) {
    for (var li = 0; li < coords.length; li++) {
      var pt = coords[li];
      if (!Array.isArray(pt) || pt.length < 2) continue;
      var c = [Number(pt[0]), Number(pt[1])];
      out.points.push(c);
      if (li > 0 && Array.isArray(coords[li - 1]) && coords[li - 1].length >= 2) {
        out.segments.push([[Number(coords[li - 1][0]), Number(coords[li - 1][1])], c]);
      }
    }
  } else if (type === "MultiLineString" && Array.isArray(coords)) {
    for (var mli = 0; mli < coords.length; mli++) {
      extractDistancePrimitives_({ type: "LineString", coordinates: coords[mli] }, out);
    }
  } else if (type === "Polygon" && Array.isArray(coords)) {
    var cleanRings = [];
    for (var ri = 0; ri < coords.length; ri++) {
      var ring = coords[ri];
      if (!Array.isArray(ring) || !ring.length) continue;
      var cleanRing = [];
      for (var vi = 0; vi < ring.length; vi++) {
        if (Array.isArray(ring[vi]) && ring[vi].length >= 2) {
          var v = [Number(ring[vi][0]), Number(ring[vi][1])];
          cleanRing.push(v);
          out.points.push(v);
        }
      }
      if (cleanRing.length >= 2) {
        for (var si = 0; si < cleanRing.length - 1; si++) {
          out.segments.push([cleanRing[si], cleanRing[si + 1]]);
        }
        var firstV = cleanRing[0];
        var lastV = cleanRing[cleanRing.length - 1];
        if (firstV[0] !== lastV[0] || firstV[1] !== lastV[1]) {
          out.segments.push([lastV, firstV]);
        }
      }
      if (cleanRing.length >= 3) cleanRings.push(cleanRing);
    }
    if (cleanRings.length) out.polygons.push(cleanRings);
  } else if (type === "MultiPolygon" && Array.isArray(coords)) {
    for (var mpi = 0; mpi < coords.length; mpi++) {
      extractDistancePrimitives_({ type: "Polygon", coordinates: coords[mpi] }, out);
    }
  }
  return out;
}

function computeGeoJsonBorderDistanceMiles_(projectGeoJson, featureGeometry) {
  if (!projectGeoJson || !featureGeometry) return null;
  var a = extractDistancePrimitives_(projectGeoJson);
  var b = extractDistancePrimitives_(featureGeometry);
  if ((!a.points.length && !a.segments.length) || (!b.points.length && !b.segments.length)) {
    return null;
  }

  for (var ai = 0; ai < a.segments.length; ai++) {
    var s1 = a.segments[ai];
    for (var bi = 0; bi < b.segments.length; bi++) {
      if (segmentsIntersect2d_(s1[0], s1[1], b.segments[bi][0], b.segments[bi][1])) {
        return 0;
      }
    }
  }

  if (b.polygons.length) {
    for (var ap = 0; ap < a.points.length; ap++) {
      for (var bp = 0; bp < b.polygons.length; bp++) {
        if (pointInPolygonRings2d_(a.points[ap], b.polygons[bp])) return 0;
      }
    }
  }
  if (a.polygons.length) {
    for (var bpt = 0; bpt < b.points.length; bpt++) {
      for (var apg = 0; apg < a.polygons.length; apg++) {
        if (pointInPolygonRings2d_(b.points[bpt], a.polygons[apg])) return 0;
      }
    }
  }

  var minMiles = Infinity;
  for (var i = 0; i < a.points.length; i++) {
    var pa = a.points[i];
    if (b.segments.length) {
      for (var j = 0; j < b.segments.length; j++) {
        var d1 = pointToSegmentMiles_(pa, b.segments[j][0], b.segments[j][1]);
        if (d1 < minMiles) minMiles = d1;
      }
    } else {
      for (var k = 0; k < b.points.length; k++) {
        var d2 = haversineMiles_(pa, b.points[k]);
        if (d2 < minMiles) minMiles = d2;
      }
    }
  }
  for (var bi2 = 0; bi2 < b.points.length; bi2++) {
    var pb = b.points[bi2];
    if (a.segments.length) {
      for (var si2 = 0; si2 < a.segments.length; si2++) {
        var d3 = pointToSegmentMiles_(pb, a.segments[si2][0], a.segments[si2][1]);
        if (d3 < minMiles) minMiles = d3;
      }
    }
  }
  return isFinite(minMiles) ? Math.max(0, minMiles) : null;
}

function prepareSection408Execution_(project, districtResult, options) {
  options = options || {};
  var result = {
    name: "Section 408 - USACE", displayName: "Section 408 - USACE",
    status: "NO", features: [], districts: [], truncated: false
  };
  if (!districtResult || districtResult.status !== "YES" ||
      districtResult.truncated || !districtResult.features || !districtResult.features.length) {
    throw new Error("USACE district could not be determined completely; review Section 408 manually.");
  }
  if (!project || !Array.isArray(project.features) || !project.features.length) {
    throw new Error("The project has no geometries to screen for Section 408.");
  }
  var unresolved = [];
  districtResult.features.forEach(function(feature) {
    var properties = feature.properties || {};
    var raw = propertyValue(properties, "district");
    var symbol = propertyValue(properties, "symbol");
    var info = resolveSection408District_(raw, symbol);
    if (!info) {
      unresolved.push(String(raw || symbol || "unknown district"));
    } else if (!result.districts.some(function(district) { return district.name === info.name; })) {
      result.districts.push({
        name: info.name,
        symbol: info.symbol || "",
        hasMappingProtocol: info.hasMappingProtocol,
        email: info.email || "",
        contactNote: info.contactNote || "",
        matches: [],
        errors: []
      });
    }
  });
  if (unresolved.length) {
    result.error = "Unsupported or missing USACE district: " + unresolved.join(", ") + ".";
  }
  if (!result.districts.length) throw new Error(result.error || "No supported USACE district was found.");

  var targets = {};
  var staticKeys = [];
  function addTarget(district, layer) {
    var key = normalizeArcGisLayerUrl(layer.source);
    var isNew = !targets[key];
    if (isNew) {
      targets[key] = { layer: layer, districts: [], features: [], seen: {}, errors: [], truncated: false };
    }
    if (targets[key].districts.indexOf(district) === -1) targets[key].districts.push(district);
    return { key: key, isNew: isNew };
  }

  var huntingtonDistrict = null;
  var murService = NEPA_LAYER_REGISTRY.section408.murService;
  var needsMurMetadataFetch = false;

  result.districts.forEach(function(district) {
    if (district.hasMappingProtocol === false) return;
    var layers = district.name === "Huntington"
      ? NEPA_LAYER_REGISTRY.section408.huntington : NEPA_LAYER_REGISTRY.section408.pittsburgh;
    layers.forEach(function(layer) {
      var info = addTarget(district, layer);
      if (info.isNew) staticKeys.push(info.key);
    });
    if (district.name !== "Huntington") return;
    huntingtonDistrict = district;
    var normalizedMur = normalizeArcGisLayerUrl(murService || "");
    if (options.deferMurFetch &&
        normalizedMur &&
        !Object.prototype.hasOwnProperty.call(NEPA_SECTION408_MUR_METADATA_CACHE, normalizedMur)) {
      needsMurMetadataFetch = true;
      return;
    }
    try {
      var metadata = fetchSection408MurMetadata_(murService);
      metadata.layers.forEach(function(layer) {
        var info = addTarget(district, { name: layer.name, source: murService + "/" + layer.id });
        if (info.isNew) staticKeys.push(info.key);
      });
    } catch (error) {
      district.errors.push("MUR project layers: " + (error.message || String(error)));
    }
  });

  var prep = {
    project: project,
    result: result,
    targets: targets,
    staticKeys: staticKeys,
    murTargetKeys: [],
    huntingtonDistrict: huntingtonDistrict,
    murService: murService,
    needsMurMetadataFetch: needsMurMetadataFetch,
    staticTasks: []
  };
  prep.staticTasks = buildSection408TargetTasks_(prep, staticKeys);
  return prep;
}

function appendSection408MurTargets_(prep, metadata) {
  if (!prep || !prep.huntingtonDistrict || !metadata || !Array.isArray(metadata.layers)) return;
  var district = prep.huntingtonDistrict;
  var service = prep.murService;
  metadata.layers.forEach(function(layer) {
    var candidate = { name: layer.name, source: service + "/" + layer.id };
    var key = normalizeArcGisLayerUrl(candidate.source);
    var isNew = !prep.targets[key];
    if (isNew) {
      prep.targets[key] = { layer: candidate, districts: [], features: [], seen: {}, errors: [], truncated: false };
      prep.murTargetKeys.push(key);
    }
    if (prep.targets[key].districts.indexOf(district) === -1) {
      prep.targets[key].districts.push(district);
    }
  });
}

function buildSection408TargetTasks_(prep, keys) {
  var tasks = [];
  for (var ki = 0; ki < keys.length; ki++) {
    var target = prep.targets[keys[ki]];
    try {
      var outFields = target.layer.fields && target.layer.fields.slice();
      if (outFields) {
        var objectIdField = target.layer.objectIdField || "OBJECTID";
        if (!outFields.some(function(field) { return field.toLowerCase() === objectIdField.toLowerCase(); })) {
          outFields.push(objectIdField);
        }
      }
      var queryTasks = arcGisProjectQueryTasks(target.layer, prep.project, {
        distanceMiles: 5,
        outFields: outFields && outFields.join(","),
        returnGeometry: true
      });
      if (!queryTasks.length) throw new Error("No project geometries could be queried.");
      for (var qt = 0; qt < queryTasks.length; qt++) {
        var task = queryTasks[qt];
        tasks.push({
          layer: target.layer,
          layerSource: task.layerSource,
          payload: task.payload,
          districtHint: target.districts,
          screeningCase: target
        });
      }
    } catch (error) {
      target.errors.push(error.message || String(error));
    }
  }
  return tasks;
}

function runSection408Screening_(project, districtResult, prefetched) {
  var result = {
    name: "Section 408 - USACE", displayName: "Section 408 - USACE",
    status: "NO", features: [], districts: [], truncated: false
  };
  try {
    var prep;
    var fetchedTasks;
    if (prefetched && prefetched.prep) {
      prep = prefetched.prep;
      result = prep.result;
      fetchedTasks = prefetched.fetchedTasks || [];
    } else {
      prep = prepareSection408Execution_(project, districtResult, { deferMurFetch: false });
      result = prep.result;
      fetchedTasks = prep.staticTasks.length ? fetchArcGisQueryBatch(prep.staticTasks) : [];
    }
    var targets = prep.targets;

    fetchedTasks.forEach(function(task) {
      var target = task.screeningCase;
      if (task.error) {
        target.errors.push(task.error);
        return;
      }
      try {
        var firstPage = task.parsedJson || parseArcGisJsonResponse_(task.response);
        if (!Array.isArray(firstPage.features)) throw new Error("ArcGIS query returned no feature array.");
        var queried = fetchArcGisFeatures(
          task.layerSource,
          task.payload,
          null,
          task.response,
          firstPage,
          task.headers || null,
          task.districtHint || target.districts
        );
        queried.features.forEach(function(feature) {
          var key = arcGisFeatureKey(feature);
          if (target.seen[key]) return;
          target.seen[key] = true;
          var geoFeature = arcGisFeatureToGeoJson(feature);
          if (geoFeature && geoFeature.geometry) {
            var borderDistance = computeGeoJsonBorderDistanceMiles_(prep.project, geoFeature.geometry);
            if (typeof borderDistance === "number" && isFinite(borderDistance)) {
              geoFeature.distanceMiles = borderDistance;
            }
          }
          target.features.push(geoFeature);
        });
        target.truncated = target.truncated || queried.truncated;
      } catch (error) {
        target.errors.push(error.message || String(error));
      }
    });
    Object.keys(targets).forEach(function(key) {
      var target = targets[key];
      if (target.features.length > 1) {
        target.features.sort(function(a, b) {
          var da = typeof a.distanceMiles === "number" && isFinite(a.distanceMiles) ? a.distanceMiles : Infinity;
          var db = typeof b.distanceMiles === "number" && isFinite(b.distanceMiles) ? b.distanceMiles : Infinity;
          return da - db;
        });
      }
      result.features = result.features.concat(target.features);
      result.truncated = result.truncated || target.truncated;
      target.districts.forEach(function(district) {
        if (target.features.length) {
          district.matches.push({ name: target.layer.name, fields: target.layer.fields, features: target.features });
        }
        target.errors.forEach(function(error) {
          district.errors.push(target.layer.name + ": " + error);
        });
        if (target.truncated) district.errors.push(target.layer.name + ": results were truncated.");
      });
    });
    var errors = result.districts.reduce(function(all, district) {
      return all.concat(district.errors.map(function(error) { return district.name + ": " + error; }));
    }, []);
    if (result.error) errors.unshift(result.error);
    if (errors.length) {
      result.status = "ERROR";
      result.error = errors.join(" | ");
    } else if (result.features.length) {
      result.status = "YES";
    } else if (result.districts.some(function(d) { return d.hasMappingProtocol === false; })) {
      result.status = "NO MAPPING PROTOCOL";
    } else {
      result.status = "NO";
    }
  } catch (error) {
    result.status = "ERROR";
    result.error = error.message || String(error);
  }
  if (result.status === "ERROR") Logger.log("Section 408 screening failed: " + result.error);
  return result;
}

function addScreeningCase(resultSlots, screeningCases, layer, options, displayName) {
  var screeningCase = {
    layer: layer,
    options: options || {},
    displayName: displayName || "",
    features: [],
    truncated: false
  };
  screeningCases.push(screeningCase);
  resultSlots.push({ screeningCase: screeningCase });
}

function isBatchableArcGisLayer(layer) {
  return /^https?:\/\//i.test(getLayerSourceLocation(layer));
}

function screeningResultFromBatchCase(screeningCase) {
  var layer = screeningCase.layer;
  var options = screeningCase.options;
  var result = {
    name: layer.name,
    longName: layer.longName,
    distanceMiles: options.distanceMiles || 0,
    bufferMiles: options.bufferMiles || 0,
    status: "NO",
    features: screeningCase.features || [],
    truncated: !!screeningCase.truncated
  };
  if (screeningCase.error) {
    result.status = "ERROR";
    result.error = screeningCase.error;
    result.source = getLayerSourceLocation(layer);
    result.expectedLocation = describeExpectedLayerLocation(layer);
    Logger.log("Screening layer unavailable: " + layer.name + " (expected at " +
      result.expectedLocation + "): " + result.error);
  } else {
    result.status = result.features.length ? "YES" : "NO";
    result.displayName = screeningCase.displayName || screeningLabel(result);
  }
  if (screeningCase.displayName) result.displayName = screeningCase.displayName;
  return result;
}



function runScreeningLayer(layer, project, options, execContext) {
  options = options || {};
  var result = {
    name: layer.name,
    longName: layer.longName,
    distanceMiles: options.distanceMiles || 0,
    bufferMiles: options.bufferMiles || 0,
    status: "NO",
    features: [],
    truncated: false
  };
  try {
    var query = queryLayerAgainstProject(layer, project, {
      where: options.where,
      distanceMiles: result.distanceMiles
    }, execContext);
    result.features = query.features;
    result.truncated = query.truncated;
    result.status = query.features.length ? "YES" : "NO";
    result.displayName = screeningLabel(result);
  } catch (error) {
    result.status = "ERROR";
    result.error = error.message || String(error);
    result.source = getLayerSourceLocation(layer);
    result.expectedLocation = describeExpectedLayerLocation(layer);
    Logger.log("Screening layer unavailable: " + layer.name + " (expected at " +
      result.expectedLocation + "): " + result.error);
  }
  return result;
}



function summarizeProject(project, results) {
  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  var sumX = 0, sumY = 0;
  var featureCount = project.features.length;
  for (var i = 0; i < featureCount; i++) {
    var geometry = project.features[i].geometry;
    var fb = getGeoJsonGeometryBbox_(geometry);
    if (fb) {
      if (fb[0] < minX) minX = fb[0];
      if (fb[1] < minY) minY = fb[1];
      if (fb[2] > maxX) maxX = fb[2];
      if (fb[3] > maxY) maxY = fb[3];
    }
    var center = geometryCentroid(geometry);
    sumX += center[0];
    sumY += center[1];
  }
  if (!isFinite(minX)) throw new Error("The project boundary contains no coordinate positions.");

  var counties = getResultPropertyValues(findResultByName(results, "County"), "county_name");
  var wvdohDistricts = [];
  counties.forEach(function(county) {
    var district = NEPA_DOHDISTRICTS[titleCase(county)];
    if (district && wvdohDistricts.indexOf(district) === -1) wvdohDistricts.push(district);
  });
  wvdohDistricts.sort(function(a, b) { return a - b; });

  var quarterQuadResult = findResultByName(results, "Quarter Quad");
  var quadrangles = getResultPropertyValues(quarterQuadResult, "quad_name");
  if (!quadrangles.length) {
    quadrangles = getResultPropertyValues(quarterQuadResult, "CELL_NAME");
  }
  var usaceDistricts = getResultPropertyValues(
    findResultByName(results, "USACE_Districts"),
    "district"
  );
  return {
    center: [sumX / featureCount, sumY / featureCount],
    bbox: [minX, minY, maxX, maxY],
    countyNames: counties.map(titleCase),
    wvdohDistrictNames: wvdohDistricts.map(function(number) { return "District " + number; }),
    quadrangles: quadrangles,
    usaceDistrictNames: usaceDistricts,
    projectFeatureCount: featureCount
  };
}

function geometryCentroid(geometry) {
  return geometryCentroidData(geometry).center;
}

function geometryCentroidData(geometry) {
  if (!geometry) throw new Error("Cannot find a centroid for a geometry-less feature.");
  if (geometry.type === "GeometryCollection") {
    var componentCentroids = geometry.geometries.map(geometryCentroidData);
    var highestDimension = Math.max.apply(null, componentCentroids.map(function(item) { return item.dimension; }));
    return weightedCentroid(componentCentroids.filter(function(item) { return item.dimension === highestDimension; }));
  }
  if (geometry.type === "Point") return { center: geometry.coordinates.slice(0, 2), weight: 1, dimension: 0 };
  if (geometry.type === "MultiPoint") {
    return { center: averagePositions(geometry.coordinates), weight: geometry.coordinates.length, dimension: 0 };
  }
  if (geometry.type === "LineString") return lineCentroidData(geometry.coordinates);
  if (geometry.type === "MultiLineString") {
    return weightedCentroid(geometry.coordinates.map(lineCentroidData));
  }
  if (geometry.type === "Polygon") return polygonCentroidData(geometry.coordinates);
  if (geometry.type === "MultiPolygon") {
    return weightedCentroid(geometry.coordinates.map(polygonCentroidData));
  }
  throw new Error("Cannot calculate a centroid for geometry type " + geometry.type + ".");
}

function polygonCentroidData(rings) {
  var weightedX = 0, weightedY = 0, totalArea = 0;
  for (var r = 0; r < rings.length; r++) {
    var ring = rings[r];
    var area2 = 0, centroidX6 = 0, centroidY6 = 0;
    for (var i = 0; i < ring.length; i++) {
      var current = ring[i];
      var next = ring[(i + 1) % ring.length];
      var cross = current[0] * next[1] - next[0] * current[1];
      area2 += cross;
      centroidX6 += (current[0] + next[0]) * cross;
      centroidY6 += (current[1] + next[1]) * cross;
    }
    if (Math.abs(area2) < 1e-12) continue;
    var ringArea = Math.abs(area2 / 2);
    var direction = r === 0 ? 1 : -1;
    weightedX += (centroidX6 / (3 * area2)) * ringArea * direction;
    weightedY += (centroidY6 / (3 * area2)) * ringArea * direction;
    totalArea += ringArea * direction;
  }
  if (Math.abs(totalArea) < 1e-12) {
    return { center: averagePositions(rings.reduce(function(all, ring) { return all.concat(ring); }, [])), weight: 1, dimension: 2 };
  }
  return { center: [weightedX / totalArea, weightedY / totalArea], weight: Math.abs(totalArea), dimension: 2 };
}

function lineCentroidData(coordinates) {
  var weightedX = 0, weightedY = 0, totalLength = 0;
  for (var i = 0; i < coordinates.length - 1; i++) {
    var first = coordinates[i], second = coordinates[i + 1];
    var length = Math.sqrt(Math.pow(second[0] - first[0], 2) + Math.pow(second[1] - first[1], 2));
    weightedX += ((first[0] + second[0]) / 2) * length;
    weightedY += ((first[1] + second[1]) / 2) * length;
    totalLength += length;
  }
  return {
    center: totalLength ? [weightedX / totalLength, weightedY / totalLength] : averagePositions(coordinates),
    weight: totalLength || 1,
    dimension: 1
  };
}

function weightedCentroid(centroids) {
  if (!centroids.length) throw new Error("Cannot find a centroid for an empty geometry.");
  var weightedX = 0, weightedY = 0, totalWeight = 0;
  centroids.forEach(function(item) {
    weightedX += item.center[0] * item.weight;
    weightedY += item.center[1] * item.weight;
    totalWeight += item.weight;
  });
  return {
    center: [weightedX / totalWeight, weightedY / totalWeight],
    weight: totalWeight,
    dimension: centroids[0].dimension
  };
}

function averagePositions(positions) {
  if (!positions.length) throw new Error("Cannot find a centroid for an empty geometry.");
  var x = 0, y = 0;
  positions.forEach(function(position) { x += position[0]; y += position[1]; });
  return [x / positions.length, y / positions.length];
}

function collectGeometryPositions(geometry, output) {
  if (!geometry) return;
  if (geometry.type === "GeometryCollection") {
    geometry.geometries.forEach(function(item) { collectGeometryPositions(item, output); });
    return;
  }
  collectNestedCoordinates(geometry.coordinates, output);
}

function collectNestedCoordinates(coordinates, output) {
  if (!Array.isArray(coordinates)) return;
  if (coordinates.length >= 2 && typeof coordinates[0] === "number" && typeof coordinates[1] === "number") {
    output.push([coordinates[0], coordinates[1]]);
    return;
  }
  coordinates.forEach(function(item) { collectNestedCoordinates(item, output); });
}

function findResultByName(results, name) {
  for (var i = 0; i < results.length; i++) if (results[i].name === name) return results[i];
  return null;
}

function getResultPropertyValues(result, fieldName) {
  if (!result || result.status !== "YES") return [];
  var values = [];
  result.features.forEach(function(feature) {
    var value = propertyValue(feature.properties, fieldName);
    if (value !== null && value !== undefined && String(value).trim() &&
        values.indexOf(String(value).trim()) === -1) values.push(String(value).trim());
  });
  return values;
}

function propertyValue(properties, name) {
  if (!properties) return null;
  if (Object.prototype.hasOwnProperty.call(properties, name)) return properties[name];
  var lowerName = name.toLowerCase();
  for (var key in properties) {
    if (Object.prototype.hasOwnProperty.call(properties, key) &&
        key.toLowerCase() === lowerName) {
      return properties[key];
    }
  }
  return null;
}

function screeningLabel(result) {
  var label = result.name;
  if (result.distanceMiles) label += " (within " + result.distanceMiles + " miles)";
  if (result.bufferMiles) label += " (within " + result.bufferMiles + " mile buffer)";
  return label;
}

function titleCase(value) {
  return String(value || "").toLowerCase().replace(/\b([a-z])/g, function(match) { return match.toUpperCase(); });
}

function parseSection408MurMetadataResponse_(normalizedUrl, response) {
  var statusCode = typeof response.getResponseCode === "function"
    ? response.getResponseCode()
    : 200;
  if (statusCode < 200 || statusCode >= 300) {
    throw new Error("MUR service metadata returned HTTP " + statusCode);
  }
  var metadata = parseArcGisJsonResponse_(response);
  if (metadata && metadata.error) {
    throw new Error(metadata.error.message || JSON.stringify(metadata.error));
  }
  if (!metadata || !Array.isArray(metadata.layers) || !metadata.layers.length) {
    throw new Error("MUR service returned no layer metadata.");
  }
  for (var i = 0; i < metadata.layers.length; i++) {
    var layer = metadata.layers[i];
    if (!Number.isInteger(layer.id) || layer.id < 0 || !layer.name) {
      throw new Error("MUR service returned invalid layer metadata.");
    }
  }
  return metadata;
}

function fetchSection408MurMetadata_(serviceUrl) {
  var normalized = normalizeArcGisLayerUrl(serviceUrl || "");
  if (!normalized) {
    throw new Error("MUR service URL is not configured.");
  }
  if (Object.prototype.hasOwnProperty.call(NEPA_SECTION408_MUR_METADATA_CACHE, normalized)) {
    return NEPA_SECTION408_MUR_METADATA_CACHE[normalized];
  }
  var response = fetchArcGisRestResponse(normalized, { f: "json" }, "json");
  var metadata = parseSection408MurMetadataResponse_(normalized, response);
  NEPA_SECTION408_MUR_METADATA_CACHE[normalized] = metadata;
  return metadata;
}

var NEPA_DEFAULT_FETCH_ARCGIS_REST_FN_ = fetchArcGisRestResponse;
var NEPA_DEFAULT_MUR_META_FN_ = fetchSection408MurMetadata_;
var NEPA_DEFAULT_SECTION408_FN_ = runSection408Screening_;