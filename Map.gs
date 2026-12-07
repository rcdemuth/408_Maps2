var NEPA_MAP_GLYPH_TEMPLATE_ALT_TEXT = "Off_Screen_0_Padding";
var NEPA_MAP_LEGEND_GLYPH_TEMPLATE_ALT_TEXT = "Legend_Box_No_Padding_DO_NOT_RESIZE";
var NEPA_MAP_EMOJI_FONT_FAMILY = "Noto Emoji";
var NEPA_MAP_TURTLE_FONT_FAMILY = NEPA_MAP_EMOJI_FONT_FAMILY;
var NEPA_MAP_MAX_POINT_SYMBOL_SIZE_PT = 9;
var NEPA_MAP_MAX_GLYPH_SIZE_PT = 12;
var NEPA_METERS_PER_MILE = 1609.344;
var NEPA_MAP_FOOTER_LOGO_URL = "https://gis.transportation.wv.gov/files/Logos/WVDOH.png";
var NEPA_COUNTY_INSET_SERVICE_URL = "https://gis.transportation.wv.gov/arcgis/rest/services/Boundaries/MapServer";
var NEPA_SLIDE_GLYPH_TEMPLATE_CACHE = typeof WeakMap === "function" ? new WeakMap() : null;
var NEPA_MAP_ALWAYS_LEGEND_LAYERS = [];
var NEPA_MAP_LAYER_SYMBOLOGY = (NEPA_LAYER_REGISTRY && NEPA_LAYER_REGISTRY.mapSymbology) || {};

function trashTempDriveFile_(file) {
  if (!file) return;
  try {
    if (typeof file.setTrashed === "function") {
      file.setTrashed(true);
      return;
    }
    var fileId = typeof file.getId === "function" ? file.getId() : "";
    if (fileId && typeof DriveApp !== "undefined" && DriveApp &&
        typeof DriveApp.getFileById === "function") {
      var driveFile = DriveApp.getFileById(fileId);
      if (driveFile && typeof driveFile.setTrashed === "function") {
        driveFile.setTrashed(true);
      }
    }
  } catch (trashError) {
    Logger.log("Could not trash temporary map file: " +
      (trashError && trashError.message ? trashError.message : String(trashError)));
  }
}

function createMapLayerFailureError_(layer, error) {
  var cause = error && error.message ? error.message : String(error);
  var label = layer && (layer.displayName || layer.mapLabel || layer.name)
    ? String(layer.displayName || layer.mapLabel || layer.name)
    : "Map layer";
  var expectedLocation = typeof describeExpectedLayerLocation === "function"
    ? describeExpectedLayerLocation(layer)
    : getLayerSourceLocation(layer);
  if (error && error.layerName && String(cause).indexOf("Map layer \"") === 0) {
    return error;
  }
  var err = new Error("Map layer \"" + label + "\" failed (" + expectedLocation + "): " + cause);
  err.layerName = label;
  err.expectedLocation = expectedLocation;
  err.cause = cause;
  return err;
}

function insertOverlayTilesToSlide_(slide, tiles, vectorBatch) {
  if (!Array.isArray(tiles) || !tiles.length) return slide;
  var activeBatch = vectorBatch || getActiveMapVectorBatch_(slide);
  if (activeBatch) {
    slide = flushMapVectorBatch_(activeBatch) || slide;
  }
  for (var t = 0; t < tiles.length; t++) {
    var tile = tiles[t];
    if (!tile || !tile.blob) continue;
    slide.insertImage(tile.blob)
      .setLeft(pageContentX(tile.left))
      .setTop(pageContentY(tile.top))
      .setWidth(tile.width)
      .setHeight(tile.height);
    if (activeBatch) activeBatch.hasPendingSlidesAppWrites = true;
  }
  return slide;
}

function drawSmallFeatureIndicator_(slide, centerPt, boundsWidth, boundsHeight, color, outlineColor) {
  if (!centerPt || !isFinite(centerPt.x) || !isFinite(centerPt.y)) return false;
  var cx = Math.max(0, Math.min(boundsWidth, centerPt.x));
  var cy = Math.max(0, Math.min(boundsHeight, centerPt.y));
  return drawMapMarker(slide, { x: cx, y: cy }, {
    shape: "DIAMOND",
    color: color || "#FF00FF",
    outlineColor: outlineColor || "#FFFFFF",
    outlineWidth: 1,
    size: 7,
    fillAlpha: 220,
    anchorX: 0.5,
    anchorY: 0.5
  }, 7, boundsWidth, boundsHeight);
}

function parseMapServerLayer(source) {
  var normalized = normalizeArcGisLayerUrl(source);
  var match = normalized.match(/^(.*\/MapServer)(?:\/(\d+))?$/i);
  return match ? { serviceUrl: match[1], layerId: match[2] === undefined ? null : Number(match[2]) } : null;
}

function createMapLegendEntry(layer, features, fallbackColor, mapServerLayer, warnings) {
  var layerSymbology = mapLayerSymbology(layer);
  if (layerSymbology) {
    var feature = features && features.length ? features[0] : null;
    var featureSymbology = mapStyleForFeature(layer, feature);
    var geometryType = feature ? firstMapFeatureGeometryType([feature]) : "";
    return {
      label: mapLegendLabel(layer, layerSymbology),
      symbol: mapLegendSymbolForStyle(featureSymbology, geometryType, fallbackColor)
    };
  }
  var geometryType = firstMapFeatureGeometryType(features);
  var arcGisSymbol = null;
  if (mapServerLayer && mapServerLayer.layerId !== null) {
    try {
      var layerInfo = fetchArcGisMapLayerInfo(layer.source, layer.districtHint || layer.district);
      geometryType = geometryType || geometryTypeFromArcGis(layerInfo.geometryType);
      arcGisSymbol = primaryArcGisRendererSymbol(layerInfo.drawingInfo && layerInfo.drawingInfo.renderer);
    } catch (error) {
      var message = "Could not read ArcGIS symbology for the legend; using a geometry-based symbol. " +
        (error.message || String(error));
      var warning = mapWarning(layer, message);
      warnings.push(warning);
      Logger.log("Map legend symbology unavailable for " + layer.name + " (expected at " +
        warning.expectedLocation + "): " + message);
    }
  }
  return {
    label: layer.mapLabel || layer.name,
    symbol: mapLegendSymbolForGeometry(geometryType, fallbackColor, arcGisSymbol)
  };
}

function mapLayerSymbology(layer) {
  var symbologyMap = (NEPA_LAYER_REGISTRY && NEPA_LAYER_REGISTRY.mapSymbology) || {};
  return symbologyMap[String(layer && layer.name || "")] || null;
}

function mapLegendLabel(layer, symbology) {
  return layer.mapLabel || symbology && symbology.label || layer.name;
}

function mapStyleForFeature(layer, feature) {
  var symbology = mapLayerSymbology(layer);
  if (!symbology) return null;
  if (layer.sourceType === "DRIVE_GEOTIFF" && symbology.polygon) {
    var rasterStyle = layer.rasterStyle || {};
    var opacity = Number(rasterStyle.opacity);
    return {
      polygon: {
        fillColor: rasterStyle.color || symbology.polygon.fillColor,
        fillStyle: "esriSFSSolid",
        fillAlpha: symbology.polygon.markerFill ? 0 : isFinite(opacity)
          ? Math.max(0, Math.min(255, Math.round(opacity * 255)))
          : symbology.polygon.fillAlpha,
        outlineColor: rasterStyle.color || symbology.polygon.outlineColor,
        outlineWidth: symbology.polygon.outlineWidth || 0.8,
        drawOutline: symbology.polygon.drawOutline,
        legendOutline: symbology.polygon.legendOutline,
        markerFill: symbology.polygon.markerFill
      }
    };
  }
  if (!feature || !symbology.field || !symbology.classes) {
    return symbology.defaultStyle || symbology;
  }
  var properties = feature.properties || feature.attributes || {};
  var value = "";
  var fieldName = symbology.field.toLowerCase();
  Object.keys(properties).some(function(key) {
    if (key.toLowerCase() !== fieldName) return false;
    value = String(properties[key]);
    return true;
  });
  for (var i = 0; i < symbology.classes.length; i++) {
    var styleClass = symbology.classes[i];
    if (styleClass.values.some(function(classValue) {
      return String(classValue).toLowerCase() === value.toLowerCase();
    })) return styleClass.style;
  }
  return symbology.defaultStyle || symbology;
}

function mapLegendSymbolForStyle(style, geometryType, fallbackColor) {
  style = style || {};
  if (style.legendImage && style.legendImage.imageData) {
    return {
      kind: "image",
      imageData: style.legendImage.imageData,
      contentType: style.legendImage.contentType || "image/png",
      width: style.legendImage.width || 10,
      height: style.legendImage.height || 10
    };
  }
  var geometry = String(geometryType || "").toLowerCase();
  if (style.polygon && style.polygon.dotPattern) {
    return {
      kind: "polygon-dot",
      color: style.polygon.dotPattern.color || style.polygon.fillColor || fallbackColor,
      outlineColor: style.polygon.outlineColor || style.polygon.fillColor || fallbackColor,
      weight: style.polygon.outlineWidth || 0.8
    };
  }
  var markerFill = style.markerFill ||
    style.polygon && style.polygon.markerFill;
  if (markerFill) {
    var polygon = style.polygon || {};
    return {
      kind: "marker-fill",
      markerFill: markerFill,
      polygonOutline: polygon.legendOutline ? {
        color: polygon.outlineColor || markerFill.outlineColor || markerFill.color || fallbackColor,
        width: polygon.outlineWidth || 0.8
      } : null
    };
  }
  if (geometry.indexOf("point") !== -1 && style.point) {
    if (style.point.glyph) {
      return {
        kind: "glyph-point",
        glyph: style.point.glyph,
        fontFamily: style.point.fontFamily,
        color: style.point.color,
        bold: style.point.bold,
        rotation: style.point.rotation,
        size: style.point.size || 9
      };
    }
    return {
      kind: "point",
      color: style.point.color,
      outlineColor: style.point.outlineColor,
      weight: style.point.outlineWidth || 0.75,
      size: style.point.size || 8,
      width: style.point.width,
      height: style.point.height,
      fillAlpha: style.point.fillAlpha,
      shape: style.point.shape,
      rotation: style.point.rotation,
      anchorX: style.point.anchorX,
      anchorY: style.point.anchorY
    };
  }
  if ((geometry.indexOf("line") !== -1 || geometry.indexOf("curve") !== -1) && style.line) {
    if (style.line.glyph) {
      return {
        kind: "glyph-line",
        glyph: style.line.glyph,
        fontFamily: style.line.fontFamily,
        color: style.line.color,
        bold: style.line.bold,
        size: style.line.glyphSize || 10
      };
    }
    return {
      kind: style.line.dotSize ? "dot-line" : "line",
      color: style.line.color,
      weight: style.line.width || 1,
      dashStyle: style.line.dashStyle,
      dotSize: style.line.dotSize,
      dotOffsets: style.line.legendDotOffsets
    };
  }
  if (!geometry && style.point) {
    if (style.point.glyph) {
      return {
        kind: "glyph-point",
        glyph: style.point.glyph,
        fontFamily: style.point.fontFamily,
        color: style.point.color,
        bold: style.point.bold,
        rotation: style.point.rotation,
        size: style.point.size || 9
      };
    }
    return {
      kind: "point",
      color: style.point.color,
      outlineColor: style.point.outlineColor,
      weight: style.point.outlineWidth || 0.75,
      size: style.point.size || 8,
      width: style.point.width,
      height: style.point.height,
      fillAlpha: style.point.fillAlpha,
      shape: style.point.shape,
      rotation: style.point.rotation,
      anchorX: style.point.anchorX,
      anchorY: style.point.anchorY
    };
  }
  if (style.polygon) {
    var polygon = style.polygon;
    var hasFill = polygon.fillColor && polygon.fillStyle !== "esriSFSNull" &&
      polygon.fillAlpha !== 0;
    return {
      kind: hasFill && polygon.fillStyle && polygon.fillStyle !== "esriSFSSolid"
        ? "polygon-hatch" : hasFill ? "polygon-filled" : "polygon-outline",
      color: hasFill ? polygon.fillColor : polygon.outlineColor || fallbackColor,
      fillStyle: polygon.fillStyle,
      fillAlpha: polygon.fillAlpha,
      outlineColor: polygon.outlineColor || polygon.fillColor || fallbackColor,
      weight: polygon.outlineWidth || 1,
      dashStyle: polygon.dashStyle
    };
  }
  if (style.line) {
    return {
      kind: style.line.dotSize ? "dot-line" : "line",
      color: style.line.color,
      weight: style.line.width || 1,
      dashStyle: style.line.dashStyle,
      dotSize: style.line.dotSize,
      dotOffsets: style.line.legendDotOffsets
    };
  }
  if (style.point) {
    return {
      kind: "point",
      color: style.point.color,
      outlineColor: style.point.outlineColor,
      weight: style.point.outlineWidth || 0.75,
      size: style.point.size || 8,
      width: style.point.width,
      height: style.point.height,
      fillAlpha: style.point.fillAlpha,
      shape: style.point.shape,
      rotation: style.point.rotation,
      anchorX: style.point.anchorX,
      anchorY: style.point.anchorY
    };
  }
  return mapLegendSymbolForGeometry(geometryType, fallbackColor, null);
}

function mapDynamicLayersForConfiguredLayers(layers, onlyLayerId) {
  var dynamicLayers = [];
  layers.forEach(function(layer) {
    var parsed = parseMapServerLayer(layer.source);
    var layerId = onlyLayerId === undefined ? layer.mapServiceLayerId :
      onlyLayerId;
    if (layerId === null || layerId === undefined) {
      if (!parsed || parsed.layerId === null) return;
      layerId = parsed.layerId;
    }
    var symbology = mapLayerSymbology(layer);
    if (!symbology || layer.mapServiceDefaultRenderer || isNativeMapVectorLayer(layer)) return;
    var drawingInfo = {
      renderer: mapArcGisRendererForSymbology(symbology)
    };
    if (symbology.showLabels === false) {
      drawingInfo.showLabels = false;
    }
    dynamicLayers.push({
      id: layerId,
      source: { type: "mapLayer", mapLayerId: layerId },
      drawingInfo: drawingInfo
    });
  });
  return dynamicLayers;
}

function mapArcGisRendererForSymbology(symbology) {
  if (symbology.field && symbology.classes) {
    var uniqueValueInfos = [];
    symbology.classes.forEach(function(styleClass) {
      styleClass.values.forEach(function(value) {
        uniqueValueInfos.push({
          value: value,
          label: styleClass.label || value,
          symbol: mapArcGisSymbolForStyle(styleClass.style)
        });
      });
    });
    return {
      type: "uniqueValue",
      field1: symbology.field,
      uniqueValueInfos: uniqueValueInfos,
      defaultLabel: "Other",
      defaultSymbol: mapArcGisSymbolForStyle(symbology.defaultStyle || symbology)
    };
  }
  return { type: "simple", symbol: mapArcGisSymbolForStyle(symbology) };
}

function mapArcGisSymbolForStyle(style) {
  if (style && style.esriSymbol) {
    return style.esriSymbol;
  }
  if (style && style.polygon) {
    var polygon = style.polygon;
    if (polygon.esriSymbol) {
      return polygon.esriSymbol;
    }
    var fillStyle = polygon.fillStyle || "esriSFSSolid";
    var hasOutline = polygon.drawOutline !== false &&
      (polygon.outlineWidth === undefined || polygon.outlineWidth > 0);
    var outlineDashStyle = polygon.dashStyle === "DOT"
      ? "esriSLSDot"
      : polygon.dashStyle === "DASH"
        ? "esriSLSDash"
        : "esriSLSSolid";
    return {
      type: "esriSFS",
      style: fillStyle,
      color: mapRgbaColor(polygon.fillColor || polygon.outlineColor || "#000000",
        polygon.fillAlpha === undefined ? 0 : polygon.fillAlpha),
      outline: hasOutline
        ? {
          type: "esriSLS",
          style: outlineDashStyle,
          color: mapRgbaColor(polygon.outlineColor || polygon.fillColor || "#000000", 255),
          width: polygon.outlineWidth || 1
        }
        : {
          type: "esriSLS",
          style: "esriSLSNull",
          color: [0, 0, 0, 0],
          width: 0
        }
    };
  }
  if (style.line) {
    var lineDashStyle = style.line.dashStyle === "DOT"
      ? "esriSLSDot"
      : style.line.dashStyle === "DASH"
        ? "esriSLSDash"
        : "esriSLSSolid";
    return {
      type: "esriSLS",
      style: lineDashStyle,
      color: mapRgbaColor(style.line.color, 255),
      width: style.line.width || 1
    };
  }
  var point = style.point || { color: "#000000", outlineColor: "#FFFFFF", size: 8 };
  var arcGisMarkerStyles = {
    TRIANGLE: "esriSMSTriangle",
    DIAMOND: "esriSMSDiamond",
    SQUARE: "esriSMSSquare",
    CIRCLE: "esriSMSCircle"
  };
  return {
    type: "esriSMS",
    style: arcGisMarkerStyles[point.shape] || "esriSMSCircle",
    color: mapRgbaColor(point.color, 255),
    size: point.size || 8,
    outline: {
      type: "esriSLS",
      style: "esriSLSSolid",
      color: mapRgbaColor(point.outlineColor || "#FFFFFF", 255),
      width: point.outlineWidth || 0.75
    }
  };
}

function mapRgbaColor(color, alpha) {
  var hex = String(color || "#000000").replace("#", "");
  if (hex.length !== 6) hex = "000000";
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
    Math.max(0, Math.min(255, Number(alpha)))
  ];
}

function firstMapFeatureGeometryType(features) {
  for (var i = 0; features && i < features.length; i++) {
    var geometry = features[i] && features[i].geometry;
    if (!geometry) continue;
    if (geometry.type === "GeometryCollection") {
      var nested = firstMapFeatureGeometryType(geometry.geometries.map(function(item) {
        return { geometry: item };
      }));
      if (nested) return nested;
    } else {
      return geometry.type;
    }
  }
  return "";
}

function fetchArcGisMapLayerInfo(layerUrl, districtHint) {
  var response = fetchArcGisRestResponse(
    normalizeArcGisLayerUrl(layerUrl), { f: "json" }, "json", null, null, districtHint
  );
  var code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error("ArcGIS layer metadata returned HTTP " + code);
  }
  var info = typeof parseArcGisJsonResponse_ === "function"
    ? parseArcGisJsonResponse_(response)
    : JSON.parse(response.getContentText());
  if (info.error) {
    throw new Error(info.error.message || JSON.stringify(info.error));
  }
  return info;
}

function primaryArcGisRendererSymbol(renderer) {
  if (!renderer) return null;
  if (renderer.symbol) return renderer.symbol;
  if (renderer.defaultSymbol) return renderer.defaultSymbol;
  if (renderer.uniqueValueInfos && renderer.uniqueValueInfos.length) {
    return renderer.uniqueValueInfos[0].symbol || null;
  }
  if (renderer.classBreakInfos && renderer.classBreakInfos.length) {
    return renderer.classBreakInfos[0].symbol || null;
  }
  return null;
}

function geometryTypeFromArcGis(geometryType) {
  if (geometryType === "esriGeometryPolygon") return "Polygon";
  if (geometryType === "esriGeometryPolyline") return "LineString";
  if (geometryType === "esriGeometryPoint" || geometryType === "esriGeometryMultipoint") return "Point";
  return "";
}

function mapLegendSymbolForGeometry(geometryType, fallbackColor, arcGisSymbol, defaultWeight) {
  var geometry = String(geometryType || "").toLowerCase();
  var symbolType = arcGisSymbol && arcGisSymbol.type || "";
  var weight = defaultWeight || 1;
  if (geometry.indexOf("polygon") !== -1) {
    var outline = arcGisSymbol && arcGisSymbol.outline;
    var isFilled = symbolType === "esriSFS" &&
      arcGisSymbol.style === "esriSFSSolid" &&
      arcGisColorIsVisible(arcGisSymbol.color);
    return {
      kind: isFilled ? "polygon-filled" : "polygon-outline",
      color: isFilled ? arcGisColorToHex(arcGisSymbol.color, fallbackColor) :
        arcGisColorToHex(outline && outline.color, fallbackColor),
      outlineColor: arcGisColorToHex(outline && outline.color, fallbackColor),
      weight: boundedLegendWeight(outline && outline.width, weight)
    };
  }
  if (geometry.indexOf("line") !== -1 || geometry.indexOf("curve") !== -1) {
    return {
      kind: "line",
      color: arcGisColorToHex(arcGisSymbol && arcGisSymbol.color, fallbackColor),
      weight: boundedLegendWeight(arcGisSymbol && arcGisSymbol.width, weight)
    };
  }
  if (geometry.indexOf("point") !== -1) {
    return {
      kind: "point",
      color: arcGisColorToHex(arcGisSymbol && arcGisSymbol.color, fallbackColor),
      outlineColor: arcGisColorToHex(arcGisSymbol && arcGisSymbol.outline &&
        arcGisSymbol.outline.color, "#FFFFFF"),
      weight: boundedLegendWeight(arcGisSymbol && arcGisSymbol.outline &&
        arcGisSymbol.outline.width, 0.5)
    };
  }
  return { kind: "line", color: fallbackColor, weight: weight };
}

function arcGisColorIsVisible(color) {
  return Array.isArray(color) && (color.length < 4 || color[3] > 0);
}

function arcGisColorToHex(color, fallbackColor) {
  if (!Array.isArray(color) || color.length < 3) return fallbackColor;
  return "#" + color.slice(0, 3).map(function(channel) {
    var hex = Math.max(0, Math.min(255, Number(channel) || 0)).toString(16);
    return hex.length < 2 ? "0" + hex : hex;
  }).join("").toUpperCase();
}

function boundedLegendWeight(weight, fallbackWeight) {
  var numericWeight = Number(weight);
  if (!isFinite(numericWeight) || numericWeight <= 0) return fallbackWeight;
  return numericWeight;
}

