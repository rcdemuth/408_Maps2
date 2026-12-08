var NEPA_SECTION408_AERIAL_BASEMAP_URL =
  "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer";
var NEPA_SECTION408_BUFFER_MILES = 5;

var NEPA_SECTION408_PROJECT_STYLE = {
  polygon: {
    fillColor: "#FF00FF",
    fillStyle: "esriSFSNull",
    fillAlpha: 0,
    outlineColor: "#FF00FF",
    outlineWidth: 1.8,
    noSimplify: true
  },
  line: { color: "#FF00FF", width: 2.2, noSimplify: true },
  point: { color: "#FF00FF", outlineColor: "#FFFFFF", outlineWidth: 1, size: 8 }
};

var NEPA_SECTION408_BUFFER_STYLE = {
  polygon: {
    fillStyle: "esriSFSNull",
    fillAlpha: 0,
    outlineColor: "#FFFF00",
    outlineWidth: 1.6,
    dashStyle: "DASH"
  }
};

var NEPA_SECTION408_MUR_DEFAULT_STYLE = {
  point: { color: "#18FFFF", outlineColor: "#000000", outlineWidth: 0.75, size: 7, shape: "CIRCLE" },
  line: { color: "#18FFFF", width: 2.0 },
  polygon: {
    fillColor: "#18FFFF",
    fillStyle: "esriSFSForwardDiagonal",
    fillAlpha: 170,
    hatchSpacing: 10,
    hatchWidth: 1.0,
    outlineColor: "#18FFFF",
    outlineWidth: 1.3
  }
};

var NEPA_SECTION408_MAP_SYMBOLOGY = {
  "Environmental Enhancement Projects": {
    line: { color: "#00FFCC", width: 2.2 },
    polygon: {
      fillColor: "#00FFCC",
      fillStyle: "esriSFSBackwardDiagonal",
      fillAlpha: 170,
      hatchSpacing: 10,
      hatchWidth: 1.0,
      outlineColor: "#00FFCC",
      outlineWidth: 1.4
    },
    point: { color: "#00FFCC", outlineColor: "#000000", outlineWidth: 0.75, size: 7 }
  },
  "Section 10 Waterways": {
    line: { color: "#00BFFF", width: 2.0 },
    polygon: {
      fillStyle: "esriSFSNull",
      fillAlpha: 0,
      outlineColor: "#00BFFF",
      outlineWidth: 1.5
    }
  },
  "LRH BufferedFeatures": {
    polygon: {
      fillColor: "#FF6D00",
      fillStyle: "esriSFSBackwardDiagonal",
      fillAlpha: 180,
      hatchSpacing: 9,
      hatchWidth: 1.0,
      outlineColor: "#FF6D00",
      outlineWidth: 1.4
    }
  },
  "LRP LPP Buffers - Federal Projects": {
    polygon: {
      fillColor: "#FF3D00",
      fillStyle: "esriSFSBackwardDiagonal",
      fillAlpha: 180,
      hatchSpacing: 9,
      hatchWidth: 1.0,
      outlineColor: "#FF3D00",
      outlineWidth: 1.4
    }
  },
  "LRP LPP Buffers - Non-Federal Projects": {
    polygon: {
      fillColor: "#FF9100",
      fillStyle: "esriSFSForwardDiagonal",
      fillAlpha: 180,
      hatchSpacing: 9,
      hatchWidth: 1.0,
      outlineColor: "#FF9100",
      outlineWidth: 1.4
    }
  },
  "Corps Project Notebook - point": {
    point: { color: "#00E676", outlineColor: "#000000", outlineWidth: 0.75, size: 7, shape: "SQUARE" }
  },
  "Corps Project Notebook - area": {
    polygon: {
      fillColor: "#00E676",
      fillStyle: "esriSFSForwardDiagonal",
      fillAlpha: 180,
      hatchSpacing: 10,
      hatchWidth: 1.0,
      outlineColor: "#00E676",
      outlineWidth: 1.4
    }
  },
  "NLD Public - Closure Structures": {
    line: { color: "#FF1744", width: 2.2 },
    point: { color: "#FF1744", outlineColor: "#FFFFFF", outlineWidth: 0.75, size: 7, shape: "DIAMOND" }
  },
  "NLD Public - Alignment Lines": {
    line: { color: "#FF5252", width: 2.0, dashStyle: "DASH" }
  },
  "NLD Public - Floodwalls": {
    line: { color: "#FF80AB", width: 2.4 }
  },
  "NLD Public - Leveed Areas": {
    polygon: {
      fillColor: "#F50057",
      fillStyle: "esriSFSDiagonalCross",
      fillAlpha: 160,
      hatchSpacing: 12,
      hatchWidth: 0.9,
      outlineColor: "#F50057",
      outlineWidth: 1.4
    }
  },
  "National Inventory of Dams": {
    point: { color: "#FFEA00", outlineColor: "#000000", outlineWidth: 0.75, size: 8, shape: "TRIANGLE" }
  }
};

