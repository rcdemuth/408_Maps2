var NEPA_LAYER_REGISTRY = {
  section408: {
    murService: "https://services8.arcgis.com/EtYD1cRq8Hkljjf7/ArcGIS/rest/services/MUR_Project_Locations/FeatureServer",
    huntington: [
      { name: "Land Parcel Area", source: "https://geospatial.sec.usace.army.mil/server/rest/services/REMIS/cwldm/FeatureServer/4", fields: ["LANDPARCELIDPK"], mapServiceUrl: "https://geospatial.sec.usace.army.mil/server/rest/services/REMIS/cwldm/MapServer", mapServiceLayerId: 4 },
      { name: "Corps Project Notebook - area", source: "https://geospatial.sec.usace.army.mil/server/rest/services/CPN/Corps_Project_Notebook/FeatureServer/1", fields: ["Name", "ProjectID"], mapServiceUrl: "https://geospatial.sec.usace.army.mil/server/rest/services/CPN/Corps_Project_Notebook/MapServer", mapServiceLayerId: 1 },
      { name: "NLD Public - Leveed Areas", source: "https://geospatial.sec.usace.army.mil/dls/rest/services/NLD/Public/MapServer/16", fields: ["LEVEED_ID", "COMMUNITY_NAMES", "LEVEED_AREA_METHOD"], mapServiceUrl: "https://geospatial.sec.usace.army.mil/dls/rest/services/NLD/Public/MapServer", mapServiceLayerId: 16 },
      { name: "NLD Public - Alignment Lines", source: "https://geospatial.sec.usace.army.mil/dls/rest/services/NLD/Public/MapServer/7", fields: ["ALIGN_ID", "ALIGN_TYPE"], mapServiceUrl: "https://geospatial.sec.usace.army.mil/dls/rest/services/NLD/Public/MapServer", mapServiceLayerId: 7 },
      { name: "NLD Public - Closure Structures", source: "https://geospatial.sec.usace.army.mil/dls/rest/services/NLD/Public/MapServer/10", fields: ["Closure_ID", "Closure_Name"], mapServiceUrl: "https://geospatial.sec.usace.army.mil/dls/rest/services/NLD/Public/MapServer", mapServiceLayerId: 10, minScale: 1000000 },
      { name: "NLD Public - Floodwalls", source: "https://geospatial.sec.usace.army.mil/dls/rest/services/NLD/Public/MapServer/12", fields: ["FLOODWALL_ID", "COMMUNITY_NAMES", "SPONSORS"], mapServiceUrl: "https://geospatial.sec.usace.army.mil/dls/rest/services/NLD/Public/MapServer", mapServiceLayerId: 12, minScale: 1000000 },
      { name: "Corps Project Notebook - point", source: "https://geospatial.sec.usace.army.mil/server/rest/services/CPN/Corps_Project_Notebook/FeatureServer/0", fields: ["Name", "ProjectID"], mapServiceUrl: "https://geospatial.sec.usace.army.mil/server/rest/services/CPN/Corps_Project_Notebook/MapServer", mapServiceLayerId: 0 },
      { name: "National Inventory of Dams", source: "https://geospatial.sec.usace.army.mil/dls/rest/services/NID/National_Inventory_of_Dams_Public_Service/FeatureServer/0", fields: ["NIDID", "NAME"], mapServiceUrl: "https://geospatial.sec.usace.army.mil/dls/rest/services/NID/National_Inventory_of_Dams_Public_Service/MapServer", mapServiceLayerId: 0 },
      { name: "LRH BufferedFeatures", source: "https://services8.arcgis.com/EtYD1cRq8Hkljjf7/ArcGIS/rest/services/Floodwall%20and%20Levee%20Buffers/FeatureServer/0" },
      { name: "Environmental Enhancement Projects", source: "https://services8.arcgis.com/EtYD1cRq8Hkljjf7/ArcGIS/rest/services/Public_408_Map_Viewer_WFL1/FeatureServer/0", fields: ["Name"] },
      { name: "Section 10 Waterways", source: "https://services8.arcgis.com/EtYD1cRq8Hkljjf7/ArcGIS/rest/services/Public_408_Map_Viewer_WFL1/FeatureServer/1", fields: ["ID", "gnis_name"], objectIdField: "FID" }
    ],
    pittsburgh: [
      { name: "Land Parcel Area", source: "https://geospatial.sec.usace.army.mil/server/rest/services/REMIS/cwldm/FeatureServer/4", fields: ["LANDPARCELIDPK"], mapServiceUrl: "https://geospatial.sec.usace.army.mil/server/rest/services/REMIS/cwldm/MapServer", mapServiceLayerId: 4 },
      { name: "Corps Project Notebook - area", source: "https://geospatial.sec.usace.army.mil/server/rest/services/CPN/Corps_Project_Notebook/FeatureServer/1", fields: ["Name", "ProjectID"], mapServiceUrl: "https://geospatial.sec.usace.army.mil/server/rest/services/CPN/Corps_Project_Notebook/MapServer", mapServiceLayerId: 1 },
      { name: "Corps Project Notebook - point", source: "https://geospatial.sec.usace.army.mil/server/rest/services/CPN/Corps_Project_Notebook/FeatureServer/0", fields: ["Name", "ProjectID"], mapServiceUrl: "https://geospatial.sec.usace.army.mil/server/rest/services/CPN/Corps_Project_Notebook/MapServer", mapServiceLayerId: 0 },
      { name: "LRP LPP Buffers - Federal Projects", source: "https://services.arcgis.com/8ZiUs9IP9l5T3fyU/ArcGIS/rest/services/USACE_LRP_LPP_Buffers/FeatureServer/0", fields: ["LFPP_Name"] },
      { name: "LRP LPP Buffers - Non-Federal Projects", source: "https://services.arcgis.com/8ZiUs9IP9l5T3fyU/ArcGIS/rest/services/USACE_LRP_LPP_Buffers/FeatureServer/1", fields: ["LFPP_Name"] }
    ]
  },
  section408DistrictContacts: {
    Huntington: {
      name: "Huntington",
      symbol: "LRH",
      hasMappingProtocol: true,
      email: "LRH-M-LRH404408@usace.army.mil"
    },
    Pittsburgh: {
      name: "Pittsburgh",
      symbol: "LRP",
      hasMappingProtocol: true,
      email: "dll-celrp-sec408@usace.army.mil"
    },
    Baltimore: {
      name: "Baltimore",
      symbol: "NAB",
      hasMappingProtocol: false,
      email: "nab-regulatory@usace.army.mil",
      contactNote: "Baltimore District Section 408 Coordinator: Joseph.W.Chandler@usace.army.mil"
    },
    Louisville: {
      name: "Louisville",
      symbol: "LRL",
      hasMappingProtocol: false,
      email: "LRL.Sec408@usace.army.mil"
    },
    Norfolk: {
      name: "Norfolk",
      symbol: "NAO",
      hasMappingProtocol: false,
      email: "nao.section408@usace.army.mil"
    },
    Nashville: {
      name: "Nashville",
      symbol: "LRN",
      hasMappingProtocol: false,
      email: "regulatory.408@usace.army.mil"
    },
    Buffalo: {
      name: "Buffalo",
      symbol: "LRB",
      hasMappingProtocol: false,
      email: "LRB-408-404Submittals@usace.army.mil"
    },
    Philadelphia: {
      name: "Philadelphia",
      symbol: "NAP",
      hasMappingProtocol: false,
      email: "JuanCarlos.Corona@usace.army.mil"
    }
  },
  detailFields: {
    "USACE_Districts": ["district"],
    "County": ["county_name"],
    "Quarter Quad": ["CELL_NAME"]
  },
  layers: [
    { name: "USACE_Districts", longName: "NEPA\\screening\\unmapped\\USACE_Districts", source: "https://services7.arcgis.com/n1YM8pTrFmm7L4hs/ArcGIS/rest/services/DistrictLocator/FeatureServer/0", screen: true, fields: ["district", "symbol"] },
    { name: "County", longName: "NEPA\\screening\\unmapped\\County", source: "https://services.wvgis.wvu.edu/ArcGIS/rest/services/Boundaries/wv_political_boundary/MapServer/0", screen: true, fields: ["county_name"] },
    { name: "Quarter Quad", longName: "NEPA\\screening\\unmapped\\Quarter Quad", source: "https://carto.nationalmap.gov/arcgis/rest/services/map_indices/MapServer/10", screen: true, returnGeometry: false, fields: ["CELL_NAME"] }
  ]
};