function computeArcGisExportDpiForMinScale_(bbox, exportWidth, exportHeight, baseDpi, minScale) {
  var limit = Number(minScale);
  if (!isFinite(limit) || limit <= 0 || !Array.isArray(bbox) || bbox.length < 4) {
    return String(baseDpi);
  }
  var lonMin = Number(bbox[0]);
  var latMin = Number(bbox[1]);
  var lonMax = Number(bbox[2]);
  var latMax = Number(bbox[3]);
  if (!isFinite(lonMin) || !isFinite(latMin) || !isFinite(lonMax) || !isFinite(latMax)) {
    return String(baseDpi);
  }
  var earthRadius = 6378137;
  var degToRad = Math.PI / 180;
  var mercY = function(lat) {
    var clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
    return earthRadius * Math.log(Math.tan(Math.PI / 4 + (clamped * degToRad) / 2));
  };
  var widthMeters = Math.abs(lonMax - lonMin) * degToRad * earthRadius;
  var heightMeters = Math.abs(mercY(latMax) - mercY(latMin));
  var metersPerPx = Math.max(widthMeters / exportWidth, heightMeters / exportHeight);
  if (!isFinite(metersPerPx) || metersPerPx <= 0) return String(baseDpi);
  var targetMaxScale = limit * 0.9;
  var estimatedScale = metersPerPx * (baseDpi / 0.0254);
  if (estimatedScale <= targetMaxScale) return String(baseDpi);
  var cappedDpi = Math.max(12, Math.floor((targetMaxScale * 0.0254) / metersPerPx));
  return String(Math.min(baseDpi, cappedDpi));
}

function createArcGisExportParams_(bbox, transparent, layerId, dynamicLayers, layersOverride, minScale) {
  var layout = typeof getNepaMapLayout === "function" ? getNepaMapLayout() : null;
  var mapWidth = layout && layout.width > 0 ? layout.width : 540;
  var mapHeight = layout && layout.height > 0 ? layout.height : 622.8;
  var exportScale = 2.5;
  var exportWidth = Math.max(1, Math.round(mapWidth * exportScale));
  var exportHeight = Math.max(1, Math.round(mapHeight * exportScale));
  var exportDpi = computeArcGisExportDpiForMinScale_(bbox, exportWidth, exportHeight, 180, minScale);
  var params = {
    bbox: Array.isArray(bbox) ? bbox.join(",") : String(bbox),
    bboxSR: "4326",
    imageSR: "3857",
    size: exportWidth + "," + exportHeight,
    format: "png32",
    dpi: exportDpi,
    transparent: transparent ? "true" : "false",
    f: "image"
  };
  if (layersOverride) params.layers = layersOverride;
  else if (layerId !== null && layerId !== undefined) params.layers = "show:" + layerId;
  if (dynamicLayers && dynamicLayers.length) params.dynamicLayers = JSON.stringify(dynamicLayers);
  return params;
}

function validateFetchedImageResponse_(response, label) {
  var code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    return label + " returned HTTP " + code + ": " + response.getContentText().slice(0, 300);
  }
  var blob = response.getBlob();
  var contentType = blob && typeof blob.getContentType === "function"
    ? (blob.getContentType() || "") : "";
  if (contentType.indexOf("image/") !== 0) {
    return label + " returned " + (contentType || "an unknown content type") +
      " instead of an image: " + response.getContentText().slice(0, 300);
  }
  return "";
}

function prefetchMapImageBatch_(specs) {
  var results = {};
  if (!Array.isArray(specs) || !specs.length ||
      typeof UrlFetchApp === "undefined" ||
      typeof UrlFetchApp.fetchAll !== "function") {
    return results;
  }

  var parallelSpecs = [];
  var serverSpecs = [];
  for (var sIdx = 0; sIdx < specs.length; sIdx++) {
    var candidateSpec = specs[sIdx];
    if (candidateSpec && candidateSpec.kind !== "imageGet" &&
        typeof isUsaceEnterpriseServerUrl_ === "function" &&
        isUsaceEnterpriseServerUrl_(candidateSpec.serviceUrl)) {
      serverSpecs.push(candidateSpec);
    } else {
      parallelSpecs.push(candidateSpec);
    }
  }

  if (parallelSpecs.length) {
    var initialRequests = parallelSpecs.map(function(spec) {
      if (spec.kind === "imageGet") {
        return {
          url: spec.url,
          method: "get",
          muteHttpExceptions: true
        };
      }
      return {
        url: normalizeArcGisLayerUrl(spec.serviceUrl) + "/export",
        method: "post",
        payload: spec.params,
        muteHttpExceptions: true
      };
    });

    var responses;
    try {
      responses = nepaUrlFetchAll_(initialRequests);
    } catch (error) {
      Logger.log("Map image prefetch batch failed: " + (error.message || String(error)));
      responses = null;
    }
    if (Array.isArray(responses) && responses.length === parallelSpecs.length) {
      var retrySpecs = [];
      var retryRequests = [];
      for (var i = 0; i < parallelSpecs.length; i++) {
        var spec = parallelSpecs[i];
        var response = responses[i];
        if (spec.kind === "imageGet") {
          var imgError = validateFetchedImageResponse_(response, "Image request");
          results[spec.key] = imgError ? { error: imgError } : { response: response };
          continue;
        }
        var exportUrl = normalizeArcGisLayerUrl(spec.serviceUrl) + "/export";
        var inspected = typeof inspectArcGisRestResponse_ === "function"
          ? inspectArcGisRestResponse_(response, "image")
          : { error: arcGisRestResponseError(response, "image") };
        var postError = inspected.error;
        if (!postError) {
          results[spec.key] = { response: response };
          continue;
        }
        if (typeof isNonFallbackHttpTransientFailure_ === "function" &&
            isNonFallbackHttpTransientFailure_(inspected)) {
          try {
            var backedOffResponse = fetchArcGisRestResponse(
              exportUrl, spec.params, "image", null, null, spec.districtHint
            );
            results[spec.key] = { response: backedOffResponse };
          } catch (transientErr) {
            results[spec.key] = { error: transientErr.message || String(transientErr) };
          }
          continue;
        }
        Logger.log("ArcGIS POST request failed for " + exportUrl + ": " +
          postError + "; retrying with GET.");
        var getUrl = exportUrl + (exportUrl.indexOf("?") === -1 ? "?" : "&") +
          encodeArcGisRestQuery(spec.params);
        retrySpecs.push({ spec: spec, exportUrl: exportUrl, getUrl: getUrl, postError: postError });
        retryRequests.push({
          url: getUrl,
          method: "get",
          muteHttpExceptions: true
        });
      }

      if (retryRequests.length) {
        try {
          var retryResponses = nepaUrlFetchAll_(retryRequests);
          if (Array.isArray(retryResponses) && retryResponses.length === retrySpecs.length) {
            for (var j = 0; j < retrySpecs.length; j++) {
              var item = retrySpecs[j];
              var retryResponse = retryResponses[j];
              var getError = arcGisRestResponseError(retryResponse, "image");
              if (!getError) {
                results[item.spec.key] = { response: retryResponse };
              } else {
                Logger.log("ArcGIS GET request failed for " + item.getUrl + ": " + getError);
                results[item.spec.key] = {
                  error: "ArcGIS REST request failed for " + item.exportUrl +
                    ". POST request failed: " + item.postError +
                    "; GET request failed: " + getError
                };
              }
            }
          }
        } catch (retryBatchError) {
          Logger.log("Map image GET retry batch failed: " +
            (retryBatchError.message || String(retryBatchError)));
        }
      }
    } else if (responses !== null) {
      Logger.log("Map image prefetch batch returned an unexpected response count.");
    }
  }

  if (serverSpecs.length) {
    if (typeof warmUsaceEnterpriseSession_ === "function") {
      warmUsaceEnterpriseSession_(false);
    }
    for (var sv = 0; sv < serverSpecs.length; sv++) {
      if (sv > 0 && typeof nepaSleep_ === "function") {
        nepaSleep_(typeof NEPA_USACE_SERVER_SEQ_DELAY_MS_ === "number" ? NEPA_USACE_SERVER_SEQ_DELAY_MS_ : 400);
      }
      var serverSpec = serverSpecs[sv];
      var serverExportUrl = normalizeArcGisLayerUrl(serverSpec.serviceUrl) + "/export";
      try {
        var serverResponse = typeof fetchUsaceEnterpriseServerResponse_ === "function"
          ? fetchUsaceEnterpriseServerResponse_(
            serverExportUrl, serverSpec.params, "image", null, null, serverSpec.districtHint
          )
          : fetchArcGisRestResponse(
            serverExportUrl, serverSpec.params, "image", null, null, serverSpec.districtHint
          );
        results[serverSpec.key] = { response: serverResponse };
      } catch (serverErr) {
        results[serverSpec.key] = { error: serverErr.message || String(serverErr) };
      }
    }
  }

  return results;
}

function insertArcGisMapImage(slide, serviceUrl, layerId, bbox, transparent, x, y, width, height, dynamicLayers, layersOverride, prefetchedResult, sendToBack, minScale, districtHint) {
  var response;
  if (prefetchedResult) {
    if (prefetchedResult.error) throw new Error(prefetchedResult.error);
    response = prefetchedResult.response;
  } else {
    var params = createArcGisExportParams_(bbox, transparent, layerId, dynamicLayers, layersOverride, minScale);
    response = fetchArcGisRestResponse(
      normalizeArcGisLayerUrl(serviceUrl) + "/export", params, "image", null, null, districtHint
    );
  }
  var code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error("ArcGIS map export returned HTTP " + code + ": " + response.getContentText().slice(0, 300));
  }
  var contentType = response.getBlob().getContentType() || "";
  if (contentType.indexOf("image/") !== 0) {
    throw new Error("ArcGIS map export returned " + contentType + " instead of an image: " + response.getContentText().slice(0, 300));
  }
  var activeBatch = getActiveMapVectorBatch_(slide);
  if (activeBatch) slide = flushMapVectorBatch_(activeBatch);
  var blob = response.getBlob();
  blob.setName("nepa-map-layer.png");
  var insertedImage = slide.insertImage(blob)
    .setLeft(pageContentX(x))
    .setTop(pageContentY(y))
    .setWidth(width)
    .setHeight(height);
  if (activeBatch) activeBatch.hasPendingSlidesAppWrites = true;
  if (sendToBack && typeof insertedImage.sendToBack === "function") {
    insertedImage.sendToBack();
  }
}

function getNepaMapLayout() {
  var width = NEPA_CONFIG.mapWidthPt;
  var height = NEPA_CONFIG.mapHeightPt;
  var scaleStripHeight = 0.2 * 72;
  var footerGap = 14.4;
  var footerHeight = 82.8;
  return {
    width: width,
    height: height,
    offsetX: NEPA_CONFIG.pageContentOffsetX,
    offsetY: NEPA_CONFIG.pageContentOffsetY,
    scaleStripHeight: scaleStripHeight,
    footerGap: footerGap,
    footerHeight: footerHeight,
    footerY: height + footerGap,
    outerHeight: height + footerGap + footerHeight,
    frameRatio: width / height
  };
}

function getMapProj4_() {
  if (typeof getNepaProj4Api === "function") return getNepaProj4Api();
  if (typeof proj4 !== "function" || typeof proj4.defs !== "function") {
    throw new Error("The z.proj4.gs library must expose the global proj4 API.");
  }
  if (!proj4.defs("EPSG:26917")) {
    proj4.defs("EPSG:26917",
      "+proj=utm +zone=17 +ellps=GRS80 +datum=NAD83 +units=m +no_defs +type=crs");
  }
  return proj4;
}

function measureGroundBboxMeters_(bbox) {
  var proj4Api = getMapProj4_();
  var centerX = (bbox[0] + bbox[2]) / 2;
  var centerY = (bbox[1] + bbox[3]) / 2;
  var west = proj4Api("EPSG:4326", "EPSG:26917", [bbox[0], centerY]);
  var east = proj4Api("EPSG:4326", "EPSG:26917", [bbox[2], centerY]);
  var south = proj4Api("EPSG:4326", "EPSG:26917", [centerX, bbox[1]]);
  var north = proj4Api("EPSG:4326", "EPSG:26917", [centerX, bbox[3]]);
  return {
    centerX: centerX,
    centerY: centerY,
    widthMeters: Math.max(0, Math.hypot(east[0] - west[0], east[1] - west[1])),
    heightMeters: Math.max(0, Math.hypot(north[0] - south[0], north[1] - south[1]))
  };
}

function fitMapExtentBbox(centerX, centerY, targetWidthMeters, widthPt, heightPt) {
  var layout = getNepaMapLayout();
  var mapWidth = widthPt || layout.width;
  var mapHeight = heightPt || layout.height;
  var frameRatio = mapWidth / mapHeight;
  var proj4Api = getMapProj4_();
  var deltaDeg = 0.05;
  var westSample = proj4Api("EPSG:4326", "EPSG:26917", [centerX - deltaDeg, centerY]);
  var eastSample = proj4Api("EPSG:4326", "EPSG:26917", [centerX + deltaDeg, centerY]);
  var utmSpan = Math.hypot(eastSample[0] - westSample[0], eastSample[1] - westSample[1]);
  var mercWest = proj4Api("EPSG:4326", "EPSG:3857", [centerX - deltaDeg, centerY]);
  var mercEast = proj4Api("EPSG:4326", "EPSG:3857", [centerX + deltaDeg, centerY]);
  var mercSpan = mercEast[0] - mercWest[0];
  var mercUnitsPerMeter = utmSpan > 0 ? mercSpan / utmSpan : 1;
  var centerMerc = proj4Api("EPSG:4326", "EPSG:3857", [centerX, centerY]);
  var halfWidthMerc = (targetWidthMeters / 2) * mercUnitsPerMeter;
  var halfHeightMerc = halfWidthMerc / frameRatio;
  var sw = proj4Api("EPSG:3857", "EPSG:4326", [
    centerMerc[0] - halfWidthMerc,
    centerMerc[1] - halfHeightMerc
  ]);
  var ne = proj4Api("EPSG:3857", "EPSG:4326", [
    centerMerc[0] + halfWidthMerc,
    centerMerc[1] + halfHeightMerc
  ]);
  return [sw[0], sw[1], ne[0], ne[1]];
}

function mapExtentForProject(projectBbox) {
  var layout = getNepaMapLayout();
  var measured = measureGroundBboxMeters_(projectBbox);
  var targetWidth = Math.max(
    measured.widthMeters * 1.5,
    measured.heightMeters * layout.frameRatio * 1.5,
    (layout.width / 72) * 0.0254 * 2000
  );
  return fitMapExtentBbox(
    measured.centerX, measured.centerY, targetWidth, layout.width, layout.height
  );
}

function mapExtentForRadiusMiles(targetBbox, radiusMiles, paddingFactor) {
  var layout = getNepaMapLayout();
  var radius = Number(radiusMiles) > 0 ? Number(radiusMiles) : 5;
  var padding = Number(paddingFactor) > 0 ? Number(paddingFactor) : 1.04;
  var measured = measureGroundBboxMeters_(targetBbox);
  var minimumSpanMeters = radius * 2 * NEPA_METERS_PER_MILE;
  var targetWidth = Math.max(
    minimumSpanMeters * padding,
    measured.widthMeters * padding,
    measured.heightMeters * layout.frameRatio * padding
  );
  return fitMapExtentBbox(
    measured.centerX, measured.centerY, targetWidth, layout.width, layout.height
  );
}

function drawGeoJsonGeometryCollection(slide, features, bbox, width, height, style, drawn) {
  features.forEach(function(feature) {
    if (feature.geometry) drawGeoJsonGeometry(slide, feature.geometry, bbox, width, height, style, drawn);
  });
}

function drawGeoJsonGeometry(slide, geometry, bbox, width, height, style, drawn) {
  if (!geometry) return;
  style = normalizeNativeMapStyle(style);
  if (geometry.type === "GeometryCollection") {
    geometry.geometries.forEach(function(item) { drawGeoJsonGeometry(slide, item, bbox, width, height, style, drawn); });
    return;
  }
  if (geometry.type === "Point") {
    var point = mapCoordinateToSlide(geometry.coordinates, bbox, width, height);
    var pointStyle = style.point || { color: "#666666", outlineColor: "#FFFFFF", size: 6 };
    if (pointStyle.glyph) {
      drawMapGlyph(slide, point, {
        glyph: pointStyle.glyph,
        fontFamily: pointStyle.fontFamily,
        color: pointStyle.color,
        bold: pointStyle.bold,
        rotation: pointStyle.rotation,
        glyphSize: pointStyle.glyphSize,
        size: pointStyle.size,
        boxWidth: pointStyle.boxWidth,
        boxHeight: pointStyle.boxHeight
      }, width, height);
      return;
    }
    var pointSize = Math.max(4, pointStyle.size || 6);
    drawMapMarker(slide, point, pointStyle, pointSize, width, height);
    return;
  }
  if (geometry.type === "MultiPoint") {
    geometry.coordinates.forEach(function(coordinate) {
      drawGeoJsonGeometry(slide, { type: "Point", coordinates: coordinate }, bbox, width, height, style, drawn);
    });
    return;
  }
  if (geometry.type === "LineString") {
    drawMapPath(slide, geometry.coordinates, false, bbox, width, height,
      style.line || { color: "#666666", width: 1 }, drawn);
  } else if (geometry.type === "MultiLineString") {
    geometry.coordinates.forEach(function(path) {
      drawMapPath(slide, path, false, bbox, width, height,
        style.line || { color: "#666666", width: 1 }, drawn);
    });
  } else if (geometry.type === "Polygon") {
    drawStyledMapPolygon(slide, geometry.coordinates, bbox, width, height,
      mapPolygonStyleForNativeStyle(style), drawn);
  } else if (geometry.type === "MultiPolygon") {
    geometry.coordinates.forEach(function(polygon) {
      drawStyledMapPolygon(slide, polygon, bbox, width, height,
        mapPolygonStyleForNativeStyle(style), drawn);
    });
  } else {
    throw new Error("Unsupported map geometry type: " + geometry.type);
  }
}

function mapPolygonStyleForNativeStyle(style) {
  var polygonStyle = style.polygon || {};
  if (!style.markerFill) return polygonStyle;
  var combinedStyle = {};
  Object.keys(polygonStyle).forEach(function(key) {
    combinedStyle[key] = polygonStyle[key];
  });
  combinedStyle.markerFill = style.markerFill;
  return combinedStyle;
}

function mapSlideShapeType(shapeName) {
  return SlidesApp.ShapeType[shapeName] || SlidesApp.ShapeType.ELLIPSE;
}

function normalizeNativeMapStyle(style) {
  if (typeof style === "string") {
    return {
      point: { color: style, outlineColor: "#FFFFFF", size: 6 },
      line: { color: style, width: 1 },
      polygon: { outlineColor: style, outlineWidth: 1 }
    };
  }
  return style || {};
}

function mapPolygonOutlineStyle(polygonStyle) {
  var style = {
    color: polygonStyle && (polygonStyle.outlineColor || polygonStyle.fillColor) || "#666666",
    width: polygonStyle && polygonStyle.outlineWidth || 1
  };
  if (polygonStyle && polygonStyle.dashStyle) {
    style.dashStyle = polygonStyle.dashStyle;
  }
  return style;
}

function isRasterizablePolygonStyle_(polygonStyle) {
  if (!polygonStyle) return false;
  var hasDot = !!polygonStyle.dotPattern;
  var fillStyle = polygonStyle.fillStyle || "esriSFSSolid";
  var fillAlpha = polygonStyle.fillAlpha === undefined ? 255 : polygonStyle.fillAlpha;
  var hasFill = !!(polygonStyle.fillColor) && fillStyle !== "esriSFSNull" && fillAlpha > 0;
  var hasSolidOutline = polygonStyle.drawOutline !== false &&
    !!(polygonStyle.outlineColor || polygonStyle.fillColor) &&
    !polygonStyle.dashStyle &&
    !polygonStyle.noSimplify;
  return hasDot || hasFill || hasSolidOutline;
}

function cloneStyleHandledByRasterOverlay_(style, polyStyle) {
  var normalized = normalizeNativeMapStyle(style);
  var cloned = {};
  Object.keys(normalized).forEach(function(key) {
    cloned[key] = normalized[key];
  });
  if (normalized.polygon) {
    var poly = {};
    Object.keys(normalized.polygon).forEach(function(key) {
      poly[key] = normalized.polygon[key];
    });
    poly.fillStyle = "esriSFSNull";
    poly.fillAlpha = 0;
    delete poly.dotPattern;
    if (!polyStyle.dashStyle && !polyStyle.noSimplify) {
      poly.drawOutline = false;
    }
    cloned.polygon = poly;
  }
  return cloned;
}

function appendRasterOverlayPolygonsFromGeometry_(geometry, polygonStyle, target) {
  if (!geometry || !polygonStyle) return;
  var alpha = polygonStyle.fillAlpha === undefined ? 255 : polygonStyle.fillAlpha;
  var includeOutline = polygonStyle.drawOutline !== false &&
    !polygonStyle.dashStyle && !polygonStyle.noSimplify;
  function buildSpec(rings) {
    return {
      rings: rings,
      color: polygonStyle.fillColor || null,
      fillColor: polygonStyle.fillColor || null,
      fillStyle: polygonStyle.fillStyle || "esriSFSSolid",
      alpha: alpha,
      hatchSpacing: polygonStyle.hatchSpacing,
      hatchWidth: polygonStyle.hatchWidth,
      dotPattern: polygonStyle.dotPattern || null,
      outlineColor: polygonStyle.outlineColor || polygonStyle.fillColor || null,
      outlineWidth: polygonStyle.outlineWidth !== undefined ? polygonStyle.outlineWidth : 1,
      drawOutline: includeOutline,
      dashStyle: polygonStyle.dashStyle || null
    };
  }
  if (geometry.type === "GeometryCollection" && Array.isArray(geometry.geometries)) {
    for (var i = 0; i < geometry.geometries.length; i++) {
      appendRasterOverlayPolygonsFromGeometry_(geometry.geometries[i], polygonStyle, target);
    }
    return;
  }
  if (geometry.type === "Polygon" && Array.isArray(geometry.coordinates)) {
    target.push(buildSpec(geometry.coordinates));
    return;
  }
  if (geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)) {
    for (var p = 0; p < geometry.coordinates.length; p++) {
      target.push(buildSpec(geometry.coordinates[p]));
    }
  }
}

function createMapPointOccupancyGrid_() {
  return { cells: {} };
}

function hasNearbyOccupiedMapPoint_(grid, x, y, minDistPt) {
  if (!grid || !(minDistPt > 0)) return false;
  var gx = Math.floor(x / minDistPt);
  var gy = Math.floor(y / minDistPt);
  var minDistSq = minDistPt * minDistPt;
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      var bucket = grid.cells[(gx + dx) + ":" + (gy + dy)];
      if (!bucket) continue;
      for (var i = 0; i < bucket.length; i++) {
        var pt = bucket[i];
        var ddx = pt.x - x;
        var ddy = pt.y - y;
        if (ddx * ddx + ddy * ddy < minDistSq) return true;
      }
    }
  }
  return false;
}

function recordOccupiedMapPoint_(grid, x, y, minDistPt) {
  if (!grid || !(minDistPt > 0)) return;
  var key = Math.floor(x / minDistPt) + ":" + Math.floor(y / minDistPt);
  if (!grid.cells[key]) grid.cells[key] = [];
  grid.cells[key].push({ x: x, y: y });
}