function getSection408MapDistricts_(analysis) {
  var results = analysis && Array.isArray(analysis.results) ? analysis.results : [];
  var section408Result = null;
  for (var i = 0; i < results.length; i++) {
    if (results[i] && results[i].name === "Section 408 - USACE") {
      section408Result = results[i];
      break;
    }
  }
  if (!section408Result || section408Result.status === "ERROR" ||
      !Array.isArray(section408Result.districts)) {
    return [];
  }
  return section408Result.districts.filter(function(district) {
    var errors = district && district.errors || [];
    var name = district && district.name;
    var hasProtocolLayers = name === "Huntington" || name === "Pittsburgh";
    return district && name && district.hasMappingProtocol !== false && hasProtocolLayers && errors.length === 0;
  }).map(function(district) {
    return district.name;
  });
}

function shouldCreateSection408Map(analysis) {
  return getSection408MapDistricts_(analysis).length > 0;
}

function getSection408FeatureCount_(analysis) {
  var results = analysis && Array.isArray(analysis.results) ? analysis.results : [];
  for (var i = 0; i < results.length; i++) {
    var result = results[i];
    if (!result || result.name !== "Section 408 - USACE") continue;
    if (Array.isArray(result.features)) return result.features.length;
    if (Array.isArray(result.districts)) {
      return result.districts.reduce(function(total, district) {
        var matches = district && Array.isArray(district.matches) ? district.matches : [];
        return total + matches.reduce(function(matchTotal, match) {
          return matchTotal + (match && Array.isArray(match.features) ? match.features.length : 0);
        }, 0);
      }, 0);
    }
    return 0;
  }
  return 0;
}

function createSection408BufferCollection_(project, distanceMiles) {
  var turfApi = getTurfApi();
  var miles = Number(distanceMiles) > 0 ? Number(distanceMiles) : NEPA_SECTION408_BUFFER_MILES;
  var sourceFeatures = project && Array.isArray(project.features) ? project.features : [];
  var bufferedPolygons = [];

  function collectPolygonFeatures(geoJson) {
    if (!geoJson) return;
    if (geoJson.type === "FeatureCollection" && Array.isArray(geoJson.features)) {
      geoJson.features.forEach(collectPolygonFeatures);
      return;
    }
    if (geoJson.type === "Feature" && geoJson.geometry) {
      if (geoJson.geometry.type === "Polygon" || geoJson.geometry.type === "MultiPolygon") {
        bufferedPolygons.push(geoJson);
      }
    }
  }

  sourceFeatures.forEach(function(feature) {
    if (!feature || !feature.geometry) return;
    var buffered = turfApi.buffer(feature, miles, { units: "miles", steps: 16 });
    collectPolygonFeatures(buffered);
  });

  if (sourceFeatures.length && !bufferedPolygons.length) {
    throw new Error("Section 408 5-mile buffer generation produced no valid polygon geometry.");
  }

  if (bufferedPolygons.length > 1 && typeof turfApi.union === "function") {
    var dissolved = typeof turfApi.featureCollection === "function"
      ? turfApi.union(turfApi.featureCollection(bufferedPolygons))
      : null;
    if (!dissolved || !dissolved.geometry) {
      dissolved = bufferedPolygons[0];
      for (var i = 1; i < bufferedPolygons.length; i++) {
        dissolved = turfApi.union(dissolved, bufferedPolygons[i]);
      }
    }
    if (!dissolved || !dissolved.geometry) {
      throw new Error("Section 408 5-mile buffer dissolve returned empty geometry.");
    }
    return { type: "FeatureCollection", features: [dissolved] };
  }
  return { type: "FeatureCollection", features: bufferedPolygons };
}

