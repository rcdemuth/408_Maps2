var NEPA_URL_FETCH_USAGE_ = { requests: 0, fetchCalls: 0, fetchAllCalls: 0 };

function nepaUrlFetch_(url, options) {
  NEPA_URL_FETCH_USAGE_.requests++;
  NEPA_URL_FETCH_USAGE_.fetchCalls++;
  return UrlFetchApp.fetch(url, options);
}

function nepaUrlFetchAll_(requests) {
  NEPA_URL_FETCH_USAGE_.requests += requests.length;
  NEPA_URL_FETCH_USAGE_.fetchAllCalls++;
  return UrlFetchApp.fetchAll(requests);
}

function logNepaUrlFetchUsage_() {
  Logger.log("NEPA URL Fetch usage (this execution): " + NEPA_URL_FETCH_USAGE_.requests +
    " attempted requests; fetch calls: " + NEPA_URL_FETCH_USAGE_.fetchCalls +
    "; fetchAll calls: " + NEPA_URL_FETCH_USAGE_.fetchAllCalls + ".");
}