function drawMapVectorLayerFeatures_(slide, layer, features, bbox, width, height, drawn, vectorBatch, customStyleFn, renderOptions) {
  if (!features || !features.length) return slide;
  renderOptions = renderOptions || {};
  var rasterPolygons = [];
  var hasNonSolidPattern = false;
  var featureStyles = new Array(features.length);
  var resolveStyle = typeof customStyleFn === "function"
    ? customStyleFn
    : function(feat) { return mapStyleForFeature(layer, feat); };
  var canRasterizeOverlay = !renderOptions.skipRasterOverlay &&
    (typeof createPolygonOverlayTiles_ === "function" ||
      typeof createSolidPolygonOverlayFromPolygons_ === "function") &&
    typeof Utilities !== "undefined" && typeof Utilities.newBlob === "function" &&
    slide && typeof slide.insertImage === "function";

  for (var i = 0; i < features.length; i++) {
    var feature = features[i];
    var rawStyle = resolveStyle(feature);
    featureStyles[i] = rawStyle;
    if (!canRasterizeOverlay || !feature || !feature.geometry) continue;
    var polyStyle = mapPolygonStyleForNativeStyle(normalizeNativeMapStyle(rawStyle));
    if (isRasterizablePolygonStyle_(polyStyle)) {
      if (polyStyle.dotPattern || (polyStyle.fillStyle && polyStyle.fillStyle !== "esriSFSSolid" && polyStyle.fillStyle !== "esriSFSNull")) {
        hasNonSolidPattern = true;
      }
      appendRasterOverlayPolygonsFromGeometry_(feature.geometry, polyStyle, rasterPolygons);
    }
  }

  var overlayHandled = !!renderOptions.skipRasterOverlay;
  if (canRasterizeOverlay && rasterPolygons.length) {
    var imgName = hasNonSolidPattern ? "nepa-polygon-pattern.png" : "nepa-polygon-fill.png";
    var overlayResult = typeof createPolygonOverlayTiles_ === "function"
      ? createPolygonOverlayTiles_(rasterPolygons, bbox, width, height, imgName)
      : createSolidPolygonOverlayFromPolygons_(rasterPolygons, bbox, width, height, imgName);
    var tiles = overlayResult && overlayResult.tiles
      ? overlayResult.tiles
      : (overlayResult && overlayResult.blob ? [overlayResult] : []);
    if (tiles.length) {
      slide = insertOverlayTilesToSlide_(slide, tiles, vectorBatch);
      if (vectorBatch) vectorBatch.hasPendingSlidesAppWrites = true;
    }
    var smallPts = overlayResult && overlayResult.smallFeaturePoints || [];
    for (var sp = 0; sp < smallPts.length; sp++) {
      drawSmallFeatureIndicator_(
        slide, smallPts[sp], width, height, smallPts[sp].color, smallPts[sp].outlineColor
      );
    }
    overlayHandled = true;
  }

  var prevGlyphGrid = drawn ? drawn._glyphOccupancy : null;
  var prevDotGrid = drawn ? drawn._dotOccupancy : null;
  if (drawn) {
    drawn._glyphOccupancy = createMapPointOccupancyGrid_();
    drawn._dotOccupancy = createMapPointOccupancyGrid_();
  }
  try {
    for (var j = 0; j < features.length; j++) {
      var feat = features[j];
      var drawStyle = featureStyles[j];
      if (overlayHandled) {
        var featPolyStyle = mapPolygonStyleForNativeStyle(normalizeNativeMapStyle(drawStyle));
        if (isRasterizablePolygonStyle_(featPolyStyle)) {
          drawStyle = cloneStyleHandledByRasterOverlay_(drawStyle, featPolyStyle);
        }
      }
      drawGeoJsonGeometry(slide, feat.geometry, bbox, width, height, drawStyle, drawn);
    }
  } finally {
    if (drawn) {
      drawn._glyphOccupancy = prevGlyphGrid;
      drawn._dotOccupancy = prevDotGrid;
    }
  }
  return (vectorBatch && vectorBatch.slide) || slide;
}

function drawStyledMapPolygon(slide, rings, bbox, width, height, polygonStyle, drawn) {
  var canRasterize = (typeof createPolygonOverlayTiles_ === "function" ||
      typeof createSolidPolygonOverlayFromPolygons_ === "function") &&
    typeof Utilities !== "undefined" && typeof Utilities.newBlob === "function" &&
    slide && typeof slide.insertImage === "function";
  var usedRasterForFillOrOutline = false;

  if (canRasterize && isRasterizablePolygonStyle_(polygonStyle)) {
    var alpha = polygonStyle.fillAlpha === undefined ? 255 : polygonStyle.fillAlpha;
    var includeOutline = polygonStyle.drawOutline !== false &&
      !polygonStyle.dashStyle && !polygonStyle.noSimplify;
    var imgName = (polygonStyle.dotPattern || (polygonStyle.fillStyle && polygonStyle.fillStyle !== "esriSFSSolid" && polygonStyle.fillStyle !== "esriSFSNull"))
      ? "nepa-polygon-pattern.png"
      : "nepa-polygon-fill.png";
    var polySpec = [{
      rings: rings,
      color: polygonStyle.fillColor || null,
      fillColor: polygonStyle.fillColor || null,
      fillStyle: polygonStyle.fillStyle || "esriSFSSolid",
      alpha: alpha,
      hatchSpacing: polygonStyle.hatchSpacing,
      hatchWidth: polygonStyle.hatchWidth,
      dotPattern: polygonStyle.dotPattern || null,
      outlineColor: polygonStyle.outlineColor || polygonStyle.fillColor || null,
      outlineWidth: polygonStyle.outlineWidth !== undefined ? polygonStyle.outlineWidth : 1,
      drawOutline: includeOutline,
      dashStyle: polygonStyle.dashStyle || null
    }];
    var overlayResult = typeof createPolygonOverlayTiles_ === "function"
      ? createPolygonOverlayTiles_(polySpec, bbox, width, height, imgName)
      : createSolidPolygonOverlayFromPolygons_(polySpec, bbox, width, height, imgName);
    var tiles = overlayResult && overlayResult.tiles
      ? overlayResult.tiles
      : (overlayResult && overlayResult.blob ? [overlayResult] : []);
    if (tiles.length) {
      slide = insertOverlayTilesToSlide_(slide, tiles, null);
    }
    var smallPts = overlayResult && overlayResult.smallFeaturePoints || [];
    for (var sp = 0; sp < smallPts.length; sp++) {
      drawSmallFeatureIndicator_(
        slide, smallPts[sp], width, height, smallPts[sp].color, smallPts[sp].outlineColor
      );
    }
    usedRasterForFillOrOutline = true;
  }

  if (!usedRasterForFillOrOutline && polygonStyle && polygonStyle.fillColor &&
      polygonStyle.fillStyle !== "esriSFSNull" && polygonStyle.fillAlpha !== 0) {
    var fillStyle = polygonStyle.fillStyle || "esriSFSSolid";
    if (fillStyle === "esriSFSSolid" && !polygonStyle.markerFill && !polygonStyle.dotPattern) {
      var fallbackSolidColor = mapBlendColorWithWhite(
        polygonStyle.fillColor,
        polygonStyle.fillAlpha === undefined ? 255 : polygonStyle.fillAlpha
      );
      drawPolygonScanLines(slide, rings, bbox, width, height, 0,
        polygonStyle.hatchSpacing || 4.5,
        fallbackSolidColor,
        polygonStyle.hatchWidth || 4.8, drawn);
    } else {
      var angles =
        fillStyle === "esriSFSDiagonalCross" ? [45, -45] :
        fillStyle === "esriSFSVertical" ? [90] :
        fillStyle === "esriSFSHorizontal" ? [0] :
        fillStyle === "esriSFSBackwardDiagonal" ? [-45] : [45];
      var spacing = polygonStyle.hatchSpacing || 7;
      var weight = polygonStyle.hatchWidth || 1.1;
      var fillColor = mapBlendColorWithWhite(
        polygonStyle.fillColor,
        polygonStyle.fillAlpha === undefined ? 255 : polygonStyle.fillAlpha
      );
      angles.forEach(function(angle) {
        drawPolygonScanLines(slide, rings, bbox, width, height, angle, spacing,
          fillColor, weight, drawn);
      });
    }
  }
  if (polygonStyle && polygonStyle.markerFill) {
    drawPolygonMarkerFill(slide, rings, bbox, width, height,
      polygonStyle.markerFill, drawn);
  }
  if (!usedRasterForFillOrOutline && polygonStyle && polygonStyle.dotPattern) {
    drawPolygonDotPattern(slide, rings, bbox, width, height,
      polygonStyle.dotPattern, drawn);
  }
  var needsVectorOutline = (!polygonStyle || polygonStyle.drawOutline !== false) &&
    (!usedRasterForFillOrOutline || polygonStyle.dashStyle || polygonStyle.noSimplify);
  if (needsVectorOutline) {
    var outlineLineStyle = mapPolygonOutlineStyle(polygonStyle);
    if (polygonStyle && polygonStyle.noSimplify) {
      outlineLineStyle.noSimplify = true;
    }
    rings.forEach(function(ring) {
      drawMapPath(slide, ring, true, bbox, width, height, outlineLineStyle, drawn);
    });
  }
}

function resolveMapMarkerBox_(anchor, markerStyle, sizeOverride) {
  var markerStyleValue = markerStyle || {};
  var size = Math.min(NEPA_MAP_MAX_POINT_SYMBOL_SIZE_PT,
    sizeOverride || markerStyleValue.size || 10);
  var markerWidth = Math.min(NEPA_MAP_MAX_POINT_SYMBOL_SIZE_PT,
    markerStyleValue.width || size);
  var markerHeight = Math.min(NEPA_MAP_MAX_POINT_SYMBOL_SIZE_PT,
    markerStyleValue.height || size);
  var shapeName = String(markerStyleValue.shape || "ELLIPSE").toUpperCase();
  var rotation = Number(markerStyleValue.rotation) || 0;
  var left;
  var top;
  if (shapeName === "TRIANGLE" && markerStyleValue.anchorAtTip) {
    var radians = rotation * Math.PI / 180;
    var sinR = Math.sin(radians);
    var cosR = Math.cos(radians);
    if (Math.abs(sinR) < 1e-12) sinR = 0;
    if (Math.abs(cosR) < 1e-12) cosR = 0;
    var centerX = anchor.x - sinR * (markerHeight / 2);
    var centerY = anchor.y + cosR * (markerHeight / 2);
    left = centerX - markerWidth / 2;
    top = centerY - markerHeight / 2;
  } else {
    var anchorX = markerStyleValue.anchorX === undefined
      ? (shapeName === "ELLIPSE" ? 0.5 : 0) : markerStyleValue.anchorX;
    var anchorY = markerStyleValue.anchorY === undefined
      ? (shapeName === "ELLIPSE" ? 0.5 : 0) : markerStyleValue.anchorY;
    left = anchor.x - markerWidth * anchorX;
    top = anchor.y - markerHeight * anchorY;
  }
  return {
    size: size,
    width: markerWidth,
    height: markerHeight,
    left: left,
    top: top,
    cx: left + markerWidth / 2,
    cy: top + markerHeight / 2,
    rotation: rotation,
    shape: shapeName
  };
}

function resolveMapGlyphBox_(anchor, glyphStyle) {
  var style = glyphStyle || {};
  var rawSize = style.glyphSize !== undefined && style.glyphSize !== null
    ? Number(style.glyphSize)
    : (style.size !== undefined && style.size !== null ? Number(style.size) : NEPA_MAP_MAX_GLYPH_SIZE_PT);
  var size = isFinite(rawSize) && rawSize > 0
    ? Math.min(NEPA_MAP_MAX_GLYPH_SIZE_PT, rawSize)
    : NEPA_MAP_MAX_GLYPH_SIZE_PT;
  var rawWidth = Number(style.boxWidth);
  var rawHeight = Number(style.boxHeight);
  var hasWidth = isFinite(rawWidth) && rawWidth > 0;
  var hasHeight = isFinite(rawHeight) && rawHeight > 0;
  var wasClamped = isFinite(rawSize) && rawSize > NEPA_MAP_MAX_GLYPH_SIZE_PT;
  var boxWidth = hasWidth ? (wasClamped ? Math.min(rawWidth, size + 2) : rawWidth) : size;
  var boxHeight = hasHeight ? (wasClamped ? Math.min(rawHeight, size + 2) : rawHeight) : size;
  return {
    size: size,
    boxWidth: boxWidth,
    boxHeight: boxHeight,
    left: anchor.x - boxWidth / 2,
    top: anchor.y - boxHeight / 2,
    cx: anchor.x,
    cy: anchor.y,
    rotation: Number(style.rotation) || 0
  };
}

function rotatedBoxCorners_(left, top, boxWidth, boxHeight, rotation) {
  var cx = left + boxWidth / 2;
  var cy = top + boxHeight / 2;
  var hw = boxWidth / 2;
  var hh = boxHeight / 2;
  var deg = Number(rotation) || 0;
  if (!deg) {
    return [
      { x: left, y: top },
      { x: left + boxWidth, y: top },
      { x: left + boxWidth, y: top + boxHeight },
      { x: left, y: top + boxHeight }
    ];
  }
  var rad = deg * Math.PI / 180;
  var cosR = Math.cos(rad);
  var sinR = Math.sin(rad);
  return [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh }
  ].map(function(pt) {
    return {
      x: cx + pt.x * cosR - pt.y * sinR,
      y: cy + pt.x * sinR + pt.y * cosR
    };
  });
}

function rotatedTriangleVertices_(left, top, markerWidth, markerHeight, rotation) {
  var cx = left + markerWidth / 2;
  var cy = top + markerHeight / 2;
  var hw = markerWidth / 2;
  var hh = markerHeight / 2;
  var rad = (Number(rotation) || 0) * Math.PI / 180;
  var cosR = Math.cos(rad);
  var sinR = Math.sin(rad);
  if (Math.abs(sinR) < 1e-12) sinR = 0;
  if (Math.abs(cosR) < 1e-12) cosR = 0;
  return [
    { x: 0, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh }
  ].map(function(pt) {
    return {
      x: cx + pt.x * cosR - pt.y * sinR,
      y: cy + pt.x * sinR + pt.y * cosR
    };
  });
}

function drawMapMarker(slide, anchor, markerStyle, sizeOverride, width, height) {
  var markerStyleValue = markerStyle || {};
  var box = resolveMapMarkerBox_(anchor, markerStyleValue, sizeOverride);
  var markerWidth = box.width;
  var markerHeight = box.height;
  var left = box.left;
  var top = box.top;
  var shapeType = mapSlideShapeType(markerStyleValue.shape || "ELLIPSE");
  var boundsWidth = width === undefined ? NEPA_CONFIG.mapWidthPt : width;
  var boundsHeight = height === undefined ? NEPA_CONFIG.mapHeightPt : height;
  if (left + markerWidth <= 0 || left >= boundsWidth ||
      top + markerHeight <= 0 || top >= boundsHeight) {
    return false;
  }
  var overhangs = left < 0 || top < 0 || left + markerWidth > boundsWidth ||
    top + markerHeight > boundsHeight;
  if (overhangs) {
    if (anchor.x < -markerWidth * 0.5 || anchor.x > boundsWidth + markerWidth * 0.5 ||
        anchor.y < -markerHeight * 0.5 || anchor.y > boundsHeight + markerHeight * 0.5) {
      return false;
    }
    if (slide && typeof slide.insertImage === "function" &&
        typeof renderClippedMapMarkerPng_ === "function") {
      var clippedMarker = renderClippedMapMarkerPng_(
        anchor, box, markerStyleValue, boundsWidth, boundsHeight
      );
      if (clippedMarker && clippedMarker.blob) {
        var batchForClip = getActiveMapVectorBatch_(slide);
        if (batchForClip) {
          if (!batchForClip.deferredImages) batchForClip.deferredImages = [];
          batchForClip.deferredImages.push(clippedMarker);
          return true;
        }
        slide.insertImage(clippedMarker.blob)
          .setLeft(pageContentX(clippedMarker.left))
          .setTop(pageContentY(clippedMarker.top))
          .setWidth(clippedMarker.width)
          .setHeight(clippedMarker.height);
        return true;
      }
    }
    left = Math.max(0, Math.min(Math.max(0, boundsWidth - markerWidth), left));
    top = Math.max(0, Math.min(Math.max(0, boundsHeight - markerHeight), top));
  }
  var activeBatch = getActiveMapVectorBatch_(slide);
  if (activeBatch) {
    batchDrawMapMarker_(
      activeBatch, left, top, markerWidth, markerHeight, shapeType, markerStyleValue
    );
    return true;
  }
  var marker = slide.insertShape(shapeType,
    pageContentX(left), pageContentY(top), markerWidth, markerHeight);
  if (markerStyleValue.fillAlpha === undefined) {
    marker.getFill().setSolidFill(markerStyleValue.color || "#666666");
  } else {
    marker.getFill().setSolidFill(markerStyleValue.color || "#666666",
      Math.max(0, Math.min(1, markerStyleValue.fillAlpha / 255)));
  }
  marker.getBorder().getLineFill().setSolidFill(
    markerStyleValue.outlineColor || markerStyleValue.color || "#FFFFFF"
  );
  marker.getBorder().setWeight(markerStyleValue.outlineWidth ||
    markerStyleValue.weight || 0.75);
  if (markerStyleValue.rotation) marker.setRotation(markerStyleValue.rotation);
  return true;
}

function drawPolygonMarkerFill(slide, rings, bbox, width, height, markerFill, drawn) {
  var screenRings = rings.map(function(ring) {
    var mapped = ring.map(function(coordinate) {
      return mapCoordinateToSlide(coordinate, bbox, width, height);
    });
    if (!markerFill.noSimplify && mapped.length > 60) {
      mapped = simplifyScreenPath_(mapped, 0.25, true);
    }
    return mapped;
  });
  var minimumX = Infinity;
  var minimumY = Infinity;
  var maximumX = -Infinity;
  var maximumY = -Infinity;
  screenRings.forEach(function(ring) {
    ring.forEach(function(point) {
      minimumX = Math.min(minimumX, point.x);
      minimumY = Math.min(minimumY, point.y);
      maximumX = Math.max(maximumX, point.x);
      maximumY = Math.max(maximumY, point.y);
    });
  });
  if (!isFinite(minimumX) || !isFinite(minimumY) ||
      maximumX < 0 || minimumX > width || maximumY < 0 || minimumY > height) return;
  var polyBounds = { minX: minimumX, minY: minimumY, maxX: maximumX, maxY: maximumY };
  var spacingX = markerFill.spacingX || 60;
  var spacingY = markerFill.spacingY || 60;
  var staggerX = Number(markerFill.staggerX) || 0;
  var anchorX = markerFill.anchorX || 0;
  var anchorY = markerFill.anchorY || 0;
  var size = markerFill.size;
  var firstRow = Math.max(0, Math.ceil(minimumY / spacingY));
  var maxYLimit = Math.min(height, maximumY);
  var minXLimit = Math.max(0, minimumX);
  var maxXLimit = Math.min(width, maximumX);
  for (var rowIdx = firstRow; ; rowIdx++) {
    var y = rowIdx * spacingY;
    if (y > maxYLimit) break;
    var rowOffset = (staggerX && (Math.abs(rowIdx) % 2) === 1) ? staggerX : 0;
    var firstCol = Math.ceil((minXLimit - rowOffset) / spacingX);
    for (var colIdx = firstCol; ; colIdx++) {
      var x = colIdx * spacingX + rowOffset;
      if (x > maxXLimit) break;
      if (x < 0) continue;
      var placed = false;
      if (markerFill.glyph) {
        var glyphOpts = {
          glyph: markerFill.glyph,
          fontFamily: markerFill.fontFamily,
          color: markerFill.color,
          bold: markerFill.bold,
          rotation: markerFill.rotation,
          glyphSize: size,
          boxWidth: markerFill.boxWidth,
          boxHeight: markerFill.boxHeight
        };
        var gBox = resolveMapGlyphBox_({ x: x, y: y }, glyphOpts);
        var gVertices = rotatedBoxCorners_(
          gBox.left, gBox.top, gBox.boxWidth, gBox.boxHeight, gBox.rotation
        );
        if (!footprintInsideMapPolygon_(gVertices, screenRings, polyBounds)) continue;
        placed = drawMapGlyph(slide, { x: x, y: y }, glyphOpts, width, height);
      } else {
        var markerOpts = {
          shape: markerFill.shape || "TRIANGLE",
          color: markerFill.color,
          outlineColor: markerFill.outlineColor,
          outlineWidth: markerFill.outlineWidth,
          rotation: markerFill.rotation,
          anchorX: anchorX,
          anchorY: anchorY,
          anchorAtTip: markerFill.anchorAtTip === true
        };
        var mBox = resolveMapMarkerBox_({ x: x, y: y }, markerOpts, size);
        var mVertices = mBox.shape === "TRIANGLE"
          ? rotatedTriangleVertices_(mBox.left, mBox.top, mBox.width, mBox.height, mBox.rotation)
          : rotatedBoxCorners_(mBox.left, mBox.top, mBox.width, mBox.height, 0);
        if (!footprintInsideMapPolygon_(mVertices, screenRings, polyBounds)) continue;
        placed = drawMapMarker(slide, { x: x, y: y }, markerOpts, size, width, height);
      }
      if (!placed) continue;
      drawn.markerSymbols = (drawn.markerSymbols || 0) + 1;
    }
  }
}

function drawPolygonDotPattern(slide, rings, bbox, width, height, dotPattern, drawn) {
  var screenRings = rings.map(function(ring) {
    return ring.map(function(coordinate) {
      return mapCoordinateToSlide(coordinate, bbox, width, height);
    });
  });
  var minimumX = Infinity;
  var minimumY = Infinity;
  var maximumX = -Infinity;
  var maximumY = -Infinity;
  screenRings.forEach(function(ring) {
    ring.forEach(function(point) {
      minimumX = Math.min(minimumX, point.x);
      minimumY = Math.min(minimumY, point.y);
      maximumX = Math.max(maximumX, point.x);
      maximumY = Math.max(maximumY, point.y);
    });
  });
  if (!isFinite(minimumX) || !isFinite(minimumY)) return;
  var polyBounds = { minX: minimumX, minY: minimumY, maxX: maximumX, maxY: maximumY };
  var spacing = Number(dotPattern.spacing || 12);
  var size = Number(dotPattern.size || 1.5);
  var firstX = Math.max(0, Math.ceil(minimumX / spacing) * spacing);
  var firstY = Math.max(0, Math.ceil(minimumY / spacing) * spacing);
  for (var y = firstY; y <= Math.min(height, maximumY); y += spacing) {
    for (var x = firstX; x <= Math.min(width, maximumX); x += spacing) {
      var dotStyle = {
        shape: "ELLIPSE",
        color: dotPattern.color || "#730000",
        outlineColor: dotPattern.color || "#730000",
        outlineWidth: 0.4
      };
      var dotBox = resolveMapMarkerBox_({ x: x, y: y }, dotStyle, size);
      var dotVertices = rotatedBoxCorners_(dotBox.left, dotBox.top, dotBox.width, dotBox.height, 0);
      if (!footprintInsideMapPolygon_(dotVertices, screenRings, polyBounds)) continue;
      if (drawMapMarker(slide, { x: x, y: y }, dotStyle, size, width, height)) {
        drawn.markerSymbols = (drawn.markerSymbols || 0) + 1;
      }
    }
  }
}