function getSection408MapLayers_(districtNames) {
  var registry = NEPA_LAYER_REGISTRY && NEPA_LAYER_REGISTRY.section408 || {};
  var layers = [];
  var seenSources = {};

  function addSection408Layer(layer, districtName, isMurLayer) {
    var sourceUrl = String(layer && layer.source || "").trim();
    if (!sourceUrl) return;
    var key = normalizeArcGisLayerUrl(sourceUrl);
    if (seenSources[key]) return;
    seenSources[key] = true;
    layers.push({
      name: layer.name,
      mapLabel: layer.mapLabel || layer.name,
      longName: layer.longName ||
        ("NEPA\\screening\\Section 408\\" + districtName + "\\" +
          (isMurLayer ? "MUR\\" : "") + layer.name),
      source: sourceUrl,
      fields: layer.fields,
      objectIdField: layer.objectIdField,
      mapServiceUrl: layer.mapServiceUrl,
      mapServiceLayerId: layer.mapServiceLayerId,
      minScale: layer.minScale,
      geometryType: layer.geometryType,
      mapPresenceOnly: !!layer.mapServiceUrl,
      queryOutFields: layer.mapServiceUrl ? layer.objectIdField || "OBJECTID" : undefined,
      district: districtName,
      isMurLayer: !!isMurLayer,
      mapAsVector: true,
      returnGeometry: !layer.mapServiceUrl
    });
  }

  districtNames.forEach(function(districtName) {
    var districtLayers = districtName === "Huntington"
      ? (registry.huntington || [])
      : districtName === "Pittsburgh"
        ? (registry.pittsburgh || [])
        : [];
    districtLayers.forEach(function(layer) {
      addSection408Layer(layer, districtName, false);
    });

    if (districtName !== "Huntington" || !registry.murService) return;
    var murServiceLayer = {
      name: "MUR Project Locations",
      longName: "NEPA\\screening\\Section 408\\Huntington\\MUR Project Locations",
      source: registry.murService
    };
    try {
      var metadata = fetchSection408MurMetadata_(registry.murService);
      metadata.layers.forEach(function(murLayer) {
        addSection408Layer({
          name: murLayer.name,
          source: normalizeArcGisLayerUrl(registry.murService) + "/" + murLayer.id,
          geometryType: murLayer.geometryType
        }, districtName, true);
      });
    } catch (error) {
      throw createMapLayerFailureError_(murServiceLayer, error);
    }
  });

  return layers;
}

function section408StyleForFeature_(layer, fallbackColor) {
  var configured = NEPA_SECTION408_MAP_SYMBOLOGY[layer && layer.name];
  if (configured) return configured;
  if (layer && layer.isMurLayer) return NEPA_SECTION408_MUR_DEFAULT_STYLE;
  var color = fallbackColor || "#18FFFF";
  return {
    point: { color: color, outlineColor: "#000000", outlineWidth: 0.75, size: 7 },
    line: { color: color, width: 2.0 },
    polygon: {
      fillStyle: "esriSFSNull",
      fillAlpha: 0,
      outlineColor: color,
      outlineWidth: 1.4
    }
  };
}