function pointToSegmentDistSq_(px, py, ax, ay, bx, by) {
  var dx = bx - ax;
  var dy = by - ay;
  var lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
  var t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  var cx = ax + t * dx;
  var cy = ay + t * dy;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy);
}

function pointOnMapRing_(x, y, ring, epsSq) {
  for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    if (pointToSegmentDistSq_(x, y, ring[j].x, ring[j].y, ring[i].x, ring[i].y) <= epsSq) {
      return true;
    }
  }
  return false;
}

function pointInOrOnMapPolygon_(x, y, rings, eps) {
  if (!rings.length) return false;
  var epsSq = (eps || 1e-6) * (eps || 1e-6);
  if (!pointOnMapRing_(x, y, rings[0], epsSq) && !pointInMapRing(x, y, rings[0])) {
    return false;
  }
  for (var i = 1; i < rings.length; i++) {
    if (pointInMapRing(x, y, rings[i]) && !pointOnMapRing_(x, y, rings[i], epsSq)) {
      return false;
    }
  }
  return true;
}

function segmentsCrossStrictly_(p1, p2, q1, q2, eps) {
  var d1x = p2.x - p1.x;
  var d1y = p2.y - p1.y;
  var d2x = q2.x - q1.x;
  var d2y = q2.y - q1.y;
  var denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) <= 1e-12) return false;
  var qpX = q1.x - p1.x;
  var qpY = q1.y - p1.y;
  var t = (qpX * d2y - qpY * d2x) / denom;
  var u = (qpX * d1y - qpY * d1x) / denom;
  var tol = eps || 1e-6;
  return t > tol && t < 1 - tol && u > tol && u < 1 - tol;
}

function pointInConvexFootprintStrict_(px, py, vertices, eps) {
  var tol = eps || 1e-6;
  var positive = false;
  var negative = false;
  for (var i = 0; i < vertices.length; i++) {
    var a = vertices[i];
    var b = vertices[(i + 1) % vertices.length];
    var edgeX = b.x - a.x;
    var edgeY = b.y - a.y;
    var edgeLen = Math.hypot(edgeX, edgeY);
    if (!edgeLen) return false;
    var signedDist = (edgeX * (py - a.y) - edgeY * (px - a.x)) / edgeLen;
    if (Math.abs(signedDist) <= tol) return false;
    if (signedDist > 0) positive = true;
    else negative = true;
    if (positive && negative) return false;
  }
  return positive || negative;
}

function footprintInsideMapPolygon_(vertices, rings, polyBounds) {
  if (!vertices || !vertices.length || !rings || !rings.length) return false;
  var eps = 1e-6;
  var fMinX = Infinity;
  var fMinY = Infinity;
  var fMaxX = -Infinity;
  var fMaxY = -Infinity;
  var sumX = 0;
  var sumY = 0;
  for (var i = 0; i < vertices.length; i++) {
    var v = vertices[i];
    if (v.x < fMinX) fMinX = v.x;
    if (v.y < fMinY) fMinY = v.y;
    if (v.x > fMaxX) fMaxX = v.x;
    if (v.y > fMaxY) fMaxY = v.y;
    sumX += v.x;
    sumY += v.y;
  }
  if (polyBounds && (fMinX < polyBounds.minX - eps || fMaxX > polyBounds.maxX + eps ||
      fMinY < polyBounds.minY - eps || fMaxY > polyBounds.maxY + eps)) {
    return false;
  }
  if (!pointInOrOnMapPolygon_(sumX / vertices.length, sumY / vertices.length, rings, eps)) {
    return false;
  }
  for (var j = 0; j < vertices.length; j++) {
    var curr = vertices[j];
    var next = vertices[(j + 1) % vertices.length];
    if (!pointInOrOnMapPolygon_(curr.x, curr.y, rings, eps)) return false;
    if (!pointInOrOnMapPolygon_((curr.x + next.x) / 2, (curr.y + next.y) / 2, rings, eps)) {
      return false;
    }
  }
  for (var r = 0; r < rings.length; r++) {
    var ring = rings[r];
    for (var p = 0, q = ring.length - 1; p < ring.length; q = p++) {
      var q1 = ring[q];
      var q2 = ring[p];
      if (q1.x >= fMinX - eps && q1.x <= fMaxX + eps &&
          q1.y >= fMinY - eps && q1.y <= fMaxY + eps &&
          pointInConvexFootprintStrict_(q1.x, q1.y, vertices, eps)) {
        return false;
      }
      var segMinX = q1.x < q2.x ? q1.x : q2.x;
      var segMaxX = q1.x > q2.x ? q1.x : q2.x;
      var segMinY = q1.y < q2.y ? q1.y : q2.y;
      var segMaxY = q1.y > q2.y ? q1.y : q2.y;
      if (segMaxX < fMinX - eps || segMinX > fMaxX + eps ||
          segMaxY < fMinY - eps || segMinY > fMaxY + eps) {
        continue;
      }
      for (var k = 0; k < vertices.length; k++) {
        if (segmentsCrossStrictly_(vertices[k], vertices[(k + 1) % vertices.length], q1, q2, eps)) {
          return false;
        }
      }
    }
  }
  return true;
}

function pointInMapPolygon(x, y, rings) {
  if (!rings.length || !pointInMapRing(x, y, rings[0])) return false;
  for (var i = 1; i < rings.length; i++) {
    if (pointInMapRing(x, y, rings[i])) return false;
  }
  return true;
}

function pointInMapRing(x, y, ring) {
  var inside = false;
  for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    var first = ring[i];
    var second = ring[j];
    var intersects = ((first.y > y) !== (second.y > y)) &&
      (x < (second.x - first.x) * (y - first.y) /
        (second.y - first.y) + first.x);
    if (intersects) inside = !inside;
  }
  return inside;
}

function drawPolygonScanLines(slide, rings, bbox, width, height, angle, spacing, color, weight, drawn) {
  var radians = angle * Math.PI / 180;
  var cosine = Math.cos(radians);
  var sine = Math.sin(radians);
  var rotatedRings = rings.map(function(ring) {
    return ring.map(function(coordinate) {
      var point = mapCoordinateToSlide(coordinate, bbox, width, height);
      return { u: point.x * cosine + point.y * sine, v: -point.x * sine + point.y * cosine };
    });
  });
  var minimumV = Infinity;
  var maximumV = -Infinity;
  rotatedRings.forEach(function(ring) {
    ring.forEach(function(point) {
      minimumV = Math.min(minimumV, point.v);
      maximumV = Math.max(maximumV, point.v);
    });
  });
  if (!isFinite(minimumV) || !isFinite(maximumV)) return;
  var cornerVs = [
    0,
    -width * sine,
    height * cosine,
    -width * sine + height * cosine
  ];
  var viewportMinV = Math.min.apply(null, cornerVs);
  var viewportMaxV = Math.max.apply(null, cornerVs);
  minimumV = Math.max(minimumV, viewportMinV);
  maximumV = Math.min(maximumV, viewportMaxV);
  if (minimumV > maximumV) return;
  for (var v = Math.ceil(minimumV / spacing) * spacing; v <= maximumV; v += spacing) {
    var intersections = [];
    rotatedRings.forEach(function(ring) {
      for (var i = 0; i < ring.length; i++) {
        var first = ring[i];
        var second = ring[(i + 1) % ring.length];
        if ((first.v <= v && second.v > v) || (second.v <= v && first.v > v)) {
          intersections.push(first.u + (v - first.v) *
            (second.u - first.u) / (second.v - first.v));
        }
      }
    });
    intersections.sort(function(first, second) { return first - second; });
    for (var intersection = 0; intersection + 1 < intersections.length; intersection += 2) {
      var firstU = intersections[intersection];
      var secondU = intersections[intersection + 1];
      var firstPoint = {
        x: firstU * cosine - v * sine,
        y: firstU * sine + v * cosine
      };
      var secondPoint = {
        x: secondU * cosine - v * sine,
        y: secondU * sine + v * cosine
      };
      var clipped = clipMapSegment(firstPoint, secondPoint, width, height);
      if (!clipped || clipped[0].x === clipped[1].x && clipped[0].y === clipped[1].y) continue;
      insertStyledMapLine(slide, clipped[0], clipped[1], color, weight);
      drawn.segments++;
      drawn.fillSegments = (drawn.fillSegments || 0) + 1;
    }
  }
}

function mapBlendColorWithWhite(color, alpha) {
  var rgba = mapRgbaColor(color, alpha);
  return "#" + rgba.slice(0, 3).map(function(channel) {
    var blended = Math.round(channel * (rgba[3] / 255) + 255 * (1 - rgba[3] / 255));
    var hex = blended.toString(16);
    return hex.length < 2 ? "0" + hex : hex;
  }).join("").toUpperCase();
}

function screenPolygonArea_(pts) {
  var area = 0;
  for (var i = 0; i < pts.length - 1; i++) {
    area += pts[i].x * pts[i + 1].y - pts[i + 1].x * pts[i].y;
  }
  return area / 2;
}

function simplifiedPathHasSelfIntersection_(pts, closed) {
  if (!pts || pts.length < 4 || pts.length > 1500) return false;
  var segCount = closed ? pts.length - 1 : pts.length - 1;
  for (var i = 0; i < segCount; i++) {
    var p1 = pts[i];
    var p2 = pts[i + 1];
    var pMinX = p1.x < p2.x ? p1.x : p2.x;
    var pMaxX = p1.x > p2.x ? p1.x : p2.x;
    var pMinY = p1.y < p2.y ? p1.y : p2.y;
    var pMaxY = p1.y > p2.y ? p1.y : p2.y;
    for (var j = i + 2; j < segCount; j++) {
      if (closed && i === 0 && j === segCount - 1) continue;
      var q1 = pts[j];
      var q2 = pts[j + 1];
      if ((q1.x < pMinX && q2.x < pMinX) || (q1.x > pMaxX && q2.x > pMaxX) ||
          (q1.y < pMinY && q2.y < pMinY) || (q1.y > pMaxY && q2.y > pMaxY)) {
        continue;
      }
      if (segmentsCrossStrictly_(p1, p2, q1, q2, 1e-6)) {
        return true;
      }
    }
  }
  return false;
}

function douglasPeuckerIndices_(points, startIdx, endIdx, tolSq, keepFlags) {
  if (endIdx <= startIdx + 1) return;
  var a = points[startIdx];
  var b = points[endIdx];
  var dx = b.x - a.x;
  var dy = b.y - a.y;
  var lenSq = dx * dx + dy * dy;
  var maxDistSq = -1;
  var maxIdx = -1;
  for (var i = startIdx + 1; i < endIdx; i++) {
    var pt = points[i];
    var distSq;
    if (lenSq === 0) {
      distSq = (pt.x - a.x) * (pt.x - a.x) + (pt.y - a.y) * (pt.y - a.y);
    } else {
      var cross = (pt.x - a.x) * dy - (pt.y - a.y) * dx;
      distSq = (cross * cross) / lenSq;
    }
    if (distSq > maxDistSq) {
      maxDistSq = distSq;
      maxIdx = i;
    }
  }
  if (maxIdx !== -1 && maxDistSq > tolSq) {
    keepFlags[maxIdx] = 1;
    douglasPeuckerIndices_(points, startIdx, maxIdx, tolSq, keepFlags);
    douglasPeuckerIndices_(points, maxIdx, endIdx, tolSq, keepFlags);
  }
}