function section408DefaultGeometryType_(layer) {
  var serverGeometry = layer && layer.geometryType
    ? geometryTypeFromArcGis(layer.geometryType)
    : "";
  if (serverGeometry) return serverGeometry;
  var name = String(layer && layer.name || "");
  var byName = {
    "Environmental Enhancement Projects": "LineString",
    "Section 10 Waterways": "LineString",
    "LRH BufferedFeatures": "Polygon",
    "LRP LPP Buffers - Federal Projects": "Polygon",
    "LRP LPP Buffers - Non-Federal Projects": "Polygon",
    "Corps Project Notebook - point": "Point",
    "Corps Project Notebook - area": "Polygon",
    "NLD Public - Closure Structures": "LineString",
    "NLD Public - Alignment Lines": "LineString",
    "NLD Public - Floodwalls": "LineString",
    "NLD Public - Leveed Areas": "Polygon",
    "National Inventory of Dams": "Point",
    "Land Parcel Area": "Polygon"
  };
  if (Object.prototype.hasOwnProperty.call(byName, name)) {
    return byName[name];
  }
  if (/point/i.test(name)) return "Point";
  if (/poly|area|buffer/i.test(name)) return "Polygon";
  if (layer && layer.isMurLayer) return "LineString";
  if (/line|stream|waterway|floodwall/i.test(name)) return "LineString";
  return "Polygon";
}