function simplifyScreenPath_(points, tolerancePt, closed) {
  if (!points || points.length <= (closed ? 5 : 3)) return points || [];
  var tol = Number(tolerancePt);
  if (!isFinite(tol) || tol <= 0) return points;

  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (var i = 0; i < points.length; i++) {
    var pt = points[i];
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  if (Math.max(maxX - minX, maxY - minY) < 8) {
    return points;
  }

  var keepFlags = new Uint8Array(points.length);
  keepFlags[0] = 1;
  keepFlags[points.length - 1] = 1;
  if (closed && points.length >= 4) {
    var splitIdx = Math.floor((points.length - 1) / 2);
    keepFlags[splitIdx] = 1;
    douglasPeuckerIndices_(points, 0, splitIdx, tol * tol, keepFlags);
    douglasPeuckerIndices_(points, splitIdx, points.length - 1, tol * tol, keepFlags);
  } else {
    douglasPeuckerIndices_(points, 0, points.length - 1, tol * tol, keepFlags);
  }

  var result = [];
  for (var k = 0; k < points.length; k++) {
    if (keepFlags[k]) result.push(points[k]);
  }
  if (closed) {
    if (result.length < 4) return points;
    var origArea = Math.abs(screenPolygonArea_(points));
    var simpArea = Math.abs(screenPolygonArea_(result));
    if (origArea > 0 && (simpArea / origArea) < 0.9) return points;
  } else if (result.length < 2) {
    return points;
  }
  if (result.length < points.length && simplifiedPathHasSelfIntersection_(result, closed)) {
    return points;
  }
  return result;
}

function drawMapPath(slide, coordinates, closePath, bbox, width, height, lineStyle, drawn) {
  if (!coordinates || coordinates.length < 2) return;
  if (lineStyle.glyph) {
    drawMapGlyphPath(slide, coordinates, closePath, bbox, width, height, lineStyle, drawn);
    return;
  }
  if (lineStyle.dotSize) {
    drawMapDottedPath(slide, coordinates, closePath, bbox, width, height, lineStyle, drawn);
    return;
  }
  var screenPoints = coordinates.map(function(coordinate) {
    return mapCoordinateToSlide(coordinate, bbox, width, height);
  });
  var needsClosing = closePath && coordinates.length > 2 &&
    (coordinates[0][0] !== coordinates[coordinates.length - 1][0] ||
     coordinates[0][1] !== coordinates[coordinates.length - 1][1]);
  if (needsClosing) screenPoints.push(screenPoints[0]);

  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (var bi = 0; bi < screenPoints.length; bi++) {
    var sp = screenPoints[bi];
    if (sp.x < minX) minX = sp.x;
    if (sp.x > maxX) maxX = sp.x;
    if (sp.y < minY) minY = sp.y;
    if (sp.y > maxY) maxY = sp.y;
  }
  var intersectsViewport = maxX >= 0 && minX <= width && maxY >= 0 && minY <= height;
  var minReliable = typeof NEPA_MAP_MIN_RELIABLE_FEATURE_PT === "number"
    ? NEPA_MAP_MIN_RELIABLE_FEATURE_PT : 3.5;

  var simplified = (lineStyle.noSimplify || screenPoints.length <= 2)
    ? screenPoints
    : simplifyScreenPath_(screenPoints, 0.25, closePath);
  var strokeWidth = lineStyle.width || (closePath ? 1.4 : 1);
  var drewAnyClipped = false;
  for (var i = 0; i < simplified.length - 1; i++) {
    var clipped = clipMapSegment(simplified[i], simplified[i + 1], width, height);
    if (clipped) {
      if (clipped[0].x !== clipped[1].x || clipped[0].y !== clipped[1].y) {
        insertStyledMapLine(slide, clipped[0], clipped[1], lineStyle.color,
          strokeWidth, lineStyle.dashStyle);
        drawn.segments++;
        drewAnyClipped = true;
      }
    }
  }
  if (intersectsViewport && ((maxX - minX < minReliable && maxY - minY < minReliable) || !drewAnyClipped)) {
    drawSmallFeatureIndicator_(
      slide,
      { x: Math.max(0, Math.min(width, (minX + maxX) / 2)), y: Math.max(0, Math.min(height, (minY + maxY) / 2)) },
      width,
      height,
      lineStyle.color,
      "#FFFFFF"
    );
  }
}

function drawMapGlyphPath(slide, coordinates, closePath, bbox, width, height, lineStyle, drawn) {
  var path = coordinates.map(function(coordinate) {
    return mapCoordinateToSlide(coordinate, bbox, width, height);
  });
  var closed = path.length > 2 &&
    (path[0].x !== path[path.length - 1].x || path[0].y !== path[path.length - 1].y);
  if (closePath && closed) path.push(path[0]);

  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (var b = 0; b < path.length; b++) {
    var pt = path[b];
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  var pad = Math.max(lineStyle.boxWidth || 0, lineStyle.boxHeight || 0, lineStyle.glyphSize || 12);
  if (maxX < -pad || minX > width + pad || maxY < -pad || minY > height + pad) return;

  var spacing = lineStyle.glyphSpacing || lineStyle.glyphSize * 2;
  var glyphGrid = drawn && drawn._glyphOccupancy;
  var minGlyphDistPt = spacing * 0.7;
  var nextGlyphDistance = 0;
  var distanceBeforeSegment = 0;
  var placedAny = false;
  var coveredByExisting = false;
  for (var i = 0; i < path.length - 1; i++) {
    var first = path[i];
    var second = path[i + 1];
    var dx = second.x - first.x;
    var dy = second.y - first.y;
    var segmentLength = Math.sqrt(dx * dx + dy * dy);
    if (!segmentLength) continue;
    while (nextGlyphDistance <= distanceBeforeSegment + segmentLength) {
      var segmentDistance = nextGlyphDistance - distanceBeforeSegment;
      var gx = first.x + dx * segmentDistance / segmentLength;
      var gy = first.y + dy * segmentDistance / segmentLength;
      if (glyphGrid && hasNearbyOccupiedMapPoint_(glyphGrid, gx, gy, minGlyphDistPt)) {
        coveredByExisting = true;
      } else {
        var placed = drawMapGlyph(slide, { x: gx, y: gy }, lineStyle, width, height);
        if (placed) {
          drawn.segments++;
          placedAny = true;
          if (glyphGrid) recordOccupiedMapPoint_(glyphGrid, gx, gy, minGlyphDistPt);
        }
      }
      nextGlyphDistance += spacing;
    }
    distanceBeforeSegment += segmentLength;
  }
  if (!placedAny && !coveredByExisting && maxX >= 0 && minX <= width && maxY >= 0 && minY <= height) {
    var mx = Math.max(0, Math.min(width, (minX + maxX) / 2));
    var my = Math.max(0, Math.min(height, (minY + maxY) / 2));
    if (!glyphGrid || !hasNearbyOccupiedMapPoint_(glyphGrid, mx, my, minGlyphDistPt)) {
      if (drawMapGlyph(slide, { x: mx, y: my }, lineStyle, width, height)) {
        drawn.segments++;
        if (glyphGrid) recordOccupiedMapPoint_(glyphGrid, mx, my, minGlyphDistPt);
      }
    }
  }
}

function drawMapGlyph(slide, anchor, glyphStyle, width, height) {
  var box = resolveMapGlyphBox_(anchor, glyphStyle);
  var size = box.size;
  var boxWidth = box.boxWidth;
  var boxHeight = box.boxHeight;
  var left = box.left;
  var top = box.top;
  var boundsWidth = width === undefined ? NEPA_CONFIG.mapWidthPt : width;
  var boundsHeight = height === undefined ? NEPA_CONFIG.mapHeightPt : height;
  if (left + boxWidth <= 0 || left >= boundsWidth ||
      top + boxHeight <= 0 || top >= boundsHeight) {
    return false;
  }
  if (anchor.x < -boxWidth * 0.5 || anchor.x > boundsWidth + boxWidth * 0.5 ||
      anchor.y < -boxHeight * 0.5 || anchor.y > boundsHeight + boxHeight * 0.5) {
    return false;
  }
  if (left < 0 || top < 0 || left + boxWidth > boundsWidth ||
      top + boxHeight > boundsHeight) {
    left = Math.max(0, Math.min(Math.max(0, boundsWidth - boxWidth), left));
    top = Math.max(0, Math.min(Math.max(0, boundsHeight - boxHeight), top));
  }
  var activeBatch = getActiveMapVectorBatch_(slide);
  if (activeBatch && batchDrawMapGlyph_(activeBatch, left, top, boxWidth, boxHeight, size, glyphStyle)) {
    return true;
  }

  var glyphBox = createMapGlyphTextBox(
    slide, glyphStyle.glyph, pageContentX(left), pageContentY(top), boxWidth, boxHeight
  );
  glyphBox.getFill().setTransparent();
  glyphBox.setContentAlignment(SlidesApp.ContentAlignment.MIDDLE);
  if (glyphStyle.rotation) glyphBox.setRotation(glyphStyle.rotation);
  var glyphText = glyphBox.getText();
  var textStyle = glyphText.getTextStyle()
    .setFontFamily(glyphStyle.fontFamily || NEPA_MAP_TURTLE_FONT_FAMILY)
    .setFontSize(size)
    .setForegroundColor(glyphStyle.color || "#FF7100");
  if (glyphStyle.bold) textStyle.setBold(true);
  glyphText.getParagraphs()[0].getRange().getParagraphStyle()
    .setParagraphAlignment(SlidesApp.ParagraphAlignment.CENTER);
  return true;
}

function drawMapDottedPath(slide, coordinates, closePath, bbox, width, height, lineStyle, drawn) {
  var path = coordinates.map(function(coordinate) {
    return mapCoordinateToSlide(coordinate, bbox, width, height);
  });
  var closed = path.length > 2 &&
    (path[0].x !== path[path.length - 1].x || path[0].y !== path[path.length - 1].y);
  if (closePath && closed) path.push(path[0]);

  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (var b = 0; b < path.length; b++) {
    var pt = path[b];
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  var pad = lineStyle.dotSize || 6;
  if (maxX < -pad || minX > width + pad || maxY < -pad || minY > height + pad) return;

  var spacing = lineStyle.dotSpacing || lineStyle.dotSize * 3;
  var dotGrid = drawn && drawn._dotOccupancy;
  var minDotDistPt = spacing * 0.65;
  var nextDotDistance = 0;
  var distanceBeforeSegment = 0;
  var placedAny = false;
  var coveredByExisting = false;
  var dotMarkerStyle = {
    shape: "ELLIPSE",
    color: lineStyle.color,
    outlineColor: lineStyle.color,
    outlineWidth: 0.5,
    size: lineStyle.dotSize,
    anchorX: 0.5,
    anchorY: 0.5
  };
  for (var i = 0; i < path.length - 1; i++) {
    var first = path[i];
    var second = path[i + 1];
    var dx = second.x - first.x;
    var dy = second.y - first.y;
    var segmentLength = Math.sqrt(dx * dx + dy * dy);
    if (!segmentLength) continue;
    while (nextDotDistance <= distanceBeforeSegment + segmentLength) {
      var segmentDistance = nextDotDistance - distanceBeforeSegment;
      var dotX = first.x + dx * segmentDistance / segmentLength;
      var dotY = first.y + dy * segmentDistance / segmentLength;
      if (dotGrid && hasNearbyOccupiedMapPoint_(dotGrid, dotX, dotY, minDotDistPt)) {
        coveredByExisting = true;
      } else {
        var placed = drawMapMarker(slide, { x: dotX, y: dotY }, dotMarkerStyle, lineStyle.dotSize, width, height);
        if (placed) {
          drawn.segments++;
          placedAny = true;
          if (dotGrid) recordOccupiedMapPoint_(dotGrid, dotX, dotY, minDotDistPt);
        }
      }
      nextDotDistance += spacing;
    }
    distanceBeforeSegment += segmentLength;
  }
  if (!placedAny && !coveredByExisting && maxX >= 0 && minX <= width && maxY >= 0 && minY <= height) {
    var mx = Math.max(0, Math.min(width, (minX + maxX) / 2));
    var my = Math.max(0, Math.min(height, (minY + maxY) / 2));
    if (!dotGrid || !hasNearbyOccupiedMapPoint_(dotGrid, mx, my, minDotDistPt)) {
      if (drawSmallFeatureIndicator_(slide, { x: mx, y: my }, width, height, lineStyle.color, "#FFFFFF")) {
        if (dotGrid) recordOccupiedMapPoint_(dotGrid, mx, my, minDotDistPt);
      }
    }
  }
}

function clipMapSegment(first, second, width, height) {
  var dx = second.x - first.x;
  var dy = second.y - first.y;
  var t0 = 0;
  var t1 = 1;
  var p = [-dx, dx, -dy, dy];
  var q = [first.x, width - first.x, first.y, height - first.y];
  for (var i = 0; i < p.length; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
      continue;
    }
    var ratio = q[i] / p[i];
    if (p[i] < 0) {
      if (ratio > t1) return null;
      t0 = Math.max(t0, ratio);
    } else {
      if (ratio < t0) return null;
      t1 = Math.min(t1, ratio);
    }
  }
  return [
    { x: first.x + t0 * dx, y: first.y + t0 * dy },
    { x: first.x + t1 * dx, y: first.y + t1 * dy }
  ];
}

function insertStyledMapLine(slide, first, second, color, weight, dashStyle) {
  var activeBatch = getActiveMapVectorBatch_(slide);
  if (activeBatch) {
    batchInsertMapLine_(activeBatch, first, second, color, weight, dashStyle);
    return;
  }
  var line = slide.insertLine(SlidesApp.LineCategory.STRAIGHT,
    pageContentX(first.x), pageContentY(first.y), pageContentX(second.x), pageContentY(second.y));
  line.getLineFill().setSolidFill(color);
  line.setWeight(weight);
  if (dashStyle && SlidesApp.DashStyle && SlidesApp.DashStyle[dashStyle] &&
      typeof line.setDashStyle === "function") {
    line.setDashStyle(SlidesApp.DashStyle[dashStyle]);
  }
}

var NEPA_ACTIVE_MAP_VECTOR_BATCH = null;

function canUseSlidesRestBatch_() {
  return typeof Slides !== "undefined" && Slides &&
    Slides.Presentations &&
    typeof Slides.Presentations.batchUpdate === "function" &&
    typeof Slides.Presentations.get === "function";
}

function createMapVectorBatchState_(presentation, slide) {
  if (!canUseSlidesRestBatch_() || !presentation || !slide ||
      typeof presentation.getId !== "function" ||
      typeof slide.getObjectId !== "function") {
    return null;
  }
  var slideId = slide.getObjectId();
  if (!slideId) return null;
  return {
    presentationId: presentation.getId(),
    presentation: presentation,
    slide: slide,
    slideObjectId: slideId,
    slidesSeen: [slide],
    idPrefix: "nv_" + Date.now().toString(36) + "_",
    nextId: 0,
    glyphTemplates: null,
    requestGroups: [],
    requestCount: 0,
    deferredImages: [],
    hasPendingSlidesAppWrites: false,
    maxBufferedRequests: 30000,
    maxRequestsPerHttpCall: 450
  };
}

function getActiveMapVectorBatch_(slide) {
  var batch = NEPA_ACTIVE_MAP_VECTOR_BATCH;
  if (!batch) return null;
  if (batch.slide === slide || batch.slidesSeen.indexOf(slide) !== -1) return batch;
  return null;
}

function nextMapVectorObjectId_(batch, tag) {
  batch.nextId += 1;
  return batch.idPrefix + (tag || "e") + "_" + batch.nextId;
}

function queueMapVectorGroup_(batch, groupRequests) {
  if (!groupRequests || !groupRequests.length) return;
  batch.requestGroups.push(groupRequests);
  batch.requestCount += groupRequests.length;
  if (batch.requestCount >= batch.maxBufferedRequests) {
    flushMapVectorBatch_(batch);
  }
}

function flushMapVectorBatch_(batch) {
  if (!batch) return null;
  var hasDeferredImages = !!(batch.deferredImages && batch.deferredImages.length);
  if (!batch.requestCount && !batch.hasPendingSlidesAppWrites && !hasDeferredImages) return batch.slide;

  var canReopen = typeof SlidesApp !== "undefined" && SlidesApp && typeof SlidesApp.openById === "function";
  if (canReopen && batch.presentation && typeof batch.presentation.saveAndClose === "function") {
    batch.presentation.saveAndClose();
  }
  batch.hasPendingSlidesAppWrites = false;

  var chunk = [];
  for (var i = 0; i < batch.requestGroups.length; i++) {
    var group = batch.requestGroups[i];
    if (chunk.length && chunk.length + group.length > batch.maxRequestsPerHttpCall) {
      Slides.Presentations.batchUpdate({ requests: chunk }, batch.presentationId);
      chunk = [];
    }
    for (var j = 0; j < group.length; j++) chunk.push(group[j]);
  }
  if (chunk.length) {
    Slides.Presentations.batchUpdate({ requests: chunk }, batch.presentationId);
  }
  batch.requestGroups = [];
  batch.requestCount = 0;

  if (canReopen) {
    batch.presentation = SlidesApp.openById(batch.presentationId);
    var reopenedSlide = typeof batch.presentation.getSlideById === "function"
      ? batch.presentation.getSlideById(batch.slideObjectId)
      : null;
    if (!reopenedSlide && typeof batch.presentation.getSlides === "function") {
      var slides = batch.presentation.getSlides();
      for (var s = 0; s < slides.length; s++) {
        if (typeof slides[s].getObjectId === "function" &&
            slides[s].getObjectId() === batch.slideObjectId) {
          reopenedSlide = slides[s];
          break;
        }
      }
      if (!reopenedSlide && slides.length) reopenedSlide = slides[0];
    }
    if (reopenedSlide) {
      batch.slide = reopenedSlide;
      if (batch.slidesSeen.indexOf(reopenedSlide) === -1) {
        batch.slidesSeen.push(reopenedSlide);
      }
    }
  }
  if (hasDeferredImages && batch.slide && typeof batch.slide.insertImage === "function") {
    for (var di = 0; di < batch.deferredImages.length; di++) {
      var dImg = batch.deferredImages[di];
      if (!dImg || !dImg.blob) continue;
      batch.slide.insertImage(dImg.blob)
        .setLeft(pageContentX(dImg.left))
        .setTop(pageContentY(dImg.top))
        .setWidth(dImg.width)
        .setHeight(dImg.height);
      batch.hasPendingSlidesAppWrites = true;
    }
    batch.deferredImages = [];
  }
  return batch.slide;
}

function slidesRgbColor_(hexColor) {
  var hex = String(hexColor || "#000000").replace("#", "").trim();
  if (hex.length === 3) {
    hex = hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
  }
  if (hex.length !== 6) hex = "000000";
  return {
    red: (parseInt(hex.slice(0, 2), 16) || 0) / 255,
    green: (parseInt(hex.slice(2, 4), 16) || 0) / 255,
    blue: (parseInt(hex.slice(4, 6), 16) || 0) / 255
  };
}

function slidesDimensionToPt_(dimension) {
  if (!dimension || typeof dimension.magnitude !== "number") return 0;
  var unit = String(dimension.unit || "EMU").toUpperCase();
  if (unit === "PT") return dimension.magnitude;
  if (unit === "EMU") return dimension.magnitude / 12700;
  return dimension.magnitude;
}

function slidesBoxTransform_(left, top, targetW, targetH, baseW, baseH, rotation) {
  var sx = baseW > 0 ? targetW / baseW : 1;
  var sy = baseH > 0 ? targetH / baseH : 1;
  var deg = Number(rotation) || 0;
  if (!deg) {
    return {
      scaleX: sx,
      scaleY: sy,
      shearX: 0,
      shearY: 0,
      translateX: left,
      translateY: top,
      unit: "PT"
    };
  }
  var radians = deg * Math.PI / 180;
  var cos = Math.cos(radians);
  var sin = Math.sin(radians);
  var scaleX = sx * cos;
  var shearX = -sy * sin;
  var shearY = sx * sin;
  var scaleY = sy * cos;
  var cx = left + targetW / 2;
  var cy = top + targetH / 2;
  var halfBaseW = baseW / 2;
  var halfBaseH = baseH / 2;
  return {
    scaleX: scaleX,
    scaleY: scaleY,
    shearX: shearX,
    shearY: shearY,
    translateX: cx - (scaleX * halfBaseW + shearX * halfBaseH),
    translateY: cy - (shearY * halfBaseW + scaleY * halfBaseH),
    unit: "PT"
  };
}

function ensureMapGlyphTemplateInfo_(batch, alternateText) {
  alternateText = alternateText || NEPA_MAP_GLYPH_TEMPLATE_ALT_TEXT;
  if (!batch.glyphTemplates) {
    batch.glyphTemplates = {};
    var presData = Slides.Presentations.get(batch.presentationId);
    var slides = presData && Array.isArray(presData.slides) ? presData.slides : [];
    var targetSlide = null;
    for (var s = 0; s < slides.length; s++) {
      if (slides[s].objectId === batch.slideObjectId) {
        targetSlide = slides[s];
        break;
      }
    }
    if (!targetSlide && slides.length) targetSlide = slides[0];
    var elements = targetSlide && Array.isArray(targetSlide.pageElements) ? targetSlide.pageElements : [];
    for (var e = 0; e < elements.length; e++) {
      var el = elements[e];
      var key = el.title || el.description || "";
      if (!key) continue;
      if (key === NEPA_MAP_GLYPH_TEMPLATE_ALT_TEXT || key === NEPA_MAP_LEGEND_GLYPH_TEMPLATE_ALT_TEXT) {
        var textElements = el.shape && el.shape.text && Array.isArray(el.shape.text.textElements)
          ? el.shape.text.textElements
          : [];
        var plainText = textElements.map(function(te) {
          return te.textRun && te.textRun.content || "";
        }).join("").replace(/\n$/, "");
        var rawW = slidesDimensionToPt_(el.size && el.size.width);
        var rawH = slidesDimensionToPt_(el.size && el.size.height);
        batch.glyphTemplates[key] = {
          objectId: el.objectId,
          baseWidthPt: rawW > 0 ? rawW : 10,
          baseHeightPt: rawH > 0 ? rawH : 10,
          hasText: plainText.length > 0
        };
      }
    }
  }
  return batch.glyphTemplates[alternateText] || null;
}

function batchInsertMapLine_(batch, first, second, color, weight, dashStyle) {
  var x1 = pageContentX(first.x);
  var y1 = pageContentY(first.y);
  var x2 = pageContentX(second.x);
  var y2 = pageContentY(second.y);
  var dx = x2 - x1;
  var dy = y2 - y1;
  if (dx === 0 && dy === 0) return;
  var lineId = nextMapVectorObjectId_(batch, "l");
  var strokeWeight = Number(weight) > 0 ? Number(weight) : 1;
  var lineProps = {
    lineFill: {
      solidFill: {
        color: { rgbColor: slidesRgbColor_(color) }
      }
    },
    weight: { magnitude: strokeWeight, unit: "PT" }
  };
  var lineFields = "lineFill.solidFill.color,weight";
  if (dashStyle && typeof SlidesApp !== "undefined" && SlidesApp.DashStyle &&
      SlidesApp.DashStyle[dashStyle]) {
    lineProps.dashStyle = String(dashStyle);
    lineFields += ",dashStyle";
  }
  queueMapVectorGroup_(batch, [
    {
      createLine: {
        objectId: lineId,
        category: "STRAIGHT",
        elementProperties: {
          pageObjectId: batch.slideObjectId,
          size: {
            width: { magnitude: Math.abs(dx), unit: "PT" },
            height: { magnitude: Math.abs(dy), unit: "PT" }
          },
          transform: {
            scaleX: dx < 0 ? -1 : 1,
            scaleY: dy < 0 ? -1 : 1,
            shearX: 0,
            shearY: 0,
            translateX: x1,
            translateY: y1,
            unit: "PT"
          }
        }
      }
    },
    {
      updateLineProperties: {
        objectId: lineId,
        lineProperties: lineProps,
        fields: lineFields
      }
    }
  ]);
}

function batchDrawMapMarker_(batch, left, top, markerWidth, markerHeight, shapeType, markerStyleValue) {
  var shapeId = nextMapVectorObjectId_(batch, "m");
  var targetLeft = pageContentX(left);
  var targetTop = pageContentY(top);
  var rotation = Number(markerStyleValue.rotation) || 0;
  var fillObj = {
    solidFill: {
      color: { rgbColor: slidesRgbColor_(markerStyleValue.color || "#666666") }
    }
  };
  var shapeFields = "shapeBackgroundFill.solidFill.color";
  if (markerStyleValue.fillAlpha !== undefined) {
    fillObj.solidFill.alpha = Math.max(0, Math.min(1, markerStyleValue.fillAlpha / 255));
    shapeFields += ",shapeBackgroundFill.solidFill.alpha";
  }
  var outlineColor = markerStyleValue.outlineColor || markerStyleValue.color || "#FFFFFF";
  var outlineWeight = markerStyleValue.outlineWidth || markerStyleValue.weight || 0.75;
  shapeFields += ",outline.outlineFill.solidFill.color,outline.weight";
  queueMapVectorGroup_(batch, [
    {
      createShape: {
        objectId: shapeId,
        shapeType: String(shapeType || "ELLIPSE"),
        elementProperties: {
          pageObjectId: batch.slideObjectId,
          size: {
            width: { magnitude: markerWidth, unit: "PT" },
            height: { magnitude: markerHeight, unit: "PT" }
          },
          transform: slidesBoxTransform_(
            targetLeft, targetTop, markerWidth, markerHeight, markerWidth, markerHeight, rotation
          )
        }
      }
    },
    {
      updateShapeProperties: {
        objectId: shapeId,
        shapeProperties: {
          shapeBackgroundFill: fillObj,
          outline: {
            outlineFill: {
              solidFill: { color: { rgbColor: slidesRgbColor_(outlineColor) } }
            },
            weight: { magnitude: outlineWeight, unit: "PT" }
          }
        },
        fields: shapeFields
      }
    }
  ]);
}

function batchDrawMapGlyph_(batch, left, top, boxWidth, boxHeight, size, glyphStyle) {
  var templateInfo = ensureMapGlyphTemplateInfo_(batch, NEPA_MAP_GLYPH_TEMPLATE_ALT_TEXT);
  if (!templateInfo) {
    if (batch.slide && typeof batch.slide.getPageElements === "function") {
      throw new Error(
        'The map slide is missing its "' +
        NEPA_MAP_GLYPH_TEMPLATE_ALT_TEXT +
        '" text box template.'
      );
    }
    return false;
  }
  var glyphBoxId = nextMapVectorObjectId_(batch, "g");
  var duplicateMap = {};
  duplicateMap[templateInfo.objectId] = glyphBoxId;
  var baseWidthPt = templateInfo.baseWidthPt > 0 ? templateInfo.baseWidthPt : boxWidth;
  var baseHeightPt = templateInfo.baseHeightPt > 0 ? templateInfo.baseHeightPt : boxHeight;
  var textStyle = {
    fontFamily: glyphStyle.fontFamily || NEPA_MAP_TURTLE_FONT_FAMILY,
    fontSize: { magnitude: size, unit: "PT" },
    foregroundColor: {
      opaqueColor: { rgbColor: slidesRgbColor_(glyphStyle.color || "#FF7100") }
    }
  };
  var textFields = "fontFamily,fontSize,foregroundColor";
  if (glyphStyle.bold) {
    textStyle.bold = true;
    textFields += ",bold";
  }
  var requests = [
    {
      duplicateObject: {
        objectId: templateInfo.objectId,
        objectIds: duplicateMap
      }
    },
    {
      updatePageElementTransform: {
        objectId: glyphBoxId,
        applyMode: "ABSOLUTE",
        transform: slidesBoxTransform_(
          pageContentX(left),
          pageContentY(top),
          boxWidth,
          boxHeight,
          baseWidthPt,
          baseHeightPt,
          Number(glyphStyle.rotation) || 0
        )
      }
    }
  ];
  if (templateInfo.hasText) {
    requests.push({
      deleteText: {
        objectId: glyphBoxId,
        textRange: { type: "ALL" }
      }
    });
  }
  requests.push(
    {
      insertText: {
        objectId: glyphBoxId,
        insertionIndex: 0,
        text: String(glyphStyle.glyph || "")
      }
    },
    {
      updateShapeProperties: {
        objectId: glyphBoxId,
        shapeProperties: {
          shapeBackgroundFill: { propertyState: "NOT_RENDERED" },
          contentAlignment: "MIDDLE"
        },
        fields: "shapeBackgroundFill.propertyState,contentAlignment"
      }
    },
    {
      updateTextStyle: {
        objectId: glyphBoxId,
        textRange: { type: "ALL" },
        style: textStyle,
        fields: textFields
      }
    },
    {
      updateParagraphStyle: {
        objectId: glyphBoxId,
        textRange: { type: "ALL" },
        style: { alignment: "CENTER" },
        fields: "alignment"
      }
    },
    {
      updatePageElementAltText: {
        objectId: glyphBoxId,
        title: "",
        description: ""
      }
    }
  );
  queueMapVectorGroup_(batch, requests);
  return true;
}

var NEPA_WEB_MERCATOR_RADIUS_M = 6378137;
var NEPA_WEB_MERCATOR_MAX_LAT = 85.05112877980659;

function lngToWebMercatorX_(lng) {
  return NEPA_WEB_MERCATOR_RADIUS_M * (Number(lng) * Math.PI / 180);
}

function latToWebMercatorY_(lat) {
  var clamped = Math.max(-NEPA_WEB_MERCATOR_MAX_LAT,
    Math.min(NEPA_WEB_MERCATOR_MAX_LAT, Number(lat)));
  return NEPA_WEB_MERCATOR_RADIUS_M *
    Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI / 360)));
}

function webMercatorXToLng_(x) {
  return (Number(x) / NEPA_WEB_MERCATOR_RADIUS_M) * 180 / Math.PI;
}

function webMercatorYToLat_(y) {
  return (2 * Math.atan(Math.exp(Number(y) / NEPA_WEB_MERCATOR_RADIUS_M)) -
    Math.PI / 2) * 180 / Math.PI;
}

function isGeographicMapBbox_(bbox) {
  return Array.isArray(bbox) && bbox.length >= 4 &&
    isFinite(bbox[0]) && isFinite(bbox[1]) && isFinite(bbox[2]) && isFinite(bbox[3]) &&
    bbox[0] >= -180 && bbox[2] <= 180 && bbox[2] > bbox[0] &&
    bbox[1] >= -NEPA_WEB_MERCATOR_MAX_LAT && bbox[3] <= NEPA_WEB_MERCATOR_MAX_LAT &&
    bbox[3] > bbox[1];
}

var NEPA_WEBMERCATOR_BOUNDS_CACHE_ = { key: "", value: null };

function webMercatorMapBounds_(bbox, width, height) {
  var key = bbox[0] + "," + bbox[1] + "," + bbox[2] + "," + bbox[3] + "|" + width + "|" + height;
  if (NEPA_WEBMERCATOR_BOUNDS_CACHE_.key === key && NEPA_WEBMERCATOR_BOUNDS_CACHE_.value) {
    return NEPA_WEBMERCATOR_BOUNDS_CACHE_.value;
  }
  var xMin = lngToWebMercatorX_(bbox[0]);
  var xMax = lngToWebMercatorX_(bbox[2]);
  var yMin = latToWebMercatorY_(bbox[1]);
  var yMax = latToWebMercatorY_(bbox[3]);
  var targetAspect = width > 0 && height > 0 ? width / height : 0;
  var mercWidth = xMax - xMin;
  var mercHeight = yMax - yMin;
  if (targetAspect > 0 && mercWidth > 0 && mercHeight > 0) {
    var currentAspect = mercWidth / mercHeight;
    if (currentAspect > targetAspect) {
      var adjustedHeight = mercWidth / targetAspect;
      var centerY = (yMin + yMax) / 2;
      yMin = centerY - adjustedHeight / 2;
      yMax = centerY + adjustedHeight / 2;
    } else if (currentAspect < targetAspect) {
      var adjustedWidth = mercHeight * targetAspect;
      var centerX = (xMin + xMax) / 2;
      xMin = centerX - adjustedWidth / 2;
      xMax = centerX + adjustedWidth / 2;
    }
  }
  var bounds = {
    xMin: xMin,
    yMin: yMin,
    xMax: xMax,
    yMax: yMax,
    invX: (xMax - xMin) !== 0 ? width / (xMax - xMin) : 0,
    invY: (yMax - yMin) !== 0 ? height / (yMax - yMin) : 0
  };
  NEPA_WEBMERCATOR_BOUNDS_CACHE_.key = key;
  NEPA_WEBMERCATOR_BOUNDS_CACHE_.value = bounds;
  return bounds;
}

function mapCoordinateToSlide(coordinate, bbox, width, height) {
  if (isGeographicMapBbox_(bbox) &&
      Math.abs(coordinate[1]) <= NEPA_WEB_MERCATOR_MAX_LAT) {
    var bounds = webMercatorMapBounds_(bbox, width, height);
    return {
      x: (lngToWebMercatorX_(coordinate[0]) - bounds.xMin) * bounds.invX,
      y: height - ((latToWebMercatorY_(coordinate[1]) - bounds.yMin) * bounds.invY)
    };
  }
  return {
    x: (coordinate[0] - bbox[0]) / (bbox[2] - bbox[0]) * width,
    y: height - ((coordinate[1] - bbox[1]) / (bbox[3] - bbox[1]) * height)
  };
}

function slidePointToLonLat_(x, y, bbox, width, height) {
  if (isGeographicMapBbox_(bbox)) {
    var bounds = webMercatorMapBounds_(bbox, width, height);
    var mercX = bounds.xMin + (x / width) * (bounds.xMax - bounds.xMin);
    var mercY = bounds.yMax - (y / height) * (bounds.yMax - bounds.yMin);
    return [webMercatorXToLng_(mercX), webMercatorYToLat_(mercY)];
  }
  return [
    bbox[0] + (x / width) * (bbox[2] - bbox[0]),
    bbox[3] - (y / height) * (bbox[3] - bbox[1])
  ];
}



function mapLegendCellForIndex(index, total, columns) {
  var rows = Math.ceil(total / columns);
  return {
    row: index % rows,
    column: Math.floor(index / rows)
  };
}

function addMapLegend(slide, layers, width, height) {
  if (!layers.length) return;
  var columns = 3;
  var rows = Math.ceil(layers.length / columns);
  var rowHeight = 10;
  var panelHeight = 8 + rows * rowHeight;
  var panelY = height - panelHeight;
  var panel = slide.insertShape(SlidesApp.ShapeType.RECTANGLE,
    pageContentX(0), pageContentY(panelY), width, panelHeight);
  panel.getFill().setSolidFill("#FFFFFF", 0.88);
  panel.getBorder().getLineFill().setSolidFill("#333333");
  panel.getBorder().setWeight(0.5);
  var columnWidth = width / columns;
  for (var i = 0; i < layers.length; i++) {
    var cell = mapLegendCellForIndex(i, layers.length, columns);
    var x = 7 + cell.column * columnWidth;
    var y = panelY + 4 + cell.row * rowHeight;
    var symbol = layers[i].symbol;
    var chipY = y + (rowHeight - 7) / 2;
    if (symbol.kind === "image") {
      var legendBlob = Utilities.newBlob(
        Utilities.base64Decode(symbol.imageData),
        symbol.contentType,
        "nepa-legend-" + i + ".png"
      );
      var imgWidth = symbol.width || 10;
      var imgHeight = symbol.height || 10;
      var legendImage = slide.insertImage(legendBlob);
      legendImage.setLeft(pageContentX(x + (10 - imgWidth) / 2))
        .setTop(pageContentY(y + (rowHeight - imgHeight) / 2))
        .setWidth(imgWidth).setHeight(imgHeight);
    } else if (symbol.kind === "marker-fill") {
      var fillMarker = symbol.markerFill;
      if (symbol.polygonOutline && !fillMarker.glyph) {
        var outlineFrame = slide.insertShape(SlidesApp.ShapeType.RECTANGLE,
          pageContentX(x + 1), pageContentY(y + 1.5), 8, 7);
        outlineFrame.getFill().setTransparent();
        outlineFrame.getBorder().getLineFill().setSolidFill(symbol.polygonOutline.color);
        outlineFrame.getBorder().setWeight(symbol.polygonOutline.width);
      }
      if (fillMarker.glyph) {
        drawLegendGlyphTextBox(slide, x, y, fillMarker.glyph, {
          fontFamily: fillMarker.fontFamily,
          color: fillMarker.color,
          bold: fillMarker.bold,
          rotation: fillMarker.rotation,
          glyphSize: legendGlyphFontSize(layers[i].label, symbol.polygonOutline)
        }, symbol.polygonOutline, {
          standardTextbox: shouldUseStandardLegendGlyphTextbox(layers[i].label),
          compactGlyphBox: usesCompactLegendGlyphBox(layers[i].label)
        });
      } else {
        drawLegendMarker(slide,
          x + (symbol.polygonOutline ? 1.5 : 2),
          y + (rowHeight - 7) / 2, fillMarker, 7);
      }
    } else if (symbol.kind === "dot-line") {
      (symbol.dotOffsets || [1, 5, 9]).forEach(function(offset) {
        drawLegendMarker(slide, x + offset, y + (rowHeight - 3.5) / 2, {
          shape: "ELLIPSE",
          color: symbol.color,
          outlineColor: symbol.color,
          outlineWidth: 0.4
        }, 3.5);
      });
    } else if (symbol.kind === "glyph-line") {
      drawLegendGlyphTextBox(slide, x, y, symbol.glyph, {
        fontFamily: symbol.fontFamily,
        color: symbol.color,
        bold: symbol.bold,
        glyphSize: legendGlyphFontSize(layers[i].label)
      }, null, {
        standardTextbox: shouldUseStandardLegendGlyphTextbox(layers[i].label),
        compactGlyphBox: usesCompactLegendGlyphBox(layers[i].label)
      });
    } else if (symbol.kind === "glyph-point") {
      drawLegendGlyphTextBox(slide, x, y, symbol.glyph, {
        fontFamily: symbol.fontFamily,
        color: symbol.color,
        bold: symbol.bold,
        rotation: symbol.rotation,
        glyphSize: legendGlyphFontSize(layers[i].label)
      }, null, {
        standardTextbox: shouldUseStandardLegendGlyphTextbox(layers[i].label),
        compactGlyphBox: usesCompactLegendGlyphBox(layers[i].label)
      });
    } else if (symbol.kind === "line") {
      var line = slide.insertLine(SlidesApp.LineCategory.STRAIGHT,
        pageContentX(x), pageContentY(y + rowHeight / 2),
        pageContentX(x + 10), pageContentY(y + rowHeight / 2));
      line.getLineFill().setSolidFill(symbol.color);
      line.setWeight(Math.max(1, Math.min(3.5, symbol.weight || 1)));
      if (symbol.dashStyle) line.setDashStyle(SlidesApp.DashStyle[symbol.dashStyle]);
    } else {
      var shapeType = symbol.kind === "point"
        ? mapSlideShapeType(symbol.shape || "ELLIPSE")
        : SlidesApp.ShapeType.RECTANGLE;
      var pointWidth = symbol.width || symbol.size || 7;
      var pointHeight = symbol.height || symbol.size || 7;
      var pointScale = Math.min(1, NEPA_MAP_MAX_POINT_SYMBOL_SIZE_PT /
        Math.max(pointWidth, pointHeight));
      var chipWidth = symbol.kind === "point" ? pointWidth * pointScale : 10;
      var chipHeight = symbol.kind === "point" ? pointHeight * pointScale : 7;
      var pointLeft = x + (10 - chipWidth) / 2;
      var pointTop = y + (rowHeight - chipHeight) / 2;
      var swatch = slide.insertShape(shapeType,
        pageContentX(pointLeft), pageContentY(pointTop), chipWidth, chipHeight);
      if (symbol.kind === "polygon-outline" || symbol.kind === "polygon-hatch" ||
          symbol.kind === "polygon-dot") {
        swatch.getFill().setTransparent();
      } else if (symbol.fillAlpha !== undefined) {
        swatch.getFill().setSolidFill(symbol.color, Math.max(0, Math.min(1, symbol.fillAlpha / 255)));
      } else {
        swatch.getFill().setSolidFill(symbol.color);
      }
      swatch.getBorder().getLineFill().setSolidFill(symbol.outlineColor || symbol.color);
      swatch.getBorder().setWeight(Math.min(1.5, symbol.weight || 0.75));
      if (symbol.dashStyle && SlidesApp.DashStyle && SlidesApp.DashStyle[symbol.dashStyle] &&
          typeof swatch.getBorder().setDashStyle === "function") {
        swatch.getBorder().setDashStyle(SlidesApp.DashStyle[symbol.dashStyle]);
      }
      if (symbol.rotation) swatch.setRotation(symbol.rotation);
      if (symbol.kind === "polygon-dot") {
        [
          [1.5, chipY + 0.5],
          [7, chipY + 0.5],
          [4.25, chipY + 2.75],
          [1.5, chipY + 5],
          [7, chipY + 5]
        ].forEach(function(position) {
          drawLegendMarker(slide, x + position[0], position[1], {
            shape: "ELLIPSE",
            color: symbol.color,
            outlineColor: symbol.color,
            outlineWidth: 0.4
          }, 1.5);
        });
      }
      if (symbol.kind === "polygon-hatch") {
        if (symbol.fillStyle === "esriSFSVertical") {
          [3, 6, 9].forEach(function(offset) {
            var verticalHatch = slide.insertLine(SlidesApp.LineCategory.STRAIGHT,
              pageContentX(x + offset), pageContentY(chipY + 1),
              pageContentX(x + offset), pageContentY(chipY + 6));
            verticalHatch.getLineFill().setSolidFill(symbol.color);
            verticalHatch.setWeight(0.8);
          });
        } else if (symbol.fillStyle === "esriSFSHorizontal") {
          [chipY + 2, chipY + 4, chipY + 6].forEach(function(hatchY) {
            var horizontalHatch = slide.insertLine(SlidesApp.LineCategory.STRAIGHT,
              pageContentX(x + 1), pageContentY(hatchY),
              pageContentX(x + 9), pageContentY(hatchY));
            horizontalHatch.getLineFill().setSolidFill(symbol.color);
            horizontalHatch.setWeight(0.8);
          });
        } else {
          var hatchDirections = symbol.fillStyle === "esriSFSDiagonalCross" ? [-1, 1] : [1];
          if (symbol.fillStyle === "esriSFSBackwardDiagonal") hatchDirections = [-1];
          hatchDirections.forEach(function(direction) {
            var hatch = slide.insertLine(SlidesApp.LineCategory.STRAIGHT,
              pageContentX(x + 1), pageContentY(chipY + (direction < 0 ? 6 : 1)),
              pageContentX(x + 9), pageContentY(chipY + (direction < 0 ? 1 : 6)));
            hatch.getLineFill().setSolidFill(symbol.color);
            hatch.setWeight(0.8);
          });
        }
      }
    }
    var label = slide.insertTextBox(layers[i].label,
      pageContentX(x + 14), pageContentY(y), columnWidth - 18, rowHeight);
    label.getFill().setTransparent();
    label.setContentAlignment(SlidesApp.ContentAlignment.MIDDLE);
    label.getText().getTextStyle().setFontFamily("Arial").setFontSize(6);
  }
}

function drawMapGlyphSequence(slide, x, y, glyphs, glyphStyle) {
  var glyphBox = createMapGlyphTextBox(
    slide, glyphs, pageContentX(x), pageContentY(y), 10, 10
  );
  glyphBox.getFill().setTransparent();
  glyphBox.setContentAlignment(SlidesApp.ContentAlignment.MIDDLE);
  var glyphText = glyphBox.getText();
  var textStyle = glyphText.getTextStyle()
    .setFontFamily(glyphStyle.fontFamily || NEPA_MAP_TURTLE_FONT_FAMILY)
    .setFontSize(glyphStyle.glyphSize || 4)
    .setForegroundColor(glyphStyle.color || "#FF7100");
  if (glyphStyle.bold) textStyle.setBold(true);
  glyphText.getParagraphs()[0].getRange().getParagraphStyle()
    .setParagraphAlignment(SlidesApp.ParagraphAlignment.CENTER);
  if (glyphStyle.rotation) glyphBox.setRotation(glyphStyle.rotation);
  return glyphBox;
}

function drawLegendGlyphTextBox(slide, x, y, glyph, glyphStyle, outline, options) {
  options = options || {};
  var boxWidth = 0.14 * 72;
  var boxHeight = 0.1 * 72;
  if (options.compactGlyphBox) {
    boxWidth = 0.15 * 72;
    boxHeight = 0.15 * 72;
  }
  var boxOffsetX = (10 - boxWidth) / 2;
  var boxOffsetY = (10 - boxHeight) / 2;
  var glyphBox = createMapGlyphTextBox(
    slide,
    glyph,
    pageContentX(x + boxOffsetX),
    pageContentY(y + boxOffsetY),
    boxWidth,
    boxHeight,
    NEPA_MAP_LEGEND_GLYPH_TEMPLATE_ALT_TEXT,
    true
  );
  var actualBoxWidth = typeof glyphBox.getWidth === "function"
    ? glyphBox.getWidth()
    : boxWidth;
  var actualBoxHeight = typeof glyphBox.getHeight === "function"
    ? glyphBox.getHeight()
    : boxHeight;
  if (typeof glyphBox.setLeft === "function") {
    glyphBox.setLeft(pageContentX(x + (10 - actualBoxWidth) / 2));
  }
  if (typeof glyphBox.setTop === "function") {
    glyphBox.setTop(pageContentY(y + (10 - actualBoxHeight) / 2));
  }
  glyphBox.getFill().setTransparent();
  glyphBox.setContentAlignment(SlidesApp.ContentAlignment.MIDDLE);
  if (outline) {
    glyphBox.getBorder().getLineFill().setSolidFill(outline.color);
    glyphBox.getBorder().setWeight(Math.min(1, outline.width || 0.5));
  }
  var glyphText = glyphBox.getText();
  var textStyle = glyphText.getTextStyle()
    .setFontFamily(glyphStyle.fontFamily || NEPA_MAP_TURTLE_FONT_FAMILY)
    .setFontSize(Math.max(1, Math.min(9,
      glyphStyle.glyphSize || (outline ? 8 : 7))))
    .setForegroundColor(glyphStyle.color || "#FF7100");
  if (glyphStyle.bold) textStyle.setBold(true);
  var paragraphStyle = glyphText.getParagraphs()[0].getRange().getParagraphStyle();
  paragraphStyle.setParagraphAlignment(SlidesApp.ParagraphAlignment.CENTER)
    .setSpaceAbove(0).setSpaceBelow(0);
  if (glyphStyle.rotation) glyphBox.setRotation(glyphStyle.rotation);
  return glyphBox;
}

function legendGlyphFontSize(label, outline) {
  var sizes = {
    "Nature Area": 6,
    "Wildlife Sanctuary": 7,
    "State Forest": 6,
    "State Park": 7,
    "Wildlife Center": 6,
    "High Box Turtle Crossing Risk": 7,
    "High Box Turt Crossing Risk": 7,
    "Cemeteries Point": 7,
    "USGS Cemeteries": 7,
    "LWCF Projects": 7
  };
  var size = sizes[label] || (outline ? 7 : 7);
  return Math.max(1, Math.min(9, size));
}

function usesCompactLegendGlyphBox(label) {
  return [
    "LWCF Projects",
    "High Box Turtle Crossing Risk",
    "High Box Turt Crossing Risk"
  ].indexOf(label) !== -1;
}

function shouldUseStandardLegendGlyphTextbox() {
  return false;
}

function prepareNepaMapSlide(presentation, oldSlides) {
  var mapGlyphTemplate = findMapGlyphTextBoxTemplateEntry(
    oldSlides, NEPA_MAP_GLYPH_TEMPLATE_ALT_TEXT
  );
  var legendGlyphTemplate = findMapGlyphTextBoxTemplateEntry(
    oldSlides, NEPA_MAP_LEGEND_GLYPH_TEMPLATE_ALT_TEXT
  );
  var templateEntry = mapGlyphTemplate && legendGlyphTemplate &&
    mapGlyphTemplate.slide === legendGlyphTemplate.slide
    ? {
      slide: mapGlyphTemplate.slide,
      elements: [mapGlyphTemplate, legendGlyphTemplate]
    }
    : null;
  if (!templateEntry) {
    var canInspectSlides = oldSlides.some(function(slide) {
      return slide && typeof slide.getPageElements === "function";
    });
    if (canInspectSlides) {
      throw new Error(
        'The Slides template must contain text boxes with alternate text "' +
        NEPA_MAP_GLYPH_TEMPLATE_ALT_TEXT + '" and "' +
        NEPA_MAP_LEGEND_GLYPH_TEMPLATE_ALT_TEXT + '" on the same slide.'
      );
    }
    oldSlides.forEach(function(oldSlide) { oldSlide.remove(); });
    return presentation.appendSlide(SlidesApp.PredefinedLayout.BLANK);
  }

  var slide = templateEntry.slide;
  slide.getPageElements().forEach(function(element) {
    var isTemplate = templateEntry.elements.some(function(template) {
      return element === template.pageElement ||
        (template.objectId &&
          typeof element.getObjectId === "function" &&
          element.getObjectId() === template.objectId);
    });
    if (!isTemplate) element.remove();
  });
  oldSlides.forEach(function(oldSlide) {
    if (oldSlide !== slide) oldSlide.remove();
  });
  return slide;
}

function findMapGlyphTextBoxTemplateEntry(slides, alternateText) {
  alternateText = alternateText || NEPA_MAP_GLYPH_TEMPLATE_ALT_TEXT;
  for (var slideIndex = 0; slideIndex < slides.length; slideIndex++) {
    var slide = slides[slideIndex];
    if (!slide || typeof slide.getPageElements !== "function") continue;
    var pageElements = slide.getPageElements();
    for (var elementIndex = 0; elementIndex < pageElements.length; elementIndex++) {
      var element = pageElements[elementIndex];
      var title = typeof element.getTitle === "function" ? element.getTitle() : "";
      var description = typeof element.getDescription === "function"
        ? element.getDescription()
        : "";
      if (title !== alternateText && description !== alternateText) continue;
      var shape = typeof element.asShape === "function" ? element.asShape() : element;
      if (typeof shape.getText === "function" &&
          typeof shape.duplicate === "function") {
        return {
          slide: slide,
          pageElement: element,
          objectId: typeof element.getObjectId === "function"
            ? element.getObjectId()
            : null,
          shape: shape
        };
      }
    }
  }
  return null;
}

function createMapGlyphTextBox(
    slide, text, left, top, width, height, alternateText, preserveTemplateSize) {
  var templateKey = alternateText || NEPA_MAP_GLYPH_TEMPLATE_ALT_TEXT;
  var slideCache = NEPA_SLIDE_GLYPH_TEMPLATE_CACHE && slide && typeof slide === "object"
    ? NEPA_SLIDE_GLYPH_TEMPLATE_CACHE.get(slide)
    : null;
  var templateEntry = slideCache && Object.prototype.hasOwnProperty.call(slideCache, templateKey)
    ? slideCache[templateKey]
    : findMapGlyphTextBoxTemplateEntry([slide], templateKey);
  if (templateEntry && NEPA_SLIDE_GLYPH_TEMPLATE_CACHE && slide && typeof slide === "object") {
    if (!slideCache) {
      slideCache = {};
      NEPA_SLIDE_GLYPH_TEMPLATE_CACHE.set(slide, slideCache);
    }
    slideCache[templateKey] = templateEntry;
  }
  if (!templateEntry) {
    if (typeof slide.getPageElements === "function") {
      throw new Error(
        'The map slide is missing its "' +
        templateKey +
        '" text box template.'
      );
    }
    return slide.insertTextBox(text, left, top, width, height);
  }
  var glyphPageElement = templateEntry.shape.duplicate();
  var glyphBox = typeof glyphPageElement.asShape === "function"
    ? glyphPageElement.asShape()
    : glyphPageElement;
  glyphBox.setLeft(left);
  glyphBox.setTop(top);
  if (!preserveTemplateSize) {
    glyphBox.setWidth(width);
    glyphBox.setHeight(height);
  }
  glyphBox.getText().setText(text);
  if (typeof glyphBox.setTitle === "function") glyphBox.setTitle("");
  if (typeof glyphBox.setDescription === "function") glyphBox.setDescription("");
  return glyphBox;
}

function drawLegendMarker(slide, x, y, markerStyle, size) {
  size = Math.min(NEPA_MAP_MAX_POINT_SYMBOL_SIZE_PT, size);
  var shapeType = markerStyle.shape === "TRIANGLE"
    ? SlidesApp.ShapeType.TRIANGLE : SlidesApp.ShapeType.ELLIPSE;
  var marker = slide.insertShape(shapeType,
    pageContentX(x), pageContentY(y), size, size);
  marker.getFill().setSolidFill(markerStyle.color || "#666666");
  marker.getBorder().getLineFill().setSolidFill(
    markerStyle.outlineColor || markerStyle.color || "#666666"
  );
  marker.getBorder().setWeight(markerStyle.outlineWidth || 0.4);
  if (markerStyle.rotation) marker.setRotation(markerStyle.rotation);
}

function drawMapScaleStrip(slide, bbox, width, height) {
  var layout = getNepaMapLayout();
  var mapWidthInches = width / 72;
  var scaleHeight = layout.scaleStripHeight;
  var strip = slide.insertShape(SlidesApp.ShapeType.RECTANGLE,
    pageContentX(0), pageContentY(height), width, scaleHeight);
  strip.getFill().setSolidFill("#FFFFFF");
  strip.getBorder().getLineFill().setSolidFill("#000000");
  var metersPerInch = calculateMapScaleMetersPerInch(bbox, mapWidthInches);
  var formattedScale = Math.round(metersPerInch).toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  var textY = height + (0.02 * 72);
  var text = slide.insertTextBox('1" = ' + formattedScale + " meters",
    pageContentX(10), pageContentY(textY), 200, scaleHeight);
  text.setContentAlignment(SlidesApp.ContentAlignment.MIDDLE);
  text.getText().getTextStyle().setFontSize(7).setBold(true).setFontFamily("Arial");

  var allowedSegments = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];
  var segmentMeters = 10;
  var maxSegmentWidthPt = 60;
  for (var i = allowedSegments.length - 1; i >= 0; i--) {
    if ((allowedSegments[i] / metersPerInch) * 72 <= maxSegmentWidthPt) {
      segmentMeters = allowedSegments[i];
      break;
    }
  }
  var segments = 4;
  var segmentWidth = (segmentMeters / metersPerInch) * 72;
  var segmentHeight = 6;
  var startX = width - (segments * segmentWidth) - 30;
  var startY = height + (scaleHeight / 2) - (segmentHeight / 2) + 2;
  var labelY = startY - 13.44;
  for (var segment = 0; segment < segments; segment++) {
    var rect = slide.insertShape(SlidesApp.ShapeType.RECTANGLE,
      pageContentX(startX + segment * segmentWidth), pageContentY(startY), segmentWidth, segmentHeight);
    rect.getBorder().getLineFill().setSolidFill("#000000");
    rect.getBorder().setWeight(0.75);
    rect.getFill().setSolidFill(segment % 2 === 0 ? "#000000" : "#FFFFFF");
    var labelBox = slide.insertTextBox(String(segment * segmentMeters),
      pageContentX(startX + segment * segmentWidth - 15), pageContentY(labelY), 30, 15);
    labelBox.getText().getTextStyle().setFontSize(5).setFontFamily("Arial");
    labelBox.getText().getParagraphs()[0].getRange().getParagraphStyle()
      .setParagraphAlignment(SlidesApp.ParagraphAlignment.CENTER);
  }
  var finalLabel = slide.insertTextBox(String(segments * segmentMeters) + " meters",
    pageContentX(startX + segments * segmentWidth - 27.5), pageContentY(labelY), 55, 15);
  finalLabel.getText().getTextStyle().setFontSize(5).setFontFamily("Arial");
  finalLabel.getText().getParagraphs()[0].getRange().getParagraphStyle()
    .setParagraphAlignment(SlidesApp.ParagraphAlignment.CENTER);
}