function createSection408SlidesMap(analysis, outputFolderId) {
  var section408StartedAt = Date.now();
  var districtNames = getSection408MapDistricts_(analysis);
  if (!districtNames.length) return null;

  var districtNameText = districtNames.join(" & ");
  var districtLabel = districtNameText +
    (districtNames.length === 1 ? " District" : " Districts");
  var section408FeatureCount = getSection408FeatureCount_(analysis);
  var title = sanitizeDriveName(
    (analysis.projectName || NEPA_CONFIG.projectName) + " - Section 408 Map"
  );
  var tempTitle = sanitizeDriveName("TEMP_" + title + "_" + Date.now());
  var template = DriveApp.getFileById(NEPA_CONFIG.slidesTemplateId);
  var copy = template.makeCopy(tempTitle);
  var warnings = [];
  var previousBatch = NEPA_ACTIVE_MAP_VECTOR_BATCH;
  try {
    var presentation = SlidesApp.openById(copy.getId());
    var oldSlides = presentation.getSlides();
    var slide = prepareNepaMapSlide(presentation, oldSlides);
    var layout = getNepaMapLayout();
    var width = layout.width;
    var height = layout.height;

    var bufferCollection = createSection408BufferCollection_(
      analysis.project, NEPA_SECTION408_BUFFER_MILES
    );
    Logger.log("NEPA timing: Section 408 buffer: " +
      (Date.now() - section408StartedAt) + " ms");
    var bufferBbox = bufferCollection.features.length
      ? geoJsonFeaturesBbox(bufferCollection.features)
      : analysis.metadata.bbox;
    var bbox = mapExtentForRadiusMiles(bufferBbox, NEPA_SECTION408_BUFFER_MILES);
    var counties = analysis && analysis.metadata && analysis.metadata.countyNames || [];
    var countyInsetSpec = buildCountyInsetExportSpec_(counties);
    var mapLayers = getSection408MapLayers_(districtNames);
    var imageSpecs = [
      {
        kind: "arcgisExport",
        key: "aerial",
        serviceUrl: NEPA_SECTION408_AERIAL_BASEMAP_URL,
        params: createArcGisExportParams_(bbox, false, null, null, null)
      },
      {
        kind: "imageGet",
        key: "footerLogo",
        url: NEPA_MAP_FOOTER_LOGO_URL
      },
      {
        kind: "arcgisExport",
        key: "countyInset",
        serviceUrl: countyInsetSpec.serviceUrl,
        params: countyInsetSpec.params
      }
    ];
    mapLayers.forEach(function(layer, index) {
      if (!layer.mapServiceUrl || layer.mapServiceLayerId === undefined) return;
      imageSpecs.push({
        kind: "arcgisExport",
        key: "section408:" + index,
        serviceUrl: layer.mapServiceUrl,
        districtHint: districtNames,
        params: createArcGisExportParams_(
          bbox, true, layer.mapServiceLayerId, null, null, layer.minScale
        )
      });
    });
    var imagePrefetchStartedAt = Date.now();
    var prefetchedImages = prefetchMapImageBatch_(imageSpecs);
    Logger.log("NEPA timing: Section 408 image prefetch: " +
      (Date.now() - imagePrefetchStartedAt) + " ms");

    try {
      insertArcGisMapImage(
        slide, NEPA_SECTION408_AERIAL_BASEMAP_URL, null, bbox, false, 0, 0, width, height,
        undefined, undefined, prefetchedImages.aerial
      );
      if (typeof presentation.saveAndClose === "function") {
        var slideId = typeof slide.getObjectId === "function" ? slide.getObjectId() : null;
        presentation.saveAndClose();
        presentation = SlidesApp.openById(copy.getId());
        slide = (slideId && typeof presentation.getSlideById === "function"
          ? presentation.getSlideById(slideId)
          : null) || presentation.getSlides()[0];
      }
    } catch (error) {
      throw createMapLayerFailureError_({
        name: "Aerial imagery basemap",
        longName: "ArcGIS World Imagery",
        source: NEPA_SECTION408_AERIAL_BASEMAP_URL
      }, error);
    }

    var extentBatchCache = queryArcGisExtentBatchForMap(mapLayers, bbox, null);
    var drawn = { segments: 0, reachedLimit: false };
    var palette = NEPA_CONFIG.colors || ["#00FFCC", "#FF6D00", "#18FFFF", "#FFEA00"];
    var projectFeatures = analysis && analysis.project && Array.isArray(analysis.project.features)
      ? analysis.project.features
      : [];
    var projectGeometryType = firstMapFeatureGeometryType(projectFeatures) || "Polygon";
    var visibleLayers = [
      {
        label: "Project Area",
        symbol: mapLegendSymbolForStyle(NEPA_SECTION408_PROJECT_STYLE, projectGeometryType, "#FF00FF")
      },
      {
        label: "5-Mile Section 408 Buffer",
        symbol: mapLegendSymbolForStyle(NEPA_SECTION408_BUFFER_STYLE, "Polygon", "#FFFF00")
      }
    ];

    var vectorBatch = createMapVectorBatchState_(presentation, slide);
    NEPA_ACTIVE_MAP_VECTOR_BATCH = vectorBatch;
    try {
      var section408GeomRank = function(geomType) {
        var normalized = String(geomType || "").toLowerCase();
        if (normalized.indexOf("polygon") !== -1) return 0;
        if (normalized.indexOf("line") !== -1 || normalized.indexOf("curve") !== -1) return 1;
        if (normalized.indexOf("point") !== -1) return 2;
        return 1;
      };
      var orderedRenderItems = mapLayers.map(function(layer, index) {
        var defaultGeomType = section408DefaultGeometryType_(layer);
        var isPngExport = !!(layer.mapServiceUrl && layer.mapServiceLayerId !== undefined);
        return {
          layer: layer,
          index: index,
          isPngExport: isPngExport,
          defaultGeomType: defaultGeomType,
          geomRank: section408GeomRank(defaultGeomType)
        };
      }).sort(function(first, second) {
        if (first.isPngExport !== second.isPngExport) {
          return first.isPngExport ? -1 : 1;
        }
        return (first.geomRank - second.geomRank) || (first.index - second.index);
      });

      for (var itemIdx = 0; itemIdx < orderedRenderItems.length; itemIdx++) {
        var item = orderedRenderItems[itemIdx];
        var layer = item.layer;
        var i = item.index;
        var fallbackColor = palette[i % palette.length];
        var defaultGeomType = item.defaultGeomType;
        try {
          if (item.isPngExport) {
            var presence = queryArcGisExtentWithBatch(extentBatchCache, layer, bbox, 1);
            if (!presence.features.length) continue;
            var legendLayer = {
              name: layer.name,
              mapLabel: layer.mapLabel,
              longName: layer.longName,
              districtHint: districtNames,
              source: normalizeArcGisLayerUrl(layer.mapServiceUrl) + "/" + layer.mapServiceLayerId
            };
            visibleLayers.push(createMapLegendEntry(
              legendLayer, [], fallbackColor, { layerId: layer.mapServiceLayerId }, warnings
            ));
            insertArcGisMapImage(
              slide, layer.mapServiceUrl, layer.mapServiceLayerId, bbox, true,
              0, 0, width, height, null, null, prefetchedImages["section408:" + i],
              false, layer.minScale, districtNames
            );
            if (vectorBatch && vectorBatch.slide) {
              slide = vectorBatch.slide;
              presentation = vectorBatch.presentation;
            }
            continue;
          }
          var style = section408StyleForFeature_(layer, fallbackColor);
          var query = queryArcGisExtentWithBatch(extentBatchCache, layer, bbox, null);
          if (query.truncated) {
            throw new Error("Map query returned a truncated feature set.");
          }
          if (!query.features.length) continue;
          var legendGeometryType = firstMapFeatureGeometryType(query.features) || defaultGeomType;
          visibleLayers.push({
            label: layer.mapLabel || layer.name,
            symbol: mapLegendSymbolForStyle(style, legendGeometryType, fallbackColor)
          });
          slide = drawMapVectorLayerFeatures_(
            slide, layer, query.features, bbox, width, height, drawn, vectorBatch,
            function() { return style; }
          );
          if (vectorBatch && vectorBatch.presentation) {
            presentation = vectorBatch.presentation;
          }
        } catch (error) {
          throw createMapLayerFailureError_(layer, error);
        }
      }

      var overlayDrawn = { segments: 0, reachedLimit: false };
      if (bufferCollection && Array.isArray(bufferCollection.features) && bufferCollection.features.length) {
        drawGeoJsonGeometryCollection(
          slide, bufferCollection.features, bbox, width, height, NEPA_SECTION408_BUFFER_STYLE, overlayDrawn
        );
      }
      if (projectFeatures.length) {
        drawGeoJsonGeometryCollection(
          slide, projectFeatures, bbox, width, height, NEPA_SECTION408_PROJECT_STYLE, overlayDrawn
        );
      }

      if (vectorBatch) {
        slide = flushMapVectorBatch_(vectorBatch);
        presentation = vectorBatch.presentation;
      }
    } finally {
      NEPA_ACTIVE_MAP_VECTOR_BATCH = previousBatch;
    }

    drawMapViewportFrame(slide, width, height);
    addMapLegend(slide, visibleLayers, width, height);
    drawMapScaleStrip(slide, bbox, width, height);
    addNepaMapFooter(
      slide,
      analysis,
      warnings,
      [
        "Section 408 Map - " + districtLabel + " (5-Mile Buffer)",
        "Compiled with official sources from the " + districtNameText + " District Sources",
        section408FeatureCount + (section408FeatureCount === 1 ? " Feature within 5 miles" : " Features within 5 miles")
      ].join("\n"),
      prefetchedImages
    );

    if (typeof presentation.saveAndClose === "function") {
      presentation.saveAndClose();
    }
    if (typeof copy.setName === "function") {
      copy.setName(title);
    }
    if (outputFolderId && typeof moveDriveFileToFolder === "function") {
      moveDriveFileToFolder(copy.getId(), outputFolderId);
    }
    if (typeof shareDriveResourceWithDomain_ === "function") {
      shareDriveResourceWithDomain_(copy);
    }
    return {
      id: copy.getId(),
      url: copy.getUrl(),
      name: title,
      districts: districtNames,
      bbox: bbox,
      warnings: warnings
    };
  } catch (mapError) {
    NEPA_ACTIVE_MAP_VECTOR_BATCH = previousBatch;
    trashTempDriveFile_(copy);
    throw mapError;
  }
}