function calculateMapScaleMetersPerInch(bbox, mapWidthInches) {
  var proj4Api = getMapProj4_();
  var centerLatitude = webMercatorYToLat_(
    (latToWebMercatorY_(bbox[1]) + latToWebMercatorY_(bbox[3])) / 2
  );
  var west = proj4Api("EPSG:4326", "EPSG:26917", [bbox[0], centerLatitude]);
  var east = proj4Api("EPSG:4326", "EPSG:26917", [bbox[2], centerLatitude]);
  var totalWidthMeters = Math.hypot(east[0] - west[0], east[1] - west[1]);
  return totalWidthMeters / mapWidthInches;
}

function drawMapViewportFrame(slide, width, height) {
  var frame = slide.insertShape(SlidesApp.ShapeType.RECTANGLE,
    pageContentX(0), pageContentY(0), width, height);
  frame.getFill().setTransparent();
  frame.getBorder().getLineFill().setSolidFill("#333333");
  frame.getBorder().setWeight(0.5);
}

function addNepaMapFooter(slide, analysis, warnings, mapTitleOverride, prefetchedAssets) {
  var layout = getNepaMapLayout();
  var width = layout.width;
  var mapHeight = layout.height;
  var footerY = layout.footerY;
  var footerHeight = layout.footerHeight;
  var outer = slide.insertShape(SlidesApp.ShapeType.RECTANGLE,
    pageContentX(0), pageContentY(0), width, layout.outerHeight);
  outer.getFill().setTransparent();
  outer.getBorder().getLineFill().setSolidFill("#000000");
  outer.getBorder().setWeight(1.25);
  var footer = slide.insertShape(SlidesApp.ShapeType.RECTANGLE,
    pageContentX(0), pageContentY(footerY), width, footerHeight);
  footer.getFill().setSolidFill("#FFFFFF");
  footer.getBorder().getLineFill().setSolidFill("#000000");

  var counties = analysis.metadata.countyNames || [];
  if (!prefetchedAssets) {
    var footerSpecs = [{
      kind: "imageGet",
      key: "footerLogo",
      url: NEPA_MAP_FOOTER_LOGO_URL
    }];
    var footerInsetSpec = buildCountyInsetExportSpec_(counties);
    footerSpecs.push({
      kind: "arcgisExport",
      key: "countyInset",
      serviceUrl: footerInsetSpec.serviceUrl,
      params: footerInsetSpec.params
    });
    prefetchedAssets = prefetchMapImageBatch_(footerSpecs);
  }
  var leftSectionX = 90;
  var rightSectionX = width - 150;
  var logoLayer = {
    name: "WVDOH logo",
    longName: "Map footer logo",
    source: NEPA_MAP_FOOTER_LOGO_URL
  };
  try {
    var prefetchedLogo = prefetchedAssets && prefetchedAssets.footerLogo;
    var logoResponse;
    if (prefetchedLogo) {
      if (prefetchedLogo.error) throw new Error(prefetchedLogo.error);
      logoResponse = prefetchedLogo.response;
    } else {
      logoResponse = nepaUrlFetch_(logoLayer.source, { muteHttpExceptions: true });
    }
    if (logoResponse.getResponseCode() < 200 || logoResponse.getResponseCode() >= 300) {
      throw new Error("Logo request returned HTTP " + logoResponse.getResponseCode());
    }
    var logoBlob = logoResponse.getBlob();
    if ((logoBlob.getContentType() || "").indexOf("image/") !== 0) {
      throw new Error("Logo request returned " + (logoBlob.getContentType() || "an unknown content type"));
    }
    var logo = slide.insertImage(logoBlob);
    var logoMaxHeight = footerHeight - 12;
    var logoMaxWidth = leftSectionX - 12;
    var logoScale = Math.min(logoMaxWidth / logo.getWidth(), logoMaxHeight / logo.getHeight());
    var logoWidth = logo.getWidth() * logoScale;
    var logoHeight = logo.getHeight() * logoScale;
    logo.setLeft(pageContentX((leftSectionX - logoWidth) / 2))
      .setTop(pageContentY(footerY + (footerHeight - logoHeight) / 2))
      .setWidth(logoWidth).setHeight(logoHeight);
  } catch (error) {
    var logoMessage = error.message || String(error);
    var logoWarning = mapWarning(logoLayer, logoMessage);
    logoWarning.displayName = "Map footer logo";
    warnings.push(logoWarning);
    Logger.log("Map footer logo unavailable (expected at " +
      logoWarning.expectedLocation + "): " + logoMessage);
  }

  var leftRule = slide.insertLine(SlidesApp.LineCategory.STRAIGHT,
    pageContentX(leftSectionX), pageContentY(footerY), pageContentX(leftSectionX), pageContentY(footerY + footerHeight));
  leftRule.getLineFill().setSolidFill("#000000");
  var rightRule = slide.insertLine(SlidesApp.LineCategory.STRAIGHT,
    pageContentX(rightSectionX), pageContentY(footerY), pageContentX(rightSectionX), pageContentY(footerY + footerHeight));
  rightRule.getLineFill().setSolidFill("#000000");

  var mapTitleText = mapTitleOverride || "NEPA Screening Map";
  var mapTitleLineCount = String(mapTitleText).split("\n").length;
  var info = [
    analysis.projectName || NEPA_CONFIG.projectName,
    analysis.stateProjectNumber ? "State Project No. " + analysis.stateProjectNumber : "",
    analysis.federalProjectNumber ? "Federal Project No. " + analysis.federalProjectNumber : "",
    mapTitleText
  ].filter(function(value) { return !!value; }).join("\n");
  var centerX = leftSectionX + 10;
  var centerWidth = rightSectionX - centerX - 10;
  var infoBox = slide.insertTextBox(info, pageContentX(centerX), pageContentY(footerY + 6), centerWidth, footerHeight - 12);
  infoBox.getFill().setTransparent();
  infoBox.setContentAlignment(SlidesApp.ContentAlignment.MIDDLE);
  var infoText = infoBox.getText();
  var lines = info.split("\n");
  var mapTitleParagraphIndex = Math.max(0, lines.length - mapTitleLineCount);
  var longestLineEm = lines.reduce(function(maximum, line) {
    return Math.max(maximum, estimateFooterTextWidthEm(line));
  }, 1);
  var footerFontSize = Math.max(4, Math.min(12, Math.floor((centerWidth - 12) / longestLineEm * 2) / 2));
  infoText.getTextStyle().setFontFamily("Arial").setFontSize(footerFontSize);
  var paragraphs = infoText.getParagraphs();
  for (var paragraphIndex = 0; paragraphIndex < paragraphs.length; paragraphIndex++) {
    paragraphs[paragraphIndex].getRange().getTextStyle()
      .setFontSize(footerFontSize)
      .setBold(paragraphIndex === 0 || paragraphIndex === mapTitleParagraphIndex)
      .setFontFamily("Arial");
  }

  addCountyInset(slide, counties, rightSectionX + 5, footerY + 5, 85, footerHeight - 10,
    warnings, prefetchedAssets && prefetchedAssets.countyInset);
  var countyText = counties.length
    ? counties.join(", ").toUpperCase() : "COUNTY NOT IDENTIFIED";
  var countyInsetLabelText = counties.length
    ? countyText + (counties.length === 1 ? " COUNTY" : " COUNTIES")
    : "COUNTY NOT IDENTIFIED";
  var countyLabelY = footerY + 12 - (0.2 * 72);
  var countyLabel = slide.insertTextBox(countyInsetLabelText,
    pageContentX(rightSectionX + 90), pageContentY(countyLabelY), 60, 25);
  countyLabel.getFill().setTransparent();
  var countyFontSize = counties.length > 1
    ? Math.max(4, Math.min(7, 60 / estimateFooterTextWidthEm(countyInsetLabelText))) : 7;
  countyLabel.getText().getTextStyle().setFontSize(countyFontSize).setBold(true).setFontFamily("Arial");
  drawMapNorthArrow(slide, rightSectionX + 105, footerY + 38, 20, 32);
}

function estimateFooterTextWidthEm(text) {
  var widthEm = 0;
  var narrowCharacters = "ilI.,'!|:;";
  var wideCharacters = "MW@%&mw";
  var uppercaseAndDigits = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  for (var i = 0; i < text.length; i++) {
    var character = text.charAt(i);
    if (narrowCharacters.indexOf(character) !== -1) widthEm += 0.3;
    else if (wideCharacters.indexOf(character) !== -1) widthEm += 0.9;
    else if (character === " ") widthEm += 0.32;
    else if (uppercaseAndDigits.indexOf(character) !== -1) widthEm += 0.65;
    else widthEm += 0.56;
  }
  return widthEm * 1.1;
}

function buildCountyInsetExportSpec_(counties) {
  var uniqueValueInfos = (counties || []).map(function(county) {
    return {
      value: county,
      symbol: {
        type: "esriSFS",
        style: "esriSFSSolid",
        color: [255, 0, 0, 255],
        outline: { type: "esriSLS", style: "esriSLSSolid", color: [0, 0, 0, 255], width: 1.5 }
      }
    };
  });
  var dynamicLayers = [{
    id: 1,
    source: { type: "mapLayer", mapLayerId: 1 },
    drawingInfo: {
      renderer: {
        type: "uniqueValue",
        field1: "NAME",
        fieldDelimiter: ", ",
        defaultSymbol: {
          type: "esriSFS",
          style: "esriSFSNull",
          outline: { type: "esriSLS", style: "esriSLSSolid", color: [0, 0, 0, 255], width: 1.5 }
        },
        uniqueValueInfos: uniqueValueInfos
      }
    }
  }];
  var bbox = "-83.51931787241341,36.88930690440627,-77.72553094737698,41.04425403872816";
  return {
    serviceUrl: NEPA_COUNTY_INSET_SERVICE_URL,
    params: {
      bbox: bbox,
      bboxSR: "4326",
      imageSR: "4326",
      size: "300,300",
      format: "png32",
      transparent: "true",
      dynamicLayers: JSON.stringify(dynamicLayers),
      dpi: "150",
      f: "image"
    }
  };
}

function addCountyInset(slide, counties, x, y, width, height, warnings, prefetchedResult) {
  var layer = {
    name: "County inset map",
    longName: "Map footer county inset",
    source: NEPA_COUNTY_INSET_SERVICE_URL + "/export"
  };
  try {
    var response;
    if (prefetchedResult) {
      if (prefetchedResult.error) throw new Error(prefetchedResult.error);
      response = prefetchedResult.response;
    } else {
      var exportSpec = buildCountyInsetExportSpec_(counties);
      response = fetchArcGisRestResponse(layer.source, exportSpec.params, "image");
    }
    if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) {
      throw new Error("County inset export returned HTTP " + response.getResponseCode());
    }
    var insetBlob = response.getBlob();
    if ((insetBlob.getContentType() || "").indexOf("image/") !== 0) {
      throw new Error("County inset export returned " + (insetBlob.getContentType() || "an unknown content type"));
    }
    insetBlob.setName("nepa-county-inset.png");
    slide.insertImage(insetBlob, pageContentX(x), pageContentY(y), width, height);
    var frame = slide.insertShape(SlidesApp.ShapeType.RECTANGLE,
      pageContentX(x), pageContentY(y), width, height);
    frame.getFill().setTransparent();
    frame.getBorder().getLineFill().setSolidFill("#000000");
  } catch (error) {
    var message = error.message || String(error);
    var warning = mapWarning(layer, message);
    warning.displayName = "County inset map";
    warnings.push(warning);
    Logger.log("Map layer unavailable: County inset (expected at " +
      warning.expectedLocation + "): " + message);
  }
}

function drawMapNorthArrow(slide, x, y, width, height) {
  var arrow = slide.insertShape(SlidesApp.ShapeType.UP_ARROW,
    pageContentX(x), pageContentY(y), width, height);
  arrow.getFill().setSolidFill("#000000");
  arrow.getBorder().getLineFill().setSolidFill("#000000");
  var labelY = (y - 12) + (0.2 * 72);
  var northLabel = slide.insertTextBox("N",
    pageContentX(x - 2), pageContentY(labelY), width + 4, 15);
  northLabel.getFill().setTransparent();
  var text = northLabel.getText();
  text.getTextStyle().setFontSize(12).setBold(true).setFontFamily("Arial").setForegroundColor("#FFFFFF");
  text.getParagraphs()[0].getRange().getParagraphStyle()
    .setParagraphAlignment(SlidesApp.ParagraphAlignment.CENTER);
}

function pageContentX(x) {
  return x + NEPA_CONFIG.pageContentOffsetX;
}

function pageContentY(y) {
  return y + NEPA_CONFIG.pageContentOffsetY;
}

function mapWarning(layer, message) {
  var name = layer && layer.name ? String(layer.name) : "unnamed layer";
  var longName = layer && layer.longName ? String(layer.longName) : "not provided";
  return {
    name: "Map - " + name,
    displayName: "Map layer: " + name + " [" + longName + "]",
    longName: longName,
    source: getLayerSourceLocation(layer),
    expectedLocation: describeExpectedLayerLocation(layer),
    status: "WARNING",
    features: [],
    error: message
  };
}

var NEPA_PNG_TILE_SIZE_PX = 768;
var NEPA_MAP_MIN_RELIABLE_FEATURE_PT = 3.5;

function hexColorToRgb(color) {
  var hex = String(color || "#000000").replace("#", "");
  if (hex.length !== 6) hex = "000000";
  return [
    parseInt(hex.slice(0, 2), 16) || 0,
    parseInt(hex.slice(2, 4), 16) || 0,
    parseInt(hex.slice(4, 6), 16) || 0
  ];
}

function blendRgbaPixel_(rgba, idx, r, g, b, alpha) {
  if (alpha <= 0) return;
  if (alpha >= 255 || rgba[idx + 3] === 0) {
    rgba[idx] = r;
    rgba[idx + 1] = g;
    rgba[idx + 2] = b;
    rgba[idx + 3] = Math.max(rgba[idx + 3], alpha);
    return;
  }
  var srcA = alpha / 255;
  var dstA = rgba[idx + 3] / 255;
  var outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  rgba[idx] = Math.round((r * srcA + rgba[idx] * dstA * (1 - srcA)) / outA);
  rgba[idx + 1] = Math.round((g * srcA + rgba[idx + 1] * dstA * (1 - srcA)) / outA);
  rgba[idx + 2] = Math.round((b * srcA + rgba[idx + 2] * dstA * (1 - srcA)) / outA);
  rgba[idx + 3] = Math.min(255, Math.round(outA * 255));
}

function rasterizeSegmentOnBuffer_(rgba, bufCols, bufRows, offsetCol, offsetRow, ax, ay, bx, by, radiusPx, r, g, b, alpha) {
  var minC = Math.max(offsetCol, Math.floor(Math.min(ax, bx) - radiusPx - 0.5));
  var maxC = Math.min(offsetCol + bufCols - 1, Math.ceil(Math.max(ax, bx) + radiusPx + 0.5));
  var minR = Math.max(offsetRow, Math.floor(Math.min(ay, by) - radiusPx - 0.5));
  var maxR = Math.min(offsetRow + bufRows - 1, Math.ceil(Math.max(ay, by) + radiusPx + 0.5));
  if (maxC < minC || maxR < minR) return false;
  var dx = bx - ax;
  var dy = by - ay;
  var lenSq = dx * dx + dy * dy;
  var radiusSq = radiusPx * radiusPx;
  var drew = false;
  for (var row = minR; row <= maxR; row++) {
    var py = row + 0.5;
    var rowBase = (row - offsetRow) * bufCols;
    for (var col = minC; col <= maxC; col++) {
      var px = col + 0.5;
      var t = lenSq > 0 ? ((px - ax) * dx + (py - ay) * dy) / lenSq : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      var cx = ax + t * dx;
      var cy = ay + t * dy;
      var dSq = (px - cx) * (px - cx) + (py - cy) * (py - cy);
      if (dSq <= radiusSq) {
        drew = true;
        blendRgbaPixel_(rgba, (rowBase + (col - offsetCol)) * 4, r, g, b, alpha);
      }
    }
  }
  return drew;
}

function encodeTileCropToBlob_(rgba, bufCols, bufRows, offsetCol, offsetRow, scaleX, scaleY, imageName) {
  var minC = bufCols, minR = bufRows, maxC = -1, maxR = -1;
  for (var r = 0; r < bufRows; r++) {
    var rowOff = r * bufCols;
    for (var c = 0; c < bufCols; c++) {
      if (rgba[(rowOff + c) * 4 + 3] > 0) {
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
      }
    }
  }
  if (maxC < minC || maxR < minR) return null;
  var cropW = maxC - minC + 1;
  var cropH = maxR - minR + 1;
  var croppedRgba = rgba;
  if (cropW !== bufCols || cropH !== bufRows) {
    croppedRgba = new Uint8Array(cropW * cropH * 4);
    for (var cr = 0; cr < cropH; cr++) {
      var srcStart = ((minR + cr) * bufCols + minC) * 4;
      croppedRgba.set(rgba.subarray(srcStart, srcStart + cropW * 4), cr * cropW * 4);
    }
  }
  var pngBytes = encodeRgbaPng(cropW, cropH, croppedRgba);
  var signedBytes = new Array(pngBytes.length);
  for (var bi = 0; bi < pngBytes.length; bi++) {
    signedBytes[bi] = pngBytes[bi] > 127 ? pngBytes[bi] - 256 : pngBytes[bi];
  }
  var blob = Utilities.newBlob(signedBytes, "image/png", imageName || "nepa-map-overlay.png");
  return {
    blob: blob,
    left: (offsetCol + minC) / scaleX,
    top: (offsetRow + minR) / scaleY,
    width: cropW / scaleX,
    height: cropH / scaleY
  };
}

function hatchPixelMatches_(xPt, yPt, angles, spacingPt, halfWidthPt) {
  for (var ai = 0; ai < angles.length; ai++) {
    var angle = angles[ai];
    var v;
    if (angle === 0) {
      v = yPt;
    } else if (angle === 90) {
      v = xPt;
    } else if (angle === 45) {
      v = (-xPt + yPt) * Math.SQRT1_2;
    } else if (angle === -45) {
      v = (xPt + yPt) * Math.SQRT1_2;
    } else {
      var rad = angle * Math.PI / 180;
      v = -xPt * Math.sin(rad) + yPt * Math.cos(rad);
    }
    var rem = ((v % spacingPt) + spacingPt) % spacingPt;
    var dist = Math.min(rem, spacingPt - rem);
    if (dist <= halfWidthPt) return true;
  }
  return false;
}

function dotPatternPixelMatches_(xPt, yPt, spacingPt, radiusSqPt) {
  var gx = Math.round(xPt / spacingPt) * spacingPt;
  var gy = Math.round(yPt / spacingPt) * spacingPt;
  if (gx < 0 || gy < 0) return false;
  var dx = xPt - gx;
  var dy = yPt - gy;
  return (dx * dx + dy * dy) <= radiusSqPt;
}

function createPolygonOverlayTiles_(polygons, bbox, mapWidth, mapHeight, imageName) {
  if (!Array.isArray(polygons) || !polygons.length ||
      !(mapWidth > 0) || !(mapHeight > 0) ||
      typeof mapCoordinateToSlide !== "function" ||
      typeof Utilities === "undefined" || typeof Utilities.newBlob !== "function") {
    return { tiles: [], smallFeaturePoints: [] };
  }
  var pixelScale = 2;
  var pixelWidth = Math.max(1, Math.round(mapWidth * pixelScale));
  var pixelHeight = Math.max(1, Math.round(mapHeight * pixelScale));
  var scaleX = pixelWidth / mapWidth;
  var scaleY = pixelHeight / mapHeight;

  var screenPolygons = [];
  var smallFeaturePoints = [];
  var smallFeatureCells = {};
  var smallCellSize = 6;
  function pushDedupSmallFeaturePt(pt) {
    var key = Math.floor(pt.x / smallCellSize) + ":" + Math.floor(pt.y / smallCellSize);
    if (smallFeatureCells[key]) return;
    smallFeatureCells[key] = true;
    smallFeaturePoints.push(pt);
  }
  var minPx = pixelWidth, minPy = pixelHeight, maxPx = -1, maxPy = -1;

  for (var p = 0; p < polygons.length; p++) {
    var polySpec = polygons[p];
    if (!polySpec || !Array.isArray(polySpec.rings) || !polySpec.rings.length) continue;
    var polyMinX = Infinity, polyMinY = Infinity, polyMaxX = -Infinity, polyMaxY = -Infinity;
    var sMinPtX = Infinity, sMinPtY = Infinity, sMaxPtX = -Infinity, sMaxPtY = -Infinity;
    var screenRings = [];
    for (var r = 0; r < polySpec.rings.length; r++) {
      var ring = polySpec.rings[r];
      if (!Array.isArray(ring) || ring.length < 3) continue;
      var pts = new Array(ring.length);
      for (var v = 0; v < ring.length; v++) {
        var pt = mapCoordinateToSlide(ring[v], bbox, mapWidth, mapHeight);
        if (pt.x < sMinPtX) sMinPtX = pt.x;
        if (pt.x > sMaxPtX) sMaxPtX = pt.x;
        if (pt.y < sMinPtY) sMinPtY = pt.y;
        if (pt.y > sMaxPtY) sMaxPtY = pt.y;
        var sx = pt.x * scaleX;
        var sy = pt.y * scaleY;
        pts[v] = { x: sx, y: sy };
        if (sx < polyMinX) polyMinX = sx;
        if (sx > polyMaxX) polyMaxX = sx;
        if (sy < polyMinY) polyMinY = sy;
        if (sy > polyMaxY) polyMaxY = sy;
      }
      screenRings.push(pts);
    }
    if (!screenRings.length || sMaxPtX < 0 || sMinPtX > mapWidth ||
        sMaxPtY < 0 || sMinPtY > mapHeight) {
      continue;
    }
    var fillStyle = polySpec.fillStyle || "esriSFSSolid";
    var fillAlpha = polySpec.alpha === undefined
      ? (polySpec.fillAlpha === undefined ? 255 : polySpec.fillAlpha)
      : polySpec.alpha;
    var hasSolidFill = !!(polySpec.color || polySpec.fillColor) &&
      fillStyle === "esriSFSSolid" && fillAlpha > 0 && !polySpec.dotPattern;
    var hasHatchFill = !!(polySpec.color || polySpec.fillColor) &&
      fillStyle !== "esriSFSSolid" && fillStyle !== "esriSFSNull" && fillAlpha > 0;
    var hasDotPattern = !!polySpec.dotPattern;
    var outlineColor = polySpec.outlineColor || null;
    var outlineWidth = Number(polySpec.outlineWidth) || 0;
    var hasRasterOutline = !!(polySpec.drawOutline && outlineColor && outlineWidth > 0 && !polySpec.dashStyle);

    var spanPtX = sMaxPtX - sMinPtX;
    var spanPtY = sMaxPtY - sMinPtY;
    var indicatorColor = outlineColor || polySpec.color || polySpec.fillColor ||
      (polySpec.dotPattern && polySpec.dotPattern.color) || "#333333";
    if (spanPtX < NEPA_MAP_MIN_RELIABLE_FEATURE_PT && spanPtY < NEPA_MAP_MIN_RELIABLE_FEATURE_PT) {
      pushDedupSmallFeaturePt({
        x: Math.max(0, Math.min(mapWidth, (sMinPtX + sMaxPtX) / 2)),
        y: Math.max(0, Math.min(mapHeight, (sMinPtY + sMaxPtY) / 2)),
        color: indicatorColor,
        outlineColor: outlineColor || "#FFFFFF"
      });
    }

    if (!hasSolidFill && !hasHatchFill && !hasDotPattern && !hasRasterOutline) continue;

    var padPx = hasRasterOutline ? Math.ceil((outlineWidth * scaleX) / 2) + 1 : 0;
    var clippedMinX = Math.max(0, Math.floor(polyMinX) - padPx);
    var clippedMaxX = Math.min(pixelWidth - 1, Math.floor(polyMaxX) + padPx);
    var clippedMinY = Math.max(0, Math.floor(polyMinY) - padPx);
    var clippedMaxY = Math.min(pixelHeight - 1, Math.floor(polyMaxY) + padPx);
    if (clippedMaxX < clippedMinX || clippedMaxY < clippedMinY) continue;
    if (clippedMinX < minPx) minPx = clippedMinX;
    if (clippedMaxX > maxPx) maxPx = clippedMaxX;
    if (clippedMinY < minPy) minPy = clippedMinY;
    if (clippedMaxY > maxPy) maxPy = clippedMaxY;

    var fillColorHex = polySpec.color || polySpec.fillColor || "#000000";
    var angles = [];
    if (hasHatchFill) {
      angles =
        fillStyle === "esriSFSDiagonalCross" ? [45, -45] :
        fillStyle === "esriSFSVertical" ? [90] :
        fillStyle === "esriSFSHorizontal" ? [0] :
        fillStyle === "esriSFSBackwardDiagonal" ? [-45] : [45];
    }
    screenPolygons.push({
      rings: screenRings,
      rgb: hexColorToRgb(fillColorHex),
      alpha: Math.max(0, Math.min(255, Math.round(fillAlpha))),
      hasSolidFill: hasSolidFill,
      hasHatchFill: hasHatchFill,
      angles: angles,
      hatchSpacing: Number(polySpec.hatchSpacing) || 7,
      hatchHalfWidth: Math.max(0.4, (Number(polySpec.hatchWidth) || 1.1) * 0.5),
      hasDotPattern: hasDotPattern,
      dotRgb: hasDotPattern ? hexColorToRgb(polySpec.dotPattern.color || "#730000") : null,
      dotSpacing: hasDotPattern ? Number(polySpec.dotPattern.spacing || 18) : 18,
      dotRadiusSq: hasDotPattern ? Math.pow(Math.max(0.8, Number(polySpec.dotPattern.size || 1.5) * 0.5 + 0.3), 2) : 1,
      hasRasterOutline: hasRasterOutline,
      outlineRgb: hasRasterOutline ? hexColorToRgb(outlineColor) : null,
      outlineRadiusPx: hasRasterOutline ? Math.max(0.55, (outlineWidth * scaleX) / 2) : 0,
      minCol: clippedMinX,
      maxCol: clippedMaxX,
      minRow: clippedMinY,
      maxRow: clippedMaxY,
      centerPt: {
        x: Math.max(0, Math.min(mapWidth, (sMinPtX + sMaxPtX) / 2)),
        y: Math.max(0, Math.min(mapHeight, (sMinPtY + sMaxPtY) / 2)),
        color: indicatorColor,
        outlineColor: outlineColor || "#FFFFFF"
      },
      pixelsRendered: 0,
      alreadyMarkedSmall: spanPtX < NEPA_MAP_MIN_RELIABLE_FEATURE_PT && spanPtY < NEPA_MAP_MIN_RELIABLE_FEATURE_PT
    });
  }

  if (!screenPolygons.length || maxPx < minPx || maxPy < minPy) {
    return { tiles: [], smallFeaturePoints: smallFeaturePoints };
  }

  var tiles = [];
  var tileMax = NEPA_PNG_TILE_SIZE_PX;
  for (var tRow0 = minPy; tRow0 <= maxPy; tRow0 += tileMax) {
    var tRow1 = Math.min(maxPy, tRow0 + tileMax - 1);
    var tRows = tRow1 - tRow0 + 1;
    for (var tCol0 = minPx; tCol0 <= maxPx; tCol0 += tileMax) {
      var tCol1 = Math.min(maxPx, tCol0 + tileMax - 1);
      var tCols = tCol1 - tCol0 + 1;
      var rgba = new Uint8Array(tCols * tRows * 4);
      var solidFilled = new Uint8Array(tCols * tRows);
      var anyTilePixel = false;

      for (var sp = 0; sp < screenPolygons.length; sp++) {
        var poly = screenPolygons[sp];
        if (poly.maxCol < tCol0 || poly.minCol > tCol1 || poly.maxRow < tRow0 || poly.minRow > tRow1) {
          continue;
        }
        if (poly.hasSolidFill || poly.hasHatchFill || poly.hasDotPattern) {
          var rStart = Math.max(tRow0, poly.minRow);
          var rEnd = Math.min(tRow1, poly.maxRow);
          for (var row = rStart; row <= rEnd; row++) {
            var sampleY = row + 0.5;
            var yPt = sampleY / scaleY;
            var xs = [];
            for (var sr = 0; sr < poly.rings.length; sr++) {
              var sring = poly.rings[sr];
              for (var i = 0, j = sring.length - 1; i < sring.length; j = i++) {
                var a = sring[j];
                var b = sring[i];
                if ((a.y <= sampleY && b.y > sampleY) || (b.y <= sampleY && a.y > sampleY)) {
                  xs.push(a.x + (sampleY - a.y) * (b.x - a.x) / (b.y - a.y));
                }
              }
            }
            if (xs.length < 2) continue;
            xs.sort(function(first, second) { return first - second; });
            var tileRowOffset = (row - tRow0) * tCols;
            for (var k = 0; k + 1 < xs.length; k += 2) {
              var colStart = Math.max(tCol0, Math.ceil(xs[k] - 0.5));
              var colEnd = Math.min(tCol1, Math.floor(xs[k + 1] - 0.5));
              for (var col = colStart; col <= colEnd; col++) {
                var maskIdx = tileRowOffset + (col - tCol0);
                var rgbaIdx = maskIdx * 4;
                if (poly.hasSolidFill) {
                  if (!solidFilled[maskIdx]) {
                    solidFilled[maskIdx] = 1;
                    rgba[rgbaIdx] = poly.rgb[0];
                    rgba[rgbaIdx + 1] = poly.rgb[1];
                    rgba[rgbaIdx + 2] = poly.rgb[2];
                    rgba[rgbaIdx + 3] = poly.alpha;
                    anyTilePixel = true;
                    poly.pixelsRendered++;
                  }
                } else if (poly.hasHatchFill) {
                  var hxPt = (col + 0.5) / scaleX;
                  if (hatchPixelMatches_(hxPt, yPt, poly.angles, poly.hatchSpacing, poly.hatchHalfWidth)) {
                    blendRgbaPixel_(rgba, rgbaIdx, poly.rgb[0], poly.rgb[1], poly.rgb[2], poly.alpha);
                    anyTilePixel = true;
                    poly.pixelsRendered++;
                  }
                } else if (poly.hasDotPattern) {
                  var dxPt = (col + 0.5) / scaleX;
                  if (dotPatternPixelMatches_(dxPt, yPt, poly.dotSpacing, poly.dotRadiusSq)) {
                    blendRgbaPixel_(rgba, rgbaIdx, poly.dotRgb[0], poly.dotRgb[1], poly.dotRgb[2], 255);
                    anyTilePixel = true;
                    poly.pixelsRendered++;
                  }
                }
              }
            }
          }
        }
        if (poly.hasRasterOutline) {
          for (var or = 0; or < poly.rings.length; or++) {
            var oring = poly.rings[or];
            for (var oi = 0, oj = oring.length - 1; oi < oring.length; oj = oi++) {
              var oa = oring[oj];
              var ob = oring[oi];
              if (Math.max(oa.x, ob.x) + poly.outlineRadiusPx < tCol0 ||
                  Math.min(oa.x, ob.x) - poly.outlineRadiusPx > tCol1 ||
                  Math.max(oa.y, ob.y) + poly.outlineRadiusPx < tRow0 ||
                  Math.min(oa.y, ob.y) - poly.outlineRadiusPx > tRow1) {
                continue;
              }
              if (rasterizeSegmentOnBuffer_(
                rgba, tCols, tRows, tCol0, tRow0,
                oa.x, oa.y, ob.x, ob.y, poly.outlineRadiusPx,
                poly.outlineRgb[0], poly.outlineRgb[1], poly.outlineRgb[2], 255
              )) {
                anyTilePixel = true;
                poly.pixelsRendered++;
              }
            }
          }
        }
      }
      if (anyTilePixel) {
        var tile = encodeTileCropToBlob_(rgba, tCols, tRows, tCol0, tRow0, scaleX, scaleY, imageName);
        if (tile) tiles.push(tile);
      }
    }
  }

  for (var fp = 0; fp < screenPolygons.length; fp++) {
    if (screenPolygons[fp].pixelsRendered === 0 && !screenPolygons[fp].alreadyMarkedSmall) {
      pushDedupSmallFeaturePt(screenPolygons[fp].centerPt);
    }
  }
  return { tiles: tiles, smallFeaturePoints: smallFeaturePoints };
}

function createSolidPolygonOverlayFromPolygons_(polygons, bbox, mapWidth, mapHeight, imageName) {
  var result = createPolygonOverlayTiles_(polygons, bbox, mapWidth, mapHeight, imageName || "nepa-polygon-fill.png");
  if (!result || !result.tiles || !result.tiles.length) return null;
  var primary = result.tiles[0];
  return {
    blob: primary.blob,
    left: primary.left,
    top: primary.top,
    width: primary.width,
    height: primary.height,
    tiles: result.tiles,
    smallFeaturePoints: result.smallFeaturePoints || []
  };
}

function renderClippedMapMarkerPng_(anchor, markerBox, markerStyleValue, boundsWidth, boundsHeight) {
  if (!anchor || !markerBox ||
      typeof Utilities === "undefined" || typeof Utilities.newBlob !== "function") {
    return null;
  }
  var cLeft = Math.max(0, markerBox.left);
  var cTop = Math.max(0, markerBox.top);
  var cRight = Math.min(boundsWidth, markerBox.left + markerBox.width);
  var cBottom = Math.min(boundsHeight, markerBox.top + markerBox.height);
  var cWidth = cRight - cLeft;
  var cHeight = cBottom - cTop;
  if (cWidth <= 0.25 || cHeight <= 0.25) return null;

  var scale = 4;
  var pxW = Math.max(2, Math.ceil(cWidth * scale));
  var pxH = Math.max(2, Math.ceil(cHeight * scale));
  var rgba = new Uint8Array(pxW * pxH * 4);
  var fillRgb = hexColorToRgb(markerStyleValue.color || "#666666");
  var fillAlpha = markerStyleValue.fillAlpha === undefined
    ? 255
    : Math.max(0, Math.min(255, Math.round(markerStyleValue.fillAlpha)));
  var outlineColor = markerStyleValue.outlineColor || markerStyleValue.color || "#FFFFFF";
  var outlineRgb = hexColorToRgb(outlineColor);
  var outlineWeight = Number(markerStyleValue.outlineWidth || markerStyleValue.weight || 0.75);
  var shape = markerBox.shape || "ELLIPSE";
  var cx = markerBox.cx;
  var cy = markerBox.cy;
  var hw = markerBox.width / 2;
  var hh = markerBox.height / 2;
  var rad = (Number(markerBox.rotation) || 0) * Math.PI / 180;
  var cosR = Math.cos(rad);
  var sinR = Math.sin(rad);

  var polyVerts = null;
  if (shape === "TRIANGLE") {
    polyVerts = [
      { x: 0, y: -hh },
      { x: hw, y: hh },
      { x: -hw, y: hh }
    ];
  } else if (shape === "DIAMOND") {
    polyVerts = [
      { x: 0, y: -hh },
      { x: hw, y: 0 },
      { x: 0, y: hh },
      { x: -hw, y: 0 }
    ];
  } else if (shape === "PENTAGON") {
    polyVerts = [];
    for (var pi = 0; pi < 5; pi++) {
      var ang = -Math.PI / 2 + (pi * 2 * Math.PI) / 5;
      polyVerts.push({ x: Math.cos(ang) * hw, y: Math.sin(ang) * hh });
    }
  } else if (shape === "RECTANGLE" || shape === "SQUARE") {
    polyVerts = [
      { x: -hw, y: -hh },
      { x: hw, y: -hh },
      { x: hw, y: hh },
      { x: -hw, y: hh }
    ];
  }
  if (polyVerts) {
    polyVerts = polyVerts.map(function(pt) {
      return {
        x: cx + pt.x * cosR - pt.y * sinR,
        y: cy + pt.x * sinR + pt.y * cosR
      };
    });
  }

  function pointInsidePoly(px, py, verts) {
    var inside = false;
    for (var i = 0, j = verts.length - 1; i < verts.length; j = i++) {
      var a = verts[i], b = verts[j];
      if (((a.y > py) !== (b.y > py)) &&
          (px < (b.x - a.x) * (py - a.y) / (b.y - a.y) + a.x)) {
        inside = !inside;
      }
    }
    return inside;
  }

  function minEdgeDist(px, py, verts) {
    var minDistSq = Infinity;
    for (var i = 0, j = verts.length - 1; i < verts.length; j = i++) {
      var a = verts[j], b = verts[i];
      var dx = b.x - a.x, dy = b.y - a.y;
      var lSq = dx * dx + dy * dy;
      var t = lSq > 0 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lSq)) : 0;
      var ex = a.x + t * dx - px, ey = a.y + t * dy - py;
      var dSq = ex * ex + ey * ey;
      if (dSq < minDistSq) minDistSq = dSq;
    }
    return Math.sqrt(minDistSq);
  }

  var anyPixel = false;
  for (var py = 0; py < pxH; py++) {
    var ptY = cTop + (py + 0.5) / scale;
    for (var px = 0; px < pxW; px++) {
      var ptX = cLeft + (px + 0.5) / scale;
      var isFill = false;
      var isOutline = false;
      if (polyVerts) {
        if (pointInsidePoly(ptX, ptY, polyVerts)) {
          isFill = true;
          if (outlineWeight > 0 && minEdgeDist(ptX, ptY, polyVerts) <= outlineWeight) {
            isOutline = true;
          }
        }
      } else {
        var nx = hw > 0 ? (ptX - cx) / hw : 2;
        var ny = hh > 0 ? (ptY - cy) / hh : 2;
        var rDist = Math.sqrt(nx * nx + ny * ny);
        if (rDist <= 1) {
          isFill = true;
          var rxIn = hw > outlineWeight ? (ptX - cx) / (hw - outlineWeight) : 2;
          var ryIn = hh > outlineWeight ? (ptY - cy) / (hh - outlineWeight) : 2;
          if (outlineWeight > 0 && (rxIn * rxIn + ryIn * ryIn) > 1) {
            isOutline = true;
          }
        }
      }
      if (!isFill) continue;
      anyPixel = true;
      var off = (py * pxW + px) * 4;
      if (isOutline) {
        rgba[off] = outlineRgb[0];
        rgba[off + 1] = outlineRgb[1];
        rgba[off + 2] = outlineRgb[2];
        rgba[off + 3] = 255;
      } else {
        rgba[off] = fillRgb[0];
        rgba[off + 1] = fillRgb[1];
        rgba[off + 2] = fillRgb[2];
        rgba[off + 3] = fillAlpha;
      }
    }
  }
  if (!anyPixel) return null;
  var pngBytes = encodeRgbaPng(pxW, pxH, rgba);
  var signedBytes = new Array(pngBytes.length);
  for (var bi = 0; bi < pngBytes.length; bi++) {
    signedBytes[bi] = pngBytes[bi] > 127 ? pngBytes[bi] - 256 : pngBytes[bi];
  }
  return {
    blob: Utilities.newBlob(signedBytes, "image/png", "nepa-clipped-marker.png"),
    left: cLeft,
    top: cTop,
    width: cWidth,
    height: cHeight
  };
}

function encodeRgbaPng(width, height, rgba) {
  var scanlineLength = width * 4 + 1;
  var raw = new Uint8Array(scanlineLength * height);
  for (var row = 0; row < height; row++) {
    var targetOffset = row * scanlineLength;
    raw[targetOffset] = 0;
    raw.set(rgba.subarray(row * width * 4, (row + 1) * width * 4), targetOffset + 1);
  }
  var compressed = zlibDeflateOrStore_(raw);
  var output = [137, 80, 78, 71, 13, 10, 26, 10];
  var ihdr = new Uint8Array(13);
  writeUint32BigEndian(ihdr, 0, width);
  writeUint32BigEndian(ihdr, 4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  appendPngChunk(output, "IHDR", ihdr);
  appendPngChunk(output, "IDAT", compressed);
  appendPngChunk(output, "IEND", new Uint8Array(0));
  return output;
}

function computeAdler32_(data) {
  var a = 1;
  var b = 0;
  for (var index = 0; index < data.length; index++) {
    a = (a + data[index]) % 65521;
    b = (b + a) % 65521;
  }
  var adler = new Uint8Array(4);
  writeUint32BigEndian(adler, 0, ((b << 16) | a) >>> 0);
  return adler;
}

function extractDeflateFromGzip_(gzipBytes) {
  if (!gzipBytes || gzipBytes.length < 18) return null;
  if ((gzipBytes[0] & 255) !== 0x1F || (gzipBytes[1] & 255) !== 0x8B ||
      (gzipBytes[2] & 255) !== 0x08) {
    return null;
  }
  var flags = gzipBytes[3] & 255;
  var offset = 10;
  if (flags & 0x04) {
    if (offset + 2 > gzipBytes.length) return null;
    var xlen = (gzipBytes[offset] & 255) | ((gzipBytes[offset + 1] & 255) << 8);
    offset += 2 + xlen;
  }
  if (flags & 0x08) {
    while (offset < gzipBytes.length && (gzipBytes[offset++] & 255) !== 0) {}
  }
  if (flags & 0x10) {
    while (offset < gzipBytes.length && (gzipBytes[offset++] & 255) !== 0) {}
  }
  if (flags & 0x02) offset += 2;
  if (offset >= gzipBytes.length - 8) return null;
  var deflateLen = gzipBytes.length - 8 - offset;
  var out = new Uint8Array(deflateLen);
  for (var i = 0; i < deflateLen; i++) {
    out[i] = gzipBytes[offset + i] & 255;
  }
  return out;
}

function zlibDeflateOrStore_(data) {
  if (typeof Utilities !== "undefined" &&
      typeof Utilities.gzip === "function" &&
      typeof Utilities.newBlob === "function") {
    try {
      var signed = new Array(data.length);
      for (var i = 0; i < data.length; i++) {
        signed[i] = data[i] > 127 ? data[i] - 256 : data[i];
      }
      var gzipped = Utilities.gzip(Utilities.newBlob(signed, "application/octet-stream"));
      var deflateBytes = extractDeflateFromGzip_(gzipped.getBytes());
      if (deflateBytes && deflateBytes.length) {
        var adler = computeAdler32_(data);
        var zlibStream = new Uint8Array(2 + deflateBytes.length + 4);
        zlibStream[0] = 0x78;
        zlibStream[1] = 0x9C;
        zlibStream.set(deflateBytes, 2);
        zlibStream.set(adler, 2 + deflateBytes.length);
        return zlibStream;
      }
    } catch (error) {}
  }
  return zlibStore(data);
}

function zlibStore(data) {
  var output = [120, 1];
  for (var offset = 0; offset < data.length;) {
    var length = Math.min(65535, data.length - offset);
    var finalBlock = offset + length >= data.length;
    output.push(finalBlock ? 1 : 0);
    output.push(length & 255, (length >>> 8) & 255);
    var complement = 65535 - length;
    output.push(complement & 255, (complement >>> 8) & 255);
    for (var i = offset; i < offset + length; i++) output.push(data[i]);
    offset += length;
  }
  var adler = computeAdler32_(data);
  for (var checksumIndex = 0; checksumIndex < adler.length; checksumIndex++) {
    output.push(adler[checksumIndex]);
  }
  return new Uint8Array(output);
}

function appendPngChunk(output, type, data) {
  var typeBytes = new Uint8Array(type.length);
  for (var i = 0; i < type.length; i++) typeBytes[i] = type.charCodeAt(i);
  var length = new Uint8Array(4);
  writeUint32BigEndian(length, 0, data.length);
  var checksumInput = new Uint8Array(typeBytes.length + data.length);
  checksumInput.set(typeBytes);
  checksumInput.set(data, typeBytes.length);
  var crc = pngCrc32(checksumInput);
  output.push(length[0], length[1], length[2], length[3]);
  for (var typeIndex = 0; typeIndex < typeBytes.length; typeIndex++) {
    output.push(typeBytes[typeIndex]);
  }
  for (var dataIndex = 0; dataIndex < data.length; dataIndex++) output.push(data[dataIndex]);
  output.push((crc >>> 24) & 255, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255);
}

function writeUint32BigEndian(bytes, offset, value) {
  bytes[offset] = (value >>> 24) & 255;
  bytes[offset + 1] = (value >>> 16) & 255;
  bytes[offset + 2] = (value >>> 8) & 255;
  bytes[offset + 3] = value & 255;
}

function pngCrc32(bytes) {
  var crc = 0xFFFFFFFF;
  for (var i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (var bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}